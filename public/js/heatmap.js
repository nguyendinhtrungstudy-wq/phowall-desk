PW.init('heatmap');
const $ = PW.$, esc = PW.esc;
let data = null;
function col(cp) { const t = Math.max(-1, Math.min(1, cp / 3)); if (Math.abs(cp) < 0.05) return '#4b5563'; return t > 0 ? `hsl(135,${35 + 25 * t}%,${30 - 4 * t + (1 - t) * 6}%)` : `hsl(0,${35 - 25 * t}%,${30 + 4 * t + (1 + t) * 6}%)`; }
function squarify(items, x, y, w, h) { // items: [{v,...}] sorted desc ; returns rects
  const out = []; const tot = items.reduce((a, b) => a + b.v, 0); if (!tot || w <= 0 || h <= 0) return out;
  const sc = (w * h) / tot; let rest = items.map((i) => ({ ...i, a: i.v * sc }));
  const worst = (row, side) => { const s = row.reduce((a, b) => a + b.a, 0); const mx = Math.max(...row.map((r) => r.a)), mn = Math.min(...row.map((r) => r.a)); return Math.max(side * side * mx / (s * s), s * s / (side * side * mn)); };
  while (rest.length) {
    const side = Math.min(w, h); let row = [rest[0]], i = 1;
    while (i < rest.length && worst([...row, rest[i]], side) <= worst(row, side)) row.push(rest[i++]);
    const s = row.reduce((a, b) => a + b.a, 0);
    if (w >= h) { const rw = s / h; let yy = y; row.forEach((r) => { const rh = r.a / rw; out.push({ ...r, x, y: yy, w: rw, h: rh }); yy += rh; }); x += rw; w -= rw; }
    else { const rh = s / w; let xx = x; row.forEach((r) => { const rw = r.a / rh; out.push({ ...r, x: xx, y, w: rw, h: rh }); xx += rw; }); y += rh; h -= rh; }
    rest = rest.slice(i);
  }
  return out;
}
function draw() {
  if (!data) return; const box = $('#hm-tm'); const W = box.clientWidth, H = Math.max(520, Math.round(W * 0.55)); box.style.height = H + 'px'; box.innerHTML = '';
  const by = {}; data.forEach((r) => { if (r.mc) (by[r.sec || 'Khác'] ||= []).push({ v: r.mc, r }); });
  const secs = Object.entries(by).map(([k, a]) => ({ k, v: a.reduce((s, x) => s + x.v, 0), a })).sort((a, b) => b.v - a.v);
  const html = [];
  squarify(secs, 0, 0, W, H).forEach((s) => {
    html.push(`<div class="s" style="left:${s.x}px;top:${s.y}px;width:${s.w}px;height:${s.h}px"></div>`);
    const lh = 16, inner = squarify(s.a.sort((a, b) => b.v - a.v), s.x + 1, s.y + lh, s.w - 2, s.h - lh - 1);
    if (s.w > 60) html.push(`<div class="lab" style="left:${s.x}px;top:${s.y}px;max-width:${s.w}px;white-space:nowrap;overflow:hidden">${esc(s.k)}</div>`);
    inner.forEach((c) => { const r = c.r, fs = Math.max(8, Math.min(22, Math.sqrt(c.w * c.h) / 4.2));
      html.push(`<div class="c" data-s="${r.s}" style="left:${c.x}px;top:${c.y}px;width:${c.w}px;height:${c.h}px;background:${col(r.cp)};font-size:${fs}px">${c.w > 34 && c.h > 22 ? `<span>${r.s}</span>${c.h > 38 ? `<span style="font-weight:500;font-size:${fs * .8}px">${r.cp > 0 ? '+' : ''}${r.cp.toFixed(2)}%</span>` : ''}` : ''}</div>`); });
  });
  box.innerHTML = html.join('');
  const tt = document.createElement('div'); tt.className = 'tt'; tt.hidden = true; document.body.appendChild(tt);
  box.onmousemove = (e) => { const c = e.target.closest('.c'); if (!c) { tt.hidden = true; return; } const r = data.find((x) => x.s === c.dataset.s); tt.hidden = false; tt.style.left = e.clientX + 14 + 'px'; tt.style.top = e.clientY + 14 + 'px'; tt.innerHTML = `<b>${r.s}</b> ${esc(r.n)}<br>${esc(r.sec)}<br>Giá ${PW.n(r.p)} · <span class="${PW.cls(r.cp)}">${PW.pct(r.cp)}</span><br>Vốn hoá ${PW.big(r.mc)}`; };
  box.onmouseleave = () => tt.remove(); box.onclick = (e) => { const c = e.target.closest('.c'); if (c) location.href = '/stock.html?symbol=' + c.dataset.s; };
  const up = data.filter((r) => r.cp > 0).length;
  $('#hm-info').textContent = `${data.length} mã · tăng ${up} / giảm ${data.filter((r) => r.cp < 0).length}`;
  $('#hm-legend').innerHTML = [-3, -2, -1, 0, 1, 2, 3].map((v) => `<span style="display:inline-block;padding:2px 8px;background:${col(v)};color:#fff;margin-right:2px;font-size:11px">${v > 0 ? '+' : ''}${v}%</span>`).join('') + ' · bấm vào ô để mở trang cổ phiếu';
}
async function load() {
  try { data = await PW.api('/api/heatmap?index=sp500'); draw(); $('#hm-badge').innerHTML = ''; }
  catch (e) { $('#hm-tm').innerHTML = `<div class="pw-err">Không tải được dữ liệu heatmap: ${esc(e.message)}</div>`; }
}
let tab = 'own';
function tv() {
  const cfg = { 'tv-sp': { dataSource: 'SPX500' }, 'tv-nq': { dataSource: 'NASDAQ100' }, 'tv-all': { dataSource: 'AllUSA' } }[tab]; if (!cfg) return;
  $('#hm-tv').innerHTML = ''; PW.tv('hm-tv', 'stock-heatmap', { ...cfg, grouping: 'sector', blockSize: 'market_cap_basic', blockColor: 'change', hasTopBar: true, isZoomEnabled: true, hasSymbolTooltip: true });
}
PW.$$('#hm-tabs button').forEach((b) => b.onclick = () => {
  tab = b.dataset.t; PW.$$('#hm-tabs button').forEach((x) => x.classList.toggle('active', x === b));
  $('#hm-own').hidden = tab !== 'own'; $('#hm-tv').hidden = tab === 'own';
  $('#hm-badge').innerHTML = tab === 'own' ? '' : PW.tvBadge; if (tab === 'own') draw(); else tv();
});
$('#hm-own').insertAdjacentHTML('afterbegin', '<span class="pw-badge" data-badge="/api/heatmap"></span>');
PW.rerender = () => (tab === 'own' ? draw() : tv());
window.addEventListener('resize', () => tab === 'own' && draw());
load(); setInterval(() => tab === 'own' && load(), 20000);
