PW.init('more');
let sort = { k: 'sym', d: 1 }, selected = null, last = {};
const $ = PW.$;
function rowsData() {
  const pos = Object.fromEntries(PW.positions.get().map((p) => [p.s, p]));
  return PW.watch.get().map((s) => ({ s, q: PW.q(last, s), p: pos[s] || {} }));
}
function render() {
  const data = rowsData();
  const keyf = { sym: (r) => r.s, last: (r) => r.q?.last ?? -1e9, chg: (r) => r.q?.changePct ?? -1e9, pe: (r) => r.q?.pe ?? -1e9, pl: (r) => plOf(r) ?? -1e9 };
  data.sort((a, b) => { const x = keyf[sort.k](a), y = keyf[sort.k](b); return (x > y ? 1 : x < y ? -1 : 0) * sort.d; });
  const th = (k, l) => `<th data-k="${k}" style="cursor:pointer">${l}${sort.k === k ? (sort.d > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  $('#wl-tbl').innerHTML = `<thead><tr>${th('sym', 'Mã')}${th('last', 'Giá')}<th>+/-</th>${th('chg', '%')}<th>Pre/After</th><th>Biên độ ngày</th><th>52 tuần</th><th>KL</th><th>Vốn hoá</th>${th('pe', 'P/E')}<th>Báo cáo kế</th><th>SL</th><th>Giá vốn</th>${th('pl', 'Lãi/Lỗ')}<th></th></tr></thead><tbody>` +
    data.map(({ s, q, p }) => {
      const pl = plOf({ q, p }); const ext = q?.ext;
      return `<tr data-s="${s}" style="cursor:pointer;${selected === s ? 'background:var(--hover-bg)' : ''}"><td><a href="/stock.html?symbol=${s}">${s}</a> <span class="nm">${PW.esc(q?.name || '')}</span></td><td data-lv="${s}" data-lf="last" data-pc="${q?.prevClose ?? ''}">${PW.n(q?.last)}</td><td class="${PW.cls(q?.change)}" data-lv="${s}" data-lf="chg">${q ? (q.change > 0 ? '+' : '') + PW.n(q.change) : '—'}</td><td class="${PW.cls(q?.changePct)}" data-lv="${s}" data-lf="pct">${PW.pct(q?.changePct)}</td>
      <td>${ext ? `<span class="${PW.cls(ext.changePct)}">${PW.n(ext.last)} (${PW.pct(ext.changePct)})</span>` : '—'}</td><td>${PW.n(q?.low)} – ${PW.n(q?.high)}</td><td>${PW.n(q?.yrLow)} – ${PW.n(q?.yrHigh)}</td><td>${q?.volume || '—'}</td><td>${q?.mktCap || '—'}</td><td>${PW.n(q?.pe, 1)}</td><td>${q?.nextEarnings ? PW.esc(q.nextEarnings) : '—'}</td>
      <td><input class="pw-in pos-sh" data-s="${s}" value="${p.sh ?? ''}" size="5" placeholder="0"></td><td><input class="pw-in pos-co" data-s="${s}" value="${p.cost ?? ''}" size="7" placeholder="0.00"></td><td class="${PW.cls(pl)}">${pl == null ? '—' : (pl > 0 ? '+' : '') + PW.n(pl)}</td><td><button class="pw-btn rm" data-s="${s}" title="Xoá">✕</button></td></tr>`;
    }).join('') + '</tbody>';
  const tot = data.reduce((a, r) => { if (r.p.sh && r.q) { a.val += r.p.sh * r.q.last; a.cost += r.p.sh * (r.p.cost || 0); a.day += r.p.sh * (r.q.change || 0); } return a; }, { val: 0, cost: 0, day: 0 });
  $('#pf-kpis').innerHTML = tot.val ? `<div class="pw-kpi"><div class="l">Giá trị danh mục</div><div class="v">$${PW.n(tot.val, 0)}</div></div><div class="pw-kpi"><div class="l">Hôm nay</div><div class="v ${PW.cls(tot.day)}">${tot.day > 0 ? '+' : ''}$${PW.n(tot.day, 0)}</div></div><div class="pw-kpi"><div class="l">Lãi/lỗ tổng</div><div class="v ${PW.cls(tot.val - tot.cost)}">${tot.val - tot.cost > 0 ? '+' : ''}$${PW.n(tot.val - tot.cost, 0)}</div></div><div class="pw-kpi"><div class="l">% tổng</div><div class="v ${PW.cls(tot.val - tot.cost)}">${tot.cost ? PW.pct((tot.val / tot.cost - 1) * 100) : '—'}</div></div>` : '';
}
const plOf = (r) => (r.p.sh && r.q && r.p.cost ? r.p.sh * (r.q.last - r.p.cost) : null);
async function refresh() {
  try { last = await PW.quoteMap(PW.watch.get()); render(); PW.liveWatch(PW.watch.get().slice(0, 30)); $('#wl-time').textContent = 'cập nhật ' + new Date().toLocaleTimeString('vi-VN'); } catch (e) { $('#wl-time').textContent = 'Lỗi: ' + e.message; }
}
function chart(s) {
  selected = s; $('#wl-chart-title').textContent = 'Biểu đồ – ' + s;
  PW.tv('wl-chart', 'advanced-chart', { symbol: s.replace('.', '-') === 'BRK-B' ? 'NYSE:BRK.B' : s, interval: 'D', timezone: 'America/New_York', style: '1', allow_symbol_change: true, support_host: 'https://www.tradingview.com' });
}
document.addEventListener('click', (e) => {
  const th = e.target.closest('th[data-k]'); if (th) { sort = { k: th.dataset.k, d: sort.k === th.dataset.k ? -sort.d : 1 }; render(); return; }
  const rm = e.target.closest('.rm'); if (rm) { PW.watch.remove(rm.dataset.s); PW.positions.set(PW.positions.get().filter((p) => p.s !== rm.dataset.s)); render(); return; }
  const tr = e.target.closest('#wl-tbl tbody tr'); if (tr && !e.target.closest('input,a,button')) { chart(tr.dataset.s); render(); }
});
document.addEventListener('change', (e) => {
  const t = e.target; if (!t.classList.contains('pos-sh') && !t.classList.contains('pos-co')) return;
  const s = t.dataset.s, ps = PW.positions.get().filter((p) => p.s !== s); const old = PW.positions.get().find((p) => p.s === s) || { s };
  if (t.classList.contains('pos-sh')) old.sh = parseFloat(t.value) || 0; else old.cost = parseFloat(t.value) || 0;
  ps.push(old); PW.positions.set(ps); render();
});
$('#wl-add').onclick = () => PW.openSearch((s) => { PW.watch.add(s); refresh(); });
$('#wl-export').onclick = () => { const b = new Blob([JSON.stringify({ watchlist: PW.watch.get(), positions: PW.positions.get() }, null, 1)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'phowall-watchlist.json'; a.click(); };
$('#wl-import').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.json'; i.onchange = async () => { try { const j = JSON.parse(await i.files[0].text()); if (j.watchlist) PW.watch.set(j.watchlist); if (j.positions) PW.positions.set(j.positions); refresh(); } catch { alert('File không hợp lệ'); } }; i.click(); };
PW.rerender = () => chart(selected || PW.watch.get()[0]);
chart(PW.watch.get()[0] || 'SPY'); refresh(); setInterval(refresh, 10000);
