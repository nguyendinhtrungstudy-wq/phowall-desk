# Phố Wall Desk – US-market dashboard (look of tapchiphowall.com, free public data)

Run:  `./start.sh`  (or `python3 server.py 8080`; Windows: `start.bat`) → open http://localhost:8080
Needs only Python 3 (stdlib). `pdftotext` (poppler-utils) is needed only for the Congress page.
Optional real-time prices: `FINNHUB_API_KEY=<free key from finnhub.io>` (see **Real-time prices** below).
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

## Real-time prices (optional, free Finnhub key)
Without a key the site works as before (CNBC quotes polled every ~15 s). With a free key from https://finnhub.io/register the server keeps one websocket to Finnhub and streams trades to the browser (Server-Sent Events), so prices on Home (live strip + watchlist), Market, Watchlist and Stock pages tick live with a green/red flash and a "Real-time · Finnhub (IEX)" badge. If the key is missing or the stream drops, the pages silently keep polling.
* Data is IEX-exchange trades (free tier), not the consolidated tape: usually within a few cents of the real price. Max 50 subscribed symbols (SPY, QQQ, DIA, IWM, mega caps, sector ETFs + the symbols you have on screen). Only regular-session trades overwrite table prices; extended-hours trades show only in the live strip (marked "ext").
* Endpoints: `GET /api/live[?symbols=A,B]` (JSON snapshot), `GET /api/live/stream[?symbols=A,B]` (SSE). `/api/quotes` also merges fresher live trades.
* **Mac/Linux local:** create a file `.env` next to `server.py` with one line `FINNHUB_API_KEY=your_key_here` (e.g. `echo 'FINNHUB_API_KEY=your_key_here' > .env` in Terminal), then run `./start.sh`. On Windows put the same line in `.env` and run `start.bat`. `.env` is git-ignored.
* **Render:** Dashboard > phowall-desk > Environment > add `FINNHUB_API_KEY`, then save (it redeploys).
* The websocket only stays open while a browser is using the site (closes after 10 min idle) and reconnects with backoff.

## Real-time candlestick charts (Lightweight Charts)
`/charts.html` (Đa Biểu Đồ) cells and the stock page have a **Real-time** mode (TradingView's open-source Lightweight Charts, Apache-2.0, loaded from unpkg/jsDelivr with a local copy in `public/vendor/`) besides the free **TradingView** widget (≈15 min delayed).
* History: `GET /api/bars?symbol=NVDA&tf=1m|5m|15m|30m|1h|1D|1W`. 1m = CNBC chart service (last ~2 sessions incl. pre/after-market); 5m–1h = Yahoo Finance chart (up to 30–730 days) with CNBC 5m bars as fallback (~8 sessions); 1D/1W = Nasdaq historical + today's session from CNBC. After-hours volume from CNBC is discarded (unusable).
* Live: with `FINNHUB_API_KEY` the last candle updates from every Finnhub (IEX) trade through the existing SSE stream (`/api/live/stream`, tick items carry the server-built current 1-minute bar). Candle volume comes from the history source (consolidated), not from IEX. Badge shows "Real-time · Finnhub (IEX)" when connected, otherwise the delay of the source.
* Toolbar: intervals, indicators (Volume, SMA/EMA 20/50/200, VWAP, Bollinger, RSI, MACD), drawing (horizontal line, trend line, undo, clear — saved per symbol in localStorage), crosshair OHLC legend.
