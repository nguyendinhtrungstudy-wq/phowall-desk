#!/usr/bin/env python3
"""Daily Strait of Hormuz transits, oil-flow estimates, and a transparent
equilibrium-price model. Stdlib only. Never invents numbers.

Public sources:
  IMF PortWatch Daily_Chokepoints_Data (AIS transit counts and payload tonnes)
  EIA/FRED DCOILBRENTEU, DCOILWTICO (daily official spot prices, no key)
  EIA STEO Global Energy Security Data, November 2026 (quarterly official flows)
  Lloyd's Joint War Committee JWLA-035 (listed-area status, not premium quotes)
  Optional freight proxy: CNBC/Yahoo quote for tanker ETF BWET

Unavailable from any free legal source used here:
  per-ship owner, operator, flag; per-ship war-risk premium; per-ship freight.
"""
from __future__ import annotations

import csv, io, json, os, ssl, threading, time, urllib.error, urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(ROOT, 'data')
CACHE_PATH = os.path.join(DATA_DIR, 'hormuz-cache.json')
SEED_PATH = os.path.join(DATA_DIR, 'hormuz-seed.json')

# Average crude conversion commonly used by EIA (barrels per metric ton).
# PortWatch payload is estimated metric tons, not a customs oil-flow figure.
BBL_PER_TONNE = 7.33

# Last months before the late-February 2026 Gulf conflict (CRS R45281: operations
# against Iran began late February 2026). Used only as a PortWatch AIS window.
BASELINE_START = '2025-11-01'
BASELINE_END = '2026-02-20'

# Official EIA quarterly volumes (mb/d). Source page fetched 2026-11-30.
# https://www.eia.gov/outlooks/steo/report/energysecurity/article.php
# Release: Short-Term Energy Outlook 10 Nov 2026; energy-security tables 16 Nov 2026.
EIA_HORMUZ_QUARTERLY = [
    {'period': '2Q25', 'start': '2025-04-01', 'end': '2025-06-30', 'oil_mbpd': 21.1, 'crude_mbpd': 14.9, 'products_mbpd': 6.2, 'lng_bcfd': 11.0, 'world_supply_mbpd': 107.9},
    {'period': '3Q25', 'start': '2025-07-01', 'end': '2025-09-30', 'oil_mbpd': 21.4, 'crude_mbpd': 15.1, 'products_mbpd': 6.3, 'lng_bcfd': 10.9, 'world_supply_mbpd': 108.4},
    {'period': '4Q25', 'start': '2025-10-01', 'end': '2025-12-31', 'oil_mbpd': 21.6, 'crude_mbpd': 15.9, 'products_mbpd': 5.7, 'lng_bcfd': 10.5, 'world_supply_mbpd': 103.5},
    {'period': '1Q26', 'start': '2026-01-01', 'end': '2026-03-31', 'oil_mbpd': 15.0, 'crude_mbpd': 10.9, 'products_mbpd': 4.1, 'lng_bcfd': 7.4, 'world_supply_mbpd': 96.2},
    {'period': '2Q26', 'start': '2026-04-01', 'end': '2026-06-30', 'oil_mbpd': 5.1, 'crude_mbpd': 3.8, 'products_mbpd': 1.2, 'lng_bcfd': 0.8, 'world_supply_mbpd': 101.8},
    {'period': '3Q26', 'start': '2026-07-01', 'end': '2026-09-30', 'oil_mbpd': 9.1, 'crude_mbpd': 7.3, 'products_mbpd': 1.8, 'lng_bcfd': 1.4, 'world_supply_mbpd': 105.1},
]
EIA_BASELINE_PERIOD = '4Q25'  # last full quarter before the conflict
EIA_LATEST_PERIOD = '3Q26'
EIA_SOURCE = {
    'name': 'EIA STEO — Global Energy Security Data, November 2026',
    'url': 'https://www.eia.gov/outlooks/steo/report/energysecurity/article.php',
    'published': '2026-11-16',
    'note': 'Bảng 2 và 4. EIA cảnh báo tín hiệu AIS qua Hormuz từ cuối tháng 2/2026 đặc biệt không tin cậy; số liệu 2026 được EIA bổ sung phân tích, không chỉ dựa trên AIS.',
}
# Short-run elasticities: modelling assumptions, not observations.
EPS_SUPPLY = 0.10
EPS_DEMAND = 0.15

