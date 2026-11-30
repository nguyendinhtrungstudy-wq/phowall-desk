#!/usr/bin/env python3
"""Daily Strait of Hormuz transits, oil-flow estimates, naval-escort volumes,
and a transparent equilibrium-price model. Stdlib only. Never invents numbers.

Public sources:
  IMF PortWatch Daily_Chokepoints_Data (AIS transit counts and payload tonnes)
  EIA/FRED DCOILBRENTEU, DCOILWTICO (daily official spot prices, no key)
  EIA STEO Global Energy Security Data, November 2026 (quarterly official flows)
  Lloyd's Joint War Committee JWLA-035 (listed-area status, not premium quotes)
  Optional freight proxy: CNBC/Yahoo quote for tanker ETF BWET
  JMIC/UKMTO public advisories (U.S.-facilitated transit counts, US NCAGS)
  CENTCOM / CBS (weekly escorted crude barrels, when published)
  Axios / The Telegraph (May–August 2026 escorted-barrel range, when published)
  Google News / Reuters RSS (escort barrel figures parsed from public headlines, ~30 min)

Unavailable from any free legal source used here:
  per-ship owner, operator, flag; per-ship war-risk premium; per-ship freight;
  a live official daily barrel count for every calendar day.
"""
from __future__ import annotations

import csv, io, json, os, re, ssl, subprocess, tempfile, threading, time, urllib.error, urllib.request
from datetime import datetime, timedelta, timezone
from copy import deepcopy
try:
    from hormuz_news import get_escort_news
except ImportError:
    get_escort_news = None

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

# --- Naval escort (Hộ tống tàu dầu) ---------------------------------------
# Curated public figures. Live JMIC PDFs may refresh the ship-count windows.
# Barrel-per-day figures are only stored when a source published them.
# Dates are inclusive. "carried" means the last official barrel rate is reused
# after the publication window, not a new official daily print.

JMIC_PRODUCTS = 'https://www.ukmto.org/-/media/ukmto/products/'
JMIC_ADVISORY_SEED = [
    {
        'update': 117,
        'published': '2026-11-26',
        'url': JMIC_PRODUCTS + 'jmic_advisory_update_117_26-nov.pdf',
        'icod': '2026-11-26T13:00:00+00:00',
        'threat': 'SEVERE',
        'baseline_vessels_per_day_2025': 138,
        'windows': [
            {'start': '2026-11-19', 'end': '2026-11-21', 'assisted_per_day': 38, 'total': None, 'hours': 72},
            {'start': '2026-11-22', 'end': '2026-11-25', 'assisted_per_day': 32, 'total': 128, 'hours': 96},
        ],
    },
    {
        'update': 118,
        'published': '2026-11-29',
        'url': JMIC_PRODUCTS + 'jmic_advisory_update_118_29-nov.pdf',
        'icod': '2026-11-29T13:00:00+00:00',
        'threat': 'SEVERE',
        'baseline_vessels_per_day_2025': 138,
        'windows': [
            {'start': '2026-11-22', 'end': '2026-11-25', 'assisted_per_day': 32, 'total': 128, 'hours': 96},
            {'start': '2026-11-26', 'end': '2026-11-28', 'assisted_per_day': 36, 'total': 109, 'hours': 72},
        ],
    },
]

# Official / attributed barrel rates. Do not invent a daily series from ship
# counts: JMIC "U.S.-assisted transits" include inbound ballast legs and
# non-tanker ships, so ships × VLCC cargo would overstate barrels.
ESCORT_BARREL_REPORTS = [
    {
        'start': '2026-05-01',
        'end': '2026-11-16',
        'mbpd': 10.0,
        'kind': 'reported',
        'raw': 'up to 10 million barrels of oil … each day since May',
        'source_id': 'telegraph-2026-08-20',
        'note': 'Quan chức Mỹ, dẫn bởi Axios và The Telegraph ngày 20/08/2026: khoảng 10 triệu thùng/ngày từ tháng 5, đoàn tới khoảng 20 tàu, hành lang phía nam Oman.',
    },
    {
        'start': '2026-11-17',
        'end': '2026-11-23',
        'mbpd': 108.0 / 7.0,
        'kind': 'reported',
        'raw': 'More than 108 million barrels of crude oil were shipped through the strait by Gulf partners with U.S. protection, the largest weekly volume to date',
        'source_id': 'centcom-2026-11-24',
        'note': 'Người phát ngôn CENTCOM Tim Hawkins, 24/11/2026, được CBS News dẫn: hơn 108 triệu thùng trong một tuần (“last week”), tức ít nhất 15,43 triệu thùng/ngày. Số “hơn” nên đây là cận dưới.',
    },
    {
        'start': '2026-11-24',
        'end': None,
        'mbpd': 108.0 / 7.0,
        'kind': 'carried',
        'raw': 'More than 108 million barrels … last week',
        'source_id': 'centcom-2026-11-24',
        'note': 'Chưa có số thùng tuần mới sau công bố 24/11/2026. Trang mang mức 108 triệu thùng/7 ngày sang các ngày sau và ghi rõ là số mang sang, không phải số liệu ngày mới.',
    },
]

