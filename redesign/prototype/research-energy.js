import {mountOilModel} from './oil-model.js';
import {byId,dayMs,isoDay,localTime,status,readJson,plot} from './research-data.js';
Desk.mount();
const setBrentReference = mountOilModel();
const usd = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2});
const vi = new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2});
let rows = [], loading = false;
function draw() {
  const canvas = byId('oil-chart'), styles = getComputedStyle(canvas);
  const earliest = isoDay(Date.now() - Number(byId('oil-period').value) * dayMs);
  const visible = rows.filter(row => row.date >= earliest);
  const series = [['brent','--desk-accent'],['wti','--research-blue']].map(([key,color]) => ({
    color:styles.getPropertyValue(color).trim(),points:visible.filter(row => row[key] !== null).map(row => ({date:row.date,value:row[key]})),
  }));
  plot(canvas,series,{format:value => '$' + Math.round(value)});
}
new ResizeObserver(draw).observe(byId('oil-chart'));
document.addEventListener('pw:theme',draw);
byId('oil-period').addEventListener('change',draw);
function showOil() {
  for (const key of ['brent','wti']) {
    const latest = rows.findLast(row => row[key] != null);
    byId(key).textContent = latest ? usd.format(latest[key]) : '—';
    byId(key + '-date').textContent = latest ? 'Quan sát ngày ' + localTime(latest.date) : '';
  }
  setBrentReference(rows.findLast(row => row.brent > 0));
  const common = rows.findLast(row => row.brent != null && row.wti != null);
  byId('oil-spread').textContent = common ? usd.format(common.brent - common.wti) : '—';
  byId('spread-date').textContent = common ? 'Cùng ngày ' + localTime(common.date) : '';
  draw();
}
async function refreshOil(event) {
  event?.preventDefault();
  if (loading) return;
  loading = true;
  status('oil-status','loading','Đang lấy số công bố mới nhất từ EIA/FRED…');
  try {
    const {data} = await readJson('/api/research/oil');
    rows = data.rows;
    showOil();
    status('oil-status','ready','EIA/FRED · số liệu công bố theo ngày · quan sát gần nhất ' + localTime(rows.at(-1).date));
  } catch (error) {
    rows = []; showOil();
    status('oil-status','error',error.message);
  } finally { loading = false; }
}
byId('oil-controls').addEventListener('submit',refreshOil);
refreshOil();
