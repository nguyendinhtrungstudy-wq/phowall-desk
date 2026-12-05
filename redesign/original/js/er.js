PW.init('er');
const $ = PW.$, esc = PW.esc;
const dstr = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 10); };
const monday = (d) => { const x = new Date(d); const w = x.getDay(); x.setDate(x.getDate() + (w === 0 ? -6 : 1 - w)); x.setHours(12, 0, 0, 0); return x; };
let mon = monday(new Date()), day = null; const cache = {};
const cap = (s) => parseFloat(String(s || '').replace(/[$,]/g, '')) || 0;
const DN = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6'];
function days() { return [0, 1, 2, 3, 4].map((i) => { const d = new Date(mon); d.setDate(d.getDate() + i); return d; }); }
function tabs() {
  const ds = days(); const today = dstr(new Date());
  if (!day || !ds.some((d) => dstr(d) === day)) day = ds.some((d) => dstr(d) === today) ? today : dstr(ds[0]);
  $('#er-days').innerHTML = ds.map((d, i) => `<button class="pw-tab ${dstr(d) === day ? 'active' : ''}" data-d="${dstr(d)}">${DN[i]} ${window.I18N?.lang === 'en' ? (d.getMonth() + 1) + '/' + d.getDate() : d.getDate() + '/' + (d.getMonth() + 1)}${cache[dstr(d)] ? ` (${cache[dstr(d)].length})` : ''}</button>`).join('');
  PW.$$('#er-days button').forEach((b) => b.onclick = () => { day = b.dataset.d; tabs(); load(); });
}
async function load() {
  $('#er-tbl').innerHTML = '<tr><td class="pw-load">Đang tải…</td></tr>';
  try {
    const rows0 = cache[day] || (cache[day] = await PW.api('/api/earnings?date=' + day));
    PW.paintBadges('/api/earnings'); tabs();
    let rows = rows0.slice(); const wl = new Set(PW.watch.get()); const f = $('#er-filter').value.trim().toLowerCase();
    if ($('#er-mine').checked) rows = rows.filter((r) => wl.has(r.symbol));
    if ($('#er-big').checked) rows = rows.filter((r) => cap(r.mktCap) >= 1e10);
    if (f) rows = rows.filter((r) => r.symbol.toLowerCase().includes(f) || (r.name || '').toLowerCase().includes(f));
    rows.sort((a, b) => cap(b.mktCap) - cap(a.mktCap));
    const t = { 'time-pre-market': 'Trước giờ mở', 'time-after-hours': 'Sau giờ đóng', 'time-not-supplied': 'Chưa rõ giờ' };
    $('#er-tbl').innerHTML = '<thead><tr><th>Mã</th><th>Công ty</th><th>Giờ</th><th>Vốn hoá</th><th>EPS dự báo</th><th>Số ước tính</th><th>EPS năm trước</th><th>Quý</th><th></th></tr></thead><tbody>' +
      rows.map((r) => `<tr style="${wl.has(r.symbol) ? 'background:var(--positive-bg)' : ''}"><td><a href="/stock.html?symbol=${r.symbol}">${r.symbol}</a></td><td class="l">${esc(r.name)}</td><td>${t[r.time] || r.time}</td><td>${r.mktCap || '—'}</td><td>${r.epsForecast || '—'}</td><td>${r.estimates || '—'}</td><td>${r.lastYearEps || '—'}</td><td>${r.quarter || ''}</td><td><a href="/er-analysis.html?symbol=${r.symbol}">Phân tích →</a></td></tr>`).join('') + '</tbody>' +
      (rows.length ? '' : '<tr><td class="pw-load">Không có công ty nào khớp bộ lọc (' + rows0.length + ' công ty trong ngày)</td></tr>');
  } catch (e) { $('#er-tbl').innerHTML = `<tr><td class="pw-err">${esc(e.message)}</td></tr>`; }
}
$('#er-prev').onclick = () => { mon.setDate(mon.getDate() - 7); day = null; tabs(); load(); };
$('#er-next').onclick = () => { mon.setDate(mon.getDate() + 7); day = null; tabs(); load(); };
$('#er-today').onclick = () => { mon = monday(new Date()); day = null; tabs(); load(); };
['#er-big', '#er-mine'].forEach((s) => $(s).onchange = load); $('#er-filter').oninput = load;
tabs(); load();
I18N.onChange(() => tabs());