JWC = {
    'status': 'listed',
    'circular': 'JWLA-035',
    'date': '2026-09-16',
    'area': 'Persian/Arabian Gulf, Gulf of Oman, and named Gulf states (including territorial waters as defined in the circular)',
    'url': 'https://lmalloyds.com/committee/joint-war-committee/',
    'pdf': 'https://lmalloyds.com/wp-content/uploads/2026/09/JWLA-035-Black-Sea.pdf',
    'note': 'JWC chỉ công bố vùng liệt kê, không công bố mức phí. Phí bảo hiểm chiến tranh do hai bên thương lượng, không có chuỗi giá công khai miễn phí.',
}

PORTWATCH_QUERY = (
    'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/'
    'Daily_Chokepoints_Data/FeatureServer/0/query'
)
PORTWATCH_FIELDS = (
    'date,n_container,n_dry_bulk,n_general_cargo,n_roro,n_tanker,n_cargo,'
    'n_total,capacity_tanker,capacity'
)
UA = 'ElevateGears Research https://elevategears.com'
TTL_SEC = 12 * 3600
MAX_STALE_SEC = 7 * 86400

_lock = threading.Lock()
_mem = None  # (t, payload)

_ssl = ssl.create_default_context()


def _now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _http_get(url, timeout=25, accept='*/*', retries=5):
    last = None
    headers = {
        'User-Agent': UA,
        'Accept': accept,
        'Accept-Language': 'en-US,en;q=0.8',
        'Referer': 'https://portwatch.imf.org/',
    }
    for i in range(retries):
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=_ssl) as r:
                raw = r.read()
                ctype = (r.headers.get('Content-Type') or '').lower()
            if raw[:1] in (b'{', b'[') or 'json' in ctype:
                data = json.loads(raw)
                if isinstance(data, dict) and data.get('error'):
                    last = RuntimeError('upstream: ' + str(data.get('error')))
                    time.sleep(0.6 * (i + 1))
                    continue
                return data
            return raw.decode('utf-8', 'replace')
        except Exception as e:
            last = e
            time.sleep(0.6 * (i + 1))
    raise last or RuntimeError('HTTP failed')


def _arcgis_params(pairs):
    """Build a query string that ArcGIS Online v12 will accept.

    Percent-encoding '=' (e.g. where=1%3D1) or using %20 for spaces returns
    HTTP 200 with {"error":{"message":"Invalid URL"}}. Spaces must be '+',
    single quotes '%27', and '=' in values left as-is.
    """
    parts = []
    for key, value in pairs:
        value = str(value).replace(' ', '+').replace("'", '%27')
        parts.append('%s=%s' % (key, value))
    return PORTWATCH_QUERY + '?' + '&'.join(parts)


def _tonnes_to_mbpd(tonnes):
    if tonnes is None:
        return None
    return tonnes * BBL_PER_TONNE / 1_000_000.0


def _mean(values):
    xs = [v for v in values if v is not None]
    return (sum(xs) / len(xs)) if xs else None


def _round(v, n=3):
    if v is None:
        return None
    return round(float(v), n)


def _in_window(day, start, end):
    return start <= day <= end


