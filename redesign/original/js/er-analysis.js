PW.init('eran');
const $ = PW.$, esc = PW.esc;
const EN = () => window.I18N?.lang === 'en';
const B = (v) => v == null ? '—' : EN() ? (Math.abs(v) >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : (v / 1e6).toFixed(0) + 'M') : Math.abs(v) >= 1e9 ? (v / 1e9).toFixed(2) + ' tỷ' : (v / 1e6).toFixed(0) + ' tr';
const P = (v) => v == null ? '—' : `<span class="${PW.cls(v)}">${PW.pct(v, 1)}</span>`;
const M = (v) => v == null ? '—' : v.toFixed(1) + '%';
const QUICK = ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'NFLX', 'AMD'];
const sym0 = (new URLSearchParams(location.search).get('symbol') || '').toUpperCase();
$('#eran-quick').innerHTML = QUICK.map((s) => `<a class="pw-pill" href="?symbol=${s}" style="text-decoration:none">${s}</a>`).join(' ');
$('#eran-form').onsubmit = (e) => { e.preventDefault(); const s = $('#eran-sym').value.trim().toUpperCase(); if (s) location.search = '?symbol=' + encodeURIComponent(s); };
const qlabel = (e) => { const d = new Date(e + 'T12:00:00'); return `${d.getMonth() + 1}/${String(d.getFullYear()).slice(2)}`; };
async function run(sym, pre) {
  $('#eran-sym').value = sym;
  const out = $('#eran-out'); if (!pre) out.innerHTML = '<div class="pw-card"><div class="pw-load">Đang đọc SEC XBRL, thông cáo 8-K và giá lịch sử cho ' + esc(sym) + '… (có thể mất 10–20 giây lần đầu)</div></div>';
  let d;
  try { d = pre || await PW.api('/api/er?symbol=' + sym); } catch (e) { out.innerHTML = `<div class="pw-card"><div class="pw-err">Không phân tích được ${esc(sym)}: ${esc(e.message)}</div><span class="pw-badge" data-badge="/api/er"></span></div>`; PW.paintBadges('/api/er'); return; }
  const q = d.quarters, last = q[q.length - 1];
  const pr = d.pressRelease || {};
  out.innerHTML = `
  <div class="pw-card"><span class="pw-badge" data-badge="/api/er"></span>
    <h2>${esc(d.symbol)} · ${esc(d.name)} — tóm tắt tự động (quy tắc, không phải khuyến nghị)</h2>
    <ul class="sum-list">${(EN() && d.summaryEn ? d.summaryEn : d.summary).map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
    ${d.pendingQuarter ? `<p class="pw-note">ℹ ${esc(EN() && d.pendingQuarterEn ? d.pendingQuarterEn : d.pendingQuarter)}</p>` : ''}
    <p class="pw-note">Lịch tiếp theo: <b>${esc(d.nextEarnings || '—')}</b> · <a href="/stock.html?symbol=${d.symbol}">Trang cổ phiếu</a> · <a href="/gex.html?symbol=${d.symbol}">GEX</a></p></div>
  <div class="pw-grid c2">
    <div class="pw-card"><h2>EPS thực tế vs dự báo đồng thuận (non-GAAP)</h2>
      <canvas id="c-eps"></canvas>
      <div class="pw-tbl-wrap"><table class="pw-tbl"><thead><tr><th>Quý</th><th>Ngày báo cáo</th><th>EPS thực tế</th><th>Dự báo</th><th>Surprise</th><th></th></tr></thead><tbody>
      ${d.surprises.map((s) => `<tr><td class="l">${esc(s.qtr)}</td><td>${esc(s.date)}</td><td>${s.eps}</td><td>${s.est ?? '—'}</td><td>${P(s.surprise)}</td><td>${s.surprise > 0 ? '<span class="pw-pill pos">BEAT</span>' : s.surprise < 0 ? '<span class="pw-pill neg">MISS</span>' : '<span class="pw-pill">IN-LINE</span>'}</td></tr>`).join('') || '<tr><td class="pw-load" colspan="6">Không có dữ liệu đồng thuận</td></tr>'}</tbody></table></div>
      <p class="pw-note">Nguồn: Nasdaq/Zacks (EPS thực tế điều chỉnh, thường là non-GAAP; chỉ có tối đa 4 quý gần nhất). Doanh thu dự báo đồng thuận không có nguồn miễn phí nên không đưa vào.</p></div>
    <div class="pw-card"><h2>Phản ứng giá quanh ngày báo cáo (8 lần gần nhất)</h2>
      <canvas id="c-rx"></canvas>
      <div class="pw-tbl-wrap"><table class="pw-tbl"><thead><tr><th>Ngày báo cáo</th><th>Phiên phản ứng</th><th>Thời điểm</th><th>% đóng cửa</th></tr></thead><tbody>
      ${d.reactions.map((r) => `<tr><td class="l">${r.reportDate}</td><td>${r.reactionDate}</td><td>${esc(EN() && r.timingEn ? r.timingEn : r.timing)}</td><td>${P(r.pct)}</td></tr>`).join('')}</tbody></table></div>
      <p class="pw-note">Tính từ giá đóng cửa Nasdaq (phiên trước báo cáo so với phiên phản ứng; báo cáo sau giờ đóng cửa → phiên kế tiếp). Ngày báo cáo lấy theo ngày nộp 8-K Item 2.02 trên SEC.</p></div>
  </div>
  <div class="pw-grid c2">
    <div class="pw-card"><h2>Doanh thu theo quý &amp; tăng trưởng</h2><canvas id="c-rev"></canvas></div>
    <div class="pw-card"><h2>Xu hướng biên lợi nhuận</h2><canvas id="c-mar"></canvas></div>
  </div>
  <div class="pw-card"><h2>Số liệu 8 quý gần nhất (SEC XBRL 10-Q/10-K · GAAP)</h2><div class="pw-tbl-wrap"><table class="pw-tbl"><thead><tr><th>Quý kết thúc</th><th>Doanh thu</th><th>YoY</th><th>QoQ</th><th>LN gộp</th><th>Biên gộp</th><th>LN hoạt động</th><th>Biên HĐ</th><th>LN ròng</th><th>Biên ròng</th><th>EPS pha loãng</th><th>EPS YoY</th></tr></thead><tbody>
    ${q.slice().reverse().map((r) => `<tr><td class="l">${r.end}</td><td>${B(r.revenue)}</td><td>${P(r.revYoY)}</td><td>${P(r.revQoQ)}</td><td>${B(r.gross)}</td><td>${M(r.grossM)}</td><td>${B(r.op)}</td><td>${M(r.opM)}</td><td>${B(r.ni)}</td><td>${M(r.netM)}</td><td>${r.eps ?? '—'}</td><td>${P(r.epsYoY)}</td></tr>`).join('')}</tbody></table></div>
    <p class="pw-note">Quý 4 được suy ra = cả năm (10-K) − Q1..Q3. EPS quý 4 lấy từ bảng Nasdaq nếu có (không suy ra được do chênh lệch số cổ phiếu). Số liệu GAAP khác EPS non-GAAP ở bảng đồng thuận.</p></div>
  <div class="pw-card"><h2>Thông cáo kết quả (8-K EX-99.1) — trích ý chính</h2>
    ${pr.error ? `<div class="pw-err">${esc(pr.error)}</div>` : `<p class="pw-note">Nộp ngày ${esc(pr.filed || '')} · <a href="${esc(pr.url || '#')}" target="_blank" rel="noopener">Mở thông cáo gốc trên SEC.gov</a> · trích tự động các câu có số liệu (không sao chép toàn văn).</p>
    ${(pr.points || []).map((p) => `<div class="pr-pt">${esc(p)}</div>`).join('') || '<p class="pw-note">Không trích được câu nào.</p>'}
    <h2 style="margin-top:16px">Triển vọng / Guidance (nếu thông cáo có mục Outlook)</h2>${pr.outlook ? `<div class="pr-pt">${esc(pr.outlook)}</div>` : '<p class="pw-note">Thông cáo không có đoạn Outlook đọc được tự động – xem bản gốc.</p>'}`}</div>
  <div class="pw-card"><h2>Nguồn dữ liệu</h2><ul class="sum-list pw-note">${d.sources.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>`;
  PW.paintBadges('/api/er');
  const draw = () => {
    const sp = d.surprises.slice().reverse();
    if (sp.length) Charts.bars($('#c-eps'), sp.map((s) => s.qtr), [{ name: 'Thực tế', values: sp.map((s) => +s.eps), color: '#10b981' }, { name: 'Dự báo', values: sp.map((s) => s.est), color: '#94a3b8' }], { height: 220, fmt: (v) => v.toFixed(2) });
    const rx = d.reactions.slice().reverse();
    Charts.bars($('#c-rx'), rx.map((r) => r.reportDate.slice(2, 7)), [{ name: '% phản ứng', values: rx.map((r) => +r.pct.toFixed(2)), color: (v) => v >= 0 ? '#16a34a' : '#dc2626' }], { height: 220, fmt: (v) => v.toFixed(1) + '%' });
    Charts.bars($('#c-rev'), q.map((r) => qlabel(r.end)), [{ name: 'Doanh thu', values: q.map((r) => r.revenue), color: '#2563eb' }], { height: 240 });
    const ms = q.map((r) => r.grossM);
    Charts.dual($('#c-mar'), q.map((r) => qlabel(r.end)), q.map((r) => r.grossM ?? 0), q.map((r) => r.opM ?? 0), { height: 240, la: 'Biên gộp %', lb: 'Biên hoạt động %', fa: (v) => v.toFixed(0) + '%', fb: (v) => v.toFixed(0) + '%', ca: '#10b981', cb: '#f59e0b' });
  };
  draw(); PW.rerender = () => run(sym, d);
  if (window.__eranResize) window.removeEventListener('resize', window.__eranResize);
  window.__eranResize = draw; window.addEventListener('resize', draw);
}
if (sym0) run(sym0); else { $('#eran-out').innerHTML = '<div class="pw-card"><p class="pw-note">Nhập mã hoặc chọn nhanh một mã ở trên để bắt đầu.</p></div>'; }
