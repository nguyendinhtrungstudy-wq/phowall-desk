import {byId,localTime} from './research-data.js';

const usd = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2});
const vi = new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2});
const vi0 = new Intl.NumberFormat('vi-VN',{maximumFractionDigits:0});

function text(id, value) {
  const el = byId(id);
  if (el) el.textContent = value;
}

function fmtUsd(v) { return v == null || !Number.isFinite(v) ? '—' : usd.format(v); }
function fmtN(v, digits=1) {
  if (v == null || !Number.isFinite(v)) return '—';
  return new Intl.NumberFormat('vi-VN',{maximumFractionDigits:digits}).format(v);
}
function fmtPct(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  const n = new Intl.NumberFormat('vi-VN',{maximumFractionDigits:1,signDisplay:'exceptZero'}).format(v);
  return n + '%';
}
function colorOf(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback || '#888';
}
function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
  }[c]));
}
function shortDate(iso) {
  if (!iso) return '—';
  const s = localTime(iso);
  // dd/mm/yyyy -> dd/mm when space is tight; callers decide
  return s;
}
function axisDate(iso) {
  const s = localTime(iso);
  return /^\d{2}\/\d{2}\/\d{4}$/.test(s) ? s.slice(0, 5) : s;
}
function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekMonday(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

function sliceRange(rows, range, dateKey='date') {
  if (!rows || !rows.length || range === 'all') return rows || [];
  const days = range === '30' ? 30 : 90;
  const last = rows[rows.length - 1][dateKey];
  const cut = addDays(last, -(days - 1));
  return rows.filter(r => r[dateKey] >= cut);
}

function rolling(rows, key, n=7) {
  const out = [];
  const window = [];
  for (const r of rows) {
    const v = r[key];
    window.push(Number.isFinite(v) ? v : null);
    if (window.length > n) window.shift();
    const nums = window.filter(x => x != null);
    out.push({
      date: r.date,
      value: nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null,
    });
  }
  return out;
}

function weeklyStacks(rows, keys) {
  const map = new Map();
  for (const r of rows) {
    if (!r.date) continue;
    const w = weekMonday(r.date);
    if (!map.has(w)) {
      const rec = {date: w};
      for (const k of keys) rec[k] = 0;
      rec._days = 0;
      map.set(w, rec);
    }
    const rec = map.get(w);
    rec._days += 1;
    for (const k of keys) rec[k] += Number(r[k]) || 0;
  }
  return [...map.values()];
}

const chartState = {};
function stateOf(id) {
  if (!chartState[id]) chartState[id] = {range: '90', daily: false};
  return chartState[id];
}

function ensureBox(canvas) {
  let box = canvas.closest('.hz-chart-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'hz-chart-box';
    canvas.parentNode.insertBefore(box, canvas);
    box.appendChild(canvas);
  }
  let tip = box.querySelector('.hz-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'hz-tip';
    tip.hidden = true;
    box.appendChild(tip);
  }
  return {box, tip};
}

function hzDraw(canvas, spec) {
  const {box, tip} = ensureBox(canvas);
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (width < 70 || height < 40) return;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const styles = getComputedStyle(canvas);
  const muted = styles.getPropertyValue('--desk-muted').trim() || '#888';
  const line = styles.getPropertyValue('--desk-line').trim() || '#ddd';
  const series = (spec.series || []).filter(s => (s.points || []).some(p => Number.isFinite(p.value) || (p.stack && Object.values(p.stack).some(Number.isFinite))));
  const allVals = [];
  for (const s of series) {
    for (const p of s.points || []) {
      if (Number.isFinite(p.value)) allVals.push(p.value);
      if (p.stack) {
        const sum = Object.values(p.stack).reduce((a, b) => a + (Number(b) || 0), 0);
        allVals.push(sum);
      }
    }
  }
  if (!allVals.length) return;
  const pad = 1.08;
  let low = spec.min != null ? spec.min : Math.min(...allVals);
  let high = spec.max != null ? spec.max : Math.max(...allVals);
  if (high === low) { high = low + 1; if (spec.min == null && low > 0) low = 0; }
  if (spec.min == null && low > 0) low = 0;
  high = high * pad;
  const left = 52, top = 12, right = 14, bottom = 32;
  const w = width - left - right, h = height - top - bottom;
  const dates = spec.categories || [...new Set(series.flatMap(s => s.points.map(p => p.date)))].sort();
  if (!dates.length) return;
  const cat = spec.mode === 'stackbar';
  const x = (date) => {
    if (cat) {
      const i = dates.indexOf(date);
      const step = w / Math.max(dates.length, 1);
      return left + (i + 0.5) * step;
    }
    const first = Date.parse(dates[0] + 'T00:00:00Z');
    const last = Date.parse(dates[dates.length - 1] + 'T00:00:00Z');
    const t = Date.parse(date + 'T00:00:00Z');
    return left + (t - first) / Math.max(last - first, 1) * w;
  };
  const y = (v) => top + (high - v) / Math.max(high - low, 1e-9) * h;
  const format = spec.format || (v => (Math.abs(v) >= 10 ? String(Math.round(v)) : v.toFixed(1)));

  ctx.clearRect(0, 0, width, height);
  ctx.font = '12px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = muted;
  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const value = high - (high - low) * i / 4;
    const yy = y(value);
    ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(left + w, yy); ctx.stroke();
    ctx.fillText(format(value), left - 6, yy);
  }

  // x ticks: about one per 90px
  const tickCount = Math.max(2, Math.min(6, Math.floor(w / 90) + 1));
  const tickIdx = [];
  if (dates.length === 1) tickIdx.push(0);
  else {
    for (let i = 0; i < tickCount; i++) {
      tickIdx.push(Math.round(i * (dates.length - 1) / (tickCount - 1)));
    }
  }
  const seen = new Set();
  ctx.textBaseline = 'top';
  ctx.fillStyle = muted;
  for (const i of tickIdx) {
    if (seen.has(i)) continue;
    seen.add(i);
    const d = dates[i];
    const xx = x(d);
    ctx.textAlign = i === 0 ? 'left' : i === dates.length - 1 ? 'right' : 'center';
    ctx.fillText(axisDate(d), xx, top + h + 8);
  }

  // bars first, then lines
  if (cat) {
    const keys = spec.stackKeys || [];
    const step = w / Math.max(dates.length, 1);
    const bw = Math.max(3, Math.min(28, step * 0.7));
    const colorMap = spec.stackColors || {};
    for (const date of dates) {
      const point = (series[0] && series[0].points.find(p => p.date === date)) || {};
      const stack = point.stack || {};
      let acc = 0;
      const xx = x(date);
      for (const k of keys) {
        const v = Number(stack[k]) || 0;
        if (v <= 0) continue;
        ctx.fillStyle = colorMap[k] || colorOf('--desk-accent', '#3b6');
        const y0 = y(acc);
        const y1 = y(acc + v);
        ctx.fillRect(xx - bw / 2, y1, bw, Math.max(1, y0 - y1));
        acc += v;
      }
    }
  }

  for (const s of series) {
    if (s.hideLine || s.kind === 'stack') continue;
    ctx.strokeStyle = s.color || colorOf('--desk-accent', '#3b6');
    ctx.lineWidth = s.width || 2.6;
    ctx.setLineDash(s.dash || []);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    let started = false;
    for (const p of s.points) {
      if (!Number.isFinite(p.value)) { started = false; continue; }
      const xx = x(p.date), yy = y(p.value);
      if (s.step && started) {
        ctx.lineTo(xx, ctx._lastY ?? yy);
        ctx.lineTo(xx, yy);
      } else if (started) ctx.lineTo(xx, yy);
      else ctx.moveTo(xx, yy);
      started = true;
      ctx._lastY = yy;
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  canvas._hz = {spec, dates, x, y, left, top, w, h, box, tip, cat};
  if (!canvas._hzBound) {
    canvas._hzBound = true;
    const hide = () => { const st = canvas._hz; if (st) st.tip.hidden = true; };
    canvas.addEventListener('pointerleave', hide);
    canvas.addEventListener('pointermove', ev => {
      const st = canvas._hz;
      if (!st) return;
      const rect = canvas.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      if (px < st.left || px > st.left + st.w || py < st.top || py > st.top + st.h) {
        st.tip.hidden = true;
        return;
      }
      let best = st.dates[0], bestDist = Infinity;
      for (const d of st.dates) {
        const dist = Math.abs(st.x(d) - px);
        if (dist < bestDist) { bestDist = dist; best = d; }
      }
      const rows = [];
      for (const s of st.spec.series || []) {
        const p = (s.points || []).find(pt => pt.date === best);
        if (!p) continue;
        if (p.stack && st.spec.stackKeys) {
          let total = 0;
          for (const k of st.spec.stackKeys) {
            const v = Number(p.stack[k]) || 0;
            total += v;
            rows.push({
              label: (st.spec.stackLabels && st.spec.stackLabels[k]) || k,
              value: (st.spec.format || fmtN)(v),
              color: (st.spec.stackColors || {})[k],
            });
          }
          rows.push({label: 'Tổng', value: (st.spec.format || fmtN)(total), color: 'transparent'});
        } else if (Number.isFinite(p.value)) {
          rows.push({
            label: s.label || '',
            value: (s.format || st.spec.format || (v => fmtN(v, 2)))(p.value),
            color: s.color,
          });
        }
      }
      if (!rows.length) { st.tip.hidden = true; return; }
      const title = st.cat
        ? ('Tuần ' + shortDate(best))
        : shortDate(best);
      st.tip.innerHTML = '<strong>' + escHtml(title) + '</strong>' + rows.map(r =>
        '<div class="hz-tip-row"><span><i class="hz-swatch" style="background:' + escHtml(r.color || '#888') + '"></i>' +
        escHtml(r.label) + '</span><span>' + escHtml(r.value) + '</span></div>'
      ).join('');
      st.tip.hidden = false;
      const tw = st.tip.offsetWidth, th = st.tip.offsetHeight;
      let leftTip = st.x(best) + 12;
      if (leftTip + tw > canvas.clientWidth - 4) leftTip = st.x(best) - tw - 12;
      let topTip = py - th - 8;
      if (topTip < 0) topTip = py + 14;
      st.tip.style.left = Math.max(4, leftTip) + 'px';
      st.tip.style.top = Math.max(0, topTip) + 'px';
    });
  }
}

let toolsBound = false;
function bindChartTools() {
  if (toolsBound) return;
  toolsBound = true;
  document.addEventListener('click', ev => {
    const btn = ev.target.closest('[data-hz-range]');
    if (!btn) return;
    const tools = btn.closest('[data-hz-chart]');
    if (!tools) return;
    const st = stateOf(tools.dataset.hzChart);
    st.range = btn.dataset.hzRange;
    tools.querySelectorAll('[data-hz-range]').forEach(b => {
      b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
    });
    if (last) render(last);
  });
  document.addEventListener('change', ev => {
    const input = ev.target.closest('[data-hz-daily]');
    if (!input) return;
    const tools = input.closest('[data-hz-chart]');
    if (!tools) return;
    stateOf(tools.dataset.hzChart).daily = input.checked;
    if (last) render(last);
  });
}

function drawTransits(rows) {
  const canvas = byId('hz-transit-chart');
  if (!canvas) return;
  const st = stateOf('transit');
  const sliced = sliceRange(rows, st.range);
  const keys = ['n_tanker','n_container','n_dry_bulk','n_general_cargo','n_roro'];
  const weeks = weeklyStacks(sliced, keys);
  const colors = {
    n_tanker: colorOf('--desk-accent', '#c45c26'),
    n_container: colorOf('--research-blue', '#2f6fed'),
    n_dry_bulk: '#c9842a',
    n_general_cargo: colorOf('--desk-muted', '#8a8a8a'),
    n_roro: '#7a5c8a',
  };
  const labels = {
    n_tanker: 'Tàu chở dầu',
    n_container: 'Container',
    n_dry_bulk: 'Hàng rời khô',
    n_general_cargo: 'Hàng tổng hợp',
    n_roro: 'Ro-Ro',
  };
  hzDraw(canvas, {
    mode: 'stackbar',
    categories: weeks.map(w => w.date),
    stackKeys: keys,
    stackColors: colors,
    stackLabels: labels,
    min: 0,
    format: v => vi0.format(Math.round(v)),
    series: [{
      kind: 'stack',
      hideLine: true,
      points: weeks.map(w => ({date: w.date, stack: Object.fromEntries(keys.map(k => [k, w[k]]))})),
    }],
  });
}

function drawFlows(rows, baseline) {
  const canvas = byId('hz-flow-chart');
  if (!canvas) return;
  const st = stateOf('flow');
  const sliced = sliceRange(rows, st.range);
  const avg7 = rolling(sliced, 'eia_scaled_mbpd', 7);
  const series = [];
  if (st.daily) {
    series.push({
      label: 'AIS hiệu chỉnh, từng ngày',
      color: colorOf('--desk-accent', '#c45c26'),
      width: 1.4,
      points: sliced.map(r => ({date: r.date, value: r.eia_scaled_mbpd})),
      format: v => fmtN(v, 2) + ' mb/d',
    });
  }
  series.push({
    label: 'AIS hiệu chỉnh, TB 7 ngày',
    color: colorOf('--desk-accent', '#c45c26'),
    width: 3,
    points: avg7,
    format: v => fmtN(v, 2) + ' mb/d',
  });
  series.push({
    label: 'Thùng được hộ tống',
    color: '#1a7f64',
    width: 3,
    step: true,
    points: sliced.map(r => ({date: r.date, value: r.escorted_mbpd})),
    format: v => fmtN(v, 2) + ' mb/d',
  });
  if (baseline != null) {
    series.push({
      label: 'Mốc EIA 4Q25',
      color: colorOf('--desk-muted', '#8a8a8a'),
      width: 1.4,
      dash: [5, 4],
      points: sliced.length ? [
        {date: sliced[0].date, value: baseline},
        {date: sliced[sliced.length - 1].date, value: baseline},
      ] : [],
      format: v => fmtN(v, 1) + ' mb/d',
    });
  }
  hzDraw(canvas, {min: 0, format: v => v.toFixed(1), series});
}

function drawPrice(rows) {
  const canvas = byId('hz-price-chart');
  if (!canvas) return;
  const st = stateOf('price');
  const sliced = sliceRange(rows, st.range);
  const series = [];
  const defs = [
    ['model_usd', 'Mô hình không hộ tống', colorOf('--desk-accent', '#c45c26')],
    ['model_escort_usd', 'Mô hình có hộ tống', '#c9842a'],
    ['brent', 'Brent thực tế', colorOf('--research-blue', '#2f6fed')],
  ];
  if (st.daily) {
    for (const [key, label, color] of defs) {
      series.push({
        label: label + ' (ngày)',
        color, width: 1.4,
        points: sliced.map(r => ({date: r.date, value: r[key]})),
        format: fmtUsd,
      });
    }
  }
  for (const [key, label, color] of defs) {
    series.push({
      label: label + ' (TB 7 ngày)',
      color, width: 3,
      points: rolling(sliced, key, 7),
      format: fmtUsd,
    });
  }
  hzDraw(canvas, {format: v => '$' + Math.round(v), series});
}

function expandWindows(windows) {
  const rows = [];
  for (const w of windows || []) {
    if (!w.start || !w.end || w.assisted_per_day == null) continue;
    const start = new Date(w.start + 'T00:00:00Z');
    const end = new Date(w.end + 'T00:00:00Z');
    for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
      const d = new Date(t).toISOString().slice(0, 10);
      rows.push({date: d, assisted_per_day: w.assisted_per_day});
    }
  }
  return rows;
}

function expandBarrels(reports, until) {
  const rows = [];
  for (const r of reports || []) {
    if (r.mbpd == null || !r.start) continue;
    const start = new Date(r.start + 'T00:00:00Z');
    const end = new Date((r.end || until || r.start) + 'T00:00:00Z');
    for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
      const d = new Date(t).toISOString().slice(0, 10);
      rows.push({date: d, escorted_mbpd: r.mbpd, escorted_kind: r.kind});
    }
  }
  return rows;
}