def fetch_portwatch(limit=900):
    url = _arcgis_params([
        ('f', 'json'),
        ('where', "portid like 'chokepoint6'"),
        ('outFields', PORTWATCH_FIELDS),
        ('orderByFields', 'date DESC'),
        ('resultRecordCount', str(limit)),
        ('returnGeometry', 'false'),
    ])
    data = _http_get(url, timeout=30, accept='application/json')
    rows = []
    for feat in (data or {}).get('features') or []:
        a = feat.get('attributes') or {}
        day = a.get('date')
        if not (isinstance(day, str) and len(day) == 10 and day[4] == '-'):
            continue
        rec = {'date': day}
        for key in ('n_container', 'n_dry_bulk', 'n_general_cargo', 'n_roro',
                    'n_tanker', 'n_cargo', 'n_total', 'capacity_tanker', 'capacity'):
            val = a.get(key)
            rec[key] = int(val) if isinstance(val, (int, float)) and val == val else None
        rec['ais_oil_mbpd'] = _round(_tonnes_to_mbpd(rec['capacity_tanker']), 4)
        rec['ais_barrels'] = (int(round(rec['capacity_tanker'] * BBL_PER_TONNE))
                              if rec['capacity_tanker'] is not None else None)
        rows.append(rec)
    rows.sort(key=lambda r: r['date'])
    if len(rows) < 30:
        raise RuntimeError('PortWatch trả quá ít quan sát (%s).' % len(rows))
    return {
        'rows': rows,
        'exceeded': bool((data or {}).get('exceededTransferLimit')),
        'source': 'UN Global Platform; IMF PortWatch (portwatch.imf.org)',
        'url': 'https://www.arcgis.com/home/item.html?id=3da2b9ca97684916b75c4013f95d18ab',
        'cadence': 'Cập nhật hàng tuần (thứ Ba 9:00 ET); số ngày mới nhất thường chậm vài ngày.',
        'chokepoint': 'chokepoint6 — Strait of Hormuz',
    }


def fetch_fred(start='2025-01-01'):
    url = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DCOILBRENTEU,DCOILWTICO&cosd=' + start
    text = _http_get(url, timeout=25, accept='text/csv,text/plain,*/*')
    if not isinstance(text, str) or 'DCOILBRENTEU' not in text.splitlines()[0]:
        raise RuntimeError('FRED không trả đúng cột DCOILBRENTEU,DCOILWTICO.')
    rows = []
    for rec in csv.DictReader(io.StringIO(text)):
        day = (rec.get('observation_date') or rec.get('DATE') or rec.get('date') or '').strip()
        if not (len(day) == 10 and day[4] == '-'):
            continue
        def num(key):
            v = (rec.get(key) or '').strip()
            if not v or v == '.':
                return None
            try:
                return float(v)
            except ValueError:
                return None
        brent, wti = num('DCOILBRENTEU'), num('DCOILWTICO')
        if brent is None and wti is None:
            continue
        rows.append({'date': day, 'brent': brent, 'wti': wti})
    if not rows:
        raise RuntimeError('FRED không có quan sát giá dầu.')
    return {
        'rows': rows,
        'source': 'EIA crude oil spot prices via FRED (DCOILBRENTEU, DCOILWTICO)',
        'urls': {
            'brent': 'https://fred.stlouisfed.org/series/DCOILBRENTEU',
            'wti': 'https://fred.stlouisfed.org/series/DCOILWTICO',
        },
    }


def fetch_bwet():
    """Best-effort free market proxy for tanker freight sentiment (ETF price, not $/ship)."""
    errors = []
    # CNBC public quote service (same source the desk already uses).
    try:
        url = ('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol'
               '?symbols=BWET&requestMethod=itv&noform=1&partnerId=2&fund=1&output=json')
        data = _http_get(url, timeout=15, accept='application/json', retries=3)
        fq = (data or {}).get('FormattedQuoteResult', {}).get('FormattedQuote', [])
        if isinstance(fq, dict):
            fq = [fq]
        q = (fq or [{}])[0]
        last = q.get('last')
        try:
            last = float(str(last).replace(',', '')) if last not in (None, '', '--') else None
        except ValueError:
            last = None
        if last and last > 0:
            return {
                'symbol': 'BWET',
                'name': q.get('name') or 'Breakwave Tanker Shipping ETF',
                'last': last,
                'change_pct': q.get('change_pct'),
                'time': q.get('last_time'),
                'source': 'CNBC public quote (BWET)',
                'url': 'https://www.cnbc.com/quotes/BWET',
                'note': 'Đây là giá quỹ ETF cước tàu chở dầu, không phải cước mỗi tàu hay mỗi thùng.',
            }
        errors.append('CNBC không có giá BWET')
    except Exception as e:
        errors.append('CNBC: ' + str(e)[:160])
    try:
        url = 'https://query1.finance.yahoo.com/v8/finance/chart/BWET?interval=1d&range=5d'
        data = _http_get(url, timeout=15, accept='application/json', retries=3)
        result = ((data or {}).get('chart') or {}).get('result') or []
        meta = (result[0] or {}).get('meta') or {} if result else {}
        last = meta.get('regularMarketPrice') or meta.get('previousClose')
        if last and float(last) > 0:
            return {
                'symbol': 'BWET',
                'name': 'Breakwave Tanker Shipping ETF',
                'last': float(last),
                'change_pct': None,
                'time': None,
                'source': 'Yahoo Finance chart (BWET)',
                'url': 'https://finance.yahoo.com/quote/BWET',
                'note': 'Đây là giá quỹ ETF cước tàu chở dầu, không phải cước mỗi tàu hay mỗi thùng.',
            }
        errors.append('Yahoo không có giá BWET')
    except Exception as e:
        errors.append('Yahoo: ' + str(e)[:160])
    return {'unavailable': True, 'errors': errors}


