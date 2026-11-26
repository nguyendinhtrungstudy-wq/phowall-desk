PW.init('home');
const esc = PW.esc;
const IDX = ['.SPX', '.IXIC', '.DJI', '.RUT', '.VIX'];

function meta(it) { return `<div class="post-meta post-meta--card"><span class="post-meta-author">${esc(it.source)}</span><span class="post-meta-separator">•</span><time class="post-meta-date" datetime="${it.published}">${PW.ago(it.published)}</time></div>`; }
function thumb(it, cls) {
  const letter = esc((it.source || '?')[0]);
  return it.image ? `<div class="post-card-image ${cls}"><img src="${esc(it.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('no-img');this.remove()"></div>`
                  : `<div class="post-card-image ${cls} no-img" data-og="${esc(it.link)}">${letter}</div>`;
}
function gridCard(it) {
  return `<a href="${esc(it.link)}" target="_blank" rel="noopener" class="article-link post-grid-link"><article class="post-grid-item">${thumb(it, 'post-grid-image')}
    <h3 class="post-grid-title">${esc(it.title)}</h3><p class="post-grid-description">${esc(it.summary)}</p>${meta(it)}</article></a>`;
}
function renderHero(items) {
  if (!items || !items.length) {
    document.getElementById('hero').innerHTML = '<div class="pw-note">Chưa có tin để hiển thị.</div>';
    return;
  }
  const withImg = items.filter((i) => i.image);
  const first = withImg[0] || items[0];
  const rest = items.filter((i) => i !== first).slice(0, 2);
  document.getElementById('hero').innerHTML = `
    <a href="${esc(first.link)}" target="_blank" rel="noopener" class="article-link post-hero-cover-link"><article class="post-hero-cover">
      ${first.image ? `<div class="post-card-image post-card-image--contain post-hero-cover-image"><img class="post-card-image-backdrop" src="${esc(first.image)}" alt="" aria-hidden="true" referrerpolicy="no-referrer"><img src="${esc(first.image)}" alt="" referrerpolicy="no-referrer"></div>` : `<div class="post-card-image post-hero-cover-image no-img" style="min-height:300px" data-og="${esc(first.link)}">${esc(first.source)}</div>`}
      <div class="post-hero-cover-body"><h3 class="post-hero-cover-title">${esc(first.title)}</h3><p class="post-hero-cover-description">${esc(first.summary)}</p>
      <div class="post-meta post-meta--featured post-hero-cover-meta"><span class="post-meta-author">${esc(first.source)}</span><span class="post-meta-separator">•</span><time class="post-meta-date">${PW.ago(first.published)}</time></div></div></article></a>
    <div class="post-hero-ledger">${rest.map((it) => `<a href="${esc(it.link)}" target="_blank" rel="noopener" class="article-link post-hero-row-link"><article class="post-hero-row">
      <div class="post-hero-row-body"><h3 class="post-hero-row-title">${esc(it.title)}</h3><p class="post-hero-row-description">${esc(it.summary)}</p></div>${thumb(it, 'post-hero-row-thumb')}
      <div class="post-meta post-meta--card post-hero-row-meta"><span class="post-meta-author">${esc(it.source)}</span><span class="post-meta-separator">•</span><time class="post-meta-date">${PW.ago(it.published)}</time></div></article></a>`).join('')}</div>`;
}

async function loadNews() {
  try {
    const top = await PW.api('/api/news?feed=top&limit=30');
    if (!Array.isArray(top) || !top.length) {
      document.getElementById('hero').innerHTML = '<div class="pw-err">Không tải được tin (danh sách trống).</div>';
      return;
    }
    renderHero(top);
    const used = new Set([top[0].title]);
    const sections = [['markets', 'THỊ TRƯỜNG TRONG NGÀY'], ['investing', 'ĐẦU TƯ & TÀI CHÍNH'], ['tech', 'CÔNG NGHỆ'], ['marketwatch', 'MARKETWATCH']];
    const el = document.getElementById('cats');
    for (const [feed, title] of sections) {
      const items = (await PW.api('/api/news?feed=' + feed + '&limit=12')).filter((i) => !used.has(i.title)).slice(0, 3);
      items.forEach((i) => used.add(i.title));
      if (!items.length) continue;
      el.insertAdjacentHTML('beforeend', `<section class="category-section"><div class="section-header"><h2 class="section-title">${title}</h2><a href="/news.html?feed=${feed}" class="see-all-btn">XEM TẤT CẢ</a></div><div class="post-grid-frame"><div class="post-grid">${items.map(gridCard).join('')}</div></div></section>`);
    }
    PW.fillImages(document);
  } catch (e) { document.getElementById('hero').innerHTML = `<div class="pw-err">Không tải được tin: ${esc(e && e.message ? e.message : e)}</div>`; }
}

