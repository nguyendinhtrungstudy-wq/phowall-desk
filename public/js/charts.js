/* tiny canvas chart helpers */
window.Charts = (function () {
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  function setup(cv, h) {
    const dpr = window.devicePixelRatio || 1, w = cv.parentNode.clientWidth;
    cv.style.width = w + 'px'; cv.style.height = h + 'px'; cv.width = w * dpr; cv.height = h * dpr;
    const c = cv.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, w, h);
    return { c, w, h, ink: css('--text-secondary') || '#666', grid: css('--border-lighter') || '#eee', txt: css('--text-primary') || '#111' };
  }
  const fmt = (v) => { const a = Math.abs(v); return a >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : (+v.toFixed(2)) + ''; };
  /* vertical bars; series=[{name,values,color}] grouped (or stacked=false) */
  function bars(cv, labels, series, o = {}) {
    const { c, w, h, ink, grid } = setup(cv, o.height || 280);
    const pad = { l: 54, r: 10, t: 14, b: 34 };
    const all = series.flatMap((s) => s.values.filter((v) => v != null));
    let mx = Math.max(0, ...all), mn = Math.min(0, ...all); if (mx === mn) mx = mn + 1;
    const y = (v) => pad.t + (mx - v) / (mx - mn) * (h - pad.t - pad.b);
    c.font = '11px system-ui'; c.fillStyle = ink; c.strokeStyle = grid; c.textAlign = 'right';
    for (let i = 0; i <= 4; i++) { const v = mn + (mx - mn) * i / 4, yy = y(v); c.beginPath(); c.moveTo(pad.l, yy); c.lineTo(w - pad.r, yy); c.stroke(); c.fillText((o.fmt || fmt)(v), pad.l - 6, yy + 4); }
    const bw = (w - pad.l - pad.r) / labels.length, gw = bw * 0.78 / series.length;
    labels.forEach((lb, i) => {
      series.forEach((s, k) => {
        const v = s.values[i]; if (v == null) return;
        c.fillStyle = typeof s.color === 'function' ? s.color(v, i) : s.color;
        const x = pad.l + i * bw + bw * 0.11 + k * gw; c.fillRect(x, Math.min(y(v), y(0)), Math.max(gw - 1, 1), Math.abs(y(v) - y(0)));
      });
      if (labels.length <= 24 || i % Math.ceil(labels.length / 24) === 0) { c.fillStyle = ink; c.textAlign = 'center'; c.save(); c.translate(pad.l + i * bw + bw / 2, h - pad.b + 12); if (o.rotate) c.rotate(-0.7); c.fillText(lb, 0, 0); c.restore(); }
    });
    if (o.vline != null) { const idx = o.vline; const x = pad.l + idx * bw + bw / 2; c.strokeStyle = '#f59e0b'; c.setLineDash([5, 4]); c.beginPath(); c.moveTo(x, pad.t); c.lineTo(x, h - pad.b); c.stroke(); c.setLineDash([]); c.fillStyle = '#f59e0b'; c.textAlign = 'center'; c.fillText(o.vlabel || 'Spot', x, pad.t + 10); }
    if (series.length > 1) { let x = pad.l; c.textAlign = 'left'; series.forEach((s) => { c.fillStyle = typeof s.color === 'function' ? '#888' : s.color; c.fillRect(x, 2, 10, 8); c.fillStyle = ink; c.fillText(s.name, x + 14, 10); x += c.measureText(s.name).width + 34; }); }
  }
  function line(cv, xs, ys, o = {}) {
    const { c, w, h, ink, grid } = setup(cv, o.height || 240);
    const pad = { l: 60, r: 10, t: 12, b: 26 };
    let mx = Math.max(...ys), mn = Math.min(...ys); if (mx === mn) mx += 1;
    const X = (i) => pad.l + i / (xs.length - 1) * (w - pad.l - pad.r), Y = (v) => pad.t + (mx - v) / (mx - mn) * (h - pad.t - pad.b);
    c.font = '11px system-ui'; c.strokeStyle = grid; c.fillStyle = ink; c.textAlign = 'right';
    for (let i = 0; i <= 4; i++) { const v = mn + (mx - mn) * i / 4; c.beginPath(); c.moveTo(pad.l, Y(v)); c.lineTo(w - pad.r, Y(v)); c.stroke(); c.fillText((o.fmt || fmt)(v), pad.l - 6, Y(v) + 4); }
    if (mn < 0 && mx > 0) { c.strokeStyle = ink; c.beginPath(); c.moveTo(pad.l, Y(0)); c.lineTo(w - pad.r, Y(0)); c.stroke(); }
    c.strokeStyle = o.color || '#10b981'; c.lineWidth = 2; c.beginPath(); ys.forEach((v, i) => (i ? c.lineTo(X(i), Y(v)) : c.moveTo(X(i), Y(v)))); c.stroke(); c.lineWidth = 1;
    c.fillStyle = ink; c.textAlign = 'center';
    [0, Math.floor(xs.length / 2), xs.length - 1].forEach((i) => c.fillText(xs[i], X(i), h - 8));
    (o.marks || []).forEach((m) => { const xi = xs.reduce((b, v, i) => (Math.abs(v - m.x) < Math.abs(xs[b] - m.x) ? i : b), 0); c.strokeStyle = m.color; c.setLineDash([5, 4]); c.beginPath(); c.moveTo(X(xi), pad.t); c.lineTo(X(xi), h - pad.b); c.stroke(); c.setLineDash([]); c.fillStyle = m.color; c.fillText(m.label, X(xi), pad.t + 10); });
  }
  /* relative rotation graph */
  function rrg(cv, series, o = {}) {
    const { c, w, h, ink, grid, txt } = setup(cv, o.height || 560);
    const pad = 36; const xs = series.flatMap((s) => s.points.map((p) => p.x)), ys = series.flatMap((s) => s.points.map((p) => p.y));
    const span = Math.max(4, ...xs.map((v) => Math.abs(v - 100)), ...ys.map((v) => Math.abs(v - 100))) * 1.15;
    const X = (v) => pad + (v - (100 - span)) / (2 * span) * (w - 2 * pad), Y = (v) => pad + ((100 + span) - v) / (2 * span) * (h - 2 * pad);
    const quads = [[100, 100, '#16a34a22', 'Leading', 'tr'], [100 - span, 100, '#2563eb22', 'Improving', 'tl'], [100 - span, 100 - span, '#dc262622', 'Lagging', 'bl'], [100, 100 - span, '#f59e0b22', 'Weakening', 'br']];
    quads.forEach(([x0, y0, col, name, pos]) => {
      const x1 = x0 === 100 ? 100 + span : 100, yy1 = y0 === 100 ? 100 + span : 100;
      c.fillStyle = col; c.fillRect(X(x0), Y(yy1), X(x1) - X(x0), Y(y0) - Y(yy1));
      c.fillStyle = ink; c.font = '600 13px system-ui'; c.textAlign = pos[1] === 'r' ? 'right' : 'left';
      c.fillText(name.toUpperCase(), pos[1] === 'r' ? X(100 + span) - 10 : X(100 - span) + 10, pos[0] === 't' ? Y(100 + span) + 20 : Y(100 - span) - 10);
    });
    c.strokeStyle = ink; c.beginPath(); c.moveTo(X(100), Y(100 - span)); c.lineTo(X(100), Y(100 + span)); c.moveTo(X(100 - span), Y(100)); c.lineTo(X(100 + span), Y(100)); c.stroke();
    c.fillStyle = ink; c.font = '11px system-ui'; c.textAlign = 'center'; c.fillText('RS-Ratio →', w / 2, h - 8);
    c.save(); c.translate(12, h / 2); c.rotate(-Math.PI / 2); c.fillText('RS-Momentum →', 0, 0); c.restore();
    const pal = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#475569', '#0d9488'];
    series.forEach((s, k) => {
      const col = pal[k % pal.length]; c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 1.6;
      c.beginPath(); s.points.forEach((p, i) => (i ? c.lineTo(X(p.x), Y(p.y)) : c.moveTo(X(p.x), Y(p.y)))); c.stroke();
      s.points.forEach((p, i) => { c.beginPath(); c.arc(X(p.x), Y(p.y), i === s.points.length - 1 ? 6 : 2.4, 0, 7); c.fill(); });
      const l = s.points[s.points.length - 1]; c.font = '600 12px system-ui'; c.textAlign = 'left'; c.fillStyle = txt; c.fillText(s.symbol, X(l.x) + 9, Y(l.y) + 4);
    });
    c.lineWidth = 1;
  }
  /* two lines with separate axes */
  function dual(cv, xs, a, b, o = {}) {
    const { c, w, h, ink, grid } = setup(cv, o.height || 300);
    const pad = { l: 62, r: 62, t: 22, b: 26 };
    const rng = (arr) => { let mx = Math.max(...arr.filter((v) => v != null)), mn = Math.min(...arr.filter((v) => v != null)); const p = (mx - mn) * 0.08 || 1; return [mn - p, mx + p]; };
    const [a0, a1] = rng(a), [b0, b1] = rng(b.filter((v) => v != null));
    const X = (i) => pad.l + i / (xs.length - 1) * (w - pad.l - pad.r);
    const YA = (v) => pad.t + (a1 - v) / (a1 - a0) * (h - pad.t - pad.b), YB = (v) => pad.t + (b1 - v) / (b1 - b0) * (h - pad.t - pad.b);
    c.font = '11px system-ui'; c.strokeStyle = grid;
    for (let i = 0; i <= 4; i++) { const ya = a0 + (a1 - a0) * i / 4, yb = b0 + (b1 - b0) * i / 4; const yy = YA(ya); c.beginPath(); c.moveTo(pad.l, yy); c.lineTo(w - pad.r, yy); c.stroke(); c.fillStyle = o.ca || '#10b981'; c.textAlign = 'right'; c.fillText((o.fa || fmt)(ya), pad.l - 6, yy + 4); c.fillStyle = o.cb || '#2563eb'; c.textAlign = 'left'; c.fillText((o.fb || fmt)(yb), w - pad.r + 6, YB(yb) + 4); }
    const path = (arr, Y, col) => { c.strokeStyle = col; c.lineWidth = 2; c.beginPath(); let st = false; arr.forEach((v, i) => { if (v == null) return; st ? c.lineTo(X(i), Y(v)) : c.moveTo(X(i), Y(v)); st = true; }); c.stroke(); c.lineWidth = 1; };
    path(a, YA, o.ca || '#10b981'); path(b, YB, o.cb || '#2563eb');
    c.fillStyle = ink; c.textAlign = 'center'; [0, Math.floor(xs.length / 2), xs.length - 1].forEach((i) => c.fillText(xs[i], X(i), h - 8));
    c.textAlign = 'left'; c.fillStyle = o.ca || '#10b981'; c.fillText('■ ' + (o.la || 'A'), pad.l, 12); c.fillStyle = o.cb || '#2563eb'; c.fillText('■ ' + (o.lb || 'B'), pad.l + 160, 12);
  }
  return { bars, line, rrg, dual, fmt };
})();
