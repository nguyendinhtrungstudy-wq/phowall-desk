/* Pho Wall Desk - Quant Analyst Desk (12 real-data quant modules) */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isEn = () => (window.I18N && (typeof window.I18N.lang === 'function' ? window.I18N.lang() : window.I18N.lang) === 'en') || document.documentElement.lang === 'en';
  const T = (vi, en) => (isEn() ? en : vi);
  const isDark = () => document.documentElement.dataset.theme === 'dark';

  const state = {
    symbol: 'BTCUSDT',
    interval: '1h',
    view: 'all',
    netMode: 'equity',
    exBase: 'BTC',
    klines: null,
    exchanges: null,
    fundamentals: null,
    liquidity: null,
    volsurface: null,
    ticks: null,
    network: null,
    market3d: null,
    activeInds: { MA: true, EMA: false, BOLL: false, VOL: false, MACD: true, RSI: false, KDJ: false },
  };

  let lwChart = null;
  let klineChart = null;
  let echartLiq = null;
  let uplotInst = null;
  let forceGraph = null;
  let threeCleanup = null;

  const fmtPrice = (n) => {
    if (n == null || !isFinite(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (a >= 1) return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    return '$' + n.toFixed(6);
  };
  const fmtCompact = (n) => {
    if (n == null || n === '') return '—';
    if (typeof n === 'string' && !isFinite(Number(n))) return n.charAt(0) === '$' ? n : '$' + n;
    n = Number(n);
    if (!isFinite(n)) return '—';
    const a = Math.abs(n);
    const s = n < 0 ? '-' : '';
    if (a >= 1e12) return s + '$' + (a / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'K';
    return s + '$' + a.toFixed(2);
  };
  const fmtPct = (n) => {
    if (n == null || !isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + Number(n).toFixed(2) + '%';
  };
  const clsDir = (n) => (n == null || !isFinite(n) ? '' : n >= 0 ? 'q-up' : 'q-dn');

  /* Feature 12: Motion UI */
  function animateEl(el, keyframes, opts) {
    try {
      if (window.Motion && typeof window.Motion.animate === 'function' && el) {
        window.Motion.animate(el, keyframes, Object.assign({ duration: 0.32, easing: 'ease-out' }, opts));
      }
    } catch (e) {}
  }

  function markLive(mod) {
    const p = $('.q-pill[data-mod="' + mod + '"]');
    if (p) p.classList.add('is-live');
  }

  async function fetchJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  function setStatus(text, ok) {
    const el = $('#q-status-text');
    if (el) el.textContent = text;
    const dot = $('.q-dot');
    if (dot) dot.style.background = ok !== false ? 'var(--desk-accent)' : 'var(--desk-red)';
  }

  function themePalette() {
    const dark = isDark();
    return {
      dark: dark,
      bg: dark ? '#121a17' : '#f5f6f3',
      surface: dark ? '#1a2621' : '#ffffff',
      text: dark ? '#edf5ee' : '#172823',
      muted: dark ? '#aebfb5' : '#52645c',
      line: dark ? '#2d3f36' : '#dce4de',
      up: dark ? '#4ad4a3' : '#058a66',
      dn: dark ? '#f27986' : '#c93c4d',
      accent: dark ? '#83dabb' : '#056c52',
      amber: '#e09f3e',
    };
  }

  function renderKpis() {
    const bar = $('#q-kpi-bar');
    if (!bar) return;
    const k = state.klines;
    const f = state.fundamentals;
    const bars = (k && k.bars) || [];
    const last = bars.length ? bars[bars.length - 1] : null;
    const first = bars.length ? bars[0] : null;
    const price = (f && f.price) || (last && last.c);
    const chg = f && f.chgPct != null ? f.chgPct : (last && first && first.c ? ((last.c - first.c) / first.c) * 100 : null);
    const vp = k && k.volumeProfile;
    const hi = bars.length ? Math.max(...bars.map((b) => b.h)) : null;
    const lo = bars.length ? Math.min(...bars.map((b) => b.l)) : null;
    const totVol = bars.reduce((a, b) => a + (b.v || 0), 0);

    const cards = [
      { lbl: T('Tài sản hiện tại', 'Active Symbol'), val: (k && k.symbol) || state.symbol, sub: k ? k.assetType.toUpperCase() + ' · ' + k.interval : '—', cls: '' },
      { lbl: T('Giá gần nhất', 'Last Price'), val: fmtPrice(price), sub: fmtPct(chg), cls: clsDir(chg) },
      { lbl: T('Biên độ khung', 'Window Range'), val: hi != null ? fmtPrice(lo) + ' – ' + fmtPrice(hi) : '—', sub: bars.length + ' ' + T('nến', 'bars'), cls: '' },
      { lbl: 'POC (Volume Profile)', val: vp && vp.poc ? fmtPrice(vp.poc) : '—', sub: vp && vp.val ? 'VA: ' + fmtPrice(vp.val) + ' – ' + fmtPrice(vp.vah) : '—', cls: '' },
      { lbl: T('Tổng khối lượng', 'Window Volume'), val: totVol > 0 ? totVol.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—', sub: k ? k.source : '—', cls: '' },
    ];
    bar.innerHTML = cards.map((c) => (
      '<div class="q-kpi">' +
        '<span class="q-kpi-lbl">' + esc(c.lbl) + '</span>' +
        '<strong class="q-kpi-val ' + c.cls + '">' + esc(c.val) + '</strong>' +
        '<span class="q-kpi-sub ' + c.cls + '">' + esc(c.sub) + '</span>' +
      '</div>'
    )).join('');
    animateEl(bar, { opacity: [0.65, 1], transform: ['translateY(4px)', 'translateY(0px)'] }, { duration: 0.25 });
  }

  /* Features 1 & 4: Historical Prices + Lightweight Charts */
  function renderLightweight() {
    const box = $('#q-lw-chart');
    if (!box) return;
    if (!window.LightweightCharts) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải Lightweight Charts…', 'Loading Lightweight Charts…') + '</div>';
      return;
    }
    const k = state.klines;
    if (!k || !k.bars || !k.bars.length) {
      box.innerHTML = '<div class="q-loading">' + T('Không có dữ liệu nến cho mã này.', 'No OHLCV bars available.') + '</div>';
      return;
    }
    const pal = themePalette();
    if (lwChart) { try { lwChart.remove(); } catch (e) {} lwChart = null; }
    box.innerHTML = '';

    lwChart = window.LightweightCharts.createChart(box, {
      width: box.clientWidth || 720,
      height: 380,
      layout: { background: { color: pal.bg }, textColor: pal.text, fontFamily: 'IBM Plex Mono, monospace' },
      grid: { vertLines: { color: pal.line }, horzLines: { color: pal.line } },
      rightPriceScale: { borderColor: pal.line },
      timeScale: { borderColor: pal.line, timeVisible: true, secondsVisible: false },
      crosshair: { mode: window.LightweightCharts.CrosshairMode.Normal },
    });

    const candleSeries = lwChart.addCandlestickSeries({
      upColor: pal.up, downColor: pal.dn, borderVisible: false, wickUpColor: pal.up, wickDownColor: pal.dn,
    });
    const volSeries = lwChart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: '' });
    lwChart.priceScale('').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    const seen = new Set();
    const sorted = [];
    for (const b of k.bars) {
      if (!seen.has(b.t)) { seen.add(b.t); sorted.push(b); }
    }
    sorted.sort((a, b) => a.t - b.t);

    candleSeries.setData(sorted.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c })));
    volSeries.setData(sorted.map((b) => ({ time: b.t, value: b.v || 0, color: b.c >= b.o ? pal.up + '55' : pal.dn + '55' })));
    lwChart.timeScale().fitContent();

    $('#q-candle-meta').textContent = k.symbol + ' · ' + k.interval + ' · ' + sorted.length + ' ' + T('nến', 'bars') + ' · ' + k.source;
    markLive('candles');
  }

  /* Feature 5: KLineChart Custom Indicators */
  function renderKLine() {
    const box = $('#q-kline-chart');
    if (!box) return;
    if (!window.klinecharts) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải KLineChart…', 'Loading KLineChart…') + '</div>';
      return;
    }
    const k = state.klines;
    if (!k || !k.bars || !k.bars.length) {
      box.innerHTML = '<div class="q-loading">' + T('Không có dữ liệu nến.', 'No bar data.') + '</div>';
      return;
    }
    const pal = themePalette();
    if (klineChart) {
      try { window.klinecharts.dispose(box); } catch (e) {}
      klineChart = null;
    }
    box.innerHTML = '';

    klineChart = window.klinecharts.init(box, {
      styles: {
        grid: { horizontal: { color: pal.line }, vertical: { color: pal.line } },
        candle: {
          bar: { upColor: pal.up, downColor: pal.dn, upBorderColor: pal.up, downBorderColor: pal.dn, upWickColor: pal.up, downWickColor: pal.dn },
          tooltip: { text: { color: pal.text } },
        },
        xAxis: { axisLine: { color: pal.line }, tickText: { color: pal.muted } },
        yAxis: { axisLine: { color: pal.line }, tickText: { color: pal.muted } },
        indicator: { tooltip: { text: { color: pal.text } } },
      },
    });
    const kdata = k.bars.map((b) => ({
      timestamp: b.t * 1000, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v || 0,
    }));
    klineChart.applyNewData(kdata);

    for (const [ind, on] of Object.entries(state.activeInds)) {
      if (!on) continue;
      if (['MA', 'EMA', 'BOLL'].includes(ind)) {
        klineChart.createIndicator(ind, true, { id: 'candle_pane' });
      } else {
        klineChart.createIndicator(ind, false);
      }
    }
    markLive('kline');
  }

  /* Feature 7: D3 Volume Profile */
  function renderVolumeProfile() {
    const box = $('#q-vp-chart');
    if (!box) return;
    if (!window.d3) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải D3.js…', 'Loading D3.js…') + '</div>';
      return;
    }
    const vp = state.klines && state.klines.volumeProfile;
    if (!vp || !vp.bins || !vp.bins.length) {
      box.innerHTML = '<div class="q-loading">' + T('Chưa có dữ liệu Volume Profile.', 'No Volume Profile data.') + '</div>';
      return;
    }
    const d3 = window.d3;
    const pal = themePalette();
    box.innerHTML = '';

    const W = Math.max(320, box.clientWidth || 520);
    const H = 340;
    const m = { top: 18, right: 24, bottom: 26, left: 68 };
    const iw = W - m.left - m.right;
    const ih = H - m.top - m.bottom;

    const svg = d3.select(box).append('svg').attr('width', W).attr('height', H).style('display', 'block');
    const g = svg.append('g').attr('transform', 'translate(' + m.left + ',' + m.top + ')');

    const bins = [...vp.bins].reverse();
    const maxV = d3.max(bins, (d) => d.totalVol) || 1;
    const x = d3.scaleLinear().domain([0, maxV]).range([0, iw]);
    const y = d3.scaleBand().domain(bins.map((d) => d.price)).range([0, ih]).padding(0.14);

    const vaBins = bins.filter((b) => b.inVA);
    if (vaBins.length) {
      const yTop = y(vaBins[0].price);
      const yBot = y(vaBins[vaBins.length - 1].price) + y.bandwidth();
      g.append('rect')
        .attr('x', 0).attr('y', yTop).attr('width', iw).attr('height', Math.max(2, yBot - yTop))
        .attr('fill', pal.accent).attr('opacity', 0.09);
    }

    g.selectAll('rect.vp-buy').data(bins).enter().append('rect')
      .attr('class', 'vp-buy')
      .attr('x', 0)
      .attr('y', (d) => y(d.price))
      .attr('height', y.bandwidth())
      .attr('width', (d) => x(d.buyVol))
      .attr('fill', (d) => (d.isPOC ? pal.amber : pal.up))
      .attr('opacity', (d) => (d.inVA ? 0.88 : 0.45))
      .append('title').text((d) => fmtPrice(d.price) + ' · Buy: ' + d.buyVol.toLocaleString() + ' · Sell: ' + d.sellVol.toLocaleString());

    g.selectAll('rect.vp-sell').data(bins).enter().append('rect')
      .attr('class', 'vp-sell')
      .attr('x', (d) => x(d.buyVol))
      .attr('y', (d) => y(d.price))
      .attr('height', y.bandwidth())
      .attr('width', (d) => x(d.sellVol))
      .attr('fill', (d) => (d.isPOC ? pal.amber : pal.dn))
      .attr('opacity', (d) => (d.inVA ? 0.88 : 0.45))
      .append('title').text((d) => fmtPrice(d.price) + ' · Total: ' + d.totalVol.toLocaleString());

    const pocBin = bins.find((b) => b.isPOC);
    if (pocBin) {
      const py = y(pocBin.price) + y.bandwidth() / 2;
      g.append('line').attr('x1', 0).attr('x2', iw).attr('y1', py).attr('y2', py)
        .attr('stroke', pal.amber).attr('stroke-width', 1.5).attr('stroke-dasharray', '4,3');
      g.append('text').attr('x', iw - 4).attr('y', py - 4).attr('text-anchor', 'end')
        .attr('fill', pal.amber).attr('font-size', 11).attr('font-family', 'IBM Plex Mono, monospace').attr('font-weight', 700)
        .text('POC ' + fmtPrice(pocBin.price));
    }

    const tickPrices = bins.filter((_, i) => i % Math.max(1, Math.floor(bins.length / 7)) === 0).map((d) => d.price);
    g.append('g')
      .call(d3.axisLeft(y).tickValues(tickPrices).tickFormat((d) => fmtPrice(d)))
      .selectAll('text').attr('fill', pal.muted).attr('font-size', 10).attr('font-family', 'IBM Plex Mono, monospace');
    g.selectAll('.domain, .tick line').attr('stroke', pal.line);

    $('#q-vp-meta').textContent = 'POC ' + fmtPrice(vp.poc) + ' · VAH ' + fmtPrice(vp.vah) + ' · VAL ' + fmtPrice(vp.val);
    markLive('vp');
  }

  /* Feature 9: uPlot Fast Tick Chart */
  function renderUPlot() {
    const box = $('#q-uplot-chart');
    if (!box) return;
    if (!window.uPlot) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải uPlot…', 'Loading uPlot…') + '</div>';
      return;
    }
    const td = state.ticks;
    if (!td || !td.ticks || td.ticks.length < 2) {
      box.innerHTML = '<div class="q-loading">' + T('Không có dữ liệu tick gần đây.', 'No recent ticks available.') + '</div>';
      return;
    }
    const pal = themePalette();
    if (uplotInst) { try { uplotInst.destroy(); } catch (e) {} uplotInst = null; }
    box.innerHTML = '';

    const xs = [];
    const ys = [];
    let lastT = -1;
    for (const tk of td.ticks) {
      let t = Number(tk.t);
      if (t <= lastT) t = lastT + 0.001;
      lastT = t;
      xs.push(t);
      ys.push(Number(tk.p));
    }

    const opts = {
      width: Math.max(300, box.clientWidth || 520),
      height: 315,
      scales: { x: { time: true } },
      axes: [
        { stroke: pal.muted, grid: { stroke: pal.line, width: 1 } },
        { stroke: pal.muted, grid: { stroke: pal.line, width: 1 }, values: (u, vals) => vals.map((v) => fmtPrice(v)) },
      ],
      series: [
        {},
        { label: td.symbol, stroke: pal.accent, width: 2, fill: pal.accent + '22' },
      ],
      legend: { show: true },
    };
    uplotInst = new window.uPlot(opts, [xs, ys], box);
    $('#q-tick-meta').textContent = td.ticks.length + ' ' + T('khớp lệnh', 'ticks') + ' · ' + td.source;
    markLive('ticks');
  }

  /* Feature 2: Multi-Exchange API Comparison */
  function renderExchanges() {
    const d = state.exchanges;
    const tbody = $('#q-ex-table tbody');
    const banner = $('#q-arb-banner');
    if (!tbody || !banner) return;
    if (!d || !d.exchanges) {
      banner.textContent = T('Không tải được bảng giá đa sàn.', 'Multi-exchange feed unavailable.');
      return;
    }
    if (d.arbitrage) {
      const a = d.arbitrage;
      banner.innerHTML = T('Chênh lệch liên sàn', 'Cross-exchange spread') + ' (<b>' + esc(d.base) + '</b>): <b>' + fmtPrice(a.crossSpreadUsd) + '</b> (' + a.crossSpreadBps + ' bps) · ' + T('Thấp nhất', 'Low') + ': <b>' + esc(a.lowExchange) + '</b> · ' + T('Cao nhất', 'High') + ': <b>' + esc(a.highExchange) + '</b>';
    } else {
      banner.textContent = d.base + ' · ' + T('Đang theo dõi 6 sàn công khai', 'Tracking 6 public exchanges');
    }
    tbody.innerHTML = d.exchanges.map((r) => {
      if (r.status !== 'ok') {
        return '<tr><td><b>' + esc(r.exchange) + '</b></td><td>' + esc(r.pair) + '</td><td colspan="4" class="num"><span class="q-badge-na">' + T('Không hỗ trợ / tạm ẩn', 'Unavailable') + '</span></td></tr>';
      }
      return '<tr>' +
        '<td><b>' + esc(r.exchange) + '</b> <span class="q-badge-ok">LIVE</span></td>' +
        '<td>' + esc(r.pair) + '</td>' +
        '<td class="num"><b>' + fmtPrice(r.last) + '</b></td>' +
        '<td class="num">' + fmtPrice(r.bid) + ' / ' + fmtPrice(r.ask) + '</td>' +
        '<td class="num">' + (r.spreadBps != null ? r.spreadBps + ' bps' : '—') + '</td>' +
        '<td class="num">' + fmtCompact(r.quoteVol24h) + '</td>' +
      '</tr>';
    }).join('');
    markLive('exchanges');
  }

  /* Feature 3: OpenBB-style Fundamentals & Macro */
  function renderFundamentals() {
    const f = state.fundamentals;
    const grid = $('#q-fund-grid');
    const macroEl = $('#q-macro-strip');
    if (!grid || !macroEl) return;
    if (!f) {
      grid.innerHTML = '<div class="q-loading">' + T('Đang tải dữ liệu cơ bản…', 'Loading fundamentals…') + '</div>';
      return;
    }
    const m = f.metrics || {};
    let items = [];
    if (f.assetType === 'crypto') {
      items = [
        [T('Giá hiện tại', 'Spot Price'), fmtPrice(f.price)],
        [T('Biến động 24h', '24h Change'), fmtPct(f.chgPct)],
        [T('Đỉnh 24h', '24h High'), fmtPrice(m.high24h)],
        [T('Đáy 24h', '24h Low'), fmtPrice(m.low24h)],
        ['VWAP 24h', fmtPrice(m.vwap24h)],
        [T('KL 24h (USD)', '24h Quote Vol'), fmtCompact(m.quoteVol24h)],
        [T('Số giao dịch 24h', '24h Trades'), m.trades24h ? m.trades24h.toLocaleString('en-US') : '—'],
        ['Bid / Ask', fmtPrice(m.bid) + ' / ' + fmtPrice(m.ask)],
      ];
    } else {
      items = [
        [T('Vốn hóa', 'Market Cap'), fmtCompact(m.marketCap)],
        ['P/E (TTM)', m.pe != null ? Number(m.pe).toFixed(2) + 'x' : '—'],
        ['EPS', m.eps != null ? '$' + Number(m.eps).toFixed(2) : '—'],
        [T('Doanh thu (10-K)', 'Revenue (10-K)'), fmtCompact(m.revenue)],
        [T('Lợi nhuận ròng', 'Net Income'), fmtCompact(m.netIncome)],
        [T('Biên ròng', 'Net Margin'), m.netMarginPct != null ? Number(m.netMarginPct).toFixed(1) + '%' : '—'],
        ['ROE', m.roePct != null ? Number(m.roePct).toFixed(1) + '%' : '—'],
        [T('Biên 52 tuần', '52W Range'), m.low52w && m.high52w ? fmtPrice(m.low52w) + ' – ' + fmtPrice(m.high52w) : '—'],
      ];
    }
    grid.innerHTML = items.map(([k, v]) => '<div class="q-fitem"><span>' + esc(k) + '</span><strong>' + esc(v) + '</strong></div>').join('');
    $('#q-fund-meta').textContent = (f.name || f.symbol) + ' · ' + f.source;

    const mac = f.macro || {};
    const labels = { '.SPX': 'S&P 500', '.IXIC': 'Nasdaq', '.VIX': 'VIX', 'US10Y': 'US 10Y', '.DXY': 'DXY' };
    macroEl.innerHTML = Object.entries(labels).map(([k, lbl]) => {
      const q = mac[k];
      if (!q) return '';
      return '<span class="q-mchip"><span>' + lbl + '</span><b>' + Number(q.last).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '</b><em class="' + clsDir(q.chgPct) + '">' + fmtPct(q.chgPct) + '</em></span>';
    }).join('');
    markLive('fund');
  }

  /* Feature 6: ECharts Liquidity Heatmap */
  function renderLiquidity() {
    const box = $('#q-echarts-liq');
    if (!box) return;
    if (!window.echarts) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải ECharts…', 'Loading ECharts…') + '</div>';
      return;
    }
    const liq = state.liquidity;
    if (!liq) {
      box.innerHTML = '<div class="q-loading">' + T('Không có dữ liệu thanh khoản.', 'No liquidity data.') + '</div>';
      return;
    }
    const pal = themePalette();
    if (echartLiq) { try { echartLiq.dispose(); } catch (e) {} echartLiq = null; }
    echartLiq = window.echarts.init(box);

    if (liq.mode === 'orderbook' && liq.levels && liq.levels.length) {
      const bids = liq.levels.filter((l) => l.side === 'bid').reverse();
      const asks = liq.levels.filter((l) => l.side === 'ask');
      const all = [...bids, ...asks];
      const labels = all.map((l) => fmtPrice(l.price));
      const vals = all.map((l) => ({
        value: l.side === 'bid' ? l.notional : -l.notional,
        itemStyle: { color: l.side === 'bid' ? pal.up : pal.dn },
      }));
      const cum = all.map((l) => l.cumNotional);
      echartLiq.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          formatter: (ps) => {
            const item = all[ps[0].dataIndex];
            return '<b>' + item.side.toUpperCase() + ' @ ' + fmtPrice(item.price) + '</b><br/>Size: ' + item.qty.toFixed(4) + '<br/>Notional: ' + fmtCompact(item.notional) + '<br/>Cumulative: ' + fmtCompact(item.cumNotional);
          },
        },
        grid: { left: 68, right: 64, top: 24, bottom: 48 },
        xAxis: { type: 'category', data: labels, axisLabel: { color: pal.muted, fontSize: 10, rotate: 32 }, axisLine: { lineStyle: { color: pal.line } } },
        yAxis: [
          { type: 'value', name: 'Wall ($)', nameTextStyle: { color: pal.muted }, axisLabel: { color: pal.muted, formatter: (v) => fmtCompact(Math.abs(v)) }, splitLine: { lineStyle: { color: pal.line } } },
          { type: 'value', name: 'Cum ($)', nameTextStyle: { color: pal.muted }, axisLabel: { color: pal.muted, formatter: (v) => fmtCompact(v) }, splitLine: { show: false } },
        ],
        series: [
          { name: 'Orderbook Wall', type: 'bar', data: vals, barMaxWidth: 16 },
          { name: 'Cumulative Depth', type: 'line', yAxisIndex: 1, data: cum, smooth: true, showSymbol: false, lineStyle: { color: pal.amber, width: 2 } },
        ],
      });
      $('#q-liq-title').textContent = T('Bản đồ Thanh khoản Sổ lệnh L2 (Bid/Ask Walls)', 'L2 Orderbook Liquidity Heatmap (Bid/Ask Walls)');
      $('#q-liq-meta').textContent = 'Mid ' + fmtPrice(liq.mid) + ' · Imbalance ' + fmtPct(liq.imbalancePct) + ' · Bid ' + fmtCompact(liq.bidNotional) + ' vs Ask ' + fmtCompact(liq.askNotional);
    } else if (liq.mode === 'gex' && liq.strikes && liq.strikes.length) {
      const xs = liq.strikes.map((s) => '$' + s.strike);
      const calls = liq.strikes.map((s) => Math.round(s.callGex / 1e6 * 100) / 100);
      const puts = liq.strikes.map((s) => Math.round(s.putGex / 1e6 * 100) / 100);
      const net = liq.strikes.map((s) => Math.round(s.netGex / 1e6 * 100) / 100);
      echartLiq.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        legend: { textStyle: { color: pal.muted }, top: 2 },
        grid: { left: 62, right: 24, top: 34, bottom: 44 },
        xAxis: { type: 'category', data: xs, axisLabel: { color: pal.muted, fontSize: 10, rotate: 30 }, axisLine: { lineStyle: { color: pal.line } } },
        yAxis: { type: 'value', name: 'GEX ($M / 1%)', nameTextStyle: { color: pal.muted }, axisLabel: { color: pal.muted }, splitLine: { lineStyle: { color: pal.line } } },
        series: [
          { name: 'Call GEX', type: 'bar', stack: 'g', data: calls, itemStyle: { color: pal.up } },
          { name: 'Put GEX', type: 'bar', stack: 'g', data: puts, itemStyle: { color: pal.dn } },
          { name: 'Net GEX', type: 'line', data: net, smooth: true, lineStyle: { color: pal.amber, width: 2 }, itemStyle: { color: pal.amber } },
        ],
      });
      $('#q-liq-title').textContent = T('Bản đồ Thanh khoản Quyền chọn GEX theo Strike', 'Options Liquidity / GEX Profile by Strike');
      $('#q-liq-meta').textContent = 'Spot ' + fmtPrice(liq.spot) + ' · Call Wall $' + (liq.callWall || '—') + ' · Put Wall $' + (liq.putWall || '—') + ' · Flip $' + (liq.gammaFlip ? Number(liq.gammaFlip).toFixed(1) : '—');
    } else {
      box.innerHTML = '<div class="q-loading">' + T('Mã này chưa có snapshot thanh khoản GEX.', 'No GEX liquidity snapshot for this symbol.') + '</div>';
    }
    markLive('liq');
  }

  /* Feature 8: Plotly 3D Volatility Surface */
  function renderVolSurface() {
    const box = $('#q-plotly-vol');
    if (!box) return;
    if (!window.Plotly) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải Plotly.js…', 'Loading Plotly.js…') + '</div>';
      return;
    }
    const v = state.volsurface;
    if (!v || !v.z || !v.z.length) {
      box.innerHTML = '<div class="q-loading">' + T('Không có dữ liệu bề mặt biến động.', 'No volatility surface data.') + '</div>';
      return;
    }
    const pal = themePalette();
    box.innerHTML = '';

    window.Plotly.newPlot(box, [{
      type: 'surface',
      x: v.x,
      y: v.y,
      z: v.z,
      colorscale: 'Viridis',
      contours: { z: { show: true, usecolormap: true, highlightcolor: '#ffffff', project: { z: true } } },
    }], {
      paper_bgcolor: pal.bg,
      plot_bgcolor: pal.bg,
      font: { color: pal.text, family: 'IBM Plex Mono, monospace', size: 11 },
      margin: { l: 0, r: 0, t: 10, b: 0 },
      scene: {
        xaxis: { title: v.xTitle || 'X', gridcolor: pal.line, color: pal.muted },
        yaxis: { title: v.yTitle || 'Y', gridcolor: pal.line, color: pal.muted },
        zaxis: { title: v.zTitle || 'Vol (%)', gridcolor: pal.line, color: pal.muted },
        camera: { eye: { x: 1.55, y: 1.45, z: 0.95 } },
      },
    }, { responsive: true, displayModeBar: true, displaylogo: false });

    $('#q-vol-meta').textContent = v.symbol + ' · ' + v.source;
    markLive('vol');
  }

  /* Feature 10: 3d-force-graph Correlation Network */
  function renderNetwork() {
    const box = $('#q-force-net');
    if (!box) return;
    if (!window.ForceGraph3D) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải 3d-force-graph…', 'Loading 3d-force-graph…') + '</div>';
      return;
    }
    const net = state.network;
    if (!net || !net.nodes || !net.nodes.length) {
      box.innerHTML = '<div class="q-loading">' + T('Chưa có dữ liệu mạng lưới.', 'No network data.') + '</div>';
      return;
    }
    box.innerHTML = '';
    const colors = {
      Index: '#83dabb', Tech: '#38bdf8', Comm: '#a78bfa', Cons: '#fbbf24',
      Fin: '#34d399', Energy: '#fb923c', Health: '#f472b6', Macro: '#e2e8f0',
      L1: '#38bdf8', DeFi: '#a78bfa', Pay: '#34d399', Meme: '#fbbf24',
    };
    const data = {
      nodes: net.nodes.map((n) => Object.assign({}, n)),
      links: net.links.map((l) => Object.assign({}, l)),
    };

    forceGraph = window.ForceGraph3D()(box)
      .width(box.clientWidth || 520)
      .height(420)
      .backgroundColor('#0d1512')
      .graphData(data)
      .nodeLabel((n) => n.id + ' (' + n.group + ') · ' + fmtPrice(n.price) + ' · ' + fmtPct(n.chgPct))
      .nodeColor((n) => colors[n.group] || '#83dabb')
      .nodeVal((n) => n.val || 6)
      .linkColor((l) => (l.corr >= 0 ? 'rgba(74, 212, 163, 0.55)' : 'rgba(242, 121, 134, 0.65)'))
      .linkWidth((l) => Math.max(0.6, Math.abs(l.corr) * 2.4))
      .linkLabel((l) => 'r = ' + l.corr);

    $('#q-net-note').textContent = net.source + ' · ' + net.nodes.length + ' ' + T('nút', 'nodes') + ', ' + net.links.length + ' ' + T('liên kết', 'links') + ' (|r| >= ' + net.threshold + ').';
    markLive('net');
  }

  /* Feature 11: Three.js 3D Market Landscape */
  function renderMarket3D() {
    const box = $('#q-three-box');
    const tip = $('#q-three-tip');
    if (!box) return;
    if (!window.THREE) {
      box.innerHTML = '<div class="q-loading">' + T('Đang tải Three.js…', 'Loading Three.js…') + '</div>';
      return;
    }
    const m3 = state.market3d;
    if (!m3 || !m3.items || !m3.items.length) {
      box.innerHTML = '<div class="q-loading">' + T('Chưa có dữ liệu địa hình 3D.', 'No 3D market data.') + '</div>';
      return;
    }
    if (threeCleanup) { threeCleanup(); threeCleanup = null; }
    box.innerHTML = '';
    if (tip) box.appendChild(tip);

    const THREE = window.THREE;
    const W = Math.max(300, box.clientWidth || 520);
    const H = 420;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d1512);

    const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 200);
    let theta = 0.72, phi = 0.92, radius = 21;
    const updateCam = () => {
      camera.position.set(
        radius * Math.sin(phi) * Math.sin(theta),
        radius * Math.cos(phi),
        radius * Math.sin(phi) * Math.cos(theta)
      );
      camera.lookAt(0, 1.2, 0);
    };
    updateCam();

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(W, H);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    box.appendChild(renderer.domElement);

    scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const dl = new THREE.DirectionalLight(0xffffff, 0.9);
    dl.position.set(12, 20, 14);
    scene.add(dl);
    scene.add(new THREE.GridHelper(18, 12, 0x2a453a, 0x1a2e26));

    const items = m3.items.slice(0, 42);
    const cols = 7;
    const rows = Math.ceil(items.length / cols);
    const meshes = [];

    items.forEach((it, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const h = Math.max(0.45, Math.min(7.5, Math.abs(it.chgPct) * 1.15 + 0.6));
      const geo = new THREE.BoxGeometry(1.15, h, 1.15);
      const up = it.chgPct >= 0;
      const colHex = it.assetType === 'crypto' ? (up ? 0x38bdf8 : 0xfb7185) : (up ? 0x34d399 : 0xe11d48);
      const mat = new THREE.MeshStandardMaterial({ color: colHex, roughness: 0.35, metalness: 0.15 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set((col - (cols - 1) / 2) * 2.1, h / 2, (row - (rows - 1) / 2) * 2.1);
      mesh.userData = it;
      scene.add(mesh);
      meshes.push(mesh);
    });

    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let dragging = false, lx = 0, ly = 0;

    const onDown = (e) => { dragging = true; lx = e.clientX; ly = e.clientY; };
    const onUp = () => { dragging = false; };
    const onMove = (e) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (dragging) {
        theta -= (e.clientX - lx) * 0.008;
        phi = Math.max(0.28, Math.min(1.45, phi - (e.clientY - ly) * 0.008));
        lx = e.clientX; ly = e.clientY;
        updateCam();
      }
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(meshes);
      if (hits.length && tip) {
        const d = hits[0].object.userData;
        tip.hidden = false;
        tip.style.left = Math.min(rect.width - 170, Math.max(8, e.clientX - rect.left + 12)) + 'px';
        tip.style.top = Math.max(8, e.clientY - rect.top - 48) + 'px';
        tip.innerHTML = '<b>' + esc(d.symbol) + '</b> · ' + esc(d.sector) + '<br/>' + fmtPrice(d.price) + ' · <span class="' + clsDir(d.chgPct) + '">' + fmtPct(d.chgPct) + '</span>';
      } else if (tip) {
        tip.hidden = true;
      }
    };
    const onWheel = (e) => {
      e.preventDefault();
      radius = Math.max(10, Math.min(36, radius + e.deltaY * 0.015));
      updateCam();
    };

    renderer.domElement.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    let rafId = 0;
    const loop = () => {
      rafId = requestAnimationFrame(loop);
      if (!dragging) { theta += 0.0018; updateCam(); }
      renderer.render(scene, camera);
    };
    loop();

    threeCleanup = () => {
      cancelAnimationFrame(rafId);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.dispose();
    };

    $('#q-m3d-meta').textContent = items.length + ' ' + T('mã thực tế', 'live tickers') + ' · ' + m3.source;
    markLive('m3d');
  }

  async function loadSymbolBundle() {
    const sym = state.symbol;
    const iv = state.interval;
    setStatus(T('Đang tải dữ liệu ' + sym + ' (' + iv + ')…', 'Loading ' + sym + ' (' + iv + ')…'), true);

    const baseMatch = sym.match(/^(BTC|ETH|SOL|XRP|DOGE|ADA|AVAX|LINK)/);
    if (baseMatch && state.exBase !== baseMatch[1]) {
      state.exBase = baseMatch[1];
      const sel = $('#q-ex-base');
      if (sel) sel.value = state.exBase;
      loadExchanges();
    }

    const jobs = [
      fetchJson('/api/quant/klines?symbol=' + encodeURIComponent(sym) + '&interval=' + encodeURIComponent(iv) + '&limit=240')
        .then((d) => { state.klines = d; renderKpis(); renderLightweight(); renderKLine(); renderVolumeProfile(); })
        .catch(() => { $('#q-candle-meta').textContent = T('Lỗi tải dữ liệu nến', 'OHLCV load error'); }),
      fetchJson('/api/quant/fundamentals?symbol=' + encodeURIComponent(sym))
        .then((d) => { state.fundamentals = d; renderKpis(); renderFundamentals(); })
        .catch(() => {}),
      fetchJson('/api/quant/liquidity?symbol=' + encodeURIComponent(sym))
        .then((d) => { state.liquidity = d; renderLiquidity(); })
        .catch(() => {}),
      fetchJson('/api/quant/volsurface?symbol=' + encodeURIComponent(sym))
        .then((d) => { state.volsurface = d; renderVolSurface(); })
        .catch(() => {}),
      fetchJson('/api/quant/ticks?symbol=' + encodeURIComponent(sym))
        .then((d) => { state.ticks = d; renderUPlot(); })
        .catch(() => {}),
    ];

    await Promise.allSettled(jobs);
    const nowStr = new Date().toLocaleTimeString(isEn() ? 'en-US' : 'vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setStatus(T('Đã cập nhật ' + sym + ' · ' + nowStr, 'Updated ' + sym + ' · ' + nowStr), true);
  }

  async function loadExchanges() {
    try {
      state.exchanges = await fetchJson('/api/quant/exchanges?base=' + encodeURIComponent(state.exBase));
      renderExchanges();
    } catch (e) {}
  }

  async function loadNetwork() {
    const box = $('#q-force-net');
    if (box) box.innerHTML = '<div class="q-loading">' + T('Đang tính ma trận tương quan thực tế…', 'Computing live correlation matrix…') + '</div>';
    try {
      state.network = await fetchJson('/api/quant/network?mode=' + encodeURIComponent(state.netMode));
      renderNetwork();
    } catch (e) {}
  }

  async function loadMarket3D() {
    try {
      state.market3d = await fetchJson('/api/quant/market3d');
      renderMarket3D();
    } catch (e) {}
  }

  function applyView(view) {
    state.view = view;
    $$('.q-vtab').forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', String(on));
    });
    $$('.quant-grid').forEach((sec) => {
      const show = view === 'all' || sec.dataset.section === view;
      sec.hidden = !show;
      if (show) animateEl(sec, { opacity: [0.25, 1], transform: ['translateY(8px)', 'translateY(0px)'] }, { duration: 0.28 });
    });
    setTimeout(() => {
      if (echartLiq) try { echartLiq.resize(); } catch (e) {}
      if (klineChart) try { klineChart.resize(); } catch (e) {}
      if (lwChart && $('#q-lw-chart')) try { lwChart.applyOptions({ width: $('#q-lw-chart').clientWidth }); } catch (e) {}
      if (window.Plotly && $('#q-plotly-vol') && state.volsurface) try { window.Plotly.Plots.resize($('#q-plotly-vol')); } catch (e) {}
      renderVolumeProfile();
      renderUPlot();
    }, 60);
  }

  function bindUI() {
    $('#q-sym-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = ($('#q-sym-input').value || '').trim().toUpperCase();
      if (!val) return;
      state.symbol = val;
      $$('.q-chip').forEach((c) => c.classList.toggle('is-on', c.dataset.sym === val));
      loadSymbolBundle();
    });

    $$('.q-chip').forEach((btn) => btn.addEventListener('click', () => {
      const s = btn.dataset.sym;
      state.symbol = s;
      $('#q-sym-input').value = s;
      $$('.q-chip').forEach((c) => c.classList.toggle('is-on', c.dataset.sym === s));
      loadSymbolBundle();
    }));

    $$('.q-tf').forEach((btn) => btn.addEventListener('click', () => {
      state.interval = btn.dataset.tf;
      $$('.q-tf').forEach((b) => b.classList.toggle('is-on', b === btn));
      loadSymbolBundle();
    }));

    $$('.q-vtab').forEach((btn) => btn.addEventListener('click', () => applyView(btn.dataset.view)));

    $$('.q-ind').forEach((btn) => btn.addEventListener('click', () => {
      const ind = btn.dataset.ind;
      state.activeInds[ind] = !state.activeInds[ind];
      btn.classList.toggle('is-on', state.activeInds[ind]);
      renderKLine();
    }));

    $('#q-ex-base').addEventListener('change', (e) => {
      state.exBase = e.target.value;
      loadExchanges();
    });

    $$('.q-seg[data-net]').forEach((btn) => btn.addEventListener('click', () => {
      state.netMode = btn.dataset.net;
      $$('.q-seg[data-net]').forEach((b) => b.classList.toggle('is-on', b === btn));
      loadNetwork();
    }));

    $('#q-refresh-all').addEventListener('click', () => {
      loadSymbolBundle();
      loadExchanges();
      loadNetwork();
      loadMarket3D();
    });

    document.addEventListener('pw:theme', () => {
      renderLightweight();
      renderKLine();
      renderVolumeProfile();
      renderUPlot();
      renderLiquidity();
      renderVolSurface();
    });
    if (window.I18N && window.I18N.onChange) {
      window.I18N.onChange(() => {
        renderKpis();
        renderExchanges();
        renderFundamentals();
        renderLiquidity();
      });
    }

    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (lwChart && $('#q-lw-chart')) try { lwChart.applyOptions({ width: $('#q-lw-chart').clientWidth }); } catch (e) {}
        if (klineChart) try { klineChart.resize(); } catch (e) {}
        if (echartLiq) try { echartLiq.resize(); } catch (e) {}
        renderVolumeProfile();
        renderUPlot();
      }, 160);
    });
  }

  function boot() {
    if (window.Desk && typeof window.Desk.mount === 'function') window.Desk.mount();
    bindUI();
    animateEl($('.quant-hero'), { opacity: [0, 1], transform: ['translateY(10px)', 'translateY(0px)'] }, { duration: 0.36 });
    loadSymbolBundle();
    loadExchanges();
    loadNetwork();
    loadMarket3D();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
