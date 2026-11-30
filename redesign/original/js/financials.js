PW.init('more');
const $ = PW.$;
const p = new URLSearchParams(location.search); if (p.get('symbol')) $('#fi-sym').value = p.get('symbol').toUpperCase();
let d = null;
const B = (v) => (v == null ? null : v / 1e9);
function draw() {
  if (!d) return; const r = d.rows, L = r.map((x) => x.year);
  const money = (v) => '$' + (+v.toFixed(1)) + 'B';
  Charts.bars($('#fi-c1'), L, [{ name: 'Doanh thu', values: r.map((x) => B(x.revenue)), color: '#2563eb' }, { name: 'LN ròng', values: r.map((x) => B(x.netIncome)), color: '#10b981' }], { fmt: money, rotate: true });
  Charts.bars($('#fi-c2'), L, [{ name: 'Biên gộp', values: r.map((x) => x.grossMargin), color: '#7c3aed' }, { name: 'Biên HĐ', values: r.map((x) => x.operatingMargin), color: '#d97706' }, { name: 'Biên ròng', values: r.map((x) => x.netMargin), color: '#10b981' }], { fmt: (v) => v.toFixed(0) + '%', rotate: true });
  Charts.bars($('#fi-c3'), L, [{ name: 'Dòng tiền HĐ', values: r.map((x) => B(x.operatingCashFlow)), color: '#0891b2' }, { name: 'FCF', values: r.map((x) => B(x.freeCashFlow)), color: '#16a34a' }], { fmt: money, rotate: true });
  Charts.bars($('#fi-c4'), L, [{ name: 'EPS', values: r.map((x) => x.epsDiluted), color: (v) => (v >= 0 ? '#10b981' : '#dc2626') }], { fmt: (v) => '$' + v.toFixed(2), rotate: true });
  const f = (v) => (v == null ? '—' : PW.big(v).replace('$', '$'));
  $('#fi-tbl').innerHTML = '<thead><tr><th>Năm TC</th><th>Doanh thu</th><th>LN gộp</th><th>LN hoạt động</th><th>LN ròng</th><th>EPS</th><th>CFO</th><th>FCF</th><th>Tổng TS</th><th>Nợ</th><th>Vốn CSH</th><th>Tiền mặt</th></tr></thead><tbody>' +
    [...r].reverse().map((x) => `<tr><td>${x.year} <span class="pw-note">${x.end || ''}</span></td><td>${f(x.revenue)}</td><td>${f(x.grossProfit)}</td><td>${f(x.operatingIncome)}</td><td class="${PW.cls(x.netIncome)}">${f(x.netIncome)}</td><td>${x.epsDiluted == null ? '—' : x.epsDiluted.toFixed(2)}</td><td>${f(x.operatingCashFlow)}</td><td>${f(x.freeCashFlow)}</td><td>${f(x.assets)}</td><td>${f(x.liabilities)}</td><td>${f(x.equity)}</td><td>${f(x.cash)}</td></tr>`).join('') + '</tbody>';
}
async function go() {
  const s = $('#fi-sym').value.trim().toUpperCase(); $('#fi-meta').textContent = 'Đang đọc SEC EDGAR…';
  try { d = await PW.api('/api/financials?symbol=' + s); $('#fi-meta').textContent = d.name + ' · ' + d.source; draw(); } catch (e) { $('#fi-meta').textContent = 'Lỗi: ' + e.message; }
}
$('#fi-go').onclick = go; $('#fi-sym').addEventListener('keydown', (e) => e.key === 'Enter' && go());
window.addEventListener('resize', draw); PW.rerender = draw; go();
