PW.init('more');
const rows = [['Chỉ số', null], ['.SPX', 'S&P 500'], ['.NDX', 'Nasdaq 100'], ['.IXIC', 'Nasdaq Composite'], ['.DJI', 'Dow Jones'], ['.RUT', 'Russell 2000'], ['.VIX', 'VIX'],
  ['Futures (CME · trễ ~10 phút)', null], ['FUT:ES', 'S&P 500 Futures (ES)'], ['FUT:NQ', 'Nasdaq 100 Futures (NQ)'], ['FUT:YM', 'Dow Futures (YM)'], ['FUT:RTY', 'Russell 2000 Futures (RTY)'],
  ['Lợi suất & USD', null], ['US2Y', 'US 2Y'], ['US10Y', 'US 10Y'], ['US30Y', 'US 30Y'], ['.DXY', 'Dollar Index'],
  ['Hàng hoá & Crypto', null], ['@GC.1', 'Vàng'], ['@SI.1', 'Bạc'], ['@CL.1', 'Dầu WTI'], ['@NG.1', 'Khí tự nhiên'], ['BTC.CM=', 'Bitcoin']];
const SECT = ['XLK', 'XLC', 'XLY', 'XLF', 'XLV', 'XLI', 'XLP', 'XLE', 'XLU', 'XLB', 'XLRE', 'SMH', 'SPY', 'QQQ', 'IWM', 'DIA'];
const trow = (label, q, link) => !q ? `<tr><td>${label}</td><td colspan="6" class="pw-err" style="text-align:left;padding:9px 10px">Không có dữ liệu từ nguồn (không hiển thị số cũ)</td></tr>` :
  (((lv) => `<tr><td>${link ? `<a href="/stock.html?symbol=${link}">${label}</a>` : label} <span class="pw-note">${q.symbol && q.symbol.startsWith('FUT:') && q.time ? 'dữ liệu lúc ' + new Date(q.time).toLocaleTimeString('vi-VN', {hour:'2-digit',minute:'2-digit'}) : PW.esc(q.name || '')}</span></td><td${lv ? ` data-lv="${link}" data-lf="last" data-pc="${q.prevClose ?? ''}"` : ''}>${PW.n(q.last, q.last < 20 ? 3 : 2)}</td><td class="${PW.cls(q.change)}"${lv ? ` data-lv="${link}" data-lf="chg"` : ''}>${q.change > 0 ? '+' : ''}${PW.n(q.change, 2)}</td><td class="${PW.cls(q.changePct)}"${lv ? ` data-lv="${link}" data-lf="pct"` : ''}>${PW.pct(q.changePct)}</td><td>${PW.n(q.low)} – ${PW.n(q.high)}</td><td>${PW.n(q.yrLow)} – ${PW.n(q.yrHigh)}</td><td>${q.volume || '—'}</td></tr>`)(!!link && q.symbol === link && /^[A-Z]{1,5}$/.test(link)));
const head = '<thead><tr><th>Tài sản</th><th>Giá</th><th>+/-</th><th>%</th><th>Biên độ ngày</th><th>52 tuần</th><th>KL</th></tr></thead>';
async function load() {
  try {
    const m = await PW.quoteMap([...rows.filter((r) => r[1]).map((r) => r[0]), ...SECT]);
    document.getElementById('mk-tbl').innerHTML = head + '<tbody>' + rows.map(([s, l]) => l == null ? `<tr><td colspan="7" class="l" style="background:var(--surface-2);font-weight:600;font-size:12px;letter-spacing:.08em;text-transform:uppercase">${s}</td></tr>` : trow(l, m[s])).join('') + '</tbody>';
    const sorted = SECT.map((s) => PW.q(m, s)).filter(Boolean);
    document.getElementById('sec-tbl').innerHTML = head + '<tbody>' + sorted.sort((a, b) => b.changePct - a.changePct).map((q) => trow(q.symbol, q, q.symbol)).join('') + '</tbody>';
    PW.liveWatch(SECT);
    document.getElementById('mk-time').textContent = '· cập nhật ' + new Date().toLocaleTimeString('vi-VN');
  } catch (e) { document.getElementById('mk-tbl').innerHTML = `<tr><td class="pw-err">${PW.esc(e.message)}</td></tr>`; }
}
function widgets() {
  PW.tv('heatmap', 'stock-heatmap', { dataSource: 'SPX500', grouping: 'sector', blockSize: 'market_cap_basic', blockColor: 'change', hasTopBar: true, isZoomEnabled: true, hasSymbolTooltip: true });
  PW.tv('movers', 'hotlists', { exchange: 'US', showChart: true, showSymbolLogo: true });
  PW.tv('mkchart', 'advanced-chart', { symbol: 'AMEX:SPY', interval: 'D', timezone: 'America/New_York', style: '1', allow_symbol_change: true, hide_side_toolbar: false, calendar: false, support_host: 'https://www.tradingview.com' });
  PW.tv('screener', 'screener', { market: 'america', showToolbar: true, defaultColumn: 'overview', defaultScreen: 'most_capitalized', screener_type: 'stock' });
}
PW.rerender = widgets; widgets(); load(); setInterval(load, 15000);
