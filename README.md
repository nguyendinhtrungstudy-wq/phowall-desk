# Phố Wall Desk – US-market dashboard (look of tapchiphowall.com, free public data)

Run:  `./start.sh`  (or `python3 server.py 8080`; Windows: `start.bat`) → open http://localhost:8080
Needs only Python 3 (stdlib). `pdftotext` (poppler-utils) is needed only for the Congress page.
Optional: `SEC_UA="YourApp you@email.com"` (SEC EDGAR asks for a contact in the User-Agent).

## Pages
| Page | What it does | Data source |
|---|---|---|
| `/` Home | index cards, news hero/grids, "Tin nóng" squawk (+read-aloud), watchlist, movers, S&P heatmap | CNBC quotes, RSS, TradingView widgets |
| `/market.html` | indices/yields/commodities/BTC, sector ETFs, heatmap, movers, chart, **screener** | CNBC quotes + TradingView |
| `/watchlist.html` | unlimited watchlist, pre/after-market, positions & P&L, export/import | CNBC quotes (localStorage) |
| `/calendar.html` | economic calendar, **earnings calendar** | TradingView events widget, Nasdaq |
| `/stock.html?symbol=NVDA` | quote/stats, TV chart, rule-based technicals, profile, financials widget, ticker news | CNBC, Nasdaq history, TradingView, Google News RSS |
| `/news.html` | news by feed | CNBC / MarketWatch / Seeking Alpha RSS |
| `/gex.html` | GEX by strike, gamma flip, call/put wall, "Dynamic Hedging Index" (own definition) | Nasdaq option chain (OI) + own Black-Scholes |
| `/flow.html` | unusual options activity (vol/OI, premium) | Nasdaq option chain |
| `/13f.html` | 13F holdings of 16 big funds, QoQ changes | SEC EDGAR |
| `/congress.html` | House periodic transaction reports (PDF parsed best-effort) | House Clerk |
| `/rrg.html` | Relative Rotation Graph of 11 sectors vs SPY | Nasdaq history (own calc) |
| `/financials.html` | up to 20 yrs revenue/earnings/margins/cash-flow | SEC EDGAR XBRL |

## Notes
* No trackers/ads/analytics. Only third-party loads: TradingView widgets and news thumbnails.
* All data is delayed/unofficial public data – for reference, not investment advice.
* Backend caches upstream calls (quotes 8s, news 60-120s, options 2-3 min, SEC hours) and serves stale data if an upstream fails.

## Hosting (single process)
`HOST=0.0.0.0 PORT=8080 python3 server.py` — stdlib only, one process. Needs a writable `data/` dir (caches + intraday internals samples) and optional env `SEC_UA="YourApp contact@email"` (SEC requires a contact in the User-Agent). Outbound HTTPS to cnbc.com, nasdaq.com, sec.gov, federalreserve.gov, treasury.gov, newyorkfed.org, house.gov is required. `pdftotext` (poppler-utils) is needed for House PTR parsing. Put a reverse proxy/TLS (Caddy/nginx/Cloudflare) in front; no auth is built in.

## Deploy on Render (free web service)
This repo includes a `Dockerfile` and `render.yaml`. Create a Web Service from the GitHub repo (Docker runtime, free plan). Render sets `PORT`; the container sets `HOST=0.0.0.0`. `SEC_UA` is already in `render.yaml`. The free instance sleeps when idle, so the first request after a pause can take a minute, and Market Internal intraday sampling only runs while the service is awake during US market hours.
