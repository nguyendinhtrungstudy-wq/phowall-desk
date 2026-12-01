import {byId,localTime,readJson} from './research-data.js';
import {latestSession} from './daily-signal-model.js';
import {comparablesFor,companyRisks} from './company-comparables.js';
import {comparableGrowth,completedBars,difference,fcf,fiscalPrior,growth,historicalSnapshots,priceStudy,quotient,valuation} from './company-analysis-model.js';

const symbol=(new URLSearchParams(location.search).get('symbol')||'NVDA').trim().toUpperCase();
const group=comparablesFor(symbol);
const profile=group?.profiles?.[symbol];
const quoteMarketCap=quote=>{
  const raw=quote?.marketCap ?? quote?.market_cap ?? quote?.mc;
  if (Number(raw)>0) return Number(raw);
  const match=String(raw??'').replaceAll(',','').match(/^([0-9.]+)\s*([KMBT])$/i);
  return match ? Number(match[1])*({K:1e3,M:1e6,B:1e9,T:1e12})[match[2].toUpperCase()] : null;
};
const validSymbol=/^[A-Z][A-Z0-9.-]{0,9}$/;
const num=new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2});
const metric=(value,unit='')=>Number.isFinite(value)?num.format(value)+unit:'—';
const dollars=value=>Number.isFinite(value)?metric(value/1e9,' tỷ'):'—';
const ratio=(a,b)=>{const v=quotient(a,b);return v===null?null:v*100;};
const period=row=>row?row.type+' · '+localTime(row.end):'—';
const date=value=>value?localTime(value):'—';
const financial=(report,ticker)=>Boolean(comparablesFor(ticker)?.financial || /^(6[0-7]\d\d)$/.test(report?.sic || ''));
const get=async path=>{try{return (await readJson(path)).data;}catch{return null;}};
const company=ticker=>get('/api/research/company?symbol='+encodeURIComponent(ticker));
const quoteFor=(quotes,ticker)=>quotes&&window.PW?.q(quotes,ticker);
const shell=byId('company-analysis');
const set=(id,...children)=>byId(id).replaceChildren(...children);
const p=(copy,note=false)=>element('p',copy,note?'analysis-note':'');
let data,peersRun=0,lastLoaded=0,loading=false;

function element(tag,text,css='') {
  const node=document.createElement(tag);
  if (text!==undefined) node.textContent=text;
  if (css) node.className=css;
  return node;
}
function link(label,href) {
  const anchor=element('a',label);
  anchor.href=href;
  anchor.target='_blank';
  anchor.rel='noopener noreferrer';
  return anchor;
}
function table(caption,labels,rows) {
  const wrapper=element('div',undefined,'analysis-scroll');
  wrapper.tabIndex=0;
  wrapper.setAttribute('aria-label',caption);
  const grid=element('table');
  const head=grid.createTHead().insertRow();
  for (const label of labels) {const th=element('th',label);th.scope='col';head.append(th);}
  const body=grid.createTBody();
  for (const values of rows) {
    const row=body.insertRow();
    for (const value of values) {
      const cell=row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent=value;
    }
  }
  wrapper.append(grid);
  return wrapper;
}
function detailsRow(title,items) {
  const item=element('li');
  item.append(element('strong',title));
  for (const copy of items) item.append(p(copy));
  return item;
}
function filingLink(report,form) {
  const doc=form==='annual'?report?.documents.find(x=>x.form!=='10-Q'):report?.documents[0];
  if (doc) return link(doc.form+' · '+date(doc.filed),doc.url);
  return report?.edgar?link('Hồ sơ SEC EDGAR',report.edgar):null;
}

