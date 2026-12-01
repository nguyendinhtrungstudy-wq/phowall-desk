const dossierTypes = new Set(['10-K','10-Q','20-F','40-F']);
const dossierFields = {
  revenue:['RevenueFromContractWithCustomerExcludingAssessedTax','SalesRevenueNet','Revenues'],
  gross:['GrossProfit'],
  operating:['OperatingIncomeLoss'],
  profit:['NetIncomeLoss','ProfitLoss'],
  cfo:['NetCashProvidedByUsedInOperatingActivities'],
  capex:['PaymentsToAcquirePropertyPlantAndEquipment'],
  depreciation:['DepreciationDepletionAndAmortization','DepreciationDepletionAndAmortizationPropertyPlantAndEquipment'],
  diluted:['WeightedAverageNumberOfDilutedSharesOutstanding'],
};
const dossierCache = new Map();
let dossierTickers;

function dossierRows(facts, tags, unit, today, floor) {
  const chosen = new Map();
  for (const tag of tags) {
    const rows = (facts?.[tag]?.units?.[unit] || []).filter(x => dossierTypes.has(x.form) &&
      x.end >= floor && x.end <= today && x.filed >= x.end && x.filed <= today &&
      Number.isFinite(x.val)).sort((a,b)=>b.filed.localeCompare(a.filed));
    for (const row of rows) {
      const key = (row.start || '') + ':' + row.end;
      if (!chosen.has(key)) chosen.set(key,{...row,tag,firstFiled:row.filed,firstValue:row.val});
      const chosenRow=chosen.get(key);
      if (chosenRow.tag===tag && row.filed<chosenRow.firstFiled) {
        chosenRow.firstFiled=row.filed;
        chosenRow.firstValue=row.val;
      }
    }
  }
  return [...chosen.values()];
}

function dossierStatements(payload,today) {
  const facts = payload?.facts?.['us-gaap'] || payload?.facts?.['ifrs-full'] || {};
  const dei = payload?.facts?.dei || {};
  const floor = new Date(Date.parse(today)-1500*86400000).toISOString().slice(0,10);
  const read = (tags,unit='USD',space=facts) => dossierRows(space,tags,unit,today,floor);
  const fields = Object.fromEntries(Object.entries(dossierFields).map(([key, tags])=>[key,read(tags,key==='diluted'?'shares':'USD')]));
  if (!fields.revenue.length && !fields.profit.length) return {periods:[],annual:[],ttm:null};
  const balance = {
    cash:read(['CashAndCashEquivalentsAtCarryingValue','CashAndCashEquivalents']),
    debt:read(['LongTermDebtAndFinanceLeaseObligations','LongTermDebt']),
    current:read(['LongTermDebtAndFinanceLeaseObligationsCurrent','LongTermDebtCurrent']),
    noncurrent:read(['LongTermDebtAndFinanceLeaseObligationsNoncurrent','LongTermDebtNoncurrent']),
    short:read(['ShortTermBorrowings','ShortTermDebtCurrent']),
    shares:read(['CommonStockSharesOutstanding'],'shares'),
    equity:read(['StockholdersEquity']),
    assets:read(['Assets']),
  };
  const latestShares = read(['EntityCommonStockSharesOutstanding'],'shares',dei).filter(x=>!x.start).sort((a,b)=>b.end.localeCompare(a.end))[0];
  const days = (a,b) => Math.round((Date.parse(b)-Date.parse(a))/86400000);
  const length = row => days(row.start,row.end);
  const yearly = row => length(row)>=350 && length(row)<=385;
  const quarterly = row => length(row)>=74 && length(row)<=109;
  const samples = new Map();
  for (const row of [...fields.profit,...fields.revenue]) if (quarterly(row) || yearly(row)) samples.set(row.start+':'+row.end,row);
  const periods = [...samples.values()].sort((a,b)=>b.end.localeCompare(a.end)||length(a)-length(b));
  const point = (series,date) => series.find(x=>!x.start && x.end===date)?.val ?? null;
  function snapshot(row,asPublished=false) {
    const {start,end} = row;
    const result = {start,end,filed:row.filed,firstFiled:row.firstFiled,type:yearly(row)?'Năm':'Quý',tags:{}};
    for (const [key,series] of Object.entries(fields)) {
      const direct=series.find(x=>x.start===start && x.end===end);
      if (direct) {
        if (!asPublished || direct.firstFiled<=row.firstFiled) result[key]=asPublished?direct.firstValue:direct.val;
        result.tags[key]=direct.tag;
      } else if (['cfo','capex','depreciation'].includes(key)) {
        const ytd=series.filter(x=>x.end===end&&length(x)>109).sort((a,b)=>length(a)-length(b))[0];
        const prior=ytd&&series.find(x=>x.start===ytd.start&&x.tag===ytd.tag&&days(x.end,start)===1);
        if (prior) {result[key]=ytd.val-prior.val;result.tags[key]=ytd.tag;}
      }
    }
    const short = point(balance.short,end);
    const current = point(balance.current,end);
    const noncurrent = point(balance.noncurrent,end);
    const long = point(balance.debt,end) ?? (Number.isFinite(current)&&Number.isFinite(noncurrent)?current+noncurrent:null);
    result.debt = long === null ? null : long + (short ?? 0);
    result.cash = point(balance.cash,end);
    result.shares = point(balance.shares,end);
    result.equity = point(balance.equity,end);
    result.assets = point(balance.assets,end);
    if (asPublished) for (const [key,series] of [['cash',balance.cash],['debt',balance.debt],['shares',balance.shares]]) {
      result[key]=series.find(x=>!x.start && x.end===end && x.firstFiled<=row.firstFiled)?.firstValue ?? null;
    }
    return result;
  }
  const annual = periods.filter(yearly).slice(0,4).map(row=>snapshot(row));
  const historical = periods.filter(yearly).slice(0,4).map(row=>snapshot(row,true));
  const recent = periods[0];
  const visible = periods.filter(row=>row.end===recent?.end || quarterly(row)===quarterly(recent)).slice(0,6).map(row=>snapshot(row));
  const ttm = recent && {end:recent.end, filed:recent.filed, shares:visible[0].shares ?? latestShares?.val ?? null};
  if (ttm) for (const [key,series] of Object.entries(fields)) {
    const fiscal = annual.find(x=>x.end<=recent.end && Number.isFinite(x[key]));
    if (!fiscal) continue;
    if (fiscal.end === recent.end) {ttm[key]=fiscal[key];continue;}
    const ytd=series.find(x=>x.end===recent.end&&days(fiscal.end,x.start)===1&&x.tag===fiscal.tags[key]);
    const previous=ytd&&series.find(x=>x.tag===ytd.tag&&Math.abs(days(x.start,ytd.start)-365)<=12&&Math.abs(days(x.end,ytd.end)-365)<=12);
    if (previous) ttm[key]=fiscal[key]+ytd.val-previous.val;
  }
  if (ttm) Object.assign(ttm,{cash:visible[0].cash,debt:visible[0].debt,equity:visible[0].equity});
  return {periods:visible,annual,historical,ttm};
}