ESCORT_SOURCES = [
    {
        'id': 'jmic-118',
        'name': 'JMIC Advisory Update 118, 29/11/2026 (UKMTO)',
        'url': JMIC_PRODUCTS + 'jmic_advisory_update_118_29-nov.pdf',
        'date': '2026-11-29',
        'note': 'Số lượt tàu được Mỹ hỗ trợ (US NCAGS): trung bình khoảng 36 lượt/ngày (26–28/11, tổng 109 / 72 giờ); 32 lượt/ngày (22–25/11, tổng 128). Mốc 2025: khoảng 138 lượt/ngày.',
    },
    {
        'id': 'jmic-117',
        'name': 'JMIC Advisory Update 117, 26/11/2026 (UKMTO)',
        'url': JMIC_PRODUCTS + 'jmic_advisory_update_117_26-nov.pdf',
        'date': '2026-11-26',
        'note': 'Khoảng 32 lượt được Mỹ hỗ trợ mỗi ngày (22–25/11) và khoảng 38 lượt/ngày (19–21/11).',
    },
    {
        'id': 'centcom-2026-11-24',
        'name': 'CENTCOM (Tim Hawkins) dẫn bởi CBS News, 24/11/2026',
        'url': 'https://www.cbsnews.com/live-updates/iran-war-us-trump-blockade-strait-of-hormuz-ship-attacks/',
        'date': '2026-11-24',
        'note': 'Hơn 108 triệu thùng dầu thô trong một tuần được đối tác Vịnh vận chuyển với bảo vệ của Mỹ. Từ lệnh ngừng bắn 07/04, hơn 8.000 tàu thương mại qua eo, khoảng một nửa dưới sự bảo vệ của Mỹ; hơn 95% không sự cố.',
    },
    {
        'id': 'telegraph-2026-08-20',
        'name': 'The Telegraph / Axios, 20/08/2026',
        'url': 'https://www.telegraph.co.uk/world-news/2026/08/20/us-stealth-operation-oil-hormuz-iran-war-trump-escorts/',
        'date': '2026-08-20',
        'note': 'Đoàn tới khoảng 20 tàu, khoảng 10 triệu thùng/ngày từ tháng 5, đi sát bờ Oman; CENTCOM khi đó nói hơn 1.000 tàu đã qua hành lang mới.',
    },
    {
        'id': 'reuters-2026-03-10',
        'name': 'Reuters, 10/03/2026',
        'url': 'https://www.reuters.com/world/middle-east/us-navy-tells-shipping-industry-hormuz-escorts-not-possible-now-2026-03-10/',
        'date': '2026-03-10',
        'note': 'Đầu chiến tranh, Hải quân Mỹ nói với ngành hàng hải rằng hộ tống qua Hormuz khi đó chưa thực hiện được.',
    },
    {
        'id': 'telegraph-2026-11-27',
        'name': 'The Telegraph, 27/11/2026',
        'url': 'https://www.telegraph.co.uk/news/2026/11/27/hormuz-mandeb-straits-oil-containers-ships-us-navy-war-iran/',
        'date': '2026-11-27',
        'note': 'Operation Prosperity Guardian (Biển Đỏ) được mô tả là đã ngưng. EU Aspides vẫn ở Biển Đỏ với lực lượng mỏng, không phải chương trình hộ tống Hormuz.',
    },
]

ESCORT_CONTEXT = {
    'status': 'active',
    'asof': '2026-11-29',
    'headline_vi': 'Mỹ đang hỗ trợ/hộ tống tàu qua hành lang phía nam Oman. Đây không phải Operation Prosperity Guardian.',
    'operations': [
        {
            'name': 'Hỗ trợ/hộ tống của Mỹ (US NCAGS, “U.S.-facilitated transits”)',
            'area': 'Eo Hormuz, hành lang phía nam Oman',
            'status': 'active',
            'note': 'JMIC cập nhật 29/11/2026 vẫn công bố số lượt tàu được Mỹ hỗ trợ. Đây là nguồn số lượt tàu chính thức công khai mới nhất.',
        },
        {
            'name': 'Operation Prosperity Guardian',
            'area': 'Biển Đỏ / Vịnh Aden',
            'status': 'ended',
            'note': 'Nhiệm vụ bảo vệ tàu thương mại khỏi Houthi, không phải hộ tống Hormuz. The Telegraph 27/11/2026 viết rằng chiến dịch này đã ngưng.',
        },
        {
            'name': 'EU Aspides / EMASoH-Agenor',
            'area': 'Biển Đỏ (Aspides); EMASoH-Agenor trước đó ở Vịnh',
            'status': 'red_sea_thin',
            'note': 'Aspides vẫn hiện diện ở Biển Đỏ nhưng lực lượng mỏng. Không có số thùng hộ tống Hormuz công bố từ nhiệm vụ này.',
        },
        {
            'name': 'IMSC / CTF Sentinel',
            'area': 'Giám sát Hormuz và Bab el-Mandeb',
            'status': 'monitoring',
            'note': 'Liên minh giám sát/răn đe thành lập 2019, không công bố chuỗi thùng hộ tống hàng ngày.',
        },
    ],
}

_MONTH_ABBR = {
    'jan': 1, 'feb': 2, 'mar': 3, 'apr': 4, 'may': 5, 'jun': 6,
    'jul': 7, 'aug': 8, 'sep': 9, 'oct': 10, 'nov': 11, 'dec': 12,
}


def _pdf_text(raw, suffix='.pdf'):
    """Extract text from a public PDF using pdftotext when available."""
    exe = _which_pdftotext()
    if not exe or not raw:
        return None
    with tempfile.TemporaryDirectory(prefix='jmic-') as tmp:
        src = os.path.join(tmp, 'advisory' + suffix)
        dest = os.path.join(tmp, 'advisory.txt')
        with open(src, 'wb') as f:
            f.write(raw)
        try:
            subprocess.run(
                [exe, '-layout', '-enc', 'UTF-8', src, dest],
                check=True, timeout=20, capture_output=True,
            )
        except Exception:
            return None
        try:
            return Path_read(dest)
        except Exception:
            return None