function kindLabel(kind) {
  if (kind === 'reported') return 'số công bố';
  if (kind === 'carried') return 'mang số gần nhất';
  if (kind === 'estimate') return 'ước tính';
  return kind || '';
}

function renderNews(esc) {
  const news = esc.news || {};
  const dailyN = news.latest_daily;
  const avg7N = news.latest_avg7;
  if (dailyN && dailyN.daily_mbpd != null) {
    text('hz-news-daily', fmtN(dailyN.daily_mbpd, 2) + ' mb/d');
    text('hz-news-daily-sub',
      (dailyN.for_date ? localTime(dailyN.for_date) + ' · ' : '') +
      (dailyN.source || '') +
      (dailyN.confidence === 'high' ? ' · đã xác nhận' : ''));
  } else {
    text('hz-news-daily', 'Chưa có tin mới');
    text('hz-news-daily-sub', 'Chưa có bài nguồn tin cậy nêu rõ số thùng ngày mới hơn công bố đã dùng');
  }
  if (avg7N && avg7N.avg7_mbpd != null) {
    text('hz-news-avg7', fmtN(avg7N.avg7_mbpd, 2) + ' mb/d');
    text('hz-news-avg7-sub',
      (avg7N.source || '') +
      (avg7N.for_date || avg7N.published ? ' · ' + localTime(avg7N.for_date || avg7N.published) : ''));
  } else {
    text('hz-news-avg7', '—');
    text('hz-news-avg7-sub', 'Chưa có số trung bình 7 ngày đã xác nhận');
  }
  text('hz-news-scan', news.scanned_at ? localTime(news.scanned_at) : 'Chưa quét');
  text('hz-news-scan-sub',
    (news.stale ? 'Đang hiện lần quét gần nhất, sẽ quét lại · ' : '') +
    'Chu kỳ khoảng 30 phút' +
    (news.feeds_tried ? (' · ' + (news.feeds_ok || 0) + '/' + news.feeds_tried + ' nguồn') : ''));
  const srcEl = byId('hz-news-source');
  const srcItem = dailyN || avg7N;
  if (srcEl) {
    srcEl.textContent = '';
    if (srcItem && srcItem.url) {
      const a = document.createElement('a');
      a.href = srcItem.url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = srcItem.source || 'Nguồn';
      srcEl.appendChild(a);
    } else {
      srcEl.textContent = '—';
    }
  }
  text('hz-news-source-sub', srcItem && srcItem.title ? srcItem.title : '');
  const note = byId('hz-news-note');
  if (note) {
    note.textContent = news.accepted && news.accepted.length
      ? 'Số thùng từ tin đã xác nhận được đưa vào Δ_eff và giá cân bằng. Tin chưa đủ rõ không được tính.'
      : 'Trang tự quét tin công khai khoảng 30 phút một lần. Chỉ tự nhận khi bài từ nguồn tin cậy nêu rõ Hormuz, hộ tống, và số triệu thùng theo ngày hoặc trung bình 7 ngày.';
  }
  const box = byId('hz-news-unconfirmed');
  if (box) {
    const items = news.unconfirmed || [];
    if (!items.length) {
      box.hidden = true;
      box.innerHTML = '';
    } else {
      box.hidden = false;
      box.innerHTML = '<p class="research-details"><strong>Tin chưa xác nhận</strong> (chưa đủ rõ hoặc chưa phải nguồn tin cậy, không đưa vào công thức):</p><ul>' +
        items.map(it => {
          const label = escHtml(it.title || 'Tin');
          const link = it.url ? '<a href="' + escHtml(it.url) + '" target="_blank" rel="noopener">' + label + '</a>' : label;
          const nums = [
            it.daily_mbpd != null ? ('ngày ' + fmtN(it.daily_mbpd, 2) + ' mb/d') : '',
            it.avg7_mbpd != null ? ('TB 7 ngày ' + fmtN(it.avg7_mbpd, 2) + ' mb/d') : '',
          ].filter(Boolean).join(', ');
          return '<li>' + link +
            (it.published || it.for_date ? ' · ' + escHtml(localTime(it.for_date || it.published)) : '') +
            (it.source ? ' · ' + escHtml(it.source) : '') +
            (nums ? ' · ' + escHtml(nums) : '') +
            '.</li>';
        }).join('') + '</ul>';
    }
  }
}

