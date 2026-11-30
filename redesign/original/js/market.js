import {localTime} from '/research-data.js';
import {watchBitcoin} from '/coinbase-ticker.js';
import {inRegularHours} from '/stock-flow-model.js';

PW.init('more');
const bitcoin = 'BTC.CM=';
const groups = [
  ['Chỉ số', [['.SPX', 'S&P 500'], ['.NDX', 'Nasdaq 100'], ['.IXIC', 'Nasdaq Composite'], ['.DJI', 'Dow Jones'], ['.RUT', 'Russell 2000'], ['.VIX', 'VIX']]],
  ['Futures (CME)', [['FUT:ES', 'S&P 500 Futures (ES)'], ['FUT:NQ', 'Nasdaq 100 Futures (NQ)'], ['FUT:YM', 'Dow Futures (YM)'], ['FUT:RTY', 'Russell 2000 Futures (RTY)']]],
  ['Lợi suất & USD', [['US2Y', 'US 2Y'], ['US10Y', 'US 10Y'], ['US30Y', 'US 30Y'], ['.DXY', 'Dollar Index']]],
  ['Hàng hoá & Crypto', [['@GC.1', 'Vàng'], ['@SI.1', 'Bạc'], ['@CL.1', 'Dầu WTI'], ['@NG.1', 'Khí tự nhiên'], [bitcoin, 'Bitcoin']]],
];
const sectors = ['XLK', 'XLC', 'XLY', 'XLF', 'XLV', 'XLI', 'XLP', 'XLE', 'XLU', 'XLB', 'XLRE', 'SMH', 'SPY', 'QQQ', 'IWM', 'DIA'];
const requestSymbols = [...groups.flatMap(([, items]) => items.map(([symbol]) => symbol)).filter(symbol => symbol !== bitcoin), ...sectors];
const ticks = new Map();
const stream = {};
const cells = new Map();
let snapshots = {}, metadata = {}, btc, loading = false;

const recent = (time, now) => Number.isFinite(time) && time <= now + 10000 && now - time < 90000;
const stamp = (label, time) => [label, time ? localTime(time) : ''].filter(Boolean).join(' · ');
const head = '<thead><tr><th>Tài sản</th><th>Giá</th><th>+/−</th><th>%</th><th>Biên độ ngày</th><th>52 tuần</th><th>KL</th><th>Nguồn và thời điểm</th></tr></thead>';

function addRow(body, symbol, label, link, opts = {}) {
  const row = body.insertRow();
  if (opts.fut) row.classList.add('fut-row');
  if (opts.proxy) row.classList.add('proxy-row');
  const asset = row.insertCell();
  if (link) {
    const anchor = document.createElement('a');
    anchor.href = '/stock.html?symbol=' + encodeURIComponent(symbol);
    anchor.textContent = label;
    asset.append(anchor);
  } else asset.textContent = label;
  const name = document.createElement('span');
  name.className = 'pw-note';
  asset.append(' ', name);
  const [price, change, percent, range, year, vol, source] = Array.from({length:7}, () => row.insertCell());
  source.className = 'l';
  source.style.fontSize = '12px';
  cells.set(opts.key || symbol,{symbol, row, name, price, change, percent, range, year, vol, source, fut: !!opts.fut, proxy: !!opts.proxy});
}

function buildTables() {
  const market = document.getElementById('mk-tbl');
  market.innerHTML = head;
  const body = market.createTBody();
  for (const [name, items] of groups) {
    const header = body.insertRow().insertCell();
    header.colSpan = 8;
    header.className = 'l';
    header.style.background = 'var(--surface-2)';
    header.style.fontWeight = '600';
    header.textContent = name;
    for (const [symbol,label] of items) {
      const proxy = PW.futuresProxy(symbol);
      addRow(body, symbol, label, false, {fut: !!proxy});
      if (proxy) addRow(body, proxy.etf, proxy.etf + ' · ETF proxy', true, {proxy: true, key: symbol + '#proxy'});
    }
  }
  const sector = document.getElementById('sec-tbl');
  sector.innerHTML = head;
  const sectorBody = sector.createTBody();
  for (const symbol of sectors) addRow(sectorBody,symbol,symbol,true);
}

function quoteFor(symbol, now, meta = {}) {
  const base = PW.q(snapshots,symbol);
  const tick = ticks.get(symbol);
  if (symbol === bitcoin) {
    if (!btc) return {label:'Coinbase · Chờ giá BTC/USD'};
    const change = Number.isFinite(btc.changePct) ? btc.last - btc.last / (1 + btc.changePct / 100) : null;
    return {
      value:{...btc,change},
      label:stamp('Coinbase · ' + (btc.live && recent(btc.time, now) ? 'Trực tiếp' : 'Giao dịch gần nhất'), btc.time),
    };
  }
  if (meta.fut) {
    if (base?.last == null) return {value:base,label:'CNBC · ' + PW.FUT_DELAY_LABEL};
    return {value:base,label:stamp('CNBC · ' + PW.FUT_DELAY_LABEL, base.time)};
  }
  if (meta.proxy) {
    const resolved = PW.proxyQuote(base, tick, now);
    return {value:resolved,label:stamp((resolved.live ? 'Finnhub IEX · ' : 'CNBC · ') + resolved.label, resolved.time)};
  }
  if (stream.state === 'live' && stream.session === true && inRegularHours(now) && tick && recent(tick.t, now)) {
    const prior = base?.prevClose > 0 ? base.prevClose : tick.pc;
    return {
      value:{
        ...base, last:tick.p, change:prior > 0 ? tick.p - prior : tick.chg,
        changePct:prior > 0 ? (tick.p / prior - 1) * 100 : tick.pct,
      },
      label:stamp('Finnhub IEX · Trực tiếp',tick.t),
    };
  }
  if (base?.last == null) return {value:base,label:'CNBC · Chưa có báo giá'};
  const closed = (base.type === 'INDEX' && symbol !== '.DXY' || sectors.includes(symbol)) && !inRegularHours(now);
  const delayed = base.realTime === false || base.realTime === 'false' || (base.realTime == null && metadata.fresh === 'delayed');
  const status = metadata.stale ? 'Bản lưu cũ' : closed ? (delayed ? 'Đã đóng cửa · Có độ trễ' : 'Đã đóng cửa') : delayed ? 'Có độ trễ' : 'Báo giá gần nhất';
  return {value:base,label:stamp('CNBC · ' + status, base.time)};
}