def _which_pdftotext():
    for name in ('pdftotext', '/usr/bin/pdftotext'):
        if name == 'pdftotext':
            from shutil import which
            found = which('pdftotext')
            if found:
                return found
        elif os.path.isfile(name) and os.access(name, os.X_OK):
            return name
    return None


def Path_read(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        return f.read()


def _http_get_bytes(url, timeout=25, retries=3):
    last = None
    headers = {
        'User-Agent': UA,
        'Accept': 'application/pdf,application/octet-stream,*/*',
        'Accept-Language': 'en-US,en;q=0.8',
        'Referer': 'https://www.ukmto.org/',
    }
    for i in range(retries):
        req = urllib.request.Request(url, headers=headers, method='GET')
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=_ssl) as r:
                if r.status != 200:
                    last = RuntimeError('HTTP %s' % r.status)
                    time.sleep(0.4 * (i + 1))
                    continue
                ctype = (r.headers.get('Content-Type') or '').lower()
                raw = r.read()
            if 'pdf' not in ctype and not raw.startswith(b'%PDF'):
                last = RuntimeError('not a PDF')
                time.sleep(0.4 * (i + 1))
                continue
            return raw, url
        except Exception as e:
            last = e
            time.sleep(0.4 * (i + 1))
    raise last or RuntimeError('HTTP failed')


def _http_head_ok(url, timeout=6):
    headers = {
        'User-Agent': UA,
        'Accept': 'application/pdf,*/*',
        'Referer': 'https://www.ukmto.org/',
    }
    req = urllib.request.Request(url, headers=headers, method='HEAD')
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl) as r:
            ctype = (r.headers.get('Content-Type') or '').lower()
            return r.status == 200 and 'pdf' in ctype
    except Exception:
        return False


def _jmic_candidate_urls(now=None):
    """A short, bounded list: last known PDFs, then the next 1-2 update numbers
    for the most recent few days only. Avoids a long HEAD storm on Render."""
    now = now or datetime.now(timezone.utc)
    known = max(a['update'] for a in JMIC_ADVISORY_SEED)
    urls = []
    seen = set()
    def add(u):
        if u not in seen:
            seen.add(u)
            urls.append(u)
    for adv in reversed(JMIC_ADVISORY_SEED):
        add(adv['url'])
    for n in range(known + 1, known + 3):
        for i in range(0, 5):
            d = now - timedelta(days=i)
            mon = d.strftime('%b').lower()
            add(JMIC_PRODUCTS + 'jmic_advisory_update_%s_%s-%s.pdf' % (n, d.day, mon))
            if d.day < 10:
                add(JMIC_PRODUCTS + 'jmic_advisory_update_%s_%02d-%s.pdf' % (n, d.day, mon))
    return urls


def _year_for_month(mon, icod_year):
    return icod_year or 2026


def _md(year, mon, day):
    return '%04d-%02d-%02d' % (year, mon, day)


