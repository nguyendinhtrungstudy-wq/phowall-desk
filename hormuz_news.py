#!/usr/bin/env python3
"""Near-real-time scan of free public news for Hormuz escort barrel figures.

Stdlib only. Never invents numbers. Auto-accepts only clear matches from
trusted outlets; everything else is returned as unconfirmed candidates.
"""
from __future__ import annotations

import json, os, re, ssl, threading, time, urllib.error, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(ROOT, 'data')
CACHE_PATH = os.path.join(DATA_DIR, 'hormuz-escort-news.json')
SEED_PATH = os.path.join(DATA_DIR, 'hormuz-escort-news-seed.json')

UA = 'ElevateGears Research https://elevategears.com'
TTL_SEC = 30 * 60
MAX_STALE_SEC = 2 * 86400
_ssl = ssl.create_default_context()
_lock = threading.Lock()
_mem = None
_refreshing = False

TRUSTED_HOSTS = {
    'reuters.com', 'www.reuters.com',
    'apnews.com', 'ap.org', 'www.ap.org',
    'bbc.co.uk', 'bbc.com', 'www.bbc.com', 'www.bbc.co.uk',
    'cbsnews.com', 'www.cbsnews.com',
    'npr.org', 'www.npr.org',
    'ft.com', 'www.ft.com',
    'wsj.com', 'www.wsj.com',
    'nytimes.com', 'www.nytimes.com',
    'washingtonpost.com', 'www.washingtonpost.com',
    'theguardian.com', 'www.theguardian.com',
    'afp.com', 'www.afp.com',
    'bloomberg.com', 'www.bloomberg.com',
    'aljazeera.com', 'www.aljazeera.com',
    'centcom.mil', 'www.centcom.mil',
    'ukmto.org', 'www.ukmto.org',
    'defense.gov', 'www.defense.gov',
    'iea.org', 'www.iea.org',
}

FEEDS = [
    ('google-news-en',
     'https://news.google.com/rss/search?q='
     + urllib.parse.quote('Hormuz escort OR "under US protection" OR "U.S. protection" "million barrels"')
     + '&hl=en-US&gl=US&ceid=US:en'),
    ('google-news-daily',
     'https://news.google.com/rss/search?q='
     + urllib.parse.quote('Hormuz (escort OR escorted OR "naval escort") (barrels OR "million barrels") when:2d')
     + '&hl=en-US&gl=US&ceid=US:en'),
    ('google-news-vi',
     'https://news.google.com/rss/search?q='
     + urllib.parse.quote('Hormuz hộ tống triệu thùng')
     + '&hl=vi&gl=VN&ceid=VN:vi'),
    ('google-news-centcom',
     'https://news.google.com/rss/search?q='
     + urllib.parse.quote('CENTCOM Hormuz barrels OR "million barrels" escort')
     + '&hl=en-US&gl=US&ceid=US:en'),
    ('reuters-business', 'https://feeds.reuters.com/reuters/businessNews'),
    ('reuters-world', 'https://feeds.reuters.com/reuters/worldNews'),
]

HORMUZ_RE = re.compile(r'\bhormuz\b|eo bi[eể]n hormuz|eo hormuz', re.I)
ESCORT_RE = re.compile(
    r'\bescort(?:ed|ing|s)?\b|h[oộ] t[oố]ng|under (?:u\.?s\.?|us|american) (?:protection|supervision|military)|'
    r'u\.?s\.-facilitated|with u\.?s\. protection|b[aả]o v[eệ] c[uủ]a m[yỹ]',
    re.I,
)
BARREL_RE = re.compile(
    r'(\d+(?:[.,]\d+)?)\s*(?:million|triệu)\s*(?:barrels?|thùng)',
    re.I,
)
AVG7_CTX = re.compile(
    r'(?:7|seven)[-\s]?day average|weekly average|trung b[iì]nh\s*7\s*ng[aà]y|'
    r'average of (?:about |around |approximately )?(\d+(?:[.,]\d+)?)\s*(?:million|triệu).{0,40}(?:7|seven)[-\s]?day',
    re.I,
)
DAILY_CTX = re.compile(
    r'\b(?:yesterday|h[oô]m qua|per day|a day|each day|in one day|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|'
    r'(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}'
    r'|ng[aà]y \d{1,2}/\d{1,2}|m[oỗ]i ng[aà]y)\b',
    re.I,
)