async function loadQuotes() {
  try {
    const wl = PW.watch.get().slice(0, 12);
    const m = await PW.quoteMap([...IDX, ...wl]);
    document.getElementById('idx-strip').innerHTML = IDX.map((s) => {
      const q = m[s]; if (!q) return '';
      return `<a class="idx-card" href="/stock.html?symbol=${encodeURIComponent(s === '.SPX' ? 'SPY' : s === '.IXIC' ? 'QQQ' : s === '.DJI' ? 'DIA' : s === '.RUT' ? 'IWM' : 'VXX')}"><div class="nm">${PW.label(s)}</div><div class="px">${PW.n(q.last)}</div><div class="ch ${PW.cls(q.change)}">${q.change > 0 ? '+' : ''}${PW.n(q.change)} (${PW.pct(q.changePct)})</div></a>`;
    }).join('');
    document.getElementById('wl-mini').innerHTML = wl.map((s) => {
      const q = PW.q(m, s); if (!q) return `<tr><td><a href="/stock.html?symbol=${s}">${s}</a></td><td colspan="2">—</td></tr>`;
      return `<tr><td><a href="/stock.html?symbol=${s}">${s}</a></td><td data-lv="${s}" data-lf="last" data-pc="${q.prevClose ?? ''}">${PW.n(q.last)}</td><td class="${PW.cls(q.changePct)}" data-lv="${s}" data-lf="pct">${PW.pct(q.changePct)}</td></tr>`;
    }).join('');
    PW.liveWatch(wl);
  } catch (e) { document.getElementById('idx-strip').innerHTML = `<div class="pw-err">Lỗi giá: ${esc(e.message)}</div>`; }
}

let sqTitles = [];
async function loadSquawk() {
  try {
    const items = await PW.api('/api/news?feed=squawk&limit=40');
    if (!Array.isArray(items) || !items.length) { document.getElementById('squawk').innerHTML = '<li class="pw-note">Chưa có tin nóng.</li>'; return; }
    sqTitles = items.map((i) => i.title);
    document.getElementById('squawk').innerHTML = items.map((i) => `<li><time>${PW.ago(i.published)} · ${esc(i.source)}</time><a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a></li>`).join('');
  } catch (e) { document.getElementById('squawk').innerHTML = `<li class="pw-err">${esc(e.message)}</li>`; }
}
let speaking = false;
document.getElementById('sq-audio').addEventListener('click', (e) => {
  if (!('speechSynthesis' in window)) return alert('Trình duyệt không hỗ trợ đọc to');
  if (speaking) { speechSynthesis.cancel(); speaking = false; e.target.textContent = '🔊 Nghe'; return; }
  speaking = true; e.target.textContent = '⏹ Dừng';
  sqTitles.slice(0, 10).forEach((t, i, a) => { const u = new SpeechSynthesisUtterance(t); u.lang = 'en-US'; u.rate = 1.05; if (i === a.length - 1) u.onend = () => { speaking = false; e.target.textContent = '🔊 Nghe'; }; speechSynthesis.speak(u); });
});

function widgets() {
  const symbols = [['FOREXCOM:SPXUSD', 'S&P 500'], ['NASDAQ:NDX', 'Nasdaq 100'], ['FOREXCOM:DJI', 'Dow 30'], ['CBOE:VIX', 'VIX'], ['TVC:US10Y', 'US 10Y'], ['TVC:DXY', 'DXY'], ['OANDA:XAUUSD', 'Gold'], ['TVC:USOIL', 'Oil'], ['BITSTAMP:BTCUSD', 'Bitcoin'], ['NASDAQ:NVDA', 'NVDA'], ['NASDAQ:AAPL', 'AAPL'], ['NASDAQ:TSLA', 'TSLA']].map(([proName, description]) => ({ proName, title: description }));
  PW.tv('ticker_tape_widget', 'ticker-tape', { symbols, showSymbolLogo: true, displayMode: 'adaptive', height: 60 }, '60px');
  PW.tv('heatmap', 'stock-heatmap', { exchanges: [], dataSource: 'SPX500', grouping: 'sector', blockSize: 'market_cap_basic', blockColor: 'change', hasTopBar: true, isDataSetEnabled: false, isZoomEnabled: true, hasSymbolTooltip: true });
  PW.tv('movers', 'hotlists', { exchange: 'US', showChart: true, showSymbolLogo: true, largeChartUrl: '' });
}
PW.rerender = widgets;
widgets(); loadNews(); loadQuotes(); loadSquawk();
PW.liveStrip(document.getElementById('live-strip'), ['SPY', 'QQQ', 'DIA', 'IWM', 'NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA']);
setInterval(loadQuotes, 15000); setInterval(loadSquawk, 60000); setInterval(loadNews, 300000);
