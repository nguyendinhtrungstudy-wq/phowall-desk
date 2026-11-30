const edgarHeaders = {'User-Agent':'ElevateGears Research https://elevategears.com','Accept':'application/json'};
let tickerIndex, macroSnapshot, shipSnapshot;
const reportCache = new Map();

async function provider(url,options={}) {
  const response = await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(12000),...options});
  if (!response.ok) throw new Error('Provider HTTP '+response.status);
  return response;
}

function periodsFor(facts) {
  const fields = {
    revenue:['RevenueFromContractWithCustomerExcludingAssessedTax','SalesRevenueNet','Revenues'],
    profit:['NetIncomeLoss','ProfitLoss'],
    cash:['NetCashProvidedByUsedInOperatingActivities'],
  };
  const now = new Date().toISOString().slice(0,10);
  const windowStart = new Date(Date.now()-880*dayMilliseconds).toISOString().slice(0,10);
  const periods = new Map();
  for (const [name,tags] of Object.entries(fields)) {
    for (const tag of tags) {
      for (const observation of facts[tag]?.units?.USD || []) {
        const {start,end,filed,form,val} = observation;
        if (!start || end < windowStart || end > now || !filed || filed > now || !['10-Q','10-K','10-Q/A','10-K/A'].includes(form) || !Number.isFinite(val)) continue;
        const days = (Date.parse(end)-Date.parse(start))/dayMilliseconds;
        const type = days>=74 && days<=109 ? 'quarter' : days>=350 && days<=385 ? 'year' : '';
        if (!type) continue;
        const key = type+':'+start+':'+end;
        const row = periods.get(key) || {start,end,type,filed};
        if (!row[name] || (row[name].tag===tag && row[name].filed < filed)) row[name] = {tag,value:val,filed};
        periods.set(key,row);
      }
    }
  }
  const rows = [...periods.values()].filter(r=>r.profit).sort((a,b)=>b.end.localeCompare(a.end) || (a.type === 'quarter' ? -1 : 1));
  const current = rows[0];
  if (!current) return [];
  const prior = rows.filter(r=>r.type===current.type && Math.abs((Date.parse(current.end)-Date.parse(r.end))/dayMilliseconds - 365) <= 15)
    .filter(r=>Math.abs((Date.parse(current.end)-Date.parse(current.start))-(Date.parse(r.end)-Date.parse(r.start)))<=12*dayMilliseconds)
    .sort((a,b)=>Math.abs((Date.parse(current.end)-Date.parse(a.end))/dayMilliseconds - 365)-Math.abs((Date.parse(current.end)-Date.parse(b.end))/dayMilliseconds - 365))[0];
  return [current,prior].filter(Boolean).map(row=>({
    start:row.start,end:row.end,type:row.type,filed:row.filed,
    revenue:row.revenue?.value,profit:row.profit?.value,cash:row.cash?.value,
    revenueTag:row.revenue?.tag,profitTag:row.profit?.tag,
  }));
}

// NVIDIA published this quarter before it appeared in the SEC structured feed.
const nvidiaRelease = 'https://investor.nvidia.com/news/press-release-details/2026/NVIDIA-Announces-Financial-Results-for-Third-Quarter-Fiscal-2027/';

// GAAP amounts in millions from the linked earnings release. Retire when SEC
// companyfacts includes this quarter or the next reporting window begins.
function nvidiaQuarter() {
  const rows = [
    ['2026-07-27','2026-10-25',115844,65287,48253],
    ['2025-07-28','2025-10-26',57006,31910,23750],
  ].map(([start,end,revenue,profit,cash])=>({start,end,published:'2026-11-17',type:'quarter',
    revenue:revenue*1e6,profit:profit*1e6,cash:cash*1e6,revenueTag:'GAAP Revenue',profitTag:'GAAP Net Income'}));
  return {source:'NVIDIA Investor Relations · GAAP',url:nvidiaRelease,rows};
}