function business(report,row,prior) {
  const groupName=report?.industry || group?.name;
  const sales=comparableGrowth(row,prior,'revenue');
  const margins=ratio(row?.gross,row?.revenue);
  const children=[p([report?.company||symbol,groupName].filter(Boolean).join(' · '))];
  if (profile) children.push(p(profile[0]),p(profile[2]));
  else children.push(p('Mở mục Business và MD&A trong hồ sơ bên dưới để kiểm tra mô hình thu tiền, các mảng kinh doanh và vị thế cạnh tranh.',true));
  if (row) children.push(p(period(row)+' · Doanh thu '+dollars(row.revenue)+' USD · Tăng trưởng cùng kỳ '+metric(sales,'%')+
    ' · Biên gộp '+metric(margins,'%')+' · Lợi nhuận ròng '+dollars(row.profit)+' USD.'));
  if (prior && Number.isFinite(sales)) children.push(p(sales>=0?'Động lực cần xác nhận ở kỳ tới là khả năng duy trì tăng trưởng và chuyển doanh thu thành dòng tiền.':'Điểm cần theo dõi ở kỳ tới là doanh thu có phục hồi và biên lợi nhuận có giữ được hay không.'));
  const release=report?.latestRelease;
  if (release?.rows.length) {
    const [current,previous]=release.rows;
    const latest=p('Công bố mới hơn kỳ SEC trên bảng · '+date(current.published)+' · Doanh thu '+dollars(current.revenue)+
      ' USD ('+metric(growth(current.revenue,previous.revenue),'%')+' cùng kỳ) · Lợi nhuận ròng '+dollars(current.profit)+' USD. ');
    latest.append(link(release.source,release.url));
    children.push(latest);
  }
  if (profile) children.push(p(profile[1]));
  else children.push(p('Theo dõi tăng trưởng cùng kỳ, biên hoạt động, dòng tiền kinh doanh, số cổ phiếu pha loãng và thay đổi hướng dẫn của ban lãnh đạo.'));
  const links=p('Hồ sơ doanh nghiệp · ');
  const latest=filingLink(report,'latest'), annual=filingLink(report,'annual');
  if (latest) links.append(latest);
  if (annual && annual.href!==latest?.href) links.append(' · ',annual);
  if (latest || annual) children.push(links);
  set('company-business',...children);
}

function finances(row,prior,isFinancial,report) {
  if (!row) {set('company-finances',p('Chưa có bảng số liệu USD đủ điều kiện từ SEC.'));return;}
  const rows=[];
  const add=(name,key,show=dollars)=>rows.push([name,show(row[key]),show(prior?.[key]),metric(comparableGrowth(row,prior,key),'%')]);
  add('Doanh thu','revenue');
  add('Lợi nhuận ròng','profit');
  if(!isFinancial) {
    rows.push(['Biên gộp',metric(ratio(row.gross,row.revenue),'%'),metric(ratio(prior?.gross,prior?.revenue),'%'),'']);
    rows.push(['Biên hoạt động',metric(ratio(row.operating,row.revenue),'%'),metric(ratio(prior?.operating,prior?.revenue),'%'),'']);
  }
  rows.push(['Tiền và tương đương tiền',dollars(row.cash),dollars(prior?.cash),''],
    ['Nợ vay theo các mục SEC có số liệu',dollars(row.debt),dollars(prior?.debt),''],
    ['Tổng tài sản',dollars(row.assets),dollars(prior?.assets),''],['Vốn chủ sở hữu',dollars(row.equity),dollars(prior?.equity),'']);
  add('Dòng tiền kinh doanh','cfo');
  if (!isFinancial) {
    add('Chi đầu tư tài sản cố định','capex');
    rows.push(['FCF = dòng tiền kinh doanh − chi đầu tư',dollars(fcf(row)),dollars(fcf(prior)),'']);
  }
  add('CP bình quân pha loãng (triệu)', 'diluted',value=>Number.isFinite(value)?metric(value/1e6):'—');
  const divergence=comparableGrowth(row,prior,'revenue')>0&&comparableGrowth(row,prior,'cfo')<0;
  const dilution=comparableGrowth(row,prior,'diluted');
  const items=[table('Ba báo cáo tài chính',['Chỉ số',period(row),period(prior),'So với cùng kỳ'],rows),
    p('Số tiền quy đổi theo tỷ USD. Dòng tiền theo quý có thể được tính bằng chênh lệch lũy kế giữa hai mốc liền kề. Số liệu thiếu hiển thị —.',true)];
  const summary=report.periods.filter(x=>x.type===row.type).slice(0,5).map(x=>[period(x),dollars(x.revenue),dollars(x.profit),dollars(x.cfo),dollars(fcf(x)),metric(x.diluted/1e6)]);
  if(summary.length>2) items.push(table('Các kỳ đã báo cáo',['Kỳ','Doanh thu','LN ròng','Dòng tiền HĐKD','FCF','CP pha loãng (triệu)'],summary.map(r=>isFinancial?r.map((v,i)=>i===4?'—':v):r)));
  if (divergence) items.push(p('Doanh thu tăng trong khi dòng tiền kinh doanh giảm cùng kỳ. Kiểm tra khoản phải thu, tồn kho và thời điểm thanh toán.'));
  if (dilution>2) items.push(p('Số cổ phiếu bình quân pha loãng tăng '+metric(dilution,'%')+'. Kiểm tra phát hành, quyền chọn và thù lao cổ phiếu.'));
  set('company-finances',...items);
}