def _now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _host(url):
    try:
        return urllib.parse.urlparse(url).hostname or ''
    except Exception:
        return ''


def _is_trusted(host, source_name=''):
    host = (host or '').lower().lstrip('www.')
    if host in TRUSTED_HOSTS or ('www.' + host) in TRUSTED_HOSTS:
        return True
    # Google News items often carry the outlet in the source tag.
    name = (source_name or '').lower()
    for token, ok in (
        ('reuters', True), ('associated press', True), ('ap ', True),
        ('bbc', True), ('cbs news', True), ('bloomberg', True),
        ('al jazeera', True), ('financial times', True),
        ('new york times', True), ('washington post', True),
        ('the guardian', True), ('afp', True), ('centcom', True),
    ):
        if token in name:
            return ok
    return False


def _to_mbpd(num):
    try:
        return float(str(num).replace(',', '.'))
    except ValueError:
        return None


def _http_get(url, timeout=18, retries=2):
    last = None
    headers = {
        'User-Agent': UA,
        'Accept': 'application/rss+xml,application/xml,text/xml,application/atom+xml,*/*',
        'Accept-Language': 'en-US,en;q=0.8,vi;q=0.5',
    }
    for i in range(retries):
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=_ssl) as r:
                return r.read().decode('utf-8', 'replace'), r.geturl() if hasattr(r, 'geturl') else url
        except Exception as e:
            last = e
            time.sleep(0.3 * (i + 1))
    raise last or RuntimeError('HTTP failed')


def _parse_rss(text):
    items = []
    if not text or '<' not in text:
        return items
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return items
    for item in root.iter():
        tag = item.tag.split('}')[-1].lower()
        if tag != 'item':
            continue
        def child(name):
            for c in item:
                if c.tag.split('}')[-1].lower() == name:
                    return (c.text or '').strip(), c
            return '', None
        title, _ = child('title')
        link, _ = child('link')
        desc, _ = child('description')
        pub, _ = child('pubdate')
        source, src_el = child('source')
        source_url = ''
        if src_el is not None:
            source_url = src_el.attrib.get('url') or ''
            if not source and source_url:
                source = _host(source_url)
        if not title:
            continue
        published = None
        if pub:
            try:
                published = parsedate_to_datetime(pub)
                if published.tzinfo is None:
                    published = published.replace(tzinfo=timezone.utc)
                published = published.astimezone(timezone.utc).replace(microsecond=0).isoformat()
            except Exception:
                published = pub
        items.append({
            'title': re.sub(r'\s+', ' ', title),
            'url': link,
            'summary': re.sub(r'<[^>]+>', ' ', desc or ''),
            'published': published,
            'source': source or _host(link),
            'source_url': source_url,
        })
    return items


