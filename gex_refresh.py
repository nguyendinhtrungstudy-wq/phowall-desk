#!/usr/bin/env python3
"""Fetch free option chains from the GitHub Actions runner and write data/gex/<SYM>.json.

Intended to run on a schedule during US market hours. The Render host cannot
reach Yahoo or Nasdaq option chains (429 / 403). Snapshots written here are
committed to the repo; the live server reads data/gex/*.json and, when
configured, pulls the same files from GitHub so a new deploy is not required
for every refresh.

Stdlib only. Imports compute_gex from server.py without starting the HTTP server.
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

WATCHLIST = (
    'SPY', 'QQQ', 'IWM', 'DIA',
    'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'AMD',
    'AVGO', 'PLTR', 'NFLX', 'INTC', 'MU', 'COIN', 'ARM', 'SMCI',
    'BABA', 'JPM', 'XOM', 'GLD', 'TLT',
)
MAX_RUN_SYMBOLS = 50
PAUSE_S = 3.0
WANTED_URL = os.environ.get('GEX_WANTED_URL', 'https://elevategears.com/api/gex/wanted').strip()
ROOT = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(ROOT, 'data', 'gex')


def _in_us_hours():
    now = datetime.now(timezone.utc)
    if now.weekday() >= 5:
        return False
    # Covers both EST and EDT regular hours, plus a short post-close window for OI.
    return 13 <= now.hour <= 21


def _import_server():
    # server.py does PORT = int(sys.argv[1]) when an extra arg is present.
    saved = sys.argv
    sys.argv = [saved[0]]
    os.environ.setdefault('NO_SAMPLER', '1')
    os.environ.setdefault('NO_WARMER', '1')
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    import server
    sys.argv = saved
    return server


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
    out = []
    for key in ('requested', 'symbols'):
        rows = data.get(key) if isinstance(data, dict) else None
        if isinstance(rows, list):
            out.extend(rows)
            if key == 'requested':
                break
    return out


def _norm_sym(value):
    s = str(value or '').strip().upper()
    if not s or len(s) > 10:
        return None
    if not s[0].isalpha():
        return None
    if any(c not in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-' for c in s):
        return None
    return s


def symbols_to_fetch():
    seen = []
    for src in (WATCHLIST, _wanted_symbols()):
        for raw in src:
            s = _norm_sym(raw)
            if s and s not in seen:
                seen.append(s)
            if len(seen) >= MAX_RUN_SYMBOLS:
                return seen
    return seen


def _reset_yahoo(server):
    try:
        with server._yahoo_lock:
            server._yahoo_opt_skip_until = 0
            server._yahoo_opt_backoff = 8
    except Exception:
        pass


def _write_snapshot(sym, payload):
    os.makedirs(OUT_DIR, exist_ok=True)
    now = datetime.now(timezone.utc)
    out = dict(payload)
    out['symbol'] = sym
    out['asof'] = now.strftime('%Y-%m-%d')
    if not out.get('asOf'):
        out['asOf'] = now.strftime('%Y-%m-%dT%H:%M:%SZ')
    out['snapshotOrigin'] = 'github-actions'
    path = os.path.join(OUT_DIR, sym + '.json')
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
        f.write('\n')
    os.replace(tmp, path)
    return path


def main():
    event = os.environ.get('GITHUB_EVENT_NAME', '')
    force = os.environ.get('GEX_FORCE', '').strip() in ('1', 'true', 'yes')
    if event == 'schedule' and not force and not _in_us_hours():
        print('outside US-hours window; skipping scheduled run')
        return 0

    server = _import_server()
    symbols = symbols_to_fetch()
    print('refreshing', len(symbols), 'symbols:', ','.join(symbols))

    ok, failed, consecutive_429 = 0, 0, 0
    for i, sym in enumerate(symbols):
        if i:
            time.sleep(PAUSE_S)
        try:
            data = server.compute_gex(sym, wait=90)
            if not (isinstance(data, dict) and data.get('strikes')):
                raise RuntimeError('empty GEX payload')
            path = _write_snapshot(sym, data)
            n = len(data.get('strikes') or [])
            print('ok', sym, n, 'strikes', 'source=', data.get('source'), '->', path)
            ok += 1
            consecutive_429 = 0
        except Exception as e:
            msg = str(e)
            print('fail', sym, type(e).__name__, msg)
            failed += 1
            if 'LoadingError' in type(e).__name__ or 'Đang tải' in msg:
                time.sleep(8)
                try:
                    data = server.compute_gex(sym, wait=90)
                    if isinstance(data, dict) and data.get('strikes'):
                        path = _write_snapshot(sym, data)
                        print('ok-retry', sym, len(data.get('strikes') or []), '->', path)
                        ok += 1
                        failed -= 1
                        consecutive_429 = 0
                        continue
                except Exception as e2:
                    print('retry-fail', sym, type(e2).__name__, e2)
                    msg = str(e2)
            if '429' in msg:
                consecutive_429 += 1
                wait = 25 if consecutive_429 == 1 else 20
                print('429 backoff', wait, 's')
                time.sleep(wait)
                _reset_yahoo(server)
                try:
                    data = server.compute_gex(sym, wait=90)
                    if isinstance(data, dict) and data.get('strikes'):
                        path = _write_snapshot(sym, data)
                        print('ok-retry', sym, len(data.get('strikes') or []), '->', path)
                        ok += 1
                        failed -= 1
                        consecutive_429 = 0
                        continue
                except Exception as e2:
                    print('retry-fail', sym, type(e2).__name__, e2)
                    if '429' in str(e2):
                        consecutive_429 += 1
                if consecutive_429 >= 3:
                    print('stopping after repeated 429s; keeping existing snapshots')
                    break
            else:
                consecutive_429 = 0

    print('done ok=%s failed=%s' % (ok, failed))
    # Do not fail the job solely because some symbols were blocked; commit any wins.
    return 0


if __name__ == '__main__':
    sys.exit(main())