const multiples=val=>[metric(val.pe,'×'),metric(val.evEbitda,'×'),metric(val.ps,'×'),metric(val.fcfYield===null?null:100*val.fcfYield,'%')];
function valuationView(report,bars,stats,quote,isFinancial) {
  const ttm=report?.ttm;
  const price=stats?.last;
  const marketQuote=quoteMarketCap(quote);
  const shares=price>0&&marketQuote>0&&quote.last>0?marketQuote/quote.last:null;
  const val=valuation(ttm,price,shares,isFinancial);
  const row=[date(stats?.date),date(ttm?.end),...multiples(val)];
  const history=historicalSnapshots(report?.historical,bars,isFinancial).map(h=>[date(h.date),date(h.period),...multiples(h)]);
  const output=[table('Định giá theo giá đóng cửa',['Phiên giá','Kỳ tài chính','P/E','EV/EBITDA','P/S','FCF yield'],[row,...history]),
    p('Dòng đầu dùng kết quả 12 tháng gần nhất và giá đóng cửa. Các dòng sau dùng thông tin tại thời điểm nộp báo cáo năm và giá phiên kế tiếp nếu có trong chuỗi giá. EBITDA ước tính bằng lợi nhuận hoạt động cộng khấu hao. EV dùng vốn hóa cộng nợ vay và trừ tiền mặt.',true)];
  if (isFinancial) output.push(p('Nhóm tài chính ưu tiên P/E. EV/EBITDA, P/S và FCF yield được ẩn khi cách tính này không phù hợp.',true));
  if (val.pe>0 && val.market>0 && ttm.profit>0) {
    const terminalMultiple=20;
    const implied=growth(val.market/terminalMultiple,ttm.profit);
    output.push(p('Nếu giả định P/E giảm về '+terminalMultiple+'× trong 3 năm và vốn hóa giữ nguyên, lợi nhuận khi đó phải đạt '+dollars(val.market/terminalMultiple)+' USD, tương đương '+metric((Math.pow(1+implied/100,1/3)-1)*100,'%')+' mỗi năm từ nền hiện tại.'));
    output.push(p('P/E 20× là giả định minh họa. Kịch bản giữ vốn hóa cố định và chưa tính cổ tức, thay đổi số cổ phần hay lợi suất yêu cầu.',true));
  }
  set('company-value',...output);
}