def probe_eia_api():
    """Record whether api.eia.gov answers without a key. Never invent a series."""
    url = 'https://api.eia.gov/v2/steo/data/?frequency=quarterly&data[0]=value&length=1'
    try:
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'application/json'})
        with urllib.request.urlopen(req, timeout=12, context=_ssl) as r:
            raw = r.read()[:500]
            return {'ok': False, 'http': r.status, 'body': raw.decode('utf-8', 'replace')[:300],
                    'note': 'api.eia.gov yêu cầu khóa miễn phí; trang này không gọi đường có khóa.'}
    except urllib.error.HTTPError as e:
        body = e.read()[:300].decode('utf-8', 'replace')
        return {'ok': False, 'http': e.code, 'body': body,
                'note': 'Không có đường EIA API không cần khóa. Số liệu quý lấy từ trang STEO công bố.'}
    except Exception as e:
        return {'ok': False, 'error': str(e)[:200],
                'note': 'Không có đường EIA API không cần khóa. Số liệu quý lấy từ trang STEO công bố.'}


def _window_stats(rows, start, end):
    part = [r for r in rows if _in_window(r['date'], start, end)]
    return {
        'start': start,
        'end': end,
        'days': len(part),
        'n_total': _round(_mean([r['n_total'] for r in part]), 2),
        'n_tanker': _round(_mean([r['n_tanker'] for r in part]), 2),
        'n_container': _round(_mean([r['n_container'] for r in part]), 2),
        'n_dry_bulk': _round(_mean([r['n_dry_bulk'] for r in part]), 2),
        'n_general_cargo': _round(_mean([r['n_general_cargo'] for r in part]), 2),
        'n_roro': _round(_mean([r['n_roro'] for r in part]), 2),
        'capacity_tanker_tonnes': _round(_mean([r['capacity_tanker'] for r in part]), 0),
        'ais_oil_mbpd': _round(_mean([r['ais_oil_mbpd'] for r in part]), 3),
        'ais_barrels': (int(round(_mean([r['ais_barrels'] for r in part])))
                        if any(r['ais_barrels'] is not None for r in part) else None),
    }


def _rolling(rows, key, days):
    out = []
    buf = []
    for row in rows:
        buf.append(row)
        if len(buf) > days:
            buf.pop(0)
        vals = [r.get(key) for r in buf if r.get(key) is not None]
        out.append(_round(sum(vals) / len(vals), 3) if vals else None)
    return out


def _nearest_price(prices, day):
    """Brent on day, else the latest observation on or before day."""
    hit = prices.get(day)
    if hit and hit.get('brent') is not None:
        return hit['brent'], day
    earlier = [d for d in prices if d <= day and prices[d].get('brent') is not None]
    if not earlier:
        return None, None
    d = earlier[-1]
    return prices[d]['brent'], d


def _eq_price(p0, q_world, delta, eps):
    """Isoelastic residual-demand/supply inversion. Returns None if undefined."""
    if p0 is None or q_world is None or delta is None or not eps or q_world <= 0:
        return None
    denom = q_world - delta
    if denom <= 0:
        return None
    try:
        return p0 * ((q_world / denom) ** (1.0 / eps))
    except (ValueError, OverflowError, ZeroDivisionError):
        return None


