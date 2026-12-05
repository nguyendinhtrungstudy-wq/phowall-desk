import {localTime} from './research-data.js';
import {watchBitcoin} from './coinbase-ticker.js';

const {mount, groups, stockLink, showStatus, esc, icon} = window.Desk;
const watch = () => PW.watch.get();
mount();
const $ = (selector) => document.querySelector(selector);
const editionDate = $('#edition-date');
const dayFormat = I18N.df({weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Asia/Ho_Chi_Minh'});
function updateEditionDate() {
  const now = new Date();
  editionDate.dateTime = now.toISOString();
  editionDate.textContent = dayFormat.format(now);
}
updateEditionDate();
document.addEventListener('visibilitychange', () => { if (!document.hidden) updateEditionDate(); });
$('#edition-search').addEventListener('click', () => Desk.openSearch());
const indices = [['.SPX','S&P 500'], ['.IXIC','Nasdaq'], ['.DJI','Dow Jones'], ['.RUT','Russell 2000'], ['.VIX','VIX']];
const bitcoin = 'BTC.CM=';
const tape = [['.SPX','S&P 500'],['.NDX','Nasdaq 100'],['.DJI','Dow 30'],['.RUT','Russell 2000'],['.VIX','VIX'],['US10Y','US 10Y'],['.DXY','DXY'],['FUT:ES','ES'],['FUT:NQ','NQ'],['FUT:YM','YM'],['FUT:RTY','RTY'],['@CL.1','Dầu WTI'],['@GC.1','Vàng'],[bitcoin,'Bitcoin'],['NVDA','NVDA'],['AAPL','AAPL'],['TSLA','TSLA']];
const filters = [['markets','Thị trường'],['investing','Đầu tư & tài chính'],['tech','Công nghệ'],['marketwatch','MarketWatch']];
const formatPrices = [2,3].map(digits => new Intl.NumberFormat('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits}));
const number = (value, digits = 2) => value != null && Number.isFinite(Number(value)) ? formatPrices[digits-2].format(value) : '—';
const dateFormat = I18N.df({day:'2-digit',month:'2-digit',year:'numeric',timeZone:'Asia/Ho_Chi_Minh'});
const date = (value) => {
  const parsed = new Date(value);
  return value && Number.isFinite(parsed.getTime()) ? dateFormat.format(parsed) : '';
};
const delta = value => `<span class="delta ${PW.cls(value)}">${PW.pct(value)}</span>`;
const link = (value) => {
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:' ? esc(url.href) : '#'; } catch { return '#'; }
};
function simpleText(value) {
  return new DOMParser().parseFromString(String(value || ''), 'text/html').body.textContent.trim();
}
function range(q) {
  if (!q || ![q.low,q.high,q.last].every(v => v != null && Number.isFinite(Number(v))) || Number(q.high) <= Number(q.low)) return '';
  const place = Math.max(0, Math.min(100, (q.last - q.low) / (q.high - q.low) * 100));
  return `<span class="range" role="img" aria-label="Khoảng giá trong phiên: ${number(q.low)} đến ${number(q.high)}" style="--position:${place}%;--range-color:var(${q.changePct < 0 ? '--desk-red' : '--desk-accent'})"></span>`;
}
let overviewQuotes = {};
let tapeQuotes = {};
let overviewMeta = {pending:true}, tapeMeta = {};
let bitcoinQuote;
let quoteLoading = false;
let stocks = new Set();
const proxyEtfsHas = (symbol) => (PW.PROXY_ETFS || []).includes(symbol);
let stream = {};
const marketTicks = new Map();
const tradeWindow = 90000;
const timeLabel = value => value ? localTime(value) : '';
const stamp = (label, time) => [label, timeLabel(time)].filter(s => s && s !== '—').join(' · ');
const recent = (time, now = Date.now()) => Number.isFinite(time) && time <= now + 10000 && now - time < tradeWindow;
function showStatusText(selector,text,state) {
  const el = $(selector);
  if (el.textContent !== text) el.textContent = text;
  el.dataset.state = state;
}
function marketStatuses() {
  const index = overviewQuotes['.SPX'];
  const snapshotTime = index?.time || overviewMeta.time;
  const snapshotLabel = overviewMeta.pending ? 'CNBC · Chờ báo giá chỉ số'
    : index?.last == null ? 'Chỉ số · Chưa tải được giá CNBC'
    : overviewMeta.stale ? 'CNBC · Chỉ số · Bản lưu cũ'
    : overviewMeta.fresh === 'closed' ? 'CNBC · Chỉ số · Đã đóng cửa'
    : overviewMeta.fresh === 'delayed' ? 'CNBC · Chỉ số · Có độ trễ'
    : 'CNBC · Chỉ số · Báo giá gần nhất';
  const recentTicks = [...marketTicks.values()].filter(t => recent(t.t));
  const feedTime = recentTicks.reduce((max,t)=>Math.max(max,t.t),0);
  const live = stream.state === 'live' && stream.session === true && feedTime > 0;
  const feedLabel = live ? 'Finnhub IEX · Cổ phiếu · Trực tiếp'
    : stream.session === false ? 'Finnhub IEX · Phiên chính đã đóng'
    : ['error','disabled','connecting'].includes(stream.state) ? 'Finnhub IEX · Chờ kết nối'
    : 'Finnhub IEX · Chờ giao dịch mới';
  const liveBtc = bitcoinQuote?.live && recent(bitcoinQuote.time);
  const btcLabel = liveBtc ? 'Coinbase · BTC · Trực tiếp' : bitcoinQuote ? 'Coinbase · BTC · Giao dịch gần nhất' : 'Coinbase · BTC · Chờ báo giá';
  showStatusText('#quote-status',stamp(snapshotLabel,snapshotTime),'snapshot');
  showStatusText('#quote-stream',stamp(feedLabel,live ? feedTime : null),live ? 'realtime' : 'snapshot');
  showStatusText('#quote-bitcoin',stamp(btcLabel,bitcoinQuote?.time),liveBtc ? 'realtime' : 'snapshot');
}
function tapeLink(symbol, title, repeat) {
  return `<a data-quote="${esc(symbol)}" href="${stockLink(symbol)}"${repeat ? ' tabindex="-1"' : ''}><b>${esc(title)}</b><span class="tape-num"></span><span data-delta></span><small class="quote-venue" data-venue></small></a>`;
}
function paintQuotes() {
  const quoteLinks = (repeat) => tape.map(([symbol, title]) => {
    const proxy = PW.futuresProxy(symbol);
    if (!proxy) return tapeLink(symbol, title, repeat);
    return `<span class="tape-pair">${tapeLink(symbol, title, repeat).replace('<a ', '<a data-role="fut" ')}${tapeLink(proxy.etf, proxy.etf, repeat).replace('<a ', '<a class="futures-proxy" data-role="proxy" ')}</span>`;
  }).join('');
  $('#market-tape').innerHTML = `<div class="tape-sequence">${quoteLinks(false)}</div><div class="tape-sequence" aria-hidden="true" hidden>${quoteLinks(true)}</div>`;
  $('#market-cards').innerHTML = indices.map(([s,title]) => `<a class="market-card" data-quote="${s}" href="${stockLink(s)}"><span class="market-card-label">${esc(title)}</span><span class="market-price"></span><span class="market-card-bottom"></span></a>`).join('');
  let futHost = $('#futures-cards');
  if (!futHost) {
    futHost = document.createElement('div');
    futHost.id = 'futures-cards';
    futHost.className = 'futures-cards';
    futHost.setAttribute('aria-label', 'Hợp đồng tương lai và ETF real-time');
    $('#market-cards').after(futHost);
  }
  futHost.innerHTML = PW.futuresProxyList().map((p) =>
    `<article class="futures-card">` +
      `<a data-quote="${esc(p.fut)}" data-role="fut" href="${stockLink(p.fut)}"><span class="market-card-label">${esc(p.label)} · ${esc(p.name)}</span><span class="market-price"></span><span data-delta></span><small class="quote-venue" data-venue>${esc(PW.FUT_DELAY_LABEL)}</small></a>` +
      `<a class="futures-proxy" data-quote="${esc(p.etf)}" data-role="proxy" href="${stockLink(p.etf)}"><span class="market-card-label">${esc(p.etf)}</span><span class="market-price"></span><span data-delta></span><small class="quote-venue" data-venue></small></a>` +
    `</article>`
  ).join('');
  paintWatch();
  updateQuoteValues();
}
function startMarketTape() {
  const viewport = $('#market-tape');
  const [original, repeat] = viewport.children;
  const toggle = $('#tape-toggle');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const speed = 42;
  let enabled = !reducedMotion.matches;
  let hovering = false;
  let touching = false;
  let resumeTimer;
  let frame;
  let lastTime;
  let remainder = 0;
  let cycleWidth = 0;

  function tick(time) {
    if (lastTime !== undefined) {
      const distance = Math.min(time - lastTime, 48) * speed / 1000 + remainder;
      const whole = Math.floor(distance);
      remainder = distance - whole;
      if (whole) viewport.scrollLeft = (viewport.scrollLeft + whole) % cycleWidth;
    }
    lastTime = time;
    frame = requestAnimationFrame(tick);
  }

  function updateMotion() {
    const canMove = enabled && cycleWidth && !hovering && !touching &&
      !viewport.contains(document.activeElement) && !document.hidden;
    if (canMove && frame === undefined) frame = requestAnimationFrame(tick);
    if (!canMove && frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = lastTime = undefined;
      remainder = 0;
    }
  }

  function updateButton() {
    const label = enabled ? 'Tạm dừng bảng giá' : 'Chạy bảng giá';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.innerHTML = icon(enabled ? 'pause' : 'play');
    updateMotion();
  }

  function measure() {
    const width = original.offsetWidth;
    cycleWidth = width > viewport.clientWidth ? width : 0;
    repeat.hidden = !cycleWidth;
    toggle.disabled = !cycleWidth;
    updateMotion();
  }

  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    enabled = !enabled;
    updateButton();
  });
  viewport.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') { hovering = true; updateMotion(); }
  });
  viewport.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') { hovering = false; updateMotion(); }
  });
  viewport.addEventListener('touchstart', () => {
    clearTimeout(resumeTimer);
    touching = true;
    updateMotion();
  }, {passive: true});
  function endTouch() {
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => { touching = false; updateMotion(); }, 1000);
  }
  viewport.addEventListener('touchend', endTouch, {passive: true});
  viewport.addEventListener('touchcancel', endTouch, {passive: true});
  viewport.addEventListener('focusin', updateMotion);
  viewport.addEventListener('focusout', () => queueMicrotask(updateMotion));
  document.addEventListener('visibilitychange', updateMotion);
  reducedMotion.addEventListener('change', event => {
    enabled = !event.matches;
    updateButton();
  });
  const resize = new ResizeObserver(measure);
  resize.observe(viewport);
  resize.observe(original);
  measure();
  updateButton();
}
function paintWatch() {
  const symbols = watch().slice(0, 6);
  $('#watch-items').innerHTML = symbols.length ? symbols.map(s => `<a class="watch-row" data-quote="${esc(s)}" href="${stockLink(s)}"><div><b>${esc(s)}</b> <small class="quote-venue" data-venue></small></div><span class="watch-price"></span><span data-delta></span></a>`).join('') : '<p class="region-message">Danh sách trống. Thêm mã trong Watchlist.</p>';
}
function updateQuoteValues(items = document.querySelectorAll('[data-quote]')) {
  const now = Date.now();
  items.forEach(el => {
    const symbol = el.dataset.quote;
    const onTape = el.closest('#market-tape') !== null;
    const role = el.dataset.role;
    const quotes = onTape ? tapeQuotes : overviewQuotes;
    const meta = onTape ? tapeMeta : overviewMeta;
    const snapshot = PW.q(quotes,symbol);
    let entry, live = false, title, venueText;
    if (role === 'fut') {
      entry = snapshot;
      venueText = PW.FUT_DELAY_LABEL;
      title = stamp('CNBC · ' + PW.FUT_DELAY_LABEL, snapshot?.time);
    } else if (role === 'proxy') {
      const resolved = PW.proxyQuote(snapshot, marketTicks.get(symbol), now);
      entry = resolved;
      live = !!resolved.live;
      const venue = resolved.source || 'CNBC';
      venueText = onTape ? resolved.shortLabel : resolved.label;
      title = stamp(resolved.open ? venue + ' · ' + PW.PROXY_LIVE_LABEL : resolved.label, resolved.time);
    } else {
      const directBitcoin = symbol === bitcoin;
      const tick = marketTicks.get(symbol);
      const activeTick = stream.state === 'live' && stream.session === true && tick && recent(tick.t,now);
      live = directBitcoin ? bitcoinQuote?.live && recent(bitcoinQuote.time,now) : activeTick;
      const venue = directBitcoin ? 'Coinbase' : activeTick ? 'Finnhub IEX' : 'CNBC';
      entry = directBitcoin ? bitcoinQuote : activeTick
        ? {last:tick.p,changePct:snapshot?.prevClose > 0 ? (tick.p / snapshot.prevClose - 1)*100 : tick.pct}
        : snapshot;
      const delayed = !directBitcoin && !activeTick && !!entry && (meta.stale || entry.realTime === false || entry.realTime === 'false' ||
        (entry.realTime == null && meta.fresh === 'delayed'));
      const time = directBitcoin ? bitcoinQuote?.time : activeTick ? tick.t : snapshot?.time;
      const state = live ? 'Trực tiếp' : !entry ? 'Chưa tải được giá' : delayed ? meta.stale ? 'Bản lưu cũ' : 'Có độ trễ' : 'Báo giá gần nhất';
      title = stamp(venue+' · '+state,time);
      venueText = (activeTick ? 'IEX' : venue) + (delayed ? ' · '+(meta.stale ? 'Cũ' : 'Trễ') : '');
    }
    if (el.title !== title) el.title = title;
    const venueEl = el.querySelector('[data-venue]');
    if (venueEl) {
      if (venueEl.textContent !== venueText) venueEl.textContent = venueText;
      const flag = live ? '1' : '0';
      if (venueEl.dataset.live !== flag) venueEl.dataset.live = flag;
    }
    const price = el.querySelector('.tape-num, .watch-price, .market-price');
    const display = number(entry?.last, symbol === 'US10Y' || symbol === '.DXY' ? 3 : 2);
    const priceLabel = display + (symbol === 'US10Y' && display !== '—' ? '%' : '');
    if (price && price.textContent !== priceLabel) price.textContent = priceLabel;
    const change = el.querySelector('[data-delta], .market-card-bottom');
    if (change) {
      const markup = delta(entry?.changePct) + (change.classList.contains('market-card-bottom') ? range(entry) : '');
      if (change.lastMarkup !== markup) {
        change.innerHTML = markup;
        change.lastMarkup = markup;
      }
    }
  });
}
async function loadQuotes(symbols) {
  const response = await fetch('/api/quotes?symbols='+encodeURIComponent(symbols.join(',')),{signal:AbortSignal.timeout(12000)});
  if (!response.ok || response.status === 202) throw new Error('Chưa tải được giá CNBC');
  const data = await response.json();
  if (!data || data.loading || data.error || Array.isArray(data)) throw new Error('Báo giá CNBC chưa sẵn sàng');
  return {data,meta:{
    fresh:response.headers.get('X-PW-Fresh'),
    stale:response.headers.get('X-PW-Stale') === '1',
    time:response.headers.get('X-PW-Data-Time'),
  }};
}
async function refreshQuotes() {
  if (quoteLoading) return;
  quoteLoading = true;
  const watchSymbols = watch().slice(0, 12);
  const proxyEtfs = PW.PROXY_ETFS;
  const futSyms = PW.futuresProxyList().map((p) => p.fut);
  const tapeSymbols = [...new Set([...tape.map(([symbol]) => symbol).filter(symbol => symbol !== bitcoin), ...futSyms, ...proxyEtfs])];
  stocks = new Set([...watchSymbols,'NVDA','AAPL','TSLA', ...proxyEtfs]);
  for (const symbol of marketTicks.keys()) { if (!stocks.has(symbol)) marketTicks.delete(symbol); }
  PW.liveWatch([...stocks]);
  try {
    const [overview, ticker] = await Promise.allSettled([
      loadQuotes([...indices.map(([symbol]) => symbol), ...watchSymbols, ...futSyms, ...proxyEtfs]),
      loadQuotes(tapeSymbols),
    ]);
    if (overview.status === 'fulfilled') ({data:overviewQuotes,meta:overviewMeta} = overview.value);
    else overviewMeta = {...overviewMeta,pending:false,stale:true};
    if (ticker.status === 'fulfilled') ({data:tapeQuotes,meta:tapeMeta} = ticker.value);
    else tapeMeta.stale = true;
    updateQuoteValues();
    marketStatuses();
  } finally {
    quoteLoading = false;
  }
}

