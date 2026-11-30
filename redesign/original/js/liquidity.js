PW.init('liquidity');
const $ = PW.$, esc = PW.esc;
const B = (v) => (v == null ? '—' : PW.n(v, 0));
const errText = (e) => PW.errText(e, 'nguồn Fed/Treasury tạm thời không phản hồi');

function showLoading() {
  const kpi = $('#lq-kpi');
  if (kpi) kpi.innerHTML = '<div class="pw-load">Đang tải dữ liệu thanh khoản…</div>';
  PW.$$('[data-badge="/api/liquidity"]').forEach((el) => {
    if (!el.textContent.trim() || /Đang tải|undefined/i.test(el.textContent)) {
      el.className = 'pw-badge dl';
      el.innerHTML = '<i class="dot"></i>Đang tải dữ liệu…';
    }
  });
}

async function load() {
  showLoading();
  try {
    const d = await PW.api('/api/liquidity'); const r = d.rows, L = d.latest;
    if (!r || !r.length || !L) throw new Error('Dữ liệu thanh khoản trống');
    const prev = r[r.length - 5] || r[0];
    const K = (l, v, sub, cls) => `<div class="pw-kpi"><div class="l">${l}</div><div class="v ${cls || ''}">${v}</div><div class="pw-note" style="margin:2px 0 0">${sub}</div></div>`;
    $('#lq-kpi').innerHTML = K('Net Liquidity', B(L.net) + ' tỷ $', `4 tuần: ${d.chg4w > 0 ? '+' : ''}${B(d.chg4w)} tỷ`, PW.cls(d.chg4w)) + K('WALCL – Tổng tài sản Fed', B(L.walcl) + ' tỷ $', 'H.4.1 · thứ Tư hằng tuần') + K('TGA – Kho bạc', B(L.tga) + ' tỷ $', `mới nhất ${(d.latestTga || [])[0] || ''}: ${B((d.latestTga || [])[1])}`) + K('RRP – Reverse repo', PW.n(L.rrp, 1) + ' tỷ $', `mới nhất ${(d.latestRrp || [])[0] || ''}: ${PW.n((d.latestRrp || [])[1], 1)}`) + K('SPY', PW.n(L.spy), 'giá đóng cửa ' + L.d);
    const xs = r.map((x) => x.d.slice(2)), draw = () => {
      Charts.dual($('#lq-c1'), xs, r.map((x) => x.net), r.map((x) => x.spy), { height: 320, la: 'Net Liquidity (tỷ $)', lb: 'SPY ($)', fa: B, fb: (v) => v.toFixed(0), ca: '#10b981', cb: '#2563eb' });
      Charts.line($('#lq-c2'), xs, r.map((x) => x.walcl), { height: 240, color: '#2563eb', fmt: B });
      Charts.dual($('#lq-c3'), xs, r.map((x) => x.tga), r.map((x) => x.rrp), { height: 240, la: 'TGA', lb: 'RRP', fa: B, fb: B, ca: '#f59e0b', cb: '#dc2626' });
    }; draw(); PW.rerender = draw; window.addEventListener('resize', draw);
    $('#lq-tbl').innerHTML = '<thead><tr><th>Tuần (thứ Tư)</th><th>WALCL</th><th>TGA</th><th>RRP</th><th>Net Liquidity</th><th>SPY</th></tr></thead><tbody>' + r.slice().reverse().slice(0, 30).map((x) => `<tr><td class="l">${x.d}</td><td>${B(x.walcl)}</td><td>${B(x.tga)}</td><td>${PW.n(x.rrp, 1)}</td><td><b>${B(x.net)}</b></td><td>${PW.n(x.spy)}</td></tr>`).join('') + '</tbody>';
    $('#lq-note').textContent = 'Nguồn: ' + d.source + '. Đơn vị: ' + d.units + '. Mỗi dòng là mức vào thứ Tư (H.4.1 phát hành thứ Năm) cùng TGA/RRP của ngày đó.' + (d.sourceId === 'fred' ? ' Dữ liệu lấy từ FRED (WALCL, WTREGEN, RRPONTTLD).' : ' FRED không truy cập được từ máy chủ này nên lấy thẳng từ nguồn gốc: Fed H.4.1 (WALCL), US Treasury Daily Treasury Statement (TGA), NY Fed (RRP) – đây là chính các số liệu mà FRED lặp lại (WALCL, WTREGEN, RRPONTTLD).') + ' Khi FRED truy cập được, máy chủ ưu tiên dùng FRED.';
  } catch (e) {
    const msg = errText(e);
    $('#lq-kpi').innerHTML = `<div class="pw-err">Không tải được dữ liệu thanh khoản: ${esc(msg)}</div><p class="pw-note"><button type="button" id="lq-retry" style="cursor:pointer;padding:6px 12px">Thử lại</button></p>`;
    const b = $('#lq-retry'); if (b) b.onclick = load;
  }
}
load(); setInterval(load, 600000);
