PW.init('more');
const $ = PW.$, esc = PW.esc;
const p = new URLSearchParams(location.search); if (p.get('symbol')) $('#g-sym').value = p.get('symbol').toUpperCase();
let data = null;
function clearCharts() {
  ['g-bars', 'g-sweep'].forEach((id) => {
    const el = $('#' + id);
    if (el && el.getContext) {
      const ctx = el.getContext('2d');
      ctx.clearRect(0, 0, el.width, el.height);
    }
  });
}
function draw() {
  if (!data || !(data.strikes || []).length) return;
  const st = data.strikes, labels = st.map((s) => s.strike);
  const idx = labels.reduce((b, v, i) => (Math.abs(v - data.spot) < Math.abs(labels[b] - data.spot) ? i : b), 0);
  Charts.bars($('#g-bars'), labels.map((v) => (v % 1 ? v.toFixed(1) : v)), [{ name: 'Call GEX', values: st.map((s) => s.call), color: '#16a34a' }, { name: 'Put GEX', values: st.map((s) => s.put), color: '#dc2626' }], { height: 340, vline: idx, vlabel: 'Spot ' + PW.n(data.spot), rotate: true });
  const marks = [{ x: data.spot, color: '#f59e0b', label: 'Spot' }]; if (data.gammaFlip) marks.push({ x: data.gammaFlip, color: '#7c3aed', label: 'Flip' });
  Charts.line($('#g-sweep'), data.sweep.map((s) => s.spot), data.sweep.map((s) => s.gex), { height: 260, marks, color: '#2563eb' });
}
function emptyMessage(symbol, payload, err) {
  if (payload && payload.message) return payload.message;
  const raw = (err && (err.message || err.error)) || '';
  if (/429|Too Many Requests/i.test(raw)) return 'Chưa có dữ liệu GEX cho ' + symbol + '. Nguồn chuỗi quyền chọn đang giới hạn số lần truy cập, vui lòng thử lại sau.';
  if (/403|401|Forbidden/i.test(raw)) return 'Chưa có dữ liệu GEX cho ' + symbol + '. Nguồn chuỗi quyền chọn đang từ chối truy cập từ máy chủ.';
  return 'Chưa có dữ liệu GEX cho ' + symbol + '. Vui lòng thử lại sau.';
}
async function go() {
  const s = $('#g-sym').value.trim().toUpperCase() || 'SPY';
  $('#g-kpis').innerHTML = '<div class="pw-load">Đang tải chuỗi quyền chọn & tính gamma…</div>';
  $('#g-note').innerHTML = '';
  try {
    data = await PW.api('/api/gex?symbol=' + encodeURIComponent(s));
    if (!data || data.unavailable || !(data.strikes && data.strikes.length)) {
      $('#g-kpis').innerHTML = `<div class="pw-err">${esc(emptyMessage(s, data))}</div>`;
      data = null;
      clearCharts();
      return;
    }
    const pos = data.regime === 'positive';
    $('#g-kpis').innerHTML = [['Giá hiện tại', PW.n(data.spot), ''], ['Tổng GEX / 1%', PW.big(data.totalGexPer1pct), pos ? 'up' : 'down'], ['Chế độ gamma', pos ? 'Dương (giảm biến động)' : 'Âm (tăng biến động)', pos ? 'up' : 'down'],
      ['Gamma Flip', data.gammaFlip ? PW.n(data.gammaFlip) : 'ngoài vùng ±10%', ''], ['Call Wall', PW.n(data.callWall), ''], ['Put Wall', PW.n(data.putWall), ''], ['Dynamic Hedging Index*', PW.n(data.dhi, 0) + ' / ±100', data.dhi > 0 ? 'up' : 'down']]
      .map(([l, v, c]) => `<div class="pw-kpi"><div class="l">${l}</div><div class="v ${c}" style="font-size:${String(v).length > 12 ? 15 : 22}px">${v}</div></div>`).join('');
    let note = `*DHI là chỉ số tự định nghĩa: tổng GEX ròng chia tổng |GEX| (−100…+100). Giá trị âm ⇒ dealer có xu hướng hedge cùng chiều giá. Tính từ ${data.contracts} hợp đồng · cập nhật ${esc(data.asOf)} · Open interest do nguồn công bố theo ngày, giả định dealer long call / short put (mô hình chuẩn của GEX).`;
    if (data.stale || data.staleNoteVi || data.staleNote) note += ' · ' + esc(data.staleNoteVi || data.staleNote || 'dữ liệu lưu (bản cũ)');
    $('#g-note').innerHTML = note;
    draw();
  } catch (e) {
    data = null;
    clearCharts();
    $('#g-kpis').innerHTML = `<div class="pw-err">${esc(emptyMessage(s, null, e))}</div>`;
  }
}
$('#g-go').onclick = go; $('#g-sym').addEventListener('keydown', (e) => e.key === 'Enter' && go());
window.addEventListener('resize', draw); PW.rerender = draw; go();
