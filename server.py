#!/usr/bin/env python3
"""
Phố Wall Desk - local server (stdlib only, no pip install needed).
Serves ./public and a small JSON API that proxies FREE public US-market sources:
  quotes .......... CNBC public quote web-service
  news ............ public RSS (CNBC, MarketWatch, Seeking Alpha, Google News per-ticker) + Nasdaq news
  history/options . Nasdaq public api (historical prices, option chains, earnings calendar, screener)
  filings ......... SEC EDGAR (13F holdings, XBRL company facts)  -> set SEC_UA env var to your contact
  congress ........ US House Clerk periodic-transaction-report index + PDFs
  candles ......... /api/bars (CNBC intraday + Nasdaq daily) for the real-time Lightweight Charts view
  live prices ..... (optional) Finnhub websocket, enabled by env FINNHUB_API_KEY -> /api/live, /api/live/stream (SSE)
Run:  python3 server.py [port]
"""
import sys, os, re, json, math, time, gzip, io, zipfile, subprocess, tempfile, threading, traceback
import urllib.request, urllib.parse, urllib.error, ssl, http.cookiejar
import xml.etree.ElementTree as ET
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from collections import OrderedDict
from memory_cache import MemoryCache

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ROOT, 'public')
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get('PORT', 8080))
def _load_dotenv():
    """Optional local .env (KEY=value per line) so a key can live next to server.py; real environment variables win."""
    p = os.path.join(ROOT, '.env')
    if not os.path.isfile(p): return
    try:
        for line in open(p, encoding='utf-8-sig'):
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line: continue
            k, v = line.split('=', 1)
            k = k.strip().replace('export ', '').strip(); v = v.strip().strip('"').strip("'")
            if k and v and not os.environ.get(k): os.environ[k] = v
    except Exception:
        pass
_load_dotenv()
BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
SEC_UA = os.environ.get('SEC_UA', 'PhoWallDesk/1.0 personal-use contact@example.com')

MAX_STALE = 900  # seconds a stale cache entry may be served after an upstream failure


class LoadingError(RuntimeError):
    """Raised when a heavy endpoint has no cached value yet; the handler returns HTTP 202."""


def _ssl_context():
    """Verified TLS context. python.org macOS builds often lack CA certs until
    'Install Certificates.command' (or pip install certifi) is run; load system
    certs as a fallback. Verification stays on."""
    ctx = ssl.create_default_context()
    try:
        import certifi
        ctx.load_verify_locations(cafile=certifi.where())
        return ctx
    except Exception:
        pass
    if sys.platform == 'darwin':
        for path in (
            '/etc/ssl/cert.pem',
            '/private/etc/ssl/cert.pem',
            '/usr/local/etc/openssl@3/cert.pem',
            '/opt/homebrew/etc/openssl@3/cert.pem',
        ):
            if os.path.isfile(path):
                try:
                    ctx.load_verify_locations(cafile=path)
                    return ctx
                except Exception:
                    continue
    return ctx

SSL_CTX = _ssl_context()

# ---------------------------------------------------------------- helpers
# Leave headroom for both services, network buffers and provider parsing in the 512 MiB container.
_cache = MemoryCache(max_bytes=64 * 1024**2, max_entries=512)
_cache_err = OrderedDict()  # key -> timestamp of last failed refresh
MAX_REFRESH_ERRORS = 512
MAX_UPSTREAM_BYTES = 32 * 1024**2
_unchecked_seeds = set()
_inflight = {}           # key -> {'ev': Event, 'err': Exception|None}
_lock = threading.Lock()
_tl = threading.local()
DATA_DIR = os.path.join(ROOT, 'data')

def _http_header_value(v):
    """HTTP/1.1 header values must be latin-1. Quote anything else so send_header
    cannot UnicodeEncodeError and reset the socket (Node then returns 502 'dang khoi dong')."""
    s = '' if v is None else str(v)
    s = s.replace(chr(13), ' ').replace(chr(10), ' ')
    try:
        s.encode('latin-1')
        return s
    except UnicodeEncodeError:
        return urllib.parse.quote(s)


def _note(fetched, stale):
    m = getattr(_tl, 'meta', None)
    if m is None: return
    m['fetched'] = fetched if m['fetched'] is None else min(m['fetched'], fetched)
    m['stale'] = m['stale'] or stale

def _disk_path(key):
    safe = re.sub(r'[^A-Za-z0-9._+-]+', '_', key)[:100]
    return os.path.join(DATA_DIR, 'cache-' + safe + '.json')

def _disk_read(key):
    try:
        d = json.load(open(_disk_path(key), encoding='utf-8'))
        if d.get('key') == key and 't' in d and 'v' in d:
            return d['t'], d['v']
    except Exception:
        pass
    return None

def _disk_write(key, t, v):
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        p = _disk_path(key); tmp = p + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump({'key': key, 't': t, 'v': v}, f, ensure_ascii=False, separators=(',', ':'))
        os.replace(tmp, p)
    except Exception:
        pass

def hydrate_persistent_cache():
    """Load the committed default snapshots. Last-good files are read on demand."""
    if not os.path.isdir(DATA_DIR): return 0
    n = 0
    n += _hydrate_liquidity_seed()
    n += _hydrate_flow_seed()
    n += _hydrate_json_seed('gex_seed.json', 'gex:SPY', lambda d: isinstance(d, dict) and d.get('strikes'))
    # data/gex/<SYM>.json is loaded on demand in _gex_last_good (keeps Render memory small).
    n += _hydrate_json_seed('rrg_seed.json', 'rrg:' + ','.join(SECTORS), lambda d: isinstance(d, dict) and d.get('series'))
    n += _hydrate_json_seed('screener_seed.json', 'screener:all', lambda d: isinstance(d, list) and len(d) >= 20)
    n += _hydrate_json_seed('internals_seed.json', 'internals', lambda d: isinstance(d, dict) and d.get('universe'))
    return n

def _load_liquidity_seed():
    path = os.path.join(DATA_DIR, 'liquidity_seed.json')
    try:
        d = json.load(open(path, encoding='utf-8'))
    except Exception:
        return None
    rows = d.get('rows') or []
    if len(rows) < 8: return None
    keep = ('source', 'sourceId', 'rows', 'latest', 'chg4w', 'units', 'latestTga', 'latestRrp')
    out = {k: d[k] for k in keep if k in d}
    out['seed'] = True
    return out

def _liquidity_seed_timestamp(d):
    try:
        asof = (d or {}).get('asof') or ((d or {}).get('latest') or {}).get('d')
        return datetime.strptime(asof, '%Y-%m-%d').replace(tzinfo=timezone.utc).timestamp()
    except Exception:
        return time.time() - 8 * 86400

def _hydrate_liquidity_seed():
    """Committed seed so /api/liquidity never starts empty after a deploy or disk wipe."""
    d = _load_liquidity_seed()
    if not d: return 0
    t = _liquidity_seed_timestamp(d)
    with _lock:
        cur = _cache.get('liquidity')
        if cur is None or cur[0] < t:
            _cache['liquidity'] = (t, d)
            _unchecked_seeds.add('liquidity')
            return 1
    return 0

def _load_flow_seed():
    path = os.path.join(DATA_DIR, 'flow_seed.json')
    try:
        d = json.load(open(path, encoding='utf-8'))
    except Exception:
        return None
    rows = d.get('rows') or []
    if not rows:
        return None
    return d

def _flow_seed_timestamp(d):
    if isinstance(d, dict) and d.get('asOf'):
        return _seed_timestamp(d)
    try:
        asof = (d or {}).get('asof')
        return datetime.strptime(asof, '%Y-%m-%d').replace(tzinfo=timezone.utc).timestamp()
    except Exception:
        return time.time() - 8 * 86400

def _hydrate_flow_seed():
    """Committed last-good unusual-options snapshot so /api/flow is never an empty 403 hole after deploy."""
    d = _load_flow_seed()
    if not d: return 0
    rows = d.get('rows') or []
    syms = d.get('symbols') or FLOW_DEFAULT.split(',')
    # FLOW_DEFAULT is defined later; fall back to the seed's own symbol list or a literal.
    key_syms = ','.join(s.strip().upper() for s in syms if str(s).strip())
    t = _flow_seed_timestamp(d)
    n = 0
    with _lock:
        for key in ('flow:' + key_syms,):
            cur = _cache.get(key)
            if cur is None or (not cur[1] and rows) or cur[0] < t:
                _cache[key] = (t, rows)
                _unchecked_seeds.add(key)
                n += 1
    return n

def _seed_timestamp(d):
    if not isinstance(d, dict):
        return time.time() - 8 * 86400
    for key in ('asOf', 'asof', 'date'):
        val = d.get(key)
        if not val:
            continue
        sval = str(val)
        if sval.endswith('Z') and len(sval) >= 20:
            try:
                return datetime.strptime(sval[:19], '%Y-%m-%dT%H:%M:%S').replace(tzinfo=timezone.utc).timestamp()
            except Exception:
                pass
        try:
            return datetime.fromisoformat(sval.replace('Z', '')[:19]).timestamp()
        except Exception:
            pass
        try:
            return datetime.strptime(str(val)[:10], '%Y-%m-%d').replace(tzinfo=timezone.utc).timestamp()
        except Exception:
            pass
    return time.time() - 8 * 86400

def _hydrate_json_seed(filename, cache_key, validate):
    """Load a committed last-good snapshot so a page never starts empty after deploy."""
    path = os.path.join(DATA_DIR, filename)
    try:
        d = json.load(open(path, encoding='utf-8'))
    except Exception:
        return 0
    payload = d.get('payload', d)
    if not validate(payload):
        return 0
    t = _seed_timestamp(d if isinstance(d, dict) else {})
    with _lock:
        cur = _cache.get(cache_key)
        if cur is None or cur[0] < t:
            _cache[cache_key] = (t, payload)
            _unchecked_seeds.add(cache_key)
            return 1
    return 0


def _cache_get(key, load_disk=False):
    with _lock:
        hit = _cache.get(key)
        check_disk = load_disk and (hit is None or key in _unchecked_seeds)
    if check_disk:
        disk = _disk_read(key)
        with _lock:
            _unchecked_seeds.discard(key)
            cur = _cache.get(key)
            if disk and (cur is None or cur[0] < disk[0]):
                _cache[key] = disk
                hit = disk
            else:
                hit = cur
    return hit

def _record_refresh_error(key, at):
    _cache_err[key] = at
    _cache_err.move_to_end(key)
    if len(_cache_err) > MAX_REFRESH_ERRORS:
        _cache_err.popitem(last=False)

def _refresh_async(key, fn, persist):
    """Single-flight background (or joined) refresh. Returns the job dict."""
    with _lock:
        job = _inflight.get(key)
        if job: return job
        job = {'ev': threading.Event(), 'err': None}
        _inflight[key] = job
    def run():
        try:
            val = fn()
            t = time.time()
            skip = False
            with _lock:
                prev = _cache.get(key)
                # Keep last-good non-empty snapshots (e.g. options flow) instead of persisting a successful empty list
                if (val == [] or val == {}) and prev and prev[1]:
                    _record_refresh_error(key, t)
                    skip = True
                else:
                    _cache[key] = (t, val)
                    job['result'] = (t, val)
                    _cache_err.pop(key, None)
            if not skip and persist:
                _disk_write(key, t, val)
        except Exception as e:
            job['err'] = e
            with _lock:
                _record_refresh_error(key, time.time())
        finally:
            with _lock:
                if _inflight.get(key) is job: _inflight.pop(key, None)
            job['ev'].set()
    threading.Thread(target=run, daemon=True, name='cache:' + str(key)[:40]).start()
    return job

def cached(key, ttl, fn, persist=False, max_stale=None, bg_refresh=False, wait=None):
    """Cache `fn()` for `ttl` seconds.

    persist: also write last-good to data/cache-*.json (survives process restart if the disk stays).
    max_stale: after ttl, last-good may still be served this many seconds (flagged stale on failure).
               Default MAX_STALE. A negative value means 'serve last-good forever'.
    bg_refresh: if last-good exists, return it immediately and refresh in the background when past ttl.
    wait: on a cold miss, wait this many seconds for an in-flight refresh, then raise LoadingError (HTTP 202).
          Default None waits until the refresh finishes (legacy blocking behaviour).
    """
    if max_stale is None: max_stale = MAX_STALE
    now = time.time()
    hit = _cache_get(key, load_disk=persist)

    def age_state(h, at=now):
        if not h: return None
        age = at - h[0]
        if age < ttl: return 'fresh'
        if max_stale < 0 or age < ttl + max_stale: return 'stale'
        return 'expired'

    state = age_state(hit)
    if state == 'fresh':
        _note(hit[0], False); return hit[1]
    if state in ('stale', 'expired') and bg_refresh and hit:
        _refresh_async(key, fn, persist)
        with _lock: failed = key in _cache_err
        _note(hit[0], True if failed else False)
        return hit[1]

    job = _refresh_async(key, fn, persist)
    if wait is None: job['ev'].wait()
    else: job['ev'].wait(wait)
    hit2 = _cache_get(key, load_disk=persist)
    result = job.get('result') if job['ev'].is_set() else None
    if result and (hit2 is None or hit2[0] < result[0]):
        hit2 = result
    st2 = age_state(hit2, time.time())
    if st2 in ('fresh', 'stale'):
        _note(hit2[0], st2 != 'fresh'); return hit2[1]
    if hit and (st2 == 'expired' or age_state(hit, time.time()) in ('stale', 'expired', 'fresh')):
        # last-good fallback (even if formally expired) rather than failing the request
        _note(hit[0], True); return hit[1]
    if not job['ev'].is_set():
        raise LoadingError('Đang tải dữ liệu, vui lòng đợi vài giây…')
    if job['err']: raise job['err']
    raise LoadingError('Đang tải dữ liệu, vui lòng đợi vài giây…')

def _ua_list(ua):
    out, seen = [], set()
    for u in (ua, SEC_UA, BROWSER_UA, 'PhoWallDesk/1.0 (+https://elevategears.com)'):
        if u and u not in seen:
            out.append(u); seen.add(u)
    return out

