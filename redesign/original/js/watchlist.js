PW.init('more');
const $ = PW.$, esc = PW.esc;
const quotesPath = '/api/quotes';
const liveWindow = 90000;
const viTime = new Intl.DateTimeFormat('vi-VN', {timeZone:'Asia/Ho_Chi_Minh',dateStyle:'short',timeStyle:'medium'});
const tradeTimes = new Map();
const rowElements = new Map();
let sort = { k: 'sym', d: 1 }, selected = null, snapshots = {}, snapshotMeta = {};
let streamState = '', sessionOpen, refreshId = 0, paintQueued = false;
let subscriptions = new Map();

function stamp(value) {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split('-').reverse().join('/');
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? viTime.format(date) : '';
}
function recent(time, now) {
  return Number.isFinite(time) && time <= now + 10000 && now - time < liveWindow;
}
function priceOf(symbol, now) {
  const snapshot = PW.q(snapshots,symbol);
  const tick = tradeTimes.get(symbol);
  if (streamState === 'live' && sessionOpen === true && tick && recent(tick.t,now)) {
    const reference = Number(tick.pc) > 0 ? Number(tick.pc) : Number(snapshot?.prevClose);
    const change = reference > 0 ? tick.p - reference : tick.chg;
    const changePct = reference > 0 ? 100 * change / reference : tick.pct;
    return {...snapshot,last:tick.p,change,changePct,time:tick.t,live:true,source:'Finnhub IEX · Trực tiếp'};
  }
  if (!snapshot) return null;
  let status = 'Giá gần nhất';
  if (snapshotMeta.stale) status = 'Bản lưu cũ';
  else if (sessionOpen === false || snapshotMeta.fresh === 'closed') status = 'Phiên chính đã đóng';
  else if (snapshotMeta.fresh === 'delayed' || String(snapshot.realTime) === 'false') status = 'Có độ trễ';
  return {...snapshot,time:snapshot.time || snapshotMeta.dataTime,live:false,source:'CNBC · ' + status};
}
const plOf = ({q,p}) => p.sh && q?.last != null && p.cost ? p.sh * (q.last - p.cost) : null;
function rowsData(now) {
  const pos = new Map(PW.positions.get().map(p => [p.s,p]));
  return PW.watch.get().map(s => ({s,q:priceOf(s,now),p:pos.get(s) || {}}));
}