def parse_jmic_text(text, url=None):
    """Pull US-assisted transit windows out of a JMIC advisory. Returns None if thin."""
    if not text:
        return None
    # Normalise dashes and spacing from layout mode.
    blob = (text.replace('\u2013', '-').replace('\u2014', '-')
                .replace('\xa0', ' '))
    blob = re.sub(r'[ \t]+', ' ', blob)
    update = None
    m = re.search(r'Update\s+(\d+)\s+to JMIC Advisory', blob, re.I)
    if m:
        update = int(m.group(1))
    published = None
    m = re.search(r'ICOD:\s*(\d{2})(\d{4})\s*UTC', blob)
    icod_year = None
    if m:
        dd, hhmm = m.group(1), m.group(2)
        # ICOD is DDHHMM — date also appears as "01 March - 29 November 2026"
    ym = re.search(r'01 March\s*-\s*(\d{1,2})\s+([A-Za-z]+)\s+(20\d{2})', blob)
    if ym:
        icod_year = int(ym.group(3))
        mon = _MONTH_ABBR.get(ym.group(2)[:3].lower())
        if mon:
            published = _md(icod_year, mon, int(ym.group(1)))
    # Fallback: "26 November 2026" in the header block near ICOD
    if not published:
        hm = re.search(r'(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})', blob)
        if hm:
            mon = _MONTH_ABBR.get(hm.group(2)[:3].lower())
            icod_year = int(hm.group(3))
            published = _md(icod_year, mon, int(hm.group(1)))
    icod_year = icod_year or 2026

    threat = None
    tm = re.search(r'Regional Threat Level:\s*([A-Z]+)', blob)
    if tm:
        threat = tm.group(1)

    baseline = None
    bm = re.search(r'Historical average:\s*~?\s*(\d+)\s*vessels/day\s*\(2025 baseline\)', blob)
    if bm:
        baseline = int(bm.group(1))

    windows = []
    # "U.S.-facilitated SoH transits 26-28 Nov (past 72 hours): 109"
    for m in re.finditer(
        r'U\.S\.-facilitated SoH transits\s+(\d{1,2})-(\d{1,2})\s+([A-Za-z]{3})(?:[a-z]*)?\s*\((?:past\s+)?(\d+)\s+hours\):\s*(\d+)',
        blob, re.I):
        mon = _MONTH_ABBR.get(m.group(3)[:3].lower())
        if not mon:
            continue
        start, end = int(m.group(1)), int(m.group(2))
        hours, total = int(m.group(4)), int(m.group(5))
        per = total / (hours / 24.0) if hours else None
        windows.append({
            'start': _md(icod_year, mon, start),
            'end': _md(icod_year, mon, end),
            'assisted_per_day': _round(per, 1) if per is not None else None,
            'total': total,
            'hours': hours,
            'kind': 'reported',
        })

    # "approx. 36 U.S. assisted transits per day on 26-28 Nov compared to 32 per day on 22-25 Nov"
    for m in re.finditer(
        r'approx(?:\.|imately)?\s+(\d+)\s+U\.S\.\s+assisted transits per day on\s+(\d{1,2})-(\d{1,2})\s+([A-Za-z]{3})'
        r'(?:[a-z]*)?(?:\s+compared to\s+(\d+)\s+per day on\s+(\d{1,2})-(\d{1,2})\s+([A-Za-z]{3}))?',
        blob, re.I):
        mon = _MONTH_ABBR.get(m.group(4)[:3].lower())
        if mon:
            _add_window(windows, _md(icod_year, mon, int(m.group(2))),
                        _md(icod_year, mon, int(m.group(3))), int(m.group(1)))
        if m.group(5):
            mon2 = _MONTH_ABBR.get(m.group(8)[:3].lower())
            if mon2:
                _add_window(windows, _md(icod_year, mon2, int(m.group(6))),
                            _md(icod_year, mon2, int(m.group(7))), int(m.group(5)))

    # Dedup by start-end. Keep totals/hours and prefer a stated integer daily
    # average ("approx. 36") when it is close to total/days.
    merged = {}
    for w in windows:
        key = (w['start'], w['end'])
        prev = merged.get(key)
        if not prev:
            merged[key] = w
            continue
        if w.get('total') and not prev.get('total'):
            prev['total'] = w['total']
            prev['hours'] = w.get('hours')
        if prev.get('total') and not w.get('total') and w.get('assisted_per_day') is not None:
            stated = w['assisted_per_day']
            computed = prev.get('assisted_per_day')
            if computed is None or abs(float(stated) - float(computed)) <= 1:
                prev['assisted_per_day'] = stated
        elif w.get('assisted_per_day') is not None and prev.get('assisted_per_day') is None:
            prev['assisted_per_day'] = w['assisted_per_day']
        if w.get('total') and prev.get('total') and (w.get('update') or 0) >= (prev.get('update') or 0):
            if w.get('hours'):
                prev['hours'] = w['hours']
    windows = sorted(merged.values(), key=lambda w: w['start'])
    if not windows and not update:
        return None
    return {
        'update': update,
        'published': published,
        'url': url,
        'threat': threat,
        'baseline_vessels_per_day_2025': baseline,
        'windows': windows,
        'kind': 'reported',
        'source': 'JMIC/UKMTO public advisory PDF',
    }


def _add_window(windows, start, end, per_day):
    for w in windows:
        if w['start'] == start and w['end'] == end:
            if w.get('assisted_per_day') is None:
                w['assisted_per_day'] = per_day
            elif (w.get('total') and per_day is not None
                  and abs(float(per_day) - float(w['assisted_per_day'])) <= 1
                  and float(per_day) == int(per_day)):
                # Prefer JMIC's stated "approx. N" over total/days.
                w['assisted_per_day'] = int(per_day)
            return
    windows.append({
        'start': start, 'end': end,
        'assisted_per_day': per_day, 'total': None, 'hours': None,
        'kind': 'reported',
    })


def fetch_jmic():
    """Best-effort refresh of the latest JMIC advisory PDF (public, no login)."""
    errors = []
    tried = 0
    latest = None
    for url in _jmic_candidate_urls():
        if tried >= 10:
            break
        # Skip HEAD+GET cost on obviously future names after a few misses? still cap.
        tried += 1
        try:
            if not _http_head_ok(url):
                continue
            raw, final_url = _http_get_bytes(url, timeout=25, retries=2)
        except Exception as e:
            errors.append(url.split('/')[-1] + ': ' + str(e)[:120])
            continue
        text = _pdf_text(raw)
        if not text:
            errors.append(url.split('/')[-1] + ': không trích được chữ (cần pdftotext)')
            continue
        parsed = parse_jmic_text(text, url=final_url or url)
        if not parsed or not parsed.get('windows'):
            errors.append(url.split('/')[-1] + ': PDF không có số lượt hộ tống phân tích được')
            continue
        if latest is None or (parsed.get('update') or 0) > (latest.get('update') or 0):
            latest = parsed
        # Once we have a strictly newer update than the seed, we can stop early
        # after also having checked the current candidate's "next" numbers in the list.
        seed_max = max(a['update'] for a in JMIC_ADVISORY_SEED)
        if (parsed.get('update') or 0) >= seed_max + 1:
            break
    advisories = list(JMIC_ADVISORY_SEED)
    if latest and latest.get('update') and latest['update'] not in {a['update'] for a in advisories}:
        advisories.append({
            'update': latest['update'],
            'published': latest.get('published'),
            'url': latest.get('url'),
            'icod': None,
            'threat': latest.get('threat'),
            'baseline_vessels_per_day_2025': latest.get('baseline_vessels_per_day_2025'),
            'windows': latest.get('windows') or [],
        })
    elif latest and latest.get('update'):
        # Refresh windows of the matching seed update if the PDF parsed.
        for a in advisories:
            if a['update'] == latest['update'] and latest.get('windows'):
                a = dict(a)
                a['windows'] = latest['windows']
                a['threat'] = latest.get('threat') or a.get('threat')
                a['url'] = latest.get('url') or a.get('url')
                advisories = [a if x['update'] == a['update'] else x for x in advisories]
                break
    advisories.sort(key=lambda a: a['update'])
    return {
        'ok': latest is not None or bool(advisories),
        'live': latest,
        'advisories': advisories,
        'errors': errors[:8],
        'pdftotext': bool(_which_pdftotext()),
    }