function paint(now = Date.now(), keys = cells.keys()) {
  for (const key of keys) {
    const row = cells.get(key);
    const symbol = row.symbol;
    const {value:q,label} = quoteFor(symbol,now,row);
    row.name.textContent = row.proxy ? (q?.open ? PW.PROXY_LIVE_LABEL : PW.PROXY_CLOSED_LABEL) : row.fut ? PW.FUT_DELAY_LABEL : (sectors.includes(symbol) ? (q?.name || '') : '');
    row.price.textContent = PW.n(q?.last, q?.last < 20 ? 3 : 2);
    row.change.className = PW.cls(q?.change);
    row.change.textContent = (q?.change > 0 ? '+' : '') + PW.n(q?.change,2);
    row.percent.className = PW.cls(q?.changePct);
    row.percent.textContent = PW.pct(q?.changePct);
    row.range.textContent = q?.low == null && q?.high == null ? '—' : PW.n(q.low) + ' – ' + PW.n(q.high);
    row.year.textContent = q?.yrLow == null && q?.yrHigh == null ? '—' : PW.n(q.yrLow) + ' – ' + PW.n(q.yrHigh);
    row.vol.textContent = q?.volume || '—';
    row.source.textContent = label;
  }
}

async function load() {
  if (loading || document.hidden) return;
  loading = true;
  try {
    const res = await fetch('/api/quotes?symbols=' + encodeURIComponent(requestSymbols.join(',')), {signal:AbortSignal.timeout(12000)});
    const data = await res.json();
    if (!res.ok || res.status === 202 || data?.loading || data?.error || !data || Array.isArray(data)) throw new Error();
    snapshots = data;
    metadata = {stale:res.headers.get('X-PW-Stale') === '1',fresh:res.headers.get('X-PW-Fresh')};
    const scores = sectors.map(symbol => [symbol, PW.q(snapshots,symbol)?.changePct ?? -Infinity]).sort((a,b) => b[1] - a[1]);
    const body = document.getElementById('sec-tbl').tBodies[0];
    const active = document.activeElement;
    const restoreFocus = active instanceof HTMLElement && body.contains(active);
    for (const [symbol] of scores) body.append(cells.get(symbol).row);
    if (restoreFocus && document.activeElement !== active) active.focus({preventScroll:true});
  } catch {
    metadata.stale = true;
  } finally {
    loading = false;
    paint();
  }
}

PW.liveListen(payload => {
  if (payload.state) stream.state = payload.state;
  if (typeof payload.session === 'boolean') stream.session = payload.session;
  if (payload.enabled === false) stream.state = 'disabled';
  if (stream.state !== 'live' || stream.session !== true) {
    ticks.clear();
    paint(Date.now(), [...cells.keys()].filter((key) => sectors.includes(cells.get(key).symbol) || cells.get(key).proxy));
    return;
  }
  const now = Date.now();
  for (const [symbol,tick] of Object.entries(payload.items || {})) {
    const proxyKeys = [...cells.keys()].filter((key) => cells.get(key).proxy && cells.get(key).symbol === symbol);
    if ((sectors.includes(symbol) || proxyKeys.length) && tick?.src && tick.src !== 'rest' &&
        Number.isFinite(tick.p) && tick.p > 0 && recent(tick.t, now) && tick.t >= (ticks.get(symbol)?.t ?? 0) &&
        (tick.reg === true || proxyKeys.length)) {
      ticks.set(symbol,tick);
      paint(now, sectors.includes(symbol) ? [symbol, ...proxyKeys] : proxyKeys);
    }
  }
});

function widgets() {
  PW.tv('heatmap', 'stock-heatmap', { dataSource: 'SPX500', grouping: 'sector', blockSize: 'market_cap_basic', blockColor: 'change', hasTopBar: true, isZoomEnabled: true, hasSymbolTooltip: true });
  PW.tv('movers', 'hotlists', { exchange: 'US', showChart: true, showSymbolLogo: true });
  PW.tv('mkchart', 'advanced-chart', { symbol: 'AMEX:SPY', interval: 'D', timezone: 'America/New_York', style: '1', allow_symbol_change: true, hide_side_toolbar: false, calendar: false, support_host: 'https://www.tradingview.com' });
  PW.tv('screener', 'screener', { market: 'america', showToolbar: true, defaultColumn: 'overview', defaultScreen: 'most_capitalized', screener_type: 'stock' });
}
buildTables();
paint();
PW.rerender = widgets;
widgets();
PW.liveWatch([...sectors, ...PW.PROXY_ETFS]);
watchBitcoin(quote => {
  btc = quote;
  paint(Date.now(),[bitcoin]);
});
load();
setInterval(load,15000);
setInterval(() => { if (!document.hidden) paint(); },5000);
document.addEventListener('visibilitychange',load);