function renderEscort(data) {
  const esc = data.escort || {};
  const latest = esc.latest || {};
  const eq = data.equilibrium || {};
  text('hz-escort-headline', esc.headline_vi || '');
  const kind = latest.escorted_kind;
  text('hz-escort-status',
    (esc.asof ? 'Số liệu hộ tống đến ' + localTime(esc.asof) + ' · ' : '') +
    (kind ? ('Thùng/ngày: ' + kindLabel(kind) + '. ') : '') +
    (latest.assisted_kind === 'reported' ? 'Số lượt tàu: công bố JMIC/US NCAGS.' : ''));
  const mbpd = latest.escorted_mbpd;
  text('hz-escort-bpd', mbpd == null ? '—' : (fmtN(mbpd, 2) + ' mb/d'));
  const barrels = latest.escorted_barrels_per_day;
  text('hz-escort-bpd-sub',
    (barrels == null ? '' : (vi0.format(barrels) + ' thùng/ngày · ')) +
    kindLabel(kind));
  const ships = latest.assisted_per_day;
  const win = latest.assisted_window || {};
  text('hz-escort-ships', ships == null ? '—' : fmtN(ships, 0));
  text('hz-escort-ships-sub',
    win.start ? (localTime(win.start) + '–' + localTime(win.end) +
      (win.total ? (', tổng ' + vi0.format(win.total) + ' lượt') : '') +
      (win.update ? (', JMIC ' + win.update) : '')) : 'Chưa có kỳ công bố');
  text('hz-escort-base', fmtN(latest.baseline_vessels_per_day_2025, 0));
  const active = (esc.operations || []).find(o => o.status === 'active');
  text('hz-escort-op', esc.status === 'active' ? 'Đang hoạt động' : 'Không có hoạt động hộ tống đang công bố');
  text('hz-escort-op-sub', active ? active.name : '');
  text('hz-escort-method', esc.method || '');

  const ops = byId('hz-escort-ops');
  if (ops) {
    ops.innerHTML = (esc.operations || []).map(o => {
      const st = o.status === 'active' ? 'Đang hoạt động' :
        o.status === 'ended' ? 'Đã ngưng' :
        o.status === 'monitoring' ? 'Giám sát' :
        o.status === 'red_sea_thin' ? 'Biển Đỏ, lực lượng mỏng' : o.status;
      return `<li><strong>${escHtml(o.name)}</strong> · ${escHtml(st)}. <span>${escHtml(o.area || '')}. ${escHtml(o.note || '')}</span></li>`;
    }).join('');
  }
  const src = byId('hz-escort-sources');
  if (src) {
    src.innerHTML = '<p class="research-details">Nguồn (kèm ngày):</p><ul>' +
      (esc.sources || []).map(s =>
        `<li><a href="${escHtml(s.url)}" target="_blank" rel="noopener">${escHtml(s.name)}</a>${s.date ? ' · ' + escHtml(localTime(s.date)) : ''}. ${escHtml(s.note || '')}</li>`
      ).join('') + '</ul>';
  }

  renderNews(esc);

  const until = esc.asof || (data.asof);
  const barrelRows = expandBarrels(esc.barrel_reports, until);
  const shipRows = expandWindows(esc.transit_windows);
  const barrelSt = stateOf('escortBarrels');
  const barrelCanvas = byId('hz-escort-barrel-chart');
  if (barrelCanvas) {
    const sliced = sliceRange(barrelRows, barrelSt.range);
    const series = [];
    if (barrelSt.daily) {
      series.push({
        label: 'Từng ngày',
        color: '#1a7f64',
        width: 1.5,
        step: true,
        points: sliced.map(r => ({date: r.date, value: r.escorted_mbpd})),
        format: v => fmtN(v, 2) + ' mb/d',
      });
    }
    series.push({
      label: 'TB 7 ngày',
      color: '#1a7f64',
      width: 3,
      points: rolling(sliced, 'escorted_mbpd', 7),
      format: v => fmtN(v, 2) + ' mb/d',
    });
    hzDraw(barrelCanvas, {min: 0, format: v => v.toFixed(1), series});
  }
  const shipCanvas = byId('hz-escort-ship-chart');
  if (shipCanvas && shipRows.length) {
    const shipSt = stateOf('escortShips');
    const sliced = sliceRange(shipRows, shipSt.range);
    const baseline = latest.baseline_vessels_per_day_2025;
    hzDraw(shipCanvas, {
      min: 0,
      format: v => vi0.format(Math.round(v)),
      series: [
        {
          label: 'Lượt được Mỹ hỗ trợ / ngày',
          color: colorOf('--desk-accent', '#c45c26'),
          width: 3,
          step: true,
          points: sliced.map(r => ({date: r.date, value: r.assisted_per_day})),
          format: v => fmtN(v, 0),
        },
        {
          label: 'Mốc 2025',
          color: colorOf('--desk-muted', '#8a8a8a'),
          width: 1.4,
          dash: [5, 4],
          points: sliced.length ? [
            {date: sliced[0].date, value: baseline},
            {date: sliced[sliced.length - 1].date, value: baseline},
          ] : [],
          format: v => fmtN(v, 0),
        },
      ],
    });
  }
}

