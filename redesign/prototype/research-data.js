export const byId = id => document.getElementById(id);
export const dayMs = 86400000;
export const isoDay = millis => new Date(millis).toISOString().slice(0,10);
const displayTime = I18N.df({timeZone:'Asia/Ho_Chi_Minh',dateStyle:'short',timeStyle:'medium'});
export function localTime(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return I18N.lang === 'en' ? value.split('-').map((x,i)=>i?x:x).slice(1).concat(value.slice(0,4)).join('/') : value.split('-').reverse().join('/');
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? displayTime.format(ms) : '—';
}
export function status(id,state,message) {
  const el = byId(id);
  if (el.textContent !== message) el.textContent = message;
  el.dataset.state = state;
}
export async function readJson(path) {
  const response = await fetch(path,{signal:AbortSignal.timeout(23000)});
  if (!response.ok || response.status === 202) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Nguồn dữ liệu chưa phản hồi.');
  }
  if (response.headers.get('X-PW-Stale') === '1') throw new Error('Nguồn chỉ trả dữ liệu cũ. Thử lại sau.');
  return {data:await response.json(),headers:response.headers};
}
export function pearson(left,right) {
  if (left.length !== right.length || left.length < 3) return null;
  const mean = values => values.reduce((sum,value) => sum + value,0) / values.length;
  const a = mean(left), b = mean(right);
  let covariance = 0, varianceA = 0, varianceB = 0;
  for (let i = 0; i < left.length; i++) {
    const x = left[i] - a, y = right[i] - b;
    covariance += x * y;
    varianceA += x * x;
    varianceB += y * y;
  }
  const divisor = Math.sqrt(varianceA * varianceB);
  return divisor > 1e-28 ? Math.max(-1,Math.min(1,covariance / divisor)) : null;
}
export function alignReturns(series,start,end,frequency) {
  const tables = series.map(({rows}) => new Map(rows.filter(row => row.close > 0).map(row => [row.date,row.close])));
  let common = [...tables[0].keys()].filter(date => date <= end && tables.every(table => table.has(date))).sort();
  if (frequency === 'weekly') {
    const weeks = new Map();
    common.forEach(date => {
      const at = Date.parse(date);
      const weekday = new Date(at).getUTCDay();
      weeks.set(isoDay(at - (weekday + 6) % 7 * dayMs),date);
    });
    common = [...weeks.values()];
  }
  const dates = [], returns = tables.map(() => []);
  common.slice(1).forEach((date,i) => {
    if (date < start) return;
    dates.push(date);
    tables.forEach((table,j) => returns[j].push(Math.log(table.get(date) / table.get(common[i]))));
  });
  return {dates,returns};
}
export function supplyScenario(baseline,throughput,offset) {
  const gross = Math.max(0,baseline - throughput);
  return {gross,net:Math.max(0,gross - offset),covered:gross > 0 ? Math.min(offset / gross,1) : null};
}
export function plot(canvas,series,{min,max,format = v => v.toFixed(1)} = {}) {
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (width < 70 || height < 40) return;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio,ratio);
  const styles = getComputedStyle(canvas);
  const color = name => styles.getPropertyValue(name).trim();
  const values = series.flatMap(set => set.points.map(point => point.value).filter(Number.isFinite));
  if (!values.length) return;
  const low = min ?? Math.min(...values) - 1, high = max ?? Math.max(...values) + 1;
  const left = 47, top = 12, w = width - 61, h = height - 36;
  const y = value => top + (high - value) / (high - low) * h;
  ctx.font = '12px system-ui';
  ctx.textAlign = 'right';
  ctx.fillStyle = color('--desk-muted');
  ctx.strokeStyle = color('--desk-line');
  for (let i = 0; i <= 4; i++) {
    const value = high - (high - low) * i / 4, lineY = y(value);
    ctx.beginPath(); ctx.moveTo(left,lineY); ctx.lineTo(left + w,lineY); ctx.stroke();
    ctx.fillText(format(value),left - 6,lineY + 4);
  }
  const dates = [...new Set(series.flatMap(set => set.points.map(point => point.date)))].sort();
  const first = Date.parse(dates[0]), last = Date.parse(dates.at(-1));
  const x = date => left + (Date.parse(date) - first) / Math.max(last - first,1) * w;
  ctx.textAlign = 'left'; ctx.fillText(localTime(dates[0]),left,height - 6);
  if (dates.length > 1 && width > 220) {
    ctx.textAlign = 'right'; ctx.fillText(localTime(dates.at(-1)),left + w,height - 6);
  }
  for (const set of series) {
    ctx.strokeStyle = set.color || color('--desk-accent'); ctx.lineWidth = 2;
    ctx.beginPath();
    let plotted = false;
    for (const point of set.points) {
      if (!Number.isFinite(point.value)) { plotted = false; continue; }
      if (plotted) ctx.lineTo(x(point.date),y(point.value));
      else ctx.moveTo(x(point.date),y(point.value));
      plotted = true;
    }
    ctx.stroke();
  }
}