function risks(report,row,prior,isFinancial,backdrop) {
  const cashDebt=Number.isFinite(row?.debt)&&Number.isFinite(row.cash)?row.debt-row.cash:null;
  const sales=comparableGrowth(row,prior,'revenue');
  const fcfNow=fcf(row), fcfBefore=fcf(prior);
  const items=[
    ['Nội tại doanh nghiệp','Kích hoạt khi nhu cầu giảm, khách hàng lớn cắt đơn hoặc sản phẩm chậm ra mắt.','Tác động có thể là doanh thu và biên lợi nhuận giảm.',Number.isFinite(sales)?'Theo dõi tăng trưởng doanh thu. Kỳ này '+metric(sales,'%')+' cùng kỳ.':'Theo dõi doanh thu theo mảng, khách hàng tập trung và đơn hàng.'],
    ['Tài chính',isFinancial?'Kích hoạt khi nợ xấu tăng hoặc chi phí vốn tăng.':'Kích hoạt khi dòng tiền giảm hoặc chi phí tái cấp vốn tăng.',isFinancial?'Tác động có thể là dự phòng tăng và vốn chịu sức ép.':'Tác động có thể là giảm dư địa đầu tư hoặc phải huy động thêm vốn.',isFinancial?'Theo dõi nợ xấu, dự phòng, vốn CET1 nếu tổ chức công bố.':'Theo dõi FCF '+dollars(fcfNow)+' USD, kỳ trước '+dollars(fcfBefore)+' USD, và nợ ròng '+dollars(cashDebt)+' USD.'],
    ['Ngành và cạnh tranh','Kích hoạt khi đối thủ hạ giá, giành hợp đồng hoặc công nghệ thay thế được chấp nhận.','Tác động có thể là giá bán, thị phần hoặc biên gộp giảm.','Theo dõi thị phần có nguồn công bố, doanh thu của đối thủ và biên gộp của doanh nghiệp.'],
    ['Kinh tế vĩ mô','Kích hoạt khi điều kiện tín dụng xấu đi, chi tiêu chậm lại hoặc lợi suất tăng.','Tác động có thể là sức cầu giảm và mức định giá bị nén.',backdrop?.rate?'Theo dõi lợi suất Mỹ 10 năm '+metric(backdrop.rate.value,'%')+' ngày '+date(backdrop.rate.date)+' và NFCI '+metric(backdrop.nfci?.value)+'.':'Theo dõi lợi suất Mỹ 10 năm, NFCI và hướng dẫn doanh thu.'],
    ['Pháp lý và tuân thủ','Kích hoạt khi có thay đổi quy định, điều tra, hạn chế xuất khẩu hoặc kiện tụng trọng yếu.','Tác động có thể gồm chi phí tuân thủ cao hơn, phạt hoặc hạn chế hoạt động.','Theo dõi Item 1A, Legal Proceedings và các công bố trọng yếu sau báo cáo.'],
  ];
  const list=element('ol');
  for(const [title,...copy] of companyRisks[symbol] || items) list.append(detailsRow(title,copy));
  const note=p(companyRisks[symbol]?'Các kịch bản chính theo mô hình kinh doanh của '+symbol+'. Đối chiếu mức độ trọng yếu với báo cáo công ty.':'Năm nhóm rủi ro để rà soát từng mã. Đối chiếu với mục Risk Factors trong hồ sơ để xác định rủi ro trọng yếu.',true);
  const sec=filingLink(report,'annual');
  if(sec) note.append(' ',sec);
  set('company-risks',note,list);
}

function chart(stats,label) {
  if (!stats) {set('company-chart',p('Cần ít nhất 21 phiên đã có giá đóng cửa để đọc xu hướng và vùng giá.'));return;}
  set('company-chart',
    p('Xu hướng '+stats.trend.toLowerCase()+' · '+stats.pattern+'.'),
    table('Kỹ thuật và khối lượng',['Phiên','Đóng cửa','SMA20','SMA50','Động lượng 20 phiên','RSI(14)','KL / TB20','Hỗ trợ','Kháng cự'],
      [[date(stats.date),metric(stats.last),metric(stats.sma20),metric(stats.sma50),metric(stats.momentum,'%'),
        metric(stats.rsi),metric(stats.volume,'×'),metric(stats.support),metric(stats.resistance)]]),
    p('Giá theo USD. Hỗ trợ và kháng cự lần lượt là đáy và đỉnh của 20 phiên trước. RSI dùng mức tăng và giảm trung bình 14 phiên. Khối lượng được đối chiếu với trung bình 20 phiên trước. '+(label?'Nguồn '+label+'.':''),true));
}

async function showPeers(tickers) {
  const run=++peersRun;
  set('company-peers',p('Đang đối chiếu hồ sơ đối thủ…'));
  const selected=[symbol,...tickers];
  const [quotes,...reports]=await Promise.all([get('/api/quotes?symbols='+encodeURIComponent(selected.join(','))),data.report,...tickers.map(company)]);
  if(run!==peersRun) return;
  const frame=reports[0]?.ttm?.end;
  const rows=reports.map((report,i)=>{
    const ticker=selected[i], q=quoteFor(quotes,ticker);
    const row=report?.periods[0], prior=fiscalPrior(report?.periods||[],row);
    const sameWindow=frame&&report?.ttm&&Math.abs(Date.parse(frame)-Date.parse(report.ttm.end))<=105*86400000;
    const shareCount=q?.last>0&&quoteMarketCap(q)>0?quoteMarketCap(q)/q.last:null;
    const val=valuation(sameWindow?report.ttm:null,q?.last,shareCount,financial(report,ticker));
    return [ticker,report?.company||'Chưa đọc được hồ sơ',date(row?.end),date(q?.time),
      sameWindow?metric(comparableGrowth(row,prior,'revenue'),'%'):'—',
      metric(val.margin===null?null:100*val.margin,'%'),
      sameWindow ? metric(ratio(report.ttm.profit,report.ttm.equity),'%') : '—',...multiples(val)];
  });
  set('company-peers',table('Đối chiếu đối thủ',['Mã','Doanh nghiệp','Kỳ','Giờ giá','Tăng trưởng doanh thu','Biên HĐ 12 tháng','LN 12 tháng / vốn CSH cuối kỳ','P/E','EV/EBITDA','P/S','FCF yield'],rows),
    p('So sánh tăng trưởng cùng kỳ và định giá 12 tháng nếu ngày kết thúc chênh tối đa 105 ngày. Công ty đa ngành có thể chỉ cạnh tranh trong một mảng. Thị phần cần số liệu theo từng thị trường từ báo cáo doanh nghiệp hoặc bên nghiên cứu ngành.',true));
}

