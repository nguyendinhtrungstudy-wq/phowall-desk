PW.init('congress');
const $ = PW.$, esc = PW.esc;
let n = 20, all = [];
function render() {
  const f = $('#c-filter').value.trim().toLowerCase();
  const rows = [];
  all.forEach((d) => (d.transactions.length ? d.transactions : [null]).forEach((t) => rows.push({ d, t })));
  const sel = rows.filter(({ d, t }) => !f || d.name.toLowerCase().includes(f) || (t && ((t.ticker || '').toLowerCase().includes(f) || t.asset.toLowerCase().includes(f))));
  $('#c-tbl').innerHTML = '<thead><tr><th>Nộp</th><th>Nghị sĩ</th><th>Mã</th><th>Tài sản</th><th>Loại</th><th>Ngày GD</th><th>Giá trị</th><th>PDF</th></tr></thead><tbody>' +
    sel.map(({ d, t }) => `<tr><td>${d.filed}</td><td class="l">${esc(d.name)} <span class="pw-note">${esc(d.state)}</span></td><td>${t && t.ticker ? `<a href="/stock.html?symbol=${t.ticker}">${t.ticker}</a>` : '—'}</td><td class="l">${t ? esc(t.asset) : '<i>(không đọc được – mở PDF)</i>'}</td><td>${t ? `<span class="pw-pill ${t.type.startsWith('Purchase') ? 'pos' : t.type.startsWith('Sale') ? 'neg' : ''}">${t.type}</span>` : ''}</td><td>${t ? t.txDate : ''}</td><td>${t ? esc(t.amount) : ''}</td><td><a href="${d.pdf}" target="_blank" rel="noopener">PDF</a></td></tr>`).join('') + '</tbody>';
  $('#c-meta').textContent = `${all.length} báo cáo · ${sel.length} dòng`;
}
async function load() {
  try { all = await PW.api('/api/congress?n=' + n); render(); } catch (e) { $('#c-tbl').innerHTML = `<tr><td class="pw-err">${esc(e.message)}</td></tr>`; }
}
$('#c-filter').addEventListener('input', render);
$('#c-more').onclick = () => { n += 40; $('#c-meta').textContent = 'Đang tải…'; load(); };
load();
