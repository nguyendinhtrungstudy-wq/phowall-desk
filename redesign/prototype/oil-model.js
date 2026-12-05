import {mountHormuzMap} from './hormuz-map.js';
import {localTime} from './research-data.js';

const routes = [
  ['strait','Qua eo Hormuz, trừ dầu Iran',24,17],
  ['iran','Dầu Iran qua eo Hormuz',5,1],
  ['yanbu','Đông – Tây đến Yanbu',7,1],
  ['fujairah','Abu Dhabi đến Fujairah',3,0.5],
  ['ceyhan','Kirkuk đến Ceyhan',2,0.5],
];
const byId = id => document.getElementById(id);
const format = value => value.toLocaleString(I18N.loc(),{maximumFractionDigits:2,minimumFractionDigits:2});

export function clearingPrice(price,world,deficit,supply,demand) {
  if (![price,world,deficit,supply,demand].every(Number.isFinite) || price <= 0 || world <= 0 || deficit >= world || supply < 0 || demand <= 0) return null;
  const equilibrium = price * Math.pow(world / (world - deficit),1 / (supply + demand));
  return Number.isFinite(equilibrium) ? equilibrium : null;
}

export function mountOilModel() {
  const inputs = byId('route-inputs');
  inputs.innerHTML = routes.map(([id,label,max,initial]) =>
    '<div class="route-control"><label for="flow-'+id+'">'+label+'</label><div><input type="range" id="slider-'+id+'" aria-label="'+label+'" min="0" max="'+max+'" step="0.05" value="'+initial+'"><input id="flow-'+id+'" type="number" aria-label="'+label+' (triệu thùng/ngày)" min="0" max="'+max+'" step="any" value="'+initial+'"></div></div>'
  ).join('');
  const updateMap = mountHormuzMap(byId('hormuz-map'),key => {
    const field = byId('flow-'+key);
    if (field) {field.focus(); field.select();}
  });
  let manualPrice = false, reference;
  function render() {
    const flows = {};
    let validFlows = true;
    for (const [id] of routes) {
      const box = byId('flow-'+id);
      flows[id] = box.valueAsNumber;
      if (!Number.isFinite(flows[id]) || !box.validity.valid) validFlows = false;
    }
    if (validFlows) updateMap(flows);
    const total = Object.values(flows).reduce((sum,value) => sum + value,0);
    const fields = ['base-price','base-flow','world-flow','supply-elasticity','demand-elasticity'].map(byId);
    const [price,base,world,supply,demand] = fields.map(input => input.valueAsNumber);
    const deficit = base - total;
    byId('exports').textContent = validFlows ? format(total) : '—';
    byId('balance-label').textContent = deficit < 0 ? 'Dư cung ròng' : 'Thiếu hụt ròng';
    byId('imbalance').textContent = validFlows && Number.isFinite(base) && fields[1].validity.valid ? format(Math.abs(deficit)) : '—';
    const valid = validFlows && fields.every(field => field.value && field.validity.valid) && base <= world;
    const result = valid ? clearingPrice(price,world,deficit,supply,demand) : null;
    byId('equilibrium').textContent = result === null ? '—' : format(result);
    byId('map-price').textContent = result === null ? '—' : format(result)+' USD/thùng';
    byId('map-flow').textContent = validFlows ? format(total)+' triệu thùng/ngày ra thị trường' : '';
    const gross = Math.max(0,base-flows.strait-flows.iran);
    const offset = flows.yanbu+flows.fujairah+flows.ceyhan;
    byId('covered-share').textContent = validFlows && gross > 0 ? 'Ba tuyến đường ống bù '+format(Math.min(1,offset/gross)*100)+'% của '+format(gross)+' triệu thùng/ngày gián đoạn qua eo biển.' : '';
    byId('model-status').textContent = result === null ? 'Nhập các giả định hợp lệ và giá Brent cơ sở để tính.' : (result >= price ? '+' : '−') + format(Math.abs(result-price)) + ' USD/thùng so với giá cơ sở · theo kịch bản';
    byId('reference-note').textContent = manualPrice ? 'Đang dùng giá cơ sở bạn nhập.' : reference ? 'Giá cơ sở theo EIA/FRED, ngày '+localTime(reference.date)+'.' : 'Bạn có thể nhập giá cơ sở trong lúc chờ EIA/FRED.';
  }
  for (const [id] of routes) {
    const slider = byId('slider-'+id), field = byId('flow-'+id);
    slider.addEventListener('input',() => {field.value = slider.value; render();});
    field.addEventListener('input',() => {if (field.value && field.validity.valid) slider.value = field.value; render();});
  }
  byId('price-model').addEventListener('input',event => {
    if (event.target.id === 'base-price') manualPrice = true;
    render();
  });
  byId('reset-flow').addEventListener('click',() => {
    for (const [id,,,value] of routes) byId('slider-'+id).value = byId('flow-'+id).value = value;
    for (const id of ['base-flow','world-flow','supply-elasticity','demand-elasticity']) byId(id).value = byId(id).defaultValue;
    manualPrice = false;
    byId('base-price').value = reference?.brent ?? '';
    render();
  });
  render();
  return row => { reference = row; if (!manualPrice) byId('base-price').value = row?.brent ?? ''; render(); };
}