const meta = story => `<span class="story-meta"><b>${esc(story.source)}</b>${date(story.published) ? ' · ' + date(story.published) : ''}</span>`;
const brief = story => `<a class="brief" href="${esc(PW.articleLink(story))}">${meta(story)}<h3>${esc(story.title)}</h3></a>`;
async function feed(name, limit) {
  const stories = await PW.api('/api/news?feed=' + name + '&limit=' + limit);
  if (!Array.isArray(stories)) throw new Error('Nguồn tin chưa có dữ liệu.');
  return stories.filter(story => story?.title && link(story.link) !== '#');
}
function paintLead(items) {
  const lead = items[0];
  if (!lead) return;
  const rest = items.filter(story => story !== lead);
  const summary = simpleText(lead.summary);
  $('#lead-copy').innerHTML = `<p class="lead-source">${esc(lead.source || 'Tin tức thị trường')}</p><h3><a href="${esc(PW.articleLink(lead))}">${esc(lead.title)}</a></h3>${summary ? `<p class="lead-summary">${esc(summary)}</p>` : ''}<time class="lead-date" datetime="${esc(lead.published)}">${date(lead.published)}</time>`;
  $('#lead-briefs').innerHTML = rest.slice(0, 2).map(brief).join('');
}
async function loadLead() {
  try {
    const items = await feed('top', 4);
    if (items.length) { paintLead(items); return; }
  } catch {}
  if (!$('#lead-copy a')) $('#lead-copy').innerHTML = '<p class="lead-source">Tin tức thị trường</p><h3><a href="/news.html">Mở bảng tin thị trường</a></h3><p class="lead-summary">Chưa tải được tin mới nhất.</p>';
}
let currentFeed;
let categoryRequest = 0;
async function selectFeed(name) {
  const request = ++categoryRequest;
  const container = $('#category-news');
  const refresh = currentFeed === name && !!container.querySelector('a');
  currentFeed = name;
  $('#all-category-news').href = '/news.html?feed=' + name;
  document.querySelectorAll('.category-chip').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.feed === name)));
  container.setAttribute('aria-busy', 'true');
  if (!refresh) showStatus(container, 'Đang tải bài viết…');
  try {
    const items = await feed(name, 3);
    if (request !== categoryRequest) return;
    if (items.length) container.innerHTML = items.slice(0, 3).map(brief).join('');
    else showStatus(container, 'Chưa có bài viết cho chủ đề này.');
  } catch {
    if (!refresh && request === categoryRequest) showStatus(container, 'Chưa tải được bài viết. Chọn lại chủ đề để thử lại.');
  } finally {
    if (request === categoryRequest) container.removeAttribute('aria-busy');
  }
}

