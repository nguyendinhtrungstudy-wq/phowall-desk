PW.init('more');
const $ = PW.$;
async function go() {
  $('#f-tbl').innerHTML = '<tr><td class="pw-load">Đang quét chuỗi quyền chọn… (lần đầu ~10-20 giây)</td></tr>';
  try {
    const rows = await PW.api('/api/flow?symbols=' + encodeURIComponent($('#f-syms').value.replace(/\s/g, '')));
    $('#f-tbl').innerHTML = '<thead><tr><th>Mã</th><th>Loại</th><th>Strike</th><th>Hết hạn</th><th>OTM %</th><th>Volume</th><th>OI</th><th>Vol/OI</th><th>Giá</th><th>Premium</th></tr></thead><tbody>' +
      rows.map((r) => `<tr><td><a href="/gex.html?symbol=${r.symbol}">${r.symbol}</a></td><td><span class="pw-pill ${r.type === 'CALL' ? 'pos' : 'neg'}">${r.type}</span></td><td>${PW.n(r.strike)}</td><td>${r.exp}</td><td>${PW.n(r.otmPct, 1)}%</td><td>${PW.n(r.volume, 0)}</td><td>${PW.n(r.oi, 0)}</td><td>${PW.n(r.volOi, 1)}×</td><td>${PW.n(r.price)}</td><td><b>${PW.big(r.premium)}</b></td></tr>`).join('') + '</tbody>';
    $('#f-time').textContent = rows.length + ' hợp đồng · ' + new Date().toLocaleTimeString('vi-VN');
  } catch (e) { $('#f-tbl').innerHTML = `<tr><td class="pw-err">${PW.esc(e.message)}</td></tr>`; }
}
$('#f-go').onclick = go; go(); setInterval(go, 300000);
