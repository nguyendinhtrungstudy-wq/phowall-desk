PW.init('screener');
const $ = PW.$, esc = PW.esc;
let all = [], rows = [], sort = { k: 'mc', d: -1 }, page = 0; const PS = 50;
const F = { q: '', sec: '', ind: '', pmin: '', pmax: '', mmin: '', mmax: '', cmin: '', cmax: '', vmin: '', ctry: 'United States' };
const PRESETS = {
  'Tăng mạnh (vốn hoá > 2 tỷ)': { mmin: 2, cmin: 3, sort: ['cp', -1] }, 'Giảm mạnh (vốn hoá > 2 tỷ)': { mmin: 2, cmax: -3, sort: ['cp', 1] },
  'Sôi động nhất (KL)': { sort: ['v', -1] }, 'Mega cap (> 200 tỷ)': { mmin: 200, sort: ['mc', -1] }, 'Giá < 5$ & KL > 1M': { pmax: 5, vmin: 1000000, sort: ['v', -1] }, 'Đặt lại': {} };
const NUM = (v) => (v === '' ? null : +v);
function build(secs) {
  const inp = (k, ph, w = 90) => `<input class="pw-in" data-k="${k}" placeholder="${ph}" style="width:${w}px" value="${esc(F[k])}">`;
  $('#sc-form').innerHTML = `<div class="pw-row">${inp('q', 'Mã / tên', 150)}
    <select class="pw-in" data-k="sec"><option value="">Mọi ngành</option>${secs.map((s) => `<option ${F.sec === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
    ${inp('ind', 'Nhóm ngành chứa…', 160)}
    <select class="pw-in" data-k="ctry"><option value="">Mọi quốc gia</option><option ${F.ctry ? 'selected' : ''}>United States</option></select></div>
    <div class="pw-row"><span class="pw-note">Giá $</span>${inp('pmin', 'từ')}${inp('pmax', 'đến')} <span class="pw-note">Vốn hoá (tỷ $)</span>${inp('mmin', 'từ')}${inp('mmax', 'đến')} <span class="pw-note">% hôm nay</span>${inp('cmin', 'từ')}${inp('cmax', 'đến')} <span class="pw-note">KL tối thiểu</span>${inp('vmin', 'cổ phiếu', 110)}</div>`;
  PW.$$('#sc-form [data-k]').forEach((el) => el.oninput = el.onchange = () => { F[el.dataset.k] = el.value; page = 0; apply(); });
}
function apply() {
  const q = F.q.trim().toLowerCase(), ind = F.ind.trim().toLowerCase();
  rows = all.filter((r) => (!q || r.s.toLowerCase().includes(q) || (r.n || '').toLowerCase().includes(q)) && (!F.sec || r.sec === F.sec) && (!ind || (r.ind || '').toLowerCase().includes(ind)) && (!F.ctry || r.ctry === F.ctry) &&
    (NUM(F.pmin) == null || r.p >= +F.pmin) && (NUM(F.pmax) == null || r.p <= +F.pmax) && (NUM(F.mmin) == null || (r.mc || 0) >= +F.mmin * 1e9) && (NUM(F.mmax) == null || (r.mc || 0) <= +F.mmax * 1e9) &&
    (NUM(F.cmin) == null || r.cp >= +F.cmin) && (NUM(F.cmax) == null || r.cp <= +F.cmax) && (NUM(F.vmin) == null || (r.v || 0) >= +F.vmin));
  rows.sort((a, b) => ((a[sort.k] ?? -Infinity) > (b[sort.k] ?? -Infinity) ? 1 : -1) * sort.d * (typeof a[sort.k] === 'string' ? 1 : 1));
  draw();
}
function draw() {
  const pages = Math.max(1, Math.ceil(rows.length / PS)); page = Math.min(page, pages - 1);
  const cols = [['s', 'Mã'], ['n', 'Công ty'], ['p', 'Giá'], ['c', '+/-'], ['cp', '%'], ['v', 'Khối lượng'], ['mc', 'Vốn hoá'], ['sec', 'Ngành'], ['ind', 'Nhóm ngành']];
  $('#sc-tbl').innerHTML = '<thead><tr>' + cols.map(([k, l]) => `<th class="${['s', 'n', 'sec', 'ind'].includes(k) ? 'l' : ''}" data-s="${k}" style="cursor:pointer">${l}${sort.k === k ? (sort.d > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '<th></th></tr></thead><tbody>' +
    rows.slice(page * PS, page * PS + PS).map((r) => `<tr><td><a href="/stock.html?symbol=${r.s}">${r.s}</a></td><td class="l"><span class="nm">${esc(r.n)}</span></td><td>${PW.n(r.p)}</td><td class="${PW.cls(r.c)}">${r.c > 0 ? '+' : ''}${PW.n(r.c)}</td><td class="${PW.cls(r.cp)}">${PW.pct(r.cp)}</td><td>${r.v ? PW.big(r.v).replace('$', '') : '—'}</td><td>${r.mc ? PW.big(r.mc) : '—'}</td><td class="l">${esc(r.sec || '')}</td><td class="l"><span class="nm">${esc(r.ind || '')}</span></td><td><a href="/er-analysis.html?symbol=${r.s}">ER</a></td></tr>`).join('') + '</tbody>';
  PW.$$('#sc-tbl th[data-s]').forEach((th) => th.onclick = () => { const k = th.dataset.s; sort = { k, d: sort.k === k ? -sort.d : (['s', 'n', 'sec', 'ind'].includes(k) ? 1 : -1) }; apply(); });
  $('#sc-count').textContent = `${rows.length.toLocaleString(I18N.loc())} / ${all.length.toLocaleString(I18N.loc())} cổ phiếu khớp bộ lọc · trang ${page + 1}/${pages}`;
  $('#sc-pager').innerHTML = `<button class="pw-btn" id="pg-p" ${page ? '' : 'disabled'}>← Trước</button><button class="pw-btn" id="pg-n" ${page < pages - 1 ? '' : 'disabled'}>Sau →</button>`;
  $('#pg-p').onclick = () => { page--; draw(); }; $('#pg-n').onclick = () => { page++; draw(); };
}
function presets() {
  $('#sc-presets').innerHTML = Object.keys(PRESETS).map((k) => `<button class="pw-tab" data-p="${esc(k)}">${esc(k)}</button>`).join(' ');
  PW.$$('#sc-presets button').forEach((b) => b.onclick = () => { const p = PRESETS[b.dataset.p]; Object.keys(F).forEach((k) => F[k] = k === 'ctry' ? 'United States' : ''); Object.entries(p).forEach(([k, v]) => { if (k !== 'sort') F[k] = String(v); }); if (p.sort) sort = { k: p.sort[0], d: p.sort[1] }; else sort = { k: 'mc', d: -1 }; page = 0; build(secs); apply(); });
}
let secs = [];
(async () => {
  presets();
  try {
    all = (await PW.api('/api/screener/all')).filter((r) => r.p != null);
    secs = [...new Set(all.map((r) => r.sec).filter(Boolean))].sort(); build(secs); apply();
  } catch (e) { $('#sc-tbl').innerHTML = `<tr><td class="pw-err">Không tải được dữ liệu screener: ${esc(e.message)}</td></tr>`; }
})();
