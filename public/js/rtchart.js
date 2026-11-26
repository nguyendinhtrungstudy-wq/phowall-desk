/* Real-time candlestick chart (TradingView Lightweight Charts, Apache-2.0)
 * history : /api/bars  (CNBC / Yahoo intraday, Nasdaq daily)      live : Finnhub (IEX) trades via PW.live SSE
 * PW.RTChart(container, {symbol, tf:'5m', showSymbol, showTf, ind, onInd, onSymbol})                        */
(function () {
  const LW = window.LightweightCharts;
  const TFS = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '1D': 86400, '1W': 604800 };
  const TF_LIST = ['1m', '5m', '15m', '30m', '1h', '1D', '1W'];
  const TV2TF = { 1: '1m', 5: '5m', 15: '15m', 30: '30m', 60: '1h', 120: '1h', 240: '1h', D: '1D', W: '1W', M: '1W' };
  const TF2TV = { '1m': '1', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '1D': 'D', '1W': 'W' };
  const IND_DEFAULT = { vol: true, sma20: false, sma50: false, sma200: false, ema20: false, ema50: false, ema200: false, vwap: false, bb: false, rsi: false, macd: false };
  const IND_LABEL = [['vol', 'Khối lượng'], ['sma20', 'SMA 20'], ['sma50', 'SMA 50'], ['sma200', 'SMA 200'], ['ema20', 'EMA 20'], ['ema50', 'EMA 50'], ['ema200', 'EMA 200'],
    ['vwap', 'VWAP (trong ngày)'], ['bb', 'Bollinger (20, 2)'], ['rsi', 'RSI (14)'], ['macd', 'MACD (12, 26, 9)']];
  const COL = { sma20: '#f7c948', sma50: '#29b6f6', sma200: '#ab47bc', ema20: '#ffa726', ema50: '#26c6da', ema200: '#ec407a', vwap: '#fdd835', bb: '#90a4ae', rsi: '#b388ff', macd: '#2196f3', sig: '#ff9800' };
  const LS_IND = 'pw.rt.ind.v1', LS_DRAW = 'pw.rt.draw.v1';

  /* ---------- New York wall-clock helpers (charts show ET: time is shifted by the ET offset) ---------- */
  const fmtET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const offCache = {};
  function etOff(ts) {
    const k = Math.floor(ts / 1800);
    if (offCache[k] != null) return offCache[k];
    const o = {}; fmtET.formatToParts(new Date(k * 1800000)).forEach((p) => { o[p.type] = +p.value; });
    return (offCache[k] = Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) / 1000 - k * 1800);
  }
  const shiftET = (ts) => ts + etOff(ts);
  const isoDay = (sh) => new Date(sh * 1000).toISOString().slice(0, 10);
  const isRegular = (ts) => { const sh = shiftET(ts), d = new Date(sh * 1000), wd = d.getUTCDay(), sod = sh % 86400; return wd >= 1 && wd <= 5 && sod >= 34200 && sod < 57600; };
  function weekStart(day) { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); }
  // bucket start (shifted seconds) of a trade for an intraday timeframe – same grid as the data providers
  function bucket(sh, tf) {
    const step = TFS[tf];
    if (tf === '1h') {
      const sod = sh % 86400, base = sh - sod;
      return base + (sod >= 34200 && sod < 57600 ? 34200 + Math.floor((sod - 34200) / 3600) * 3600 : Math.floor(sod / 3600) * 3600);
    }
    return Math.floor(sh / step) * step;
  }
  const dayTs = (day) => Date.parse(day + 'T21:00:00Z') / 1000;   // daily bar ~ 16:00 ET, used only to place drawings

  /* ---------- indicators ---------- */
  function sma(c, n) { const o = new Array(c.length).fill(null); let s = 0; for (let i = 0; i < c.length; i++) { s += c[i]; if (i >= n) s -= c[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
  function ema(c, n) { const o = new Array(c.length).fill(null), k = 2 / (n + 1); let e = null; for (let i = 0; i < c.length; i++) { if (i === n - 1) { let s = 0; for (let j = 0; j < n; j++) s += c[j]; e = s / n; } else if (i >= n) e = c[i] * k + e * (1 - k); if (i >= n - 1) o[i] = e; } return o; }
  function rsi(c, n) { const o = new Array(c.length).fill(null); let g = 0, l = 0; for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0); if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } } return o; }
  function bollinger(c, n, m) { const mid = sma(c, n), up = [], lo = []; for (let i = 0; i < c.length; i++) { if (mid[i] == null) { up.push(null); lo.push(null); continue; } let v = 0; for (let j = i - n + 1; j <= i; j++) v += (c[j] - mid[i]) ** 2; const sd = Math.sqrt(v / n); up.push(mid[i] + m * sd); lo.push(mid[i] - m * sd); } return { mid, up, lo }; }
  function macd(c) { const a = ema(c, 12), b = ema(c, 26), line = c.map((_, i) => (a[i] != null && b[i] != null ? a[i] - b[i] : null)); const idx = line.findIndex((x) => x != null); const sig = new Array(c.length).fill(null); if (idx >= 0) { const e = ema(line.slice(idx), 9); e.forEach((v, i) => { sig[idx + i] = v; }); } return { line, sig, hist: line.map((v, i) => (v != null && sig[i] != null ? v - sig[i] : null)) }; }
  function vwapSeries(bars) { let day = '', pv = 0, vv = 0, last = null; return bars.map((b) => { const d = isoDay(shiftET(b.ts)); if (d !== day) { day = d; pv = 0; vv = 0; last = null; } if (b.volume > 0) { pv += (b.high + b.low + b.close) / 3 * b.volume; vv += b.volume; last = pv / vv; } return last; }); }

  const nf = (v, d) => (v == null || isNaN(v) ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const vf = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(Math.round(v)));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function lsGet(k, d) { try { const j = JSON.parse(localStorage.getItem(k)); return j == null ? d : j; } catch { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }

  /* ---------- shared live feed (one SSE stream from PW.live, many charts) ---------- */
  const charts = new Set();
  const feed = { enabled: null, state: null, session: null, started: false };
  function feedStart() {
    if (feed.started || !PW.liveListen) return; feed.started = true;
    PW.liveListen((d) => {
      if (d.enabled === false) feed.enabled = false;
      else if (d.state || d.items) feed.enabled = true;
      if (d.state) feed.state = d.state;
      if (d.session != null) feed.session = d.session;
      charts.forEach((c) => c.onFeed(d));
    });
  }

  class RTChart {
    constructor(el, o) {
      o = o || {};
      this.el = el; this.sym = String(o.symbol || 'SPY').toUpperCase(); this.tf = TFS[o.tf] ? o.tf : '5m';
      this.opt = o; this.ind = Object.assign({}, IND_DEFAULT, o.ind || lsGet(LS_IND, {}));
      this.bars = []; this.ser = {}; this.draws = []; this.hl = []; this.live = null; this.lastTick = 0; this.lastTradeT = 0; this.pending = false;
      this.mode = null; this.anchor = null; this.dead = false; this.src = ''; this.kind = 'intraday';
      this.build(); charts.add(this); feedStart();
      this.load(true);
      this.poll = setInterval(() => { if (!document.hidden) this.load(false); }, 30000);
      this.tick = setInterval(() => this.badge(), 2000);
      this.raf = requestAnimationFrame(() => this.loop());
    }
    /* ----- DOM ----- */
    build() {
      const o = this.opt, el = this.el;
      el.classList.add('rt-root'); el.innerHTML = '';
      const dark = document.documentElement.dataset.theme !== 'light'; this.dark = dark;
      const tb = document.createElement('div'); tb.className = 'rt-bar';
      tb.innerHTML =
        (o.showSymbol ? '<input class="pw-in rt-sym pw-ac" spellcheck="false" aria-label="Mã" value="' + esc(this.sym) + '">' : '') +
        (o.showTf ? '<span class="rt-tfs">' + TF_LIST.map((t) => '<button type="button" class="rt-tf" data-tf="' + t + '">' + t + '</button>').join('') + '</span>' : '') +
        '<span class="rt-menu"><button type="button" class="rt-btn rt-ind-btn" title="Chỉ báo">ƒx Chỉ báo</button><div class="rt-pop" hidden>' +
        IND_LABEL.map(([k, l]) => '<label><input type="checkbox" data-ind="' + k + '"><i style="background:' + (COL[k.replace(/\d+$/, '')] || '#888') + '"></i>' + l + '</label>').join('') + '</div></span>' +
        '<span class="rt-draws"><button type="button" class="rt-btn" data-draw="h" title="Đường ngang: bấm vào biểu đồ">─ Ngang</button>' +
        '<button type="button" class="rt-btn" data-draw="t" title="Đường xu hướng: bấm 2 điểm">╱ Xu hướng</button>' +
        '<button type="button" class="rt-btn" data-draw="undo" title="Xóa nét vẽ cuối">↶</button>' +
        '<button type="button" class="rt-btn" data-draw="clear" title="Xóa hết nét vẽ của mã này">🗑</button></span>' +
        '<span class="rt-badge" title=""></span>';
      el.appendChild(tb);
      const wrap = document.createElement('div'); wrap.className = 'rt-wrap'; el.appendChild(wrap);
      const cv = document.createElement('div'); cv.className = 'rt-cv'; wrap.appendChild(cv);
      this.legend = document.createElement('div'); this.legend.className = 'rt-legend'; wrap.appendChild(this.legend);
      this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); this.svg.setAttribute('class', 'rt-svg'); wrap.appendChild(this.svg);
      this.msg = document.createElement('div'); this.msg.className = 'rt-msg'; wrap.appendChild(this.msg);
      this.tbar = tb; this.wrap = wrap; this.cv = cv;
      const bg = dark ? '#131722' : '#ffffff', tx = dark ? '#b2b5be' : '#434651', gr = dark ? '#1f2431' : '#eef0f4';
      this.chart = LW.createChart(cv, {
        autoSize: true,
        layout: { background: { type: 'solid', color: bg }, textColor: tx, fontSize: 11, panes: { separatorColor: dark ? '#2a2e39' : '#d7dae2' } },
        grid: { vertLines: { color: gr }, horzLines: { color: gr } },
        crosshair: { mode: 0 },
        rightPriceScale: { borderColor: dark ? '#2a2e39' : '#d7dae2' },
        timeScale: { borderColor: dark ? '#2a2e39' : '#d7dae2', timeVisible: true, secondsVisible: false, rightOffset: 6 },
      });
      this.candle = this.chart.addSeries(LW.CandlestickSeries, {
        upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350',
        priceLineVisible: true, lastValueVisible: true, priceLineStyle: 2,
      }, 0);
      this.candle.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } });
      this.chart.subscribeCrosshairMove((p) => this.crosshair(p));
      this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => { this.dirty = true; });
      this.applyInd(true);
      // toolbar events
      tb.addEventListener('click', (e) => {
        const tf = e.target.closest('.rt-tf'); if (tf) return this.setTf(tf.dataset.tf);
        if (e.target.closest('.rt-ind-btn')) { const p = tb.querySelector('.rt-pop'); p.hidden = !p.hidden; return; }
        const d = e.target.closest('[data-draw]'); if (d) this.drawCmd(d.dataset.draw);
      });
      tb.addEventListener('change', (e) => {
        const c = e.target.closest('[data-ind]'); if (!c) return;
        this.ind[c.dataset.ind] = c.checked; this.applyInd(); lsSet(LS_IND, this.ind); if (o.onInd) o.onInd(Object.assign({}, this.ind));
      });
      this.docClick = (e) => { const p = tb.querySelector('.rt-pop'); if (p && !p.hidden && !e.target.closest('.rt-menu')) p.hidden = true; };
      document.addEventListener('click', this.docClick);
      if (o.showSymbol) {
        const inp = tb.querySelector('.rt-sym');
        const go = () => { const s = inp.value.trim().toUpperCase(); if (s) this.setSymbol(s, true); };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
        if (PW.ac && PW.ac.bind) PW.ac.bind(inp, { onSelect: (s) => this.setSymbol(s, true) });
      }
      // drawing surface
      this.svg.addEventListener('pointerdown', (e) => this.drawClick(e));
      this.svg.addEventListener('pointermove', (e) => this.drawMove(e));
      this.keyH = (e) => { if (e.key === 'Escape' && this.mode) this.drawCmd(null); };
      document.addEventListener('keydown', this.keyH);
      this.syncUi();
    }
    syncUi() {
      this.tbar.querySelectorAll('.rt-tf').forEach((b) => b.classList.toggle('is-on', b.dataset.tf === this.tf));
      this.tbar.querySelectorAll('[data-ind]').forEach((c) => { c.checked = !!this.ind[c.dataset.ind]; });
      this.tbar.querySelectorAll('[data-draw="h"],[data-draw="t"]').forEach((b) => b.classList.toggle('is-on', b.dataset.draw === this.mode));
      this.svg.style.pointerEvents = this.mode ? 'auto' : 'none'; this.svg.style.cursor = this.mode ? 'crosshair' : 'default';
      const s = this.tbar.querySelector('.rt-sym'); if (s && document.activeElement !== s) s.value = this.sym;
    }
    /* ----- public ----- */
    setSymbol(sym, fromUi) {
      sym = String(sym || '').toUpperCase(); if (!sym || sym === this.sym) return;
      this.sym = sym; this.live = null; this.lastTradeT = 0; this.clearDraws(true); this.syncUi(); this.load(true);
      if (fromUi && this.opt.onSymbol) this.opt.onSymbol(sym);
    }
    setTf(tf) {
      if (!TFS[tf] || tf === this.tf) return; this.tf = tf; this.live = null; this.syncUi(); this.load(true);
      if (this.opt.onTf) this.opt.onTf(tf, TF2TV[tf]);
    }
    destroy() {
      this.dead = true; charts.delete(this); clearInterval(this.poll); clearInterval(this.tick); cancelAnimationFrame(this.raf);
      document.removeEventListener('click', this.docClick); document.removeEventListener('keydown', this.keyH);
      try { this.chart.remove(); } catch {}
      this.el.innerHTML = ''; this.el.classList.remove('rt-root');
    }
    /* ----- data ----- */
    liveSym() { return this.sym.replace('-', '.'); }
    async load(first) {
      const sym = this.sym, tf = this.tf;
      if (first) { this.msg.textContent = 'Đang tải nến…'; this.msg.hidden = false; if (PW.liveWatch) PW.liveWatch([this.liveSym()]); }
      try {
        const r = await fetch('/api/bars?symbol=' + encodeURIComponent(sym) + '&tf=' + tf);
        if (!r.ok) { let m = r.status; try { m = (await r.json()).error || m; } catch {} throw new Error(m); }
        const j = await r.json();
        if (this.dead || sym !== this.sym || tf !== this.tf) return;
        this.src = j.source || ''; this.kind = j.kind; this.fresh = r.headers.get('X-PW-Fresh');
        const bars = j.bars.map((b) => (j.kind === 'daily'
          ? { time: b.d, ts: dayTs(b.d), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }
          : { time: shiftET(b.t), ts: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
        if (!bars.length) throw new Error('Không có dữ liệu nến');
        this.msg.hidden = true;
        if (first || !this.bars.length) this.setAll(bars); else this.merge(bars);
        this.badge();
      } catch (e) {
        if (first) { this.msg.hidden = false; this.msg.innerHTML = '<span class="rt-err">Không tải được nến: ' + esc(e.message) + '</span>'; }
        this.badge(e.message);
      }
    }
    setAll(bars) {
      this.bars = bars;
      const intr = this.kind !== 'daily';
      this.chart.timeScale().applyOptions({ timeVisible: intr });
      const dec = bars[bars.length - 1].close < 1 ? 4 : 2;
      this.candle.applyOptions({ priceFormat: { type: 'price', precision: dec, minMove: Math.pow(10, -dec) } });
      this.candle.setData(bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
      this.applyLiveToTail();
      this.pushVol(); this.pushInd(true);
      const n = bars.length, vis = { '1m': 240, '5m': 160, '15m': 130, '30m': 120, '1h': 120, '1D': 140, '1W': 120 }[this.tf];
      this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - vis), to: n + 6 });
      this.loadDraws(); this.dirty = true; this.legendLast();
    }
    merge(fresh) {
      // 30s refresh: CNBC/Yahoo correct OHLC + volume of recent candles; live ticks are re-applied on top; view position is kept
      const ts = this.chart.timeScale(), lr = ts.getVisibleLogicalRange(), oldN = this.bars.length;
      this.bars = fresh; this.applyLiveToTail(false);
      this.candle.setData(this.bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
      this.pushVol(); this.pushInd(true);
      if (lr) { const d = lr.to >= oldN - 1 ? this.bars.length - oldN : 0; ts.setVisibleLogicalRange({ from: lr.from + d, to: lr.to + d }); }
      this.dirty = true; this.legendLast();
    }
    applyLiveToTail(push) {
      const lv = this.live; if (!lv || !this.bars.length) return;
      const last = this.bars[this.bars.length - 1];
      if (lv.time === last.time) {
        last.high = Math.max(last.high, lv.high); last.low = Math.min(last.low, lv.low); last.close = lv.close;
      } else if (lv.time > last.time) { this.bars.push({ time: lv.time, ts: lv.ts, open: lv.open, high: lv.high, low: lv.low, close: lv.close, volume: 0 }); }
      else return;
      if (push) { const b = this.bars[this.bars.length - 1]; this.candle.update({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }); }
    }
    /* ----- live ticks ----- */
    onFeed(d) {
      if (d.items) {
        const it = d.items[this.liveSym()];
        if (it && it.src !== 'rest') this.onTrade(it);
      }
      this.badge();
    }
    onTrade(it) {
      if (!this.bars.length || !it.t) return;
      const ts = it.t / 1000, p = it.p;
      this.lastTick = Date.now(); this.lastTradeT = it.t;
      let hi = p, lo = p;
      if (it.b && Math.floor(it.b[0] / 1000 / 60) === Math.floor(ts / 60)) { hi = Math.max(hi, it.b[2]); lo = Math.min(lo, it.b[3]); }
      let key, tsKey;
      if (this.kind === 'daily') {
        if (it.reg === false) return;     // daily candles are regular-session only
        const day = isoDay(shiftET(ts)); key = this.tf === '1W' ? weekStart(day) : day; tsKey = dayTs(key);
        const last = this.bars[this.bars.length - 1];
        if (key < last.time) return;
      } else { const sh = shiftET(ts); key = bucket(sh, this.tf); tsKey = key - etOff(ts); if (key < this.bars[this.bars.length - 1].time) return; }
      const last = this.bars[this.bars.length - 1];
      let b;
      if (key === last.time) { b = last; b.high = Math.max(b.high, hi); b.low = Math.min(b.low, lo); b.close = p; }
      else {
        const open = (it.b && this.kind !== 'daily' && bucket(shiftET(it.b[0] / 1000), this.tf) === key) ? it.b[1] : p;
        b = { time: key, ts: tsKey, open, high: Math.max(hi, open), low: Math.min(lo, open), close: p, volume: 0 }; this.bars.push(b);
      }
      this.live = { time: b.time, ts: b.ts, open: b.open, high: b.high, low: b.low, close: b.close };
      this.pend = true; if (!this.pending) { this.pending = true; requestAnimationFrame(() => this.flush()); }
    }
    flush() {
      this.pending = false; if (this.dead || !this.bars.length) return;
      const b = this.bars[this.bars.length - 1];
      this.candle.update({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close });
      this.pushVol(true); this.pushInd(false, true); this.legendLast();
    }
    /* ----- indicators ----- */
    applyInd(init) {
      const I = this.ind, S = this.ser, ch = this.chart;
      const need = (k, mk) => { if (I[k] && !S[k]) S[k] = mk(); else if (!I[k] && S[k]) { S[k].forEach((s) => ch.removeSeries(s)); delete S[k]; } };
      const line = (color, pane, extra) => ch.addSeries(LW.LineSeries, Object.assign({ color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, extra || {}), pane);
      need('vol', () => { const s = ch.addSeries(LW.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', priceLineVisible: false, lastValueVisible: false }, 0); s.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } }); return [s]; });
      ['sma20', 'sma50', 'sma200', 'ema20', 'ema50', 'ema200'].forEach((k) => need(k, () => [line(COL[k], 0)]));
      need('vwap', () => [line(COL.vwap, 0, { lineWidth: 2 })]);
      need('bb', () => [line(COL.bb, 0, { lineStyle: 2 }), line('#78909c', 0, { lineWidth: 1 }), line(COL.bb, 0, { lineStyle: 2 })]);
      const pane = () => ch.panes().length;
      need('rsi', () => { const s = line(COL.rsi, pane(), { lastValueVisible: true }); s.createPriceLine({ price: 70, color: '#787b86', lineStyle: 2, lineWidth: 1, axisLabelVisible: false }); s.createPriceLine({ price: 30, color: '#787b86', lineStyle: 2, lineWidth: 1, axisLabelVisible: false }); return [s]; });
      need('macd', () => { const p = pane(); return [ch.addSeries(LW.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, p), line(COL.macd, p), line(COL.sig, p)]; });
      try { ch.panes().forEach((p, i) => { if (i > 0 && p.setStretchFactor) p.setStretchFactor(0.35); else if (i === 0 && p.setStretchFactor) p.setStretchFactor(1); }); } catch {}
      if (!init) { this.pushVol(); this.pushInd(true); this.syncUi(); this.dirty = true; }
    }
    pushVol(onlyLast) {
      const s = this.ser.vol; if (!s) return;
      const cv = (b) => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? 'rgba(38,166,154,.45)' : 'rgba(239,83,80,.45)' });
      if (onlyLast) s[0].update(cv(this.bars[this.bars.length - 1])); else s[0].setData(this.bars.map(cv));
    }
    pushInd(full, lite) {
      const I = this.ind, S = this.ser, B = this.bars; if (!B.length) return;
      if (lite) { this.indT = this.indT || 0; if (Date.now() - this.indT < 700) return; this.indT = Date.now(); }
      const c = B.map((b) => b.close), put = (s, arr) => s.setData(B.map((b, i) => (arr[i] == null ? null : { time: b.time, value: arr[i] })).filter(Boolean));
      [['sma20', sma, 20], ['sma50', sma, 50], ['sma200', sma, 200], ['ema20', ema, 20], ['ema50', ema, 50], ['ema200', ema, 200]].forEach(([k, f, n]) => { if (I[k] && S[k]) put(S[k][0], f(c, n)); });
      if (I.vwap && S.vwap) put(S.vwap[0], this.kind === 'daily' ? [] : vwapSeries(B));
      if (I.bb && S.bb) { const o = bollinger(c, 20, 2); put(S.bb[0], o.up); put(S.bb[1], o.mid); put(S.bb[2], o.lo); }
      if (I.rsi && S.rsi) put(S.rsi[0], rsi(c, 14));
      if (I.macd && S.macd) { const m = macd(c); S.macd[0].setData(B.map((b, i) => (m.hist[i] == null ? null : { time: b.time, value: m.hist[i], color: m.hist[i] >= 0 ? 'rgba(38,166,154,.6)' : 'rgba(239,83,80,.6)' })).filter(Boolean)); put(S.macd[1], m.line); put(S.macd[2], m.sig); }
    }
    /* ----- legend ----- */
    dec() { const b = this.bars[this.bars.length - 1]; return b && b.close < 1 ? 4 : 2; }
    legendFor(bar, idx, vals) {
      const d = this.dec(), prev = idx > 0 ? this.bars[idx - 1].close : bar.open, chg = bar.close - prev, pct = prev ? chg / prev * 100 : 0, up = chg >= 0;
      let h = '<b class="rt-s">' + esc(this.sym) + '</b> <span class="rt-i">' + this.tf + '</span> ' +
        '<span>O <b class="' + (up ? 'u' : 'd') + '">' + nf(bar.open, d) + '</b></span> <span>H <b class="' + (up ? 'u' : 'd') + '">' + nf(bar.high, d) + '</b></span> ' +
        '<span>L <b class="' + (up ? 'u' : 'd') + '">' + nf(bar.low, d) + '</b></span> <span>C <b class="' + (up ? 'u' : 'd') + '">' + nf(bar.close, d) + '</b></span> ' +
        '<b class="' + (up ? 'u' : 'd') + '">' + (chg >= 0 ? '+' : '') + nf(chg, d) + ' (' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%)</b>' +
        (bar.volume ? ' <span>Vol <b>' + vf(bar.volume) + '</b></span>' : '');
      (vals || []).forEach(([name, color, v]) => { if (v != null) h += ' <span style="color:' + color + '">' + name + ' ' + nf(v, d) + '</span>'; });
      return h;
    }
    indVals(getter) {
      const out = [], names = { sma20: 'SMA20', sma50: 'SMA50', sma200: 'SMA200', ema20: 'EMA20', ema50: 'EMA50', ema200: 'EMA200', vwap: 'VWAP' };
      Object.keys(names).forEach((k) => { if (this.ser[k]) out.push([names[k], COL[k.replace(/\d+$/, '')], getter(this.ser[k][0])]); });
      if (this.ser.rsi) out.push(['RSI', COL.rsi, getter(this.ser.rsi[0])]);
      return out;
    }
    legendLast() {
      if (!this.bars.length || this.cross) return;
      const i = this.bars.length - 1, b = this.bars[i];
      this.legend.innerHTML = this.legendFor(b, i, this.indVals((s) => { const d = s.data(); const l = d.length ? d[d.length - 1] : null; return l && l.time === b.time ? l.value : null; }));
    }
    crosshair(p) {
      if (!p || !p.time || !p.seriesData) { this.cross = false; this.legendLast(); return; }
      const c = p.seriesData.get(this.candle); if (!c) { this.cross = false; this.legendLast(); return; }
      this.cross = true;
      const i = this.bars.findIndex((b) => b.time === p.time); const bar = i >= 0 ? this.bars[i] : c;
      this.legend.innerHTML = this.legendFor({ open: c.open, high: c.high, low: c.low, close: c.close, volume: bar.volume }, i, this.indVals((s) => { const v = p.seriesData.get(s); return v ? v.value : null; }));
    }
    /* ----- badge ----- */
    badge(err) {
      const el = this.tbar && this.tbar.querySelector('.rt-badge'); if (!el) return;
      const connected = feed.enabled && feed.state === 'live' && PW.live && PW.live.es && PW.live.es.readyState === 1;
      const last = this.bars[this.bars.length - 1];
      const stale = this.kind !== 'daily' && last && Date.now() / 1000 - last.ts > 1200;
      let cls, txt, tip = 'Nến lịch sử: ' + (this.src || '—') + '. Nến cuối được cập nhật trực tiếp bằng giao dịch Finnhub (sàn IEX, có thể lệch vài cent so với giá gộp toàn thị trường).';
      if (connected) {
        const age = this.lastTick ? Math.round((Date.now() - this.lastTick) / 1000) : null;
        cls = 'rt'; txt = '<i class="dot"></i><b>Real-time · Finnhub (IEX)</b>' + (stale ? ' · thị trường đóng cửa / chờ giao dịch' : age != null ? ' · tick ' + (age < 90 ? age + 's' : Math.round(age / 60) + 'p') + ' trước' : ' · chờ giao dịch');
      } else if (feed.enabled === false) {
        cls = 'dl'; txt = 'Trễ · chưa có key Finnhub · nến làm mới 30s';
        tip = 'Nguồn: ' + (this.src || '—') + ' – dữ liệu có thể trễ vài phút đến ~15 phút. Đặt FINNHUB_API_KEY trên server để có giá real-time.';
      } else {
        cls = 'dl'; txt = 'Trễ · mất kết nối real-time · nến làm mới 30s';
        tip = 'Nguồn: ' + (this.src || '—') + ' – đang chờ kết nối lại luồng Finnhub.';
      }
      if (err) txt += ' · lỗi tải: ' + esc(String(err).slice(0, 60));
      el.className = 'rt-badge pw-badge ' + cls; el.innerHTML = txt; el.title = tip;
    }
    /* ----- drawings ----- */
    drawCmd(c) {
      if (c === 'undo') { const d = this.draws.pop(); this.rmLine(d); this.saveDraws(); this.mode = null; this.anchor = null; }
      else if (c === 'clear') { this.clearDraws(false); this.mode = null; this.anchor = null; }
      else { this.mode = this.mode === c ? null : c; this.anchor = null; this.preview = null; }
      this.syncUi(); this.paint();
    }
    rmLine(d) { if (d && d.pl) { try { this.candle.removePriceLine(d.pl); } catch {} d.pl = null; } }
    clearDraws(memOnly) { this.draws.forEach((d) => this.rmLine(d)); this.draws = []; if (!memOnly) this.saveDraws(); this.paint(); }
    saveDraws() { const all = lsGet(LS_DRAW, {}); const mine = this.draws.map(({ k, price, a, b }) => ({ k, price, a, b })); if (mine.length) all[this.sym] = mine; else delete all[this.sym]; lsSet(LS_DRAW, all); }
    loadDraws() { this.draws.forEach((d) => this.rmLine(d)); this.draws = (lsGet(LS_DRAW, {})[this.sym] || []).map((d) => Object.assign({}, d)); this.draws.forEach((d) => this.mkLine(d)); this.paint(); }
    mkLine(d) { if (d.k === 'h' && !d.pl) d.pl = this.candle.createPriceLine({ price: d.price, color: '#f5a623', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '' }); }
    idxOf(ts) {   // fractional bar index of a real timestamp
      const B = this.bars, n = B.length; if (!n) return null;
      const step = TFS[this.tf]; if (ts >= B[n - 1].ts) return n - 1 + (ts - B[n - 1].ts) / step;
      if (ts <= B[0].ts) return (ts - B[0].ts) / step;
      let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (B[m].ts <= ts) lo = m; else hi = m; }
      return lo + (ts - B[lo].ts) / (B[hi].ts - B[lo].ts);
    }
    tsOf(idx) {
      const B = this.bars, n = B.length, step = TFS[this.tf]; if (!n) return null;
      if (idx >= n - 1) return B[n - 1].ts + (idx - (n - 1)) * step;
      if (idx <= 0) return B[0].ts + idx * step;
      const lo = Math.floor(idx), f = idx - lo; return B[lo].ts + f * (B[lo + 1].ts - B[lo].ts);
    }
    pt(e) { const r = this.svg.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; const idx = this.chart.timeScale().coordinateToLogical(x), price = this.candle.coordinateToPrice(y); if (idx == null || price == null) return null; return { ts: this.tsOf(idx), price }; }
    drawClick(e) {
      if (!this.mode) return; e.preventDefault();
      const p = this.pt(e); if (!p) return;
      if (this.mode === 'h') { const d = { k: 'h', price: p.price }; this.draws.push(d); this.mkLine(d); this.saveDraws(); this.mode = null; this.syncUi(); return; }
      if (!this.anchor) { this.anchor = p; this.preview = null; return; }
      this.draws.push({ k: 't', a: this.anchor, b: p }); this.anchor = null; this.preview = null; this.saveDraws(); this.mode = null; this.syncUi(); this.paint();
    }
    drawMove(e) { if (this.mode === 't' && this.anchor) { this.preview = this.pt(e); this.paint(); } }
    xy(p) { const i = this.idxOf(p.ts); const x = i == null ? null : this.chart.timeScale().logicalToCoordinate(i), y = this.candle.priceToCoordinate(p.price); return x == null || y == null ? null : { x, y }; }
    paint() {
      if (!this.svg) return; let h = '';
      const ln = (a, b, c, w, dash) => { const A = this.xy(a), B = this.xy(b); if (A && B) h += '<line x1="' + A.x + '" y1="' + A.y + '" x2="' + B.x + '" y2="' + B.y + '" stroke="' + c + '" stroke-width="' + w + '"' + (dash ? ' stroke-dasharray="5 4"' : '') + '/>'; return A; };
      this.draws.forEach((d) => { if (d.k === 't') { const A = this.xy(d.a), B = this.xy(d.b); if (A && B) { ln(d.a, d.b, '#f5a623', 1.5); h += '<circle cx="' + A.x + '" cy="' + A.y + '" r="3" fill="#f5a623"/><circle cx="' + B.x + '" cy="' + B.y + '" r="3" fill="#f5a623"/>'; } } });
      if (this.anchor && this.preview) ln(this.anchor, this.preview, '#f5a623', 1, true);
      else if (this.anchor) { const A = this.xy(this.anchor); if (A) h += '<circle cx="' + A.x + '" cy="' + A.y + '" r="4" fill="#f5a623"/>'; }
      this.svg.innerHTML = h;
    }
    loop() {
      if (this.dead) return;
      if (this.draws.some((d) => d.k === 't') || this.anchor) {
        const y0 = this.candle.priceToCoordinate(1), y1 = this.candle.priceToCoordinate(1000), lr = this.chart.timeScale().getVisibleLogicalRange();
        const key = y0 + '|' + y1 + '|' + (lr ? lr.from + '|' + lr.to : '') + '|' + this.bars.length + '|' + this.cv.clientWidth;
        if (key !== this.pk || this.dirty) { this.pk = key; this.dirty = false; this.paint(); }
      }
      this.raf = requestAnimationFrame(() => this.loop());
    }
  }

  PW.RTChart = RTChart; PW.RT = { TFS, TV2TF, TF2TV, TF_LIST };
})();