def _shift_day(day, days):
    return (datetime.strptime(day, '%Y-%m-%d').date() + timedelta(days=days)).isoformat()


def _barrel_report_for_day(day, reports=None):
    reports = ESCORT_BARREL_REPORTS if reports is None else reports
    hit = None
    for rep in reports:
        end = rep['end'] or '9999-12-31'
        if rep['start'] <= day <= end:
            hit = rep
    return hit


def _reports_with_news(news):
    """Merge auto-accepted news daily figures onto the curated barrel reports.

    Last matching report wins, so accepted news (appended last) overrides the
    open-ended CENTCOM carry for the same days. Unconfirmed items are ignored.
    """
    reports = [dict(r) for r in ESCORT_BARREL_REPORTS]
    points = []
    for p in (news or {}).get('accepted') or []:
        daily = p.get('daily_mbpd')
        for_date = p.get('for_date')
        try:
            daily = float(daily) if daily is not None else None
        except (TypeError, ValueError):
            daily = None
        if daily is None or not for_date or not (0.1 <= daily <= 40):
            continue
        points.append(dict(p, daily_mbpd=daily))
    points.sort(key=lambda p: p['for_date'])
    if not points:
        return reports
    for i, p in enumerate(points):
        start = p['for_date']
        nxt = points[i + 1]['for_date'] if i + 1 < len(points) else None
        reports.append({
            'start': start,
            'end': start,
            'mbpd': p['daily_mbpd'],
            'kind': 'reported',
            'raw': p.get('title') or '',
            'source_id': 'news-' + str(p.get('id') or start),
            'note': 'Tin đã xác nhận: %s' % (p.get('title') or start),
            'url': p.get('url'),
            'published': p.get('published'),
        })
        carry_start = _shift_day(start, 1)
        carry_end = _shift_day(nxt, -1) if nxt else None
        if carry_end is None or carry_start <= carry_end:
            reports.append({
                'start': carry_start,
                'end': carry_end,
                'mbpd': p['daily_mbpd'],
                'kind': 'carried',
                'raw': p.get('title') or '',
                'source_id': 'news-' + str(p.get('id') or start),
                'note': 'Mang số thùng ngày %s (tin đã xác nhận) sang các ngày sau, chưa có số mới.' % start,
                'url': p.get('url'),
                'published': p.get('published'),
            })
    return reports


def _public_news(news, reports=None):
    news = news or {}
    accepted = list(news.get('accepted') or [])
    unconfirmed = list(news.get('unconfirmed') or [])

    def recency(p):
        return p.get('published') or p.get('for_date') or ''

    accepted_sorted = sorted(accepted, key=recency, reverse=True)
    latest_daily = next((p for p in accepted_sorted if p.get('daily_mbpd') is not None), None)
    latest_avg7 = next((p for p in accepted_sorted if p.get('avg7_mbpd') is not None), None)
    return {
        'scanned_at': news.get('scanned_at'),
        'ttl_sec': news.get('ttl_sec') or 1800,
        'stale': bool(news.get('stale')),
        'cache': news.get('cache'),
        'feeds_ok': news.get('feeds_ok'),
        'feeds_tried': news.get('feeds_tried'),
        'latest_daily': latest_daily,
        'latest_avg7': latest_avg7,
        'accepted': accepted_sorted[:12],
        'unconfirmed': sorted(unconfirmed, key=recency, reverse=True)[:8],
        'errors': (news.get('errors') or [])[:6],
    }


def _jmic_from_payload(payload):
    esc = payload.get('escort') or {}
    pub = esc.get('jmic') or {}
    windows = esc.get('transit_windows') or []
    advisories = []
    for w in windows:
        advisories.append({
            'update': w.get('update'),
            'url': w.get('source_url') or w.get('url'),
            'published': w.get('published'),
            'windows': [w],
        })
    if not advisories:
        advisories = list(JMIC_ADVISORY_SEED)
    return {
        'ok': True,
        'live': {'update': pub.get('live_update'), 'url': pub.get('live_url')},
        'advisories': advisories,
        'errors': pub.get('errors') or [],
        'pdftotext': pub.get('pdftotext'),
    }


def _assisted_for_day(day, windows):
    for w in windows:
        if w['start'] <= day <= w['end'] and w.get('assisted_per_day') is not None:
            return w
    return None


def _merged_escort_windows(jmic):
    windows = []
    advisories = (jmic or {}).get('advisories') or JMIC_ADVISORY_SEED
    for adv in advisories:
        for w in adv.get('windows') or []:
            item = dict(w)
            item['update'] = adv.get('update')
            item['source_url'] = adv.get('url')
            item['published'] = adv.get('published')
            windows.append(item)
    # Later advisories override the same date window.
    merged = {}
    for w in windows:
        key = (w['start'], w['end'])
        prev = merged.get(key)
        if not prev:
            merged[key] = w
            continue
        if (w.get('update') or 0) >= (prev.get('update') or 0):
            item = dict(w)
            if not item.get('total') and prev.get('total'):
                item['total'] = prev['total']
                item['hours'] = item.get('hours') or prev.get('hours')
            merged[key] = item
    return sorted(merged.values(), key=lambda w: w['start'])


