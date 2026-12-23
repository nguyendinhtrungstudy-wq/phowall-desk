/* Phố Wall Desk - shared UI: header, footer, theme, search, helpers */
(function () {
  const PW = (window.PW = {});
  const $ = (s, r = document) => r.querySelector(s);
  PW.$ = $; PW.$$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- helpers ---------- */
  PW.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  PW.meta = {};
  const FRESH = { realtime: ['Real-time', 'rt'], closed: ['Real-time · thị trường đang đóng cửa', 'closed'], delayed: ['Trễ ~15 phút', 'dl'], eod: ['Cuối ngày', 'eod'],
    daily: ['Cuối ngày / cập nhật theo ngày', 'eod'], quarterly: ['Theo quý', 'q'], news: ['Gần real-time (RSS, trễ ~1–2 phút)', 'rt'] };
  const fmtT = (s) => {
    if (!s) return '—';
    const d = new Date(s); if (isNaN(d)) return s;
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
    return dateOnly ? d.toLocaleDateString('vi-VN') : d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: '2-digit' });
  };
  PW.errText = (e, fallback) => {
    const fb = fallback || 'Không tải được dữ liệu. Thử tải lại trang.';
    if (e == null || e === '') return fb;
    const raw = typeof e === 'string' ? e : (e.message || e.error || e.statusText || '');
    const t = String(raw).trim();
    if (!t || t === 'undefined' || t === 'null') return fb;
    if (/HTTP\s*Error\s*\d+|status code\s*\d+|\bHTTP\s*[45]\d\d\b|\bForbidden\b|\b403\b/i.test(t)) {
      return fallback || 'Nguồn dữ liệu đang từ chối truy cập. Thử lại sau, hoặc xem số liệu đã lưu nếu trang còn hiển thị.';
    }
    if (typeof e === 'string') return t;
    return t;
  };
  PW.paintBadges = (base) => PW.$$('[data-badge="' + base + '"]').forEach((el) => {
    const m = PW.meta[base]; if (!m) return;
    if (m.loading && !m.error) { el.className = 'pw-badge dl'; el.innerHTML = '<i class="dot"></i>Đang tải dữ liệu…'; return; }
    if (m.error) { el.className = 'pw-badge err'; el.innerHTML = '<i class="dot"></i>' + PW.esc(PW.errText(m.error, 'Không tải được dữ liệu')); return; }
    const pair = FRESH[m.fresh];
    const lab = (pair && pair[0]) || (m.fresh && m.fresh !== 'undefined' ? m.fresh : 'Nguồn');
    const k = (pair && pair[1]) || 'eod';
    const age = +m.age || 0, stale = m.stale === '1';
    el.className = 'pw-badge ' + (stale ? 'err' : k);
    el.innerHTML = '<i class="dot"></i>' + (stale ? '⚠ DỮ LIỆU CŨ ' + Math.round(age / 60) + ' phút (nguồn đang lỗi) · ' : '<b>' + lab + '</b> · ') +
      PW.esc(m.source || '') + (m.dataTime ? ' · dữ liệu lúc ' + fmtT(m.dataTime) : '') + (m.note ? ' · ' + PW.esc(m.note) : '');
  });
  PW.api = async (path, opt) => {
    const base = path.split('?')[0];
    const tries = (opt && opt.tries) || 6;
    const retryMs = (opt && opt.retryMs) || 2000;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(path);
        const raw = await r.text();
        let j = null;
        try { j = raw ? JSON.parse(raw) : {}; } catch (e) { j = null; }
        if (r.status === 202 || (j && j.loading)) {
          const msg = (j && (j.error || j.message)) || 'Đang tải dữ liệu…';
          PW.meta[base] = { loading: true };
          PW.paintBadges(base);
          last = Object.assign(new Error(msg), { loading: true });
          if (i < tries - 1) { await sleep(retryMs); continue; }
          PW.meta[base] = { error: msg };
          PW.paintBadges(base);
          throw last;
        }
        if (!r.ok || j == null) {
          const retryable = [502, 503, 504, 524].includes(r.status);
          let msg;
          if (j && (j.error || j.message)) msg = j.error || j.message;
          else if (retryable) msg = 'Máy chủ đang lấy dữ liệu hoặc hết thời gian chờ (HTTP ' + r.status + '). Thử lại sau vài giây.';
          else if (r.statusText && String(r.statusText).trim()) msg = r.statusText;
          else msg = 'Lỗi máy chủ HTTP ' + r.status + (j == null ? ' (phản hồi không phải JSON)' : '');
          msg = PW.errText(msg);
          if (retryable && i < Math.min(3, tries) - 1) {
            PW.meta[base] = { loading: true };
            PW.paintBadges(base);
            last = new Error(msg);
            await sleep(retryMs);
            continue;
          }
          PW.meta[base] = { error: msg };
          PW.paintBadges(base);
          throw new Error(msg);
        }
        const h = (k) => r.headers.get(k);
        PW.meta[base] = { source: h('X-PW-Source'), fresh: h('X-PW-Fresh'), dataTime: h('X-PW-Data-Time'), fetched: h('X-PW-Fetched'), age: h('X-PW-Age'), stale: h('X-PW-Stale'), note: decodeURIComponent(h('X-PW-Note') || '') };
        PW.paintBadges(base);
        return j;
      } catch (e) {
        if (e && e.message && PW.meta[base] && PW.meta[base].error && !e.loading) throw e;
        const net = !e || e.name === 'TypeError' || /fetch|network|abort|failed|load failed/i.test(e.message || '');
        last = Object.assign(new Error(PW.errText(e, 'Không kết nối được máy chủ')), { loading: !!(e && e.loading) });
        if ((net || (e && e.loading)) && i < tries - 1) {
          PW.meta[base] = { loading: true };
          PW.paintBadges(base);
          await sleep(retryMs);
          continue;
        }
        PW.meta[base] = { error: last.message };
        PW.paintBadges(base);
        throw last;
      }
    }
    throw last || new Error('Không tải được dữ liệu. Thử tải lại trang.');
  };
  PW.fillTv = () => PW.$$('.pw-tvb').forEach((e) => { e.outerHTML = PW.tvBadge; });
  PW.badgeHtml = (base) => '<span class="pw-badge" data-badge="' + base + '"></span>';
  PW.tvBadge = '<span class="pw-badge dl"><i class="dot"></i><b>Trễ ~15 phút</b> · TradingView widget miễn phí (cổ phiếu Mỹ) · tự cập nhật</span>';
  PW.n = (v, d = 2) => (v == null || isNaN(v) ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  PW.pct = (v, d = 2) => (v == null || isNaN(v) ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(d) + '%');
  PW.cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  PW.big = (v) => {
    if (v == null || isNaN(v)) return '—';
    const a = Math.abs(v), s = v < 0 ? '-' : '';
    if (a >= 1e12) return s + '$' + (a / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(0) + 'K';
    return s + '$' + a.toFixed(0);
  };
  PW.ago = (iso) => {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 90) return 'vừa xong';
    if (s < 3600) return Math.round(s / 60) + ' phút trước';
    if (s < 86400) return Math.round(s / 3600) + ' giờ trước';
    return new Date(iso).toLocaleDateString('vi-VN', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  PW.sym = (s) => String(s || '').replace(/^\./, '');
  PW.label = (s) => ({ '.SPX': 'S&P 500', '.IXIC': 'Nasdaq', '.DJI': 'Dow Jones', '.RUT': 'Russell 2000', '.VIX': 'VIX', '.NDX': 'Nasdaq 100' }[s] || s);

  /* ---------- watchlist / positions (localStorage) ---------- */
  const LS = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  PW.watch = {
    get: () => LS('pw.watchlist', ['NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA', 'AVGO', 'MU', 'AMD']),
    set: (a) => localStorage.setItem('pw.watchlist', JSON.stringify([...new Set(a.map((x) => x.toUpperCase()))])),
    add(s) { const a = this.get(); a.push(s.toUpperCase()); this.set(a); },
    remove(s) { this.set(this.get().filter((x) => x !== s.toUpperCase())); },
    has(s) { return this.get().includes(s.toUpperCase()); },
  };
  PW.positions = { get: () => LS('pw.positions', []), set: (a) => localStorage.setItem('pw.positions', JSON.stringify(a)) };

  /* ---------- theme ---------- */
  const applyTheme = (t) => {
    document.documentElement.dataset.theme = t;
    document.documentElement.classList.toggle('dark', t === 'dark');
    const b = $('.theme-toggle'); if (b) b.setAttribute('aria-pressed', t === 'dark');
  };
  applyTheme(localStorage.getItem('pw.theme') || 'light');

  /* ---------- TradingView widget loader ---------- */
  PW.tv = (el, name, config, height) => {
    if (typeof el === 'string') el = document.getElementById(el);
    if (!el) return;
    const dark = document.documentElement.dataset.theme === 'dark';
    el.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'tradingview-widget-container';
    wrap.style.cssText = 'width:100%;height:' + (height || '100%');
    const inner = document.createElement('div');
    inner.className = 'tradingview-widget-container__widget';
    inner.style.cssText = 'width:100%;height:calc(100% - 0px)';
    wrap.appendChild(inner);
    const s = document.createElement('script');
    s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-' + name + '.js';
    s.async = true;
    s.text = JSON.stringify(Object.assign({ colorTheme: dark ? 'dark' : 'light', theme: dark ? 'dark' : 'light', isTransparent: false, locale: 'en', width: '100%', height: '100%' }, config));
    wrap.appendChild(s);
    el.appendChild(wrap);
  };

  /* Free TradingView embeds reject some index/yield/FX symbols (red '!').
     undefined = regular stock (caller adds exchange prefix);
     string = a symbol known to render; null = do not embed. */
  PW.tvSafe = (sym) => {
    const s = String(sym || '').trim().toUpperCase();
    const map = {
      '.SPX': 'FOREXCOM:SPXUSD', SPX: 'FOREXCOM:SPXUSD',
      '.NDX': 'NASDAQ:NDX', NDX: 'NASDAQ:NDX',
      '.IXIC': 'NASDAQ:NDX', IXIC: 'NASDAQ:NDX',
      '.DJI': 'FOREXCOM:DJI', DJI: 'FOREXCOM:DJI',
      '.RUT': 'AMEX:IWM', RUT: 'AMEX:IWM',
      '.VIX': null, VIX: null,
      US10Y: null, US2Y: null, US30Y: null, '.DXY': null, DXY: null,
      'FUT:ES': 'AMEX:SPY', 'FUT:NQ': 'NASDAQ:QQQ', 'FUT:YM': 'AMEX:DIA', 'FUT:RTY': 'AMEX:IWM',
      '@GC.1': 'OANDA:XAUUSD', '@SI.1': 'OANDA:XAGUSD',
      '@CL.1': 'AMEX:USO', '@NG.1': 'AMEX:UNG',
      'BTC.CM=': 'BITSTAMP:BTCUSD',
    };
    if (Object.prototype.hasOwnProperty.call(map, s)) return map[s];
    if (s.startsWith('FUT:') || s.startsWith('@') || s.includes('=')) return null;
    return undefined;
  };

  /* ---------- header / footer ---------- */
  const NAV = [
    { id: 'home', label: 'Trang Chủ', href: '/' },
    { id: 'squawk', label: 'Tin Nóng', href: '/squawk.html', live: true },
    { id: 'er', label: 'Lịch ER', href: '/er.html' },
    { id: 'eran', label: 'Phân Tích ER', href: '/er-analysis.html' },
    { id: 'congress', label: 'Giao dịch Quốc hội', href: '/congress.html' },
    { id: 'screener', label: 'Bộ Lọc Cổ Phiếu', href: '/screener.html' },
    { id: 'heatmap', label: 'Bản Đồ Nhiệt', href: '/heatmap.html' },
    { id: 'internals', label: 'Market Internal', href: '/internals.html' },
    { id: 'liquidity', label: 'Liquidity Gauge', href: '/liquidity.html' },
    { id: 'charts', label: 'Đa Biểu Đồ', href: '/charts.html' },
    { id: 'quant', label: 'Quant', href: '/quant.html' },
    { id: 'more', label: 'Công Cụ', items: [
      ['Đa Biểu Đồ', '/charts.html'], ['Tổng Quan Thị Trường', '/market.html'], ['Watchlist & Vị Thế', '/watchlist.html'], ['Tin Tức Mỹ', '/news.html'], ['Lịch Kinh Tế', '/calendar.html'],
      ['GEX & Dynamic Hedging', '/gex.html'], ['Options Flow', '/flow.html'], ['Dòng Tiền Cá Mập (13F)', '/13f.html'],
      ['RRG – Vòng Quay Ngành', '/rrg.html'], ['Dữ Liệu Tài Chính 20 Năm', '/financials.html']] },
  ];
  const chev = '<svg class="chevron" width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const searchSvg = '<svg class="search-icon" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.8"/><path d="M20 20l-3.5-3.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const mark = '<svg viewBox="0 0 24 24" class="brand-mark" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l5-6 4 3 8-9"/><path d="M15 5h5v5"/></svg>';

  function header(active) {
    const menus = NAV.map((m) => m.items
      ? `<div class="nav-menu" data-nav-menu="${m.id}"><button class="nav-trigger ${m.id === active ? 'active' : ''}" aria-expanded="false" aria-haspopup="true"><span class="nav-trigger-label">${m.label}</span>${chev}</button>
          <div class="panel" hidden>${m.items.map(([l, h]) => `<a class="panel-item" href="${h}"><span class="panel-item-label">${l}</span></a>`).join('')}</div></div>`
      : `<div class="nav-menu${m.id==='home'?' nav-home':''}"><a class="nav-trigger ${m.id === active ? 'active' : ''}" href="${m.href}" style="text-decoration:none"><span class="nav-trigger-label">${m.live ? '<span class="sq-dot" style="display:inline-block;margin-right:6px"></span>' : ''}${m.label}</span></a></div>`).join('');
    const sheet = NAV.map((m) => m.items
      ? `<div class="pw-sheet-sec"><div class="pw-sheet-h">${m.label}</div>${m.items.map(([l, h]) => `<a href="${h}">${l}</a>`).join('')}</div>`
      : `<div class="pw-sheet-sec"><a class="pw-sheet-h" href="${m.href}">${m.label}</a></div>`).join('');
    return `<header class="navbar"><div class="navbar-inner">
      <div class="brand"><a class="brand-btn" href="/" aria-label="Trang Chủ" style="text-decoration:none;color:inherit">${mark}<span class="brand-text brand-text--full">PHỐ WALL DESK</span><span class="brand-text brand-text--medium">Phố Wall Desk</span><span class="brand-text brand-text--short">PWD</span></a></div>
      <nav class="nav-desktop" aria-label="Menu">${menus}
        <div class="nav-search"><div class="search-container"><div class="search-box-trigger" id="pw-search-open" title="Tìm mã (Ctrl+K)">${searchSvg}</div></div></div></nav>
      <div class="nav-actions"><div class="nav-actions-desktop"><div class="theme-toggle-wrapper"><button class="theme-toggle" title="Chuyển giao diện sáng/tối" aria-label="Chuyển giao diện" aria-pressed="false"><span class="toggle-track"><span class="toggle-thumb" aria-hidden="true"></span><span class="toggle-icon sun" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></span><span class="toggle-icon moon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/></svg></span></span></button></div></div>
        <div class="nav-actions-mobile"><div class="mobile-search"><div class="search-container"><div class="search-box-trigger pw-search-open2">${searchSvg}<span class="search-placeholder">Tìm kiếm</span></div></div></div>
          <button class="icon-btn burger" aria-label="Mở menu" aria-expanded="false"><span class="burger-line"></span><span class="burger-line"></span></button></div></div>
    </div></header><div class="pw-sheet" id="pw-sheet" hidden>${sheet}<button class="pw-sheet-theme" type="button">Đổi giao diện sáng / tối</button></div>`;
  }
  function footer() {
    return `<footer class="footer"><div class="footer-inner pw-foot">
      <div><strong>PHỐ WALL DESK</strong> – bảng theo dõi chứng khoán Mỹ cá nhân, chạy local, dùng nguồn dữ liệu công khai miễn phí.</div>
      <div class="pw-foot-small">Giá: CNBC (public quote service) · Biểu đồ/heatmap/lịch: TradingView widgets · Tin: CNBC, MarketWatch, Seeking Alpha, Google News · Options/Lịch báo cáo: Nasdaq · 13F, BCTC: SEC EDGAR · Quốc hội: House Clerk.
      Dữ liệu có thể trễ và chỉ mang tính tham khảo, không phải lời khuyên đầu tư.</div></div></footer>`;
  }

  PW.init = (active) => {
    document.body.insertAdjacentHTML('afterbegin', '<div id="pw-hdr"></div>');
    $('#pw-hdr').outerHTML = header(active);
    document.body.insertAdjacentHTML('beforeend', footer());
    applyTheme(document.documentElement.dataset.theme || 'light');
    PW.fillTv();
    if ($('#ticker_tape_widget')) PW.mountTape($('#ticker_tape_widget'));
    // dropdowns
    PW.$$('.nav-menu').forEach((m) => {
      const btn = $('.nav-trigger', m), panel = $('.panel', m);
      if (!panel) return;
      const open = (v) => { panel.hidden = !v; btn.classList.toggle('open', v); btn.setAttribute('aria-expanded', v); };
      m.addEventListener('mouseenter', () => open(true));
      m.addEventListener('mouseleave', () => open(false));
      btn.addEventListener('click', (e) => { e.preventDefault(); open(panel.hidden); });
    });
    $('.theme-toggle').addEventListener('click', toggleTheme);
    $('.pw-sheet-theme').addEventListener('click', toggleTheme);
    const burger = $('.burger'), sheet = $('#pw-sheet');
    burger.addEventListener('click', () => { sheet.hidden = !sheet.hidden; burger.setAttribute('aria-expanded', !sheet.hidden); });
    // search
    const openS = () => PW.openSearch();
    $('#pw-search-open').addEventListener('click', openS);
    $('.pw-search-open2').addEventListener('click', openS);
    document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openS(); } });
  };
  function toggleTheme() {
    const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('pw.theme', t); applyTheme(t);
    document.dispatchEvent(new CustomEvent('pw:theme', { detail: t }));
    // reload TradingView widgets for the new theme
    if (PW.rerender) PW.rerender();
  }

  /* ---------- symbol search modal ---------- */
  PW.openSearch = (onPick) => {
    let m = $('#pw-search-modal');
    if (!m) {
      document.body.insertAdjacentHTML('beforeend', `<div id="pw-search-modal" class="pw-modal" hidden><div class="pw-modal-box">
        <input id="pw-search-input" type="text" placeholder="Nhập mã hoặc tên công ty (VD: NVDA, Tesla, SPY)…" autocomplete="off"><div id="pw-search-res"></div></div></div>`);
      m = $('#pw-search-modal');
      m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') m.hidden = true; });
      let t;
      const paintAc = (r) => {
        $('#pw-search-res').innerHTML = (r || []).map((x, i) => `<a href="#" data-s="${PW.esc(x.symbol)}" class="${i === 0 ? 'is-on' : ''}"><b>${PW.esc(x.symbol)}</b><span>${PW.esc(x.name)}</span><em>${PW.esc(x.exchange || '')}</em></a>`).join('') || '<div class="pw-empty">Không tìm thấy</div>';
      };
      const runAc = async (q) => {
        try {
          if (PW.ac && PW.ac.loaded && PW.ac.list && PW.ac.list.length) { paintAc(PW.ac.filter(q)); return; }
          if (PW.ac && PW.ac.load) { await PW.ac.load(); if (PW.ac.list && PW.ac.list.length) { paintAc(PW.ac.filter(q)); return; } }
          paintAc(await PW.api('/api/search?q=' + encodeURIComponent(q)));
        } catch (e) { $('#pw-search-res').innerHTML = '<div class="pw-empty">Lỗi tìm kiếm</div>'; }
      };
      $('#pw-search-input').addEventListener('input', (e) => {
        clearTimeout(t); const q = e.target.value.trim();
        if (!q) { $('#pw-search-res').innerHTML = ''; return; }
        t = setTimeout(() => runAc(q), 100);
      });
      $('#pw-search-input').addEventListener('keydown', (e) => {
        const items = [...document.querySelectorAll('#pw-search-res a')];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault(); if (!items.length) return;
          const cur = items.findIndex((a) => a.classList.contains('is-on'));
          const next = e.key === 'ArrowDown' ? (cur + 1) % items.length : (cur <= 0 ? items.length - 1 : cur - 1);
          items.forEach((a, i) => a.classList.toggle('is-on', i === next));
          items[next].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          const a = $('#pw-search-res a.is-on') || $('#pw-search-res a');
          if (a) { e.preventDefault(); a.click(); }
          else if (e.target.value.trim()) pick(e.target.value.trim().toUpperCase());
        }
      });
      $('#pw-search-res').addEventListener('click', (e) => { const a = e.target.closest('a'); if (a) { e.preventDefault(); pick(a.dataset.s); } });
    }
    PW._pick = onPick;
    function pick(s) { m.hidden = true; if (PW._pick) PW._pick(s); else location.href = '/stock.html?symbol=' + encodeURIComponent(s); }
    m.hidden = false; $('#pw-search-input').value = ''; $('#pw-search-res').innerHTML = ''; setTimeout(() => $('#pw-search-input').focus(), 30);
  };

  /* ---------- quote cell helpers ---------- */
  PW.quoteMap = async (syms) => PW.api('/api/quotes?symbols=' + encodeURIComponent(syms.join(',')));
  PW.q = (map, s) => { const k = s.startsWith('.') ? s : s.replace('-', '.'); return map[s] || map[k] || map[s.toUpperCase()] || null; };

  /* ---------- live prices: Server-Sent Events fed by Finnhub websocket (optional; silent fallback to polling) ---------- */
  PW.live = { es: null, syms: new Set(), last: {}, off: false, on: false, strip: null };
  const SYM_RE = /^[A-Z]{1,5}(\.[A-Z])?$/;
  PW.liveWatch = (list) => {
    if (PW.live.off || !window.EventSource) return;
    let changed = false;
    (list || []).forEach((s) => { s = String(s).toUpperCase(); if (SYM_RE.test(s) && !PW.live.syms.has(s)) { PW.live.syms.add(s); changed = true; } });
    if (!changed && PW.live.es) return;
    clearTimeout(PW.live.t); PW.live.t = setTimeout(openLive, 500);
  };
  PW.liveStrip = (el, syms) => { PW.live.strip = { el, syms }; PW.liveWatch(syms); };
  const liveSubs = [];
  PW.liveListen = (fn) => { liveSubs.push(fn); return () => { const i = liveSubs.indexOf(fn); if (i >= 0) liveSubs.splice(i, 1); }; };
  const notify = (d) => liveSubs.forEach((f) => { try { f(d); } catch (x) {} });
  function openLive() {
    if (PW.live.off) return;
    if (PW.live.es) PW.live.es.close();
    let es;
    try { es = PW.live.es = new EventSource('/api/live/stream?symbols=' + [...PW.live.syms].slice(0, 40).join(',')); } catch (e) { return; }
    es.addEventListener('snapshot', (e) => { try { const d = JSON.parse(e.data); if (d.enabled === false) { PW.live.off = true; es.close(); liveBadge(false); notify(d); return; } applyLive(d); } catch (x) {} });
    es.addEventListener('tick', (e) => { try { applyLive(JSON.parse(e.data)); } catch (x) {} });
    es.onerror = () => { liveBadge(false); notify({ state: 'error' }); };   // EventSource reconnects by itself; polling keeps working meanwhile
  }
  function liveBadge(on, session) {
    PW.live.on = on;
    const home = !!document.getElementById('live-strip');   // home page shows the badge inside its live strip only
    PW.$$(home ? '#live-strip-badge' : '[data-badge="/api/quotes"]').forEach((el) => {
      let b = el.id === 'live-strip-badge' ? el : (el.nextElementSibling && el.nextElementSibling.classList.contains('pw-live-badge') ? el.nextElementSibling : null);
      if (!on) { if (b) b.hidden = true; return; }
      if (!b) { b = document.createElement('span'); b.className = 'pw-badge rt pw-live-badge'; el.after(b); }
      b.hidden = false;
      b.innerHTML = '<i class="dot"></i><b>Real-time · Finnhub (IEX)</b>' + (session === false ? ' · thị trường đang đóng cửa, chờ giao dịch mới' : ' · giá đẩy trực tiếp');
    });
  }
  function flash(el, dir) { if (!dir) return; el.classList.remove('lv-up', 'lv-down'); void el.offsetWidth; el.classList.add(dir > 0 ? 'lv-up' : 'lv-down'); }
  function setCls(el, v) { el.classList.remove('up', 'down'); const c = PW.cls(v); if (c) el.classList.add(c); }
  function tile(sym) {
    const st = PW.live.strip; if (!st || !st.syms.includes(sym)) return;
    let t = st.el.querySelector('[data-tile="' + sym + '"]');
    if (!t) {
      t = document.createElement('a'); t.className = 'lv-tile'; t.dataset.tile = sym; t.href = '/stock.html?symbol=' + sym;
      t.innerHTML = '<b class="s">' + sym + '</b><span class="p" data-lv="' + sym + '" data-lv-any data-lf="last">—</span><span class="c" data-lv="' + sym + '" data-lv-any data-lf="pct">—</span><em class="x" hidden>ext</em>';
      const order = st.syms.indexOf(sym); let ref = null;
      st.el.querySelectorAll('.lv-tile').forEach((o) => { if (!ref && st.syms.indexOf(o.dataset.tile) > order) ref = o; });
      st.el.insertBefore(t, ref); st.el.hidden = false;
    }
    return t;
  }
  function applyLive(d) {
    notify(d);
    if (d.state === 'live' || d.state === 'connecting') liveBadge(d.state === 'live', d.session);
    const items = d.items || {};
    for (const sym of Object.keys(items)) {
      const it = items[sym]; tile(sym);
      const prev = PW.live.last[sym]; PW.live.last[sym] = it.p;
      const cells = PW.$$('[data-lv="' + sym + '"]'); if (!cells.length) continue;
      const ext = it.reg === false;
      const lastCell = cells.find((c) => c.dataset.lf === 'last' && c.dataset.pc);
      const pc = lastCell ? +lastCell.dataset.pc : it.pc;
      const chg = pc ? it.p - pc : it.chg, pct = pc ? (it.p / pc - 1) * 100 : it.pct;
      const dir = prev != null ? Math.sign(it.p - prev) : 0;
      cells.forEach((c) => {
        if (it.src === 'rest' && !c.hasAttribute('data-lv-any')) return;   // seed value only; tables keep CNBC numbers
        if (ext && !c.hasAttribute('data-lv-any')) return;                  // extended-hours trades never overwrite regular-session cells
        const f = c.dataset.lf;
        if (f === 'last') { c.textContent = PW.n(it.p); flash(c, dir); }
        else if (f === 'chg' && chg != null) { c.textContent = (chg > 0 ? '+' : '') + PW.n(chg); setCls(c, chg); }
        else if (f === 'pct' && pct != null) { c.textContent = PW.pct(pct); setCls(c, pct); }
      });
      const t = PW.live.strip && PW.live.strip.el.querySelector('[data-tile="' + sym + '"] .x'); if (t) t.hidden = !ext;
    }
  }
})();

