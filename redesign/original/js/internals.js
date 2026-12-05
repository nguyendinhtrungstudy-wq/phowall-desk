PW.init('internals');
const $ = PW.$, esc = PW.esc;
const futTicks = new Map();
function paintFutures(quotes = {}, now = Date.now()) {
  const host = document.getElementById('fut-proxy');
  if (!host) return;
  host.innerHTML = PW.futuresProxyList().map((p) => {
    const fut = PW.q(quotes, p.fut) || {};
    const proxy = PW.proxyQuote(PW.q(quotes, p.etf), futTicks.get(p.etf), now);
    return `<article class="futures-card">` +
      `<a href="/stock.html?symbol=${encodeURIComponent(p.fut)}"><span class="market-card-label">${esc(p.label)} · ${esc(p.name)}</span><span class="market-price">${PW.n(fut.last)}</span><span class="${PW.cls(fut.changePct)}">${PW.pct(fut.changePct)}</span><small class="quote-venue">${esc(PW.FUT_DELAY_LABEL)}</small></a>` +
      `<a class="futures-proxy" href="/stock.html?symbol=${encodeURIComponent(p.etf)}"><span class="market-card-label">${esc(p.etf)}</span><span class="market-price">${PW.n(proxy.last)}</span><span class="${PW.cls(proxy.changePct)}">${PW.pct(proxy.changePct)}</span><small class="quote-venue" data-live="${proxy.live ? '1' : '0'}">${esc(proxy.label)}</small></a>` +
    `</article>`;
  }).join('');
}
async function loadFutures() {
  let root = document.getElementById('root');
  if (root && !document.getElementById('fut-proxy-card')) {
    const card = document.createElement('div');
    card.className = 'pw-card';
    card.id = 'fut-proxy-card';
    card.innerHTML = '<h2>Hợp đồng tương lai và ETF real-time</h2><p class="pw-note">ES, NQ, YM, RTY lấy giá CNBC (~10 phút trễ). Bên cạnh là ETF proxy real-time từ Finnhub, fallback CNBC. Ngoài giờ giao dịch mở rộng của ETF, futures vẫn có thể chạy.</p><div id="fut-proxy" class="futures-cards" aria-label="Hợp đồng tương lai và ETF real-time"></div>';
    const first = root.querySelector('.pw-card');
    root.insertBefore(card, first);
  }
  try {
    const symbols = [...PW.futuresProxyList().map((p) => p.fut), ...PW.PROXY_ETFS];
    const quotes = await PW.quoteMap(symbols);
    paintFutures(quotes);
    loadFutures.last = quotes;
  } catch (e) {
    const host = document.getElementById('fut-proxy');
    if (host && !host.children.length) host.innerHTML = '<p class="pw-note">Chưa tải được giá futures/ETF.</p>';
  }
}
PW.liveWatch(PW.PROXY_ETFS);
PW.liveListen((payload) => {
  if (!payload?.items) { if (loadFutures.last) paintFutures(loadFutures.last); return; }
  const now = Date.now();
  for (const [symbol, tick] of Object.entries(payload.items)) {
    if (!PW.PROXY_ETFS.includes(symbol) || !tick || !tick.src || tick.src === 'rest') continue;
    if (!Number.isFinite(tick.p) || tick.p <= 0 || !Number.isFinite(tick.t) || now - tick.t > 90000) continue;
    if (tick.t < (futTicks.get(symbol)?.t || 0)) continue;
    futTicks.set(symbol, tick);
  }
  if (loadFutures.last) paintFutures(loadFutures.last);
});
const K = (l, v, sub, cls) => `<div class="pw-kpi"><div class="l">${l}</div><div class="v ${cls || ''}">${v}</div><div class="pw-note" style="margin:2px 0 0">${sub || ''}</div></div>`;
const f1 = (v) => (v == null ? '—' : v.toFixed(1));
function bar(a, b) { const t = a + b || 1; return `<div class="bar2"><i style="width:${a / t * 100}%;background:#16a34a"></i><i style="width:${b / t * 100}%;background:#dc2626"></i></div>`; }
async function load() {
  try {
    const d = await PW.api('/api/internals');
    $('#in-n').textContent = d.universe;
    const open = (d.marketStatus || {}).REG_MKT > d.universe / 2;
    $('#in-status').innerHTML = (open ? '<span class="pw-pill pos">Thị trường đang mở cửa</span>' : '<span class="pw-pill">Thị trường đóng cửa – hiển thị số liệu phiên gần nhất</span>') + ` · ${d.universe} mã tính được`;
    const dp = d.dmaProgress || {};
    const dmaSub = d.above50Pct == null ? `đang tính SMA từ lịch sử (${dp.ready || 0}/${dp.total || '…'} mã)` : `${d.dmaCovered} mã có đủ dữ liệu · tính đến ${d.dmaDate || ''}`;
    $('#in-kpi').innerHTML = [
      K('Advancers / Decliners', `${d.adv} / ${d.dec}`, `${d.unch} đứng giá · A−D = ${d.adLine > 0 ? '+' : ''}${d.adLine}`, PW.cls(d.adLine)) + '',
      K('% mã tăng giá', f1(d.advPct) + '%', bar(d.adv, d.dec)),
      K('Up / Down volume', f1(d.upDownVol) + 'x', `Up ${PW.big(d.upVol).replace('$', '')} · Down ${PW.big(d.downVol).replace('$', '')}`, d.upDownVol > 1 ? 'up' : 'down'),
      K('TRIN (Arms) – tự tính', d.trin == null ? '—' : d.trin.toFixed(2), '<1 mua áp đảo · >1 bán áp đảo · =(A/D)/(UpVol/DownVol)', d.trin < 1 ? 'up' : 'down'),
      K('Đỉnh / đáy 52 tuần mới', `${d.newHighs} / ${d.newLows}`, `Cách đỉnh ≤2%: ${d.near52High} · cách đáy ≤2%: ${d.near52Low}`),
      K('% mã trên giá mở cửa', f1(d.aboveOpenPct) + '%', 'thay cho VWAP (không có VWAP miễn phí)'),
      K('% trên SMA 50 ngày', d.above50Pct == null ? '…' : f1(d.above50Pct) + '%', dmaSub),
      K('% trên SMA 200 ngày', d.above200Pct == null ? '…' : f1(d.above200Pct) + '%', dmaSub),
    ].join('');
    $('#in-sec').innerHTML = '<thead><tr><th>Ngành</th><th>Tăng</th><th>Giảm</th><th>% tăng</th><th>TB %</th><th style="width:140px"></th></tr></thead><tbody>' +
      d.sectors.sort((a, b) => b.avg - a.avg).map((s) => `<tr><td class="l">${esc(s.sector)}</td><td class="up">${s.adv}</td><td class="down">${s.dec}</td><td>${(s.adv / s.n * 100).toFixed(0)}%</td><td class="${PW.cls(s.avg)}">${PW.pct(s.avg)}</td><td>${bar(s.adv, s.dec)}</td></tr>`).join('') + '</tbody>';
    const mv = (a) => '<table class="pw-tbl"><tbody>' + a.map((x) => `<tr><td><a href="/stock.html?symbol=${x.s}">${x.s}</a></td><td class="l"><span class="pw-note">${esc(x.n)}</span></td><td class="${PW.cls(x.cp)}">${PW.pct(x.cp)}</td></tr>`).join('') + '</tbody></table>';
    $('#in-movers').innerHTML = `<div class="pw-grid c2"><div><b class="up">Tăng mạnh</b>${mv(d.topUp)}</div><div><b class="down">Giảm mạnh</b>${mv(d.topDown)}</div></div>`;
    $('#in-notes').innerHTML = [
      'Toàn bộ chỉ số do máy chủ tự tính từ báo giá CNBC của các thành phần S&P 500 (danh sách từ Wikipedia) và Nasdaq-100 (Nasdaq). Mã không có giá hợp lệ bị bỏ qua, không bù số liệu.',
      'TICK và ADD (NYSE) không có nguồn miễn phí/công khai – không hiển thị. A−D ở đây là của rổ ~500 mã, không phải toàn sàn NYSE.',
      'TRIN = (Advancers/Decliners) ÷ (Up volume/Down volume) tính trên rổ S&P 500 + Nasdaq-100.',
      'SMA 50/200 tính từ lịch sử giá Nasdaq (cuối ngày) và so với giá hiện tại; lần khởi động đầu cần vài phút để nạp ~500 mã.',
      'Biểu đồ trong phiên chỉ có khi máy chủ chạy trong giờ giao dịch (9:30–16:00 ET, giờ VN 20:30–03:00 hoặc 21:30–04:00 tuỳ DST): mỗi phút ghi 1 mẫu vào data/internals-YYYY-MM-DD.json.',
    ].map((x) => `<li>${x}</li>`).join('');
  } catch (e) { $('#in-kpi').innerHTML = `<div class="pw-err">Không tính được Market Internal: ${esc(e.message)}</div>`; }
  try {
    const h = await PW.api('/api/internals/history'); const s = (h.samples || []).filter((x) => x.open);
    const mk = (id, title, ys, o = {}) => `<div><div class="pw-note" style="margin:0 0 4px"><b>${title}</b></div><canvas id="${id}"></canvas></div>`;
    if (s.length < 2) { $('#in-charts').innerHTML = `<div class="pw-note" style="grid-column:1/-1">Chưa đủ mẫu trong phiên (${s.length} mẫu trong giờ mở cửa${h.day ? (I18N.lang === 'en' ? ', day ' : ', ngày ') + h.day : ''}). Máy chủ ghi mỗi phút khi thị trường mở – biểu đồ sẽ tự xuất hiện ≥2 mẫu. Thị trường đóng cửa nên không có dữ liệu trong phiên để vẽ.</div>`; return; }
    $('#in-charts').innerHTML = [['i1', '% mã tăng giá'], ['i2', 'A − D'], ['i3', 'Up/Down volume'], ['i4', 'TRIN'], ['i5', '% trên giá mở cửa'], ['i6', 'Đỉnh − đáy 52 tuần mới']].map(([i, t]) => mk(i, t)).join('');
    const xs = s.map((x) => new Date(x.t * 1000).toLocaleTimeString(I18N.loc(), { hour: '2-digit', minute: '2-digit' }));
    const L = (id, key, color, fmt) => { const ys = s.map((x) => x[key]); if (ys.some((v) => v == null)) return; Charts.line($('#' + id), xs, ys, { height: 200, color, fmt }); };
    L('i1', 'advPct', '#16a34a', (v) => v.toFixed(0) + '%'); L('i2', 'adLine', '#2563eb'); L('i3', 'upDownVol', '#7c3aed', (v) => v.toFixed(2)); L('i4', 'trin', '#dc2626', (v) => v.toFixed(2)); L('i5', 'aOpen', '#0891b2', (v) => v.toFixed(0) + '%');
    Charts.line($('#i6'), xs, s.map((x) => x.nh - x.nl), { height: 200, color: '#d97706' });
  } catch (e) { $('#in-charts').innerHTML = `<div class="pw-err">${esc(e.message)}</div>`; }
}
load(); loadFutures(); setInterval(load, 20000); setInterval(loadFutures, 15000); PW.rerender = () => { load(); loadFutures(); };