async function filingContext(url) {
  const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) return jsonError('Mã không hợp lệ.',400);
  const at = Date.now();
  if (reportCache.get(symbol)?.until > at) return researchJson(reportCache.get(symbol).data);
  const supplement = symbol==='NVDA' && at>=Date.parse('2026-11-17') && at<Date.parse('2027-02-24');
  try {
    if (!tickerIndex || tickerIndex.until < at) {
      const response = await provider('https://www.sec.gov/files/company_tickers.json',{headers:edgarHeaders});
      const tickers = await response.json();
      tickerIndex = {map:new Map(Object.values(tickers).map(row=>[row.ticker,row.cik_str])),until:at+86400000};
    }
    const cik = tickerIndex.map.get(symbol.replace('.','-'));
    if (!cik) return researchJson({rows:[],source:'SEC EDGAR'});
    const res = await provider('https://data.sec.gov/api/xbrl/companyfacts/CIK'+String(cik).padStart(10,'0')+'.json',{headers:edgarHeaders});
    const payload = await res.json();
    const rows = periodsFor(payload.facts?.['us-gaap'] || {});
    let result = {cik,rows,source:'SEC EDGAR'};
    if (supplement && (!rows.length || rows[0].end<'2026-10-25')) result = {cik,...nvidiaQuarter()};
    if (reportCache.size >= 250) reportCache.delete(reportCache.keys().next().value);
    reportCache.set(symbol,{data:result,until:at+3600000});
    return researchJson(result);
  } catch (error) {
    console.warn('EDGAR',symbol,error.message);
    if (supplement) return researchJson(nvidiaQuarter());
    return jsonError('Tạm thời chưa đọc được báo cáo SEC EDGAR.',503);
  }
}

async function macroContext() {
  const now = Date.now();
  if (macroSnapshot?.until>now) return researchJson(macroSnapshot.data);
  const start = new Date(now-75*dayMilliseconds).toISOString().slice(0,10);
  const today = new Date(now).toISOString().slice(0,10);
  const reads = await Promise.allSettled(['NFCI','DGS10'].map(async id => {
    const csv = await fetchResearch('https://fred.stlouisfed.org/graph/fredgraph.csv?id='+id+'&cosd='+start,'text/csv');
    return (await csv.text()).split(/\r?\n/).slice(1).map(line=>line.split(',')).filter(([date,value])=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>=start&&date<=today&&value?.trim()&&Number.isFinite(Number(value))).map(([date,value])=>({date,value:Number(value)}));
  }));
  const nfci = reads[0].value?.at(-1), rate = reads[1].value?.at(-1), prior = reads[1].value?.at(-21);
  const known = nfci && rate && prior && now-Date.parse(nfci.date)<15*dayMilliseconds && now-Date.parse(rate.date)<8*dayMilliseconds;
  const bp = known ? Math.round(100*(rate.value-prior.value)) : null;
  const state = !known ? 'unknown' : nfci.value<0 && bp<=-10 ? 'positive' : nfci.value>0 && bp>=10 ? 'negative' : 'mixed';
  const data={nfci,rate,prior,bp,state};
  macroSnapshot={until:now+(known?1800000:60000),data};
  return researchJson(data);
}

async function hormuzContext() {
  const now = Date.now();
  if (shipSnapshot?.until>now) return researchJson(shipSnapshot.data);
  try {
    const args = new URLSearchParams({where:"portid='chokepoint6'",outFields:'date,n_total,n_tanker',orderByFields:'date DESC',resultRecordCount:'14',returnGeometry:'false',f:'json'});
    const response = await provider('https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query?'+args);
    const result = await response.json();
    const today = new Date(now).toISOString().slice(0,10);
    const rows = (result.features || []).map(({attributes:a})=>({
      date:a.date,total:a.n_total,tankers:a.n_tanker,
    })).filter(a=>/^\d{4}-\d{2}-\d{2}$/.test(a.date) && a.date<=today && Number.isInteger(a.total) && a.total>=0 && Number.isInteger(a.tankers) && a.tankers>=0 && a.tankers<=a.total).slice(0,7);
    if (!rows.length) throw new Error('No observations');
    shipSnapshot={until:now+1800000,data:{rows}};
    return researchJson(shipSnapshot.data);
  } catch (error) {
    console.warn('Hormuz observations',error.message);
    return jsonError('Tạm thời chưa tải được dữ liệu IMF PortWatch.',503);
  }
}
