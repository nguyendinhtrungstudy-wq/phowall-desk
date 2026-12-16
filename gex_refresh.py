#!/usr/bin/env python3
"""Build GEX snapshots for the S&P 500, Nasdaq-100, and major ETFs.

GitHub Actions runners can reach the Nasdaq option chain; the Render host cannot.
Shard jobs write JSON under --out-dir; a final merge job copies only changed
files into data/gex/ and makes a single commit.

Stdlib only. Import of server.py is deferred and argv-safe.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(ROOT, 'data')
DEFAULT_DEST = os.path.join(DATA_DIR, 'gex')
WANTED_URL = os.environ.get('GEX_WANTED_URL', 'https://elevategears.com/api/gex/wanted').strip()
PAUSE_S = float(os.environ.get('GEX_PAUSE_S', '2.0'))
SYMBOL_TIMEOUT_S = int(os.environ.get('GEX_SYMBOL_TIMEOUT', '40'))
REST_BUCKETS = 3
MAX_WANTED = 80

# Refreshed every 20 minutes during US hours.
PRIORITY = (
    'SPY', 'QQQ', 'IWM', 'DIA', 'VOO',
    'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'GOOG', 'AMD',
    'AVGO', 'PLTR', 'NFLX', 'INTC', 'MU', 'COIN', 'ARM', 'SMCI',
    'BABA', 'JPM', 'XOM', 'JNJ', 'UNH', 'V', 'MA', 'COST',
    'GLD', 'TLT', 'IBIT', 'TQQQ', 'SOXL',
    'SNOW', 'UBER', 'CRWD', 'SHOP',
)

# Optionable ETFs and liquid names that may be missing from the committed index lists.
POPULAR_ETFS = (
    'SPY', 'QQQ', 'IWM', 'DIA', 'VOO', 'IVV', 'VTI',
    'XLK', 'XLF', 'XLE', 'XLV', 'XLY', 'XLP', 'XLI', 'XLB', 'XLU', 'XLRE', 'XLC',
    'SMH', 'SOXX', 'XBI', 'KRE', 'ARKK',
    'GLD', 'SLV', 'GDX', 'USO', 'UNG', 'TLT', 'HYG', 'LQD',
    'EEM', 'EFA', 'VXX', 'UVXY',
    'TQQQ', 'SQQQ', 'SOXL', 'SOXS', 'SPXL', 'SPXU', 'UPRO', 'SH', 'PSQ',
    'IBIT', 'BITO', 'MAGS',
)
POPULAR_EXTRAS = (
    'SNOW', 'BABA', 'BRK.B', 'BF.B', 'GFS',
    'SOFI', 'RIVN', 'LCID', 'NIO', 'SNAP', 'PINS', 'RBLX', 'DKNG',
    'HOOD', 'ARM', 'SMCI', 'COIN', 'MSTR', 'MARA',
)


def _norm_sym(value):
    s = str(value or '').strip().upper()
    if not s or len(s) > 10 or not s[0].isalpha():
        return None
    if any(c not in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-' for c in s):
        return None
    return s


def _uniq(values):
    out = []
    seen = set()
    for raw in values:
        s = _norm_sym(raw)
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _load_index_symbols():
    symbols = []
    sp_path = os.path.join(DATA_DIR, 'sp500.json')
    ndx_path = os.path.join(DATA_DIR, 'ndx.json')
    try:
        data = json.load(open(sp_path, encoding='utf-8'))
        rows = data.get('rows') if isinstance(data, dict) else data
        for row in rows or []:
            if isinstance(row, dict):
                symbols.append(row.get('s') or row.get('symbol') or row.get('ticker'))
            else:
                symbols.append(row)
    except Exception as e:
        print('sp500 list skipped:', type(e).__name__, e)
    try:
        data = json.load(open(ndx_path, encoding='utf-8'))
        rows = data.get('rows') if isinstance(data, dict) else data
        for row in rows or []:
            if isinstance(row, dict):
                symbols.append(row.get('s') or row.get('symbol') or row.get('ticker'))
            else:
                symbols.append(row)
    except Exception as e:
        print('ndx list skipped:', type(e).__name__, e)
    return symbols


def _wanted_symbols():
    if not WANTED_URL:
        return []
    try:
        req = urllib.request.Request(
            WANTED_URL,
            headers={'User-Agent': 'PhoWallDesk-gex-refresh/1.0', 'Accept': 'application/json'},
        )
        with urllib.request.urlopen(req, timeout=15) as r:
            raw = r.read(200_000)
        data = json.loads(raw.decode('utf-8', 'replace'))
    except Exception as e:
        print('wanted list skipped:', type(e).__name__, e)
        return []
    rows = []
    if isinstance(data, dict):
        rows = data.get('requested') or []
    return _uniq(rows)[:MAX_WANTED]


def universe_symbols():
    return _uniq(list(PRIORITY) + list(POPULAR_ETFS) + list(POPULAR_EXTRAS) + _load_index_symbols())


def _in_us_hours(now=None):
    now = now or datetime.now(timezone.utc)
    if now.weekday() >= 5:
        return False
    return 13 <= now.hour <= 21


def _resolve_mode(explicit):
    mode = (explicit or os.environ.get('GEX_MODE') or '').strip().lower()
    if mode in ('full', 'rotate', 'priority'):
        return mode
    now = datetime.now(timezone.utc)
    event = os.environ.get('GITHUB_EVENT_NAME', '')
    if event == 'workflow_dispatch':
        return 'full'
    if event == 'schedule' and now.hour == 21:
        return 'full'
    return 'rotate'


def _rest_slot(now=None):
    now = now or datetime.now(timezone.utc)
    return (now.minute // 20) % REST_BUCKETS


def symbols_for_run(mode, wanted=None):
    universe = universe_symbols()
    priority = _uniq(list(PRIORITY) + (wanted or []))
    pri_set = set(priority)
    rest = [s for s in universe if s not in pri_set]
    if mode == 'priority':
        selected = priority
    elif mode == 'rotate':
        slot = _rest_slot()
        selected = _uniq(priority + [s for i, s in enumerate(rest) if i % REST_BUCKETS == slot])
        print('rotate slot', slot, 'of', REST_BUCKETS, 'rest in this slot', len(selected) - len(priority))
    else:
        selected = _uniq(priority + rest)
    return selected, universe, priority


def shard_slice(symbols, shard, shards):
    shard = max(0, int(shard))
    shards = max(1, int(shards))
    if shard >= shards:
        return []
    return [s for i, s in enumerate(symbols) if i % shards == shard]


def _core_payload(data):
    if not isinstance(data, dict):
        return None
    skip = {'asOf', 'asof', 'snapshotOrigin'}
    return {k: data[k] for k in data if k not in skip}


def _write_json(path, data):
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        f.write('\n')
    os.replace(tmp, path)


def _import_server():
    saved = sys.argv
    sys.argv = [saved[0]]
    os.environ.setdefault('NO_SAMPLER', '1')
    os.environ.setdefault('NO_WARMER', '1')
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    import server
    sys.argv = saved
    return server


def _reset_nasdaq(server):
    try:
        server._nasdaq_skip_until = 0
        server._nasdaq_skip_code = ''
    except Exception:
        pass


def _reset_yahoo(server):
    try:
        with server._yahoo_lock:
            server._yahoo_opt_skip_until = 0
            server._yahoo_opt_backoff = 8
    except Exception:
        pass


def _compute_gex(server, sym):
    def job():
        return server.compute_gex(sym, wait=max(15, SYMBOL_TIMEOUT_S - 5))
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(job).result(timeout=SYMBOL_TIMEOUT_S)


def _write_snapshot(out_dir, sym, payload):
    now = datetime.now(timezone.utc)
    out = dict(payload)
    out['symbol'] = sym
    out['asof'] = now.strftime('%Y-%m-%d')
    if not out.get('asOf'):
        out['asOf'] = now.strftime('%Y-%m-%dT%H:%M:%SZ')
    out['snapshotOrigin'] = 'github-actions'
    path = os.path.join(out_dir, sym + '.json')
    _write_json(path, out)
    return path


def merge_snapshots(src, dest):
    src = os.path.abspath(src)
    dest = os.path.abspath(dest)
    os.makedirs(dest, exist_ok=True)
    copied = skipped = invalid = 0
    failed_total = ok_total = 0
    rate_limited = False
    names = []
    for dirpath, _, files in os.walk(src):
        for name in files:
            names.append(os.path.join(dirpath, name))
    names.sort()
    for path in names:
        base = os.path.basename(path)
        if base.startswith('_stats') and base.endswith('.json'):
            try:
                stats = json.load(open(path, encoding='utf-8'))
                ok_total += int(stats.get('ok') or 0)
                failed_total += int(stats.get('failed') or 0)
                rate_limited = rate_limited or bool(stats.get('rateLimited'))
            except Exception:
                pass
            continue
        if not base.endswith('.json') or base.startswith('_'):
            continue
        try:
            data = json.load(open(path, encoding='utf-8'))
        except Exception:
            invalid += 1
            continue
        if not (isinstance(data, dict) and data.get('strikes')):
            invalid += 1
            continue
        target = os.path.join(dest, base)
        existing = None
        if os.path.isfile(target):
            try:
                existing = json.load(open(target, encoding='utf-8'))
            except Exception:
                existing = None
        if existing is not None and _core_payload(existing) == _core_payload(data):
            skipped += 1
            continue
        _write_json(target, data)
        copied += 1
    print('merge copied=%s skipped=%s invalid=%s shard_ok=%s shard_failed=%s rate_limited=%s' % (
        copied, skipped, invalid, ok_total, failed_total, rate_limited))
    return 0


def run_shard(args):
    event = os.environ.get('GITHUB_EVENT_NAME', '')
    force = os.environ.get('GEX_FORCE', '').strip() in ('1', 'true', 'yes')
    mode = _resolve_mode(args.mode)
    # GitHub fires scheduled runs late and only a few times a day, often outside US hours.
    # Run anyway: outside the session the chain still holds the latest session (merge skips unchanged files).
    # Set GEX_HOURS_ONLY=1 to restore the old skip.
    hours_only = os.environ.get('GEX_HOURS_ONLY', '').strip() in ('1', 'true', 'yes')
    if event == 'schedule' and hours_only and not force and not _in_us_hours():
        print('outside US-hours window; skipping scheduled run')
        return 0

    wanted = _wanted_symbols()
    selected, universe, priority = symbols_for_run(mode, wanted)
    mine = shard_slice(selected, args.shard, args.shards)
    out_dir = os.path.abspath(args.out_dir or DEFAULT_DEST)
    os.makedirs(out_dir, exist_ok=True)
    print('mode=%s universe=%s selected=%s shard=%s/%s this_shard=%s wanted=%s' % (
        mode, len(universe), len(selected), args.shard, args.shards, len(mine), ','.join(wanted) or '-'))
    print('symbols:', ','.join(mine))

    stagger = max(0, int(args.shard)) * int(os.environ.get('GEX_STAGGER_S', '4'))
    if stagger:
        print('stagger', stagger, 's')
        time.sleep(stagger)

    server = _import_server()
    ok = failed = consecutive_429 = 0
    failed_syms = []
    rate_limited = False
    for i, sym in enumerate(mine):
        if i:
            time.sleep(PAUSE_S)
        if consecutive_429 == 0:
            # One slow chain (SPY) must not put Nasdaq into skip-mode for the rest of the shard.
            _reset_nasdaq(server)
        try:
            data = _compute_gex(server, sym)
            if not (isinstance(data, dict) and data.get('strikes')):
                raise RuntimeError('empty GEX payload')
            path = _write_snapshot(out_dir, sym, data)
            print('ok', sym, len(data.get('strikes') or []), 'strikes', 'source=', data.get('source'), '->', path)
            ok += 1
            consecutive_429 = 0
        except Exception as e:
            msg = str(e)
            kind = type(e).__name__
            print('fail', sym, kind, msg)
            failed += 1
            failed_syms.append(sym)
            if isinstance(e, FuturesTimeout) or 'Timeout' in kind:
                # Nasdaq occasionally stalls a single request; retry once after a short pause.
                time.sleep(4)
                _reset_nasdaq(server)
                try:
                    data = _compute_gex(server, sym)
                    if isinstance(data, dict) and data.get('strikes'):
                        path = _write_snapshot(out_dir, sym, data)
                        print('ok-retry', sym, len(data.get('strikes') or []), '->', path)
                        ok += 1
                        failed -= 1
                        failed_syms.pop()
                except Exception as e2:
                    print('retry-fail', sym, type(e2).__name__, e2)
                continue
            if 'LoadingError' in kind or 'Đang tải' in msg:
                time.sleep(6)
                try:
                    data = _compute_gex(server, sym)
                    if isinstance(data, dict) and data.get('strikes'):
                        path = _write_snapshot(out_dir, sym, data)
                        print('ok-retry', sym, len(data.get('strikes') or []), '->', path)
                        ok += 1
                        failed -= 1
                        failed_syms.pop()
                        consecutive_429 = 0
                        continue
                except Exception as e2:
                    print('retry-fail', sym, type(e2).__name__, e2)
                    msg = str(e2)
            if '429' in msg:
                rate_limited = True
                consecutive_429 += 1
                wait = 25 if consecutive_429 == 1 else 20
                print('429 backoff', wait, 's')
                time.sleep(wait)
                _reset_yahoo(server)
                _reset_nasdaq(server)
                try:
                    data = _compute_gex(server, sym)
                    if isinstance(data, dict) and data.get('strikes'):
                        path = _write_snapshot(out_dir, sym, data)
                        print('ok-retry', sym, len(data.get('strikes') or []), '->', path)
                        ok += 1
                        failed -= 1
                        failed_syms.pop()
                        consecutive_429 = 0
                        continue
                except Exception as e2:
                    print('retry-fail', sym, type(e2).__name__, e2)
                    if '429' in str(e2):
                        consecutive_429 += 1
                if consecutive_429 >= 3:
                    print('stopping shard after repeated 429s; keeping snapshots already written')
                    break
            else:
                consecutive_429 = 0

    stats = {
        'shard': int(args.shard),
        'shards': int(args.shards),
        'mode': mode,
        'ok': ok,
        'failed': failed,
        'failedSymbols': failed_syms,
        'rateLimited': rate_limited,
        'selected': len(selected),
        'universe': len(universe),
        'asOf': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    }
    _write_json(os.path.join(out_dir, '_stats-%s.json' % args.shard), stats)
    print('done ok=%s failed=%s rate_limited=%s' % (ok, failed, rate_limited))
    return 0


def run_flow(out_path):
    """Unusual-options snapshot for /api/flow (the Render IP is refused by Nasdaq)."""
    server = _import_server()
    syms = server.FLOW_DEFAULT.split(',')
    ok = []
    for i, sym in enumerate(syms):
        if i:
            time.sleep(PAUSE_S)
        for attempt in range(3):
            _reset_nasdaq(server)
            try:
                ch = server.get_chain(sym, max_days=45, wait=max(15, SYMBOL_TIMEOUT_S - 5))
                if ch and ch.get('rows'):
                    ok.append(sym)
                    print('chain ok', sym, len(ch['rows']), 'source=', ch.get('source'))
                    break
            except Exception as e:
                # Nasdaq sometimes stalls one request; a retry a few seconds later usually answers.
                print('chain fail', sym, 'attempt', attempt + 1, type(e).__name__, e)
                time.sleep(4 + 4 * attempt)
    if len(ok) < len(syms) // 2:
        print('flow: too few chains (%d/%d); keeping previous snapshot' % (len(ok), len(syms)))
        return 0
    try:
        rows = server.compute_flow(ok)
    except Exception as e:
        print('flow: compute failed', type(e).__name__, e)
        return 0
    if not rows:
        print('flow: no contracts met the thresholds; keeping previous snapshot')
        return 0
    now = datetime.now(timezone.utc)
    snap = {
        'asof': now.strftime('%Y-%m-%d'),
        'asOf': now.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'source': 'Nasdaq option chain',
        'symbols': syms,
        'fetchedSymbols': ok,
        'snapshotOrigin': 'github-actions',
        'rows': rows,
    }
    _write_json(out_path, snap)
    print('flow snapshot', len(rows), 'rows from', len(ok), 'symbols ->', out_path)
    return 0


def _parse():
    p = argparse.ArgumentParser(description='Refresh or merge GEX snapshots')
    p.add_argument('--shard', type=int, default=int(os.environ.get('GEX_SHARD', '0')))
    p.add_argument('--shards', type=int, default=int(os.environ.get('GEX_SHARDS', '1')))
    p.add_argument('--mode', default=os.environ.get('GEX_MODE', ''))
    p.add_argument('--out-dir', default='')
    p.add_argument('--merge', default='', help='Directory of shard artifacts to merge')
    p.add_argument('--dest', default=DEFAULT_DEST, help='data/gex destination for --merge')
    p.add_argument('--list-universe', action='store_true')
    p.add_argument('--flow', default='', help='Write the options-flow snapshot to this path')
    return p.parse_args()


def main():
    args = _parse()
    if args.list_universe:
        selected, universe, priority = symbols_for_run('full', [])
        print('universe', len(universe), 'priority', len(priority))
        print(','.join(universe))
        return 0
    if args.flow:
        return run_flow(args.flow)
    if args.merge:
        return merge_snapshots(args.merge, args.dest or DEFAULT_DEST)
    return run_shard(args)


if __name__ == '__main__':
    sys.exit(main())
