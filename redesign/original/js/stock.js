PW.init('more');
const $ = PW.$, esc = PW.esc;
const sym = (new URLSearchParams(location.search).get('symbol') || 'NVDA').toUpperCase();
document.title = sym + ' – Phố Wall Desk';
$('#st-gex').href = '/gex.html?symbol=' + sym; $('#st-fin').href = '/financials.html?symbol=' + sym;
const w = $('#st-watch'); const wstate = () => (w.textContent = PW.watch.has(sym) ? '★ Đã trong watchlist (bấm để bỏ)' : '☆ Thêm vào watchlist');
w.onclick = () => { PW.watch.has(sym) ? PW.watch.remove(sym) : PW.watch.add(sym); wstate(); }; wstate();
const kv = (a) => '<table class="pw-tbl">' + a.map(([k, v]) => `<tr><td class="l" style="color:var(--text-secondary)">${k}</td><td>${v ?? '—'}</td></tr>`).join('') + '</table>';
async function quote() {
  try {
    const m = await PW.quoteMap([sym]); const q = PW.q(m, sym); if (!q) throw new Error('Không tìm thấy mã ' + sym);
    $('#st-title').textContent = sym + ' · ' + (q.name || '');
    if (!TVX && tvEx(q.exchange)) { TVX = tvEx(q.exchange); widgets(); } $('#st-eyebrow').textContent = (q.exchange || '') + ' · ' + (q.type || '');
    $('#st-price').innerHTML = `<b style="font-size:30px" data-lv="${sym}" data-lf="last" data-pc="${q.prevClose ?? ''}">${PW.n(q.last)}</b><span class="${PW.cls(q.change)}"><span data-lv="${sym}" data-lf="chg">${q.change > 0 ? '+' : ''}${PW.n(q.change)}</span> (<span data-lv="${sym}" data-lf="pct">${PW.pct(q.changePct)}</span>)</span>` + (q.ext ? `<span class="pw-note">${q.ext.type === 'PRE_MKT' ? 'Pre-market' : 'After-hours'}: ${PW.n(q.ext.last)} <span class="${PW.cls(q.ext.change)}">(${PW.pct(q.ext.changePct)})</span></span>` : '');
    $('#st-stats').innerHTML = kv([['Mở cửa', PW.n(q.open)], ['Cao / Thấp ngày', PW.n(q.high) + ' / ' + PW.n(q.low)], ['Đóng cửa trước', PW.n(q.prevClose)], ['52 tuần', PW.n(q.yrLow) + ' – ' + PW.n(q.yrHigh)], ['Khối lượng', q.volume], ['KL TB 10 ngày', q.avgVol10d], ['Vốn hoá', q.mktCap], ['P/E (TTM)', PW.n(q.pe, 1)], ['P/E dự phóng', PW.n(q.fwdPe, 1)], ['EPS (TTM)', PW.n(q.eps)], ['Beta', PW.n(q.beta)], ['Cổ tức', q.divYield], ['Doanh thu TTM', q.revTTM], ['Biên LN ròng', q.netMargin], ['ROE', q.roe], ['Báo cáo kế tiếp', q.nextEarnings]]);
    PW.liveWatch([sym]);
  } catch (e) { $('#st-title').textContent = sym; $('#st-price').innerHTML = `<span class="pw-err">${esc(e.message)}</span>`; }
}
async function tech() {
  try {
    const t = await PW.api('/api/technicals?symbol=' + sym);
    $('#st-tech').innerHTML = `<div style="font-size:22px;font-weight:600" class="${t.verdict === 'Bullish' ? 'up' : t.verdict === 'Bearish' ? 'down' : ''}">${t.verdict === 'Bullish' ? 'Xu hướng tăng' : t.verdict === 'Bearish' ? 'Xu hướng giảm' : 'Trung lập'} <span class="pw-note">(điểm ${t.score}/3)</span></div>` +
      kv([['SMA 20 / 50 / 200', [t.sma20, t.sma50, t.sma200].map((v) => PW.n(v)).join(' / ')], ['RSI 14', PW.n(t.rsi14, 0)], ['Lợi suất 1T / 3T / 6T / 1N', [t.ret1m, t.ret3m, t.ret6m, t.ret1y].map((v) => PW.pct(v, 1)).join(' / ')]]) +
      '<ul style="margin:10px 0 0;padding-left:18px;color:var(--text-secondary);font-size:13.5px;line-height:1.6">' + t.notes.map((n) => `<li>${esc(n)}</li>`).join('') + '</ul><div class="pw-note">Bộ quy tắc đơn giản dựa trên đường trung bình và RSI – công cụ tham khảo, không phải tư vấn đầu tư và không dùng AI.</div>';
  } catch (e) { $('#st-tech').innerHTML = `<div class="pw-note">Không có đủ dữ liệu lịch sử (${esc(e.message)})</div>`; }
}
async function news() {
  try {
    const it = await PW.api('/api/news?symbol=' + sym + '&limit=15');
    $('#st-news').innerHTML = it.map((i) => `<a href="${esc(PW.articleLink(i))}"><div class="th no-img">${esc((i.source || '?')[0])}</div><div><h3>${esc(i.title)}</h3><div class="mt">${esc(i.source)} · ${PW.ago(i.published)}</div></div></a>`).join('') || '<div class="pw-load">Không có tin</div>';
  } catch (e) { $('#st-news').innerHTML = `<div class="pw-err">${esc(e.message)}</div>`; }
}
let TVX = '';
const tvEx = (e) => ({ 'NASDAQ': 'NASDAQ', 'NYSE': 'NYSE', 'NYSE ARCA': 'AMEX', 'NYSEARCA': 'AMEX', 'ARCA': 'AMEX', 'AMEX': 'AMEX', 'NYSE AMERICAN': 'AMEX', 'BATS': 'AMEX' }[(e || '').toUpperCase()] || '');
let rt = null, tab = 'rt', rtTheme = '';
function rtMount() {
  if (rt) { rt.destroy(); rt = null; }
  const el = document.getElementById('st-rt');
  if (!window.LightweightCharts || !PW.RTChart) { el.innerHTML = '<div class="pw-err">Không tải được biểu đồ Finnhub. Bạn có thể mở TradingView.</div>'; return; }
  rt = new PW.RTChart(el, { symbol: sym, tf: '5m', showSymbol: false, showTf: true });
}
function setTab(t) {
  tab = t; document.getElementById('st-tab-rt').classList.toggle('is-on', t === 'rt'); document.getElementById('st-tab-tv').classList.toggle('is-on', t === 'tv');
  document.getElementById('st-rt').hidden = t !== 'rt'; document.getElementById('st-tvwrap').hidden = t !== 'tv';
  if (t === 'tv') widgets(); else if (!rt) rtMount();
}
document.getElementById('st-tab-rt').onclick = () => setTab('rt');
document.getElementById('st-tab-tv').onclick = () => setTab('tv');
function widgets() {
  const special = PW.tvSafe ? PW.tvSafe(sym) : undefined;
  const note = '<div class="pw-note" style="padding:14px">Widget TradingView miễn phí không hỗ trợ mã này (hiện dấu lỗi). Giá ở trên lấy từ CNBC, dữ liệu thật.</div>';
  const skipFund = special !== undefined; // indices, yields, futures, commodities
  const description = $('#st-tv-symbol');
  description.hidden = special == null;
  if (special) description.textContent = 'Mã trên biểu đồ TradingView · ' + special + '. Báo giá đầu trang dùng mã ' + sym + ' từ nguồn riêng.';
  if (special === null) {
    ['st-chart', 'st-profile', 'st-fundamental'].forEach((id) => { const e = document.getElementById(id); if (e) e.innerHTML = note; });
    if (tab === 'rt') { const dk = document.documentElement.dataset.theme; if (!rt || rtTheme !== dk) { rtTheme = dk; rtMount(); } }
    return;
  }
  const tvs = special || ((TVX ? TVX + ':' : '') + sym);
  if (tab === 'rt') {
    const dk = document.documentElement.dataset.theme;
    if (!rt || rtTheme !== dk) { rtTheme = dk; rtMount(); }
    if (skipFund) { ['st-profile', 'st-fundamental'].forEach((id) => { const e = document.getElementById(id); if (e) e.innerHTML = note; }); }
    else { PW.tv('st-profile', 'symbol-profile', { symbol: tvs, width: '100%', height: '100%' }); PW.tv('st-fundamental', 'financials', { symbol: tvs, displayMode: 'regular', width: '100%', height: '100%' }); }
    return;
  }
  PW.tv('st-chart', 'advanced-chart', { symbol: tvs, interval: 'D', timezone: 'America/New_York', style: '1', allow_symbol_change: true, studies: ['STD;SMA'], support_host: 'https://www.tradingview.com' });
  if (skipFund) { ['st-profile', 'st-fundamental'].forEach((id) => { const e = document.getElementById(id); if (e) e.innerHTML = note; }); }
  else {
    PW.tv('st-profile', 'symbol-profile', { symbol: tvs, width: '100%', height: '100%' });
    PW.tv('st-fundamental', 'financials', { symbol: tvs, displayMode: 'regular', width: '100%', height: '100%' });
  }
}
PW.rerender = widgets; widgets(); quote(); tech(); news(); setInterval(quote, 10000);
I18N.onChange(() => { news(); tech(); });