function fillTable(rows) {
  const body = byId('hz-day-body');
  if (!body) return;
  const latest = rows.slice(-21).reverse();
  body.innerHTML = latest.map(r => `<tr>
    <td>${localTime(r.date)}</td>
    <td>${fmtN(r.n_total,0)}</td>
    <td>${fmtN(r.n_tanker,0)}</td>
    <td>${fmtN(r.n_container,0)}</td>
    <td>${fmtN(r.n_dry_bulk,0)}</td>
    <td>${fmtN(r.n_general_cargo,0)}</td>
    <td>${fmtN(r.n_roro,0)}</td>
    <td>${r.ais_barrels == null ? '—' : vi0.format(r.ais_barrels)}</td>
    <td>${fmtN(r.eia_scaled_mbpd,2)}</td>
    <td>${fmtN(r.escorted_mbpd,2)}${r.escorted_kind === 'carried' ? ' *' : ''}</td>
    <td>${fmtUsd(r.brent)}</td>
    <td>${fmtUsd(r.model_usd)}</td>
    <td>${fmtUsd(r.model_escort_usd)}</td>
  </tr>`).join('');
}

function fillEia(table) {
  const body = byId('hz-eia-body');
  if (!body || !table) return;
  body.innerHTML = table.rows.map(r => `<tr>
    <td>${r.period}</td>
    <td>${fmtN(r.oil_mbpd,1)}</td>
    <td>${fmtN(r.crude_mbpd,1)}</td>
    <td>${fmtN(r.products_mbpd,1)}</td>
    <td>${fmtN(r.lng_bcfd,1)}</td>
    <td>${fmtN(r.world_supply_mbpd,1)}</td>
  </tr>`).join('');
}