def build_payload(portwatch, fred, bwet, eia_api, fetched_at, stale=False):
    rows = portwatch['rows']
    latest = rows[-1]
    prices = {r['date']: r for r in fred['rows']}
    q4 = next(x for x in EIA_HORMUZ_QUARTERLY if x['period'] == EIA_BASELINE_PERIOD)
    q_latest_official = next(x for x in EIA_HORMUZ_QUARTERLY if x['period'] == EIA_LATEST_PERIOD)
    ais_4q25 = _window_stats(rows, q4['start'], q4['end'])
    baseline_ais = _window_stats(rows, BASELINE_START, BASELINE_END)
    scale = None
    if ais_4q25['ais_oil_mbpd'] and ais_4q25['ais_oil_mbpd'] > 0:
        scale = q4['oil_mbpd'] / ais_4q25['ais_oil_mbpd']

    for rec in rows:
        rec['eia_scaled_mbpd'] = (_round(rec['ais_oil_mbpd'] * scale, 4)
                                  if (scale and rec['ais_oil_mbpd'] is not None) else None)

    # Trailing averages vs the latest observation date (not calendar today).
    asof = latest['date']
    d7 = rows[-7:] if len(rows) >= 7 else rows
    d30 = rows[-30:] if len(rows) >= 30 else rows
    avg7 = _window_stats(d7, d7[0]['date'], d7[-1]['date'])
    avg30 = _window_stats(d30, d30[0]['date'], d30[-1]['date'])

    p0, p0_from, p0_to = None, None, None
    base_prices = [prices[d]['brent'] for d in prices
                   if _in_window(d, BASELINE_START, BASELINE_END) and prices[d].get('brent') is not None]
    if base_prices:
        p0 = _round(sum(base_prices) / len(base_prices), 3)
        days = [d for d in prices if _in_window(d, BASELINE_START, BASELINE_END) and prices[d].get('brent') is not None]
        p0_from, p0_to = days[0], days[-1]
    q_world = q_latest_official['world_supply_mbpd']
    q_base_official = q4['oil_mbpd']
    eps = EPS_SUPPLY + EPS_DEMAND

    roll7 = _rolling(rows, 'eia_scaled_mbpd', 7)
    roll30 = _rolling(rows, 'eia_scaled_mbpd', 30)
    roll7_ais = _rolling(rows, 'ais_oil_mbpd', 7)
    roll30_ais = _rolling(rows, 'ais_oil_mbpd', 30)

    series = []
    for i, rec in enumerate(rows):
        brent, brent_day = _nearest_price(prices, rec['date'])
        q_t = rec['eia_scaled_mbpd']
        delta = (q_base_official - q_t) if q_t is not None else None
        model = _round(_eq_price(p0, q_world, delta, eps), 2)
        series.append({
            'date': rec['date'],
            'n_total': rec['n_total'],
            'n_tanker': rec['n_tanker'],
            'n_container': rec['n_container'],
            'n_dry_bulk': rec['n_dry_bulk'],
            'n_general_cargo': rec['n_general_cargo'],
            'n_roro': rec['n_roro'],
            'capacity_tanker_tonnes': rec['capacity_tanker'],
            'ais_barrels': rec['ais_barrels'],
            'ais_oil_mbpd': rec['ais_oil_mbpd'],
            'eia_scaled_mbpd': rec['eia_scaled_mbpd'],
            'avg7_scaled_mbpd': roll7[i],
            'avg30_scaled_mbpd': roll30[i],
            'avg7_ais_mbpd': roll7_ais[i],
            'avg30_ais_mbpd': roll30_ais[i],
            'brent': brent,
            'brent_date': brent_day,
            'delta_mbpd': _round(delta, 4) if delta is not None else None,
            'model_usd': model,
            'gap_usd': _round(model - brent, 2) if (model is not None and brent is not None) else None,
        })

    last = series[-1]
    official_delta = q_base_official - q_latest_official['oil_mbpd']
    official_model = _round(_eq_price(p0, q_world, official_delta, eps), 2)
    latest_brent, latest_brent_day = _nearest_price(prices, asof)

    formula = (
        'P_eq = P0 × [Q_world / (Q_world − Δ)]^(1 / (ε_s + ε_d)), '
        'với Δ = Q_base − Q_t. '
        'Không cộng phí vận chuyển hay bảo hiểm vì không có chuỗi miễn phí theo ngày/thùng.'
    )

    availability = {
        'transits_by_type': 'real',
        'tanker_payload_tonnes': 'real_estimate',  # PortWatch methodology
        'barrels_from_ais': 'converted',
        'barrels_eia_scaled': 'calibrated',
        'ship_owner_flag_operator': 'unavailable',
        'insurance_per_ship': 'unavailable',
        'freight_per_ship': 'unavailable',
        'freight_proxy_bwet': 'real' if not bwet.get('unavailable') else 'unavailable',
        'jwc_listed_area': 'real',
        'brent_wti': 'real',
        'eia_quarterly_flows': 'real',
        'eia_api_no_key': 'unavailable',
        'equilibrium_price': 'model',
    }

    return {
        'ok': True,
        'fetched_at': fetched_at,
        'stale': stale,
        'asof': asof,
        'timezone': 'UTC',
        'availability': availability,
        'assumptions': {
            'barrels_per_metric_ton': BBL_PER_TONNE,
            'barrels_per_metric_ton_note': 'Hệ số chuyển điển hình cho dầu thô trung bình (khoảng 7,33 thùng/tấn). PortWatch đo tấn hàng ước tính của mọi tàu chở chất lỏng, không phải thống kê hải quan từng loại hàng.',
            'baseline_ais_window': {'start': BASELINE_START, 'end': BASELINE_END},
            'eia_baseline_period': EIA_BASELINE_PERIOD,
            'eia_baseline_mbpd': q_base_official,
            'eia_scale': _round(scale, 4),
            'eia_scale_note': 'Hệ số = lưu lượng dầu EIA %s (%.1f mb/d) ÷ trung bình AIS đã đổi ra thùng trong cùng quý. Dùng để đưa chuỗi ngày về cùng thang với số liệu chính thức.' % (EIA_BASELINE_PERIOD, q_base_official),
            'world_supply_mbpd': q_world,
            'world_supply_period': EIA_LATEST_PERIOD,
            'elasticity_supply': EPS_SUPPLY,
            'elasticity_demand': EPS_DEMAND,
            'elasticity_note': 'Giả định mô hình ngắn hạn, không phải số đo cùng ngày. Có thể thay đổi phần kịch bản trên trang.',
            'p0_brent': p0,
            'p0_window': {'start': p0_from, 'end': p0_to, 'observations': len(base_prices)},
            'ais_warning': EIA_SOURCE['note'],
        },
        'sources': [
            {'id': 'portwatch', 'name': portwatch['source'], 'url': portwatch['url'], 'cadence': portwatch['cadence']},
            {'id': 'fred', 'name': fred['source'], 'urls': fred['urls']},
            {'id': 'eia', **EIA_SOURCE},
            {'id': 'jwc', 'name': 'Lloyd’s Joint War Committee, ' + JWC['circular'], 'url': JWC['url'], 'date': JWC['date']},
        ],
        'unavailable': [
            {'item': 'Chủ tàu, người khai thác và cờ (quốc tịch) từng tàu', 'reason': 'không có nguồn miễn phí. PortWatch chỉ công bố tổng theo loại tàu, không có breakdown theo cờ hay chủ tàu.'},
            {'item': 'Phí bảo hiểm chiến tranh từng tàu', 'reason': 'không có nguồn miễn phí. JWC không công bố biểu phí; mức phí là thỏa thuận song phương.'},
            {'item': 'Cước vận tải từng tàu / từng thùng', 'reason': 'không có nguồn miễn phí. Chỉ số Baltic tanker là nguồn trả phí.'},
        ],
        'latest': {
            'date': asof,
            'n_total': latest['n_total'],
            'n_tanker': latest['n_tanker'],
            'by_type': {
                'tanker': latest['n_tanker'],
                'container': latest['n_container'],
                'dry_bulk': latest['n_dry_bulk'],
                'general_cargo': latest['n_general_cargo'],
                'roro': latest['n_roro'],
            },
            'capacity_tanker_tonnes': latest['capacity_tanker'],
            'ais_barrels': latest['ais_barrels'],
            'ais_oil_mbpd': latest['ais_oil_mbpd'],
            'eia_scaled_mbpd': latest['eia_scaled_mbpd'],
            'vs_baseline_ais_pct': (_round(100 * (latest['ais_oil_mbpd'] / baseline_ais['ais_oil_mbpd'] - 1), 1)
                                    if latest['ais_oil_mbpd'] is not None and baseline_ais['ais_oil_mbpd'] else None),
            'vs_eia_baseline_pct': (_round(100 * (latest['eia_scaled_mbpd'] / q_base_official - 1), 1)
                                    if latest['eia_scaled_mbpd'] is not None else None),
        },
        'averages': {
            'd7': avg7,
            'd30': avg30,
            'baseline_ais': baseline_ais,
            'ais_4q25': ais_4q25,
        },
        'eia_quarterly': {
            'source': EIA_SOURCE,
            'rows': EIA_HORMUZ_QUARTERLY,
            'baseline': q4,
            'latest': q_latest_official,
        },
        'freight_insurance': {
            'jwc': JWC,
            'bwet': bwet,
            'per_ship_insurance': {'available': False, 'label': 'không có nguồn miễn phí'},
            'per_ship_freight': {'available': False, 'label': 'không có nguồn miễn phí'},
        },
        'eia_api': eia_api,
        'equilibrium': {
            'label': 'Ước lượng mô hình, không phải giá thị trường.',
            'formula': formula,
            'formula_latexish': 'P_{eq}=P_0\\times[Q_w/(Q_w-\\Delta)]^{1/(\\varepsilon_s+\\varepsilon_d)}, \\Delta=Q_{base}-Q_t',
            'inputs': {
                'P0_usd': p0,
                'P0_description': 'Brent trung bình cửa sổ trước khủng hoảng (FRED DCOILBRENTEU)',
                'Q_base_mbpd': q_base_official,
                'Q_base_description': 'Lưu lượng dầu Hormuz EIA %s' % EIA_BASELINE_PERIOD,
                'Q_world_mbpd': q_world,
                'Q_world_description': 'Cung dầu toàn cầu EIA %s' % EIA_LATEST_PERIOD,
                'epsilon_supply': EPS_SUPPLY,
                'epsilon_demand': EPS_DEMAND,
            },
            'official_quarterly': {
                'period': EIA_LATEST_PERIOD,
                'Q_t_mbpd': q_latest_official['oil_mbpd'],
                'delta_mbpd': _round(official_delta, 3),
                'model_usd': official_model,
                'brent_usd': latest_brent,
                'brent_date': latest_brent_day,
                'gap_usd': _round(official_model - latest_brent, 2) if (official_model is not None and latest_brent is not None) else None,
                'note': 'Dùng lưu lượng quý chính thức của EIA, đáng tin hơn chuỗi ngày AIS trong giai đoạn xung đột.',
            },
            'latest_daily': {
                'date': last['date'],
                'Q_t_mbpd': last['eia_scaled_mbpd'],
                'delta_mbpd': last['delta_mbpd'],
                'model_usd': last['model_usd'],
                'brent_usd': last['brent'],
                'brent_date': last['brent_date'],
                'gap_usd': last['gap_usd'],
                'note': 'Q_t ngày là AIS đã hiệu chỉnh theo EIA. EIA cảnh báo AIS Hormuz từ cuối 2/2026 rất không tin cậy, nên số ngày có thể thổi phồng mức gián đoạn.',
            },
        },
        'days': series,
        'portwatch_start': rows[0]['date'],
        'portwatch_end': rows[-1]['date'],
        'portwatch_truncated': portwatch.get('exceeded', False),
    }