def _guess_for_date(text, published):
    """Best-effort calendar date for a daily figure. May be None."""
    blob = text or ''
    # '29 November 2026', 'Nov. 29', 'Nov 29, 2026'
    months = {
        'jan': 1, 'january': 1, 'feb': 2, 'february': 2, 'mar': 3, 'march': 3,
        'apr': 4, 'april': 4, 'may': 5, 'jun': 6, 'june': 6, 'jul': 7, 'july': 7,
        'aug': 8, 'august': 8, 'sep': 9, 'sept': 9, 'september': 9,
        'oct': 10, 'october': 10, 'nov': 11, 'november': 11, 'dec': 12, 'december': 12,
    }
    m = re.search(
        r'\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|'
        r'aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+'
        r'(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?',
        blob, re.I)
    if m:
        mon = months.get(m.group(1).lower().rstrip('.'))
        day = int(m.group(2))
        year = int(m.group(3)) if m.group(3) else None
        if year is None and published:
            try:
                year = datetime.fromisoformat(published.replace('Z', '+00:00')).year
            except Exception:
                year = 2026
        if mon and year:
            try:
                return '%04d-%02d-%02d' % (year, mon, day)
            except Exception:
                pass
    if re.search(r'\byesterday\b|h[oô]m qua', blob, re.I) and published:
        try:
            dt = datetime.fromisoformat(published.replace('Z', '+00:00'))
            return (dt - timedelta(days=1)).date().isoformat()
        except Exception:
            pass
    if published:
        try:
            return datetime.fromisoformat(published.replace('Z', '+00:00')).date().isoformat()
        except Exception:
            return None
    return None


def parse_item(item):
    """Return a structured escort-barrel candidate or None if irrelevant."""
    title = item.get('title') or ''
    summary = item.get('summary') or ''
    blob = title + ' ' + summary
    if not HORMUZ_RE.search(blob):
        return None
    amounts = [_to_mbpd(m.group(1)) for m in BARREL_RE.finditer(blob)]
    amounts = [a for a in amounts if a and 0.1 <= a <= 40]
    if not amounts:
        return None
    escorted = bool(ESCORT_RE.search(blob))
    has_avg7 = bool(AVG7_CTX.search(blob))
    has_daily = bool(DAILY_CTX.search(blob)) or (escorted and not has_avg7 and len(amounts) == 1)
    daily = avg7 = None
    if has_avg7 and has_daily and len(amounts) >= 2:
        # Prefer the number nearer the 7-day phrase as the average.
        avg_m = AVG7_CTX.search(blob)
        # Heuristic: first number often daily, second 7-day, unless the 7-day phrase precedes the first.
        daily, avg7 = amounts[0], amounts[1]
        if avg_m and avg_m.start() < (BARREL_RE.search(blob).start() if BARREL_RE.search(blob) else 0) + 20:
            avg7, daily = amounts[0], amounts[1] if len(amounts) > 1 else None
    elif has_avg7 and len(amounts) == 1:
        avg7 = amounts[0]
    elif has_daily and len(amounts) == 1:
        daily = amounts[0]
    elif has_avg7:
        avg7 = amounts[-1]
        daily = amounts[0] if len(amounts) > 1 else None
    elif escorted and len(amounts) == 1:
        daily = amounts[0]
        has_daily = True
    else:
        return None

    host = _host(item.get('source_url') or item.get('url') or '')
    trusted = _is_trusted(host, item.get('source') or '')
    clear = escorted and (daily is not None or avg7 is not None) and (has_daily or has_avg7)
    if trusted and clear and escorted:
        confidence = 'high'
        status = 'accepted'
    elif clear and escorted:
        confidence = 'medium'
        status = 'unconfirmed'
    else:
        confidence = 'low'
        status = 'unconfirmed'

    for_date = _guess_for_date(blob, item.get('published')) if daily is not None else None
    ident = '%s|%s|%s|%s' % (for_date or item.get('published') or '', daily or '', avg7 or '', title[:80])
    return {
        'id': ident,
        'title': title,
        'url': item.get('url') or '',
        'source': item.get('source') or host or 'news',
        'published': item.get('published'),
        'for_date': for_date,
        'daily_mbpd': daily,
        'avg7_mbpd': avg7,
        'escorted': escorted,
        'confidence': confidence,
        'status': status,
        'snippet': re.sub(r'\s+', ' ', summary)[:280],
    }


def _empty_news(errors=None, scanned_at=None):
    return {
        'ok': True,
        'scanned_at': scanned_at or _now_iso(),
        'ttl_sec': TTL_SEC,
        'accepted': [],
        'unconfirmed': [],
        'errors': errors or [],
        'feeds_ok': 0,
        'feeds_tried': 0,
    }


