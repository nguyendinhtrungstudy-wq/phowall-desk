import {byId,readJson,localTime,dayMs} from './research-data.js';
import {dailySignal,latestSession} from './daily-signal-model.js';

const symbol = (new URLSearchParams(location.search).get('symbol') || 'NVDA').trim().toUpperCase();
const vi = new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2});
const num = value => vi.format(value);
const signed = value => (value>0?'+':'')+num(value);
const unavailable = label => ({state:'unknown',label,lines:[]});
const change = (a,b) => Number.isFinite(a) && b>0 ? 100*(a/b-1) : null;
const toneNames = {positive:'Tích cực',negative:'Suy yếu',mixed:'Chưa đồng thuận'};
let checked = '', retryAt=0, busy=false;

function fundamental(report,quote) {
  if (quote?.type === 'ETF') return unavailable('Quỹ ETF cần phân tích danh mục và chi phí quỹ.');
  const [current,previous] = report?.rows || [];
  if (!current) return unavailable('Chưa có kỳ báo cáo SEC đủ điều kiện.');
  const age = (Date.now()-Date.parse(current.end))/dayMs;
  const releaseDate = current.published || current.filed;
  const lines = ['Kỳ '+(current.type==='quarter'?'quý':'năm')+' kết thúc '+localTime(current.end)+(releaseDate?' · '+(current.published?'Công bố ':'Nộp hồ sơ ')+localTime(releaseDate):'')+'.'];
  const comparable = previous && current.profitTag === previous.profitTag;
  const sameRevenue = previous && current.revenueTag === previous.revenueTag;
  const revenue = sameRevenue ? change(current.revenue,previous.revenue) : null;
  const profit = comparable ? change(current.profit,previous.profit) : null;
  const issuer = quote?.name || '';
  const bank = quote?.type === 'STOCK' && /\b(?:bank|bancorp|bancshares)\b|jpmorgan chase|wells fargo|citigroup/i.test(issuer);
  const suffix = value => value===null ? '' : ' ('+signed(value)+'% cùng kỳ)';
  const dollar = value=>num(value/1e9)+' tỷ USD';
  if (Number.isFinite(current.revenue)) lines.push('Doanh thu '+dollar(current.revenue)+suffix(revenue)+'.');
  lines.push('Lợi nhuận ròng '+dollar(current.profit)+suffix(profit)+'.');
  if (!bank && Number.isFinite(current.cash)) lines.push('Dòng tiền kinh doanh cùng kỳ báo cáo '+dollar(current.cash)+'.');
  const metrics = [quote?.pe > 0 ? 'P/E '+num(quote.pe)+' lần' : '',quote?.roe ? 'ROE '+quote.roe : ''].filter(Boolean);
  if (metrics.length && quote.time) lines.push('CNBC ngày '+localTime(quote.time)+' · '+metrics.join(' · ')+'.');
  let state='mixed';
  if (!comparable || (!bank && revenue===null) || age>(current.type==='quarter'?160:475)) state='unknown';
  else if ((current.profit<0 && current.profit<=previous.profit) || (bank && profit!==null && profit<=-5) || (!bank && revenue<=-3 && profit!==null && profit<=-5)) state='negative';
  else if (current.profit>0 && (bank ? profit!==null && profit>=5 : revenue>=3 && current.profit>=previous.profit && (!Number.isFinite(current.cash) || current.cash>0))) state='positive';
  if (state==='unknown') lines.push('Kỳ tài chính quá cũ hoặc thiếu số liệu tương đương của cùng kỳ.');
  const source = byId('daily-sec');
  if (report.url) {source.href=report.url;source.textContent=report.source;}
  else if (report.cik) source.href='https://www.sec.gov/edgar/browse/?CIK='+report.cik;
  return {state,label:toneNames[state] || 'Chưa đủ dữ liệu cơ bản',lines,source:report.source};
}

function technical(result) {
  if (!result.tone) return unavailable(result.message);
  const state = {buy:'positive',watch:'mixed',caution:'negative'}[result.tone];
  return {state,label:toneNames[state],asOf:result.asOf,source:'Nasdaq / CNBC',lines:[
    'Đóng cửa '+num(result.last)+' USD · SMA20 '+num(result.sma20)+' USD · SMA50 '+num(result.sma50)+' USD.',
    'Biến động 20 phiên '+signed(result.momentum)+'%.',
  ]};
}