function render(data) {
  bindChartTools();
  const latest = data.latest || {};
  const avg = data.averages || {};
  const eq = data.equilibrium || {};
  const days = data.days || [];
  const official = eq.official_quarterly || {};
  const daily = eq.latest_daily || {};
  const inputs = eq.inputs || {};

  if (byId('ship-data')) {
    const parts = [
      localTime(latest.date) + ' (UTC)',
      fmtN(latest.n_total,0) + ' lượt tàu thương mại',
      fmtN(latest.n_tanker,0) + ' lượt tàu chở dầu/chất lỏng',
    ];
    if (latest.ais_barrels != null) {
      parts.push(vi0.format(latest.ais_barrels) + ' thùng (ước tính từ tấn hàng AIS)');
    }
    byId('ship-data').textContent = parts.join(' · ');
  }

  text('hz-status', (data.stale ? 'Đang hiện số liệu đã lưu, đang làm mới… · ' : '') +
    'PortWatch đến ' + localTime(data.asof) + ' (UTC) · giá Brent gần nhất ' +
    localTime((daily.brent_date || official.brent_date || '')) +
    (data.cache === 'fresh' ? '' : ' · nguồn: bộ nhớ đệm'));
  text('hz-kpi-ships', fmtN(latest.n_total,0));
  text('hz-kpi-tankers', fmtN(latest.n_tanker,0));
  text('hz-kpi-barrels', latest.ais_barrels == null ? '—' : vi0.format(latest.ais_barrels));
  text('hz-kpi-scaled', fmtN(latest.eia_scaled_mbpd,2) + ' mb/d');
  text('hz-kpi-ships-sub', 'Tàu chở dầu ' + fmtN(latest.n_tanker,0));
  text('hz-kpi-avg7', 'TB 7 ngày: ' + fmtN(avg.d7 && avg.d7.n_total,1) + ' lượt');
  text('hz-kpi-barrels-sub', 'AIS thô · ' + fmtN(latest.ais_oil_mbpd,2) + ' triệu thùng/ngày');
  text('hz-kpi-scaled-sub', 'so với EIA 4Q25: ' + fmtPct(latest.vs_eia_baseline_pct));
  text('hz-avg7-flow', fmtN(avg.d7 && avg.d7.ais_oil_mbpd,2) + ' mb/d AIS · hiệu chỉnh xem biểu đồ');
  text('hz-avg30-flow', fmtN(avg.d30 && avg.d30.ais_oil_mbpd,2) + ' mb/d AIS');
  text('hz-base-flow', fmtN(avg.baseline_ais && avg.baseline_ais.ais_oil_mbpd,2) +
    ' mb/d AIS (' + localTime(avg.baseline_ais && avg.baseline_ais.start) +
    '–' + localTime(avg.baseline_ais && avg.baseline_ais.end) + ')');

  const officialNo = official.without_escort || official;
  const officialYes = official.with_escort || {};
  const dailyNo = daily.without_escort || daily;
  const dailyYes = daily.with_escort || {};

  text('hz-official-price', fmtUsd(officialNo.model_usd));
  text('hz-official-brent', 'Brent thực tế ' + fmtUsd(official.brent_usd) +
    (official.brent_date ? ' (' + localTime(official.brent_date) + ')' : ''));
  text('hz-official-gap', official.gap_usd == null ? '' :
    'Chênh mô hình − Brent: ' + fmtUsd(official.gap_usd));
  text('hz-official-detail', 'EIA ' + (official.period || '') +
    ': Q_t = ' + fmtN(official.Q_t_mbpd,1) + ' mb/d, Δ = ' +
    fmtN(officialNo.delta_mbpd,1) + ' so với ' + fmtN(inputs.Q_base_mbpd,1) +
    ' (EIA 4Q25). ' + (official.note || ''));
  text('hz-official-escort-price', fmtUsd(officialYes.model_usd));
  text('hz-official-escort-kind', kindLabel(officialYes.kind));
  text('hz-official-escort-sub', officialYes.model_usd == null ? '' :
    ('Δ_eff = ' + fmtN(officialYes.delta_eff_mbpd,1) +
     ' · Q hộ tống = ' + fmtN(officialYes.Q_escort_mbpd,1) + ' mb/d'));
  text('hz-official-escort-detail', [officialYes.period_note, official.period_mismatch_note].filter(Boolean).join(' '));

  text('hz-daily-price', fmtUsd(dailyNo.model_usd));
  text('hz-daily-brent', 'Brent cùng kỳ ' + fmtUsd(daily.brent_usd) +
    (daily.brent_date ? ' (' + localTime(daily.brent_date) + ')' : ''));
  text('hz-daily-detail', 'Ngày ' + localTime(daily.date) +
    ': Q_t hiệu chỉnh = ' + fmtN(daily.Q_t_mbpd,2) + ' mb/d, Δ = ' +
    fmtN(dailyNo.delta_mbpd,2) + '. ' + (daily.note || ''));
  text('hz-daily-escort-price', fmtUsd(dailyYes.model_usd));
  text('hz-daily-escort-kind', kindLabel(dailyYes.kind) || 'ước lượng');
  text('hz-daily-escort-brent', 'Brent cùng kỳ ' + fmtUsd(daily.brent_usd) +
    (daily.brent_date ? ' (' + localTime(daily.brent_date) + ')' : ''));
  text('hz-daily-escort-detail',
    'Q hộ tống = ' + fmtN(dailyYes.Q_escort_mbpd,2) + ' mb/d, Δ_eff = ' +
    fmtN(dailyYes.delta_eff_mbpd,2) +
    (dailyYes.gap_usd == null ? '' : ('. Chênh mô hình − Brent: ' + fmtUsd(dailyYes.gap_usd))) +
    '. ' + (dailyYes.note || ''));

  text('hz-formula-text', eq.formula || '');
  text('hz-input-p0', fmtUsd(inputs.P0_usd));
  text('hz-input-qbase', fmtN(inputs.Q_base_mbpd,1) + ' mb/d');
  text('hz-input-qworld', fmtN(inputs.Q_world_mbpd,1) + ' mb/d');
  text('hz-input-qescort', fmtN((dailyYes.Q_escort_mbpd != null ? dailyYes.Q_escort_mbpd : (data.escort && data.escort.latest || {}).escorted_mbpd), 2) + ' mb/d');
  text('hz-input-qescort-sub', kindLabel(dailyYes.kind || (data.escort && data.escort.latest || {}).escorted_kind));
  text('hz-input-eps', 'ε_s = ' + inputs.epsilon_supply + ', ε_d = ' + inputs.epsilon_demand);

  const jwc = (data.freight_insurance || {}).jwc || {};
  const bwet = (data.freight_insurance || {}).bwet || {};
  text('hz-jwc', jwc.status === 'listed'
    ? ('Vịnh Ba Tư / Hormuz vẫn nằm trong danh sách vùng rủi ro ' + (jwc.circular || '') +
      ', ban hành ' + localTime(jwc.date) + '. ' + (jwc.note || ''))
    : (jwc.note || 'Chưa lấy được trạng thái JWC.'));
  if (bwet.unavailable) {
    text('hz-bwet', 'Giá ETF cước tàu BWET: không lấy được lúc này. ' + (bwet.note || ''));
  } else {
    text('hz-bwet', (bwet.name || 'BWET') + ': ' + fmtUsd(bwet.last) +
      (bwet.change_pct ? ' (' + bwet.change_pct + ')' : '') +
      (bwet.time ? ' · ' + bwet.time : '') +
      ' · ' + (bwet.source || '') + '. ' + (bwet.note || ''));
  }

  const a = data.assumptions || {};
  text('hz-assumptions',
    '1 tấn ≈ ' + a.barrels_per_metric_ton + ' thùng (giả định dầu thô trung bình). ' +
    (a.barrels_per_metric_ton_note || '') + ' Hệ số hiệu chỉnh EIA 4Q25 = ' +
    fmtN(a.eia_scale,3) + '. ' + (a.ais_warning || ''));

  fillTable(days);
  fillEia(data.eia_quarterly);
  drawTransits(days);
  drawFlows(days, inputs.Q_base_mbpd);
  drawPrice(days);
  renderEscort(data);
}

let last = null;
function show(data) {
  last = data;
  render(data);
}

async function load() {
  const statusEl = byId('hz-status');
  if (statusEl) statusEl.textContent = 'Đang lấy số liệu PortWatch, EIA/FRED…';
  try {
    const response = await fetch('/api/hormuz',{signal:AbortSignal.timeout(45000)});
    const data = await response.json();
    if (!response.ok || !data || data.error) throw new Error((data && data.error) || 'Không tải được /api/hormuz.');
    show(data);
  } catch (error) {
    if (statusEl) statusEl.textContent = error.message;
    if (byId('ship-data') && /IMF PortWatch|Đang lấy/.test(byId('ship-data').textContent)) {
      byId('ship-data').textContent = 'Chưa tải được số lượt tàu từ IMF PortWatch.';
    }
  }
}

window.addEventListener('resize', () => { if (last) render(last); });
document.addEventListener('pw:theme', () => { if (last) render(last); });
load();