def escort_lookup(day, windows, reports=None):
    """Return the barrel rate and ship-count (if any) used for a calendar day."""
    rep = _barrel_report_for_day(day, reports)
    win = _assisted_for_day(day, windows)
    out = {
        'date': day,
        'escorted_mbpd': None,
        'escorted_kind': 'none',
        'escorted_note': None,
        'escorted_source_id': None,
        'assisted_per_day': None,
        'assisted_kind': 'none',
        'assisted_window': None,
    }
    if rep:
        out['escorted_mbpd'] = _round(rep['mbpd'], 4)
        out['escorted_kind'] = rep['kind']
        out['escorted_note'] = rep['note']
        out['escorted_source_id'] = rep['source_id']
    if win:
        out['assisted_per_day'] = win.get('assisted_per_day')
        out['assisted_kind'] = 'reported'
        out['assisted_window'] = {'start': win['start'], 'end': win['end'],
                                  'total': win.get('total'), 'hours': win.get('hours'),
                                  'update': win.get('update')}
    return out


def apply_escort(payload, jmic=None, news=None):
    """Add escort volumes and with/without-escort equilibrium prices. Never fails the page."""
    jmic = jmic or {'ok': True, 'live': None, 'advisories': list(JMIC_ADVISORY_SEED),
                    'errors': [], 'pdftotext': bool(_which_pdftotext())}
    windows = _merged_escort_windows(jmic)
    reports = _reports_with_news(news)
    news_pub = _public_news(news, reports)
    assumptions = payload.get('assumptions') or {}
    p0 = (payload.get('equilibrium') or {}).get('inputs', {}).get('P0_usd') or assumptions.get('p0_brent')
    q_world = assumptions.get('world_supply_mbpd')
    eps_s = assumptions.get('elasticity_supply', EPS_SUPPLY)
    eps_d = assumptions.get('elasticity_demand', EPS_DEMAND)
    eps = (eps_s or 0) + (eps_d or 0)
    q_base = assumptions.get('eia_baseline_mbpd')

    days = payload.get('days') or []
    for rec in days:
        info = escort_lookup(rec['date'], windows, reports)
        rec['escorted_mbpd'] = info['escorted_mbpd']
        rec['escorted_kind'] = info['escorted_kind']
        rec['escorted_source_id'] = info['escorted_source_id']
        rec['assisted_per_day'] = info['assisted_per_day']
        rec['assisted_kind'] = info['assisted_kind']
        delta = rec.get('delta_mbpd')
        esc = info['escorted_mbpd']
        if delta is not None and esc is not None:
            delta_eff = max(0.0, float(delta) - float(esc))
            rec['delta_escort_mbpd'] = _round(delta_eff, 4)
            rec['model_escort_usd'] = _round(_eq_price(p0, q_world, delta_eff, eps), 2)
        else:
            rec['delta_escort_mbpd'] = None
            rec['model_escort_usd'] = None
        brent = rec.get('brent')
        me = rec['model_escort_usd']
        rec['gap_escort_usd'] = (_round(me - brent, 2)
                                 if (me is not None and brent is not None) else None)

    last = days[-1] if days else {}
    latest_info = escort_lookup(last.get('date') or (payload.get('asof') or ''), windows, reports)
    # Headline escort figures: prefer the newest ship window (may be after PortWatch asof)
    # and the newest barrel report, which may be carried.
    newest_win = windows[-1] if windows else None
    # Official quarterly with a same-period-ish escort rate (Aug 10 mb/d overlaps 3Q26)
    eq = payload.setdefault('equilibrium', {})
    official = dict(eq.get('official_quarterly') or {})
    summer = next((r for r in ESCORT_BARREL_REPORTS if r['source_id'] == 'telegraph-2026-08-20'), None)
    official['without_escort'] = {
        'delta_mbpd': official.get('delta_mbpd'),
        'model_usd': official.get('model_usd'),
        'label': 'Không tính hộ tống',
    }
    if official.get('delta_mbpd') is not None and summer:
        d_eff = max(0.0, float(official['delta_mbpd']) - float(summer['mbpd']))
        official['with_escort'] = {
            'Q_escort_mbpd': summer['mbpd'],
            'delta_eff_mbpd': _round(d_eff, 3),
            'model_usd': _round(_eq_price(p0, q_world, d_eff, eps), 2),
            'kind': summer['kind'],
            'period_note': 'Dùng mức khoảng 10 triệu thùng/ngày do quan chức Mỹ nêu (Axios/The Telegraph 20/08/2026), trùng quý 3/2026 hơn số tuần 24/11. Đây không phải số thùng chính thức của EIA.',
            'label': 'Có hộ tống (mức mùa hè 2026, cùng kỳ quý hơn)',
        }
    else:
        official['with_escort'] = None
    official['period_mismatch_note'] = (
        'Số 15,43 triệu thùng/ngày (CENTCOM, tuần trước 24/11) không cùng kỳ với lưu lượng EIA quý 3/2026 (9,1 mb/d), nên không trừ trực tiếp vào Δ quý.'
    )
    eq['official_quarterly'] = official

    daily = dict(eq.get('latest_daily') or {})
    daily['without_escort'] = {
        'delta_mbpd': daily.get('delta_mbpd'),
        'model_usd': daily.get('model_usd'),
        'label': 'Không tính hộ tống',
    }
    if last.get('model_escort_usd') is not None:
        daily['with_escort'] = {
            'Q_escort_mbpd': last.get('escorted_mbpd'),
            'delta_eff_mbpd': last.get('delta_escort_mbpd'),
            'model_usd': last.get('model_escort_usd'),
            'kind': last.get('escorted_kind'),
            'gap_usd': last.get('gap_escort_usd'),
            'label': 'Có hộ tống',
            'note': (latest_info.get('escorted_note') or '') + (
                ' EIA cảnh báo AIS Hormuz từ cuối 2/2026 rất không tin cậy; nhiều đoàn hộ tống tắt AIS, nên Δ từ AIS có thể lớn hơn thực tế. '
                'Nếu một phần lưu lượng hộ tống đã có trong AIS thì Δ_eff có thể bị trừ trùng.'
            ),
        }
    else:
        daily['with_escort'] = {
            'Q_escort_mbpd': latest_info.get('escorted_mbpd'),
            'delta_eff_mbpd': None,
            'model_usd': None,
            'kind': latest_info.get('escorted_kind'),
            'label': 'Có hộ tống',
            'note': 'Chưa tính được giá có hộ tống cho ngày này (thiếu Δ hoặc thiếu số thùng hộ tống).',
        }
    eq['latest_daily'] = daily
    eq['formula_escort'] = (
        'Có hộ tống: Δ_eff = max(0, Δ − Q_hộ_tống), rồi P_eq,escort = P0 × [Q_world / (Q_world − Δ_eff)]^(1/(ε_s+ε_d)). '
        'Q_hộ_tống chỉ lấy từ số liệu đã công bố, tin đã xác nhận, hoặc mang số gần nhất khi chưa có số mới; không suy từ số tàu × sức chở VLCC.'
    )
    eq['formula'] = (
        'P_eq = P0 × [Q_world / (Q_world − Δ)]^(1 / (ε_s + ε_d)), '
        'với Δ = Q_base − Q_t (không tính hộ tống). '
        + eq['formula_escort']
    )
    eq['formula_latexish'] = (
        'P_{eq}=P_0\\times[Q_w/(Q_w-\\Delta)]^{1/(\\varepsilon_s+\\varepsilon_d)}, '
        '\\Delta=Q_{base}-Q_t;\\ '
        '\\Delta_{eff}=\\max(0,\\Delta-Q_{escort})'
    )

    # Compact daily history for the chart (also kept on each days[] row).
    history = []
    for rec in days:
        if rec.get('model_usd') is None and rec.get('model_escort_usd') is None and rec.get('brent') is None:
            continue
        history.append({
            'date': rec['date'],
            'brent': rec.get('brent'),
            'model_usd': rec.get('model_usd'),
            'model_escort_usd': rec.get('model_escort_usd'),
            'delta_mbpd': rec.get('delta_mbpd'),
            'delta_escort_mbpd': rec.get('delta_escort_mbpd'),
            'escorted_mbpd': rec.get('escorted_mbpd'),
            'escorted_kind': rec.get('escorted_kind'),
            'assisted_per_day': rec.get('assisted_per_day'),
        })
    eq['history'] = history
    eq['history_note'] = (
        'Chuỗi ngày được tính lại mỗi lần làm mới (PortWatch + FRED + số hộ tống). '
        'Bản ghi cuối cùng được lưu trong data/hormuz-seed.json và bản last-good (hormuz-cache.json).'
    )

    # Headline "now" uses the newest reported ship window and the current barrel rule.
    today = (payload.get('asof') or (days[-1]['date'] if days else None))
    # If JMIC windows extend past PortWatch asof, surface that later date as escort_asof.
    escort_asof = today
    if newest_win:
        escort_asof = max(escort_asof or '', newest_win['end'])
    news_day = (news_pub.get('latest_daily') or {}).get('for_date')
    if news_day:
        escort_asof = max(escort_asof or '', news_day)
    head = escort_lookup(escort_asof, windows, reports) if escort_asof else latest_info

    payload['escort'] = {
        'status': ESCORT_CONTEXT['status'],
        'asof': escort_asof,
        'headline_vi': ESCORT_CONTEXT['headline_vi'],
        'operations': ESCORT_CONTEXT['operations'],
        'latest': {
            'escorted_mbpd': head.get('escorted_mbpd'),
            'escorted_kind': head.get('escorted_kind'),
            'escorted_note': head.get('escorted_note'),
            'escorted_source_id': head.get('escorted_source_id'),
            'escorted_barrels_per_day': (int(round(head['escorted_mbpd'] * 1_000_000))
                                         if head.get('escorted_mbpd') is not None else None),
            'assisted_per_day': (newest_win or {}).get('assisted_per_day') if newest_win else head.get('assisted_per_day'),
            'assisted_window': ({'start': newest_win['start'], 'end': newest_win['end'],
                                 'total': newest_win.get('total'), 'hours': newest_win.get('hours'),
                                 'update': newest_win.get('update')} if newest_win else None),
            'assisted_kind': 'reported' if newest_win else 'none',
            'baseline_vessels_per_day_2025': next(
                (a.get('baseline_vessels_per_day_2025') for a in reversed(jmic.get('advisories') or JMIC_ADVISORY_SEED)
                 if a.get('baseline_vessels_per_day_2025')),
                138,
            ),
            'news_daily_mbpd': (news_pub.get('latest_daily') or {}).get('daily_mbpd'),
            'news_avg7_mbpd': (news_pub.get('latest_avg7') or {}).get('avg7_mbpd'),
            'news_for_date': (news_pub.get('latest_daily') or {}).get('for_date'),
            'news_scanned_at': news_pub.get('scanned_at'),
        },
        'barrel_reports': [
            {k: r.get(k) for k in ('start', 'end', 'mbpd', 'kind', 'raw', 'source_id', 'note', 'url', 'published')}
            for r in reports
        ],
        'news': news_pub,
        'transit_windows': windows,
        'sources': ESCORT_SOURCES,
        'jmic': {
            'live_update': (jmic.get('live') or {}).get('update'),
            'live_url': (jmic.get('live') or {}).get('url'),
            'pdftotext': jmic.get('pdftotext'),
            'errors': jmic.get('errors') or [],
            'advisories': [
                {'update': a.get('update'), 'published': a.get('published'), 'url': a.get('url'),
                 'threat': a.get('threat')}
                for a in (jmic.get('advisories') or [])
            ],
        },
        'method': (
            'Số thùng/ngày lấy từ công bố chính thức (CENTCOM 108 triệu thùng/tuần; quan chức Mỹ khoảng 10 triệu thùng/ngày từ tháng 5). '
            'Không nhân số lượt tàu với sức chở VLCC/Suezmax vì “U.S.-assisted transits” gồm cả tàu vào (thường rỗng) và tàu không chở dầu. '
            'Số lượt tàu hộ tống lấy từ JMIC (US NCAGS), công khai. '
            'Trước 01/05/2026 không có số thùng/ngày được công bố (tháng 3 Hải quân Mỹ từng từ chối hộ tống). Trang quét tin công khai khoảng 30 phút một lần (Google News, Reuters khi tới được); chỉ tự nhận số thùng khi bài từ nguồn tin cậy nêu rõ Hormuz, hộ tống, và số triệu thùng theo ngày hoặc trung bình 7 ngày. Tin chưa đủ rõ được liệt kê riêng, không đưa vào công thức.'
        ),
    }

    avail = payload.setdefault('availability', {})
    avail['escort_assisted_transits'] = 'real'
    avail['escort_barrels_official'] = 'real'
    avail['escort_barrels_carried_forward'] = 'carried'
    avail['equilibrium_price_with_escort'] = 'model'

    sources = payload.setdefault('sources', [])
    already = {s.get('id') for s in sources}
    for src in ESCORT_SOURCES:
        if src['id'] not in already:
            sources.append({'id': src['id'], 'name': src['name'], 'url': src['url'], 'date': src['date']})
    return payload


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

    payload = {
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
    try:
        return apply_escort(payload)
    except Exception:
        return payload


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
    try:
        jmic = fetch_jmic()
    except Exception as e:
        jmic = {'ok': False, 'live': None, 'advisories': list(JMIC_ADVISORY_SEED),
                'errors': [str(e)[:200]], 'pdftotext': bool(_which_pdftotext())}
    payload = build_payload(portwatch, fred, bwet, eia_api, fetched_at, stale=False)
    news = None
    try:
        if get_escort_news:
            news = get_escort_news(force=True)
    except Exception:
        news = None
    try:
        payload = apply_escort(payload, jmic, news)
    except Exception as e:
        # Escort must never take down the Hormuz page.
        payload.setdefault('escort', {
            'status': ESCORT_CONTEXT['status'],
            'asof': ESCORT_CONTEXT['asof'],
            'headline_vi': ESCORT_CONTEXT['headline_vi'],
            'error': str(e)[:200],
        })
        try:
            payload = apply_escort(payload, {'ok': False, 'live': None,
                                            'advisories': list(JMIC_ADVISORY_SEED),
                                            'errors': [str(e)[:200]],
                                            'pdftotext': bool(_which_pdftotext())}, news)
        except Exception:
            pass
    return payload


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

def _overlay_news(payload, force=False):
    """Re-apply escort using the 30-minute news cache. Never fails the page."""
    news = None
    try:
        if get_escort_news:
            news = get_escort_news(force=force)
    except Exception as e:
        news = {'ok': False, 'accepted': [], 'unconfirmed': [],
                'errors': [str(e)[:200]], 'scanned_at': None}
    try:
        return apply_escort(payload, _jmic_from_payload(payload), news)
    except Exception:
        if news and isinstance(payload, dict):
            payload.setdefault('escort', {})['news'] = _public_news(news)
        return payload


def get_hormuz(force=False):
    """Return the daily Hormuz payload, using memory/disk cache when fresh.

    If a seed or last-good snapshot exists, it is returned immediately and a
    background refresh runs when the cache is older than TTL. This keeps the
    unattended Render service responsive on a cold start.

    Escort news is refreshed on a shorter (~30 min) cycle even when the
    PortWatch payload itself is still fresh.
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
        payload = _overlay_news(deepcopy(hit[1]), force=False)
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
            payload = _overlay_news(deepcopy(hit[1]), force=False)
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
    esc = p.get('escort') or {}
    latest_esc = esc.get('latest') or {}
    print('escort status', esc.get('status'), 'asof', esc.get('asof'),
          'mbpd', latest_esc.get('escorted_mbpd'), 'kind', latest_esc.get('escorted_kind'),
          'assisted', latest_esc.get('assisted_per_day'))
    print('eq with escort', (p.get('equilibrium') or {}).get('latest_daily', {}).get('with_escort'))
    try:
        write_seed()
        print('seed written', SEED_PATH)
    except Exception as e:
        print('seed skipped', e)