function rowFor(symbol) {
  let row = rowElements.get(symbol);
  if (row) return row;
  row = document.createElement('tr');
  row.dataset.s = symbol;
  row.style.cursor = 'pointer';
  const s = esc(symbol);
  row.innerHTML = `<td><a href="/stock.html?symbol=${encodeURIComponent(symbol)}">${s}</a> <span class="nm"></span></td><td></td><td></td><td></td><td></td>
    <td></td><td></td><td></td><td></td><td></td><td></td><td></td>
    <td><input class="pw-in pos-sh" aria-label="Số lượng ${s}" data-s="${s}" size="5" placeholder="0"></td>
    <td><input class="pw-in pos-co" aria-label="Giá vốn ${s}" data-s="${s}" size="7" placeholder="0.00"></td><td></td>
    <td><button class="pw-btn rm" data-s="${s}" title="Xoá">✕</button></td>`;
  rowElements.set(symbol,row);
  return row;
}
function paintCell(cell,value,trend) {
  if (cell.textContent !== value) cell.textContent = value;
  cell.className = PW.cls(trend);
}
function paintRow(row, item) {
  const {s,q,p} = item;
  const {cells} = row;
  const pl = plOf(item), ext = q?.ext;
  row.style.background = selected === s ? 'var(--hover-bg)' : '';
  cells[0].querySelector('.nm').textContent = q?.name || '';
  paintCell(cells[1],PW.n(q?.last));
  paintCell(cells[2],q?.change == null ? '—' : (q.change > 0 ? '+' : '') + PW.n(q.change),q?.change);
  paintCell(cells[3],PW.pct(q?.changePct),q?.changePct);
  paintCell(cells[4],q ? [q.source,stamp(q.time)].filter(Boolean).join(' · ') : 'Chưa có báo giá');
  cells[4].title = cells[4].textContent;
  paintCell(cells[5],ext ? PW.n(ext.last) + ' (' + PW.pct(ext.changePct) + ')' : '—',ext?.changePct);
  paintCell(cells[6],PW.n(q?.low) + ' – ' + PW.n(q?.high));
  paintCell(cells[7],PW.n(q?.yrLow) + ' – ' + PW.n(q?.yrHigh));
  paintCell(cells[8],String(q?.volume ?? '—'));
  paintCell(cells[9],String(q?.mktCap ?? '—'));
  paintCell(cells[10],PW.n(q?.pe,1));
  paintCell(cells[11],String(q?.nextEarnings ?? '—'));
  for (const [index,value] of [[12,p.sh],[13,p.cost]]) {
    const input = cells[index].querySelector('input');
    if (input !== document.activeElement && input.value !== String(value ?? '')) input.value = value ?? '';
  }
  paintCell(cells[14],pl == null ? '—' : (pl > 0 ? '+' : '') + PW.n(pl),pl);
}
function paintPortfolio(data) {
  const totals = {value:0,cost:0,day:0,valued:0,priced:0,live:0,missing:0,changeMissing:false};
  for (const {q,p} of data) {
    if (!p.sh) continue;
    if (q?.last == null) { totals.missing++; continue; }
    totals.value += p.sh * q.last;
    if (Number.isFinite(q.change)) totals.day += p.sh * q.change;
    else totals.changeMissing = true;
    totals.valued++;
    if (q.live) totals.live++;
    if (p.cost) { totals.cost += p.sh * p.cost; totals.priced++; }
  }
  const hasBasis = totals.valued > 0 && totals.priced === totals.valued && !totals.missing;
  const profit = hasBasis ? totals.value - totals.cost : null;
  const title = totals.missing ? 'Giá trị các vị thế có báo giá' : 'Giá trị danh mục';
  const dayLabel = sessionOpen === false || snapshotMeta.fresh === 'closed' ? 'Thay đổi phiên gần nhất' : 'Biến động phiên';
  const kpi = (label,value,trend=0) => `<div class="pw-kpi"><div class="l">${label}</div><div class="v ${PW.cls(trend)}">${value}</div></div>`;
  const signed = value => (value > 0 ? '+' : '') + '$' + PW.n(value,0);
  const display = totals.valued ? kpi(title,'$'+PW.n(totals.value,0)) + kpi(dayLabel,totals.changeMissing ? '—' : signed(totals.day),totals.day) +
    kpi('Lãi/lỗ tổng',profit == null ? '—' : signed(profit),profit) +
    kpi('% tổng',hasBasis && totals.cost ? PW.pct(100 * profit / Math.abs(totals.cost)) : '—',profit) : '';
  const kpis = $('#pf-kpis');
  if (kpis.dataset.display !== display) { kpis.dataset.display = display; kpis.innerHTML = display; }
  const note = [
    totals.valued ? `Định giá ${totals.valued} vị thế, trong đó ${totals.live} dùng giao dịch IEX mới.` : '',
    totals.missing ? `${totals.missing} vị thế đang chờ báo giá.` : '',
    totals.valued && totals.priced !== totals.valued ? 'Nhập đủ giá vốn để tính lãi/lỗ tổng.' : '',
  ].filter(Boolean).join(' ');
  const source = $('#pf-source');
  if (source.textContent !== note) source.textContent = note;
}
function render() {
  const table = $('#wl-tbl'), body = table.tBodies[0];
  const data = rowsData(Date.now());
  const keyf = {sym:r=>r.s,last:r=>r.q?.last ?? -Infinity,chg:r=>r.q?.changePct ?? -Infinity,pe:r=>r.q?.pe ?? -Infinity,pl:r=>plOf(r) ?? -Infinity};
  data.sort((a,b) => {
    const x=keyf[sort.k](a), y=keyf[sort.k](b);
    return (x > y ? 1 : x < y ? -1 : a.s.localeCompare(b.s)) * sort.d;
  });
  for (const header of table.querySelectorAll('th[data-k]')) {
    const active = sort.k === header.dataset.k;
    header.setAttribute('aria-sort',active ? sort.d > 0 ? 'ascending' : 'descending' : 'none');
    header.querySelector('button').textContent = header.dataset.label + (active ? sort.d > 0 ? ' ▲' : ' ▼' : '');
  }
  const symbols = new Set(data.map(item=>item.s));
  for (const [symbol,row] of rowElements) {
    if (!symbols.has(symbol)) { row.remove(); rowElements.delete(symbol); }
  }
  const editing = body.contains(document.activeElement) && document.activeElement.matches('.pos-sh,.pos-co');
  const rows = data.map(item => {
    const row = rowFor(item.s);
    paintRow(row,item);
    if (editing && row.parentNode !== body) body.append(row);
    return row;
  });
  if (!editing && rows.some((row,i)=>row !== body.children[i])) body.replaceChildren(...rows);
  const liveCount = data.filter(item=>item.q?.live).length;
  const status = liveCount ? `Finnhub IEX · ${liveCount} mã đang có giao dịch trực tiếp` :
    sessionOpen === false ? 'Phiên chính tại Mỹ đã đóng' :
    snapshotMeta.stale ? 'Đang dùng báo giá gần nhất đã lưu' :
    'Đang hiển thị báo giá mới nhất từ CNBC';
  const label = !data.length ? 'Thêm mã để theo dõi báo giá' : data.some(item=>item.q) ? status :
    snapshotMeta.timeError ? 'Chưa nhận được báo giá' : 'Đang chờ báo giá';
  if ($('#wl-time').textContent !== label) $('#wl-time').textContent = label;
  paintPortfolio(data);
}
function scheduleRender() {
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => { paintQueued = false; render(); });
}
function subscribe(symbols) {
  const entries = symbols.map(s=>[s.replace('-','.'),s]).filter(([s])=>/^[A-Z]{1,5}(\.[A-Z])?$/.test(s)).slice(0,30);
  const next = new Map(entries);
  if (subscriptions.size === next.size && [...next].every(([ticker,symbol])=>subscriptions.get(ticker) === symbol)) return;
  subscriptions = next;
  tradeTimes.clear();
  streamState = '';
  sessionOpen = undefined;
  if (PW.live.es) { PW.live.es.close(); PW.live.es = null; }
  clearTimeout(PW.live.t);
  PW.live.syms.clear();
  if (subscriptions.size) PW.liveWatch([...subscriptions.keys()]);
}
PW.liveListen(payload => {
  if (payload.state) streamState = payload.state;
  if (typeof payload.session === 'boolean') sessionOpen = payload.session;
  if (payload.enabled === false) streamState = 'disabled';
  if (streamState !== 'live' || sessionOpen !== true) tradeTimes.clear();
  else {
    const now = Date.now();
    for (const [symbol,tick] of Object.entries(payload.items || {})) {
      const key = subscriptions.get(symbol);
      if (!key || !tick || tick.reg !== true || !tick.src || tick.src === 'rest' ||
          !Number.isFinite(tick.p) || tick.p <= 0 || !recent(tick.t,now)) continue;
      const previous = tradeTimes.get(key);
      if (previous && (tick.t < previous.t || (tick.t === previous.t && tick.seq <= previous.seq))) continue;
      tradeTimes.set(key,tick);
    }
  }
  scheduleRender();
});
async function refresh() {
  const symbols = PW.watch.get();
  const request = ++refreshId;
  const signature = symbols.join(',');
  subscribe(symbols);
  render();
  if (!symbols.length) return;
  try {
    const next = await PW.quoteMap(symbols);
    if (request !== refreshId || PW.watch.get().join(',') !== signature) return;
    snapshots = next;
    const meta = PW.meta[quotesPath] || {};
    snapshotMeta = {...meta,stale:meta.stale === '1'};
    render();
  } catch {
    if (request !== refreshId) return;
    snapshotMeta = {...snapshotMeta,stale:true,timeError:true};
    render();
  }
}
function chart(s) {
  selected = s; $('#wl-chart-title').textContent = 'Biểu đồ – ' + s;
  PW.tv('wl-chart', 'advanced-chart', { symbol: s.replace('.', '-') === 'BRK-B' ? 'NYSE:BRK.B' : s, interval: 'D', timezone: 'America/New_York', style: '1', allow_symbol_change: true, support_host: 'https://www.tradingview.com' });
}
document.addEventListener('click', (e) => {
  const th = e.target.closest('th[data-k]'); if (th) { sort = { k: th.dataset.k, d: sort.k === th.dataset.k ? -sort.d : 1 }; render(); return; }
  const rm = e.target.closest('.rm'); if (rm) { PW.watch.remove(rm.dataset.s); PW.positions.set(PW.positions.get().filter((p) => p.s !== rm.dataset.s)); refresh(); return; }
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
$('#wl-tbl').addEventListener('focusout', scheduleRender);
window.addEventListener('storage', (event) => {
  if (event.key === 'pw.watchlist' || event.key === null) refresh();
  else if (event.key === 'pw.positions') render();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
chart(PW.watch.get()[0] || 'SPY');
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 10000);
setInterval(() => { if (!document.hidden) render(); }, 5000);