def _read_json(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def _write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp, path)


def _load_disk():
    for path in (CACHE_PATH, SEED_PATH):
        d = _read_json(path)
        if isinstance(d, dict) and d.get('payload', d).get('ok') and d.get('t'):
            return d['t'], d.get('payload') or d
        if isinstance(d, dict) and d.get('ok') and d.get('fetched_at'):
            try:
                t = datetime.fromisoformat(d['fetched_at'].replace('Z', '+00:00')).timestamp()
            except Exception:
                t = 0
            return t, d
    return None


def _refresh():
    errors = {}
    portwatch = fred = None

    def pw():
        nonlocal portwatch
        try:
            portwatch = fetch_portwatch()
        except Exception as e:
            errors['portwatch'] = str(e)[:240]

    def fr():
        nonlocal fred
        try:
            fred = fetch_fred()
        except Exception as e:
            errors['fred'] = str(e)[:240]

    t1 = threading.Thread(target=pw); t2 = threading.Thread(target=fr)
    t1.start(); t2.start(); t1.join(); t2.join()
    if not portwatch or not fred:
        raise RuntimeError('Không tải được nguồn bắt buộc: ' + json.dumps(errors, ensure_ascii=False))
    try:
        bwet = fetch_bwet()
    except Exception as e:
        bwet = {'unavailable': True, 'errors': [str(e)[:160]]}
    try:
        eia_api = probe_eia_api()
    except Exception as e:
        eia_api = {'ok': False, 'error': str(e)[:160],
                   'note': 'Không có đường EIA API không cần khóa. Số liệu quý lấy từ trang STEO công bố.'}
    fetched_at = _now_iso()
    return build_payload(portwatch, fred, bwet, eia_api, fetched_at, stale=False)


