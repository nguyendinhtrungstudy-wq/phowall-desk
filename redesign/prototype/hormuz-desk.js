import {byId,localTime,plot} from './research-data.js';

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
function colorOf(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function points(rows, key) {
  return rows.filter(r => r[key] != null && Number.isFinite(r[key])).map(r => ({date:r.date,value:r[key]}));
}

function constantSeries(rows, value, color) {
  if (value == null || !rows.length) return {color,points:[]};
  return {color,points:[{date:rows[0].date,value},{date:rows[rows.length-1].date,value}]};
}

function drawTransits(rows) {
  const canvas = byId('hz-transit-chart');
  if (!canvas) return;
  const styles = getComputedStyle(canvas);
  const series = [
    ['n_tanker','--desk-accent'],
    ['n_container','--research-blue'],
    ['n_dry_bulk','#c9842a'],
    ['n_general_cargo','--desk-muted'],
    ['n_roro','#7a5c8a'],
  ].map(([key,color]) => ({
    color: color.startsWith('--') ? styles.getPropertyValue(color).trim() : color,
    points: points(rows, key),
  }));
  plot(canvas, series, {min:0, format:v => Math.round(v)});
}

function drawFlows(rows, baseline) {
  const canvas = byId('hz-flow-chart');
  if (!canvas) return;
  const styles = getComputedStyle(canvas);
  const series = [
    {color:styles.getPropertyValue('--desk-accent').trim(), points:points(rows,'eia_scaled_mbpd')},
    {color:styles.getPropertyValue('--research-blue').trim(), points:points(rows,'avg7_scaled_mbpd')},
    {color:'#c9842a', points:points(rows,'avg30_scaled_mbpd')},
    constantSeries(rows, baseline, styles.getPropertyValue('--desk-muted').trim()),
  ];
  plot(canvas, series, {min:0, format:v => v.toFixed(1)});
}

function drawPrice(rows) {
  const canvas = byId('hz-price-chart');
  if (!canvas) return;
  const styles = getComputedStyle(canvas);
  plot(canvas, [
    {color:styles.getPropertyValue('--desk-accent').trim(), points:points(rows,'model_usd')},
    {color:'#c9842a', points:points(rows,'model_escort_usd')},
    {color:styles.getPropertyValue('--research-blue').trim(), points:points(rows,'brent')},
  ], {format:v => '$' + Math.round(v)});
}

function expandWindows(windows) {
  const rows = [];
  for (const w of windows || []) {
    if (!w.start || !w.end || w.assisted_per_day == null) continue;
    const start = new Date(w.start + 'T00:00:00Z');
    const end = new Date(w.end + 'T00:00:00Z');
    for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
      const d = new Date(t).toISOString().slice(0, 10);
      rows.push({date:d, assisted_per_day:w.assisted_per_day});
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
      rows.push({date:d, escorted_mbpd:r.mbpd});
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
      return `<li><strong>${o.name}</strong> · ${st}. <span>${o.area || ''}. ${o.note || ''}</span></li>`;
    }).join('');
  }
  const src = byId('hz-escort-sources');
  if (src) {
    src.innerHTML = '<p class="research-details">Nguồn (kèm ngày):</p><ul>' +
      (esc.sources || []).map(s =>
        `<li><a href="${s.url}" target="_blank" rel="noopener">${s.name}</a>${s.date ? ' · ' + localTime(s.date) : ''}. ${s.note || ''}</li>`
      ).join('') + '</ul>';
  }

  const barrelRows = expandBarrels(esc.barrel_reports, esc.asof);
  const shipRows = expandWindows(esc.transit_windows);
  const barrelCanvas = byId('hz-escort-barrel-chart');
  if (barrelCanvas) {
    const styles = getComputedStyle(barrelCanvas);
    plot(barrelCanvas, [
      {color:styles.getPropertyValue('--desk-accent').trim(), points:points(barrelRows,'escorted_mbpd')},
    ], {min:0, format:v => v.toFixed(1)});
  }
  const shipCanvas = byId('hz-escort-ship-chart');
  if (shipCanvas && shipRows.length) {
    const styles = getComputedStyle(shipCanvas);
    const baseline = latest.baseline_vessels_per_day_2025;
    plot(shipCanvas, [
      {color:styles.getPropertyValue('--desk-accent').trim(), points:points(shipRows,'assisted_per_day')},
      constantSeries(shipRows, baseline, styles.getPropertyValue('--desk-muted').trim()),
    ], {min:0, format:v => Math.round(v)});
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
  const latest = data.latest || {};
  const avg = data.averages || {};
  const eq = data.equilibrium || {};
  const days = data.days || [];
  const shown = days.slice(-180);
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
  drawTransits(shown);
  drawFlows(shown, inputs.Q_base_mbpd);
  drawPrice(shown);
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
