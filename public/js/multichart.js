/* Đa Biểu Đồ: grid of free TradingView Advanced Chart widgets */
(function () {
  PW.init('charts');
  const $ = PW.$;
  const LS = 'pw.multichart.v1';
  const DEFAULTS = ['SPY', 'QQQ', 'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META'];
  const INTERVALS = [
    ['1', '1 phút'], ['5', '5 phút'], ['15', '15 phút'], ['30', '30 phút'],
    ['60', '1 giờ'], ['120', '2 giờ'], ['240', '4 giờ'], ['D', 'Ngày'], ['W', 'Tuần'], ['M', 'Tháng'],
  ];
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
      cells: DEFAULTS.map((s) => ({ symbol: s, interval: 'D' })),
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
      state.cells.push({ symbol: s, interval: state.interval || 'D' });
    }
  }

  function tvSymbol(sym) {
    const s = String(sym || 'SPY').trim().toUpperCase().replace(/\//g, '.');
    if (s === 'BRK-B' || s === 'BRK.B') return 'NYSE:BRK.B';
    if (s === 'BRK-A' || s === 'BRK.A') return 'NYSE:BRK.A';
    return s.replace('-', '.');
  }

  function mount(i) {
    const cell = state.cells[i]; if (!cell) return;
    const el = document.getElementById('mc-tv-' + i); if (!el) return;
    const dark = document.documentElement.dataset.theme !== 'light';
    PW.tv(el, 'advanced-chart', {
      autosize: true,
      symbol: tvSymbol(cell.symbol),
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

  function intSelect(cur) {
    return INTERVALS.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('');
  }

  function render() {
    ensureCells();
    const n = countOf(state.layout);
    grid.dataset.layout = state.layout;
    bar.querySelectorAll('.mc-lay').forEach((b) => b.classList.toggle('is-on', b.dataset.lay === state.layout));
    $('#mc-sync-int').checked = !!state.syncInterval;
    $('#mc-sync-sym').checked = !!state.syncSymbol;
    grid.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const c = state.cells[i];
      const el = document.createElement('div');
      el.className = 'mc-cell';
      el.dataset.i = String(i);
      el.innerHTML = `<div class="mc-cell-bar">
        <input class="pw-in mc-sym pw-ac" data-i="${i}" value="${PW.esc(c.symbol)}" spellcheck="false" aria-label="Mã cổ phiếu">
        <select class="pw-in mc-int" data-i="${i}" aria-label="Khung thời gian">${intSelect(c.interval || 'D')}</select>
        <button type="button" class="mc-fs" data-i="${i}" title="Toàn màn hình" aria-label="Toàn màn hình">⛶</button>
      </div><div class="mc-tv" id="mc-tv-${i}"></div>`;
      grid.appendChild(el);
    }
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
      for (let k = 0; k < n; k++) { state.cells[k].symbol = sym; const inp = grid.querySelector('.mc-sym[data-i="' + k + '"]'); if (inp) inp.value = sym; mount(k); }
    } else {
      state.cells[i].symbol = sym;
      const inp = grid.querySelector('.mc-sym[data-i="' + i + '"]'); if (inp && inp.value.toUpperCase() !== sym) inp.value = sym;
      mount(i);
    }
    save();
  }
  function applyInterval(i, iv, fromSync) {
    const n = countOf(state.layout);
    if (state.syncInterval && !fromSync) {
      state.interval = iv;
      for (let k = 0; k < n; k++) { state.cells[k].interval = iv; const sel = grid.querySelector('.mc-int[data-i="' + k + '"]'); if (sel) sel.value = iv; mount(k); }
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
    state = { layout: '4', interval: 'D', syncInterval: false, syncSymbol: false, cells: DEFAULTS.map((s) => ({ symbol: s, interval: 'D' })) };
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
  grid.addEventListener('click', (e) => {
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
