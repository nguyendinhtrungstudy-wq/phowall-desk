PW.init('more');
const $ = PW.$;
function asRows(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.rows)) return data.rows;
  return [];
}
function setStatus(text) {
  const el = $('#f-time');
  if (el) el.textContent = text;
}
async function go() {
  const btn = $('#f-go');
  if (btn) btn.disabled = true;
  $('#f-tbl').innerHTML = '<tr><td class="pw-load">Đang quét chuỗi quyền chọn… (lần đầu có thể mất khoảng 20 giây)</td></tr>';
  setStatus('Đang tải…');
  try {
    const data = await PW.api('/api/flow?symbols=' + encodeURIComponent($('#f-syms').value.replace(/\s/g, '')), { tries: 8, retryMs: 2500 });
    const rows = asRows(data);
    const meta = (PW.meta && PW.meta['/api/flow']) || {};
    const stale = meta.stale === '1' || meta.stale === 1;
    if (!rows.length) {
      $('#f-tbl').innerHTML = '<tr><td class="pw-empty">Không có hợp đồng nào đạt ngưỡng (khối lượng ≥ 300, premium ≥ $250K, vol/OI ≥ 0,8). Ngoài phiên hoặc khi nguồn bị chặn, trang sẽ hiện dữ liệu hợp lệ gần nhất nếu có.</td></tr>';
      setStatus('0 hợp đồng · ' + new Date().toLocaleTimeString(I18N.loc()));
      return;
    }
    $('#f-tbl').innerHTML = '<thead><tr><th>Mã</th><th>Loại</th><th>Strike</th><th>Hết hạn</th><th>OTM %</th><th>Volume</th><th>OI</th><th>Vol/OI</th><th>Giá</th><th>Premium</th></tr></thead><tbody>' +
      rows.map((r) => `<tr><td><a href="/gex.html?symbol=${r.symbol}">${r.symbol}</a></td><td><span class="pw-pill ${r.type === 'CALL' ? 'pos' : 'neg'}">${r.type}</span></td><td>${PW.n(r.strike)}</td><td>${r.exp}</td><td>${PW.n(r.otmPct, 1)}%</td><td>${PW.n(r.volume, 0)}</td><td>${PW.n(r.oi, 0)}</td><td>${PW.n(r.volOi, 1)}×</td><td>${PW.n(r.price)}</td><td><b>${PW.big(r.premium)}</b></td></tr>`).join('') + '</tbody>';
    setStatus(rows.length + ' hợp đồng · ' + new Date().toLocaleTimeString(I18N.loc()) + (stale ? ' · đang hiện dữ liệu gần nhất' : ''));
  } catch (e) {
    $('#f-tbl').innerHTML = `<tr><td class="pw-err">${PW.esc(e && e.message ? e.message : 'Không tải được dữ liệu dòng tiền quyền chọn.')}</td></tr>`;
    setStatus('Không tải được');
  } finally {
    if (btn) btn.disabled = false;
  }
}
$('#f-go').onclick = go;
go();
setInterval(go, 300000);
