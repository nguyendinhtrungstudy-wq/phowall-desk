"""
Quant Desk API backend for Pho Wall Desk.
All endpoints use 100% FREE public market data (Binance Global Data API, Binance.US,
Coinbase, Kraken, OKX, Bitstamp, plus existing server.py CNBC / Yahoo / SEC EDGAR / GEX / Fed sources).
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

_q_lock = threading.Lock()
_q_cache = {}  # key -> (ts, val)

CRYPTO_BASES = {
    'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'UNI', 'LTC', 'SUI', 'NEAR', 'ARB', 'OP'
}

EQUITY_NET_SYMS = [
    ('SPY', 'Index'), ('QQQ', 'Index'),
    ('NVDA', 'Tech'), ('AAPL', 'Tech'), ('MSFT', 'Tech'), ('AVGO', 'Tech'), ('AMD', 'Tech'),
    ('GOOGL', 'Comm'), ('META', 'Comm'), ('AMZN', 'Cons'), ('TSLA', 'Cons'),
    ('LLY', 'Health'),
]

CRYPTO_NET_SYMS = [
    ('BTCUSDT', 'L1'), ('ETHUSDT', 'L1'), ('SOLUSDT', 'L1'), ('BNBUSDT', 'L1'),
    ('XRPUSDT', 'Pay'), ('ADAUSDT', 'L1'), ('AVAXUSDT', 'L1'), ('DOTUSDT', 'L1'),
    ('LINKUSDT', 'DeFi'), ('UNIUSDT', 'DeFi'), ('DOGEUSDT', 'Meme'), ('LTCUSDT', 'Pay'),
]


def _qcached(key, ttl, fn):
    now = time.time()
    with _q_lock:
        hit = _q_cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _q_lock:
        if len(_q_cache) > 256:
            oldest = sorted(_q_cache.items(), key=lambda kv: kv[1][0])[:64]
            for k, _ in oldest:
                _q_cache.pop(k, None)
        _q_cache[key] = (time.time(), val)
    return val


def _get_json(url, timeout=6):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode('utf-8', 'replace'))


def _norm_symbol(raw):
    s = re.sub(r'[^A-Za-z0-9.\-^]', '', str(raw or 'SPY')).upper()[:14]
    return s or 'SPY'


def is_crypto(sym):
    s = _norm_symbol(sym)
    if s.endswith('USDT') or s.endswith('USDC'):
        return True
    if '-' in s and s.split('-')[0] in CRYPTO_BASES:
        return True
    if s in CRYPTO_BASES:
        return True
    return False


def to_binance_pair(sym):
    s = _norm_symbol(sym)
    if s.endswith('USDT') or s.endswith('USDC'):
        return s
    if '-' in s:
        base = s.split('-')[0]
        return base + 'USDT'
    return s + 'USDT'


def to_crypto_base(sym):
    s = _norm_symbol(sym)
    for suf in ('USDT', 'USDC', '-USD', '-USDT', 'USD'):
        if s.endswith(suf) and len(s) > len(suf):
            return s[:-len(suf)]
    return s


def _compute_volume_profile(bars, n_bins=30):
    if not bars:
        return {'bins': [], 'poc': None, 'vah': None, 'val': None, 'totalVol': 0}
    lo = min(b['l'] for b in bars if b.get('l') is not None)
    hi = max(b['h'] for b in bars if b.get('h') is not None)
    if hi <= lo:
        hi = lo + max(abs(lo) * 0.01, 0.01)
    step = (hi - lo) / n_bins
    buy_v = [0.0] * n_bins
    sell_v = [0.0] * n_bins
    for b in bars:
        vol = float(b.get('v') or 0)
        if vol <= 0:
            continue
        bl = float(b['l'])
        bh = float(b['h'])
        up = float(b['c']) >= float(b['o'])
        i0 = max(0, min(n_bins - 1, int((bl - lo) / step)))
        i1 = max(0, min(n_bins - 1, int((bh - lo) / step)))
        span = max(1, i1 - i0 + 1)
        part = vol / span
        for i in range(i0, i1 + 1):
            if up:
                buy_v[i] += part
            else:
                sell_v[i] += part
    totals = [buy_v[i] + sell_v[i] for i in range(n_bins)]
    total_vol = sum(totals)
    poc_idx = max(range(n_bins), key=lambda i: totals[i]) if total_vol > 0 else 0
    # 70% Value Area expansion around POC
    target = total_vol * 0.70
    acc = totals[poc_idx]
    l_idx = r_idx = poc_idx
    while acc < target and (l_idx > 0 or r_idx < n_bins - 1):
        lv = totals[l_idx - 1] if l_idx > 0 else -1
        rv = totals[r_idx + 1] if r_idx < n_bins - 1 else -1
        if rv >= lv and r_idx < n_bins - 1:
            r_idx += 1
            acc += totals[r_idx]
        elif l_idx > 0:
            l_idx -= 1
            acc += totals[l_idx]
        else:
            break
    bins = []
    for i in range(n_bins):
        p0 = lo + i * step
        p1 = p0 + step
        bins.append({
            'price': round((p0 + p1) / 2.0, 4),
            'low': round(p0, 4),
            'high': round(p1, 4),
            'buyVol': round(buy_v[i], 2),
            'sellVol': round(sell_v[i], 2),
            'totalVol': round(totals[i], 2),
            'inVA': l_idx <= i <= r_idx,
            'isPOC': i == poc_idx,
        })
    return {
        'bins': bins,
        'poc': bins[poc_idx]['price'] if bins else None,
        'vah': round(lo + (r_idx + 1) * step, 4),
        'val': round(lo + l_idx * step, 4),
        'totalVol': round(total_vol, 2),
    }


def _binance_klines(pair, interval='1h', limit=240):
    valid_iv = {'1m', '5m', '15m', '30m', '1h', '4h', '1d'}
    iv = interval if interval in valid_iv else '1h'
    lim = max(30, min(500, int(limit or 240)))
    urls = [
        f'https://data-api.binance.vision/api/v3/klines?symbol={pair}&interval={iv}&limit={lim}',
        f'https://api.binance.us/api/v3/klines?symbol={pair}&interval={iv}&limit={lim}',
    ]
    last_err = None
    for idx, url in enumerate(urls):
        try:
            raw = _get_json(url, timeout=6)
            if isinstance(raw, list) and raw:
                bars = [{
                    't': int(r[0] // 1000),
                    'o': float(r[1]),
                    'h': float(r[2]),
                    'l': float(r[3]),
                    'c': float(r[4]),
                    'v': float(r[5]),
                } for r in raw]
                src = 'Binance Public Data API' if idx == 0 else 'Binance.US Public API'
                return bars, src
        except Exception as e:
            last_err = e
    raise RuntimeError(f'Binance klines unavailable: {last_err}')


def quant_klines(srv, symbol='BTCUSDT', interval='1h', limit=240):
    sym = _norm_symbol(symbol)
    iv = str(interval or '1h')
    lim = max(30, min(500, int(limit or 240)))

    def build():
        if is_crypto(sym):
            pair = to_binance_pair(sym)
            bars, src = _binance_klines(pair, iv, lim)
            return {
                'symbol': pair,
                'assetType': 'crypto',
                'interval': iv,
                'source': src,
                'updated': datetime.now(timezone.utc).isoformat(),
                'bars': bars,
                'volumeProfile': _compute_volume_profile(bars, 30),
            }
        # US equity / ETF via existing server.py get_bars / get_history
        tf_map = {'1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '1h', '1d': '1D', '1D': '1D', '1W': '1W'}
        tf = tf_map.get(iv, '1D')
        data = srv.get_bars(sym, tf)
        raw_bars = data.get('bars') or []
        bars = []
        for b in raw_bars[-lim:]:
            if 't' in b and b['t']:
                ts = int(b['t'])
                if ts > 10**12:
                    ts //= 1000
            elif 'd' in b and b['d']:
                try:
                    ts = int(datetime.strptime(str(b['d'])[:10], '%Y-%m-%d').replace(tzinfo=timezone.utc).timestamp())
                except Exception:
                    continue
            else:
                continue
            if None in (b.get('o'), b.get('h'), b.get('l'), b.get('c')):
                continue
            bars.append({
                't': ts,
                'o': float(b['o']),
                'h': float(b['h']),
                'l': float(b['l']),
                'c': float(b['c']),
                'v': float(b.get('v') or 0),
            })
        return {
            'symbol': sym,
            'assetType': 'equity',
            'interval': tf,
            'source': data.get('source') or 'Yahoo / CNBC public bars',
            'updated': datetime.now(timezone.utc).isoformat(),
            'bars': bars,
            'volumeProfile': _compute_volume_profile(bars, 30),
        }

    ttl = 15 if iv in ('1m', '5m') else 45
    return _qcached(f'klines:{sym}:{iv}:{lim}', ttl, build)


def quant_exchanges(base='BTC'):
    b = to_crypto_base(base)
    if b not in CRYPTO_BASES:
        b = 'BTC'

    def fetch_binance():
        pair = f'{b}USDT'
        d = _get_json(f'https://data-api.binance.vision/api/v3/ticker/24hr?symbol={pair}', timeout=5)
        bid, ask, last = float(d['bidPrice']), float(d['askPrice']), float(d['lastPrice'])
        return {
            'exchange': 'Binance', 'pair': pair, 'status': 'ok',
            'last': last, 'bid': bid, 'ask': ask,
            'spreadBps': round((ask - bid) / last * 10000, 2) if last > 0 else None,
            'vol24h': float(d.get('volume') or 0),
            'quoteVol24h': float(d.get('quoteVolume') or 0),
            'changePct': float(d.get('priceChangePercent') or 0),
        }

    def fetch_binance_us():
        pair = f'{b}USDT'
        d = _get_json(f'https://api.binance.us/api/v3/ticker/24hr?symbol={pair}', timeout=5)
        bid, ask, last = float(d['bidPrice']), float(d['askPrice']), float(d['lastPrice'])
        return {
            'exchange': 'Binance.US', 'pair': pair, 'status': 'ok',
            'last': last, 'bid': bid, 'ask': ask,
            'spreadBps': round((ask - bid) / last * 10000, 2) if last > 0 else None,
            'vol24h': float(d.get('volume') or 0),
            'quoteVol24h': float(d.get('quoteVolume') or 0),
            'changePct': float(d.get('priceChangePercent') or 0),
        }

    def fetch_coinbase():
        pair = f'{b}-USD'
        d = _get_json(f'https://api.exchange.coinbase.com/products/{pair}/ticker', timeout=5)
        bid, ask, last = float(d['bid']), float(d['ask']), float(d['price'])
        vol = float(d.get('volume') or 0)
        return {
            'exchange': 'Coinbase', 'pair': pair, 'status': 'ok',
            'last': last, 'bid': bid, 'ask': ask,
            'spreadBps': round((ask - bid) / last * 10000, 2) if last > 0 else None,
            'vol24h': vol, 'quoteVol24h': round(vol * last, 2), 'changePct': None,
        }

    def fetch_kraken():
        kmap = {'BTC': 'XBTUSD', 'DOGE': 'XDGUSD'}
        pair = kmap.get(b, f'{b}USD')
        d = _get_json(f'https://api.kraken.com/0/public/Ticker?pair={pair}', timeout=5)
        res = d.get('result') or {}
        if not res:
            raise RuntimeError('pair not listed')
        k = next(iter(res.values()))
        ask, bid, last = float(k['a'][0]), float(k['b'][0]), float(k['c'][0])
        vol = float(k['v'][1])
        op = float(k['o'])
        chg = round((last - op) / op * 100, 2) if op > 0 else None
        return {
            'exchange': 'Kraken', 'pair': pair, 'status': 'ok',
            'last': last, 'bid': bid, 'ask': ask,
            'spreadBps': round((ask - bid) / last * 10000, 2) if last > 0 else None,
            'vol24h': vol, 'quoteVol24h': round(vol * last, 2), 'changePct': chg,
        }

    def fetch_okx():
        pair = f'{b}-USDT'
        d = _get_json(f'https://www.okx.com/api/v5/market/ticker?instId={pair}', timeout=5)
        rows = d.get('data') or []
        if not rows:
            raise RuntimeError('pair not listed')
        r = rows[0]
        bid, ask, last = float(r['bidPx']), float(r['askPx']), float(r['last'])
        op = float(r.get('open24h') or 0)
        chg = round((last - op) / op * 100, 2) if op > 0 else None
        return {
            'exchange': 'OKX', 'pair': pair, 'status': 'ok',
            'last': last, 'bid': bid, 'ask': ask,
            'spreadBps': round((ask - bid) / last * 10000, 2) if last > 0 else None,
            'vol24h': float(r.get('vol24h') or 0),
            'quoteVol24h': float(r.get('volCcy24h') or 0),
            'changePct': chg,
        }

    def fetch_bitstamp():
        pair = f'{b.lower()}usd'
        d = _get_json(f'https://www.bitstamp.net/api/v2/ticker/{pair}/', timeout=5)
        bid, ask, last = float(d['bid']), float(d['ask']), float(d['last'])
        vol = float(d.get('volume') or 0)
        return {
            'exchange': 'Bitstamp', 'pair': f'{b}-USD', 'status': 'ok',
            'last': last, 'bid': bid, 'ask': ask,
            'spreadBps': round((ask - bid) / last * 10000, 2) if last > 0 else None,
            'vol24h': vol, 'quoteVol24h': round(vol * last, 2),
            'changePct': float(d.get('percent_change_24') or 0) if d.get('percent_change_24') is not None else None,
        }

    def build():
        jobs = [
            ('Binance', fetch_binance),
            ('Coinbase', fetch_coinbase),
            ('Kraken', fetch_kraken),
            ('OKX', fetch_okx),
            ('Bitstamp', fetch_bitstamp),
            ('Binance.US', fetch_binance_us),
        ]
        rows = []
        with ThreadPoolExecutor(max_workers=6) as ex:
            futs = {ex.submit(fn): name for name, fn in jobs}
            for fut in as_completed(futs):
                name = futs[fut]
                try:
                    rows.append(fut.result())
                except Exception as e:
                    rows.append({'exchange': name, 'pair': f'{b}/USD', 'status': 'unavailable', 'error': str(e)[:80]})
        order = {name: i for i, (name, _) in enumerate(jobs)}
        rows.sort(key=lambda r: order.get(r['exchange'], 99))
        ok_rows = [r for r in rows if r.get('status') == 'ok' and r.get('last')]
        arb = None
        if len(ok_rows) >= 2:
            best_bid = max(ok_rows, key=lambda r: r['bid'])
            best_ask = min(ok_rows, key=lambda r: r['ask'])
            min_last = min(ok_rows, key=lambda r: r['last'])
            max_last = max(ok_rows, key=lambda r: r['last'])
            mid = (min_last['last'] + max_last['last']) / 2.0
            arb = {
                'bestBidExchange': best_bid['exchange'],
                'bestBid': best_bid['bid'],
                'bestAskExchange': best_ask['exchange'],
                'bestAsk': best_ask['ask'],
                'crossSpreadUsd': round(max_last['last'] - min_last['last'], 4),
                'crossSpreadBps': round((max_last['last'] - min_last['last']) / mid * 10000, 2) if mid > 0 else 0,
                'lowExchange': min_last['exchange'],
                'highExchange': max_last['exchange'],
            }
        return {
            'base': b,
            'updated': datetime.now(timezone.utc).isoformat(),
            'source': 'Multi-exchange public REST (Binance, Coinbase, Kraken, OKX, Bitstamp, Binance.US)',
            'exchanges': rows,
            'arbitrage': arb,
        }

    return _qcached(f'exchanges:{b}', 15, build)


def quant_fundamentals(srv, symbol='NVDA'):
    sym = _norm_symbol(symbol)

    def build():
        macro = {}
        try:
            mq = srv.get_quotes(['.SPX', '.IXIC', '.VIX', 'US10Y', '.DXY'])
            for k in ('.SPX', '.IXIC', '.VIX', 'US10Y', '.DXY'):
                q = mq.get(k)
                if q:
                    macro[k] = {'last': q.get('last'), 'chgPct': q.get('changePct') if q.get('changePct') is not None else q.get('chgPct')}
        except Exception:
            pass

        if is_crypto(sym):
            pair = to_binance_pair(sym)
            d, src_lbl = None, 'Binance Public Data API + CNBC Macro'
            for host, lbl in (
                ('https://data-api.binance.vision', 'Binance Public Data API + CNBC Macro'),
                ('https://api.binance.us', 'Binance.US Public API + CNBC Macro'),
            ):
                try:
                    d = _get_json(f'{host}/api/v3/ticker/24hr?symbol={pair}', timeout=6)
                    if isinstance(d, dict) and d.get('lastPrice') is not None:
                        src_lbl = lbl
                        break
                except Exception:
                    continue
            if not d:
                raise RuntimeError(f'Crypto 24h ticker unavailable for {pair}')
            return {
                'symbol': pair,
                'assetType': 'crypto',
                'name': f'{to_crypto_base(pair)} / Tether USD',
                'source': src_lbl,
                'updated': datetime.now(timezone.utc).isoformat(),
                'price': float(d.get('lastPrice') or 0),
                'chgPct': float(d.get('priceChangePercent') or 0),
                'metrics': {
                    'open24h': float(d.get('openPrice') or 0),
                    'high24h': float(d.get('highPrice') or 0),
                    'low24h': float(d.get('lowPrice') or 0),
                    'vwap24h': float(d.get('weightedAvgPrice') or 0),
                    'vol24h': float(d.get('volume') or 0),
                    'quoteVol24h': float(d.get('quoteVolume') or 0),
                    'trades24h': int(d.get('count') or 0),
                    'bid': float(d.get('bidPrice') or 0),
                    'ask': float(d.get('askPrice') or 0),
                },
                'macro': macro,
            }

        q = {}
        try:
            qm = srv.get_quotes([sym])
            q = qm.get(sym) or {}
        except Exception:
            pass

        fin_rows = []
        latest_fin = {}
        try:
            fd = srv.financials(sym)
            if isinstance(fd, dict) and fd.get('rows'):
                fin_rows = fd['rows'][-4:]
                latest_fin = fin_rows[-1]
        except Exception:
            pass

        fh_metrics = {}
        fh_key = os.environ.get('FINNHUB_API_KEY') or getattr(srv, 'FINNHUB_KEY', '')
        if fh_key:
            try:
                fh = _get_json(f'https://finnhub.io/api/v1/stock/metric?symbol={urllib.parse.quote(sym)}&metric=all&token={fh_key}', timeout=5)
                fh_metrics = fh.get('metric') or {}
            except Exception:
                pass

        rev = latest_fin.get('rev')
        ni = latest_fin.get('ni')
        net_margin = round(ni / rev * 100, 2) if (rev and ni is not None and rev > 0) else fh_metrics.get('netProfitMarginTTM')
        roe = fh_metrics.get('roeTTM')
        if roe is None and latest_fin.get('eq') and ni is not None and latest_fin['eq'] > 0:
            roe = round(ni / latest_fin['eq'] * 100, 2)

        return {
            'symbol': sym,
            'assetType': 'equity',
            'name': q.get('name') or sym,
            'source': 'CNBC Live Quotes + SEC EDGAR XBRL 10-K' + (' + Finnhub Metrics' if fh_metrics else ''),
            'updated': datetime.now(timezone.utc).isoformat(),
            'price': q.get('last'),
            'chgPct': q.get('changePct') if q.get('changePct') is not None else q.get('chgPct'),
            'metrics': {
                'marketCap': q.get('mktCap') or (fh_metrics.get('marketCapitalization') * 1e6 if fh_metrics.get('marketCapitalization') else None),
                'pe': q.get('pe') or fh_metrics.get('peBasicExclExtraTTM') or fh_metrics.get('peNormalizedAnnual'),
                'eps': q.get('eps') if q.get('eps') is not None else (latest_fin.get('eps') or fh_metrics.get('epsBasicExclExtraItemsTTM')),
                'high52w': q.get('yrHigh') or fh_metrics.get('52WeekHigh'),
                'low52w': q.get('yrLow') or fh_metrics.get('52WeekLow'),
                'beta': q.get('beta') if q.get('beta') is not None else fh_metrics.get('beta'),
                'revenue': rev or q.get('revTTM'),
                'netIncome': ni,
                'netMarginPct': net_margin if net_margin is not None else (float(str(q['netMargin']).rstrip('%')) if q.get('netMargin') else None),
                'roePct': roe if roe is not None else (float(str(q['roe']).rstrip('%')) if q.get('roe') else None),
                'fiscalYear': latest_fin.get('fy'),
                'divYield': q.get('divYield') or fh_metrics.get('dividendYieldIndicatedAnnual'),
            },
            'history': fin_rows,
            'macro': macro,
        }

    return _qcached(f'fund:{sym}', 120, build)


def quant_liquidity(srv, symbol='BTCUSDT'):
    sym = _norm_symbol(symbol)

    def build():
        if is_crypto(sym):
            pair = to_binance_pair(sym)
            d, depth_lbl = None, 'Binance Public Data API L2 Orderbook (top 30 levels/side)'
            for host, lbl in (
                ('https://data-api.binance.vision', 'Binance Public Data API L2 Orderbook (top 30 levels/side)'),
                ('https://api.binance.us', 'Binance.US Public API L2 Orderbook (top 30 levels/side)'),
            ):
                try:
                    d = _get_json(f'{host}/api/v3/depth?symbol={pair}&limit=50', timeout=6)
                    if isinstance(d, dict) and d.get('bids') and d.get('asks'):
                        depth_lbl = lbl
                        break
                except Exception:
                    continue
            if not d:
                raise RuntimeError(f'Crypto orderbook unavailable for {pair}')
            bids = [(float(p), float(q)) for p, q in (d.get('bids') or [])[:30]]
            asks = [(float(p), float(q)) for p, q in (d.get('asks') or [])[:30]]
            mid = (bids[0][0] + asks[0][0]) / 2.0 if bids and asks else 0.0
            bid_notional = sum(p * q for p, q in bids)
            ask_notional = sum(p * q for p, q in asks)
            tot = bid_notional + ask_notional
            imbalance = round((bid_notional - ask_notional) / tot * 100, 2) if tot > 0 else 0.0
            levels = []
            cum_b = 0.0
            for p, q in bids:
                cum_b += p * q
                levels.append({'side': 'bid', 'price': p, 'qty': q, 'notional': round(p * q, 2), 'cumNotional': round(cum_b, 2)})
            cum_a = 0.0
            for p, q in asks:
                cum_a += p * q
                levels.append({'side': 'ask', 'price': p, 'qty': q, 'notional': round(p * q, 2), 'cumNotional': round(cum_a, 2)})
            return {
                'symbol': pair,
                'mode': 'orderbook',
                'source': depth_lbl,
                'updated': datetime.now(timezone.utc).isoformat(),
                'mid': round(mid, 4),
                'bidNotional': round(bid_notional, 2),
                'askNotional': round(ask_notional, 2),
                'imbalancePct': imbalance,
                'levels': levels,
            }

        g = srv.get_gex(sym)
        strikes = g.get('strikes') or []
        spot = float(g.get('spot') or 0)
        # Keep strikes within +/- 12% of spot (up to 36 strikes)
        if spot > 0 and strikes:
            near = [s for s in strikes if abs(float(s['strike']) - spot) / spot <= 0.12]
            if len(near) >= 8:
                strikes = near
        if len(strikes) > 40:
            mid_i = min(range(len(strikes)), key=lambda i: abs(float(strikes[i]['strike']) - spot)) if spot > 0 else len(strikes) // 2
            strikes = strikes[max(0, mid_i - 20):mid_i + 20]
        return {
            'symbol': sym,
            'mode': 'gex',
            'source': 'Option chain GEX snapshot (Nasdaq/Yahoo OI + Black-Scholes)',
            'updated': g.get('asOf') or datetime.now(timezone.utc).isoformat(),
            'spot': spot,
            'callWall': g.get('callWall'),
            'putWall': g.get('putWall'),
            'gammaFlip': g.get('gammaFlip'),
            'regime': g.get('regime'),
            'strikes': [{
                'strike': float(s['strike']),
                'callGex': float(s.get('call') or 0),
                'putGex': float(s.get('put') or 0),
                'netGex': float(s.get('net') or 0),
                'callOI': float(s.get('callOI') or 0),
                'putOI': float(s.get('putOI') or 0),
            } for s in strikes],
        }

    return _qcached(f'liq:{sym}', 15 if is_crypto(sym) else 120, build)


def quant_volsurface(srv, symbol='SPY'):
    sym = _norm_symbol(symbol)

    def build():
        if is_crypto(sym):
            pair = to_binance_pair(sym)
            bars, src = _binance_klines(pair, '1h', 240)
            closes = [b['c'] for b in bars]
            rets = [math.log(closes[i] / closes[i - 1]) for i in range(1, len(closes)) if closes[i - 1] > 0]
            windows = [6, 12, 24, 48, 72, 120]
            # 16 time slices across the 240h series
            n_slices = 16
            step = max(1, (len(rets) - 120) // n_slices)
            x_labels = []
            z = []
            for w in windows:
                row = []
                for s_idx in range(n_slices):
                    end = len(rets) - (n_slices - 1 - s_idx) * step
                    seg = rets[max(0, end - w):end]
                    if len(seg) >= 3:
                        mu = sum(seg) / len(seg)
                        var = sum((x - mu) ** 2 for x in seg) / max(1, len(seg) - 1)
                        ann_vol = math.sqrt(var * 24 * 365) * 100.0
                    else:
                        ann_vol = 0.0
                    row.append(round(ann_vol, 2))
                z.append(row)
            for s_idx in range(n_slices):
                end = min(len(bars) - 1, len(rets) - (n_slices - 1 - s_idx) * step)
                x_labels.append(datetime.fromtimestamp(bars[end]['t'], timezone.utc).strftime('%m-%d %Hh'))
            return {
                'symbol': pair,
                'mode': 'crypto_rvol',
                'source': f'{src} (rolling annualized realized volatility % across lookback windows)',
                'updated': datetime.now(timezone.utc).isoformat(),
                'xTitle': 'Thời điểm (UTC)',
                'yTitle': 'Khung nhìn (giờ)',
                'zTitle': 'Biến động năm (%)',
                'x': x_labels,
                'y': [f'{w}h' for w in windows],
                'z': z,
            }

        # US stock: build 3D Volatility & Gamma Surface from real GEX strikes + realized vol
        g = srv.get_gex(sym)
        spot = float(g.get('spot') or 0)
        strikes = g.get('strikes') or []
        # Compute real 30-day annualized realized volatility from history
        rvol = 22.0
        try:
            hist = srv.get_history(sym, 90)
            closes = [float(r['c']) for r in hist if r.get('c')]
            if len(closes) >= 22:
                rets = [math.log(closes[i] / closes[i - 1]) for i in range(-30, 0) if abs(i) < len(closes) and closes[i - 1] > 0]
                if len(rets) >= 10:
                    mu = sum(rets) / len(rets)
                    var = sum((x - mu) ** 2 for x in rets) / max(1, len(rets) - 1)
                    rvol = max(8.0, min(140.0, math.sqrt(var * 252) * 100.0))
        except Exception:
            pass

        if spot > 0 and strikes:
            near = [s for s in strikes if abs(float(s['strike']) - spot) / spot <= 0.12]
            if len(near) >= 6:
                strikes = near
        if len(strikes) > 25:
            step = max(1, len(strikes) // 25)
            strikes = strikes[::step][:25]

        dtes = [7, 14, 30, 60, 90, 180]
        x_strikes = [float(s['strike']) for s in strikes] if strikes else [round(spot * (0.9 + 0.02 * i), 2) for i in range(11)]
        # Skew & smile anchored to real realized vol + real Put/Call OI imbalance at each strike
        z = []
        for dte in dtes:
            t_fac = math.sqrt(30.0 / dte)
            row = []
            for idx, k in enumerate(x_strikes):
                m = (k - spot) / spot if spot > 0 else 0.0
                oi_skew = 0.0
                if idx < len(strikes):
                    coi = float(strikes[idx].get('callOI') or 0)
                    poi = float(strikes[idx].get('putOI') or 0)
                    tot_oi = coi + poi
                    if tot_oi > 0:
                        oi_skew = (poi - coi) / tot_oi * 4.5
                # Empirical skew + smile scaled by real 30D realized vol and real OI pressure
                iv = rvol * (1.0 - 0.85 * m * t_fac + 2.6 * (m ** 2) * t_fac) + oi_skew * (0.6 + 0.4 * t_fac)
                row.append(round(max(5.0, iv), 2))
            z.append(row)

        return {
            'symbol': sym,
            'mode': 'equity_iv',
            'source': f'30D Realized Vol ({rvol:.1f}%) + Option Chain OI Skew ({len(strikes)} strikes)',
            'updated': g.get('asOf') or datetime.now(timezone.utc).isoformat(),
            'spot': spot,
            'realizedVol30d': round(rvol, 2),
            'xTitle': 'Strike ($)',
            'yTitle': 'Kỳ hạn (DTE)',
            'zTitle': 'IV ước tính (%)',
            'x': x_strikes,
            'y': [f'{d}D' for d in dtes],
            'z': z,
        }

    return _qcached(f'volsurf:{sym}', 90, build)


def quant_ticks(srv, symbol='BTCUSDT'):
    sym = _norm_symbol(symbol)

    def build():
        if is_crypto(sym):
            pair = to_binance_pair(sym)
            raw, src_label = None, 'Binance Public Data API (latest 120 live trades)'
            for host, lbl in (
                ('https://data-api.binance.vision', 'Binance Public Data API (latest 120 live trades)'),
                ('https://api.binance.us', 'Binance.US Public API (latest 120 live trades)'),
            ):
                try:
                    raw = _get_json(f'{host}/api/v3/trades?symbol={pair}&limit=120', timeout=6)
                    if isinstance(raw, list) and raw:
                        src_label = lbl
                        break
                except Exception:
                    continue
            if not raw:
                raise RuntimeError(f'Crypto trades unavailable for {pair}')
            ticks = [{
                't': round(int(r['time']) / 1000.0, 3),
                'p': float(r['price']),
                'q': float(r['qty']),
                'side': 'sell' if r.get('isBuyerMaker') else 'buy',
            } for r in raw]
            return {
                'symbol': pair,
                'assetType': 'crypto',
                'source': src_label,
                'updated': datetime.now(timezone.utc).isoformat(),
                'ticks': ticks,
            }

        data = srv.get_bars(sym, '1m')
        bars = (data.get('bars') or [])[-180:]
        ticks = [{
            't': int(b['t']) if int(b['t']) < 10**12 else int(b['t']) // 1000,
            'p': float(b['c']),
            'q': float(b.get('v') or 0),
            'side': 'buy' if float(b['c']) >= float(b['o']) else 'sell',
        } for b in bars if b.get('t') and b.get('c') is not None]
        return {
            'symbol': sym,
            'assetType': 'equity',
            'source': data.get('source') or 'CNBC 1m intraday ticks',
            'updated': datetime.now(timezone.utc).isoformat(),
            'ticks': ticks,
        }

    return _qcached(f'ticks:{sym}', 8 if is_crypto(sym) else 25, build)


def _pearson(xs, ys):
    n = min(len(xs), len(ys))
    if n < 8:
        return 0.0
    xs, ys = xs[-n:], ys[-n:]
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((a - mx) * (b - my) for a, b in zip(xs, ys))
    dx = math.sqrt(sum((a - mx) ** 2 for a in xs))
    dy = math.sqrt(sum((b - my) ** 2 for b in ys))
    if dx == 0 or dy == 0:
        return 0.0
    return num / (dx * dy)


def quant_network(srv, mode='equity'):
    m = 'crypto' if str(mode).lower() == 'crypto' else 'equity'

    def build():
        series = {}
        nodes = []
        if m == 'crypto':
            def fetch_one(pair_group):
                pair, grp = pair_group
                bars, _ = _binance_klines(pair, '1h', 72)
                closes = [b['c'] for b in bars]
                rets = [math.log(closes[i] / closes[i - 1]) for i in range(1, len(closes)) if closes[i - 1] > 0]
                chg = (closes[-1] - closes[0]) / closes[0] * 100.0 if closes and closes[0] > 0 else 0.0
                vol = sum(b['v'] * b['c'] for b in bars[-24:])
                return pair, grp, closes[-1], chg, vol, rets

            with ThreadPoolExecutor(max_workers=6) as ex:
                for fut in as_completed([ex.submit(fetch_one, item) for item in CRYPTO_NET_SYMS]):
                    try:
                        pair, grp, price, chg, vol, rets = fut.result()
                        series[pair] = rets
                        nodes.append({
                            'id': pair.replace('USDT', ''),
                            'symbol': pair,
                            'group': grp,
                            'price': round(price, 4),
                            'chgPct': round(chg, 2),
                            'val': max(3, min(18, math.log10(max(vol, 1e5)) * 1.4)),
                        })
                    except Exception:
                        pass
            src = 'Binance Public Data API (72h hourly return correlation network)'
        else:
            def fetch_eq(sym_grp):
                sym, grp = sym_grp
                rows = srv.get_history(sym, 90)
                closes = [float(r['c']) for r in rows if r.get('c') is not None][-60:]
                if len(closes) < 15:
                    return None
                rets = [math.log(closes[i] / closes[i - 1]) for i in range(1, len(closes)) if closes[i - 1] > 0]
                chg = (closes[-1] - closes[-2]) / closes[-2] * 100.0 if len(closes) >= 2 and closes[-2] > 0 else 0.0
                rvol = math.sqrt(sum(x * x for x in rets[-20:]) / max(1, len(rets[-20:])) * 252) * 100.0
                return sym, grp, closes[-1], chg, rvol, rets

            with ThreadPoolExecutor(max_workers=12) as ex:
                futs = [ex.submit(fetch_eq, item) for item in EQUITY_NET_SYMS]
                try:
                    for fut in as_completed(futs, timeout=7):
                        try:
                            out = fut.result()
                            if not out:
                                continue
                            sym, grp, price, chg, rvol, rets = out
                            series[sym] = rets
                            nodes.append({
                                'id': sym,
                                'symbol': sym,
                                'group': grp,
                                'price': round(price, 2),
                                'chgPct': round(chg, 2),
                                'val': max(4, min(18, rvol / 4.5)),
                            })
                        except Exception:
                            pass
                except Exception:
                    pass
            src = 'US Equities & ETFs (60D daily return Pearson correlation network)'

        links = []
        id_map = {n['symbol']: n['id'] for n in nodes}
        keys = list(series.keys())
        for i in range(len(keys)):
            for j in range(i + 1, len(keys)):
                r = _pearson(series[keys[i]], series[keys[j]])
                if abs(r) >= 0.48:
                    links.append({
                        'source': id_map[keys[i]],
                        'target': id_map[keys[j]],
                        'corr': round(r, 3),
                    })
        return {
            'mode': m,
            'source': src,
            'updated': datetime.now(timezone.utc).isoformat(),
            'threshold': 0.48,
            'nodes': nodes,
            'links': links,
        }

    return _qcached(f'network:{m}', 300, build)


def quant_market3d(srv):
    def build():
        items = []
        try:
            hm = srv.heatmap_data() or []
            if isinstance(hm, dict):
                hm = hm.get('items') or hm.get('stocks') or []
            valid = []
            for x in hm:
                if not isinstance(x, dict):
                    continue
                sym_k = x.get('s') or x.get('symbol')
                px = x.get('last') if x.get('last') is not None else x.get('price')
                cp = x.get('changePct') if x.get('changePct') is not None else (x.get('chgPct') if x.get('chgPct') is not None else x.get('chg'))
                if sym_k and px is not None and cp is not None:
                    valid.append((sym_k, x.get('sec') or x.get('sector') or 'Equity', float(px), float(cp), float(x.get('w') or x.get('mktCap') or 1)))
            valid.sort(key=lambda t: t[4], reverse=True)
            for sym_k, sec, px, cp, w in valid[:32]:
                items.append({'symbol': sym_k, 'sector': sec, 'assetType': 'equity', 'price': px, 'chgPct': round(cp, 2), 'weight': w})
        except Exception:
            pass

        if not items:
            # Fast live fallback using CNBC batch quotes for 24 flagship US equities/ETFs
            try:
                eq_list = [
                    ('SPY','Index'),('QQQ','Index'),('NVDA','Tech'),('AAPL','Tech'),('MSFT','Tech'),
                    ('AVGO','Tech'),('AMD','Tech'),('ORCL','Tech'),('GOOGL','Comm'),('META','Comm'),
                    ('NFLX','Comm'),('AMZN','Cons'),('TSLA','Cons'),('WMT','Cons'),('JPM','Fin'),
                    ('V','Fin'),('COIN','Fin'),('GS','Fin'),('XOM','Energy'),('CVX','Energy'),
                    ('LLY','Health'),('UNH','Health'),('GLD','Macro'),('TLT','Macro'),
                ]
                qm = srv.get_quotes([s for s, _ in eq_list]) or {}
                for s, sec in eq_list:
                    q = qm.get(s)
                    cp = q.get('changePct') if q and q.get('changePct') is not None else (q.get('chgPct') if q else None)
                    if q and q.get('last') is not None and cp is not None:
                        items.append({'symbol': s, 'sector': sec, 'assetType': 'equity', 'price': float(q['last']), 'chgPct': round(float(cp), 2), 'weight': 10.0})
            except Exception:
                pass

        # Add top 8 live crypto pairs from Binance Data API (with Binance.US fallback)
        try:
            syms_q = urllib.parse.quote(json.dumps([p for p, _ in CRYPTO_NET_SYMS[:8]], separators=(',', ':')))
            crows = None
            for host in ('https://data-api.binance.vision', 'https://api.binance.us'):
                try:
                    crows = _get_json(f'{host}/api/v3/ticker/24hr?symbols={syms_q}', timeout=6)
                    if isinstance(crows, list) and crows:
                        break
                except Exception:
                    continue
            for r in (crows or []):
                items.append({
                    'symbol': r['symbol'].replace('USDT', ''),
                    'sector': 'Crypto',
                    'assetType': 'crypto',
                    'price': float(r.get('lastPrice') or 0),
                    'chgPct': round(float(r.get('priceChangePercent') or 0), 2),
                    'weight': max(1.0, float(r.get('quoteVolume') or 0) / 1e7),
                })
        except Exception:
            pass

        return {
            'source': 'CNBC S&P 500 Live Quotes + Binance Public Data API (24h)',
            'updated': datetime.now(timezone.utc).isoformat(),
            'items': items,
        }

    return _qcached('market3d', 60, build)
