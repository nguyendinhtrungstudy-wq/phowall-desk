PW.init('more');
const $ = PW.$, esc = PW.esc;
const A = { NEW: ['pos', 'MỚI'], ADD: ['pos', 'TĂNG'], REDUCE: ['neg', 'GIẢM'], HOLD: ['', 'GIỮ'], '': ['', ''] };
async function load() {
  const cik = $('#f13-sel').value; $('#f13-tbl').innerHTML = '<tr><td class="pw-load">Đang đọc hồ sơ SEC…</td></tr>';
  try {
    const d = await PW.api('/api/13f?cik=' + cik);
    $('#f13-meta').textContent = `Kỳ báo cáo ${d.period} (so với ${d.prevPeriod || '—'}) · nộp ${d.filed}`;
    $('#f13-kpis').innerHTML = `<div class="pw-kpi"><div class="l">Tổng giá trị</div><div class="v">${PW.big(d.total)}</div></div><div class="pw-kpi"><div class="l">Số vị thế</div><div class="v">${d.positions}</div></div>`;
    $('#f13-tbl').innerHTML = '<thead><tr><th>Công ty</th><th>Giá trị</th><th>Tỷ trọng</th><th>Số cổ phiếu</th><th>Thay đổi SL</th><th>Hành động</th></tr></thead><tbody>' + d.top.map((r) => `<tr><td class="l">${esc(r.name)} ${r.putCall ? `<span class="pw-pill">${r.putCall}</span>` : ''}</td><td>${PW.big(r.value)}</td><td>${PW.n(r.weight, 1)}%</td><td>${PW.n(r.shares, 0)}</td><td class="${PW.cls(r.chgPct)}">${r.chgPct == null ? '—' : PW.pct(r.chgPct, 1)}</td><td><span class="pw-pill ${A[r.action][0]}">${A[r.action][1]}</span></td></tr>`).join('') + '</tbody>';
    $('#f13-sold').innerHTML = d.sold.length ? '<thead><tr><th>Công ty</th><th>Giá trị quý trước</th><th>Số cổ phiếu</th></tr></thead><tbody>' + d.sold.map((r) => `<tr><td class="l">${esc(r.name)}</td><td>${PW.big(r.value)}</td><td>${PW.n(r.shares, 0)}</td></tr>`).join('') + '</tbody>' : '<tr><td class="pw-note">Không có vị thế nào bị bán hết.</td></tr>';
  } catch (e) { $('#f13-tbl').innerHTML = `<tr><td class="pw-err">${esc(e.message)}</td></tr>`; }
}
(async () => {
  const f = await PW.api('/api/13f/funds');
  $('#f13-sel').innerHTML = f.map((x) => `<option value="${x.cik}">${esc(x.name)}</option>`).join('');
  $('#f13-sel').onchange = load; load();
})();
