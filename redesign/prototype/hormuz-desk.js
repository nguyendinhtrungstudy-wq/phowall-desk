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
    {color:styles.getPropertyValue('--research-blue').trim(), points:points(rows,'brent')},
  ], {format:v => '$' + Math.round(v)});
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
    <td>${fmtUsd(r.brent)}</td>
    <td>${fmtUsd(r.model_usd)}</td>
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

  text('hz-official-price', fmtUsd(official.model_usd));
  text('hz-official-brent', 'Brent thực tế ' + fmtUsd(official.brent_usd) +
    (official.brent_date ? ' (' + localTime(official.brent_date) + ')' : ''));
  text('hz-official-gap', official.gap_usd == null ? '' :
    'Chênh mô hình − Brent: ' + fmtUsd(official.gap_usd));
  text('hz-official-detail', 'EIA ' + (official.period || '') +
    ': ' + fmtN(official.Q_t_mbpd,1) + ' triệu thùng/ngày, Δ = ' +
    fmtN(official.delta_mbpd,1) + ' so với ' + fmtN(inputs.Q_base_mbpd,1) +
    ' (EIA 4Q25). ' + (official.note || ''));

  text('hz-daily-price', fmtUsd(daily.model_usd));
  text('hz-daily-brent', 'Brent cùng kỳ ' + fmtUsd(daily.brent_usd) +
    (daily.brent_date ? ' (' + localTime(daily.brent_date) + ')' : ''));
  text('hz-daily-detail', 'Ngày ' + localTime(daily.date) +
    ': Q_t hiệu chỉnh = ' + fmtN(daily.Q_t_mbpd,2) + ' mb/d, Δ = ' +
    fmtN(daily.delta_mbpd,2) + '. ' + (daily.note || ''));

  text('hz-formula-text', eq.formula || '');
  text('hz-input-p0', fmtUsd(inputs.P0_usd));
  text('hz-input-qbase', fmtN(inputs.Q_base_mbpd,1) + ' mb/d');
  text('hz-input-qworld', fmtN(inputs.Q_world_mbpd,1) + ' mb/d');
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