_refreshing = False

def _bg_refresh():
    global _mem, _refreshing
    try:
        payload = _refresh()
        t = time.time()
        with _lock:
            _mem = (t, payload)
        try:
            _write_json(CACHE_PATH, {'t': t, 'payload': payload})
        except Exception:
            pass
    except Exception:
        pass
    finally:
        with _lock:
            _refreshing = False

def get_hormuz(force=False):
    """Return the daily Hormuz payload, using memory/disk cache when fresh.

    If a seed or last-good snapshot exists, it is returned immediately and a
    background refresh runs when the cache is older than TTL. This keeps the
    unattended Render service responsive on a cold start.
    """
    global _mem, _refreshing
    now = time.time()
    with _lock:
        hit = _mem
    if not hit:
        disk = _load_disk()
        if disk:
            with _lock:
                if _mem is None or _mem[0] < disk[0]:
                    _mem = disk
                    hit = disk
                else:
                    hit = _mem
    if hit and not force:
        age = now - hit[0]
        if age >= TTL_SEC:
            with _lock:
                if not _refreshing:
                    _refreshing = True
                    threading.Thread(target=_bg_refresh, daemon=True, name='hormuz-refresh').start()
        payload = dict(hit[1])
        payload['stale'] = age >= TTL_SEC
        payload['cache'] = 'fresh' if age < TTL_SEC else 'serving-last-good'
        return payload
    try:
        payload = _refresh()
        t = time.time()
        with _lock:
            _mem = (t, payload)
        try:
            _write_json(CACHE_PATH, {'t': t, 'payload': payload})
        except Exception:
            pass
        payload = dict(payload)
        payload['cache'] = 'fresh'
        return payload
    except Exception as e:
        if hit and now - hit[0] < TTL_SEC + MAX_STALE_SEC:
            payload = dict(hit[1])
            payload['stale'] = True
            payload['cache'] = 'stale-fallback'
            payload['refresh_error'] = str(e)[:240]
            return payload
        raise


def write_seed(path=SEED_PATH):
    payload = get_hormuz(force=True)
    _write_json(path, {'t': time.time(), 'payload': payload})
    return path, payload.get('asof'), len(payload.get('days') or [])


if __name__ == '__main__':
    p = get_hormuz(force=True)
    latest = p['latest']
    eq = p['equilibrium']
    print('asof', p['asof'], 'days', len(p['days']), 'stale', p['stale'])
    print('latest ships', latest['n_total'], 'tankers', latest['n_tanker'],
          'ais_mbpd', latest['ais_oil_mbpd'], 'scaled_mbpd', latest['eia_scaled_mbpd'])
    print('baseline AIS mbpd', p['averages']['baseline_ais']['ais_oil_mbpd'],
          '4Q25 AIS', p['averages']['ais_4q25']['ais_oil_mbpd'],
          'scale', p['assumptions']['eia_scale'])
    print('P0', eq['inputs']['P0_usd'],
          'official model', eq['official_quarterly'],
          'daily model', eq['latest_daily'])
    print('bwet', p['freight_insurance']['bwet'])
    print('eia_api', p['eia_api'])
    try:
        write_seed()
        print('seed written', SEED_PATH)
    except Exception as e:
        print('seed skipped', e)