function dossierDocuments(cik, recent) {
  return (recent?.form || []).flatMap((form,i)=>{
    const file=recent.primaryDocument?.[i], accession=recent.accessionNumber?.[i];
    if (!dossierTypes.has(form) || !/^[\w.-]+\.html?$/i.test(file) || !/^\d{10}-\d{2}-\d{6}$/.test(accession)) return [];
    return [{form,filed:recent.filingDate[i],period:recent.reportDate?.[i],url:'https://www.sec.gov/Archives/edgar/data/'+cik+'/'+accession.replaceAll('-','')+'/'+file}];
  }).slice(0,10);
}

async function companyDossier(url) {
  const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) return jsonError('Mã cổ phiếu không hợp lệ.',400);
  const cached = dossierCache.get(symbol);
  const now = Date.now();
  if (cached?.until>now) return researchJson(cached.data);
  try {
    const sec = async address => (await provider(address,{headers:edgarHeaders})).json();
    dossierTickers ??= sec('https://www.sec.gov/files/company_tickers.json').then(rows=>new Map(Object.values(rows).map(row=>[row.ticker,row.cik_str]))).catch(error=>{dossierTickers=null;throw error;});
    const cik = (await dossierTickers).get(symbol.replace('.','-'));
    if (!cik) return jsonError('SEC chưa có hồ sơ tra được theo mã này.',404);
    const cik10 = String(cik).padStart(10,'0');
    const [facts,submissions] = await Promise.allSettled([
      sec('https://data.sec.gov/api/xbrl/companyfacts/CIK'+cik10+'.json'),
      sec('https://data.sec.gov/submissions/CIK'+cik10+'.json'),
    ]);
    if (facts.status==='rejected' && submissions.status==='rejected') throw Error('SEC unavailable');
    const issuer=submissions.value || {};
    const data={
      symbol, company:issuer.name || facts.value?.entityName || symbol, industry:issuer.sicDescription || '',
      sic:issuer.sic || '', documents:dossierDocuments(cik,issuer.filings?.recent),
      edgar:'https://www.sec.gov/edgar/browse/?CIK='+cik, currency:'USD',
      ...dossierStatements(facts.value,new Date(now).toISOString().slice(0,10)),
    };
    if (symbol==='NVDA' && now>=Date.parse('2026-11-17') && now<Date.parse('2027-02-24') &&
        (data.periods[0]?.end ?? '')<'2026-10-25') {
      const release=nvidiaQuarter();
      data.latestRelease={source:release.source,url:release.url,rows:release.rows};
    }
    if (dossierCache.size>=180) dossierCache.delete(dossierCache.keys().next().value);
    dossierCache.set(symbol,{data,until:now+(data.periods.length&&data.documents.length?3600000:120000)});
    return researchJson(data);
  } catch {
    return jsonError('Tạm thời chưa tải được hồ sơ doanh nghiệp từ SEC.',503);
  }
}