function macro(data) {
  if (!data) return unavailable('Chưa lấy được chỉ báo vĩ mô.');
  const {nfci,rate,bp,state} = data;
  const lines = [];
  if (nfci) lines.push('NFCI '+num(nfci.value)+' ngày '+localTime(nfci.date)+'. '+(nfci.value<0 ? 'Điều kiện tài chính nới lỏng hơn mức trung bình lịch sử.' : nfci.value>0 ? 'Điều kiện tài chính thắt chặt hơn mức trung bình lịch sử.' : 'Điều kiện tài chính ngang trung bình lịch sử.'));
  if (rate) lines.push('Lợi suất Kho bạc 10 năm '+num(rate.value)+'% ngày '+localTime(rate.date)+(bp===null ? '.' : ', '+signed(bp)+' điểm cơ bản qua 20 kỳ quan sát.'));
  return {state,label:{positive:'Đang ủng hộ',negative:'Đang gây sức ép',mixed:'Tín hiệu trái chiều',unknown:'Thiếu số liệu hiện hành'}[state],lines,source:'FRED · Chicago Fed / Fed'};
}

function render(lenses,asOf) {
  const ids = ['daily-fund','daily-tech','daily-macro'];
  lenses.forEach(({label,lines,state,source},index)=>{
    const card = byId(ids[index]);
    card.dataset.state=state;
    card.querySelector('b').textContent=label;
    card.querySelector('small').textContent=source || '';
    card.querySelector('ul').replaceChildren(...lines.map(line=>{const li=document.createElement('li');li.textContent=line;return li;}));
  });
  const [business,chart,economy] = lenses.map(lens=>lens.state);
  const missing = ['cơ bản','kỹ thuật','vĩ mô'].filter((_,i)=>lenses[i].state==='unknown');
  let tone='watch',title='Theo dõi thêm',reason='Tín hiệu cơ bản, kỹ thuật và vĩ mô chưa đồng thuận.';
  if (missing.length) {title='Chưa đủ cơ sở để khuyến nghị';reason='Còn thiếu kết luận về '+missing.join(', ')+'.';}
  else if (business==='negative') {tone='caution';title='Thận trọng với vị thế mua';reason='Chờ nền tảng doanh nghiệp cải thiện.';}
  else if (business==='mixed') {reason='Chờ các chỉ tiêu cơ bản cho tín hiệu rõ hơn.';}
  else if (chart==='negative') {tone='caution';title='Chờ xu hướng giá ổn định';reason='Nền tảng doanh nghiệp tích cực. Tín hiệu kỹ thuật đang yếu.';}
  else if (economy==='negative') {tone='caution';title='Thận trọng trước sức ép vĩ mô';reason='Môi trường tài chính Mỹ đang gây sức ép.';}
  else if (chart==='positive' && economy==='positive') {tone='buy';title='Cân nhắc mua';reason='Cả cơ bản, kỹ thuật và vĩ mô đều ủng hộ theo bộ quy tắc.';}
  byId('daily-action').textContent=title;
  byId('daily-action').dataset.tone=tone;
  byId('daily-summary').textContent=reason;
  byId('daily-session').textContent=asOf?'Dữ liệu giá phiên '+localTime(asOf):'';
}

async function data(path) {
  try {return (await readJson(path)).data;} catch {return null;}
}
async function update() {
  const {expected} = latestSession();
  if ((checked && document.hidden) || busy || (checked===expected && Date.now()<retryAt)) return;
  busy=true;
  try {
    const ticker=encodeURIComponent(symbol);
    const [quotes,report,bars,backdrop]=await Promise.all([
      data('/api/quotes?symbols='+ticker),data('/api/research/filings?symbol='+ticker),
      data('/api/bars?symbol='+ticker+'&tf=1D'),data('/api/research/macro'),
    ]);
    const quote = quotes && PW.q(quotes,symbol);
    const signal = bars && quote ? dailySignal(bars.bars || [],quote) : {message:'Chưa xác nhận được giá đóng cửa.'};
    const lenses=[fundamental(report,quote),technical(signal),macro(backdrop)];
    render(lenses,signal.asOf);
    checked=expected;
    retryAt=Date.now()+(lenses.some(l=>l.state==='unknown')?5:30)*60000;
  } finally {busy=false;}
}
if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) {
  update();
  document.addEventListener('visibilitychange',update);
  setInterval(update,300000);
} else {
  render([unavailable('Ngoài phạm vi cổ phiếu Mỹ'),unavailable('Ngoài phạm vi'),unavailable('Ngoài phạm vi')]);
}
