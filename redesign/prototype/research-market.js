import {byId,dayMs,isoDay,localTime,status,readJson,pearson,alignReturns,plot} from './research-data.js';
import {watchCoinbase} from './coinbase-ticker.js';

PW.init();
const esc = PW.esc;
const crypto = new Set(['BTC-USD','ETH-USD']);
const marketDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const marketHour = new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'});
const marketToday = () => marketDate.format(new Date());
byId('start-date').value = isoDay(Date.now() - 180 * dayMs);
byId('end-date').value = marketToday();
byId('end-date').max = marketToday();
let result, assets, selected;
let requestNumber = 0;

async function dailyRows(data, source) {
  const today = marketToday(), afterClose = Number(marketHour.format(new Date())) >= 16;
  const rows = (data.bars || data.rows || []).map(bar => ({
    date: bar.d || bar.date, close: bar.c ?? bar.close,
  })).filter(bar => bar.date && Number.isFinite(bar.close) && (bar.date < today || (bar.date === today && afterClose)));
  if (!rows.length) throw new Error('chưa có nến ngày hợp lệ.');
  return {rows,source};
}
async function prices(symbol) {
  const errors = [];
  if (crypto.has(symbol)) {
    try {
      const {data} = await readJson('/api/research/crypto/history?symbol=' + symbol);
      const loaded = await dailyRows(data, data.source || 'Coinbase Exchange');
      return {symbol,...loaded};
    } catch (error) { errors.push(error.message); }
  }
  try {
    const {data} = await readJson('/api/bars?symbol=' + encodeURIComponent(symbol) + '&tf=1D');
    const loaded = await dailyRows(data, data.source);
    return {symbol,...loaded};
  } catch (error) {
    throw new Error(errors.filter(Boolean).concat(error.message).join(' · '));
  }
}
function drawMatrix() {
  const {returns} = result;
  byId('matrix').innerHTML = `<table class="research-tbl matrix-tbl"><thead><tr><th scope="col">Mã</th>${assets.map(a => `<th scope="col">${esc(a.symbol)}</th>`).join('')}</tr></thead><tbody>${
    assets.map((asset,i) => `<tr><th scope="row">${esc(asset.symbol)}</th>${assets.map((other,j) => {
      const value = pearson(returns[i],returns[j]);
      const shade = value === null ? 'var(--desk-bg)' : `color-mix(in srgb,var(${value >= 0 ? '--desk-accent' : '--desk-red'}) ${Math.round(10 + Math.abs(value) * 27)}%,var(--desk-surface))`;
      return `<td><button type="button" class="matrix-value" data-left="${i}" data-right="${j}" style="background:${shade}" aria-label="${esc(asset.symbol + ' và ' + other.symbol)}" ${i === j || value === null ? 'disabled' : 'aria-pressed="false"'}>${value === null ? '—' : value.toFixed(2)}</button></td>`;
    }).join('')}</tr>`).join('')
  }</tbody></table>`;
}
function drawPair() {
  const canvas = byId('rolling-chart');
  if (!result || !selected) { canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height); return; }
  const [i,j] = selected;
  const {dates,returns} = result;
  const span = Number(byId('window-size').value);
  const points = dates.slice(span - 1).map((date,k) => ({date,value:pearson(returns[i].slice(k,k+span),returns[j].slice(k,k+span))}));
  const pair = assets[i].symbol + ' / ' + assets[j].symbol, latest = points.at(-1)?.value;
  const description = latest == null ? pair + ' · Chưa đủ dữ liệu để tính ' + span + ' kỳ.' : pair + ' · ' + latest.toFixed(2) + ' · ' + localTime(points.at(-1).date);
  byId('pair-summary').textContent = description;
  canvas.setAttribute('aria-label','Tương quan trượt ' + description);
  document.querySelectorAll('.matrix-value[aria-pressed]').forEach(button => {
    const x = Number(button.dataset.left), y = Number(button.dataset.right);
    button.setAttribute('aria-pressed',String((x === i && y === j) || (x === j && y === i)));
  });
  plot(canvas,[{points}],{min:-1,max:1});
}
byId('matrix').addEventListener('click',event => {
  const button = event.target.closest('[data-left]');
  if (!button || button.disabled) return;
  selected = [Number(button.dataset.left),Number(button.dataset.right)];
  drawPair();
});
byId('window-size').addEventListener('change',drawPair);
new ResizeObserver(drawPair).observe(byId('rolling-chart'));
document.addEventListener('pw:theme',drawPair);
async function calculate(event) {
  event?.preventDefault();
  const run = ++requestNumber;
  const symbols = [...new Set(byId('symbols').value.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
  const start = byId('start-date').value, end = byId('end-date').value, frequency = byId('frequency').value;
  if (symbols.length < 2 || symbols.length > 6 || symbols.some(symbol => !/^[A-Z][A-Z0-9.\-]{0,10}$/.test(symbol))) {
    status('corr-status','error','Nhập từ 2 đến 6 mã hợp lệ. Crypto hỗ trợ BTC-USD và ETH-USD.');
    return;
  }
  if (!start || !end || start >= end || end > marketToday()) {
    status('corr-status','error','Chọn khoảng ngày hợp lệ.');
    return;
  }
  result = selected = null;
  byId('matrix').replaceChildren();
  byId('pair-summary').textContent = 'Đang tính tương quan…';
  drawPair();
  status('corr-status','loading','Đang tải nến đã đóng từ nhà cung cấp…');
  try {
    const loaded = await Promise.all(symbols.map(async symbol => {
      try { return await prices(symbol); }
      catch (error) { throw new Error(symbol + ' · ' + error.message); }
    }));
    if (run !== requestNumber) return;
    const commonStart = loaded.map(asset => asset.rows[0].date).sort().at(-1);
    const next = alignReturns(loaded,start,end,frequency);
    if (next.dates.length < 3) throw new Error('Chưa có đủ 3 kỳ lợi suất chung trong khoảng đã chọn.');
    assets = loaded; result = next; selected = [0,1];
    drawMatrix(); drawPair();
    const sources = [...new Set(assets.map(asset => asset.source))].filter(Boolean).join(' · ');
    status('corr-status','ready',result.dates.length + ' kỳ chung · ' + localTime(result.dates[0]) + '–' + localTime(result.dates.at(-1)) + (commonStart > start ? ' · nguồn không phủ hết khoảng đã chọn' : '') + ' · ' + sources);
  } catch (error) {
    if (run !== requestNumber) return;
    byId('pair-summary').textContent = 'Chưa có dữ liệu để vẽ.';
    status('corr-status','error',error.message);
  }
}
byId('correlation-form').addEventListener('submit',calculate);
calculate();

const sectors = {
  XLK:'Công nghệ',XLF:'Tài chính',XLE:'Năng lượng',XLY:'Tiêu dùng không thiết yếu',XLP:'Tiêu dùng thiết yếu',
  XLV:'Y tế',XLI:'Công nghiệp',XLC:'Truyền thông',XLB:'Vật liệu',XLRE:'Bất động sản',XLU:'Tiện ích',
};
const sectorSymbols = [...Object.keys(sectors),'SPY'];
let quotes = {}, quoteTime = '', freshness = '', liveAt = 0, framePending = false;
function paintSectors() {
  framePending = false;
  const benchmark = quotes.SPY?.changePct;
  const rows = Object.entries(sectors).filter(([symbol]) => Number.isFinite(quotes[symbol]?.changePct));
  rows.sort(([a],[b]) => quotes[b].changePct - quotes[a].changePct);
  byId('sectors-table').innerHTML = rows.map(([symbol,name]) => {
    const quote = quotes[symbol], spread = Number.isFinite(benchmark) ? quote.changePct - benchmark : null;
    return `<tr><td><a href="/stock.html?symbol=${symbol}">${symbol}</a> · ${name}</td><td>${PW.n(quote.last)}</td><td class="${PW.cls(quote.changePct)}">${PW.pct(quote.changePct)}</td><td class="${PW.cls(spread)}">${spread == null ? '—' : (spread > 0 ? '+' : '') + PW.n(spread) + ' đpt'}</td></tr>`;
  }).join('') || '<tr><td colspan="4">Chưa nhận được báo giá ngành.</td></tr>';
  const live = liveAt && Date.now() - liveAt < 90000;
  if (rows.length) status('sectors-status',live ? 'live' : 'ready',live ? 'Finnhub IEX · giao dịch ' + localTime(liveAt) : 'CNBC · ' + localTime(quoteTime) + (freshness === 'closed' ? ' · Phiên đã đóng cửa' : ''));
}
let refreshing = false;
async function pollSectors() {
  if (document.hidden || refreshing) return;
  refreshing = true;
  try {
    const {data,headers} = await readJson('/api/quotes?symbols=' + encodeURIComponent(sectorSymbols.join(',')));
    for (const symbol of Object.keys(data)) {
      const previous = quotes[symbol];
      if (previous?.streamTime > (Date.parse(data[symbol]?.time) || 0) && Date.now() - previous.streamTime < 90000) data[symbol] = previous;
    }
    quotes = data;
    quoteTime = data.SPY?.time || headers.get('X-PW-Data-Time');
    freshness = headers.get('X-PW-Fresh');
    paintSectors();
    PW.liveWatch(sectorSymbols);
  } catch (error) {
    quotes = {}; liveAt = 0; paintSectors();
    status('sectors-status','error',error.message);
  } finally { refreshing = false; }
}
PW.liveListen(({items,session}) => {
  if (!items || session === false) return;
  let changed = false;
  for (const symbol of sectorSymbols) {
    const tick = items[symbol], quote = quotes[symbol];
    if (!tick || !quote?.prevClose || tick.src === 'rest' || tick.reg === false || !Number.isFinite(tick.p) ||
        !Number.isFinite(tick.t) || Date.now() - tick.t > 90000 || tick.t > Date.now() + 10000 || tick.t < (quote.streamTime || 0)) continue;
    quotes[symbol] = {...quote,last:tick.p,changePct:(tick.p / quote.prevClose - 1) * 100,streamTime:tick.t};
    liveAt = Math.max(liveAt,tick.t);
    changed = true;
  }
  if (changed && !framePending) { framePending = true; requestAnimationFrame(paintSectors); }
});
pollSectors();
setInterval(pollSectors,15000);

for (const [prefix,pair] of [['btc','BTC-USD'],['eth','ETH-USD']]) {
  watchCoinbase(pair,({last,time,live}) => {
    byId(prefix+'-price').textContent = '$' + PW.n(last);
    byId(prefix+'-status').textContent = (live && Date.now() - time < 90000 ? 'Luồng giao dịch · ' : 'Giao dịch gần nhất · ') + localTime(time);
  }, latest => {
    byId(prefix+'-status').textContent = latest ? 'Giao dịch gần nhất · ' + localTime(latest) : 'Coinbase chưa phản hồi.';
  });
}
