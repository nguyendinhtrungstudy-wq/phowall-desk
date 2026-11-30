PW.init('more');
const $ = PW.$;
let data = null;
$('#r-syms').value = 'XLK,XLF,XLE,XLV,XLY,XLP,XLI,XLB,XLU,XLRE,XLC';
function draw() {
  if (!data) return; Charts.rrg($('#r-cv'), data.series, { height: Math.min(640, Math.max(420, innerWidth * 0.5)) });
  const quad = (p) => (p.x >= 100 ? (p.y >= 100 ? 'Leading' : 'Weakening') : p.y >= 100 ? 'Improving' : 'Lagging');
  $('#r-tbl').innerHTML = '<thead><tr><th>Mã</th><th class="l">Tên</th><th>RS-Ratio</th><th>RS-Momentum</th><th>Góc phần tư</th></tr></thead><tbody>' + data.series.map((s) => { const l = s.points[s.points.length - 1]; return `<tr><td><a href="/stock.html?symbol=${s.symbol}">${s.symbol}</a></td><td class="l">${PW.esc(s.name)}</td><td>${PW.n(l.x)}</td><td>${PW.n(l.y)}</td><td><span class="pw-pill ${quad(l) === 'Leading' ? 'pos' : quad(l) === 'Lagging' ? 'neg' : ''}">${quad(l)}</span></td></tr>`; }).join('') + '</tbody>';
  $('#r-note').textContent = 'Đuôi = 6 tuần gần nhất; chấm lớn = tuần mới nhất (' + data.series[0]?.points.slice(-1)[0].d + ').';
}
async function go() {
  $('#r-note').textContent = 'Đang tải lịch sử giá…';
  try { data = await PW.api('/api/rrg?symbols=' + encodeURIComponent($('#r-syms').value.replace(/\s/g, '')) + '&bench=' + $('#r-bench').value.trim()); draw(); } catch (e) { $('#r-note').textContent = 'Lỗi: ' + e.message; }
}
$('#r-go').onclick = go; window.addEventListener('resize', draw); PW.rerender = draw; go();
