PW.init('more');
const $ = PW.$;
const dstr = (d) => d.toISOString().slice(0, 10);
let cur = new Date(); const w = cur.getDay(); if (w === 6) cur.setDate(cur.getDate() + 2); if (w === 0) cur.setDate(cur.getDate() + 1);
$('#e-date').value = dstr(cur);
async function load() {
  const d = $('#e-date').value; $('#e-tbl').innerHTML = '<tr><td class="pw-load">Đang tải…</td></tr>';
  try {
    let rows = await PW.api('/api/earnings?date=' + d); const wl = new Set(PW.watch.get());
    const cap = (s) => parseFloat(String(s || '').replace(/[$,]/g, '')) || 0;
    if ($('#e-wl').checked) rows = rows.filter((r) => wl.has(r.symbol));
    if ($('#e-big').checked) rows = rows.filter((r) => cap(r.mktCap) > 1e10);
    rows.sort((a, b) => cap(b.mktCap) - cap(a.mktCap));
    const t = { 'time-pre-market': 'Trước giờ mở', 'time-after-hours': 'Sau giờ đóng', 'time-not-supplied': '—' };
    $('#e-tbl').innerHTML = '<thead><tr><th>Mã</th><th>Công ty</th><th>Giờ</th><th>Vốn hoá</th><th>EPS dự báo</th><th>Số ước tính</th><th>EPS năm trước</th><th>Quý</th></tr></thead><tbody>' +
      rows.map((r) => `<tr style="${wl.has(r.symbol) ? 'background:var(--positive-bg)' : ''}"><td><a href="/stock.html?symbol=${r.symbol}">${r.symbol}</a></td><td class="l">${PW.esc(r.name)}</td><td>${t[r.time] || r.time}</td><td>${r.mktCap || '—'}</td><td>${r.epsForecast || '—'}</td><td>${r.estimates || '—'}</td><td>${r.lastYearEps || '—'}</td><td>${r.quarter || ''}</td></tr>`).join('') + '</tbody>' + (rows.length ? '' : '<tr><td class="pw-load">Không có dữ liệu</td></tr>');
  } catch (e) { $('#e-tbl').innerHTML = `<tr><td class="pw-err">${PW.esc(e.message)}</td></tr>`; }
}
const shift = (n) => { const d = new Date($('#e-date').value + 'T12:00:00'); d.setDate(d.getDate() + n); $('#e-date').value = dstr(d); load(); };
$('#e-prev').onclick = () => shift(-1); $('#e-next').onclick = () => shift(1);
['#e-date', '#e-wl', '#e-big'].forEach((s) => $(s).addEventListener('change', load));
function widgets() { PW.tv('econ', 'events', { countryFilter: 'us', importanceFilter: '-1,0,1', width: '100%', height: '100%' }); }
PW.rerender = widgets; widgets(); load();