def http_get(url, ua=BROWSER_UA, headers=None, timeout=25, raw=False):
    """GET with browser-like headers and UA fallbacks.

    Some official sources (FRED, Fed, Nasdaq) 403 or stall Chrome-like UAs from
    datacenter IPs; a short app UA often works, and vice versa. Rotate on 401/403/429
    and on timeouts for known picky hosts, without changing the call sites.
    """
    host = urllib.parse.urlparse(url).netloc.lower()
    prefer_short = any(h in host for h in ('stlouisfed.org', 'federalreserve.gov', 'newyorkfed.org', 'treasury.gov'))
    start_ua = SEC_UA if (prefer_short and ua == BROWSER_UA) else ua
    last = None
    for i, u in enumerate(_ua_list(start_ua)[:3]):
        h = {'User-Agent': u, 'Accept': '*/*', 'Accept-Encoding': 'gzip',
             'Accept-Language': 'en-US,en;q=0.9'}
        if headers: h.update(headers)
        req = urllib.request.Request(url, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as r:
                data = r.read(MAX_UPSTREAM_BYTES + 1)
                if len(data) > MAX_UPSTREAM_BYTES:
                    raise ValueError('Phản hồi nguồn dữ liệu vượt quá giới hạn kích thước.')
                if r.headers.get('Content-Encoding') == 'gzip':
                    with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
                        data = compressed.read(MAX_UPSTREAM_BYTES + 1)
                    if len(data) > MAX_UPSTREAM_BYTES:
                        raise ValueError('Phản hồi giải nén vượt quá giới hạn kích thước.')
            return data if raw else data.decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 429 and i < 2:
                ra = e.headers.get('Retry-After') if e.headers else None
                try:
                    delay = min(15, max(1, int(ra)))
                except (TypeError, ValueError):
                    delay = 1.5 * (i + 1)
                time.sleep(delay)
                continue
            if e.code in (401, 403) and i < 2:
                continue
            raise
        except Exception as e:
            last = e
            if prefer_short and i < 2:
                continue
            raise
    raise last

def jget(url, **kw):
    hdrs = {'Accept': 'application/json, text/plain, */*'}
    if kw.get('headers'):
        hdrs.update(kw.pop('headers'))
    return json.loads(http_get(url, headers=hdrs, **kw))

def num(s, default=None):
    if s is None: return default
    if isinstance(s, (int, float)): return float(s)
    s = str(s).replace(',', '').replace('$', '').replace('%', '').replace('+', '').strip()
    if s in ('', '--', 'N/A', 'null', 'None'): return default
    try: return float(s)
    except ValueError: return default

# ---------------------------------------------------------------- quotes (CNBC)
INDEX_SYMS = ['.SPX', '.IXIC', '.DJI', '.RUT', '.VIX']
def cnbc_symbol(s):
    s = s.strip().upper()
    if s in ('SPX', '^GSPC'): return '.SPX'
    if s in ('NDX',): return '.NDX'
    if s in ('DJI', '^DJI'): return '.DJI'
    if s in ('IXIC', '^IXIC'): return '.IXIC'
    if s in ('VIX', '^VIX'): return '.VIX'
    if s in ('RUT', '^RUT'): return '.RUT'
    return s.replace('-', '.') if re.match(r'^[A-Z]{1,5}-[A-Z]$', s) else s

def get_quotes(symbols):
    alias = {}
    cleaned = []
    for s in symbols:
        s = s.strip()
        if s.upper().startswith('FUT:'):
            real = fut_symbol(s[4:].upper()); alias[real] = s.upper(); cleaned.append(real)
        elif s: cleaned.append(s)
    symbols = cleaned
    syms = [cnbc_symbol(s) for s in symbols if s.strip()][:100]
    if not syms: return {}
    key = 'q:' + ','.join(sorted(syms))
    def go():
        url = ('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=' +
               urllib.parse.quote('|'.join(syms), safe='|.@=^') +
               '&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1')
        d = jget(url)
        out = {}
        fq = d.get('FormattedQuoteResult', {}).get('FormattedQuote', [])
        if isinstance(fq, dict): fq = [fq]
        for q in fq:
            if q.get('code') not in (0, '0', None) and not q.get('last'): continue
            ext = q.get('ExtendedMktQuote') or {}
            ev = q.get('EventData') or {}
            sym = q.get('symbol')
            out[sym] = {
                'symbol': sym, 'name': q.get('name') or q.get('shortName'), 'realTime': q.get('realTime'), 'type': q.get('type'),
                'exchange': q.get('exchange'), 'last': num(q.get('last')), 'change': num(q.get('change')),
                'changePct': num(q.get('change_pct')), 'open': num(q.get('open')), 'high': num(q.get('high')),
                'low': num(q.get('low')), 'prevClose': num(q.get('previous_day_closing')),
                'volume': q.get('volume_alt') or q.get('volume'), 'time': q.get('last_time'),
                'mktStatus': q.get('curmktstatus'), 'yrHigh': num(q.get('yrhiprice')), 'yrLow': num(q.get('yrloprice')),
                'pe': num(q.get('pe')), 'eps': num(q.get('eps')), 'mktCap': q.get('mktcapView'),
                'beta': num(q.get('beta')), 'divYield': q.get('dividendyield'), 'fwdPe': num(q.get('fpe')),
                'revTTM': q.get('revenuettm'), 'netMargin': q.get('NETPROFTTM'), 'roe': q.get('ROETTM'),
                'avgVol10d': q.get('tendayavgvol'), 'nextEarnings': ev.get('next_earnings_date'),
                'ext': ({'type': ext.get('type'), 'last': num(ext.get('last')), 'change': num(ext.get('change')),
                         'changePct': num(ext.get('change_pct')), 'time': ext.get('last_time')} if ext else None),
            }
        for real, al in alias.items():
            root, code, yy = real[:-3], real[-3], real[-2:]
            for k in (real, f'@{root}{yy}{code}'):
                if k in out:
                    out[al] = dict(out[k], symbol=al, name=FUT_NAMES.get(al[4:], out[k].get('name')) + ' (' + real + ')'); break
        return out
    return cached(key, 5, go)

# ---------------------------------------------------------------- news (RSS)
FEEDS = {
    'top':        [('CNBC', 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114')],
    'markets':    [('CNBC', 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258'),
                   ('MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_marketpulse')],
    'investing':  [('CNBC', 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=15839069')],
    'economy':    [('CNBC', 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258'),
                   ('CNBC', 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664')],
    'tech':       [('CNBC', 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910')],
    'marketwatch':[('MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_topstories')],
    'squawk':     [('MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_realtimeheadlines'),
                   ('MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_marketpulse'),
                   ('Seeking Alpha', 'https://seekingalpha.com/market_currents.xml')],
    'seekingalpha':[('Seeking Alpha', 'https://seekingalpha.com/market_currents.xml')],
}
FEEDS['all'] = FEEDS['top'] + FEEDS['markets'][1:] + FEEDS['investing'] + FEEDS['tech'] + FEEDS['marketwatch'] + FEEDS['seekingalpha']
NS = {'media': 'http://search.yahoo.com/mrss/', 'dc': 'http://purl.org/dc/elements/1.1/', 'content': 'http://purl.org/rss/1.0/modules/content/'}

def strip_html(s):
    return unescape(re.sub(r'<[^>]+>', '', s or '')).strip()

def parse_rss(xml_text, source):
    root = ET.fromstring(xml_text.encode('utf-8'))
    items = []
    for it in root.iter('item'):
        g = lambda t: (it.findtext(t) or '').strip()
        img = None
        for tag in ('{%s}content' % NS['media'], '{%s}thumbnail' % NS['media']):
            e = it.find(tag)
            if e is not None and e.get('url'): img = e.get('url'); break
        if not img:
            enc = it.find('enclosure')
            if enc is not None and (enc.get('type') or '').startswith('image'): img = enc.get('url')
        if not img:
            m = re.search(r'<img[^>]+src="([^"]+)"', g('description'))
            if m: img = m.group(1)
        try:
            ts = parsedate_to_datetime(g('pubDate')).astimezone(timezone.utc)
        except Exception:
            ts = datetime.now(timezone.utc)
        src = source
        s_el = it.find('source')
        if s_el is not None and s_el.text: src = s_el.text.strip()
        title = strip_html(g('title'))
        items.append({'title': title, 'link': g('link'), 'source': src,
                      'published': ts.isoformat(), 'ts': ts.timestamp(),
                      'summary': strip_html(g('description'))[:260], 'image': img})
    return items

def fetch_feed(name, url):
    def go():
        return parse_rss(http_get(url, timeout=15), name)
    try:
        return cached('rss:' + url, 120, go)
    except Exception:
        return []

def get_news(feed='top', symbol=None, limit=40):
    if symbol:
        q = urllib.parse.quote_plus(f'{symbol} stock')
        url = f'https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en'
        srcs = [('Google News', url)]
        key = 'news:sym:' + symbol
    else:
        srcs = FEEDS.get(feed, FEEDS['top']); key = 'news:' + feed
    def go():
        seen, out = set(), []
        for name, url in srcs:
            for it in fetch_feed(name, url):
                k = re.sub(r'\W+', '', it['title'].lower())[:60]
                if k in seen or not it['title']: continue
                seen.add(k); out.append(it)
        out.sort(key=lambda x: -x['ts'])
        return out
    return attach_news_vi(cached(key, 60, go)[:limit])

# ---------------------------------------------------------------- news vi (titles + summaries, background, cached)
# Free, no-key: Google translate_a/single (POST client=gtx) -> MyMemory -> Lingva.
# /api/news stays fast: original English is returned until a translation is cached.
import hashlib
from collections import deque

_TR_DIR = os.path.join(ROOT, 'data')
_TR_PATH = os.path.join(_TR_DIR, 'news-vi-cache.json')
_TR_MAX = 12000
_TR_INTERVAL = 0.35
_TR_FAIL_TTL = 1800
_TR_SEP = '\n\u2063\n'
_VI_RE = re.compile(r'[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]', re.I)
_TR_SKIP_CAPS = {
    'THE','AND','FOR','OF','TO','IN','ON','OR','AN','AT','BY','IS','IT','BE','AS','SO','IF','NO','YES',
    'ALL','NEW','BIG','LOW','UP','OUT','OFF','NOW','MAY','BUT','NOT','ARE','WAS','HAS','HAD','ITS',
    'THAN','FROM','WITH','THIS','THAT','WILL','AFTER','BEFORE','OVER','UNDER','INTO','JUST','MORE',
    'MOST','LESS','HIGH','NEAR','NEXT','LAST','FIRST','A','I','WE','HE','SHE','THEY','YOU','OUR',
}
_TR_KEEP_RE = re.compile(
    r'\$[A-Za-z]{1,5}(?:\.[A-Z])?'
    r'|\$\d[\d,]*(?:\.\d+)?'
    r'|\b(?:S&P|S\s*&\s*P)\s*500\b'
    r'|\b(?:Nasdaq|NASDAQ)\s*-?\s*100\b'
    r'|\b(?:DJIA|Dow\s+Jones)\b'
    r'|\bRussell\s*2000\b'
    r'|\b[A-Z]{2,5}(?:\.[A-Z]{1,2})?\b'
)
_tr_mem = {}
_tr_lock = threading.RLock()
_tr_queue = deque()
_tr_queued = set()
_tr_last = 0.0
_tr_backoff_until = 0.0
_tr_fails = 0
_tr_dirty = 0
_tr_started = False
_tr_cv = threading.Condition(_tr_lock)

def _tr_norm(s):
    return re.sub(r'\s+', ' ', (s or '')).strip()

def _tr_hash(s):
    return hashlib.sha256(_tr_norm(s).encode('utf-8')).hexdigest()[:24]

def _tr_load():
    try:
        with open(_TR_PATH, encoding='utf-8') as f:
            data = json.load(f)
        items = data.get('items') if isinstance(data, dict) else None
        if not isinstance(items, dict): return
        now = time.time()
        with _tr_lock:
            for h, rec in items.items():
                if not isinstance(rec, dict) or not rec.get('src'): continue
                rec.setdefault('t', now)
                _tr_mem[h] = rec
    except Exception:
        pass

def _tr_save():
    global _tr_dirty
    with _tr_lock:
        items = dict(_tr_mem)
    if len(items) > _TR_MAX:
        items = dict(sorted(items.items(), key=lambda kv: kv[1].get('t', 0), reverse=True)[:_TR_MAX])
        with _tr_lock:
            _tr_mem.clear(); _tr_mem.update(items)
    try:
        os.makedirs(_TR_DIR, exist_ok=True)
        tmp = _TR_PATH + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump({'v': 1, 'items': items}, f, ensure_ascii=False, separators=(',', ':'))
        os.replace(tmp, _TR_PATH)
        with _tr_lock:
            _tr_dirty = 0
    except Exception:
        pass

def _tr_protect(text):
    held = []
    def repl(m):
        s = m.group(0)
        if s.isalpha() and s.upper() in _TR_SKIP_CAPS: return s
        held.append(s)
        return '[[T%d]]' % (len(held) - 1)
    return _TR_KEEP_RE.sub(repl, text), held

def _tr_unprotect(text, held):
    out = text or ''
    for i, s in enumerate(held):
        out = re.sub(r'\[\[\s*T%s\s*\]\]' % i, s, out)
    return out

def _tr_trivial(text):
    s = _tr_norm(text)
    if not s: return ''
    if len(s) < 8 or _VI_RE.search(s): return s
    if re.fullmatch(r'[\W\d_$]+', s): return s
    return None

class _TrRateLimit(Exception):
    pass

def _tr_http(url, data=None, timeout=12, headers=None):
    h = {'User-Agent': BROWSER_UA, 'Accept': '*/*', 'Accept-Encoding': 'gzip'}
    raw_data = None
    if data is not None:
        h['Content-Type'] = 'application/x-www-form-urlencoded'
        raw_data = data.encode() if isinstance(data, str) else data
    if headers: h.update(headers)
    req = urllib.request.Request(url, data=raw_data, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as r:
            body = r.read()
            if r.headers.get('Content-Encoding') == 'gzip':
                body = gzip.decompress(body)
            return r.status, body.decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise _TrRateLimit('HTTP 429')
        raise RuntimeError('HTTP %s' % e.code)

def _tr_parse_gtx(raw):
    data = json.loads(raw)
    if not data or not data[0]: raise RuntimeError('bad gtx payload')
    return ''.join(part[0] for part in data[0] if part and part[0])

def _tr_gtx_raw(payload):
    body = urllib.parse.urlencode({'client': 'gtx', 'sl': 'auto', 'tl': 'vi', 'dt': 't', 'q': payload})
    _, raw = _tr_http('https://translate.googleapis.com/translate_a/single', data=body, timeout=14)
    return _tr_parse_gtx(raw)

def _tr_gtx(texts):
    protected, holds = [], []
    for t in texts:
        p, h = _tr_protect(t)
        protected.append(p); holds.append(h)
    joined = _tr_gtx_raw(_TR_SEP.join(protected))
    parts = joined.split(_TR_SEP)
    if len(parts) != len(texts):
        parts = [p.strip() for p in re.split(r'\n\u2063\n|\n{1,2}\u2063\n{1,2}', joined)]
    if len(parts) != len(texts):
        raise RuntimeError('gtx batch split %s != %s' % (len(parts), len(texts)))
    out = []
    for part, held, src in zip(parts, holds, texts):
        vi = _tr_unprotect(part.strip(), held)
        out.append(vi or src)
    return out

def _tr_mymemory(text):
    if len(text.encode('utf-8')) > 500:
        text = text[:400].rsplit(' ', 1)[0] or text[:400]
    url = 'https://api.mymemory.translated.net/get?' + urllib.parse.urlencode({'q': text, 'langpair': 'en|vi'})
    _, raw = _tr_http(url, timeout=12)
    data = json.loads(raw)
    if int(data.get('responseStatus') or 0) != 200:
        raise RuntimeError('mymemory %s' % data.get('responseStatus'))
    vi = ((data.get('responseData') or {}).get('translatedText') or '').strip()
    if not vi or 'MYMEMORY WARNING' in vi.upper() or vi.upper().startswith('INVALID'):
        raise RuntimeError('mymemory empty')
    return vi

def _tr_lingva(text):
    q = urllib.parse.quote(text[:450], safe='')
    last = None
    for base in ('https://lingva.ml/api/v1/auto/vi/', 'https://translate.plausibility.cloud/api/v1/auto/vi/'):
        try:
            _, raw = _tr_http(base + q, timeout=10)
            vi = (json.loads(raw).get('translation') or '').strip()
            if vi: return vi
        except Exception as e:
            last = e
            continue
    raise RuntimeError('lingva failed: %s' % last)

def _tr_one(text):
    p, held = _tr_protect(text)
    last = None
    for fn in (_tr_gtx_raw, _tr_mymemory, _tr_lingva):
        try:
            vi = _tr_unprotect((fn(p) or '').strip(), held)
            if vi: return vi
        except _TrRateLimit:
            raise
        except Exception as e:
            last = e
            continue
    raise RuntimeError('all translators failed: %s' % last)

def _tr_store(src, vi):
    global _tr_dirty
    rec = {'src': _tr_norm(src), 'vi': vi, 't': time.time()}
    with _tr_lock:
        _tr_mem[_tr_hash(src)] = rec
        _tr_dirty += 1
        dirty = _tr_dirty
    if dirty >= 8:
        _tr_save()

def _tr_mark_fail(src):
    with _tr_lock:
        rec = _tr_mem.get(_tr_hash(src)) or {'src': _tr_norm(src)}
        rec['fail_at'] = time.time()
        rec['t'] = rec.get('t') or time.time()
        _tr_mem[_tr_hash(src)] = rec

def _tr_lookup(text):
    s = _tr_norm(text)
    triv = _tr_trivial(s)
    if triv is not None: return triv
    with _tr_lock:
        rec = _tr_mem.get(_tr_hash(s))
        if rec and rec.get('vi'):
            rec['t'] = time.time()
            return rec['vi']
    return None

def _tr_needs(text):
    s = _tr_norm(text)
    if _tr_trivial(s) is not None: return False
    with _tr_lock:
        rec = _tr_mem.get(_tr_hash(s))
        if rec and rec.get('vi'): return False
        if rec and rec.get('fail_at') and time.time() - rec['fail_at'] < _TR_FAIL_TTL:
            return False
    return True

def _tr_enqueue(texts):
    global _tr_started
    added, start = False, False
    with _tr_lock:
        for t in texts:
            s = _tr_norm(t)
            if not s or not _tr_needs(s) or s in _tr_queued: continue
            _tr_queued.add(s)
            _tr_queue.append(s)
            added = True
        if added:
            if not _tr_started:
                _tr_started = True
                start = True
            _tr_cv.notify()
    if start:
        threading.Thread(target=_tr_loop, daemon=True, name='news-vi').start()

def _tr_batch(texts):
    try:
        return list(zip(texts, _tr_gtx(texts)))
    except _TrRateLimit:
        raise
    except Exception:
        out = []
        for i, t in enumerate(texts):
            try:
                out.append((t, _tr_one(t)))
            except _TrRateLimit:
                for src, vi in out:
                    _tr_store(src, vi)
                _tr_enqueue(texts[i:])
                raise
            except Exception:
                _tr_mark_fail(t)
        return out

def _tr_loop():
    global _tr_last, _tr_backoff_until, _tr_fails
    while True:
        with _tr_cv:
            now = time.time()
            wait_bo = _tr_backoff_until - now
            batch = []
            if wait_bo <= 0:
                while _tr_queue and len(batch) < 12:
                    t = _tr_queue.popleft()
                    _tr_queued.discard(t)
                    if _tr_needs(t):
                        batch.append(t)
                        if sum(len(x) for x in batch) >= 1800:
                            break
            if not batch:
                _tr_cv.wait(timeout=min(1.0, wait_bo) if wait_bo > 0 else 0.5)
                continue
        gap = _TR_INTERVAL - (time.time() - _tr_last)
        if gap > 0: time.sleep(gap)
        try:
            pairs = _tr_batch(batch)
            _tr_last = time.time()
            for src, vi in pairs:
                if vi: _tr_store(src, vi)
            if _tr_dirty: _tr_save()
            _tr_fails = 0
            _tr_backoff_until = 0.0
        except _TrRateLimit:
            _tr_last = time.time()
            _tr_fails += 1
            _tr_backoff_until = time.time() + min(180, 8 * (2 ** min(_tr_fails, 4)))
            _tr_enqueue(batch)
        except Exception:
            _tr_last = time.time()
            for t in batch:
                _tr_mark_fail(t)

def attach_news_vi(items):
    """Copy news rows and attach title_vi / summary_vi when cached; enqueue the rest."""
    out, need = [], []
    for it in items:
        row = dict(it)
        title = _tr_norm(it.get('title') or '')
        summary = _tr_norm(it.get('summary') or '')
        if summary and summary == title:
            summary = ''
            row['summary'] = ''
        tv = _tr_lookup(title) if title else ''
        sv = _tr_lookup(summary) if summary else ''
        if title and tv is None: need.append(title)
        if summary and sv is None: need.append(summary)
        row['title_vi'] = tv
        row['summary_vi'] = sv
        row['translated'] = bool(title and tv)
        out.append(row)
    if need:
        _tr_enqueue(need)
    return out

_tr_load()

OG_HOSTS = ('cnbc.com', 'marketwatch.com', 'seekingalpha.com', 'barrons.com', 'wsj.com')
def og_image(url):
    host = urllib.parse.urlparse(url).netloc.lower()
    if not any(host == h or host.endswith('.' + h) for h in OG_HOSTS): raise RuntimeError('host not allowed')
    def go():
        html = http_get(url, timeout=12)[:200000]
        m = re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)', html) or \
            re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image', html)
        return {'image': unescape(m.group(1)) if m else None}
    return cached('og:' + url, 86400, go)

# ---------------------------------------------------------------- Nasdaq public api
_nasdaq_skip_until = 0
_nasdaq_skip_code = ''

def nasdaq_blocked():
    return time.time() < _nasdaq_skip_until

def nasdaq(path, timeout=25, skip_on_timeout=True):
    """Nasdaq public JSON. After a 403/429/timeout from a datacenter IP, skip further calls briefly
    so pages fall through to Yahoo/CNBC instead of hammering a blocked endpoint."""
    global _nasdaq_skip_until, _nasdaq_skip_code
    if nasdaq_blocked():
        raise RuntimeError('Nasdaq tạm bỏ qua (HTTP %s)' % _nasdaq_skip_code)
    try:
        return jget('https://api.nasdaq.com' + path, timeout=timeout, headers={
            'Accept': 'application/json, text/plain, */*',
            'Origin': 'https://www.nasdaq.com',
            'Referer': 'https://www.nasdaq.com/',
        })
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            _nasdaq_skip_until = time.time() + (180 if e.code == 429 else 600)
            _nasdaq_skip_code = str(e.code)
        raise
    except Exception as e:
        msg = str(e).lower()
        if skip_on_timeout and (isinstance(e, TimeoutError) or 'timed out' in msg or 'timeout' in msg):
            _nasdaq_skip_until = time.time() + 180
            _nasdaq_skip_code = 'timeout'
        raise

def asset_class(sym):
    # etf list used by the tools; everything else = stocks
    etfs = {'SPY','QQQ','IWM','DIA','XLK','XLF','XLE','XLV','XLY','XLP','XLI','XLB','XLU','XLRE','XLC','SMH','GLD','TLT','ARKK','VTI','VOO','IVV','SOXX','XBI','KRE','USO','SLV','HYG','LQD','EEM','EFA','VXX','UVXY','TQQQ','SQQQ','SPXL','SPXU','SOXL','SOXS','UPRO','SH','PSQ','IBIT','BITO','MAGS','GDX','UNG'}
    return 'etf' if sym.upper() in etfs else 'stocks'

def _history_rows(raw, sym=None):
    """Accept either a plain row list (legacy cache) or {'rows','source'}."""
    if isinstance(raw, dict) and 'rows' in raw:
        if sym:
            _HISTORY_SRC[sym] = raw.get('source') or _HISTORY_SRC.get(sym) or 'daily history'
        return raw['rows']
    return raw or []

def get_history(sym, days=800):
    sym = sym.upper()
    full = _history_rows(_history_full(sym), sym)
    cut = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d')
    return [r for r in full if r['d'] >= cut]

_HISTORY_SRC = {}

def history_source(sym):
    return _HISTORY_SRC.get((sym or '').upper()) or 'daily history'

def _hist_rows_ok(rows, min_n=40):
    if not isinstance(rows, list) or len(rows) < min_n:
        return False
    return all(isinstance(r, dict) and r.get('d') and r.get('c') is not None for r in rows[:5])

def _hist_sort(rows):
    out = [r for r in rows if r.get('d') and r.get('c') is not None]
    out.sort(key=lambda r: r['d'])
    # drop duplicate dates, keep last
    dedup = {}
    for r in out:
        dedup[r['d']] = r
    return [dedup[k] for k in sorted(dedup)]

def _hist_from_yahoo(sym, days=900):
    """Yahoo daily chart, preferably with a crumb session, otherwise the public chart URL."""
    ysym = sym.replace('.', '-')
    rng = '10y' if days > 1500 else ('5y' if days > 400 else '2y')
    url = 'https://query1.finance.yahoo.com/v8/finance/chart/%s?range=%s&interval=1d&events=div%%2Csplits&includePrePost=false' % (
        urllib.parse.quote(ysym), rng)
    result = None
    try:
        d = _yahoo_json(url)
        result = ((d.get('chart') or {}).get('result') or [None])[0]
    except Exception:
        result = None
    if not result:
        bars = _yahoo_chart(sym, '1d', rng)
        out = []
        for b in bars:
            try:
                day = ny_time(int(b['t'])).strftime('%Y-%m-%d')
            except Exception:
                continue
            out.append({'d': day, 'o': b['o'], 'h': b['h'], 'l': b['l'], 'c': b['c'], 'v': b.get('v') or 0})
        out = _hist_sort(out)
        if not _hist_rows_ok(out, 20):
            raise RuntimeError('Yahoo chart empty')
        return out
    q = ((result.get('indicators') or {}).get('quote') or [None])[0] or {}
    out = []
    for i, t in enumerate(result.get('timestamp') or []):
        o, h, l, c = q.get('open', [None])[i] if i < len(q.get('open') or []) else None, None, None, None
        try:
            o, h, l, c = q['open'][i], q['high'][i], q['low'][i], q['close'][i]
        except Exception:
            continue
        if None in (o, h, l, c):
            continue
        try:
            day = ny_time(int(t)).strftime('%Y-%m-%d')
        except Exception:
            continue
        vol = 0
        try:
            vol = float((q.get('volume') or [0])[i] or 0)
        except Exception:
            vol = 0
        out.append({'d': day, 'o': float(o), 'h': float(h), 'l': float(l), 'c': float(c), 'v': vol})
    out = _hist_sort(out)
    if not _hist_rows_ok(out, 20):
        raise RuntimeError('Yahoo crumb chart empty')
    return out

def _hist_from_cnbc(sym):
    """CNBC daily (or denser) chart ranges. Skip clearly weekly series."""
    best = []
    for rng in ('1Y', 'YTD', '5Y'):
        try:
            d = jget('https://ts-api.cnbc.com/harmony/app/charts/%s.json?symbol=%s' % (rng, urllib.parse.quote(cnbc_symbol(sym))))
        except Exception:
            continue
        raw = ((d.get('barData') or {}).get('priceBars')) or []
        rows = []
        for r in raw:
            try:
                t = int(r['tradeTimeinMills']) // 1000
                day = ny_time(t).strftime('%Y-%m-%d')
                rows.append({'d': day, 'o': float(r['open']), 'h': float(r['high']), 'l': float(r['low']),
                             'c': float(r['close']), 'v': float(r.get('volume') or 0)})
            except (KeyError, ValueError, TypeError):
                continue
        rows = _hist_sort(rows)
        if len(rows) < 40:
            continue
        # median calendar gap: daily ~1, weekly ~7
        gaps = [(datetime.strptime(rows[i]['d'], '%Y-%m-%d') - datetime.strptime(rows[i - 1]['d'], '%Y-%m-%d')).days
                for i in range(1, len(rows))]
        gaps.sort()
        median = gaps[len(gaps) // 2] if gaps else 99
        if median <= 3 and len(rows) > len(best):
            best = rows
    if not _hist_rows_ok(best, 40):
        raise RuntimeError('CNBC daily history empty')
    return best

def _hist_from_stooq(sym):
    s = sym.lower().replace('.', '-')
    if s.endswith('-usd'):
        st = s  # e.g. btc-usd
    else:
        st = s + '.us'
    text = http_get('https://stooq.com/q/d/l/?s=%s&i=d' % urllib.parse.quote(st), timeout=20)
    if text.lstrip().startswith('<') or 'Date' not in text[:80]:
        raise RuntimeError('Stooq blocked or empty')
    out = []
    for line in text.strip().splitlines()[1:]:
        parts = line.split(',')
        if len(parts) < 6 or not re.match(r'\d{4}-\d{2}-\d{2}$', parts[0]):
            continue
        try:
            o, h, l, c = float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4])
            v = float(parts[5] or 0)
        except (ValueError, TypeError):
            continue
        out.append({'d': parts[0], 'o': o, 'h': h, 'l': l, 'c': c, 'v': v})
    out = _hist_sort(out)
    if not _hist_rows_ok(out, 40):
        raise RuntimeError('Stooq history short')
    return out

def _hist_from_finnhub(sym, days=900):
    key = globals().get('FINNHUB_KEY') or os.environ.get('FINNHUB_API_KEY', '').strip()
    if not key:
        raise RuntimeError('no Finnhub key')
    rest = globals().get('FINNHUB_REST') or os.environ.get('FINNHUB_REST_URL', 'https://finnhub.io/api/v1')
    to = int(time.time()); fr = to - int(days) * 86400
    url = rest + '/stock/candle?symbol=%s&resolution=D&from=%d&to=%d' % (urllib.parse.quote(sym), fr, to)
    req = urllib.request.Request(url, headers={'X-Finnhub-Token': key, 'User-Agent': 'PhoWallDesk/1.0', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=20, context=SSL_CTX) as r:
        d = json.loads(r.read().decode('utf-8', 'replace'))
    if (d or {}).get('s') != 'ok':
        raise RuntimeError('Finnhub candle %s' % ((d or {}).get('s') or 'empty'))
    out = []
    for i, t in enumerate(d.get('t') or []):
        try:
            day = ny_time(int(t)).strftime('%Y-%m-%d')
            out.append({'d': day, 'o': float(d['o'][i]), 'h': float(d['h'][i]), 'l': float(d['l'][i]),
                        'c': float(d['c'][i]), 'v': float((d.get('v') or [0])[i] or 0)})
        except Exception:
            continue
    out = _hist_sort(out)
    if not _hist_rows_ok(out, 20):
        raise RuntimeError('Finnhub history short')
    return out

def _hist_from_coinbase(sym):
    product = {'BTC-USD': 'BTC-USD', 'ETH-USD': 'ETH-USD'}.get(sym)
    if not product:
        raise RuntimeError('not a Coinbase pair')
    raw = json.loads(http_get('https://api.exchange.coinbase.com/products/%s/candles?granularity=86400' % product, timeout=20))
    out = []
    for row in raw or []:
        try:
            t, low, high, open_, close, vol = row[:6]
            day = datetime.fromtimestamp(int(t), timezone.utc).strftime('%Y-%m-%d')
            out.append({'d': day, 'o': float(open_), 'h': float(high), 'l': float(low), 'c': float(close), 'v': float(vol or 0)})
        except Exception:
            continue
    out = _hist_sort(out)
    if not _hist_rows_ok(out, 20):
        raise RuntimeError('Coinbase candles short')
    return out

def _hist_from_nasdaq(sym):
    to = datetime.now(); fr = to - timedelta(days=900)
    d = nasdaq(f"/api/quote/{urllib.parse.quote(sym)}/historical?assetclass={asset_class(sym)}&fromdate={fr:%Y-%m-%d}&limit=9999&todate={to:%Y-%m-%d}")
    rows = ((d.get('data') or {}).get('tradesTable') or {}).get('rows') or []
    out = []
    for r in rows:
        try:
            dt = datetime.strptime(r['date'], '%m/%d/%Y')
        except Exception:
            continue
        out.append({'d': dt.strftime('%Y-%m-%d'), 'o': num(r['open']), 'h': num(r['high']), 'l': num(r['low']),
                    'c': num(r['close']), 'v': num(r['volume'], 0)})
    out = _hist_sort(out)
    if not _hist_rows_ok(out, 40):
        raise RuntimeError('Nasdaq history empty')
    return out

def _history_full(sym):
    """Shared daily history for /api/history, /api/bars 1D/1W, RRG, technicals, DMA and correlation.

    Live-first fallbacks: Yahoo (crumb) → Finnhub → CNBC → Stooq → Nasdaq last.
    Crypto (BTC-USD, ETH-USD) uses Yahoo then Coinbase. Last-good is persisted on disk.
    """
    sym = (sym or '').upper().strip()
    def go():
        errors = []
        crypto = sym in ('BTC-USD', 'ETH-USD')
        chain = [('Yahoo Finance', lambda: _hist_from_yahoo(sym, 900))]
        if crypto:
            chain.append(('Coinbase Exchange', lambda: _hist_from_coinbase(sym)))
        else:
            chain.append(('Finnhub', lambda: _hist_from_finnhub(sym, 900)))
            chain.append(('CNBC chart', lambda: _hist_from_cnbc(sym)))
            chain.append(('Stooq', lambda: _hist_from_stooq(sym)))
            if not nasdaq_blocked():
                chain.append(('Nasdaq historical prices', lambda: _hist_from_nasdaq(sym)))
        for name, fn in chain:
            try:
                rows = fn()
            except Exception as e:
                errors.append('%s: %s' % (name, e))
                continue
            if _hist_rows_ok(rows, 20 if crypto else 40):
                _HISTORY_SRC[sym] = name
                return {'rows': rows, 'source': name}
            errors.append('%s: too few rows (%s)' % (name, len(rows) if rows else 0))
        raise RuntimeError('Không lấy được lịch sử giá %s (%s)' % (sym, '; '.join(errors)[:280]))
    return cached('hist:' + sym, 1800, go, persist=True, max_stale=14 * 86400, bg_refresh=True)

# ---------------------------------------------------------------- candles for the real-time chart (CNBC intraday + Nasdaq daily)
BAR_TFS = {'1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '1D': 86400, '1W': 604800}

def _cnbc_chart(sym, rng):
    """CNBC chart service: 1D = 1-minute bars incl. pre/after-market (last ~2 sessions), 5D = 5-minute bars (~8 sessions)."""
    def go():
        d = jget('https://ts-api.cnbc.com/harmony/app/charts/%s.json?symbol=%s' % (rng, urllib.parse.quote(cnbc_symbol(sym))))
        rows = ((d.get('barData') or {}).get('priceBars')) or []
        out = []
        for r in rows:
            try:
                o, h, l, c = float(r['open']), float(r['high']), float(r['low']), float(r['close'])
                t = int(r['tradeTimeinMills']) // 1000
                if rng == '5D': t = (t + 60) // 300 * 300      # CNBC 5-minute buckets start at :x4 -> relabel to the standard :x0 grid
                if ny_time(t).hour >= 20: continue
                v = float(r.get('volume') or 0)
                if ny_time(t).hour >= 16 or ny_time(t).hour < 4: v = 0.0   # CNBC after-hours volume is not usable (orders of magnitude too big)
                out.append({'t': t, 'o': o, 'h': h, 'l': l, 'c': c, 'v': v})
            except (KeyError, ValueError, TypeError): continue
        out.sort(key=lambda x: x['t'])
        if not out: raise RuntimeError('no intraday data')
        return _clean_ext(out)
    return cached('cnbcchart:%s:%s' % (rng, sym), 15, go)

def _yahoo_chart(sym, interval, rng):
    def go():
        d = json.loads(http_get('https://query1.finance.yahoo.com/v8/finance/chart/%s?range=%s&interval=%s&includePrePost=true' % (urllib.parse.quote(sym.replace('.', '-')), rng, interval), ua='Mozilla/5.0'))
        r = ((d.get('chart') or {}).get('result') or [None])[0]
        if not r: raise RuntimeError('no yahoo data')
        q = r['indicators']['quote'][0]; out = []
        for i, t in enumerate(r.get('timestamp') or []):
            o, h, l, c = q['open'][i], q['high'][i], q['low'][i], q['close'][i]
            if None in (o, h, l, c) or int(t) % 60: continue      # off-grid stray ticks are dropped
            out.append({'t': int(t), 'o': float(o), 'h': float(h), 'l': float(l), 'c': float(c), 'v': float(q['volume'][i] or 0)})
        if not out: raise RuntimeError('no yahoo bars')
        return _clean_ext(out)
    return cached('yahoo:%s:%s:%s' % (sym, interval, rng), 60, go)

def _clean_ext(bars):
    """After-hours/pre-market feeds contain odd prints (wicks 3-6% away from every neighbour). Clamp such wicks on extended-hours bars only."""
    n = len(bars)
    for i, b in enumerate(bars):
        if is_regular_session(b['t']): continue
        pc = bars[i - 1]['c'] if i else b['o']; no = bars[i + 1]['o'] if i + 1 < n else b['c']
        lo = min(b['o'], b['c'], pc, no); hi = max(b['o'], b['c'], pc, no)
        if b['l'] < lo * 0.99: b['l'] = min(b['o'], b['c'])
        if b['h'] > hi * 1.01: b['h'] = max(b['o'], b['c'])
    return bars

def _ny_off(ts):
    return int((ny_time(ts) - datetime.fromtimestamp(ts, timezone.utc).replace(tzinfo=None)).total_seconds())

def _agg_intraday(bars, step):
    """Aggregate lower-timeframe bars into step-second buckets aligned to New York wall-clock."""
    out = []; cur = None
    for b in bars:
        off = _ny_off(b['t']); loc = b['t'] + off
        if step == 3600:   # same grid as TradingView/Yahoo: regular session 09:30-16:00 in hours from :30, otherwise on the hour
            sod = loc % 86400; base = loc - sod
            k = base + (34200 + (sod - 34200) // 3600 * 3600 if 34200 <= sod < 57600 else sod // 3600 * 3600) - off
        else: k = (loc // step) * step - off
        if cur is None or cur['t'] != k:
            cur = {'t': k, 'o': b['o'], 'h': b['h'], 'l': b['l'], 'c': b['c'], 'v': b['v']}; out.append(cur)
        else:
            cur['h'] = max(cur['h'], b['h']); cur['l'] = min(cur['l'], b['l']); cur['c'] = b['c']; cur['v'] += b['v']
    return out

def _regular_session_day(bars):
    """OHLCV of the most recent regular session (09:30-16:00 ET) found in intraday bars -> daily bar."""
    reg = [b for b in bars if is_regular_session(b['t'])]
    if not reg: return None
    day = ny_time(reg[-1]['t']).strftime('%Y-%m-%d')
    rs = [b for b in reg if ny_time(b['t']).strftime('%Y-%m-%d') == day]
    return {'d': day, 'o': rs[0]['o'], 'h': max(b['h'] for b in rs), 'l': min(b['l'] for b in rs), 'c': rs[-1]['c'], 'v': sum(b['v'] for b in rs)}

def _agg_weekly(rows):
    out = []; cur = None
    for r in rows:
        dt = datetime.strptime(r['d'], '%Y-%m-%d'); wk = (dt - timedelta(days=dt.weekday())).strftime('%Y-%m-%d')
        if cur is None or cur['d'] != wk:
            cur = {'d': wk, 'o': r['o'], 'h': r['h'], 'l': r['l'], 'c': r['c'], 'v': r['v']}; out.append(cur)
        else:
            cur['h'] = max(cur['h'], r['h']); cur['l'] = min(cur['l'], r['l']); cur['c'] = r['c']; cur['v'] += r['v']
    return out

def get_bars(sym, tf):
    sym = sym.strip().upper()
    if not re.match(r'^[A-Z0-9.\-^]{1,10}$', sym): raise ValueError('bad symbol')
    if tf not in BAR_TFS: raise ValueError('bad timeframe')
    res = {'symbol': sym, 'tf': tf}
    if tf in ('1D', '1W'):
        rows = [r for r in get_history(sym, 900) if None not in (r['o'], r['h'], r['l'], r['c'])]
        src = history_source(sym)
        try:
            today = _regular_session_day(_cnbc_chart(sym, '1D'))
            if today and rows and today['d'] > rows[-1]['d']:
                rows = rows + [today]; src += ' + CNBC (today session)'
        except Exception: pass
        if tf == '1W': rows = _agg_weekly(rows)
        res.update(kind='daily', source=src, bars=[{'d': r['d'], 'o': r['o'], 'h': r['h'], 'l': r['l'], 'c': r['c'], 'v': r['v'] or 0} for r in rows])
        return res
    bars = None; src = ''
    if tf != '1m':
        try:   # Yahoo chart: correctly aligned bars and deeper history; falls back to CNBC when unreachable
            iv, rng = {'5m': ('5m', '30d'), '15m': ('15m', '60d'), '30m': ('30m', '60d'), '1h': ('60m', '730d')}[tf]
            bars = _yahoo_chart(sym, iv, rng); src = 'Yahoo Finance chart (%s bars incl. pre/after-market)' % tf
        except Exception: bars = None
    if bars is None:
        if tf == '1m':
            bars, src = _cnbc_chart(sym, '1D'), 'CNBC chart (1m bars incl. pre/after-market, last ~2 sessions)'
        else:
            c5 = _cnbc_chart(sym, '5D')
            bars = c5 if tf == '5m' else _agg_intraday(c5, BAR_TFS[tf])
            src = 'CNBC chart (%s bars, last ~8 sessions)' % tf
    res.update(kind='intraday', source=src, bars=bars[-{'1m': 2000, '5m': 3000, '15m': 3000, '30m': 2500, '1h': 3000}[tf]:])
    return res

_EARN_HOUR = {'bmo': 'time-pre-market', 'amc': 'time-after-hours', 'dmh': 'time-not-supplied', '': 'time-not-supplied'}

def _earnings_from_nasdaq(date):
    d = nasdaq(f'/api/calendar/earnings?date={date}', timeout=12)
    rows = ((d.get('data') or {}).get('rows')) or []
    return [{'time': r.get('time'), 'symbol': r.get('symbol'), 'name': r.get('name'), 'mktCap': r.get('marketCap'),
             'epsForecast': r.get('epsForecast'), 'estimates': r.get('noOfEsts'),
             'lastYearEps': r.get('lastYearEPS'), 'quarter': r.get('fiscalQuarterEnding'),
             'date': date, 'source': 'Nasdaq'} for r in rows]

def _earnings_from_finnhub(date):
    key = globals().get('FINNHUB_KEY') or os.environ.get('FINNHUB_API_KEY', '').strip()
    if not key:
        raise RuntimeError('Finnhub key not set')
    rest = globals().get('FINNHUB_REST') or os.environ.get('FINNHUB_REST_URL', 'https://finnhub.io/api/v1')
    url = rest.rstrip('/') + '/calendar/earnings?from=%s&to=%s' % (date, date)
    d = json.loads(http_get(url, ua='PhoWallDesk/1.0', headers={'X-Finnhub-Token': key, 'Accept': 'application/json'}, timeout=20))
    cal = (d or {}).get('earningsCalendar') or []
    info = {}
    try:
        last = _screener_last_good()
        for r in (last[1] if last else []):
            if isinstance(r, dict) and r.get('s'):
                info[str(r['s']).upper()] = (r.get('n'), r.get('mc'))
    except Exception:
        pass
    try:
        sec = sec_tickers()
    except Exception:
        sec = {}
    out = []
    for r in cal:
        sym = str(r.get('symbol') or '').upper()
        if not sym or str(r.get('date') or '')[:10] != date:
            continue
        name, mc = info.get(sym, (None, None))
        if not name and sym in sec:
            name = sec[sym][1]
        eps = r.get('epsEstimate')
        q, y = r.get('quarter'), r.get('year')
        out.append({
            'time': _EARN_HOUR.get(str(r.get('hour') or '').lower(), 'time-not-supplied'),
            'symbol': sym, 'name': name or sym,
            'mktCap': ('$' + format(int(mc), ',')) if isinstance(mc, (int, float)) and mc > 0 else None,
            'epsForecast': ('$%.2f' % eps if eps >= 0 else '($%.2f)' % -eps) if isinstance(eps, (int, float)) else None,
            'estimates': None, 'lastYearEps': None,
            'quarter': ('Q%s/%s' % (q, y)) if q and y else None,
            'revenueEstimate': r.get('revenueEstimate'),
            'date': date, 'source': 'Finnhub',
        })
    if not out and not cal:
        # Finnhub answered but has nothing for that day (weekend/holiday) - a valid empty calendar.
        return []
    return out

def get_earnings(date):
    def go():
        err = None
        if not nasdaq_blocked():
            try:
                return _earnings_from_nasdaq(date)
            except Exception as e:
                err = e
        try:
            return _earnings_from_finnhub(date)
        except Exception as e:
            raise err or e
    return cached('earn:' + date, 900, go, persist=True, max_stale=2 * 86400, wait=20)

def get_screener(exchange='nasdaq', sort='marketCap', order='desc', limit=50):
    def from_all(all_rows):
        key_map = {'marketCap': 'mc', 'pctchange': 'cp', 'volume': 'v', 'lastsale': 'p', 'netchange': 'c'}
        field = key_map.get(sort, 'mc')
        rev = (order or 'desc').lower() != 'asc'
        ranked = sorted(all_rows or [], key=lambda r: (r.get(field) is not None, r.get(field) or 0), reverse=rev)
        out = []
        for r in ranked[:int(limit) or 50]:
            out.append({
                'symbol': r.get('s'), 'name': r.get('n'), 'lastsale': r.get('p'),
                'netchange': r.get('c'), 'pctchange': r.get('cp'), 'volume': r.get('v'),
                'marketCap': r.get('mc'), 'sector': r.get('sec'), 'industry': r.get('ind'),
                'country': r.get('ctry'), 'ipoyear': r.get('ipo'),
            })
        return out
    def go():
        if not nasdaq_blocked():
            try:
                d = nasdaq(f'/api/screener/stocks?tableonly=true&limit={limit}&exchange={exchange}&sortColumn={sort}&sortOrder={order}', timeout=8)
                rows = ((d.get('data') or {}).get('table') or {}).get('rows') or (d.get('data') or {}).get('rows') or []
                if rows:
                    _SCREENER_SRC['name'] = 'Nasdaq screener'
                    return rows
            except Exception:
                pass
        all_rows = screener_all() or []
        out = from_all(all_rows)
        if not out:
            raise RuntimeError('screener empty')
        return out
    last = _screener_last_good()
    key = f'scr:{exchange}:{sort}:{order}:{limit}'
    if last and _cache_get(key, load_disk=True) is None:
        ranked = from_all(last[1])
        if ranked:
            with _lock:
                if key not in _cache:
                    _cache[key] = (last[0], ranked)
    try:
        return cached(key, 300, go, persist=True, max_stale=-1, bg_refresh=True, wait=1)
    except LoadingError:
        if last:
            _note(last[0], True)
            _SCREENER_SRC['name'] = 'Screener snapshot · updating'
            out = from_all(last[1])
            if out:
                return out
        raise

def search_symbols(q):
    q = (q or '').strip()
    if not q:
        return []
    try:
        d = nasdaq('/api/autocomplete/slookup/10?search=' + urllib.parse.quote(q))
        out = []
        for r in d.get('data') or []:
            if r.get('asset') in ('STOCKS', 'ETF') and r.get('subCategory') in ('Common Stock', 'ETF', 'Exchange Traded Fund', 'ADR', 'Index Fund', None, ''):
                out.append({'symbol': r['symbol'], 'name': r['name'], 'exchange': r.get('exchange'), 'asset': r.get('asset')})
        if out:
            return out[:8]
    except Exception:
        out = []
    # Nasdaq lookup 403s from some datacenter IPs; fall back to the cached local universe.
    try:
        uni = symbol_universe() or []
    except Exception:
        uni = []
    u, lq = q.upper(), q.lower()
    exact, pre, name_start, name_has = [], [], [], []
    for it in uni:
        sym = (it.get('symbol') or '').upper()
        name = it.get('name') or ''
        if not sym:
            continue
        if sym == u:
            exact.append(it)
        elif sym.startswith(u):
            pre.append(it)
        elif name.lower().startswith(lq):
            name_start.append(it)
        elif lq in name.lower():
            name_has.append(it)
        if len(exact) + len(pre) >= 24:
            break
    seen, res = set(), []
    for bucket in (exact, pre, name_start, name_has):
        for it in bucket:
            sym = (it.get('symbol') or '').upper()
            if not sym or sym in seen:
                continue
            seen.add(sym)
            res.append({'symbol': sym, 'name': it.get('name'), 'exchange': it.get('exchange'), 'asset': it.get('asset')})
            if len(res) >= 8:
                return res
    return res

# ---------------------------------------------------------------- options: GEX + flow
def norm_cdf(x): return 0.5 * (1 + math.erf(x / math.sqrt(2)))
def norm_pdf(x): return math.exp(-0.5 * x * x) / math.sqrt(2 * math.pi)
R_RATE = 0.043

def bs_price(S, K, T, sig, is_call):
    if T <= 0 or sig <= 0: return max(0, (S - K) if is_call else (K - S))
    d1 = (math.log(S / K) + (R_RATE + 0.5 * sig * sig) * T) / (sig * math.sqrt(T)); d2 = d1 - sig * math.sqrt(T)
    if is_call: return S * norm_cdf(d1) - K * math.exp(-R_RATE * T) * norm_cdf(d2)
    return K * math.exp(-R_RATE * T) * norm_cdf(-d2) - S * norm_cdf(-d1)

def implied_vol(S, K, T, price, is_call):
    lo, hi = 0.02, 4.0
    intrinsic = max(0, (S - K) if is_call else (K - S))
    if price <= intrinsic + 0.005: return None
    for _ in range(40):
        mid = (lo + hi) / 2
        if bs_price(S, K, T, mid, is_call) > price: hi = mid
        else: lo = mid
    return (lo + hi) / 2

def bs_gamma(S, K, T, sig):
    if T <= 0 or sig <= 0: return 0.0
    d1 = (math.log(S / K) + (R_RATE + 0.5 * sig * sig) * T) / (sig * math.sqrt(T))
    return norm_pdf(d1) / (S * sig * math.sqrt(T))


_yahoo_lock = threading.Lock()
_yahoo_opener = None
_yahoo_crumb = None
_yahoo_crumb_t = 0.0
_yahoo_ua_i = 0
_yahoo_opt_skip_until = 0.0
_yahoo_opt_backoff = 8
_YAHOO_OPT_UAS = (
    BROWSER_UA,
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    'PhoWallDesk/1.0 (+https://elevategears.com)',
)
_YAHOO_OPT_HOSTS = (
    'https://query1.finance.yahoo.com',
    'https://query2.finance.yahoo.com',
)

def _yahoo_ua():
    return _YAHOO_OPT_UAS[_yahoo_ua_i % len(_YAHOO_OPT_UAS)]

def yahoo_options_blocked():
    return time.time() < _yahoo_opt_skip_until

def _yahoo_options_backoff():
    global _yahoo_opt_skip_until, _yahoo_opt_backoff, _yahoo_ua_i
    with _yahoo_lock:
        _yahoo_opt_backoff = min(600, max(8, int(_yahoo_opt_backoff * 2)))
        _yahoo_opt_skip_until = time.time() + _yahoo_opt_backoff
        _yahoo_ua_i += 1
        return _yahoo_opt_backoff

def _yahoo_options_ok():
    global _yahoo_opt_backoff
    with _yahoo_lock:
        _yahoo_opt_backoff = 8

def _yahoo_client(force=False):
    """Browser-like Yahoo session (cookies + crumb). Nasdaq often 403s Render IPs; this is the fallback."""
    global _yahoo_opener, _yahoo_crumb, _yahoo_crumb_t
    with _yahoo_lock:
        if not force and _yahoo_opener and _yahoo_crumb and (time.time() - _yahoo_crumb_t) < 1800:
            return _yahoo_opener, _yahoo_crumb
        cj = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(
            urllib.request.HTTPSHandler(context=SSL_CTX),
            urllib.request.HTTPCookieProcessor(cj),
        )
        ua = _yahoo_ua()
        h = {'User-Agent': ua, 'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
             'Accept-Language': 'en-US,en;q=0.9'}
        req = urllib.request.Request('https://finance.yahoo.com/quote/SPY/options', headers=h)
        with opener.open(req, timeout=20) as r:
            r.read(8192)
        req = urllib.request.Request('https://query1.finance.yahoo.com/v1/test/getcrumb', headers={**h, 'Accept': 'text/plain'})
        with opener.open(req, timeout=15) as r:
            crumb = r.read().decode('utf-8', 'replace').strip()
        if not crumb or crumb.startswith('{') or '<' in crumb:
            raise RuntimeError('Yahoo crumb failed')
        _yahoo_opener, _yahoo_crumb, _yahoo_crumb_t = opener, crumb, time.time()
        return _yahoo_opener, _yahoo_crumb

def _yahoo_json(url):
    def once(opener, crumb, dest):
        sep = '&' if '?' in dest else '?'
        full = dest + sep + 'crumb=' + urllib.parse.quote(crumb)
        req = urllib.request.Request(full, headers={'User-Agent': _yahoo_ua(), 'Accept': 'application/json'})
        with opener.open(req, timeout=25) as r:
            raw = r.read(MAX_UPSTREAM_BYTES + 1)
            if len(raw) > MAX_UPSTREAM_BYTES:
                raise ValueError('Yahoo options response too large')
            if r.headers.get('Content-Encoding') == 'gzip':
                with gzip.GzipFile(fileobj=io.BytesIO(raw)) as compressed:
                    raw = compressed.read(MAX_UPSTREAM_BYTES + 1)
                if len(raw) > MAX_UPSTREAM_BYTES:
                    raise ValueError('Yahoo options response too large')
            return json.loads(raw.decode('utf-8', 'replace'))
    last = None
    hosts = _YAHOO_OPT_HOSTS
    # If a full URL was passed, also try the alternate host.
    paths = [url]
    for a, b in (('query1.finance.yahoo.com', 'query2.finance.yahoo.com'),
                 ('query2.finance.yahoo.com', 'query1.finance.yahoo.com')):
        if a in url:
            paths.append(url.replace(a, b, 1))
            break
    opener, crumb = _yahoo_client()
    for dest in paths:
        try:
            data = once(opener, crumb, dest)
            _yahoo_options_ok()
            return data
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 429:
                _yahoo_options_backoff()
                raise
            if e.code in (401, 403):
                try:
                    opener, crumb = _yahoo_client(force=True)
                    data = once(opener, crumb, dest)
                    _yahoo_options_ok()
                    return data
                except urllib.error.HTTPError as e2:
                    last = e2
                    if e2.code == 429:
                        _yahoo_options_backoff()
                        raise
                    continue
            continue
        except Exception as e:
            last = e
            continue
    if last:
        raise last
    raise RuntimeError('Yahoo options failed')

def _opt_side(o):
    return {'last': num(o.get('lastPrice') or o.get('last')), 'bid': num(o.get('bid')), 'ask': num(o.get('ask')),
            'vol': num(o.get('volume') or o.get('vol'), 0) or 0, 'oi': num(o.get('openInterest') or o.get('oi') or o.get('openinterest'), 0) or 0}

def _ingest_yahoo_chain(res, max_days=60):
    quote = res.get('quote') or {}
    spot = num(quote.get('regularMarketPrice') or quote.get('postMarketPrice') or quote.get('preMarketPrice'))
    today = datetime.now().date()
    cutoff = today + timedelta(days=max_days)
    exps = []
    for ts in res.get('expirationDates') or []:
        try:
            dt = datetime.fromtimestamp(int(ts), timezone.utc).date()
        except Exception:
            continue
        if today - timedelta(days=1) <= dt <= cutoff:
            exps.append(int(ts))
    exps = exps[:6]
    by_k = {}
    def ingest(block):
        ts = block.get('expirationDate')
        if ts is None:
            return
        exp_s = datetime.fromtimestamp(int(ts), timezone.utc).strftime('%Y-%m-%d')
        empty = {'last': None, 'bid': None, 'ask': None, 'vol': 0, 'oi': 0}
        for side, key in (('c', 'calls'), ('p', 'puts')):
            for o in block.get(key) or []:
                K = num(o.get('strike'))
                if K is None:
                    continue
                rec = by_k.setdefault((exp_s, K), {'exp': exp_s, 'K': K, 'c': dict(empty), 'p': dict(empty)})
                rec[side] = _opt_side(o)
    for block in res.get('options') or []:
        ingest(block)
    have = {int(b.get('expirationDate')) for b in (res.get('options') or []) if b.get('expirationDate') is not None}
    return spot, exps, by_k, have, ingest

def _chain_from_yahoo(sym, max_days=60):
    if yahoo_options_blocked():
        raise RuntimeError('Yahoo options temporarily skipped (429 backoff)')
    sym = sym.upper()
    d = _yahoo_json('https://query1.finance.yahoo.com/v7/finance/options/' + urllib.parse.quote(sym))
    res = ((d.get('optionChain') or {}).get('result') or [None])[0]
    if not res:
        raise RuntimeError('Yahoo options empty')
    spot, exps, by_k, have, ingest = _ingest_yahoo_chain(res, max_days)
    for ts in exps:
        if ts in have:
            continue
        if yahoo_options_blocked():
            break
        d2 = _yahoo_json('https://query1.finance.yahoo.com/v7/finance/options/%s?date=%s' % (urllib.parse.quote(sym), ts))
        res2 = ((d2.get('optionChain') or {}).get('result') or [None])[0]
        if not res2:
            continue
        if not spot:
            q2 = res2.get('quote') or {}
            spot = num(q2.get('regularMarketPrice') or q2.get('postMarketPrice'))
        for block in res2.get('options') or []:
            ingest(block)
    rows = [by_k[k] for k in sorted(by_k)]
    if not rows or not spot:
        raise RuntimeError('Yahoo options incomplete')
    return {'spot': float(spot), 'rows': rows, 'source': 'Yahoo Finance options'}

def _chain_from_finnhub(sym, max_days=60):
    """Best-effort. The free Finnhub plan often does not include option chains."""
    key = globals().get('FINNHUB_KEY') or os.environ.get('FINNHUB_API_KEY', '').strip()
    if not key:
        raise RuntimeError('Finnhub key not set')
    rest = globals().get('FINNHUB_REST') or os.environ.get('FINNHUB_REST_URL', 'https://finnhub.io/api/v1')
    url = rest.rstrip('/') + '/stock/option-chain?symbol=' + urllib.parse.quote(sym.upper())
    raw = http_get(url, ua='PhoWallDesk/1.0', headers={'X-Finnhub-Token': key, 'Accept': 'application/json'}, timeout=20)
    d = json.loads(raw)
    data = d.get('data') or d.get('result') or []
    if isinstance(d, dict) and d.get('error'):
        raise RuntimeError(str(d.get('error')))
    today = datetime.now().date()
    cutoff = today + timedelta(days=max_days)
    by_k, spot = {}, None
    empty = {'last': None, 'bid': None, 'ask': None, 'vol': 0, 'oi': 0}
    for block in data if isinstance(data, list) else []:
        exp_s = str(block.get('expirationDate') or block.get('expiration') or '')[:10]
        try:
            dt = datetime.strptime(exp_s, '%Y-%m-%d').date()
        except Exception:
            continue
        if not (today - timedelta(days=1) <= dt <= cutoff):
            continue
        sides = block.get('options') or block
        calls = (sides.get('CALL') or sides.get('calls') or []) if isinstance(sides, dict) else []
        puts = (sides.get('PUT') or sides.get('puts') or []) if isinstance(sides, dict) else []
        for side, rows in (('c', calls), ('p', puts)):
            for o in rows:
                K = num(o.get('strike'))
                if K is None:
                    continue
                rec = by_k.setdefault((exp_s, K), {'exp': exp_s, 'K': K, 'c': dict(empty), 'p': dict(empty)})
                rec[side] = _opt_side(o)
                if spot is None:
                    spot = num(o.get('underlyingPrice') or o.get('spot'))
    if not spot:
        try:
            q = json.loads(http_get(rest.rstrip('/') + '/quote?symbol=' + urllib.parse.quote(sym.upper()),
                                    ua='PhoWallDesk/1.0', headers={'X-Finnhub-Token': key}, timeout=12))
            spot = num(q.get('c') or q.get('pc'))
        except Exception:
            pass
    rows = [by_k[k] for k in sorted(by_k)]
    if not rows or not spot:
        raise RuntimeError('Finnhub options empty or not entitled')
    return {'spot': float(spot), 'rows': rows, 'source': 'Finnhub options'}

NASDAQ_CHAIN_TIMEOUT = float(os.environ.get('NASDAQ_CHAIN_TIMEOUT', '20'))

def _chain_from_nasdaq(sym, max_days=60):
    today = datetime.now()
    to = today + timedelta(days=max_days)
    d = nasdaq(f"/api/quote/{sym}/option-chain?assetclass={asset_class(sym)}&limit=6000&fromdate={today:%Y-%m-%d}&todate={to:%Y-%m-%d}&excode=oprac&callput=callput&money=all&type=all",
               timeout=NASDAQ_CHAIN_TIMEOUT, skip_on_timeout=False)
    data = d.get('data') or {}
    m = re.search(r'\$([\d,\.]+)', data.get('lastTrade') or '')
    spot = num(m.group(1)) if m else None
    rows, cur_exp = [], None
    for r in ((data.get('table') or {}).get('rows') or []):
        if r.get('expirygroup'):
            try: cur_exp = datetime.strptime(r['expirygroup'], '%B %d, %Y')
            except Exception: cur_exp = None
            continue
        if cur_exp is None or r.get('strike') is None: continue
        rows.append({'exp': cur_exp.strftime('%Y-%m-%d'), 'K': num(r['strike']),
                     'c': {'last': num(r['c_Last']), 'bid': num(r['c_Bid']), 'ask': num(r['c_Ask']), 'vol': num(r['c_Volume'], 0), 'oi': num(r['c_Openinterest'], 0)},
                     'p': {'last': num(r['p_Last']), 'bid': num(r['p_Bid']), 'ask': num(r['p_Ask']), 'vol': num(r['p_Volume'], 0), 'oi': num(r['p_Openinterest'], 0)}})
    if rows and spot:
        return {'spot': spot, 'rows': rows, 'source': 'Nasdaq option chain'}
    raise RuntimeError('Nasdaq option chain empty')

def get_chain(sym, max_days=60, wait=2):
    """Option chain with live fallbacks and a persisted last-good snapshot per symbol."""
    sym = (sym or 'SPY').upper()
    key = 'chain:' + sym
    def go():
        errors = []
        if not nasdaq_blocked():
            try:
                return _chain_from_nasdaq(sym, max_days)
            except Exception as e:
                errors.append(e)
        if not yahoo_options_blocked():
            try:
                return _chain_from_yahoo(sym, max_days)
            except Exception as e:
                errors.append(e)
        try:
            return _chain_from_finnhub(sym, max_days)
        except Exception as e:
            errors.append(e)
        if errors:
            raise errors[0]
        raise RuntimeError('no option chain')
    try:
        return cached(key, 600, go, persist=True, max_stale=-1, bg_refresh=True, wait=wait)
    except Exception:
        hit = _cache_get(key, load_disk=True)
        if hit and isinstance(hit[1], dict) and hit[1].get('rows') and hit[1].get('spot'):
            _note(hit[0], True)
            return hit[1]
        raise

def mid_price(o):
    b, a = o.get('bid'), o.get('ask')
    if b is not None and a is not None and a > 0 and a >= b: return (a + b) / 2
    return o.get('last')

def compute_gex(sym, wait=2):
    ch = get_chain(sym, wait=wait)
    S = ch['spot']
    if not S: raise RuntimeError('no spot')
    now = datetime.now()
    opts = []  # (K, T, sigma, oi, sign)
    for r in ch['rows']:
        exp = datetime.strptime(r['exp'], '%Y-%m-%d') + timedelta(hours=16)
        T = max((exp - now).total_seconds() / (365 * 86400), 0.5 / 365)
        if r['K'] is None or r['K'] < S * 0.7 or r['K'] > S * 1.3: continue
        for side, sign, is_call in (('c', 1, True), ('p', -1, False)):
            o = r[side]
            if not o['oi']: continue
            px = mid_price(o)
            if not px: continue
            iv = implied_vol(S, r['K'], T, px, is_call)
            if iv is None: continue
            opts.append((r['K'], T, iv, o['oi'], sign, r['exp']))
    if not opts: raise RuntimeError('no options')
    def total_gex(spot):
        t = 0.0
        for K, T, iv, oi, sign, _ in opts:
            t += sign * bs_gamma(spot, K, T, iv) * oi * 100 * spot * spot * 0.01
        return t
    by_strike = {}
    for K, T, iv, oi, sign, exp in opts:
        g = sign * bs_gamma(S, K, T, iv) * oi * 100 * S * S * 0.01
        e = by_strike.setdefault(K, {'strike': K, 'call': 0.0, 'put': 0.0, 'callOI': 0, 'putOI': 0})
        if sign > 0: e['call'] += g; e['callOI'] += oi
        else: e['put'] += g; e['putOI'] += oi
    strikes = sorted(by_strike.values(), key=lambda e: e['strike'])
    for e in strikes: e['net'] = e['call'] + e['put']
    total = sum(e['net'] for e in strikes)
    near = [e for e in strikes if S * 0.9 <= e['strike'] <= S * 1.1]
    call_wall = max(near, key=lambda e: e['call'])['strike'] if near else None
    put_wall = min(near, key=lambda e: e['put'])['strike'] if near else None
    # gamma flip: sweep spot
    flip = None
    prev = None
    sweep = []
    for i in range(-20, 21):
        sp = S * (1 + i * 0.005)
        g = total_gex(sp); sweep.append({'spot': round(sp, 2), 'gex': g})
        if prev is not None and (prev[1] < 0) != (g < 0) and flip is None:
            flip = prev[0] + (sp - prev[0]) * (0 - prev[1]) / (g - prev[1])
        prev = (sp, g)
    absum = sum(abs(e['call']) + abs(e['put']) for e in strikes) or 1
    dhi = max(-100, min(100, 100 * total / absum * 2))
    return {'symbol': sym.upper(), 'spot': S, 'totalGexPer1pct': total, 'callWall': call_wall, 'putWall': put_wall,
            'gammaFlip': flip, 'regime': 'positive' if total > 0 else 'negative', 'dhi': dhi,
            'strikes': [e for e in strikes if S * 0.85 <= e['strike'] <= S * 1.15], 'sweep': sweep,
            'asOf': datetime.now().isoformat(timespec='seconds'), 'contracts': len(opts),
            'source': ch.get('source') or 'option chain'}

def _vn_clock(ts):
    return datetime.fromtimestamp(ts, timezone(timedelta(hours=7))).strftime('%H:%M')

def _gex_stamp(d, ts, stale=False):
    out = dict(d)
    if stale:
        out['stale'] = True
        out['staleNote'] = 'du lieu luu luc ' + _vn_clock(ts)
        # Vietnamese body text (JSON is UTF-8). Header note is quoted separately.
        out['staleNoteVi'] = 'dữ liệu lưu lúc ' + _vn_clock(ts)
    return out

GEX_WATCHLIST = (
    'SPY', 'QQQ', 'IWM', 'DIA', 'VOO',
    'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'GOOG', 'AMD',
    'AVGO', 'PLTR', 'NFLX', 'INTC', 'MU', 'COIN', 'ARM', 'SMCI',
    'BABA', 'JPM', 'XOM', 'JNJ', 'UNH', 'V', 'MA', 'COST',
    'GLD', 'TLT', 'IBIT', 'TQQQ', 'SOXL',
    'SNOW', 'UBER', 'CRWD', 'SHOP',
)
_GEX_TICKER_RE = re.compile(r'^[A-Z][A-Z0-9.\-]{0,9}$')
_GEX_SNAPSHOT_DIR = os.path.join(DATA_DIR, 'gex')
_GEX_GITHUB_REPO = os.environ.get('GEX_GITHUB_REPO', 'nguyendinhtrungstudy-wq/phowall-desk').strip()
_GEX_GITHUB_REF = os.environ.get('GEX_GITHUB_REF', 'main').strip()
_gex_wanted = OrderedDict()
_gex_wanted_lock = threading.Lock()
_gex_gh_memo = {}
_gex_gh_lock = threading.Lock()


def _gex_valid_sym(sym):
    s = (sym or '').strip().upper()
    return s if s and _GEX_TICKER_RE.match(s) else None


def gex_note_wanted(sym):
    s = _gex_valid_sym(sym)
    if not s:
        return
    now = time.time()
    with _gex_wanted_lock:
        _gex_wanted[s] = now
        _gex_wanted.move_to_end(s)
        for k, ts in list(_gex_wanted.items()):
            if now - ts > 48 * 3600:
                _gex_wanted.pop(k, None)
        while len(_gex_wanted) > 60:
            _gex_wanted.popitem(last=False)


def get_gex_wanted():
    now = time.time()
    with _gex_wanted_lock:
        for k, ts in list(_gex_wanted.items()):
            if now - ts > 48 * 3600:
                _gex_wanted.pop(k, None)
        requested = list(_gex_wanted.keys())
    return {
        'watchlist': list(GEX_WATCHLIST),
        'requested': requested,
        'symbols': list(dict.fromkeys(list(GEX_WATCHLIST) + requested)),
        'asOf': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    }


def _gex_parse_snapshot(d):
    if not isinstance(d, dict):
        return None
    payload = d.get('payload') if isinstance(d.get('payload'), dict) else d
    if not (isinstance(payload, dict) and payload.get('strikes')):
        payload = d if d.get('strikes') else None
    if not (isinstance(payload, dict) and payload.get('strikes')):
        return None
    return _seed_timestamp(d), payload


def _load_gex_file(sym):
    path = os.path.join(_GEX_SNAPSHOT_DIR, (sym or '').upper() + '.json')
    try:
        d = json.load(open(path, encoding='utf-8'))
    except Exception:
        return None
    return _gex_parse_snapshot(d)


def _hydrate_gex_snapshots():
    """Intentionally a no-op: snapshots are lazy-loaded per symbol."""
    return 0


def _load_gex_seed(sym):
    if (sym or '').upper() != 'SPY':
        return None
    path = os.path.join(DATA_DIR, 'gex_seed.json')
    try:
        d = json.load(open(path, encoding='utf-8'))
    except Exception:
        return None
    return _gex_parse_snapshot(d)


def _gex_github_token():
    return (os.environ.get('GEX_GITHUB_TOKEN') or '').strip()


def _gex_github_get(url, headers, timeout=8):
    h = {'User-Agent': 'PhoWallDesk/1.0', 'Accept': 'application/json'}
    h.update(headers or {})
    req = urllib.request.Request(url, headers=h)
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as r:
        raw = r.read(MAX_UPSTREAM_BYTES + 1)
        if len(raw) > MAX_UPSTREAM_BYTES:
            raise ValueError('GitHub GEX snapshot too large')
        enc = r.headers.get('Content-Encoding')
        if enc == 'gzip':
            with gzip.GzipFile(fileobj=io.BytesIO(raw)) as compressed:
                raw = compressed.read(MAX_UPSTREAM_BYTES + 1)
            if len(raw) > MAX_UPSTREAM_BYTES:
                raise ValueError('GitHub GEX snapshot too large')
        return raw


def _fetch_gex_from_github(sym):
    """Load a committed snapshot from GitHub without waiting for a redeploy.

    Unauthenticated raw.githubusercontent.com only works if the repo is public.
    This repo is private, so set Render env GEX_GITHUB_TOKEN (repo contents:read).
    Failures are memoized briefly; tokens are never logged.
    """
    s = _gex_valid_sym(sym)
    if not s:
        return None
    return _fetch_repo_snapshot('data/gex/%s.json' % s, s, _gex_parse_snapshot)


def _fetch_repo_snapshot(rel, memo_key, parse):
    if not _GEX_GITHUB_REPO:
        return None
    s = memo_key
    now = time.time()
    with _gex_gh_lock:
        memo = _gex_gh_memo.get(s)
        if memo and memo[0] > now:
            return memo[1]
    token = _gex_github_token()
    raw_url = 'https://raw.githubusercontent.com/%s/%s/%s' % (_GEX_GITHUB_REPO, _GEX_GITHUB_REF, rel)
    api_url = 'https://api.github.com/repos/%s/contents/%s?ref=%s' % (
        _GEX_GITHUB_REPO, urllib.parse.quote(rel), urllib.parse.quote(_GEX_GITHUB_REF))
    parsed, err_code = None, 0
    attempts = []
    if token:
        attempts.append((raw_url, {'Authorization': 'Bearer ' + token, 'Accept': 'application/json'}))
        attempts.append((api_url, {
            'Authorization': 'Bearer ' + token,
            'Accept': 'application/vnd.github.raw+json',
            'X-GitHub-Api-Version': '2022-11-28',
        }))
    else:
        attempts.append((raw_url, {'Accept': 'application/json'}))
    for url, headers in attempts:
        try:
            raw = _gex_github_get(url, headers)
            parsed = parse(json.loads(raw.decode('utf-8', 'replace')))
            if parsed:
                break
        except urllib.error.HTTPError as e:
            err_code = getattr(e, 'code', 0) or 0
            if err_code in (401, 403):
                break
            continue
        except Exception:
            continue
    if parsed:
        ttl = 120
    elif err_code in (401, 403):
        ttl = 1800
    else:
        ttl = 180
    with _gex_gh_lock:
        _gex_gh_memo[s] = (now + ttl, parsed)
    return parsed


def _gex_last_good(sym):
    key = 'gex:' + sym
    candidates = []
    hit = _cache_get(key, load_disk=True)
    if hit and isinstance(hit[1], dict) and hit[1].get('strikes'):
        candidates.append(hit)
    stored = _load_gex_file(sym)
    if stored:
        candidates.append(stored)
    seed = _load_gex_seed(sym)
    if seed:
        candidates.append(seed)
    if not candidates:
        return None
    t, payload = max(candidates, key=lambda item: item[0])
    with _lock:
        cur = _cache.get(key)
        if cur is None or not (isinstance(cur[1], dict) and cur[1].get('strikes')) or cur[0] < t:
            _cache[key] = (t, payload)
            return (t, payload)
        return cur


def _gex_unavailable(sym, err=None, queued=False):
    raw = str(err or '')
    if '429' in raw:
        why = 'Nguồn chuỗi quyền chọn đang giới hạn số lần truy cập từ máy chủ.'
    elif '403' in raw or '401' in raw:
        why = 'Nguồn chuỗi quyền chọn đang từ chối truy cập từ máy chủ.'
    else:
        why = 'Chưa lấy được chuỗi quyền chọn cho mã này.'
    if queued:
        why += ' Mã đã được xếp vào lịch cập nhật; dữ liệu thường có trong 15-30 phút trong giờ giao dịch Mỹ.'
    return {
        'symbol': sym, 'spot': None, 'strikes': [], 'sweep': [], 'unavailable': True,
        'contracts': 0, 'source': 'unavailable', 'queued': bool(queued),
        'message': 'Chưa có dữ liệu GEX cho %s. %s' % (sym, why),
    }


def get_gex(sym='SPY'):
    """Never raise a bare 429/403 to the HTTP client. Serve last-good or a 200 empty body."""
    sym = _gex_valid_sym(sym) or 'SPY'
    gex_note_wanted(sym)
    key = 'gex:' + sym
    last = _gex_last_good(sym)
    gh = _fetch_gex_from_github(sym)
    if gh and gh[1].get('strikes') and (last is None or gh[0] >= last[0]):
        t, payload = gh
        with _lock:
            cur = _cache.get(key)
            if cur is None or cur[0] <= t:
                _cache[key] = (t, payload)
        last = (t, payload)
    # Prefer a committed/lazy snapshot over a live fetch from a blocked Render IP.
    if last and last[1].get('strikes'):
        t, payload = last
        stale = time.time() - t > 600
        if stale:
            _note(t, True)
        return _gex_stamp(payload, t, stale=stale)
    def go():
        return compute_gex(sym)
    try:
        d = cached(key, 600, go, persist=True, max_stale=-1, bg_refresh=True, wait=2)
    except Exception as e:
        return _gex_unavailable(sym, e, queued=True)
    if isinstance(d, dict) and d.get('strikes'):
        hit = _cache_get(key, load_disk=True)
        stale = bool(hit and (time.time() - hit[0] > 600))
        if stale:
            _note(hit[0], True)
            return _gex_stamp(d, hit[0], stale=True)
        return d
    return _gex_unavailable(sym, queued=True)


FLOW_MAX_CHAIN_AGE = int(os.environ.get('FLOW_MAX_CHAIN_AGE', str(3 * 3600)))

def _flow_parse_snapshot(d):
    if not (isinstance(d, dict) and isinstance(d.get('rows'), list) and d.get('rows')):
        return None
    return _seed_timestamp(d), d

def _flow_today_et():
    return (datetime.now(timezone.utc) - timedelta(hours=5)).strftime('%Y-%m-%d')

def _flow_snapshot_rows(snap, syms):
    want = set(syms)
    have = set(str(x).upper() for x in (snap.get('symbols') or []))
    if have and not want.issubset(have):
        return None
    return [r for r in snap.get('rows') or [] if str(r.get('symbol') or '').upper() in want]

def _note_set(fetched, stale):
    m = getattr(_tl, 'meta', None)
    if m is None: return
    m['fetched'] = fetched
    m['stale'] = bool(stale)

def get_flow(syms):
    key = 'flow:' + ','.join(syms)
    cands = []
    live_err = None
    try:
        rows = cached(key, 240, lambda: compute_flow(syms), persist=True, max_stale=7 * 86400, bg_refresh=True, wait=10)
        hit = _cache_get(key)
        if rows and hit:
            cands.append((hit[0], rows))
    except Exception as e:
        live_err = e
    snaps = []
    gh = _fetch_repo_snapshot('data/flow_seed.json', '__flow__', _flow_parse_snapshot)
    if gh:
        snaps.append(gh)
    seed = _load_flow_seed()
    if seed:
        snaps.append((_flow_seed_timestamp(seed), seed))
    for t, snap in snaps:
        rows = _flow_snapshot_rows(snap, syms)
        if rows:
            cands.append((t, rows))
    if not cands:
        if live_err:
            raise live_err
        return []
    t, rows = max(cands, key=lambda c: c[0])
    today = _flow_today_et()
    rows = [r for r in rows if str(r.get('exp') or '9999') >= today]
    _note_set(t, time.time() - t > 1800)
    return rows

def compute_flow(symbols, min_premium=250_000):
    out, fetched, failed = [], 0, []
    symbols = [s.strip().upper() for s in symbols if str(s).strip()]
    def one(sym):
        try:
            return sym, get_chain(sym, max_days=45), None
        except Exception as e:
            return sym, None, e
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(min(6, max(1, len(symbols)))) as ex:
        results = list(ex.map(one, symbols))
    for sym, ch, err in results:
        if err or not ch:
            failed.append('%s: %s' % (sym, err or 'empty'))
            continue
        hit = _cache_get('chain:' + sym)
        if hit and time.time() - hit[0] > FLOW_MAX_CHAIN_AGE:
            failed.append('%s: chain is a stale last-good copy' % sym)
            continue
        fetched += 1
        S = ch.get('spot')
        for r in ch.get('rows') or []:
            for side in ('c', 'p'):
                o = r[side]; vol, oi = o['vol'] or 0, o['oi'] or 0
                px = mid_price(o) or o.get('last')
                if not px or vol < 300: continue
                prem = vol * px * 100
                ratio = vol / max(oi, 1)
                if prem >= min_premium and ratio >= 0.8:
                    out.append({'symbol': sym, 'exp': r['exp'], 'strike': r['K'], 'type': 'CALL' if side == 'c' else 'PUT',
                                'volume': vol, 'oi': oi, 'volOi': round(ratio, 2), 'price': px, 'premium': prem, 'spot': S,
                                'otmPct': ((r['K'] - S) / S * 100) if S else None})
    if fetched == 0:
        detail = '; '.join(failed)[:240] or 'Nasdaq/Yahoo lỗi'
        raise RuntimeError('Không lấy được chuỗi quyền chọn (%s).' % detail)
    out.sort(key=lambda x: -x['premium'])
    return out[:80]

# ---------------------------------------------------------------- RRG
SECTORS = {'XLK': 'Technology', 'XLF': 'Financials', 'XLE': 'Energy', 'XLV': 'Health Care', 'XLY': 'Cons. Discretionary',
           'XLP': 'Cons. Staples', 'XLI': 'Industrials', 'XLB': 'Materials', 'XLU': 'Utilities', 'XLRE': 'Real Estate', 'XLC': 'Comm. Services'}

def weekly(rows):
    out = {}
    for r in rows:
        dt = datetime.strptime(r['d'], '%Y-%m-%d'); key = (dt - timedelta(days=dt.weekday())).strftime('%Y-%m-%d')
        out[key] = r['c']
    return out

def sma(a, n): return [sum(a[i - n + 1:i + 1]) / n if i >= n - 1 else None for i in range(len(a))]

def compute_rrg(symbols, bench='SPY', tail=6, n=14):
    from concurrent.futures import ThreadPoolExecutor
    def _h(x):
        try: return get_history(x, 900)
        except Exception: return None
    with ThreadPoolExecutor(6) as ex: hist = dict(zip([bench] + list(symbols), ex.map(_h, [bench] + list(symbols))))
    if not hist.get(bench):
        raise RuntimeError('Không lấy được lịch sử giá của chỉ số so sánh %s.' % bench)
    b = weekly(hist[bench]); res = []
    for s in symbols:
        if not hist.get(s): continue
        w = weekly(hist[s])
        keys = [k for k in sorted(b) if k in w]
        rs = [w[k] / b[k] * 100 for k in keys]
        m = sma(rs, n)
        ratio = [100 * rs[i] / m[i] if m[i] else None for i in range(len(rs))]
        # smooth momentum
        mom = [None] * len(ratio)
        for i in range(len(ratio)):
            if ratio[i] is not None and i >= 5 and ratio[i - 5] is not None: mom[i] = 100 + (ratio[i] - ratio[i - 5])
        # amplify a bit so it fills the plot like JdK scaling
        pts = [{'d': keys[i], 'x': 100 + (ratio[i] - 100) * 1.0, 'y': 100 + (mom[i] - 100) * 1.0}
               for i in range(len(keys)) if ratio[i] is not None and mom[i] is not None][-tail:]
        if pts: res.append({'symbol': s, 'name': SECTORS.get(s, s), 'points': pts})
    srcs = sorted({history_source(s) for s in [bench] + list(symbols) if hist.get(s)})
    return {'bench': bench, 'series': res, 'source': ' · '.join(srcs) or 'daily history'}

# ---------------------------------------------------------------- SEC: tickers, 13F, financials
def sec_get(url, raw=False):
    return http_get(url, ua=SEC_UA, timeout=40, raw=raw)

def sec_tickers():
    def go():
        d = json.loads(sec_get('https://www.sec.gov/files/company_tickers.json'))
        return {v['ticker'].upper(): (v['cik_str'], v['title']) for v in d.values()}
    return cached('sec:tickers', 86400, go)

# Full US ticker list for instant autocomplete (cached on disk + memory).
# SEC company_tickers_exchange.json omits many ETFs, so we merge a popular
# list and Nasdaq stock/ETF screeners when available.
_POPULAR_SYMBOLS = [
    ('SPY', 'SPDR S&P 500 ETF Trust', 'NYSE'),
    ('QQQ', 'Invesco QQQ Trust', 'Nasdaq'),
    ('DIA', 'SPDR Dow Jones Industrial Average ETF', 'NYSE'),
    ('IWM', 'iShares Russell 2000 ETF', 'NYSE Arca'),
    ('VOO', 'Vanguard S&P 500 ETF', 'NYSE Arca'),
    ('VTI', 'Vanguard Total Stock Market ETF', 'NYSE Arca'),
    ('IVV', 'iShares Core S&P 500 ETF', 'NYSE Arca'),
    ('QQQM', 'Invesco NASDAQ 100 ETF', 'Nasdaq'),
    ('SPYG', 'SPDR Portfolio S&P 500 Growth ETF', 'NYSE Arca'),
    ('NVDA', 'NVIDIA Corp', 'Nasdaq'),
    ('AAPL', 'Apple Inc.', 'Nasdaq'),
    ('MSFT', 'Microsoft Corp', 'Nasdaq'),
    ('GOOGL', 'Alphabet Inc. Class A', 'Nasdaq'),
    ('GOOG', 'Alphabet Inc. Class C', 'Nasdaq'),
    ('AMZN', 'Amazon.com Inc.', 'Nasdaq'),
    ('META', 'Meta Platforms Inc.', 'Nasdaq'),
    ('TSLA', 'Tesla Inc.', 'Nasdaq'),
    ('AVGO', 'Broadcom Inc.', 'Nasdaq'),
    ('AMD', 'Advanced Micro Devices Inc.', 'Nasdaq'),
    ('MU', 'Micron Technology Inc.', 'Nasdaq'),
    ('PLTR', 'Palantir Technologies Inc.', 'Nasdaq'),
    ('NFLX', 'Netflix Inc.', 'Nasdaq'),
    ('CRM', 'Salesforce Inc.', 'NYSE'),
    ('ORCL', 'Oracle Corp', 'NYSE'),
    ('INTC', 'Intel Corp', 'Nasdaq'),
    ('SMCI', 'Super Micro Computer Inc.', 'Nasdaq'),
    ('ARM', 'Arm Holdings plc', 'Nasdaq'),
    ('TSM', 'Taiwan Semiconductor ADR', 'NYSE'),
    ('ASML', 'ASML Holding NV', 'Nasdaq'),
    ('AMAT', 'Applied Materials Inc.', 'Nasdaq'),
    ('LRCX', 'Lam Research Corp', 'Nasdaq'),
    ('KLAC', 'KLA Corp', 'Nasdaq'),
    ('QCOM', 'QUALCOMM Inc.', 'Nasdaq'),
    ('TXN', 'Texas Instruments Inc.', 'Nasdaq'),
    ('ADI', 'Analog Devices Inc.', 'Nasdaq'),
    ('NOW', 'ServiceNow Inc.', 'NYSE'),
    ('ADBE', 'Adobe Inc.', 'Nasdaq'),
    ('INTU', 'Intuit Inc.', 'Nasdaq'),
    ('SHOP', 'Shopify Inc.', 'NYSE'),
    ('UBER', 'Uber Technologies Inc.', 'NYSE'),
    ('ABNB', 'Airbnb Inc.', 'Nasdaq'),
    ('COIN', 'Coinbase Global Inc.', 'Nasdaq'),
    ('HOOD', 'Robinhood Markets Inc.', 'Nasdaq'),
    ('MSTR', 'Strategy Inc.', 'Nasdaq'),
    ('APP', 'AppLovin Corp', 'Nasdaq'),
    ('CRWD', 'CrowdStrike Holdings Inc.', 'Nasdaq'),
    ('PANW', 'Palo Alto Networks Inc.', 'Nasdaq'),
    ('SNOW', 'Snowflake Inc.', 'NYSE'),
    ('NET', 'Cloudflare Inc.', 'NYSE'),
    ('DDOG', 'Datadog Inc.', 'Nasdaq'),
    ('JPM', 'JPMorgan Chase & Co.', 'NYSE'),
    ('BAC', 'Bank of America Corp', 'NYSE'),
    ('GS', 'Goldman Sachs Group Inc.', 'NYSE'),
    ('MS', 'Morgan Stanley', 'NYSE'),
    ('WFC', 'Wells Fargo & Co.', 'NYSE'),
    ('V', 'Visa Inc.', 'NYSE'),
    ('MA', 'Mastercard Inc.', 'NYSE'),
    ('BRK.B', 'Berkshire Hathaway Inc. Class B', 'NYSE'),
    ('BRK.A', 'Berkshire Hathaway Inc. Class A', 'NYSE'),
    ('UNH', 'UnitedHealth Group Inc.', 'NYSE'),
    ('JNJ', 'Johnson & Johnson', 'NYSE'),
    ('LLY', 'Eli Lilly and Co.', 'NYSE'),
    ('ABBV', 'AbbVie Inc.', 'NYSE'),
    ('MRK', 'Merck & Co. Inc.', 'NYSE'),
    ('PFE', 'Pfizer Inc.', 'NYSE'),
    ('XOM', 'Exxon Mobil Corp', 'NYSE'),
    ('CVX', 'Chevron Corp', 'NYSE'),
    ('COST', 'Costco Wholesale Corp', 'Nasdaq'),
    ('WMT', 'Walmart Inc.', 'NYSE'),
    ('HD', 'Home Depot Inc.', 'NYSE'),
    ('PG', 'Procter & Gamble Co.', 'NYSE'),
    ('KO', 'Coca-Cola Co.', 'NYSE'),
    ('PEP', 'PepsiCo Inc.', 'Nasdaq'),
    ('DIS', 'Walt Disney Co.', 'NYSE'),
    ('NKE', 'NIKE Inc.', 'NYSE'),
    ('MCD', 'McDonald\'s Corp', 'NYSE'),
    ('SBUX', 'Starbucks Corp', 'Nasdaq'),
    ('BA', 'Boeing Co.', 'NYSE'),
    ('CAT', 'Caterpillar Inc.', 'NYSE'),
    ('GE', 'GE Aerospace', 'NYSE'),
    ('RTX', 'RTX Corp', 'NYSE'),
    ('HON', 'Honeywell International Inc.', 'Nasdaq'),
    ('IBM', 'International Business Machines', 'NYSE'),
    ('CSCO', 'Cisco Systems Inc.', 'Nasdaq'),
    ('ACN', 'Accenture plc', 'NYSE'),
    ('T', 'AT&T Inc.', 'NYSE'),
    ('VZ', 'Verizon Communications Inc.', 'NYSE'),
    ('CMCSA', 'Comcast Corp', 'Nasdaq'),
    ('TMUS', 'T-Mobile US Inc.', 'Nasdaq'),
    ('C', 'Citigroup Inc.', 'NYSE'),
    ('BLK', 'BlackRock Inc.', 'NYSE'),
    ('SCHW', 'Charles Schwab Corp', 'NYSE'),
    ('AXP', 'American Express Co.', 'NYSE'),
    ('PYPL', 'PayPal Holdings Inc.', 'Nasdaq'),
    ('SQ', 'Block Inc.', 'NYSE'),
    ('SOFI', 'SoFi Technologies Inc.', 'Nasdaq'),
    ('RIVN', 'Rivian Automotive Inc.', 'Nasdaq'),
    ('LCID', 'Lucid Group Inc.', 'Nasdaq'),
    ('NIO', 'NIO Inc.', 'NYSE'),
    ('F', 'Ford Motor Co.', 'NYSE'),
    ('GM', 'General Motors Co.', 'NYSE'),
    ('DAL', 'Delta Air Lines Inc.', 'NYSE'),
    ('UAL', 'United Airlines Holdings Inc.', 'Nasdaq'),
    ('AAL', 'American Airlines Group Inc.', 'Nasdaq'),
    ('MARA', 'MARA Holdings Inc.', 'Nasdaq'),
    ('RIOT', 'Riot Platforms Inc.', 'Nasdaq'),
    ('GME', 'GameStop Corp', 'NYSE'),
    ('AMC', 'AMC Entertainment Holdings', 'NYSE'),
    ('BABA', 'Alibaba Group Holding ADR', 'NYSE'),
    ('JD', 'JD.com Inc. ADR', 'Nasdaq'),
    ('PDD', 'PDD Holdings Inc.', 'Nasdaq'),
    ('NVO', 'Novo Nordisk A/S ADR', 'NYSE'),
    ('AZN', 'AstraZeneca plc ADR', 'Nasdaq'),
    ('SAP', 'SAP SE ADR', 'NYSE'),
    ('XLK', 'Technology Select Sector SPDR', 'NYSE Arca'),
    ('XLF', 'Financial Select Sector SPDR', 'NYSE Arca'),
    ('XLE', 'Energy Select Sector SPDR', 'NYSE Arca'),
    ('XLV', 'Health Care Select Sector SPDR', 'NYSE Arca'),
    ('XLY', 'Consumer Discretionary Select Sector SPDR', 'NYSE Arca'),
    ('XLP', 'Consumer Staples Select Sector SPDR', 'NYSE Arca'),
    ('XLI', 'Industrial Select Sector SPDR', 'NYSE Arca'),
    ('XLB', 'Materials Select Sector SPDR', 'NYSE Arca'),
    ('XLU', 'Utilities Select Sector SPDR', 'NYSE Arca'),
    ('XLRE', 'Real Estate Select Sector SPDR', 'NYSE Arca'),
    ('XLC', 'Communication Services Select Sector SPDR', 'NYSE Arca'),
    ('SMH', 'VanEck Semiconductor ETF', 'Nasdaq'),
    ('SOXX', 'iShares Semiconductor ETF', 'Nasdaq'),
    ('XBI', 'SPDR S&P Biotech ETF', 'NYSE Arca'),
    ('KRE', 'SPDR S&P Regional Banking ETF', 'NYSE Arca'),
    ('ARKK', 'ARK Innovation ETF', 'NYSE Arca'),
    ('ARKG', 'ARK Genomic Revolution ETF', 'NYSE Arca'),
    ('ARKQ', 'ARK Autonomous Technology & Robotics ETF', 'NYSE Arca'),
    ('GLD', 'SPDR Gold Trust', 'NYSE Arca'),
    ('SLV', 'iShares Silver Trust', 'NYSE Arca'),
    ('IAU', 'iShares Gold Trust', 'NYSE Arca'),
    ('USO', 'United States Oil Fund', 'NYSE Arca'),
    ('TLT', 'iShares 20+ Year Treasury Bond ETF', 'Nasdaq'),
    ('IEF', 'iShares 7-10 Year Treasury Bond ETF', 'Nasdaq'),
    ('SHY', 'iShares 1-3 Year Treasury Bond ETF', 'Nasdaq'),
    ('HYG', 'iShares iBoxx High Yield Corporate Bond ETF', 'NYSE Arca'),
    ('LQD', 'iShares iBoxx Investment Grade Corporate Bond ETF', 'NYSE Arca'),
    ('BND', 'Vanguard Total Bond Market ETF', 'NYSE Arca'),
    ('EEM', 'iShares MSCI Emerging Markets ETF', 'NYSE Arca'),
    ('EFA', 'iShares MSCI EAFE ETF', 'NYSE Arca'),
    ('VXUS', 'Vanguard Total International Stock ETF', 'Nasdaq'),
    ('VWO', 'Vanguard FTSE Emerging Markets ETF', 'NYSE Arca'),
    ('IEMG', 'iShares Core MSCI Emerging Markets ETF', 'NYSE Arca'),
    ('SPXL', 'Direxion Daily S&P 500 Bull 3X', 'NYSE Arca'),
    ('TQQQ', 'ProShares UltraPro QQQ', 'Nasdaq'),
    ('SQQQ', 'ProShares UltraPro Short QQQ', 'Nasdaq'),
    ('SOXL', 'Direxion Daily Semiconductor Bull 3X', 'NYSE Arca'),
    ('SOXS', 'Direxion Daily Semiconductor Bear 3X', 'NYSE Arca'),
    ('UVXY', 'ProShares Ultra VIX Short-Term Futures', 'NYSE Arca'),
    ('VIXY', 'ProShares VIX Short-Term Futures ETF', 'NYSE Arca'),
    ('VXX', 'iPath Series B S&P 500 VIX Short-Term Futures ETN', 'CBOE'),
    ('IBIT', 'iShares Bitcoin Trust ETF', 'Nasdaq'),
    ('FBTC', 'Fidelity Wise Origin Bitcoin Fund', 'CBOE'),
    ('ETHA', 'iShares Ethereum Trust ETF', 'Nasdaq'),
    ('MCHI', 'iShares MSCI China ETF', 'Nasdaq'),
    ('KWEB', 'KraneShares CSI China Internet ETF', 'NYSE Arca'),
    ('LABU', 'Direxion Daily S&P Biotech Bull 3X', 'NYSE Arca'),
    ('TNA', 'Direxion Daily Small Cap Bull 3X', 'NYSE Arca'),
    ('UPRO', 'ProShares UltraPro S&P 500', 'NYSE Arca'),
    ('SPXU', 'ProShares UltraPro Short S&P 500', 'NYSE Arca'),
    ('MDY', 'SPDR S&P MidCap 400 ETF Trust', 'NYSE'),
    ('IJH', 'iShares Core S&P Mid-Cap ETF', 'NYSE Arca'),
    ('IJR', 'iShares Core S&P Small-Cap ETF', 'NYSE Arca'),
    ('QTEC', 'First Trust NASDAQ-100 Technology Sector ETF', 'Nasdaq'),
    ('BOTZ', 'Global X Robotics & Artificial Intelligence ETF', 'Nasdaq'),
    ('HIMS', 'Hims & Hers Health Inc.', 'NYSE'),
    ('DKNG', 'DraftKings Inc.', 'Nasdaq'),
    ('U', 'Unity Software Inc.', 'NYSE'),
    ('RBLX', 'Roblox Corp', 'NYSE'),
    ('SPOT', 'Spotify Technology S.A.', 'NYSE'),
    ('TTD', 'The Trade Desk Inc.', 'Nasdaq'),
    ('MELI', 'MercadoLibre Inc.', 'Nasdaq'),
    ('SE', 'Sea Ltd', 'NYSE'),
    ('NU', 'Nu Holdings Ltd', 'NYSE'),
]

_LISTED_EX = {'NASDAQ', 'NYSE', 'NYSE ARCA', 'NYSEARCA', 'AMEX', 'NYSE AMERICAN', 'NYSE MKT', 'NYSEAMER',
              'CBOE', 'BATS', 'BZX', 'ARCA', 'NASDAQ GM', 'NASDAQ GS', 'NASDAQ CM', 'NYSE AMER'}

def _norm_ex(ex):
    e = (ex or '').strip()
    u = e.upper().replace('.', '')
    if u in ('NASDAQ', 'NASDAQ GM', 'NASDAQ GS', 'NASDAQ CM', 'NMS', 'NGS', 'NCM'): return 'Nasdaq'
    if u in ('NYSE ARCA', 'NYSEARCA', 'ARCA', 'PCX'): return 'NYSE Arca'
    if u in ('NYSE AMERICAN', 'NYSE AMER', 'NYSEAMER', 'NYSE MKT', 'AMEX', 'ASE'): return 'AMEX'
    if u in ('CBOE', 'BATS', 'BZX', 'BZXEXCHANGE'): return 'CBOE'
    if u in ('NYSE', 'NYS'): return 'NYSE'
    if u in ('OTC', 'OTCQB', 'OTCQX', 'PINK', 'EXPM', 'POTA', 'POTC'): return 'OTC'
    return e

def _symbol_rank(sym, ex, popular_idx):
    if sym in popular_idx: return popular_idx[sym]
    u = (ex or '').upper()
    if u in ('OTC',): return 20000
    if u in ('NASDAQ', 'NYSE'): return 1000
    if u in ('NYSE ARCA', 'AMEX', 'CBOE'): return 1500
    return 5000

def _add_sym(out, sym, name, ex, popular_idx):
    sym = (sym or '').upper().strip()
    if not sym or not re.match(r'^[A-Z0-9][A-Z0-9.\-]{0,9}$', sym): return
    if re.search(r'(-WT[A-Z]?|\.WT[A-Z]?|-W[AS]?$|\.W[AS]?$|-U$|\.U$|-R$|\.R$)$', sym): return
    ex = _norm_ex(ex)
    rec = out.get(sym)
    rank = _symbol_rank(sym, ex, popular_idx)
    if rec is None or (name and len(name) > len(rec.get('name') or '')) or (ex and not rec.get('exchange')):
        out[sym] = {'symbol': sym, 'name': name or (rec or {}).get('name') or sym, 'exchange': ex or (rec or {}).get('exchange') or '', 'rank': min(rank, (rec or {}).get('rank', rank))}
    else:
        rec['rank'] = min(rec['rank'], rank)
    # Berkshire-style aliases
    if '-' in sym:
        alt = sym.replace('-', '.')
        if alt not in out:
            out[alt] = {'symbol': alt, 'name': out[sym]['name'], 'exchange': out[sym]['exchange'], 'rank': out[sym]['rank']}

def _nasdaq_symbol_rows(kind):
    d = nasdaq(f'/api/screener/{kind}?tableonly=true&limit=25&offset=0&download=true')
    rows = (d.get('data') or {}).get('rows') or d.get('data') or []
    if isinstance(rows, dict): rows = rows.get('rows') or []
    out = []
    for r in rows if isinstance(rows, list) else []:
        s = (r.get('symbol') or r.get('ticker') or '').upper().strip()
        if not s: continue
        name = (r.get('name') or r.get('companyName') or r.get('company') or '').replace(' Common Stock', '').replace(' Ordinary Shares', '').strip()
        ex = r.get('exchange') or r.get('exCode') or ('Nasdaq' if kind == 'etf' else '')
        out.append((s, name, ex))
    return out

def symbol_universe():
    """Cached full US symbol list for /api/symbols (disk + memory, ~24h)."""
    path = os.path.join(ROOT, 'data', 'symbols.json')
    def go():
        now = time.time()
        if os.path.isfile(path) and now - os.path.getmtime(path) < 86400:
            try:
                data = json.load(open(path))
                rows = data if isinstance(data, list) else data.get('symbols') or []
                if len(rows) > 100: return rows
            except Exception:
                pass
        popular_idx = {s: i for i, (s, _n, _e) in enumerate(_POPULAR_SYMBOLS)}
        out = {}
        for s, n, e in _POPULAR_SYMBOLS:
            _add_sym(out, s, n, e, popular_idx)
        try:
            raw = json.loads(sec_get('https://www.sec.gov/files/company_tickers_exchange.json'))
            fields = raw.get('fields') or ['cik', 'name', 'ticker', 'exchange']
            idx = {n: i for i, n in enumerate(fields)}
            ti, ni, ei = idx.get('ticker', 2), idx.get('name', 1), idx.get('exchange', 3)
            for row in raw.get('data') or []:
                _add_sym(out, str(row[ti] or ''), str(row[ni] or '').strip(), str(row[ei] or '') if len(row) > ei else '', popular_idx)
        except Exception:
            try:
                d = json.loads(sec_get('https://www.sec.gov/files/company_tickers.json'))
                for v in d.values():
                    _add_sym(out, (v.get('ticker') or '').upper(), (v.get('title') or '').strip(), '', popular_idx)
            except Exception:
                pass
        for kind in ('stocks', 'etf'):
            try:
                for s, n, e in _nasdaq_symbol_rows(kind):
                    _add_sym(out, s, n, e, popular_idx)
            except Exception:
                pass
        rows = sorted(out.values(), key=lambda x: (x['rank'], x['symbol']))
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, 'w') as f: json.dump({'ts': now, 'count': len(rows), 'symbols': rows}, f, ensure_ascii=False, separators=(',', ':'))
        except Exception:
            pass
        return rows
    try:
        return cached('symbols:universe', 86400, go)
    except Exception:
        if os.path.isfile(path):
            try:
                data = json.load(open(path))
                return data if isinstance(data, list) else data.get('symbols') or []
            except Exception:
                pass
        return [{'symbol': s, 'name': n, 'exchange': e, 'rank': i} for i, (s, n, e) in enumerate(_POPULAR_SYMBOLS)]


FUNDS = [('Berkshire Hathaway', 1067983), ('Bridgewater Associates', 1350694), ('Renaissance Technologies', 1037389),
         ('Citadel Advisors', 1423053), ('Pershing Square (Ackman)', 1336528), ('Scion Asset Mgmt (Burry)', 1649339),
         ('Duquesne Family Office (Druckenmiller)', 1536411), ('Soros Fund Management', 1029160), ('Tiger Global', 1167483),
         ('Third Point (Loeb)', 1040273), ('Appaloosa (Tepper)', 1656456), ('Point72 (Cohen)', 1603466),
         ('Coatue Management', 1135730), ('ARK Investment', 1697748), ('Vanguard Group', 102909), ('BlackRock', 1364742)]

def parse_infotable(xml_bytes):
    root = ET.fromstring(xml_bytes)
    agg = {}
    for el in root.iter():
        if el.tag.split('}')[-1] != 'infoTable': continue
        d = {c.tag.split('}')[-1]: c for c in el}
        name = (d['nameOfIssuer'].text or '').strip()
        cusip = (d['cusip'].text or '').strip()
        val = float((d['value'].text or '0').replace(',', ''))
        sh = 0.0
        sp = d.get('shrsOrPrnAmt')
        if sp is not None:
            for c in sp:
                if c.tag.split('}')[-1] == 'sshPrnamt': sh = float(c.text or 0)
        pc = d.get('putCall'); pcv = (pc.text or '').strip() if pc is not None else ''
        key = (cusip, pcv)
        a = agg.setdefault(key, {'name': name, 'cusip': cusip, 'putCall': pcv, 'value': 0.0, 'shares': 0.0})
        a['value'] += val; a['shares'] += sh
    return agg

def fund_13f(cik):
    def go():
        sub = json.loads(sec_get(f'https://data.sec.gov/submissions/CIK{cik:010d}.json'))
        rec = sub['filings']['recent']
        filings = [(rec['filingDate'][i], rec['accessionNumber'][i], rec['reportDate'][i]) for i, f in enumerate(rec['form']) if f == '13F-HR'][:2]
        res = []
        for fdate, acc, rdate in filings:
            nodash = acc.replace('-', '')
            idx = json.loads(sec_get(f'https://www.sec.gov/Archives/edgar/data/{cik}/{nodash}/index.json'))
            files = [i['name'] for i in idx['directory']['item'] if i['name'].lower().endswith('.xml') and 'primary_doc' not in i['name'].lower()]
            tbl = None
            for fn in files:
                try:
                    t = sec_get(f'https://www.sec.gov/Archives/edgar/data/{cik}/{nodash}/{fn}', raw=True)
                    if b'infoTable' in t or b'informationTable' in t: tbl = t; break
                except Exception: pass
            if tbl is None: continue
            res.append({'filed': fdate, 'period': rdate, 'acc': acc, 'agg': parse_infotable(tbl)})
        if not res: raise RuntimeError('no 13F table')
        cur = res[0]; prev = res[1] if len(res) > 1 else None
        total = sum(a['value'] for a in cur['agg'].values()) or 1
        rows = []
        for k, a in cur['agg'].items():
            pa = prev['agg'].get(k) if prev else None
            ps = pa['shares'] if pa else 0
            if prev is None: act = ''
            elif pa is None: act = 'NEW'
            elif a['shares'] > ps * 1.01: act = 'ADD'
            elif a['shares'] < ps * 0.99: act = 'REDUCE'
            else: act = 'HOLD'
            chg = ((a['shares'] - ps) / ps * 100) if ps else None
            rows.append({'name': a['name'], 'cusip': a['cusip'], 'putCall': a['putCall'], 'value': a['value'], 'shares': a['shares'],
                         'weight': a['value'] / total * 100, 'action': act, 'chgPct': chg})
        rows.sort(key=lambda r: -r['value'])
        sold = []
        if prev:
            for k, a in prev['agg'].items():
                if k not in cur['agg']: sold.append({'name': a['name'], 'value': a['value'], 'shares': a['shares']})
            sold.sort(key=lambda r: -r['value'])
        return {'cik': cik, 'filed': cur['filed'], 'period': cur['period'], 'prevPeriod': prev['period'] if prev else None,
                'total': total, 'positions': len(rows), 'top': rows[:40], 'sold': sold[:10]}
    return cached(f'13f:{cik}', 6 * 3600, go)

CONCEPTS = {
    'revenue': (['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'], 'flow', 'USD'),
    'grossProfit': (['GrossProfit'], 'flow', 'USD'),
    'operatingIncome': (['OperatingIncomeLoss'], 'flow', 'USD'),
    'netIncome': (['NetIncomeLoss', 'ProfitLoss'], 'flow', 'USD'),
    'epsDiluted': (['EarningsPerShareDiluted'], 'flow', 'USD/shares'),
    'operatingCashFlow': (['NetCashProvidedByUsedInOperatingActivities'], 'flow', 'USD'),
    'capex': (['PaymentsToAcquirePropertyPlantAndEquipment'], 'flow', 'USD'),
    'assets': (['Assets'], 'inst', 'USD'),
    'liabilities': (['Liabilities'], 'inst', 'USD'),
    'equity': (['StockholdersEquity'], 'inst', 'USD'),
    'cash': (['CashAndCashEquivalentsAtCarryingValue'], 'inst', 'USD'),
    'sharesOut': (['WeightedAverageNumberOfDilutedSharesOutstanding'], 'flow', 'shares'),
}

def financials(sym):
    sym = sym.upper()
    def go():
        t = sec_tickers().get(sym) or sec_tickers().get(sym.replace('.', '-'))
        if not t: raise RuntimeError('ticker not found in SEC list (ETFs/foreign issuers have no 10-K)')
        cik, title = t
        facts = json.loads(sec_get(f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json'))['facts'].get('us-gaap', {})
        years = {}
        for field, (names, kind, unit) in CONCEPTS.items():
            best = {}
            for nm in names:
                f = facts.get(nm)
                if not f: continue
                for e in f['units'].get(unit, []):
                    if e.get('form') not in ('10-K', '10-K/A') or e.get('fp') != 'FY': continue
                    end = e['end']
                    if kind == 'flow':
                        try:
                            days = (datetime.strptime(end, '%Y-%m-%d') - datetime.strptime(e['start'], '%Y-%m-%d')).days
                        except Exception: continue
                        if not (340 <= days <= 380): continue
                    key = end[:4] if int(end[5:7]) >= 3 else str(int(end[:4]) - 1)  # fiscal-year label
                    prev = best.get(key)
                    if prev is None or (e['filed'], nm == names[0]) >= (prev[0], prev[2]): best[key] = (e['filed'], e['val'], nm == names[0], end)
            for y, (_, v, _, end) in best.items():
                years.setdefault(y, {'year': y})[field] = v
                years[y]['end'] = end
        rows = [years[y] for y in sorted(years)][-21:]
        for r in rows:
            if r.get('revenue') and r.get('grossProfit') is not None: r['grossMargin'] = r['grossProfit'] / r['revenue'] * 100
            if r.get('revenue') and r.get('operatingIncome') is not None: r['operatingMargin'] = r['operatingIncome'] / r['revenue'] * 100
            if r.get('revenue') and r.get('netIncome') is not None: r['netMargin'] = r['netIncome'] / r['revenue'] * 100
            if r.get('operatingCashFlow') is not None and r.get('capex') is not None: r['freeCashFlow'] = r['operatingCashFlow'] - r['capex']
        return {'symbol': sym, 'name': title, 'cik': cik, 'rows': rows, 'source': 'SEC EDGAR XBRL (10-K annual data)'}
    return cached('fin:' + sym, 12 * 3600, go)

# ---------------------------------------------------------------- Congress (House PTR index + PDFs)
def house_ptr_index(year):
    def go():
        z = zipfile.ZipFile(io.BytesIO(http_get(f'https://disclosures-clerk.house.gov/public_disc/financial-pdfs/{year}FD.zip', raw=True)))
        x = z.read(f'{year}FD.xml').decode('utf-8', 'replace')
        rows = []
        for m in re.findall(r'<Member>(.*?)</Member>', x, re.S):
            g = lambda t: (re.search(f'<{t}>(.*?)</{t}>', m, re.S) or [0, ''])[1].strip()
            if g('FilingType') != 'P': continue
            try: fd = datetime.strptime(g('FilingDate'), '%m/%d/%Y')
            except Exception: continue
            rows.append({'name': f"{g('Prefix')} {g('First')} {g('Last')} {g('Suffix')}".replace('  ', ' ').strip(), 'state': g('StateDst'),
                         'filed': fd.strftime('%Y-%m-%d'), 'docId': g('DocID'), 'year': year,
                         'pdf': f"https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{year}/{g('DocID')}.pdf"})
        rows.sort(key=lambda r: r['filed'], reverse=True)
        return rows
    return cached(f'house:{year}', 3600, go)

TXN_RE = re.compile(r'\s(P|S|S \(partial\)|E)\s+(\d\d/\d\d/\d{4})\s+(\d\d/\d\d/\d{4})\s+(\$[\d,]+(?:\s*-)?(?:\s*\$[\d,]+)?)')

def parse_ptr(doc):
    def go():
        pdf = http_get(doc['pdf'], raw=True, timeout=30)
        with tempfile.NamedTemporaryFile(suffix='.pdf') as f:
            f.write(pdf); f.flush()
            txt = subprocess.run(['pdftotext', '-layout', f.name, '-'], capture_output=True, text=True, timeout=30).stdout
        lines = txt.split('\n'); out = []
        for i, ln in enumerate(lines):
            m = TXN_RE.search(ln)
            if not m: continue
            asset = ln[:m.start()].strip()
            asset = re.sub(r'^(SP|DC|JT)\s+', '', asset)
            j = i + 1; amount = m.group(4)
            if amount.rstrip().endswith('-') and j < len(lines):
                mm = re.search(r'\$[\d,]+', lines[j]); 
                if mm: amount += ' ' + mm.group(0)
            k = i - 1
            while k >= 0 and lines[k].strip() and not TXN_RE.search(lines[k]) and i - k < 3:
                asset = lines[k].strip() + ' ' + asset; k -= 1
            for kk in range(i + 1, min(i + 3, len(lines))):
                s = lines[kk].strip()
                if not s or TXN_RE.search(lines[kk]) or s.startswith(('F', 'S ')) and ':' in s: break
                if re.match(r'^[A-Za-z0-9\(\)\[\]\.,&\- /]+$', s) and '$' not in s: asset += ' ' + s
            tk = re.search(r'\(([A-Z][A-Z\.\-]{0,5})\)', asset)
            out.append({'asset': re.sub(r'\s+', ' ', asset)[:110], 'ticker': tk.group(1) if tk else None,
                        'type': {'P': 'Purchase', 'S': 'Sale', 'S (partial)': 'Sale (partial)', 'E': 'Exchange'}[m.group(1)],
                        'txDate': m.group(2), 'notified': m.group(3), 'amount': amount.strip().rstrip('-').strip()})
        return out
    return cached('ptr:' + doc['docId'], 86400, go)

def congress_recent(n=25):
    year = datetime.now().year
    idx = house_ptr_index(year)
    if len(idx) < n: idx = idx + house_ptr_index(year - 1)
    res = []
    for d in idx[:n]:
        try: tx = parse_ptr(d)
        except Exception: tx = []
        res.append({**d, 'transactions': tx})
    return res

# ---------------------------------------------------------------- snapshot / technicals ("rule-based", not AI)
def technicals(sym):
    h = get_history(sym, 500)
    c = [r['c'] for r in h if r['c']]
    if len(c) < 60: raise RuntimeError('not enough history')
    def sma_n(n): return sum(c[-n:]) / n if len(c) >= n else None
    gains = [max(0, c[i] - c[i - 1]) for i in range(len(c) - 14, len(c))]
    losses = [max(0, c[i - 1] - c[i]) for i in range(len(c) - 14, len(c))]
    ag, al = sum(gains) / 14, sum(losses) / 14
    rsi = 100 - 100 / (1 + ag / al) if al else 100
    last = c[-1]; s20, s50, s200 = sma_n(20), sma_n(50), sma_n(200)
    hi, lo = max(c[-252:]), min(c[-252:])
    def ret(n): return (last / c[-n - 1] - 1) * 100 if len(c) > n else None
    score = 0; notes = []
    if s50 and last > s50: score += 1; notes.append('Price above 50-day average')
    elif s50: score -= 1; notes.append('Price below 50-day average')
    if s200 and last > s200: score += 1; notes.append('Price above 200-day average')
    elif s200: score -= 1; notes.append('Price below 200-day average')
    if s50 and s200 and s50 > s200: score += 1; notes.append('50-day above 200-day (uptrend structure)')
    elif s50 and s200: score -= 1; notes.append('50-day below 200-day (downtrend structure)')
    if rsi > 70: notes.append(f'RSI {rsi:.0f}: overbought zone')
    elif rsi < 30: notes.append(f'RSI {rsi:.0f}: oversold zone')
    else: notes.append(f'RSI {rsi:.0f}: neutral')
    notes.append(f'{(last - lo) / (hi - lo) * 100:.0f}% of 52-week range')
    verdict = 'Bullish' if score >= 2 else 'Bearish' if score <= -2 else 'Neutral'
    return {'symbol': sym.upper(), 'last': last, 'sma20': s20, 'sma50': s50, 'sma200': s200, 'rsi14': rsi, 'hi52': hi, 'lo52': lo,
            'ret1m': ret(21), 'ret3m': ret(63), 'ret6m': ret(126), 'ret1y': ret(252), 'score': score, 'verdict': verdict, 'notes': notes}

# ---------------------------------------------------------------- futures (CNBC contract symbols)
def _third_friday(y, m):
    d = datetime(y, m, 1)
    d += timedelta(days=(4 - d.weekday()) % 7)
    return d + timedelta(days=14)

def fut_symbol(root):
    """Front quarterly contract (H,M,U,Z); rolls 8 days before expiry like CME index futures."""
    codes = {3: 'H', 6: 'M', 9: 'U', 12: 'Z'}
    now = datetime.now(); y = now.year
    for yy in (y, y + 1):
        for m in (3, 6, 9, 12):
            if _third_friday(yy, m) - timedelta(days=8) > now:
                return f'{root}{codes[m]}{str(yy)[2:]}'
FUT_NAMES = {'ES': 'E-mini S&P 500', 'NQ': 'E-mini Nasdaq-100', 'YM': 'E-mini Dow', 'RTY': 'E-mini Russell 2000'}

# ---------------------------------------------------------------- stock screener (Nasdaq screener, all US listings)
_SCREENER_SRC = {'name': 'Nasdaq screener'}

def _screener_from_nasdaq():
    d = nasdaq('/api/screener/stocks?tableonly=true&limit=25&offset=0&download=true', timeout=8)
    rows = (d.get('data') or {}).get('rows') or []
    out = []
    for r in rows:
        last = num(r.get('lastsale'))
        if last is None:
            continue
        out.append({'s': r['symbol'], 'n': (r.get('name') or '').replace(' Common Stock', '').replace(' Class A', ''), 'p': last,
                    'c': num(r.get('netchange')), 'cp': num(r.get('pctchange')), 'v': num(r.get('volume'), 0), 'mc': num(r.get('marketCap')),
                    'sec': r.get('sector') or '', 'ind': r.get('industry') or '', 'ctry': r.get('country') or '', 'ipo': r.get('ipoyear') or ''})
    if not out:
        raise RuntimeError('Nasdaq screener empty')
    _SCREENER_SRC['name'] = 'Nasdaq screener'
    return out

def _screener_from_quotes():
    """Live CNBC quotes for a broad US universe (S&P 500 + NDX + popular names)."""
    symbols, names, secs = [], {}, {}
    try:
        for c in (sp500_list() or []):
            s = c.get('s')
            if s:
                symbols.append(s); names[s] = c.get('n') or s; secs[s] = c.get('sec') or ''
    except Exception:
        pass
    try:
        for s in (ndx_list() or []):
            if s not in names:
                symbols.append(s); names[s] = s; secs[s] = secs.get(s) or ''
    except Exception:
        pass
    # Use a cached universe only. Building symbol_universe() can hang on Nasdaq download=true.
    try:
        uni = _cache_get('symbols:universe', load_disk=True)
        uni_rows = (uni[1] if uni else None) or []
        for it in uni_rows[:400]:
            s = (it.get('symbol') or '').upper()
            if s and s not in names and re.match(r'^[A-Z]{1,5}$', s):
                symbols.append(s); names[s] = it.get('name') or s; secs[s] = it.get('exchange') or ''
    except Exception:
        pass
    # always include a liquid core so the table is never empty when CNBC is up
    for s, n, _ex in _POPULAR_SYMBOLS[:80]:
        if s not in names:
            symbols.append(s); names[s] = n; secs[s] = ''
    seen, uniq = set(), []
    for s in symbols:
        if s and s not in seen:
            seen.add(s); uniq.append(s)
    q = _quote_batches(uniq[:600])
    out = []
    for s in uniq:
        x = q.get(s) or q.get(s.replace('.', '-'))
        if not x or x.get('last') is None:
            continue
        last = x['last']
        prev = x.get('prevClose')
        chg = x.get('change')
        if chg is None and prev not in (None, 0):
            chg = last - prev
        cp = x.get('changePct')
        if cp is None and prev not in (None, 0):
            cp = (last - prev) / prev * 100
        out.append({
            's': s, 'n': names.get(s) or x.get('name') or s, 'p': last,
            'c': chg, 'cp': cp, 'v': _vol(x.get('volume')), 'mc': _mcap(x.get('mktCap')),
            'sec': secs.get(s) or '', 'ind': '', 'ctry': '', 'ipo': '',
        })
    if len(out) < 30:
        raise RuntimeError('only %s CNBC screener quotes' % len(out))
    _SCREENER_SRC['name'] = 'CNBC quotes · S&P 500 / Nasdaq-100 / universe'
    return out

def _load_screener_seed():
    path = os.path.join(DATA_DIR, 'screener_seed.json')
    try:
        d = json.load(open(path, encoding='utf-8'))
    except Exception:
        return None
    rows = d.get('payload') if isinstance(d, dict) else d
    if not (isinstance(rows, list) and len(rows) >= 20):
        return None
    t = _seed_timestamp(d if isinstance(d, dict) else {})
    return t, rows

def _screener_last_good():
    """In-memory, disk cache, or committed seed — whichever has a usable row list."""
    hit = _cache_get('screener:all', load_disk=True)
    if hit and isinstance(hit[1], list) and len(hit[1]) >= 20:
        return hit
    seed = _load_screener_seed()
    if not seed:
        return None
    t, rows = seed
    with _lock:
        cur = _cache.get('screener:all')
        if cur is None or not (isinstance(cur[1], list) and len(cur[1]) >= 20) or cur[0] < t:
            _cache['screener:all'] = (t, rows)
            return (t, rows)
        return cur

def screener_all():
    last = _screener_last_good()
    def go():
        if not nasdaq_blocked():
            try:
                rows = _screener_from_nasdaq()
                if rows:
                    return rows
            except Exception:
                pass
        return _screener_from_quotes()
    try:
        return cached('screener:all', 120, go, persist=True, max_stale=-1, bg_refresh=True, wait=1)
    except LoadingError:
        if last:
            _note(last[0], True)
            _SCREENER_SRC['name'] = 'Screener snapshot · updating'
            return last[1]
        raise

# ---------------------------------------------------------------- Market internals (own build from S&P 500 + Nasdaq-100 quotes)
def sp500_list():
    path = os.path.join(ROOT, 'data', 'sp500.json')
    def go():
        x = http_get('https://en.wikipedia.org/wiki/List_of_S%26P_500_companies', timeout=30)
        rows = re.findall(r'<tr id="[^"]+">\s*<td[^>]*><a[^>]*>([A-Z\.\-]+)</a></td>\s*<td[^>]*>(?:<a[^>]*>)?([^<]+)(?:</a>)?</td>\s*<td[^>]*>([^<]+)</td>', x)
        if len(rows) < 400: raise RuntimeError('S&P 500 constituent list parse failed')
        out = [{'s': s.replace('-', '.'), 'n': unescape(n), 'sec': unescape(sec)} for s, n, sec in rows]
        with open(path, 'w') as f: json.dump({'ts': time.time(), 'rows': out}, f)
        return out
    try:
        return cached('sp500list', 86400, go)
    except Exception:
        if os.path.exists(path):  # last good list from disk (constituents change rarely)
            return json.load(open(path))['rows']
        raise

# Last-resort Nasdaq-100 tickers (rebalanced occasionally). Prefer a live list when a source answers.
_NDX_FALLBACK = [
    'AAPL','ABNB','ADBE','ADI','ADP','ADSK','AEP','AMAT','AMD','AMGN','AMZN','ANSS','APP','ARM','ASML','AVGO','AZN','BIIB',
    'BKNG','BKR','CCEP','CDNS','CDW','CEG','CHTR','CMCSA','COST','CPRT','CRWD','CSGP','CSCO','CSX','CTAS','CTSH','DASH',
    'DDOG','DXCM','EA','EXC','FANG','FAST','FTNT','GEHC','GILD','GOOG','GOOGL','HON','IDXX','INTC','INTU','ISRG','KDP',
    'KHC','KLAC','LIN','LRCX','LULU','MAR','MCHP','MDB','MDLZ','MELI','META','MNST','MRVL','MSFT','MSTR','MU','NFLX',
    'NVDA','NXPI','ODFL','ON','ORLY','PANW','PAYX','PCAR','PDD','PEP','PLTR','PYPL','QCOM','REGN','ROP','ROST','SBUX',
    'SNPS','TEAM','TMUS','TSLA','TTD','TTWO','TXN','VRSK','VRTX','WBD','WDAY','XEL','ZS',
]

def _ndx_from_file():
    path = os.path.join(DATA_DIR, 'ndx.json')
    if not os.path.exists(path):
        return []
    try:
        d = json.load(open(path, encoding='utf-8'))
        rows = d.get('rows') or d
        return [s for s in rows if isinstance(s, str) and s]
    except Exception:
        return []

def ndx_list():
    path = os.path.join(DATA_DIR, 'ndx.json')
    def go():
        if not nasdaq_blocked():
            try:
                d = nasdaq('/api/quote/list-type/nasdaq100')
                rows = [r['symbol'] for r in ((d.get('data') or {}).get('data') or {}).get('rows', [])]
                if len(rows) >= 80:
                    try:
                        with open(path, 'w') as f:
                            json.dump({'ts': time.time(), 'rows': rows}, f)
                    except Exception:
                        pass
                    return rows
            except Exception:
                pass
        disk = _ndx_from_file()
        if len(disk) >= 80:
            return disk
        return list(_NDX_FALLBACK)
    try:
        return cached('ndxlist', 86400, go)
    except Exception:
        disk = _ndx_from_file()
        return disk or list(_NDX_FALLBACK)

def _mcap(s):
    if not s: return None
    m = re.match(r'^([\d\.]+)([TBM]?)$', str(s).replace(',', ''))
    if not m: return None
    return float(m.group(1)) * {'T': 1e12, 'B': 1e9, 'M': 1e6, '': 1}[m.group(2)]

def _quote_batches(symbols, size=60):
    from concurrent.futures import ThreadPoolExecutor
    chunks = [symbols[i:i + size] for i in range(0, len(symbols), size)]
    out = {}
    with ThreadPoolExecutor(6) as ex:
        for part in ex.map(lambda c: get_quotes(c), chunks): out.update(part)
    return out

DMA_STATE = {'ready': 0, 'total': 0, 'running': False, 'date': None, 'data': {}}
_dma_lock = threading.Lock()
def _dma_path(): return os.path.join(ROOT, 'data', 'dma.json')

def dma_worker(symbols):
    DMA_STATE['total'] = len(symbols)
    from concurrent.futures import ThreadPoolExecutor
    today = datetime.now().strftime('%Y-%m-%d')
    def one(s):
        try:
            h = get_history(s, 420); c = [r['c'] for r in h if r['c']]
            if len(c) < 60: return s, None
            s50 = sum(c[-50:]) / 50; s200 = sum(c[-200:]) / 200 if len(c) >= 200 else None
            DMA_STATE['ready'] += 1
            return s, [s50, s200, c[-1], h[-1]['d']]
        except Exception: return s, None
    try:
        DMA_STATE['ready'] = 0
        with ThreadPoolExecutor(5) as ex: res = dict(ex.map(one, symbols))
        data = {k: v for k, v in res.items() if v}
        if len(data) > len(symbols) * 0.6:
            DMA_STATE['data'] = data; DMA_STATE['date'] = today
            with open(_dma_path(), 'w') as f: json.dump({'date': today, 'data': data}, f)
    finally:
        with _dma_lock:
            DMA_STATE['running'] = False

def dma_data(symbols):
    today = datetime.now().strftime('%Y-%m-%d')
    if not DMA_STATE['data'] and os.path.exists(_dma_path()):
        try:
            j = json.load(open(_dma_path())); DMA_STATE['data'] = j['data']; DMA_STATE['date'] = j['date']
        except Exception: pass
    with _dma_lock:
        if DMA_STATE['date'] != today and not DMA_STATE['running']:
            DMA_STATE['running'] = True
            try:
                threading.Thread(target=dma_worker, args=(symbols,), daemon=True).start()
            except RuntimeError:
                DMA_STATE['running'] = False
                raise
    return DMA_STATE['data'], DMA_STATE['date']

def compute_internals():
    cons = sp500_list(); secmap = {c['s']: c['sec'] for c in cons}
    try:
        ndx = ndx_list() or []
    except Exception:
        ndx = []
    symbols = sorted(set(secmap) | set(ndx))
    q = _quote_batches(symbols)
    dma, dma_date = dma_data(symbols)
    rows = []
    for s in symbols:
        x = q.get(s) or q.get(s.replace('.', '-'))
        if not x or x.get('last') is None or x.get('prevClose') in (None, 0): continue
        rows.append((s, x))
    if len(rows) < 80: raise RuntimeError(f'only {len(rows)} quotes returned')
    adv = dec = unch = 0; upv = dnv = 0.0; nh = nl = nh2 = nl2 = 0; above_open = n_open = 0
    a50 = n50 = a200 = n200 = 0
    sectors = {}; times = []; status = {}
    movers = []
    for s, x in rows:
        # Premarket/official close feeds often set last == prevClose; prefer the session change field.
        ch = None
        if x.get('last') is not None and x.get('prevClose') not in (None, 0) and x['last'] != x['prevClose']:
            ch = x['last'] - x['prevClose']
        elif x.get('change') is not None:
            ch = x['change']
        else:
            ch = (x.get('last') or 0) - (x.get('prevClose') or 0)
        vol = num(x.get('volume'), 0) if not isinstance(x.get('volume'), str) else _vol(x.get('volume'))
        if ch > 0: adv += 1; upv += vol
        elif ch < 0: dec += 1; dnv += vol
        else: unch += 1
        if x.get('yrHigh') and x['last'] >= x['yrHigh'] * 0.999: nh += 1
        if x.get('yrLow') and x['last'] <= x['yrLow'] * 1.001: nl += 1
        if x.get('yrHigh') and x['last'] >= x['yrHigh'] * 0.98: nh2 += 1
        if x.get('yrLow') and x['last'] <= x['yrLow'] * 1.02: nl2 += 1
        if x.get('open'): n_open += 1; above_open += 1 if x['last'] > x['open'] else 0
        d = dma.get(s)
        if d:
            n50 += 1; a50 += 1 if x['last'] > d[0] else 0
            if d[1]: n200 += 1; a200 += 1 if x['last'] > d[1] else 0
        sec = secmap.get(s, 'Other (NDX only)')
        e = sectors.setdefault(sec, {'sector': sec, 'adv': 0, 'dec': 0, 'n': 0, 'sum': 0.0})
        e['n'] += 1; e['sum'] += ch / x['prevClose'] * 100; e['adv'] += 1 if ch > 0 else 0; e['dec'] += 1 if ch < 0 else 0
        if x.get('time'): times.append(x['time'])
        status[x.get('mktStatus')] = status.get(x.get('mktStatus'), 0) + 1
        movers.append({'s': s, 'cp': ch / x['prevClose'] * 100, 'n': secmap.get(s)})
    n = len(rows)
    ad = adv / dec if dec else None; ud = upv / dnv if dnv else None
    trin = (ad / ud) if (ad and ud) else None
    movers.sort(key=lambda m: m['cp'])
    for e in sectors.values(): e['avg'] = e['sum'] / e['n']
    return {'asOf': datetime.now().isoformat(timespec='seconds'), 'universe': n, 'adv': adv, 'dec': dec, 'unch': unch, 'advPct': adv / n * 100,
            'adLine': adv - dec, 'upVol': upv, 'downVol': dnv, 'upDownVol': ud, 'trin': trin, 'newHighs': nh, 'newLows': nl, 'near52High': nh2, 'near52Low': nl2,
            'aboveOpenPct': (above_open / n_open * 100) if n_open else None,
            'above50Pct': (a50 / n50 * 100) if n50 else None, 'above200Pct': (a200 / n200 * 100) if n200 else None, 'dmaCovered': n50, 'dmaDate': dma_date,
            'dmaProgress': {'ready': DMA_STATE['ready'], 'total': DMA_STATE['total'], 'running': DMA_STATE['running']},
            'sectors': sorted(sectors.values(), key=lambda e: -e['avg']), 'topUp': movers[-8:][::-1], 'topDown': movers[:8],
            'latestQuoteTime': max(times) if times else None, 'marketStatus': status}

def _vol(s):
    s = str(s or '').replace(',', '').strip()
    m = re.match(r'^([\d\.]+)([KMB]?)$', s)
    return float(m.group(1)) * {'K': 1e3, 'M': 1e6, 'B': 1e9, '': 1}[m.group(2)] if m else 0.0

def internals_cached():
    return cached('internals', 20, compute_internals, persist=True, bg_refresh=True, max_stale=7 * 86400, wait=8)

def heatmap_data():
    def go():
        cons = sp500_list(); secmap = {c['s']: (c['sec'], c['n']) for c in cons}
        q = _quote_batches(sorted(secmap))
        out = []
        for s, (sec, nm) in secmap.items():
            x = q.get(s) or q.get(s.replace('.', '-'))
            if not x or x.get('last') is None or not _mcap(x.get('mktCap')): continue  # no market cap -> no tile (never invent a size)
            out.append({'s': s, 'n': nm, 'sec': sec, 'cp': x.get('changePct'), 'p': x['last'], 'mc': _mcap(x.get('mktCap')), 't': x.get('time')})
        if len(out) < 300: raise RuntimeError('too few quotes')
        return out
    return cached('heatmap', 20, go, bg_refresh=True, max_stale=900, wait=8)

# intraday series (built by the server during the session; one sample / 60 s while the market is open)
SERIES_LOCK = threading.Lock()
def _series_path(day): return os.path.join(ROOT, 'data', f'internals-{day}.json')

def _market_open(d):
    st = d.get('marketStatus') or {}
    tot = sum(st.values()) or 1
    return st.get('REG_MKT', 0) / tot > 0.5

def sample_internals():
    d = cached('internals', 20, compute_internals, persist=True, max_stale=7 * 86400, wait=8)
    lt = d.get('latestQuoteTime') or ''
    day = lt[:10] if lt else datetime.now().strftime('%Y-%m-%d')
    opened = _market_open(d)
    path = _series_path(day)
    with SERIES_LOCK:
        j = json.load(open(path)) if os.path.exists(path) else {'day': day, 'samples': []}
        if opened or not j['samples']:  # while closed keep one closing snapshot so the chart is not empty
            if not j['samples'] or opened:
                j['samples'].append({'t': time.time(), 'open': opened, 'adv': d['adv'], 'dec': d['dec'], 'advPct': d['advPct'], 'upDownVol': d['upDownVol'], 'trin': d['trin'],
                                     'nh': d['newHighs'], 'nl': d['newLows'], 'a50': d['above50Pct'], 'a200': d['above200Pct'], 'aOpen': d['aboveOpenPct'], 'adLine': d['adLine']})
                with open(path, 'w') as f: json.dump(j, f)
    return d

def sampler_loop():
    time.sleep(3)
    while True:
        try:
            now = datetime.now(timezone.utc)
            has_sample = any(name.startswith('internals-') for name in os.listdir(DATA_DIR))
            if not has_sample or is_regular_session(now.timestamp()):
                sample_internals()
        except Exception as e:
            if os.environ.get('VERBOSE'): print('sampler error', e)
        time.sleep(60)

def internals_history():
    files = sorted(f for f in os.listdir(os.path.join(ROOT, 'data')) if f.startswith('internals-'))
    if not files: return {'day': None, 'samples': []}
    return json.load(open(os.path.join(ROOT, 'data', files[-1])))

# ---------------------------------------------------------------- Liquidity gauge (Fed WALCL - TGA - RRP)
H41_ZIP = 'https://www.federalreserve.gov/releases/h41/data/FRB_h41_xml.zip'
FLOW_DEFAULT = 'SPY,QQQ,IWM,NVDA,TSLA,AAPL,AMD,MSFT,META,AMZN,GOOGL,PLTR,MU,AVGO'

def _fred_parse_csv(txt, sid):
    out = []
    for ln in (txt or '').strip().split('\n')[1:]:
        p = ln.split(',')
        if len(p) >= 2 and num(p[1]) is not None: out.append((p[0].strip(), num(p[1])))
    if not out: raise RuntimeError('empty FRED series ' + sid)
    return out

def fred_series(sid, start, timeout=8):
    """WALCL / WTREGEN / RRPONTTLD from FRED. Try the public CSV graph export, then the data file."""
    urls = [
        f'https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={start}',
        f'https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}',
        f'https://fred.stlouisfed.org/data/{sid}.txt',
    ]
    last = None
    for url in urls:
        try:
            txt = http_get(url, ua=SEC_UA, timeout=timeout)
            if url.endswith('.txt'):
                # FRED data file: skip header until a date line
                lines = []
                for ln in txt.splitlines():
                    if re.match(r'^\d{4}-\d{2}-\d{2}\s', ln):
                        parts = ln.split()
                        if len(parts) >= 2: lines.append(parts[0] + ',' + parts[1])
                txt = 'DATE,VAL\n' + '\n'.join(lines)
            return _fred_parse_csv(txt, sid)
        except Exception as e:
            last = e
            continue
    raise last or RuntimeError('FRED unavailable ' + sid)

def h41_week(release, timeout=8):  # release: datetime of the Thursday release
    url = f'https://www.federalreserve.gov/releases/h41/{release:%Y%m%d}/'
    x = http_get(url, timeout=timeout)
    for m in re.finditer(r'<tr[^>]*>(.*?)</tr>', x, re.S):
        row = m.group(1)
        if 't7r' in row and re.search(r'Total\s+assets', row):
            txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', row))
            nums = re.findall(r'\d[\d,]{4,}', txt)
            if nums: return (release - timedelta(days=1)).strftime('%Y-%m-%d'), float(nums[0].replace(',', '')) / 1000.0
    raise RuntimeError('H.4.1 total assets not found ' + url)

def h41_walcl_from_zip():
    """All-banks Total Assets (WALCL) from the Fed H.4.1 SDMX zip — one download, not dozens of weekly HTML pages."""
    raw = http_get(H41_ZIP, timeout=15, raw=True)
    needle = b'SERIES_NAME="RESPPA_N.WW"'
    endtag = b'</kf:Series>'
    block = b''
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        with z.open('H41_data.xml') as f:
            buf = b''; found = False; collected = b''
            while True:
                chunk = f.read(1 << 20)
                if not chunk: break
                data = buf + chunk
                if not found:
                    i = data.find(needle)
                    if i == -1:
                        buf = data[-len(needle) - 80:]
                        continue
                    j = data.rfind(b'<kf:Series', 0, i + 1)
                    found = True
                    data = data[j if j != -1 else i:]
                collected += data
                k = collected.find(endtag)
                if k != -1:
                    block = collected[:k + len(endtag)]
                    break
                if len(collected) > 2_000_000:
                    raise RuntimeError('H.4.1 series block unexpectedly large')
    if not block: raise RuntimeError('H.4.1 zip: series RESPPA_N.WW not found')
    text = block.decode('utf-8', 'replace')
    obs = re.findall(r'OBS_VALUE="([^"]+)"\s+TIME_PERIOD="([^"]+)"', text)
    if not obs:
        obs = [(v, d) for d, v in re.findall(r'TIME_PERIOD="([^"]+)"[^>]*OBS_VALUE="([^"]+)"', text)]
    out = []
    for v, d in obs:
        try: out.append((d, float(v) / 1000.0))  # millions of USD -> billions
        except ValueError: continue
    out.sort(key=lambda x: x[0])
    if len(out) < 8: raise RuntimeError('H.4.1 zip: not enough WALCL observations')
    return out

def h41_pages(weeks=36):
    from concurrent.futures import ThreadPoolExecutor
    today = datetime.now()
    thu = today - timedelta(days=(today.weekday() - 3) % 7)
    rel = [thu - timedelta(days=7 * i) for i in range(weeks)]
    def one(r):
        for d in (r, r + timedelta(days=1), r - timedelta(days=1)):  # holiday weeks shift the release
            try: return h41_week(d)
            except Exception: pass
        return None
    with ThreadPoolExecutor(8) as ex: walcl = [w for w in ex.map(one, rel) if w]
    return sorted(set(walcl))

def _treasury_tga(start):
    tga = []; page = 1
    urls = []
    while page <= 6:
        urls.append(('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?'
                     f'filter=record_date:gte:{start}&sort=-record_date&page%5Bsize%5D=400&page%5Bnumber%5D={page}'))
        page += 1
    page = 1
    last = None
    for u in urls:
        try:
            d = jget(u, timeout=12); rows = d.get('data') or []
        except Exception as e:
            last = e
            # one retry via the same API with an explicit format
            try:
                d = jget(u + '&format=json', timeout=12); rows = d.get('data') or []
            except Exception as e2:
                last = e2
                break
        for r in rows:
            if 'Treasury General Account (TGA) Closing Balance' in r['account_type'] or r['account_type'].startswith('Federal Reserve Account'):
                v = num(r.get('open_today_bal')) if num(r.get('open_today_bal')) is not None else num(r.get('close_today_bal'))
                if v is not None and 'TGA' in r['account_type']: tga.append((r['record_date'], v / 1000.0))
        if len(rows) < 400: break
        page += 1
    if not tga: raise RuntimeError('Treasury DTS: no TGA rows' + (('; ' + str(last)[:120]) if last else ''))
    return sorted(tga)

def _nyfed_rrp(start):
    today = datetime.now()
    urls = [
        f'https://markets.newyorkfed.org/api/rp/reverserepo/propositions/search.json?startDate={start}&endDate={today:%Y-%m-%d}',
        f'https://markets.newyorkfed.org/api/rp/all/search.json?startDate={start}&endDate={today:%Y-%m-%d}',
    ]
    last = None
    for url in urls:
        try:
            d = jget(url, timeout=12)
        except Exception as e:
            last = e
            continue
        byday = {}
        ops = ((d.get('repo') or {}).get('operations')) or d.get('operations') or []
        for op in ops:
            typ = (op.get('operationType') or op.get('type') or '')
            amt = op.get('totalAmtAccepted')
            if amt is None: continue
            if typ and 'Reverse Repo' not in typ and typ != 'RRP': continue
            day = op.get('operationDate') or op.get('date')
            if day:
                byday[day] = byday.get(day, 0) + float(amt) / 1e9
        if byday:
            return sorted(byday.items())
        last = RuntimeError('NY Fed RRP: no operations in ' + url)
    raise last or RuntimeError('NY Fed RRP unavailable')

def liquidity_official(weeks=60):
    """Fetch WALCL / TGA / RRP independently so one 403 cannot void the others."""
    from concurrent.futures import ThreadPoolExecutor
    today = datetime.now()
    start = (today - timedelta(days=weeks * 7 + 10)).strftime('%Y-%m-%d')
    def walcl_go():
        try:
            return [(d, v) for d, v in h41_walcl_from_zip() if d >= start]
        except Exception:
            return h41_pages(min(weeks, 36))
    walcl = tga = rrp = None; errs = []
    with ThreadPoolExecutor(3) as ex:
        fw, ft, fr = ex.submit(walcl_go), ex.submit(_treasury_tga, start), ex.submit(_nyfed_rrp, start)
        try: walcl = fw.result()
        except Exception as e: errs.append('WALCL: ' + str(e)[:160])
        try: tga = ft.result()
        except Exception as e: errs.append('TGA: ' + str(e)[:160])
        try: rrp = fr.result()
        except Exception as e: errs.append('RRP: ' + str(e)[:160])
    return walcl or [], tga or [], rrp or [], errs

def _asof(series, date):
    best = None
    for d, v in series:
        if d <= date: best = v
        else: break
    return best

def _scale_fred(sid, series):
    out = []
    for d, v in series:
        if sid in ('WALCL', 'WTREGEN') and v > 20000:
            v = v / 1000.0
        out.append((d, v))
    return out

def _spy_closes(days=420):
    """SPY daily closes for the overlay. Never raise — missing SPY still yields the gauge."""
    cut = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d')
    # 1) Nasdaq historical
    try:
        h = get_history('SPY', days)
        if h: return h
    except Exception:
        pass
    # 2) CNBC daily chart (1Y / 5Y)
    for rng in ('5Y', '1Y'):
        try:
            d = jget('https://ts-api.cnbc.com/harmony/app/charts/%s.json?symbol=SPY' % rng, timeout=12)
            rows = ((d.get('barData') or {}).get('priceBars')) or []
            out = []
            for r in rows:
                try:
                    t = int(r['tradeTimeinMills']) // 1000
                    day = datetime.fromtimestamp(t, timezone.utc).strftime('%Y-%m-%d')
                    c = float(r['close'])
                except (KeyError, ValueError, TypeError):
                    continue
                if day >= cut:
                    out.append({'d': day, 'c': c})
            out.sort(key=lambda x: x['d'])
            if len(out) >= 8: return out
        except Exception:
            continue
    # 3) Yahoo chart
    try:
        d = json.loads(http_get(
            'https://query1.finance.yahoo.com/v8/finance/chart/SPY?range=2y&interval=1d&events=div%7Csplit',
            ua='Mozilla/5.0', timeout=12))
        result = ((d.get('chart') or {}).get('result') or [None])[0] or {}
        ts = result.get('timestamp') or []
        closes = (((result.get('indicators') or {}).get('quote') or [{}])[0] or {}).get('close') or []
        out = []
        for t, c in zip(ts, closes):
            if c is None: continue
            day = datetime.fromtimestamp(int(t), timezone.utc).strftime('%Y-%m-%d')
            if day >= cut:
                out.append({'d': day, 'c': float(c)})
        if len(out) >= 8: return out
    except Exception:
        pass
    return []

def liquidity():
    today = datetime.now(); start = (today - timedelta(days=400)).strftime('%Y-%m-%d')
    from concurrent.futures import ThreadPoolExecutor, as_completed
    walcl = tga = rrp = None
    labels, errs = {}, []

    def take(name, series, label):
        nonlocal walcl, tga, rrp
        if not series: return
        if name == 'walcl' and not walcl:
            walcl, labels['walcl'] = series, label
        elif name == 'tga' and not tga:
            tga, labels['tga'] = series, label
        elif name == 'rrp' and not rrp:
            rrp, labels['rrp'] = series, label

    def fred_one(name, sid):
        return name, 'FRED', _scale_fred(sid, fred_series(sid, start))

    def official_one():
        return liquidity_official()

    with ThreadPoolExecutor(4) as ex:
        futs = [
            ex.submit(fred_one, 'walcl', 'WALCL'),
            ex.submit(fred_one, 'tga', 'WTREGEN'),
            ex.submit(fred_one, 'rrp', 'RRPONTTLD'),
            ex.submit(official_one),
        ]
        official = None
        try:
            for fut in as_completed(futs, timeout=25):
                try:
                    res = fut.result()
                except Exception as e:
                    errs.append(str(e)[:160])
                    continue
                if isinstance(res, tuple) and len(res) == 3 and res[0] in ('walcl', 'tga', 'rrp'):
                    take(res[0], res[2], res[1])
                else:
                    official = res
                    w, t, r, oerr = res
                    errs.extend(oerr or [])
                    take('walcl', w, 'Fed H.4.1')
                    take('tga', t, 'US Treasury DTS')
                    take('rrp', r, 'NY Fed RRP')
        except TimeoutError:
            errs.append('timeout waiting for liquidity sources')

    used_seed = False
    seed = _load_liquidity_seed()
    if (not walcl or not tga) and seed:
        if not walcl:
            take('walcl', [(x['d'], x['walcl']) for x in seed['rows'] if x.get('walcl') is not None], 'seed')
        if not tga:
            # prefer the seed's daily TGA series baked into weekly rows, plus latestTga
            series = [(x['d'], x['tga']) for x in seed['rows'] if x.get('tga') is not None]
            if seed.get('latestTga'):
                series.append(tuple(seed['latestTga']))
            take('tga', sorted(set(series)), 'seed')
        if not rrp:
            series = [(x['d'], x['rrp']) for x in seed['rows'] if x.get('rrp') is not None]
            if seed.get('latestRrp'):
                series.append(tuple(seed['latestRrp']))
            take('rrp', sorted(set(series)), 'seed')
        used_seed = 'seed' in labels.values()

    if not walcl or not tga:
        raise RuntimeError(
            'Không lấy được số liệu thanh khoản (WALCL/TGA). '
            'Nguồn Fed/Treasury/FRED đang từ chối hoặc hết thời gian chờ. '
            + ('; '.join(errs)[:240] if errs else '')
        )

    spx = _spy_closes()
    if not spx and seed and seed.get('rows'):
        spx = [{'d': x['d'], 'c': x['spy']} for x in seed['rows'] if x.get('spy') is not None]
    rows = []
    for d, w in walcl:
        if d < start: continue
        t = _asof(tga, d); r = _asof(rrp or [], d) or 0.0
        if t is None: continue
        px = None
        for h in spx:
            if h['d'] <= d: px = h['c']
            else: break
        rows.append({'d': d, 'walcl': w, 'tga': t, 'rrp': r, 'net': w - t - r, 'spy': px})
    if len(rows) < 8:
        if seed and len(seed.get('rows') or []) >= 8:
            out = dict(seed)
            out['seed'] = True
            out['source'] = (out.get('source') or 'Số liệu đã lưu') + ' (nguồn gốc đang lỗi, dùng bản lưu trong mã nguồn)'
            return out
        raise RuntimeError('Không đủ dữ liệu thanh khoản trùng ngày để vẽ biểu đồ')
    last = rows[-1]; prev4 = rows[-5] if len(rows) >= 5 else rows[0]
    # Prefer a live official/FRED mix in the source line; mention seed only when used.
    parts = []
    if labels.get('walcl') == 'FRED' and labels.get('tga') == 'FRED' and labels.get('rrp') == 'FRED':
        source, sid = 'FRED (WALCL, WTREGEN, RRPONTTLD)', 'fred'
    else:
        pretty = {
            'FRED': 'FRED',
            'Fed H.4.1': 'Fed H.4.1 (WALCL)',
            'US Treasury DTS': 'US Treasury Daily Treasury Statement (TGA)',
            'NY Fed RRP': 'NY Fed reverse-repo (RRP)',
            'seed': 'bản lưu trong mã nguồn',
        }
        for k in ('walcl', 'tga', 'rrp'):
            if k in labels:
                parts.append(pretty.get(labels[k], labels[k]))
        source = ' + '.join(dict.fromkeys(parts)) or 'Fed / Treasury / NY Fed'
        sid = 'seed' if used_seed and not any(labels.get(k) not in (None, 'seed') for k in ('walcl', 'tga')) else 'official'
        if used_seed and sid != 'seed':
            source += ' (một phần lấy từ bản lưu)'
    latest_tga = tga[-1] if tga else (seed.get('latestTga') if seed else None)
    latest_rrp = rrp[-1] if rrp else (seed.get('latestRrp') if seed else None)
    return {'source': source, 'sourceId': sid, 'rows': rows, 'latest': last, 'chg4w': last['net'] - prev4['net'],
            'units': 'USD billions', 'latestTga': latest_tga, 'latestRrp': latest_rrp,
            'seed': used_seed, 'warnings': errs[:8]}

# ---------------------------------------------------------------- Earnings analysis (own build: SEC XBRL + Nasdaq + 8-K)
def sec_facts(cik):
    return cached(f'facts:{cik}', 6 * 3600, lambda: json.loads(sec_get(f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json'))['facts'].get('us-gaap', {}))

def _dd(a, b): return (datetime.strptime(b, '%Y-%m-%d') - datetime.strptime(a, '%Y-%m-%d')).days

def quarterly_series(facts, names, unit='USD', derive_q4=True):
    """Return {end: value} for single quarters; Q4 derived as FY minus Q1..Q3."""
    q, fy = {}, {}
    for nm in names:
        f = facts.get(nm)
        if not f: continue
        qn = {}
        for e in f['units'].get(unit, []):
            if e.get('form') not in ('10-Q', '10-K', '10-Q/A', '10-K/A') or 'start' not in e: continue
            d = _dd(e['start'], e['end'])
            if 80 <= d <= 100:
                if e['end'] not in qn or e['filed'] >= qn[e['end']][0]: qn[e['end']] = (e['filed'], e['val'], e['start'])  # latest filing wins (split-adjusted)
            elif 340 <= d <= 380 and e['form'].startswith('10-K'):
                if e['end'] not in fy or e['filed'] >= fy[e['end']][0]: fy[e['end']] = (e['filed'], e['start'], e['val'])
        for k, v in qn.items(): q.setdefault(k, v)  # merge concepts (companies switch tags over the years)
    out = {k: v[1] for k, v in q.items()}
    for e, (_f, s, v) in (fy.items() if derive_q4 else []):
        inside = [(k, val[1]) for k, val in q.items() if val[2] >= s and k < e and k > s]
        if len(inside) == 3 and e not in out: out[e] = v - sum(x[1] for x in inside)
    return out

def vn(x, d=1): return f'{x:.{d}f}'.replace('.', ',')
def _fmt_pct(v, d=1): return ('+' if v > 0 else '') + f'{v:.{d}f}%'.replace('.', ',')
def _fmt_b(v):
    a = abs(v)
    return (f'{v / 1e9:.2f} tỷ USD' if a >= 1e9 else f'{v / 1e6:.0f} triệu USD').replace('.', ',')

def er_8k_list(cik, n=8):
    sub = cached(f'sub:{cik}', 3600, lambda: json.loads(sec_get(f'https://data.sec.gov/submissions/CIK{cik:010d}.json')))
    r = sub['filings']['recent']; out = []
    for i, f in enumerate(r['form']):
        if f == '8-K' and '2.02' in (r['items'][i] or '').split(','):
            out.append({'date': r['filingDate'][i], 'acc': r['accessionNumber'][i], 'doc': r['primaryDocument'][i], 'accepted': r.get('acceptanceDateTime', [''] * len(r['form']))[i]})
        if len(out) >= n: break
    return out

def press_release(cik, acc):
    def go():
        nodash = acc.replace('-', '')
        page = sec_get(f'https://www.sec.gov/Archives/edgar/data/{cik}/{nodash}/{acc}-index.html')
        m = re.search(r'EX-99\.1.{0,400}?<a href="([^"]+)"', page, re.S)
        pick = []
        if m: pick = [m.group(1).split('/')[-1]]
        else:
            m2 = re.findall(r'<a href="(/Archives/[^"]+\.htm)"', page); pick = [x.split('/')[-1] for x in m2[1:2]]
        if not pick: raise RuntimeError('no press release doc')
        html = sec_get(f'https://www.sec.gov/Archives/edgar/data/{cik}/{nodash}/{pick[0]}')
        html = re.sub(r'<(script|style)[^>]*>.*?</\1>', ' ', html, flags=re.S | re.I)
        txt = unescape(re.sub(r'<[^>]+>', ' ', re.sub(r'</(p|div|tr|li|h\d)>', '\n', html)))
        txt = re.sub(r'[ \t\xa0]+', ' ', txt); txt = re.sub(r'\n\s*\n+', '\n', txt)
        return {'url': f'https://www.sec.gov/Archives/edgar/data/{cik}/{nodash}/{pick[0]}', 'text': txt[:60000]}
    return cached('pr:' + acc, 86400, go)

KEY_RE = re.compile(r'(record|guidance|outlook|expect|forecast|anticipate|revenue (?:was|is|of|for)|net income|earnings per|data center|gross margin|operating (?:income|margin)|free cash flow|repurchase|dividend)', re.I)
def press_points(text, limit=6):
    pts = []; out_idx = text.lower().find('outlook')
    sents = re.split(r'(?<=[\.\!])\s+(?=[A-Z$])', text.replace('\n', ' '))
    for s in sents:
        s = s.strip()
        if 50 < len(s) < 320 and KEY_RE.search(s) and re.search(r'[\$%\d]', s) and not re.search(r'forward-looking|safe harbor|undue reliance|SEC filings|Item \d', s, re.I):
            if s not in pts: pts.append(s)
        if len(pts) >= limit: break
    outlook = None
    if out_idx >= 0:
        seg = re.sub(r'\s+', ' ', text[out_idx:out_idx + 700])
        outlook = seg[:520]
    return pts, outlook

def price_reaction(sym, date, accepted):
    h = get_history(sym, 900)
    if not h: return None
    ds = [r['d'] for r in h]
    after = False
    if accepted and 'T' in accepted:
        try:
            hh = int(accepted[11:13]); mm = int(accepted[14:16])
            et_h = hh - 5  # acceptanceDateTime is UTC-ish; EDT/EST handled approximately (4-5h)
            after = (hh - 4) * 60 + mm >= 16 * 60 or hh >= 21
        except Exception: pass
    i = next((k for k, d in enumerate(ds) if d >= date), None)
    if i is None or i == 0: return None
    if after:
        if i + 1 >= len(h): return None
        base, tgt, rd = h[i]['c'], h[i + 1]['c'], h[i + 1]['d']
    else:
        base, tgt, rd = h[i - 1]['c'], h[i]['c'], h[i]['d']
    if not base or not tgt: return None
    return {'reportDate': date, 'reactionDate': rd, 'timing': 'sau giờ đóng cửa' if after else 'trước/trong giờ giao dịch', 'timingEn': 'after the close' if after else 'before/during market hours', 'pct': (tgt / base - 1) * 100}

def er_analysis(sym):
    sym = sym.upper()
    t = sec_tickers().get(sym) or sec_tickers().get(sym.replace('.', '-'))
    if not t: raise RuntimeError('Mã không có hồ sơ 10-K/10-Q tại SEC (ETF/ADR/công ty nước ngoài không hỗ trợ)')
    cik, title = t
    facts = sec_facts(cik)
    ser = {k: quarterly_series(facts, names, unit, derive_q4=(k != 'eps')) for k, (names, unit) in {
        'revenue': (['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'], 'USD'),
        'gross': (['GrossProfit'], 'USD'), 'op': (['OperatingIncomeLoss'], 'USD'), 'ni': (['NetIncomeLoss', 'ProfitLoss'], 'USD'),
        'eps': (['EarningsPerShareDiluted'], 'USD/shares')}.items()}
    ends = sorted(ser['revenue'])[-12:]
    quarters = []
    for i, e in enumerate(ends):
        r = ser['revenue'].get(e); g = ser['gross'].get(e); o = ser['op'].get(e); n = ser['ni'].get(e); ep = ser['eps'].get(e)
        q = {'end': e, 'revenue': r, 'gross': g, 'op': o, 'ni': n, 'eps': ep,
             'grossM': (g / r * 100) if (g is not None and r) else None, 'opM': (o / r * 100) if (o is not None and r) else None, 'netM': (n / r * 100) if (n is not None and r) else None}
        if i >= 4 and ser['revenue'].get(ends[i - 4]): q['revYoY'] = (r / ser['revenue'][ends[i - 4]] - 1) * 100 if r else None
        if i >= 4 and ser['eps'].get(ends[i - 4]) and ep is not None and ser['eps'][ends[i - 4]] > 0: q['epsYoY'] = (ep / ser['eps'][ends[i - 4]] - 1) * 100
        if i >= 1 and ser['revenue'].get(ends[i - 1]) and r: q['revQoQ'] = (r / ser['revenue'][ends[i - 1]] - 1) * 100
        quarters.append(q)
    quarters = quarters[-8:]
    # consensus vs actual (Nasdaq / Zacks consensus) – EPS only; revenue consensus is not free
    surprises = []
    try:
        d = nasdaq(f'/api/company/{sym}/earnings-surprise')
        for r in (((d.get('data') or {}).get('earningsSurpriseTable') or {}).get('rows') or []):
            surprises.append({'qtr': r.get('fiscalQtrEnd'), 'date': r.get('dateReported'), 'eps': r.get('eps'), 'est': num(r.get('consensusForecast')), 'surprise': num(r.get('percentageSurprise'))})
    except Exception: pass
    for q in quarters:  # EPS for derived Q4 (not in any 10-Q): use the company-reported EPS from the Nasdaq table when the month matches
        if q['eps'] is None:
            mon = datetime.strptime(q['end'], '%Y-%m-%d').strftime('%b %Y')
            for s_ in surprises:
                if s_['qtr'] == mon and s_['eps'] is not None: q['eps'] = num(s_['eps']); q['epsSrc'] = 'Nasdaq'
    # 8-K item 2.02 history -> price reaction
    k8 = er_8k_list(cik, 8); reactions = []
    for k in k8:
        try:
            pr = price_reaction(sym, k['date'], k['accepted'])
            if pr: pr['acc'] = k['acc']; reactions.append(pr)
        except Exception: pass
    pr_text, pts, outlook, pr_url, pr_date = None, [], None, None, None
    if k8:
        try:
            p = press_release(cik, k8[0]['acc']); pts, outlook = press_points(p['text']); pr_url = p['url']; pr_date = k8[0]['date']
        except Exception as e: pr_text = str(e)
    nxt = None
    try: nxt = ((get_quotes([sym]).get(sym) or {}).get('nextEarnings'))
    except Exception: pass
    pending = None
    if k8 and quarters and _dd(quarters[-1]['end'], k8[0]['date']) > 45:
        pending = f'Báo cáo mới nhất đã công bố ngày {k8[0]["date"]} (8-K) nhưng 10-Q của quý đó chưa được nộp lên SEC, nên bảng số liệu XBRL mới tới quý kết thúc {quarters[-1]["end"]}. Số liệu quý mới nhất xem ở trích đoạn thông cáo và bảng EPS thực tế/dự báo.'
    summary = er_summary_vi(sym, title, quarters, surprises, reactions, bool(outlook or pts), nxt)
    summary_en = er_summary_en(sym, title, quarters, surprises, reactions, bool(outlook or pts), nxt)
    pending_en = None
    if pending:
        pending_en = f'The latest report was released on {k8[0]["date"]} (8-K) but the 10-Q for that quarter has not been filed with the SEC yet, so the XBRL table only runs to the quarter ending {quarters[-1]["end"]}. For the newest quarter, see the press-release excerpt and the actual/consensus EPS table.'
    return {'symbol': sym, 'name': title, 'cik': cik, 'quarters': quarters, 'surprises': surprises, 'reactions': reactions,
            'pressRelease': {'url': pr_url, 'filed': pr_date, 'points': pts, 'outlook': outlook, 'error': pr_text},
            'nextEarnings': nxt, 'pendingQuarter': pending, 'summary': summary, 'summaryEn': summary_en, 'pendingQuarterEn': pending_en,
            'sources': ['SEC EDGAR XBRL companyfacts (10-Q/10-K)', 'SEC EDGAR 8-K Item 2.02 / EX-99.1', 'Nasdaq earnings-surprise (consensus EPS do Zacks)', 'Nasdaq historical prices']}

def er_summary_vi(sym, name, qs, sur, rx, has_pr, nxt):
    L = []
    if not qs: return ['Không đủ dữ liệu quý từ SEC để phân tích.']
    q = qs[-1]
    head = f'{sym} ({name}) – quý kết thúc {q["end"]}:'
    parts = []
    if q.get('revenue'): 
        s = f'doanh thu {_fmt_b(q["revenue"])}'
        if q.get('revYoY') is not None: s += f', {"tăng" if q["revYoY"] >= 0 else "giảm"} {abs(q["revYoY"]):.1f}% so với cùng kỳ'.replace('.', ',')
        if q.get('revQoQ') is not None: s += f' và {"tăng" if q["revQoQ"] >= 0 else "giảm"} {abs(q["revQoQ"]):.1f}% so với quý trước'.replace('.', ',')
        parts.append(s)
    if q.get('eps') is not None: parts.append(f'EPS pha loãng {q["eps"]:.2f} USD'.replace('.', ',') + (f' ({_fmt_pct(q["epsYoY"])} YoY)' if q.get('epsYoY') is not None else ''))
    if parts: L.append(head + ' ' + '; '.join(parts) + '.')
    if sur:
        s0 = sur[0]; beats = sum(1 for s in sur if (s['surprise'] or 0) > 0); n = len(sur)
        if s0['surprise'] is not None and s0['est'] is not None:
            L.append(f'Báo cáo gần nhất ({s0["date"]}): EPS thực tế (non-GAAP) {vn(num(s0["eps"]), 2)} so với dự báo đồng thuận {vn(s0["est"], 2)} → {"vượt" if s0["surprise"] > 0 else "hụt" if s0["surprise"] < 0 else "đúng"} kỳ vọng {vn(abs(s0["surprise"]), 1)}%.')
        L.append(f'Trong {n} quý gần nhất có dữ liệu đồng thuận, công ty vượt dự báo EPS {beats}/{n} quý.')
    m_now, m4 = q, (qs[-5] if len(qs) >= 5 else None)
    mt = []
    for key, lab in (('grossM', 'biên lợi nhuận gộp'), ('opM', 'biên lợi nhuận hoạt động'), ('netM', 'biên lợi nhuận ròng')):
        if m_now.get(key) is not None and m4 and m4.get(key) is not None:
            dl = m_now[key] - m4[key]
            mt.append(f'{lab} {m_now[key]:.1f}% ({"+" if dl >= 0 else ""}{dl:.1f} điểm % so với cùng kỳ năm trước)'.replace('.', ','))
    if mt: L.append('Xu hướng biên: ' + '; '.join(mt) + '.')
    if len(qs) >= 4:
        growth = [x.get('revYoY') for x in qs[-4:] if x.get('revYoY') is not None]
        if len(growth) >= 3:
            tr = 'đang tăng tốc' if growth[-1] > growth[0] + 1 else 'đang chậm lại' if growth[-1] < growth[0] - 1 else 'khá ổn định'
            L.append(f'Tốc độ tăng trưởng doanh thu YoY {tr} (từ {vn(growth[0], 1)}% lên {vn(growth[-1], 1)}% trong {len(growth)} quý gần nhất).')
    if rx:
        r0 = rx[0]; avg = sum(abs(r['pct']) for r in rx) / len(rx); up = sum(1 for r in rx if r['pct'] > 0)
        L.append(f'Phản ứng giá sau báo cáo gần nhất ({r0["reportDate"]}): {_fmt_pct(r0["pct"])} (tính theo phiên {r0["reactionDate"]}, báo cáo {r0["timing"]}). Trung bình {len(rx)} lần gần nhất biến động ±{vn(avg, 1)}%, tăng giá {up}/{len(rx)} lần.')
    if has_pr: L.append('Thông cáo báo cáo lợi nhuận (8-K, EX-99.1) có phần triển vọng/hướng dẫn – xem trích đoạn bên dưới và đọc bản gốc trên SEC.')
    else: L.append('Không đọc được triển vọng/hướng dẫn tự động từ 8-K gần nhất – hãy mở thông cáo gốc.')
    if nxt: L.append(f'Lịch báo cáo tiếp theo (theo CNBC): {nxt}.')
    L.append('Đây là bản tóm tắt tự động theo quy tắc từ dữ liệu công khai, không phải khuyến nghị đầu tư. Doanh thu dự báo đồng thuận không có nguồn miễn phí nên không so sánh được.')
    return L

def _en_b(v):
    a = abs(v)
    return f'${v / 1e9:.2f}B' if a >= 1e9 else f'${v / 1e6:.0f}M'

def er_summary_en(sym, name, qs, sur, rx, has_pr, nxt):
    """English twin of er_summary_vi (same rules, same data)."""
    L = []
    if not qs: return ['Not enough quarterly data from the SEC to analyse.']
    q = qs[-1]
    head = f'{sym} ({name}) - quarter ended {q["end"]}:'
    parts = []
    if q.get('revenue'):
        s = f'revenue {_en_b(q["revenue"])}'
        if q.get('revYoY') is not None: s += f', {"up" if q["revYoY"] >= 0 else "down"} {abs(q["revYoY"]):.1f}% year over year'
        if q.get('revQoQ') is not None: s += f' and {"up" if q["revQoQ"] >= 0 else "down"} {abs(q["revQoQ"]):.1f}% from the prior quarter'
        parts.append(s)
    if q.get('eps') is not None: parts.append(f'diluted EPS ${q["eps"]:.2f}' + (f' ({q["epsYoY"]:+.1f}% YoY)' if q.get('epsYoY') is not None else ''))
    if parts: L.append(head + ' ' + '; '.join(parts) + '.')
    if sur:
        s0 = sur[0]; beats = sum(1 for s in sur if (s['surprise'] or 0) > 0); n = len(sur)
        if s0['surprise'] is not None and s0['est'] is not None:
            L.append(f'Latest report ({s0["date"]}): actual non-GAAP EPS {num(s0["eps"]):.2f} vs consensus {s0["est"]:.2f} -> {"beat" if s0["surprise"] > 0 else "missed" if s0["surprise"] < 0 else "met"} expectations by {abs(s0["surprise"]):.1f}%.')
        L.append(f'Over the last {n} quarters with consensus data, the company beat EPS estimates in {beats}/{n}.')
    m_now, m4 = q, (qs[-5] if len(qs) >= 5 else None)
    mt = []
    for key, lab in (('grossM', 'gross margin'), ('opM', 'operating margin'), ('netM', 'net margin')):
        if m_now.get(key) is not None and m4 and m4.get(key) is not None:
            dl = m_now[key] - m4[key]
            mt.append(f'{lab} {m_now[key]:.1f}% ({"+" if dl >= 0 else ""}{dl:.1f} pts vs the same quarter last year)')
    if mt: L.append('Margin trend: ' + '; '.join(mt) + '.')
    if len(qs) >= 4:
        growth = [x.get('revYoY') for x in qs[-4:] if x.get('revYoY') is not None]
        if len(growth) >= 3:
            tr = 'accelerating' if growth[-1] > growth[0] + 1 else 'slowing' if growth[-1] < growth[0] - 1 else 'fairly stable'
            L.append(f'YoY revenue growth is {tr} (from {growth[0]:.1f}% to {growth[-1]:.1f}% over the last {len(growth)} quarters).')
    if rx:
        r0 = rx[0]; avg = sum(abs(r['pct']) for r in rx) / len(rx); up = sum(1 for r in rx if r['pct'] > 0)
        L.append(f'Price reaction after the latest report ({r0["reportDate"]}): {r0["pct"]:+.1f}% (measured on the {r0["reactionDate"]} session, report released {r0.get("timingEn") or r0["timing"]}). Over the last {len(rx)} reports the average move was +/-{avg:.1f}%, up {up}/{len(rx)} times.')
    if has_pr: L.append('The earnings press release (8-K, EX-99.1) includes an outlook/guidance section - see the excerpt below and read the original on the SEC site.')
    else: L.append('The outlook/guidance could not be read automatically from the latest 8-K - open the original press release.')
    if nxt: L.append(f'Next earnings date (per CNBC): {nxt}.')
    L.append('This is an automatic, rule-based summary of public data, not investment advice. Consensus revenue has no free source, so it cannot be compared.')
    return L


# ---------------------------------------------------------------- live prices (Finnhub websocket, optional)
# Set FINNHUB_API_KEY (free key from finnhub.io) to get real-time US trades (IEX feed) streamed to the UI.
# Without the key none of this runs and the site behaves exactly as before (CNBC polling).
import socket, base64, hashlib, struct, random

FINNHUB_KEY = os.environ.get('FINNHUB_API_KEY', '').strip()
FINNHUB_WS = os.environ.get('FINNHUB_WS_URL', 'wss://ws.finnhub.io')          # overridable for tests
FINNHUB_REST = os.environ.get('FINNHUB_REST_URL', 'https://finnhub.io/api/v1')
LIVE_MAX_SYMS = 50          # Finnhub free tier limit
LIVE_IDLE = 600             # close the websocket after this many seconds without any browser asking for live data
LIVE_BASE = ['SPY', 'QQQ', 'DIA', 'IWM', 'NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA', 'AVGO', 'AMD', 'MU', 'NFLX', 'PLTR',
             'XLK', 'XLF', 'XLE', 'XLV', 'XLY', 'XLC', 'XLI', 'XLP', 'XLU', 'XLB', 'XLRE', 'SMH']
_LIVE_SYM_RE = re.compile(r'^[A-Z]{1,5}(\.[A-Z])?$')
LIVE = {'state': 'off' if not FINNHUB_KEY else 'idle', 'err': None, 'connectedAt': None, 'lastMsg': 0, 'trades': {}, 'ref': {},
        'subs': set(), 'req': {}, 'touched': 0, 'seq': 0, 'started': False, 'm1': {}}
_live_lock = threading.Lock()

def _nth_sunday(y, m, n):
    d = datetime(y, m, 1)
    d += timedelta(days=(6 - d.weekday()) % 7 + 7 * (n - 1))
    return d

def ny_time(ts):
    """UTC epoch -> naive datetime in America/New_York (own DST rule, no tzdata needed)."""
    u = datetime.fromtimestamp(ts, timezone.utc).replace(tzinfo=None)
    start = _nth_sunday(u.year, 3, 2) + timedelta(hours=7)    # 2:00 EST = 07:00 UTC
    end = _nth_sunday(u.year, 11, 1) + timedelta(hours=6)     # 2:00 EDT = 06:00 UTC
    return u - timedelta(hours=4 if start <= u < end else 5)

def is_regular_session(ts):
    t = ny_time(ts)
    return t.weekday() < 5 and (9, 30) <= (t.hour, t.minute) < (16, 0)

class WSError(Exception):
    def __init__(self, msg, status=None): super().__init__(msg); self.status = status

class WSClient:
    """Minimal RFC6455 client (text frames, ping/pong, close). Client frames are masked."""
    def __init__(self, url, ctx):
        self.u = urllib.parse.urlparse(url); self.ctx = ctx; self.sock = None; self.buf = b''; self.frag = b''
    def connect(self, timeout=15):
        u = self.u; tls = u.scheme == 'wss'
        host = u.hostname; port = u.port or (443 if tls else 80)
        s = socket.create_connection((host, port), timeout)
        try:
            if tls: s = self.ctx.wrap_socket(s, server_hostname=host)
            key = base64.b64encode(os.urandom(16)).decode()
            path = (u.path or '/') + ('?' + u.query if u.query else '')
            s.sendall(('GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\n'
                       'Sec-WebSocket-Version: 13\r\nUser-Agent: PhoWallDesk/1.0\r\n\r\n' % (path, u.netloc, key)).encode())
            data = b''
            while b'\r\n\r\n' not in data:
                chunk = s.recv(4096)
                if not chunk: raise WSError('connection closed during handshake')
                data += chunk
                if len(data) > 65536: raise WSError('handshake too large')
            head, _, rest = data.partition(b'\r\n\r\n')
            lines = head.decode('latin-1').split('\r\n')
            status = int(lines[0].split()[1]) if len(lines[0].split()) > 1 else 0
            if status != 101: raise WSError('handshake HTTP %s' % status, status)
            hd = {l.split(':', 1)[0].strip().lower(): l.split(':', 1)[1].strip() for l in lines[1:] if ':' in l}
            want = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
            if hd.get('sec-websocket-accept') != want: raise WSError('bad Sec-WebSocket-Accept')
            self.buf = rest; s.settimeout(1.0); self.sock = s
        except Exception:
            try: s.close()
            except Exception: pass
            raise
    def send(self, opcode, payload=b''):
        n = len(payload); mask = os.urandom(4)
        hdr = bytes([0x80 | opcode])
        if n < 126: hdr += bytes([0x80 | n])
        elif n < 65536: hdr += bytes([0x80 | 126]) + struct.pack('>H', n)
        else: hdr += bytes([0x80 | 127]) + struct.pack('>Q', n)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(hdr + mask + masked)
    def send_json(self, obj): self.send(1, json.dumps(obj).encode())
    def _frame(self):
        b = self.buf
        if len(b) < 2: return None
        op = b[0] & 0x0F; fin = bool(b[0] & 0x80); masked = bool(b[1] & 0x80); n = b[1] & 0x7F; i = 2
        if n == 126:
            if len(b) < 4: return None
            n = struct.unpack('>H', b[2:4])[0]; i = 4
        elif n == 127:
            if len(b) < 10: return None
            n = struct.unpack('>Q', b[2:10])[0]; i = 10
        if masked: i += 4
        if len(b) < i + n: return None
        payload = b[i:i + n]
        if masked:
            m = b[i - 4:i]; payload = bytes(c ^ m[k % 4] for k, c in enumerate(payload))
        self.buf = b[i + n:]
        return op, fin, payload
    def recv(self):
        """Return text message (str), or None on timeout/control frame. Raises WSError on close."""
        while True:
            f = self._frame()
            if f is None:
                try: chunk = self.sock.recv(65536)
                except (socket.timeout, TimeoutError): return None
                if not chunk: raise WSError('connection closed by server')
                self.buf += chunk; continue
            op, fin, payload = f
            if op == 9: self.send(10, payload); continue            # ping -> pong
            if op == 10: continue
            if op == 8:
                try: self.send(8, payload[:2])
                except Exception: pass
                raise WSError('server closed websocket')
            if op in (1, 2, 0):
                self.frag += payload
                if fin:
                    msg, self.frag = self.frag, b''
                    return msg.decode('utf-8', 'replace')
    def close(self):
        try: self.sock.close()
        except Exception: pass

def live_enabled(): return bool(FINNHUB_KEY)

def live_touch(symbols=None):
    """A browser asked for live data: wake the connection and remember which symbols it wants."""
    if not FINNHUB_KEY: return
    now = time.time()
    with _live_lock:
        LIVE['touched'] = now
        for s in symbols or []:
            s = s.strip().upper()
            if _LIVE_SYM_RE.match(s): LIVE['req'][s] = now
    live_start()

def live_desired():
    now = time.time()
    with _live_lock:
        for s in [s for s, t in LIVE['req'].items() if now - t > 3600]: del LIVE['req'][s]
        extra = [s for s, t in sorted(LIVE['req'].items(), key=lambda kv: -kv[1]) if s not in LIVE_BASE]
    return (LIVE_BASE + extra)[:LIVE_MAX_SYMS]

def _live_ingest(msg):
    try: d = json.loads(msg)
    except ValueError: return
    t = d.get('type')
    if t == 'trade':
        with _live_lock:
            for x in d.get('data') or []:
                s, p, ts = x.get('s'), x.get('p'), x.get('t')
                if not s or p is None or not ts: continue
                cur = LIVE['trades'].get(s)
                if cur and ts < cur['t']: continue
                LIVE['seq'] += 1
                LIVE['trades'][s] = {'p': float(p), 't': int(ts), 'v': x.get('v'), 'reg': is_regular_session(ts / 1000), 'seq': LIVE['seq']}
                # current 1-minute bar built from every trade (o,h,l,c + IEX volume): the browser uses it so ticks inside one second are not lost
                mk = int(ts) // 60000 * 60000; fp = float(p); b = LIVE['m1'].get(s)
                if not b or mk > b[0]: LIVE['m1'][s] = [mk, fp, fp, fp, fp, float(x.get('v') or 0)]
                elif mk == b[0]:
                    b[2] = max(b[2], fp); b[3] = min(b[3], fp); b[4] = fp; b[5] += float(x.get('v') or 0)
    elif t == 'error':
        with _live_lock: LIVE['err'] = str(d.get('msg'))[:120]

def _live_session():
    ws = WSClient(FINNHUB_WS + '?token=' + FINNHUB_KEY, SSL_CTX)
    with _live_lock: LIVE['state'] = 'connecting'
    ws.connect()
    with _live_lock:
        LIVE['state'] = 'live'; LIVE['err'] = None; LIVE['connectedAt'] = time.time(); LIVE['lastMsg'] = time.time(); LIVE['subs'] = set()
    last_ping = time.time()
    try:
        while True:
            if time.time() - LIVE['touched'] > LIVE_IDLE: return 'idle'
            want = set(live_desired())
            for s in list(LIVE['subs'] - want)[:10]:
                ws.send_json({'type': 'unsubscribe', 'symbol': s}); LIVE['subs'].discard(s)
            for s in [s for s in live_desired() if s not in LIVE['subs']][:10]:
                ws.send_json({'type': 'subscribe', 'symbol': s}); LIVE['subs'].add(s)
            msg = ws.recv()
            if msg is not None:
                LIVE['lastMsg'] = time.time(); _live_ingest(msg)
            elif time.time() - LIVE['lastMsg'] > 90:
                raise WSError('no data for 90s')
            if time.time() - last_ping > 25:
                ws.send(9, b'pw'); last_ping = time.time()
    finally:
        ws.close()
        with _live_lock: LIVE['state'] = 'idle'; LIVE['subs'] = set()

def _live_manager():
    backoff = 2
    while True:
        if time.time() - LIVE['touched'] > LIVE_IDLE:
            time.sleep(2); continue
        t0 = time.time()
        try:
            _live_session(); backoff = 2
        except WSError as e:
            with _live_lock: LIVE['err'] = str(e)[:120]
            st = e.status
            backoff = 300 if st in (401, 403) else 120 if st == 429 else min(backoff * 2, 120)
        except Exception as e:
            with _live_lock: LIVE['err'] = (type(e).__name__ + ': ' + str(e))[:120].replace(FINNHUB_KEY, '***')
            backoff = min(backoff * 2, 120)
        if time.time() - t0 > 60: backoff = 2
        with _live_lock: LIVE['state'] = 'retry'
        time.sleep(backoff)

def _live_seeder():
    """REST /quote (limit 60/min -> max ~48/min here) gives previous close and the last regular price when no trade has arrived yet."""
    while True:
        time.sleep(1)
        if time.time() - LIVE['touched'] > LIVE_IDLE or LIVE['state'] not in ('live', 'connecting'): continue
        now = time.time()
        todo = [s for s in live_desired() if now - (LIVE['ref'].get(s) or {}).get('at', 0) > 900]
        todo.sort(key=lambda s: s in LIVE_BASE)   # browser-requested extras first
        for s in todo[:1]:
            try:
                req = urllib.request.Request(FINNHUB_REST + '/quote?symbol=' + urllib.parse.quote(s), headers={'X-Finnhub-Token': FINNHUB_KEY, 'User-Agent': 'PhoWallDesk/1.0'})
                with urllib.request.urlopen(req, timeout=15, context=SSL_CTX) as r: q = json.loads(r.read().decode())
                with _live_lock:
                    LIVE['ref'][s] = {'c': q.get('c'), 'pc': q.get('pc'), 'h': q.get('h'), 'l': q.get('l'), 'o': q.get('o'), 't': q.get('t'), 'at': time.time()}
            except urllib.error.HTTPError as e:
                with _live_lock:
                    LIVE['ref'].setdefault(s, {'at': time.time()})['at'] = time.time()
                    if e.code == 429: LIVE['err'] = 'REST 429'
                if e.code == 429: time.sleep(30)
            except Exception:
                with _live_lock: LIVE['ref'].setdefault(s, {'at': time.time()})['at'] = time.time()
            time.sleep(1.3)

def live_start():
    if not FINNHUB_KEY: return
    with _live_lock:
        if LIVE['started']: return
        LIVE['started'] = True
    threading.Thread(target=_live_manager, daemon=True, name='finnhub-ws').start()
    threading.Thread(target=_live_seeder, daemon=True, name='finnhub-rest').start()

def live_item(s):
    """Snapshot of one symbol or None."""
    tr = LIVE['trades'].get(s); ref = LIVE['ref'].get(s) or {}
    pc, c = ref.get('pc'), ref.get('c')
    if tr:
        price, ts, src, reg = tr['p'], tr['t'], 'ws', tr['reg']
        base = pc if reg else (c or pc)     # extended-hours trade is measured against the regular close
    elif c:
        price, ts, src, reg, base = c, (ref.get('t') or 0) * 1000, 'rest', None, pc
    else:
        return None
    it = {'s': s, 'p': price, 't': ts, 'src': src, 'reg': reg, 'pc': pc, 'seq': tr['seq'] if tr else 0}
    if tr and LIVE['m1'].get(s): it['b'] = list(LIVE['m1'][s])
    if base:
        it['chg'] = round(price - base, 4); it['pct'] = round((price / base - 1) * 100, 4)
    return it

def live_snapshot(symbols=None):
    syms = symbols or sorted(set(live_desired()) | set(LIVE['trades']))
    with _live_lock:
        items = {s: it for s in syms for it in [live_item(s)] if it}
        state = LIVE['state']; err = LIVE['err']
    return {'enabled': live_enabled(), 'state': state, 'err': err, 'session': is_regular_session(time.time()),
            'source': 'Finnhub (IEX)', 'time': int(time.time() * 1000), 'items': items}

def live_status():
    return {'enabled': live_enabled(), 'state': LIVE['state'], 'err': LIVE['err'], 'subscribed': len(LIVE['subs']), 'trades': len(LIVE['trades']),
            'lastMsgAgo': round(time.time() - LIVE['lastMsg']) if LIVE['lastMsg'] else None}

def live_merge_quotes(out):
    """Overlay fresher live regular-session trades onto CNBC quotes (copy; the cache is untouched)."""
    if not FINNHUB_KEY or not out: return out
    res = None
    for k, q in out.items():
        tr = LIVE['trades'].get(k)
        if not tr or not tr['reg'] or q.get('type') in ('FUTURE',) or str(k).startswith(('.', 'FUT:', '@')): continue
        try: qt = datetime.fromisoformat(q['time']).timestamp() * 1000 if q.get('time') else 0
        except Exception: qt = 0
        if tr['t'] <= qt or q.get('mktStatus') not in ('REG_MKT', None): continue
        n = dict(q); p = tr['p']; pc = q.get('prevClose') or (LIVE['ref'].get(k) or {}).get('pc')
        n['last'] = p; n['live'] = True
        n['time'] = datetime.fromtimestamp(tr['t'] / 1000, timezone.utc).isoformat()
        if pc: n['prevClose'] = pc; n['change'] = round(p - pc, 4); n['changePct'] = round((p / pc - 1) * 100, 4)
        if q.get('high') is not None: n['high'] = max(q['high'], p)
        if q.get('low') is not None: n['low'] = min(q['low'], p)
        if res is None: res = dict(out)
        res[k] = n
    return res if res is not None else out

def live_stream(h, symbols):
    """Server-Sent Events: a snapshot, then ~1 update/second with only the symbols that changed."""
    h.send_response(200)
    h.send_header('Content-Type', 'text/event-stream; charset=utf-8'); h.send_header('Cache-Control', 'no-cache, no-transform')
    h.send_header('X-Accel-Buffering', 'no')
    h.end_headers()
    def ev(name, obj): h.wfile.write(('event: %s\ndata: %s\n\n' % (name, json.dumps(obj, separators=(',', ':')))).encode()); h.wfile.flush()
    try:
        if not FINNHUB_KEY:
            ev('snapshot', {'enabled': False, 'items': {}}); return
        live_touch(symbols)
        snap = live_snapshot(); sent = {s: it['seq'] or it['p'] for s, it in snap['items'].items()}
        want = set(symbols) | set(LIVE_BASE[:8]) if symbols else None
        if want: snap['items'] = {s: v for s, v in snap['items'].items() if s in want}
        ev('snapshot', snap)
        sent = {s: (it['seq'], it['p']) for s, it in snap['items'].items()}
        last_state = snap['state']; hb = time.time(); t_end = time.time() + 1500   # client reconnects automatically
        while time.time() < t_end:
            time.sleep(1); live_touch(symbols)
            snap = live_snapshot(); ups = {}
            for s, it in snap['items'].items():
                if want and s not in want: continue
                key = (it['seq'], it['p'])
                if sent.get(s) != key: ups[s] = it; sent[s] = key
            if ups or snap['state'] != last_state:
                ev('tick', {'state': snap['state'], 'session': snap['session'], 'items': ups}); last_state = snap['state']; hb = time.time()
            elif time.time() - hb > 15:
                h.wfile.write(b': hb\n\n'); h.wfile.flush(); hb = time.time()
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
        pass


# ---------------------------------------------------------------- freshness metadata (shown as badges in the UI)
SRC = {  # path -> (source, class)  class: realtime | delayed | eod | daily | quarterly | news
    '/api/quotes': ('CNBC quote service (Nasdaq/CTA last sale)', 'realtime'),
    '/api/news': ('RSS: CNBC · MarketWatch · Seeking Alpha · Google News', 'news'),
    '/api/og': ('Open Graph (publisher page)', 'news'),
    '/api/search': ('Nasdaq symbol lookup', 'daily'),
    '/api/symbols': ('SEC company_tickers_exchange + Nasdaq screener', 'daily'),
    '/api/history': ('Daily history (Yahoo / CNBC / Stooq / Nasdaq)', 'eod'),
    '/api/bars': ('CNBC chart (intraday) + Nasdaq historical (daily); live ticks from Finnhub (IEX) when enabled', 'realtime'),
    '/api/technicals': ('Nasdaq historical prices (own calculation)', 'eod'),
    '/api/earnings': ('Nasdaq earnings calendar (Zacks); Finnhub earnings calendar as fallback', 'daily'),
    '/api/screener': ('Stock screener (Nasdaq or CNBC live quotes)', 'delayed'),
    '/api/screener/all': ('Stock screener (Nasdaq or CNBC live quotes)', 'delayed'),
    '/api/gex': ('Option chain (Yahoo or Nasdaq, ~15 min delayed, OI = prior close) + own Black-Scholes', 'delayed'),
    '/api/flow': ('Option chain (Yahoo or Nasdaq, volume ~15 min delayed)', 'delayed'),
    '/api/rrg': ('Relative rotation from daily history (Yahoo / CNBC / Stooq)', 'eod'),
    '/api/13f': ('SEC EDGAR 13F-HR', 'quarterly'),
    '/api/13f/funds': ('SEC EDGAR', 'quarterly'),
    '/api/financials': ('SEC EDGAR XBRL 10-K', 'quarterly'),
    '/api/congress': ('US House Clerk PTR (PDF parsed)', 'daily'),
    '/api/internals': ('Own build from CNBC quotes of S&P 500 + Nasdaq-100 members', 'realtime'),
    '/api/internals/history': ('Own server-side samples (1 / minute while market open)', 'realtime'),
    '/api/heatmap': ('Own build from CNBC quotes of S&P 500 members', 'realtime'),
    '/api/liquidity': ('Fed H.4.1 / US Treasury DTS / NY Fed RRP (or FRED when reachable)', 'daily'),
    '/api/er': ('SEC EDGAR XBRL + 8-K EX-99.1 + Nasdaq consensus EPS', 'quarterly'),
    '/api/quant/klines': ('Binance Public Data API (crypto) / Yahoo & CNBC (US stocks)', 'realtime'),
    '/api/quant/exchanges': ('Multi-exchange public REST (Binance, Coinbase, Kraken, OKX, Bitstamp, Binance.US)', 'realtime'),
    '/api/quant/fundamentals': ('CNBC + SEC EDGAR XBRL + Finnhub / Binance 24h', 'delayed'),
    '/api/quant/liquidity': ('Binance L2 Orderbook (crypto) / Option Chain GEX (US stocks)', 'realtime'),
    '/api/quant/volsurface': ('Option Chain OI + 30D Realized Vol / Binance Rolling Vol', 'delayed'),
    '/api/quant/ticks': ('Binance Live Trades (crypto) / CNBC 1m Intraday (US stocks)', 'realtime'),
    '/api/quant/network': ('60D US Equity & 72h Crypto Live Return Correlation Network', 'delayed'),
    '/api/quant/market3d': ('CNBC S&P 500 Live Quotes + Binance 24h Crypto', 'realtime'),
}
def _iso_max(vals):
    vals = [v for v in vals if v]
    return max(vals) if vals else None

def freshness_headers(path, res, meta):
    if path not in SRC: return {}
    source, cls = SRC[path]
    now = time.time(); data_time = None; note = ''
    try:
        if path == '/api/quotes' and isinstance(res, dict):
            data_time = _iso_max([v.get('time') for v in res.values()])
            sts = {v.get('mktStatus') for v in res.values()}
            exts = [v['ext']['time'] for v in res.values() if v.get('ext') and v['ext'].get('time')]
            if data_time:
                age = now - datetime.fromisoformat(data_time).timestamp()
                if exts: data_time = _iso_max([data_time] + exts); age = now - datetime.fromisoformat(data_time).timestamp()
                if age > 600 and not (sts & {'REG_MKT', 'PRE_MKT', 'POST_MKT'}): cls = 'closed'; note = 'Thị trường đang đóng cửa – hiển thị giá cuối phiên'
                elif age > 600: cls = 'closed'; note = 'Giao dịch thưa hoặc đã đóng cửa'
        elif path == '/api/news' and isinstance(res, list) and res: data_time = datetime.fromtimestamp(res[0]['ts'], timezone.utc).isoformat()
        elif path in ('/api/history', '/api/technicals') and isinstance(res, list) and res:
            data_time = res[-1]['d']
            if meta.get('stale'):
                note = 'Bản lưu gần nhất · nguồn live đang gián đoạn'
        elif path == '/api/bars' and isinstance(res, dict) and res.get('bars'):
            lb = res['bars'][-1]; source = res.get('source') or source
            if res.get('kind') == 'intraday':
                data_time = datetime.fromtimestamp(lb['t'], timezone.utc).isoformat()
                if now - lb['t'] > 1200: cls = 'closed'; note = 'Thị trường đóng cửa – nến của phiên gần nhất'
            else:
                data_time = lb.get('d')
                cls = 'eod'
                note = 'Nến ngày từ ' + (res.get('source') or 'nguồn lịch sử') + '. Phiên hôm nay được bổ sung từ CNBC khi có.'
        elif path == '/api/internals' and isinstance(res, dict):
            data_time = res.get('latestQuoteTime')
            if not _market_open(res): cls = 'closed'; note = 'Thị trường đóng cửa – số liệu của phiên gần nhất'
        elif path == '/api/heatmap' and isinstance(res, list):
            data_time = _iso_max([r.get('t') for r in res])
            if data_time and now - datetime.fromisoformat(data_time).timestamp() > 600: cls = 'closed'; note = 'Thị trường đóng cửa – giá cuối phiên'
        elif path == '/api/internals/history' and isinstance(res, dict) and res.get('samples'):
            data_time = datetime.fromtimestamp(res['samples'][-1]['t'], timezone.utc).isoformat(); note = f"{len(res['samples'])} mẫu trong ngày {res.get('day')}"
        elif path == '/api/13f' and isinstance(res, dict): data_time = res.get('filed'); note = 'kỳ báo cáo ' + str(res.get('period'))
        elif path == '/api/financials' and isinstance(res, dict) and res.get('rows'): data_time = res['rows'][-1].get('end')
        elif path == '/api/congress' and isinstance(res, list) and res: data_time = res[0].get('filed')
        elif path == '/api/liquidity' and isinstance(res, dict): data_time = res['latest']['d']; note = 'Fed H.4.1 cập nhật hằng tuần (thứ Năm)'
        elif path == '/api/er' and isinstance(res, dict): data_time = (res['quarters'][-1]['end'] if res.get('quarters') else None)
        elif path in ('/api/gex', '/api/flow'):
            if isinstance(res, dict) and res.get('source'):
                source = res['source']
            note = 'Giá quyền chọn trễ ~15 phút; open interest cập nhật 1 lần/ngày'
            if isinstance(res, dict) and (res.get('staleNoteVi') or res.get('staleNote')):
                note = res.get('staleNoteVi') or res.get('staleNote')
            elif isinstance(res, dict) and res.get('unavailable'):
                note = 'Chưa có dữ liệu GEX'
            elif meta.get('stale'):
                note += ' · bản lưu gần nhất vì nguồn đang gián đoạn'
            if isinstance(res, dict) and res.get('asOf'):
                data_time = res.get('asOf')
        elif path == '/api/rrg' and isinstance(res, dict):
            if res.get('source'):
                source = res['source']
            if res.get('series'):
                last_pts = [((s.get('points') or [{}])[-1].get('d')) for s in res['series']]
                data_time = _iso_max(last_pts)
        elif path in ('/api/screener', '/api/screener/all'):
            source = _SCREENER_SRC.get('name') or source
            if meta.get('stale'):
                note = 'Bản lưu · đang cập nhật từ CNBC hoặc Nasdaq'
        elif path == '/api/earnings': note = 'lịch theo ngày'
    except Exception: pass
    fetched = meta.get('fetched') or now
    h = {'X-PW-Source': source, 'X-PW-Fresh': cls, 'X-PW-Fetched': datetime.fromtimestamp(fetched, timezone.utc).isoformat(),
         'X-PW-Age': str(int(now - fetched)), 'X-PW-Stale': '1' if meta.get('stale') else '0', 'X-PW-Note': urllib.parse.quote(note)}
    if data_time: h['X-PW-Data-Time'] = data_time
    return h

# ---------------------------------------------------------------- HTTP handler
def api(path, q):
    g = lambda k, d=None: (q.get(k) or [d])[0]
    if path == '/api/quotes':
        syms = (g('symbols') or '').split(',')
        if FINNHUB_KEY and len(syms) <= 25: live_touch(syms)
        return live_merge_quotes(get_quotes(syms))
    if path == '/api/live':
        syms = [x.strip().upper() for x in (g('symbols') or '').split(',') if x.strip()]
        if FINNHUB_KEY: live_touch(syms)
        return live_snapshot([x for x in syms if _LIVE_SYM_RE.match(x)] or None)
    if path == '/api/news':
        return get_news(g('feed', 'top'), (g('symbol') or '').upper() or None, int(g('limit', 40)))
    if path == '/api/og':
        return og_image(g('url', ''))
    if path == '/api/search':
        return search_symbols(g('q', ''))
    if path == '/api/symbols':
        return symbol_universe()
    if path == '/api/history':
        h = get_history(g('symbol', 'SPY'), int(g('days', 800)))
        return h
    if path == '/api/bars':
        sym = (g('symbol', 'SPY') or 'SPY')
        if FINNHUB_KEY and _LIVE_SYM_RE.match(sym.strip().upper()): live_touch([sym])
        return get_bars(sym, g('tf', '5m'))
    if path == '/api/earnings':
        return get_earnings(g('date', datetime.now().strftime('%Y-%m-%d')))
    if path == '/api/screener':
        return get_screener(g('exchange', 'nasdaq'), g('sort', 'marketCap'), g('order', 'desc'), int(g('limit', 50)))
    if path == '/api/gex/wanted':
        return get_gex_wanted()
    if path == '/api/gex':
        return get_gex(g('symbol', 'SPY'))
    if path == '/api/flow':
        syms = [s.strip().upper() for s in (g('symbols') or FLOW_DEFAULT).split(',') if s.strip()] or FLOW_DEFAULT.split(',')
        return get_flow(syms)
    if path == '/api/rrg':
        syms = (g('symbols') or ','.join(SECTORS)).split(',')
        return cached('rrg:' + ','.join(syms) + (g('bench') or ''), 1800, lambda: compute_rrg(syms, g('bench', 'SPY')),
                      persist=True, max_stale=6 * 3600, bg_refresh=True, wait=10)
    if path == '/api/13f/funds':
        return [{'name': n, 'cik': c} for n, c in FUNDS]
    if path == '/api/13f':
        return fund_13f(int(g('cik', '1067983')))
    if path == '/api/financials':
        return financials(g('symbol', 'NVDA'))
    if path == '/api/congress':
        n = int(g('n', 20))
        return cached('congress:' + str(n), 1800, lambda: congress_recent(n),
                      persist=True, max_stale=6 * 3600, bg_refresh=True, wait=10)
    if path == '/api/technicals':
        return technicals(g('symbol', 'SPY'))
    if path == '/api/internals':
        return internals_cached()
    if path == '/api/internals/history':
        return internals_history()
    if path == '/api/heatmap':
        return heatmap_data()
    if path == '/api/screener/all':
        return screener_all()
    if path == '/api/liquidity':
        return cached('liquidity', 3600, liquidity, persist=True, max_stale=7 * 86400, bg_refresh=True, wait=12)
    if path == '/api/er':
        return cached('er:' + g('symbol', 'NVDA').upper(), 900, lambda: er_analysis(g('symbol', 'NVDA')),
                      persist=True, max_stale=6 * 3600, bg_refresh=True, wait=10)
    if path == '/api/status':
        with _lock:
            cache_entries, cache_bytes = len(_cache), _cache.bytes_used
        return {'time': datetime.now().isoformat(timespec='seconds'), 'cacheEntries': cache_entries, 'cacheBytes': cache_bytes, 'dma': {k: DMA_STATE[k] for k in ('ready', 'total', 'running', 'date')}, 'live': live_status()}
    if path.startswith('/api/quant/'):
        import quant as _q, sys as _sys
        _srv = _sys.modules[__name__]
        if path == '/api/quant/klines':
            return _q.quant_klines(_srv, g('symbol', 'BTCUSDT'), g('interval', '1h'), int(g('limit', 240)))
        if path == '/api/quant/exchanges':
            return _q.quant_exchanges(g('base', 'BTC'))
        if path == '/api/quant/fundamentals':
            return _q.quant_fundamentals(_srv, g('symbol', 'NVDA'))
        if path == '/api/quant/liquidity':
            return _q.quant_liquidity(_srv, g('symbol', 'BTCUSDT'))
        if path == '/api/quant/volsurface':
            return _q.quant_volsurface(_srv, g('symbol', 'SPY'))
        if path == '/api/quant/ticks':
            return _q.quant_ticks(_srv, g('symbol', 'BTCUSDT'))
        if path == '/api/quant/network':
            return _q.quant_network(_srv, g('mode', 'equity'))
        if path == '/api/quant/market3d':
            return _q.quant_market3d(_srv)
        return None
    if path == '/api/hormuz':
        from hormuz import get_hormuz
        return get_hormuz()
    if path == '/api/health':
        return {'ok': True, 'time': datetime.now().isoformat()}
    return None

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)
    def log_message(self, fmt, *args):
        if os.environ.get('VERBOSE'): super().log_message(fmt, *args)
    def end_headers(self):
        if not self.path.startswith('/api/'):
            self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == '/api/live/stream':
            qs = urllib.parse.parse_qs(u.query)
            syms = [x.strip().upper() for x in (qs.get('symbols') or [''])[0].split(',') if _LIVE_SYM_RE.match(x.strip().upper())][:40]
            return live_stream(self, syms)
        if u.path.startswith('/api/'):
            _tl.meta = {'fetched': None, 'stale': False}
            hdr = {}
            try:
                res = api(u.path, urllib.parse.parse_qs(u.query))
                code = 200 if res is not None else 404
                body = json.dumps(res if res is not None else {'error': 'not found'}).encode()
                hdr = freshness_headers(u.path, res, _tl.meta)
            except LoadingError as e:
                code = 202
                body = json.dumps({'loading': True, 'error': str(e)[:300]}).encode()
            except Exception as e:
                code = 502; body = json.dumps({'error': str(e)[:300]}).encode()
                if os.environ.get('VERBOSE'): traceback.print_exc()
            self.send_response(code)
            for k, v in hdr.items():
                self.send_header(k, _http_header_value(v))
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers(); self.wfile.write(body); return
        if u.path in ('/', ''): self.path = '/index.html'
        elif '.' not in os.path.basename(u.path) and os.path.exists(os.path.join(PUBLIC, u.path.strip('/') + '.html')):
            self.path = u.path + '.html'
        return super().do_GET()

def warmer_loop():
    """Precompute heavy default payloads so the first user request after a cold start is instant."""
    jobs = [
        ('liquidity', lambda: cached('liquidity', 3600, liquidity, persist=True, max_stale=7 * 86400, bg_refresh=True, wait=90)),
        ('internals', internals_cached),
        ('heatmap', heatmap_data),
        ('rrg', lambda: cached('rrg:' + ','.join(SECTORS), 1800, lambda: compute_rrg(list(SECTORS), 'SPY'),
                               persist=True, max_stale=6 * 3600, bg_refresh=True, wait=90)),
        ('flow', lambda: cached('flow:' + FLOW_DEFAULT, 240, lambda: compute_flow(FLOW_DEFAULT.split(',')),
                                persist=True, max_stale=7 * 86400, bg_refresh=True, wait=90)),
        ('gex', lambda: get_gex('SPY')),
        ('congress', lambda: cached('congress:20', 1800, lambda: congress_recent(20), persist=True, max_stale=6 * 3600, bg_refresh=True, wait=90)),
        ('news', lambda: get_news('top', None, 40)),
        ('screener', lambda: get_screener('nasdaq', 'marketCap', 'desc', 50)),
        ('er', lambda: cached('er:NVDA', 900, lambda: er_analysis('NVDA'), persist=True, max_stale=6 * 3600, bg_refresh=True, wait=90)),
        ('13f', lambda: fund_13f(1067983)),
    ]
    while True:
        for name, job in jobs:
            try: job()
            except LoadingError: pass
            except Exception as e:
                if os.environ.get('VERBOSE'): print('warm', name, e)
            time.sleep(0.2)
        time.sleep(180)

if __name__ == '__main__':
    os.makedirs(os.path.join(ROOT, 'data'), exist_ok=True)
    n = hydrate_persistent_cache()
    if n and os.environ.get('VERBOSE'): print('hydrated', n, 'cache files')
    if not os.environ.get('NO_SAMPLER'): threading.Thread(target=sampler_loop, daemon=True).start()
    if not os.environ.get('NO_WARMER'): threading.Thread(target=warmer_loop, daemon=True).start()
    srv = ThreadingHTTPServer((os.environ.get('HOST', '127.0.0.1'), PORT), Handler)
    print(f'Phố Wall Desk running at http://localhost:{PORT}  (Ctrl+C to stop)')
    try: srv.serve_forever()
    except KeyboardInterrupt: pass