let squawk = [];
let speaking = false;
let speechRun = 0;
const listen = $('#listen');
function setSpeaking(state) {
  speaking = state;
  listen.setAttribute('aria-pressed', String(state));
  listen.innerHTML = icon(state ? 'stop' : 'volume') + '<span>' + (state ? 'Dừng' : 'Nghe') + '</span>';
}
async function loadSquawk() {
  const container = $('#squawk-items');
  try {
    const items = await feed('squawk', 5);
    squawk = items.slice(0, 5);
    if (!squawk.length) showStatus(container, 'Chưa có tin nóng mới.');
    else container.innerHTML = squawk.map(story => `<a class="squawk-story" href="${esc(PW.articleLink(story))}">${meta(story)}<p>${esc(story.title)}</p></a>`).join('');
    listen.disabled = !squawk.length || !('speechSynthesis' in window);
  } catch {
    if (!squawk.length) showStatus(container,'Tin nóng tạm thời không tải được.');
  }
}
listen.addEventListener('click', () => {
  const active = ++speechRun;
  speechSynthesis.cancel();
  if (speaking) { setSpeaking(false); return; }
  const headlines = squawk.map(story => story.title).join('. ');
  const utterance = new SpeechSynthesisUtterance(headlines);
  utterance.lang = I18N.loc();
  utterance.rate = 1;
  const message = $('#speech-message');
  message.hidden = true;
  utterance.onend = () => { if (active === speechRun) setSpeaking(false); };
  utterance.onerror = () => {
    if (active !== speechRun) return;
    setSpeaking(false);
    message.hidden = false;
  };
  setSpeaking(true);
  speechSynthesis.speak(utterance);
});
window.addEventListener('pagehide', () => { if (speaking) { speechRun++; speechSynthesis.cancel(); setSpeaking(false); } });