/* lazily fetch og:image for news items that came without a picture */

/* Vietnamese/English news titles: server translates in the background; this picks the visible text. */
PW.news = {
  KEY: 'pw.newsLang',
  lang() { try { return localStorage.getItem(this.KEY) === 'en' ? 'en' : 'vi'; } catch (e) { return 'vi'; } },
  setLang(l) {
    const lang = l === 'en' ? 'en' : 'vi';
    try { localStorage.setItem(this.KEY, lang); } catch (e) {}
    document.documentElement.dataset.newsLang = lang;
    document.dispatchEvent(new CustomEvent('pw:news-lang', { detail: lang }));
  },
  title(it) { return (this.lang() === 'vi' && it.title_vi) ? it.title_vi : (it.title || ''); },
  summary(it) { return (this.lang() === 'vi' && it.summary_vi) ? it.summary_vi : (it.summary || ''); },
  pending(items) { return this.lang() === 'vi' && (items || []).some((i) => i.title && !i.title_vi); },
  orig(it, nested) { return nested ? '<span class="pw-orig">Bài gốc</span>' : '<a class="pw-orig" href="' + PW.esc(it.link) + '" target="_blank" rel="noopener">Bài gốc</a>'; },
  toggleHtml() {
    const l = this.lang();
    return '<div class="pw-lang" role="group" aria-label="Ngôn ngữ tin tức">' +
      '<button type="button" data-nl="vi"' + (l === 'vi' ? ' class="on"' : '') + '>VI</button>' +
      '<button type="button" data-nl="en"' + (l === 'en' ? ' class="on"' : '') + '>EN</button></div>';
  },
  mount(el, onChange) {
    if (typeof el === 'string') el = document.querySelector(el);
    if (!el) return;
    if (!el.querySelector('.pw-lang')) {
      if (el.matches('.latest-section-header, .sq-head, .pw-row, .pw-card h2, .pw-news-tools')) el.insertAdjacentHTML('beforeend', this.toggleHtml());
      else el.insertAdjacentHTML('afterbegin', '<div class="pw-news-tools">' + this.toggleHtml() + '</div>');
    }
    const paint = () => { const l = this.lang(); el.querySelectorAll('.pw-lang button').forEach((b) => b.classList.toggle('on', b.dataset.nl === l)); };
    if (!el.dataset.nlBound) {
      el.dataset.nlBound = '1';
      el.addEventListener('click', (e) => {
        const b = e.target.closest('.pw-lang button'); if (!b) return;
        e.preventDefault(); e.stopPropagation();
        this.setLang(b.dataset.nl); paint();
        if (typeof onChange === 'function') onChange(b.dataset.nl);
      });
      document.addEventListener('pw:news-lang', paint);
    }
    paint();
  },
  poll(loadFn, attempts) {
    let n = attempts || 4;
    const tick = async () => {
      if (this.lang() !== 'vi' || n-- <= 0) return;
      await new Promise((r) => setTimeout(r, n === 3 ? 2000 : 3500));
      try { const items = await loadFn(); if (this.pending(items)) tick(); } catch (e) { if (n > 0) tick(); }
    };
    tick();
  }
};
document.documentElement.dataset.newsLang = PW.news.lang();

