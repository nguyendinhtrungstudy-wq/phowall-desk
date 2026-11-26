/* Đa Biểu Đồ: grid of charts. Each cell: 'Real-time' (Lightweight Charts + Finnhub live) or 'TradingView' (free Advanced Chart widget) */
(function () {
  PW.init('charts');
  const $ = PW.$;
  const LS = 'pw.multichart.v1';
  const DEFAULTS = ['SPY', 'QQQ', 'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META'];
  const INTERVALS = [
    ['1', '1 phút'], ['5', '5 phút'], ['15', '15 phút'], ['30', '30 phút'],
    ['60', '1 giờ'], ['120', '2 giờ'], ['240', '4 giờ'], ['D', 'Ngày'], ['W', 'Tuần'], ['M', 'Tháng'],
  ];
  const RT_IV = ['1', '5', '15', '30', '60', 'D', 'W'];
  const RT_LABEL = { 1: '1 phút', 5: '5 phút', 15: '15 phút', 30: '30 phút', 60: '1 giờ', D: 'Ngày', W: 'Tuần' };
  const rtIv = (iv) => { const t = PW.RT.TV2TF[iv]; return t ? PW.RT.TF2TV[t] : 'D'; };
  const rts = {};   // cell index -> RTChart
  const LAYOUTS = [
    { id: '1', n: 1, label: '1 biểu đồ' },
    { id: '2h', n: 2, label: '2 ngang' },
    { id: '2v', n: 2, label: '2 dọc' },
    { id: '3', n: 3, label: '3 biểu đồ' },
    { id: '4', n: 4, label: '4 (2×2)' },
    { id: '6', n: 6, label: '6 biểu đồ' },
    { id: '8', n: 8, label: '8 biểu đồ' },
  ];
  const ICONS = {
    1: '<svg viewBox="0 0 22 16"><rect x="1.5" y="1.5" width="19" height="13" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    '2h': '<svg viewBox="0 0 22 16"><rect x="1.5" y="1.5" width="8.5" height="13" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="12" y="1.5" width="8.5" height="13" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    '2v': '<svg viewBox="0 0 22 16"><rect x="1.5" y="1.5" width="19" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="1.5" y="9" width="19" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    3: '<svg viewBox="0 0 22 16"><rect x="1.5" y="1.5" width="10" height="13" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="13" y="1.5" width="7.5" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="13" y="9" width="7.5" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    4: '<svg viewBox="0 0 22 16"><rect x="1.5" y="1.5" width="8.5" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="12" y="1.5" width="8.5" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="1.5" y="9" width="8.5" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="12" y="9" width="8.5" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    6: '<svg viewBox="0 0 22 16"><g fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.2" y="1.5" width="5.8" height="5.5" rx=".8"/><rect x="8.1" y="1.5" width="5.8" height="5.5" rx=".8"/><rect x="15" y="1.5" width="5.8" height="5.5" rx=".8"/><rect x="1.2" y="9" width="5.8" height="5.5" rx=".8"/><rect x="8.1" y="9" width="5.8" height="5.5" rx=".8"/><rect x="15" y="9" width="5.8" height="5.5" rx=".8"/></g></svg>',
    8: '<svg viewBox="0 0 22 16"><g fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.1" y="1.5" width="4.2" height="5.5" rx=".6"/><rect x="6.3" y="1.5" width="4.2" height="5.5" rx=".6"/><rect x="11.5" y="1.5" width="4.2" height="5.5" rx=".6"/><rect x="16.7" y="1.5" width="4.2" height="5.5" rx=".6"/><rect x="1.1" y="9" width="4.2" height="5.5" rx=".6"/><rect x="6.3" y="9" width="4.2" height="5.5" rx=".6"/><rect x="11.5" y="9" width="4.2" height="5.5" rx=".6"/><rect x="16.7" y="9" width="4.2" height="5.5" rx=".6"/></g></svg>',
  };

  function load() {
    try {
      const j = JSON.parse(localStorage.getItem(LS) || 'null');
      if (j && j.layout && Array.isArray(j.cells)) return j;
    } catch {}
    return {
      layout: '4', interval: 'D', syncInterval: false, syncSymbol: false,
      cells: DEFAULTS.map((s) => ({ symbol: s, interval: 'D', mode: 'rt' })),
    };
  }
  function save() { try { localStorage.setItem(LS, JSON.stringify(state)); } catch {} }

  let state = load();
  const grid = $('#mc-grid');
  const bar = $('#mc-layouts');

  function countOf(id) { return (LAYOUTS.find((l) => l.id === id) || LAYOUTS[4]).n; }

  function ensureCells() {
    const n = countOf(state.layout);
    while (state.cells.length < n) {
      const s = DEFAULTS[state.cells.length % DEFAULTS.length];
      state.cells.push({ symbol: s, interval: state.interval || 'D', mode: 'rt' });
    }
  }

  function tvSymbol(sym) {
    const s = String(sym || 'SPY').trim().toUpperCase().replace(/\//g, '.');
    const safe = PW.tvSafe ? PW.tvSafe(s) : undefined;
    if (safe === null) return null;
    if (safe) return safe;
    if (s === 'BRK-B' || s === 'BRK.B') return 'NYSE:BRK.B';
    if (s === 'BRK-A' || s === 'BRK.A') return 'NYSE:BRK.A';
    return s.replace('-', '.');
  }

  function killRt(i) { if (rts[i]) { rts[i].destroy(); delete rts[i]; } }
  function mount(i) {
    const cell = state.cells[i]; if (!cell) return;
    const el = document.getElementById('mc-tv-' + i); if (!el) return;
    if (cell.mode !== 'tv') {
      if (!window.LightweightCharts || !PW.RTChart) { el.innerHTML = '<div class="pw-err" style="padding:14px">Không tải được thư viện biểu đồ real-time (Lightweight Charts). Kiểm tra mạng rồi tải lại, hoặc chuyển ô này sang TradingView.</div>'; return; }
      const tf = PW.RT.TV2TF[cell.interval] || '1D';
      if (rts[i] && rts[i].el === el) { rts[i].setSymbol(cell.symbol); rts[i].setTf(tf); return; }
      killRt(i); el.innerHTML = '';
      rts[i] = new PW.RTChart(el, { symbol: cell.symbol, tf, showSymbol: false, showTf: false, ind: cell.ind, onInd: (ind) => { cell.ind = ind; save(); } });
      return;
    }
    killRt(i); el.innerHTML = '';
    const tvs = tvSymbol(cell.symbol);
    if (!tvs) {
      el.innerHTML = '<div class="pw-note" style="padding:14px">Widget TradingView miễn phí không hỗ trợ mã ' + PW.esc(cell.symbol) + ' (sẽ hiện dấu lỗi). Chuyển sang chế độ Real-time, hoặc chọn một mã cổ phiếu / ETF Mỹ (ví dụ SPY, QQQ).</div>';
      return;
    }
    const dark = document.documentElement.dataset.theme !== 'light';
    PW.tv(el, 'advanced-chart', {
      autosize: true,
      symbol: tvs,
      interval: cell.interval || 'D',
      timezone: 'America/New_York',
      theme: dark ? 'dark' : 'light',
      colorTheme: dark ? 'dark' : 'light',
      style: '1',
      locale: 'en',
      hide_top_toolbar: false,
      hide_side_toolbar: false,
      hide_legend: false,
      allow_symbol_change: true,
      withdateranges: true,
      save_image: true,
      calendar: false,
      support_host: 'https://www.tradingview.com',
    }, '100%');
  }

  function intSelect(cur, mode) {
    const list = mode === 'tv' ? INTERVALS : RT_IV.map((v) => [v, RT_LABEL[v]]);
    return list.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('');
  }

  function render() {
    ensureCells();
    const n = countOf(state.layout);
    grid.dataset.layout = state.layout;
    bar.querySelectorAll('.mc-lay').forEach((b) => b.classList.toggle('is-on', b.dataset.lay === state.layout));
    $('#mc-sync-int').checked = !!state.syncInterval;
    $('#mc-sync-sym').checked = !!state.syncSymbol;
    Object.keys(rts).forEach((k) => killRt(k));
    grid.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const c = state.cells[i];
      if (!c.mode) c.mode = 'rt';
      if (c.mode !== 'tv') c.interval = rtIv(c.interval || 'D');
      const el = document.createElement('div');
      el.className = 'mc-cell';
      el.dataset.i = String(i);
      el.innerHTML = `<div class="mc-cell-bar">
        <input class="pw-in mc-sym pw-ac" data-i="${i}" value="${PW.esc(c.symbol)}" spellcheck="false" aria-label="Mã cổ phiếu">
        <select class="pw-in mc-int" data-i="${i}" aria-label="Khung thời gian">${intSelect(c.interval || 'D', c.mode)}</select>
        <span class="mc-mode" role="group" aria-label="Chế độ biểu đồ"><button type="button" class="mc-md${c.mode !== 'tv' ? ' is-on' : ''}" data-i="${i}" data-m="rt" title="Nến real-time: giá đẩy trực tiếp từ Finnhub (IEX), không trễ 15 phút"><span class="l">Real-time</span><span class="s">RT</span></button><button type="button" class="mc-md${c.mode === 'tv' ? ' is-on' : ''}" data-i="${i}" data-m="tv" title="Widget TradingView đầy đủ thanh vẽ + chỉ báo (giá có thể trễ ~15 phút)"><span class="l">TradingView</span><span class="s">TV</span></button></span>
        <button type="button" class="mc-fs" data-i="${i}" title="Toàn màn hình" aria-label="Toàn màn hình">⛶</button>
      </div><div class="mc-tv" id="mc-tv-${i}"></div>`;
      grid.appendChild(el);
    }
    if (PW.liveWatch) PW.liveWatch(state.cells.slice(0, n).filter((c) => c.mode !== 'tv').map((c) => c.symbol.replace('-', '.')));
    for (let i = 0; i < n; i++) mount(i);
    if (PW.ac && PW.ac.bind) {
      PW.$$('.mc-sym').forEach((inp) => PW.ac.bind(inp, { onSelect: (s, el) => applySymbol(+el.dataset.i, s) }));
    }
    save();
  }

  function applySymbol(i, sym, fromSync) {
    sym = String(sym || '').trim().toUpperCase(); if (!sym) return;
    const n = countOf(state.layout);
    if (state.syncSymbol && !fromSync) {
      for (let k = 0; k < n; k++) { state.cells[k].symbol = sym; if (PW.liveWatch && state.cells[k].mode !== 'tv') PW.liveWatch([sym.replace('-', '.')]); const inp = grid.querySelector('.mc-sym[data-i="' + k + '"]'); if (inp) inp.value = sym; mount(k); }
    } else {
      state.cells[i].symbol = sym;
      if (PW.liveWatch && state.cells[i].mode !== 'tv') PW.liveWatch([sym.replace('-', '.')]);
      const inp = grid.querySelector('.mc-sym[data-i="' + i + '"]'); if (inp && inp.value.toUpperCase() !== sym) inp.value = sym;
      mount(i);
    }
    save();
  }
  function applyInterval(i, iv, fromSync) {
    const n = countOf(state.layout);
    if (state.syncInterval && !fromSync) {
      state.interval = iv;
      for (let k = 0; k < n; k++) { const c = state.cells[k]; c.interval = c.mode === 'tv' ? iv : rtIv(iv); const sel = grid.querySelector('.mc-int[data-i="' + k + '"]'); if (sel) sel.value = c.interval; mount(k); }
    } else {
      state.cells[i].interval = iv; mount(i);
    }
    save();
  }

  bar.innerHTML = LAYOUTS.map((l) => `<button type="button" class="mc-lay" data-lay="${l.id}" title="${l.label}" aria-label="${l.label}">${ICONS[l.id]}</button>`).join('');
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('.mc-lay'); if (!b) return;
    state.layout = b.dataset.lay; render();
  });
  $('#mc-sync-int').addEventListener('change', (e) => {
    state.syncInterval = e.target.checked;
    if (state.syncInterval) applyInterval(0, state.cells[0].interval || 'D');
    save();
  });
  $('#mc-sync-sym').addEventListener('change', (e) => {
    state.syncSymbol = e.target.checked;
    if (state.syncSymbol) applySymbol(0, state.cells[0].symbol);
    save();
  });
  $('#mc-reset').addEventListener('click', () => {
    state = { layout: '4', interval: 'D', syncInterval: false, syncSymbol: false, cells: DEFAULTS.map((s) => ({ symbol: s, interval: 'D', mode: 'rt' })) };
    render();
  });

  grid.addEventListener('change', (e) => {
    const int = e.target.closest('.mc-int');
    if (int) applyInterval(+int.dataset.i, int.value);
    const sym = e.target.closest('.mc-sym');
    if (sym) applySymbol(+sym.dataset.i, sym.value);
  });
  grid.addEventListener('keydown', (e) => {
    const inp = e.target.closest('.mc-sym');
    if (!inp || e.key !== 'Enter') return;
    e.preventDefault();
    applySymbol(+inp.dataset.i, inp.value);
  });
  function setMode(i, m) {
    const c = state.cells[i]; if (!c || c.mode === m) return;
    c.mode = m; if (m !== 'tv') c.interval = rtIv(c.interval || 'D');
    const cellEl = grid.querySelector('.mc-cell[data-i="' + i + '"]'); if (!cellEl) return;
    cellEl.querySelectorAll('.mc-md').forEach((b) => b.classList.toggle('is-on', b.dataset.m === m || (m === 'rt' && b.dataset.m === 'rt')));
    cellEl.querySelectorAll('.mc-md').forEach((b) => b.classList.toggle('is-on', b.dataset.m === m));
    const sel = cellEl.querySelector('.mc-int'); sel.innerHTML = intSelect(c.interval || 'D', m);
    if (m !== 'tv' && PW.liveWatch) PW.liveWatch([c.symbol.replace('-', '.')]);
    mount(i); save();
  }
  $('#mc-all-rt').addEventListener('click', () => { const n = countOf(state.layout); for (let k = 0; k < n; k++) setMode(k, 'rt'); });
  $('#mc-all-tv').addEventListener('click', () => { const n = countOf(state.layout); for (let k = 0; k < n; k++) setMode(k, 'tv'); });
  grid.addEventListener('click', (e) => {
    const md = e.target.closest('.mc-md'); if (md) { setMode(+md.dataset.i, md.dataset.m); return; }
    const btn = e.target.closest('.mc-fs'); if (!btn) return;
    const cell = btn.closest('.mc-cell'); if (!cell) return;
    const go = cell.requestFullscreen || cell.webkitRequestFullscreen;
    if (document.fullscreenElement === cell) { document.exitFullscreen && document.exitFullscreen(); }
    else if (go) go.call(cell);
  });
  document.addEventListener('fullscreenchange', () => {
    const el = document.fullscreenElement;
    if (el && el.classList.contains('mc-cell')) mount(+el.dataset.i);
    else { const n = countOf(state.layout); for (let i = 0; i < n; i++) mount(i); }
  });

  document.addEventListener('pw:theme', () => render());
  PW.rerender = render;
  render();
})();