const embeds = [
  {button:'#heat-load',container:'#heat-widget',type:'stock-heatmap',height:430,name:'Bản đồ nhiệt TradingView',config:{exchanges:[],dataSource:'SPX500',grouping:'sector',blockSize:'market_cap_basic',blockColor:'change',hasTopBar:true,isZoomEnabled:true,hasSymbolTooltip:true}},
  {button:'#movers-load',container:'#movers-widget',type:'hotlists',height:380,name:'Cổ phiếu nổi bật TradingView',config:{exchange:'US',showChart:true,showSymbolLogo:true,largeChartUrl:''}}
];
embeds.forEach(item => {
  const container = $(item.container);
  const button = $(item.button);
  function showWidget() {
    container.classList.add('active');
    const dark = document.documentElement.dataset.theme === 'dark';
    const iframe = document.createElement('iframe');
    iframe.title = item.name;
    iframe.loading = 'lazy';
    iframe.referrerPolicy = 'no-referrer';
    iframe.height = item.height;
    iframe.src = 'https://www.tradingview-widget.com/embed-widget/' + item.type + '/?locale=en#' + encodeURIComponent(JSON.stringify({...item.config, colorTheme:dark ? 'dark' : 'light', width:'100%', height:'100%', locale:'en'}));
    container.replaceChildren(iframe);
  }
  button.addEventListener('click', showWidget);
  document.addEventListener('pw:theme', () => { if (container.classList.contains('active')) showWidget(); });
});