PW.fillImages = (root) => {
  PW.$$('[data-og]', root).forEach(async (el) => {
    const url = el.dataset.og; el.removeAttribute('data-og');
    try {
      const r = await PW.api('/api/og?url=' + encodeURIComponent(url));
      if (r.image) { el.classList.remove('no-img'); el.textContent = ''; el.innerHTML = '<img src="' + PW.esc(r.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer" style="width:100%;height:100%;object-fit:cover">'; }
    } catch (e) {}
  });
};



/* Scrolling market ticker built from /api/quotes (CNBC), with Finnhub SSE overlay on US stocks. */
PW.TAPE = [
  { s: '.SPX', l: 'S&P 500', href: '/stock.html?symbol=.SPX', title: 'S&P 500 · CNBC, real-time trong giờ giao dịch' },
  { s: '.NDX', l: 'Nasdaq 100', href: '/stock.html?symbol=.NDX', title: 'Nasdaq 100 · CNBC, real-time trong giờ giao dịch' },
  { s: '.DJI', l: 'Dow 30', href: '/stock.html?symbol=.DJI', title: 'Dow Jones · CNBC, real-time trong giờ giao dịch' },
  { s: '.RUT', l: 'Russell 2000', href: '/stock.html?symbol=.RUT', title: 'Russell 2000 · CNBC, real-time trong giờ giao dịch' },
  { s: '.VIX', l: 'VIX', href: '/stock.html?symbol=.VIX', title: 'Chỉ số biến động VIX · CNBC' },
  { s: 'US10Y', l: 'US 10Y', href: '/stock.html?symbol=US10Y', title: 'Lợi suất trái phiếu Mỹ 10 năm · CNBC', yield: 1 },
  { s: '.DXY', l: 'DXY', href: '/stock.html?symbol=.DXY', title: 'Chỉ số USD · CNBC' },
  { s: 'FUT:ES', l: 'ES', href: '/stock.html?symbol=FUT:ES', title: 'Hợp đồng tương lai S&P 500 (ES) · CNBC, trễ ~10 phút' },
  { s: 'FUT:NQ', l: 'NQ', href: '/stock.html?symbol=FUT:NQ', title: 'Hợp đồng tương lai Nasdaq 100 (NQ) · CNBC, trễ ~10 phút' },
  { s: '@CL.1', l: 'Oil', href: '/stock.html?symbol=@CL.1', title: 'Dầu WTI · CNBC' },
  { s: '@GC.1', l: 'Gold', href: '/stock.html?symbol=@GC.1', title: 'Vàng COMEX · CNBC' },
  { s: 'BTC.CM=', l: 'Bitcoin', href: '/stock.html?symbol=BTC.CM=', title: 'Bitcoin/USD · CNBC' },
  { s: 'NVDA', l: 'NVDA', href: '/stock.html?symbol=NVDA', title: 'NVDA · CNBC, phủ Finnhub khi có key', live: 'NVDA' },
  { s: 'AAPL', l: 'AAPL', href: '/stock.html?symbol=AAPL', title: 'AAPL · CNBC, phủ Finnhub khi có key', live: 'AAPL' },
  { s: 'TSLA', l: 'TSLA', href: '/stock.html?symbol=TSLA', title: 'TSLA · CNBC, phủ Finnhub khi có key', live: 'TSLA' },
];
PW.tapeDec = (it, last) => {
  if (it.yield) return 3;
  if (it.s === '.DXY') return 3;
  if (last != null && last < 20) return 3;
  return 2;
};
PW.mountTape = (el) => {
  if (typeof el === 'string') el = document.getElementById(el.replace(/^#/, ''));
  if (!el || el.dataset.tapeOn) return;
  el.dataset.tapeOn = '1';
  el.classList.add('pw-tape');
  el.style.height = '';
  el.title = 'Giá CNBC (real-time trong giờ giao dịch). Cổ phiếu được phủ thêm Finnhub khi đã gắn key. Futures trễ ~10 phút.';
  const items = PW.TAPE;
  const liveSyms = items.filter((i) => i.live).map((i) => i.live);
  const qOf = (map, s) => PW.q(map, s) || map[s] || null;
  const fmtPx = (it, q) => {
    const t = PW.n(q.last, PW.tapeDec(it, q.last));
    return it.yield ? t + '%' : t;
  };
  const tile = (it, q) => {
    const live = it.live || '';
    const lv = live ? ' data-lv="' + live + '" data-lv-any data-pc="' + (q.prevClose ?? '') + '"' : '';
    return '<a class="pw-tape-item" href="' + it.href + '" data-tape="' + PW.esc(it.s) + '"' + (it.title ? ' title="' + PW.esc(it.title) + '"' : '') + '>' +
      '<span class="nm">' + PW.esc(it.l) + '</span>' +
      '<span class="px"' + lv + (live ? ' data-lf="last"' : '') + '>' + fmtPx(it, q) + '</span>' +
      '<span class="ch ' + PW.cls(q.changePct) + '"' + lv + (live ? ' data-lf="pct"' : '') + '>' + PW.pct(q.changePct) + '</span></a>';
  };
  const paint = (map) => {
    const ready = items.filter((it) => { const q = qOf(map, it.s); return q && q.last != null; });
    if (!ready.length) {
      if (!el.querySelector('.pw-tape-item')) el.innerHTML = '<div class="pw-tape-empty">Không tải được bảng giá</div>';
      return;
    }
    const track = el.querySelector('.pw-tape-track');
    if (track && track.querySelectorAll('.pw-tape-seq').length === 2) {
      ready.forEach((it) => {
        const q = qOf(map, it.s);
        if (it.live && PW.live && PW.live.on && PW.live.last[it.live] != null) return;
        el.querySelectorAll('[data-tape="' + it.s.replace(/"/g, '') + '"]').forEach((a) => {
          const px = a.querySelector('.px'); const ch = a.querySelector('.ch'); if (!px || !ch) return;
          const nPx = fmtPx(it, q); const nCh = PW.pct(q.changePct);
          if (px.textContent === nPx && ch.textContent === nCh) return;
          const prev = parseFloat(String(px.textContent).replace(/[%]/g, '').replace(/,/g, ''));
          const dir = (q.last > prev) ? 1 : (q.last < prev) ? -1 : 0;
          px.textContent = nPx; ch.textContent = nCh;
          ch.className = 'ch ' + PW.cls(q.changePct);
          if (dir) { px.classList.remove('lv-up', 'lv-down'); void px.offsetWidth; px.classList.add(dir > 0 ? 'lv-up' : 'lv-down'); }
        });
      });
      return;
    }
    const seq = '<div class="pw-tape-seq">' + ready.map((it) => tile(it, qOf(map, it.s))).join('') + '</div>';
    el.innerHTML = '<div class="pw-tape-track" style="animation-duration:' + Math.max(40, ready.length * 4) + 's">' + seq + seq + '</div>';
  };
  const load = async () => {
    try { paint(await PW.quoteMap(items.map((i) => i.s))); if (liveSyms.length) PW.liveWatch(liveSyms); }
    catch (e) { if (!el.querySelector('.pw-tape-item')) el.innerHTML = '<div class="pw-tape-empty">Không tải được bảng giá</div>'; }
  };
  el.innerHTML = '<div class="pw-tape-empty">Đang tải bảng giá…</div>';
  load();
  setInterval(load, 15000);
};

/* Instant ticker autocomplete on every page (separate from live-price code). */
(function () {
  if (window.PW && PW.ac) return;
  if (document.querySelector('script[src*="autocomplete.js"]')) return;
  var s = document.createElement('script');
  s.src = '/js/autocomplete.js';
  document.head.appendChild(s);
})();