def scan_news():
    errors = []
    items = []
    tried = 0
    ok = 0
    threads = []
    results = {}

    def one(key, url):
        try:
            text, _final = _http_get(url)
            results[key] = _parse_rss(text)
        except Exception as e:
            results[key] = e

    for key, url in FEEDS:
        t = threading.Thread(target=one, args=(key, url), daemon=True, name='escort-news-' + key)
        threads.append((key, t))
        t.start()
    for key, t in threads:
        t.join(timeout=20)
        tried += 1
        val = results.get(key)
        if isinstance(val, list):
            ok += 1
            items.extend(val)
        elif val is not None:
            errors.append('%s: %s' % (key, str(val)[:160]))
        else:
            errors.append('%s: hết thời gian chờ' % key)

    parsed = []
    seen = set()
    for item in items:
        cand = parse_item(item)
        if not cand:
            continue
        key = cand['id']
        if key in seen:
            continue
        seen.add(key)
        parsed.append(cand)

    accepted = [c for c in parsed if c['status'] == 'accepted']
    unconfirmed = [c for c in parsed if c['status'] != 'accepted']

    def sort_key(c):
        return c.get('published') or c.get('for_date') or ''

    accepted.sort(key=sort_key, reverse=True)
    unconfirmed.sort(key=sort_key, reverse=True)
    return {
        'ok': True,
        'scanned_at': _now_iso(),
        'ttl_sec': TTL_SEC,
        'accepted': accepted[:20],
        'unconfirmed': unconfirmed[:20],
        'errors': errors[:8],
        'feeds_ok': ok,
        'feeds_tried': tried,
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
        if not isinstance(d, dict):
            continue
        if d.get('t') and isinstance(d.get('payload'), dict):
            return d['t'], d['payload']
        if d.get('scanned_at'):
            try:
                t = datetime.fromisoformat(d['scanned_at'].replace('Z', '+00:00')).timestamp()
            except Exception:
                t = 0
            return t, d
    return None


def _bg_refresh():
    global _mem, _refreshing
    try:
        payload = scan_news()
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


def get_escort_news(force=False):
    """Return the latest news scan, cached for ~30 minutes.

    Serves last-good or seed immediately; refreshes in the background when stale.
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
                    threading.Thread(target=_bg_refresh, daemon=True, name='escort-news-refresh').start()
        payload = dict(hit[1])
        payload['stale'] = age >= TTL_SEC
        payload['cache'] = 'fresh' if age < TTL_SEC else 'serving-last-good'
        return payload
    if not force:
        # Cold start: never block /api/hormuz on RSS. Serve empty and scan in the background.
        with _lock:
            if not _refreshing:
                _refreshing = True
                threading.Thread(target=_bg_refresh, daemon=True, name='escort-news-refresh').start()
        out = _empty_news()
        out['cache'] = 'empty'
        out['stale'] = True
        return out
    try:
        payload = scan_news()
        t = time.time()
        with _lock:
            _mem = (t, payload)
        try:
            _write_json(CACHE_PATH, {'t': t, 'payload': payload})
        except Exception:
            pass
        payload = dict(payload)
        payload['cache'] = 'fresh'
        payload['stale'] = False
        return payload
    except Exception as e:
        if hit and now - hit[0] < TTL_SEC + MAX_STALE_SEC:
            payload = dict(hit[1])
            payload['stale'] = True
            payload['cache'] = 'stale-fallback'
            payload['refresh_error'] = str(e)[:200]
            return payload
        out = _empty_news(errors=[str(e)[:200]])
        out['cache'] = 'empty'
        return out


def write_news_seed(path=SEED_PATH, payload=None):
    payload = payload or get_escort_news(force=True)
    _write_json(path, {'t': time.time(), 'payload': payload})
    return path