$('#research-items').innerHTML = groups.find(group => group.title === 'Nghiên cứu').links.map(([name,href]) => `<a class="research-row" href="${href}">${esc(name)}${icon('chevron-right')}</a>`).join('');
$('#news-filters').innerHTML = filters.map(([key,label]) => `<button type="button" class="category-chip" data-feed="${key}" aria-pressed="false">${label}</button>`).join('');
$('#news-filters').addEventListener('click', event => {
  const button = event.target.closest('[data-feed]');
  if (button) selectFeed(button.dataset.feed);
});
paintQuotes();
startMarketTape();
const bitcoinTape = document.querySelectorAll('[data-quote="' + bitcoin + '"]');
watchBitcoin(quote => {
  bitcoinQuote = quote;
  updateQuoteValues(bitcoinTape);
  marketStatuses();
});
let pendingPaint = false;
function scheduleQuotePaint() {
  if (pendingPaint) return;
  pendingPaint = true;
  requestAnimationFrame(() => {
    pendingPaint = false;
    updateQuoteValues();
    marketStatuses();
  });
}
PW.liveListen(payload => {
  if (payload.state) stream.state = payload.state;
  if (typeof payload.session === 'boolean') stream.session = payload.session;
  if (payload.enabled === false) stream.state = 'disabled';
  if (stream.state === 'live' && payload.items) {
    const sessionOn = stream.session === true;
    for (const [symbol,tick] of Object.entries(payload.items)) {
      const proxy = proxyEtfsHas(symbol);
      if (!stocks.has(symbol) || !tick || !tick.src || tick.src === 'rest' ||
          !Number.isFinite(tick.p) || tick.p <= 0 || !recent(tick.t) || tick.t < (marketTicks.get(symbol)?.t || 0)) continue;
      if (!proxy && (!sessionOn || tick.reg !== true)) continue;
      marketTicks.set(symbol,tick);
    }
  } else if (stream.state !== 'live') marketTicks.clear();
  scheduleQuotePaint();
});
refreshQuotes();
loadLead();
loadSquawk();
selectFeed(filters[0][0]);
I18N.onChange(() => { updateEditionDate(); loadLead(); loadSquawk(); selectFeed(currentFeed); });
setInterval(() => { if (!document.hidden) { scheduleQuotePaint(); refreshQuotes(); } }, 15000);
setInterval(() => { if (!document.hidden) loadSquawk(); }, 60000);
setInterval(() => { if (!document.hidden) { loadLead(); selectFeed(currentFeed); } }, 300000);
window.addEventListener('pageshow', event => {
  if (event.persisted) { paintWatch(); updateQuoteValues(); refreshQuotes(); }
});
window.addEventListener('storage', event => {
  if (event.key === 'pw.watchlist' || event.key === null) { paintWatch(); updateQuoteValues(); refreshQuotes(); }
});