const input=byId('company-peers-input');
const peers=(group?.symbols||[]).filter(ticker=>ticker!==symbol).slice(0,5);
input.value=peers.join(', ');
byId('company-peer-scope').textContent=group?'Nhóm so sánh gợi ý · '+group.name+'. Có thể thay bằng 3–5 mã cùng mảng.':'Nhập 3–5 mã trực tiếp cạnh tranh để so trên cùng bộ chỉ tiêu.';
byId('company-peers-form').addEventListener('submit',event=>{
  event.preventDefault();
  const tickers=[...new Set(input.value.toUpperCase().split(/[\s,]+/).filter(Boolean))].filter(ticker=>ticker!==symbol);
  input.setCustomValidity(tickers.length<3||tickers.length>5||!tickers.every(ticker=>validSymbol.test(ticker))?'Nhập 3 đến 5 mã đối thủ hợp lệ.':'');
  if(input.reportValidity()&&data) showPeers(tickers);
});
input.addEventListener('input',()=>input.setCustomValidity(''));

async function load() {
  if (!shell.open || !validSymbol.test(symbol) || loading || Date.now()-lastLoaded<300000) return;
  loading=true;
  byId('company-state').textContent='Đang đọc dữ liệu SEC và giá theo phiên…';
  try {
    const ticker=encodeURIComponent(symbol);
    const [report,quotes,history,macro]=await Promise.all([
      company(symbol),get('/api/quotes?symbols='+ticker),get('/api/bars?symbol='+ticker+'&tf=1D'),get('/api/research/macro'),
    ]);
    const row=report?.periods[0], prior=fiscalPrior(report?.periods||[],row), quote=quoteFor(quotes,symbol);
    const {today,expected}=latestSession();
    const todayClosed=expected===today && ['POST_MKT','CLOSED','POST'].includes(quote?.mktStatus) && quote?.time?.startsWith(today);
    const raw=completedBars(history?.bars,expected).filter(x=>x.d<today || todayClosed);
    const bars=todayClosed&&raw.at(-1)?.d===today&&quote.last>0?raw.map(x=>x.d===today?{...x,c:quote.last,h:null,l:null,v:null}:x):raw;
    const stats=priceStudy(bars);
    const isFinancial=financial(report,symbol);
    data={report};
    const notes=[];
    if (!row) notes.push('Chưa có số liệu tài chính SEC bằng USD.');
    if (report?.latestRelease) notes.push('Đã có thông cáo mới hơn số liệu SEC dùng cho bảng định giá.');
    if (stats?.date!==expected) notes.push(stats?'Giá: phiên gần nhất lấy được '+date(stats.date)+'.':'Chưa tải đủ giá theo phiên.');
    byId('company-state').textContent=notes.join(' ');
    business(report,row,prior);
    finances(row,prior,isFinancial,report);
    valuationView(report,bars,stats,quote,isFinancial);
    risks(report,row,prior,isFinancial,macro);
    chart(stats,history?.source || history?.priceSource);
    if (peers.length>=3 && !byId('company-peers').hasChildNodes()) showPeers(peers);
    lastLoaded=Date.now();
  } finally {loading=false;}
}
shell.addEventListener('toggle',load);
function openAnalysisAnchor() {
  if (location.hash==='#company-analysis') shell.open=true;
}
window.addEventListener('hashchange',openAnalysisAnchor);
openAnalysisAnchor();
if (!validSymbol.test(symbol)) byId('company-state').textContent='Chọn một mã cổ phiếu Mỹ để bắt đầu.';
