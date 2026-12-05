/* Phố Wall Desk - shared UI: header, footer, theme, search, helpers */
(function () {
  const PW = (window.PW = {});
  const $ = (s, r = document) => r.querySelector(s);
  PW.$ = $; PW.$$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- helpers ---------- */
  PW.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  PW.articleLink = story => '/article.html#'+new URLSearchParams({
    t:story.title || '',b:story.summary || '',s:story.source || '',d:story.published || '',u:story.link || ''
  }).toString();
  PW.meta = {};
  const FRESH = { realtime: ['Giá thị trường', 'rt'], closed: ['Thị trường đã đóng cửa', 'closed'], delayed: ['Cập nhật định kỳ', 'dl'], eod: ['Cuối ngày', 'eod'],
    daily: ['Cuối ngày / cập nhật theo ngày', 'eod'], quarterly: ['Theo quý', 'q'], news: ['Nguồn tin RSS', 'rt'] };
  const fmtT = (s) => {
    if (!s) return '—';
    const d = new Date(s); if (isNaN(d)) return s;
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
    return dateOnly ? d.toLocaleDateString(I18N.loc()) : d.toLocaleString(I18N.loc(), { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: '2-digit' });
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
  PW.tvBadge = '<span class="pw-badge dl"><i class="dot"></i><b>TradingView</b></span>';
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
    return new Date(iso).toLocaleDateString(I18N.loc(), { day: 'numeric', month: 'short', year: 'numeric' });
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

  /* ---------- shared workspace navigation ---------- */
  PW.init = () => {
    window.Desk.mount();
    PW.fillTv();
    const tape = $('#ticker_tape_widget');
    if (tape) PW.mountTape(tape);
  };
  PW.openSearch = (onPick) => window.Desk.openSearch(onPick);

  /* ---------- quote cell helpers ---------- */
  PW.quoteMap = async (syms) => PW.api('/api/quotes?symbols=' + encodeURIComponent(syms.join(',')));
  PW.q = (map, s) => { const k = s.startsWith('.') ? s : s.replace('-', '.'); return map[s] || map[k] || map[s.toUpperCase()] || null; };

  /* ---------- ES/NQ/YM/RTY futures shown beside their real-time ETF proxies ---------- */
  PW.PROXY_ETFS = ['SPY', 'QQQ', 'DIA', 'IWM'];
  PW.FUTURES_PROXIES = {
    'FUT:ES': { etf: 'SPY', label: 'ES', name: 'S&P 500' },
    'FUT:NQ': { etf: 'QQQ', label: 'NQ', name: 'Nasdaq 100' },
    'FUT:YM': { etf: 'DIA', label: 'YM', name: 'Dow' },
    'FUT:RTY': { etf: 'IWM', label: 'RTY', name: 'Russell 2000' },
  };
  PW.futuresProxyList = () => ['FUT:ES', 'FUT:NQ', 'FUT:YM', 'FUT:RTY'].map((fut) => ({ fut, ...PW.FUTURES_PROXIES[fut] }));
  PW.futuresProxy = (symbol) => PW.FUTURES_PROXIES[String(symbol || '').toUpperCase()] || null;
  PW.FUT_DELAY_LABEL = '~10 phút trễ';
  PW.PROXY_LIVE_LABEL = 'Real-time';
  PW.PROXY_CLOSED_LABEL = 'ETF đã đóng cửa · futures vẫn giao dịch';
  PW.PROXY_CLOSED_SHORT = 'ETF đóng cửa';
  const ETF_HOLIDAYS = new Set([
    '2025-01-01','2025-01-20','2025-02-17','2025-04-18','2025-05-26','2025-06-19','2025-07-04','2025-09-01','2025-11-27','2025-12-25',
    '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
    '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24',
  ]);
  function etParts(now) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(now));
    const get = (type) => parts.find((p) => p.type === type)?.value;
    const weekday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[get('weekday')];
    return { weekday, ymd: get('year') + '-' + get('month') + '-' + get('day'), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
  }
  PW.etfHoursOpen = (now = Date.now()) => {
    const { weekday, ymd, minutes } = etParts(now);
    return weekday >= 1 && weekday <= 5 && !ETF_HOLIDAYS.has(ymd) && minutes >= 4 * 60 && minutes < 20 * 60;
  };
  PW.proxyQuote = (cnbc, tick, now = Date.now()) => {
    const open = PW.etfHoursOpen(now);
    const recentTick = tick && Number.isFinite(tick.p) && tick.p > 0 && Number.isFinite(tick.t)
      && tick.t <= now + 10000 && now - tick.t < 90000 && tick.src && tick.src !== 'rest';
    const ext = cnbc && cnbc.ext && Number.isFinite(Number(cnbc.ext.last)) ? cnbc.ext : null;
    const extLive = !!(ext && ext.type && !/PREV/i.test(String(ext.type)));
    let last, change, changePct, time, source;
    if (open && recentTick) {
      const prior = cnbc?.prevClose > 0 ? cnbc.prevClose : tick.pc;
      return {
        ...cnbc,
        last: tick.p,
        change: prior > 0 ? tick.p - prior : tick.chg,
        changePct: prior > 0 ? (tick.p / prior - 1) * 100 : tick.pct,
        time: tick.t, live: true, open: true, source: 'Finnhub IEX',
        label: PW.PROXY_LIVE_LABEL, shortLabel: PW.PROXY_LIVE_LABEL,
      };
    }
    if (open && extLive) {
      last = Number(ext.last); change = ext.change; changePct = ext.changePct; time = ext.time; source = 'CNBC';
    } else if (cnbc && cnbc.last != null) {
      last = cnbc.last; change = cnbc.change; changePct = cnbc.changePct; time = cnbc.time; source = 'CNBC';
    }
    if (open) return { ...cnbc, last, change, changePct, time, live: false, open: true, source: source || 'CNBC', label: PW.PROXY_LIVE_LABEL, shortLabel: PW.PROXY_LIVE_LABEL };
    return { ...cnbc, last, change, changePct, time, live: false, open: false, source: source || 'CNBC', label: PW.PROXY_CLOSED_LABEL, shortLabel: PW.PROXY_CLOSED_SHORT };
  };
  PW.futuresPairHTML = (opts) => {
    const { fut, etf, futTitle, etfTitle, repeat, compact } = opts;
    const tab = repeat ? ' tabindex="-1"' : '';
    const delay = PW.esc(PW.FUT_DELAY_LABEL);
    return '<span class="' + (compact ? 'tape-pair' : 'futures-card') + '">' +
      '<a data-quote="' + PW.esc(fut) + '" data-role="fut" href="' + PW.esc('/stock.html?symbol=' + fut) + '"' + tab + '>' +
        '<b>' + PW.esc(futTitle) + '</b><span class="tape-num market-price"></span><span data-delta></span>' +
        '<small class="quote-venue" data-venue>' + delay + '</small></a>' +
      '<a class="futures-proxy" data-quote="' + PW.esc(etf) + '" data-role="proxy" href="' + PW.esc('/stock.html?symbol=' + etf) + '"' + tab + '>' +
        '<b>' + PW.esc(etfTitle) + '</b><span class="tape-num market-price"></span><span data-delta></span>' +
        '<small class="quote-venue" data-venue></small></a></span>';
  };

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
  let badgeTimer;
  function liveBadge(on, session, at) {
    clearTimeout(badgeTimer);
    if (on && at) badgeTimer = setTimeout(() => liveBadge(false),Math.max(0,at+90000-Date.now()));
    PW.live.on = on;
    const home = !!document.getElementById('live-strip');   // home page shows the badge inside its live strip only
    PW.$$(home ? '#live-strip-badge' : '[data-badge="/api/quotes"]').forEach((el) => {
      let b = el.id === 'live-strip-badge' ? el : (el.nextElementSibling && el.nextElementSibling.classList.contains('pw-live-badge') ? el.nextElementSibling : null);
      if (!on) { if (b) b.hidden = true; return; }
      if (!b) { b = document.createElement('span'); b.className = 'pw-badge rt pw-live-badge'; el.after(b); }
      b.hidden = false;
      b.innerHTML = '<i class="dot"></i><b>Finnhub (IEX)</b>' + (session === false ? ' · thị trường đang đóng cửa, chờ giao dịch mới' : ' · giao dịch ' + fmtT(at));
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
    const items = d.items || {};
    const recent = it => Number.isFinite(it.t) && it.t <= Date.now()+10000 && Date.now()-it.t < 90000 && it.src !== 'rest';
    if (d.session === false || d.state === 'connecting') liveBadge(false);
    let newest = 0;
    for (const sym of Object.keys(items)) {
      const it = items[sym];
      if (!SYM_RE.test(sym) || !Number.isFinite(it.p) || it.p <= 0) continue;
      tile(sym);
      const prev = PW.live.last[sym]; PW.live.last[sym] = it.p;
      const cells = PW.$$('[data-lv="' + sym + '"]'); if (!cells.length) continue;
      const ext = it.reg === false;
      const regular = d.session !== false && it.reg === true && recent(it);
      if (regular) newest = Math.max(newest,it.t);
      const lastCell = cells.find((c) => c.dataset.lf === 'last' && c.dataset.pc);
      const pc = lastCell ? +lastCell.dataset.pc : it.pc;
      const chg = pc ? it.p - pc : it.chg, pct = pc ? (it.p / pc - 1) * 100 : it.pct;
      const dir = prev != null ? Math.sign(it.p - prev) : 0;
      cells.forEach((c) => {
        if (!regular && !c.hasAttribute('data-lv-any')) return;
        if (regular) c.title = 'Finnhub IEX · ' + fmtT(it.t);
        const f = c.dataset.lf;
        if (f === 'last') { c.textContent = PW.n(it.p); flash(c, dir); }
        else if (f === 'chg' && chg != null) { c.textContent = (chg > 0 ? '+' : '') + PW.n(chg); setCls(c, chg); }
        else if (f === 'pct' && pct != null) { c.textContent = PW.pct(pct); setCls(c, pct); }
      });
      const t = PW.live.strip && PW.live.strip.el.querySelector('[data-tile="' + sym + '"] .x'); if (t) t.hidden = !ext;
    }
    if (newest) liveBadge(true,d.session,newest);
  }
  PW.liveWatch(PW.PROXY_ETFS);
})();

/* lazily fetch og:image for news items that came without a picture */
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
  { s: '.SPX', l: 'S&P 500', href: '/stock.html?symbol=.SPX', title: 'S&P 500 · CNBC' },
  { s: '.NDX', l: 'Nasdaq 100', href: '/stock.html?symbol=.NDX', title: 'Nasdaq 100 · CNBC' },
  { s: '.DJI', l: 'Dow 30', href: '/stock.html?symbol=.DJI', title: 'Dow Jones · CNBC' },
  { s: '.RUT', l: 'Russell 2000', href: '/stock.html?symbol=.RUT', title: 'Russell 2000 · CNBC' },
  { s: '.VIX', l: 'VIX', href: '/stock.html?symbol=.VIX', title: 'Chỉ số biến động VIX · CNBC' },
  { s: 'US10Y', l: 'US 10Y', href: '/stock.html?symbol=US10Y', title: 'Lợi suất trái phiếu Mỹ 10 năm · CNBC', yield: 1 },
  { s: '.DXY', l: 'DXY', href: '/stock.html?symbol=.DXY', title: 'Chỉ số USD · CNBC' },
  { s: 'FUT:ES', l: 'ES', href: '/stock.html?symbol=FUT:ES', title: 'Hợp đồng tương lai S&P 500 (ES) · CNBC, ~10 phút trễ' },
  { s: 'FUT:NQ', l: 'NQ', href: '/stock.html?symbol=FUT:NQ', title: 'Hợp đồng tương lai Nasdaq 100 (NQ) · CNBC, ~10 phút trễ' },
  { s: 'FUT:YM', l: 'YM', href: '/stock.html?symbol=FUT:YM', title: 'Hợp đồng tương lai Dow (YM) · CNBC, ~10 phút trễ' },
  { s: 'FUT:RTY', l: 'RTY', href: '/stock.html?symbol=FUT:RTY', title: 'Hợp đồng tương lai Russell 2000 (RTY) · CNBC, ~10 phút trễ' },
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
  el.title = 'Giá CNBC. Cổ phiếu được phủ thêm Finnhub khi đã gắn key. Futures trễ ~10 phút.';
  const items = PW.TAPE;
  const liveSyms = [...new Set([...items.filter((i) => i.live).map((i) => i.live), ...PW.PROXY_ETFS])];
  const qOf = (map, s) => PW.q(map, s) || map[s] || null;
  const fmtPx = (it, q) => {
    const t = PW.n(q.last, PW.tapeDec(it, q && q.last));
    return it.yield ? t + '%' : t;
  };
  const anchor = (it, q, extraClass, venue) => {
    const live = it.live || '';
    const lv = live ? ' data-lv="' + live + '" data-lv-any data-pc="' + (q && q.prevClose != null ? q.prevClose : '') + '"' : '';
    const last = q && q.last != null ? q : { last: null, changePct: null };
    return '<a class="pw-tape-item' + (extraClass ? ' ' + extraClass : '') + '" href="' + it.href + '" data-tape="' + PW.esc(it.s) + '"' + (it.title ? ' title="' + PW.esc(it.title) + '"' : '') + '>' +
      '<span class="nm">' + PW.esc(it.l) + '</span>' +
      '<span class="px"' + lv + (live ? ' data-lf="last"' : '') + '>' + fmtPx(it, last) + '</span>' +
      '<span class="ch ' + PW.cls(last.changePct) + '"' + lv + (live ? ' data-lf="pct"' : '') + '>' + PW.pct(last.changePct) + '</span>' +
      (venue ? '<small class="quote-venue">' + PW.esc(venue) + '</small>' : '') + '</a>';
  };
  const tile = (it, q, map) => {
    const proxy = PW.futuresProxy(it.s);
    if (!proxy) return anchor(it, q);
    const pq = PW.proxyQuote(qOf(map, proxy.etf));
    const etfItem = { s: proxy.etf, l: proxy.etf, href: '/stock.html?symbol=' + proxy.etf, title: proxy.etf + ' · ' + pq.label, live: proxy.etf };
    return '<span class="pw-tape-pair tape-pair">' +
      anchor({ ...it, title: it.l + ' · ' + PW.FUT_DELAY_LABEL }, q, 'fut-leg', PW.FUT_DELAY_LABEL) +
      anchor(etfItem, pq, 'proxy-leg', pq.shortLabel || pq.label) + '</span>';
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
    const seq = '<div class="pw-tape-seq">' + ready.map((it) => tile(it, qOf(map, it.s), map)).join('') + '</div>';
    el.innerHTML = '<div class="pw-tape-track" style="animation-duration:' + Math.max(40, ready.length * 4) + 's">' + seq + seq + '</div>';
  };
  const load = async () => {
    try { paint(await PW.quoteMap([...items.map((i) => i.s), ...PW.PROXY_ETFS])); if (liveSyms.length) PW.liveWatch(liveSyms); }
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
