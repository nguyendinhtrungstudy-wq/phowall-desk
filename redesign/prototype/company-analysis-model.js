const day = 86400000;
const ok = Number.isFinite;

export const quotient = (numerator,denominator) => ok(numerator) && ok(denominator) && denominator>0 ? numerator/denominator : null;
export const growth = (value,base) => quotient(value,base) === null ? null : 100*(value/base-1);
export const comparableGrowth = (current,previous,key) =>
  current?.tags[key] && current.tags[key] === previous?.tags[key] ? growth(current[key],previous[key]) : null;
export const fiscalPrior = (rows,current) => current && rows.find(row => row.type===current.type &&
  Math.abs((Date.parse(current.end)-Date.parse(row.end))/day-365)<=15);
export const difference = (a,b) => ok(a) && ok(b) ? a-b : null;
export const fcf = row => difference(row?.cfo,row?.capex);

export function valuation(row,price,shareCount,financial) {
  const shares=shareCount ?? row?.shares;
  const market=price>0 && shares>0 ? price*shares : null;
  const earnings=row?.profit;
  const sales=row?.revenue;
  const cashFlow=financial?null:fcf(row);
  const margin=financial?null:quotient(row?.operating,sales);
  const debt=row?.debt;
  const ev=ok(market) && ok(debt) && ok(row?.cash) ? market+debt-row.cash : null;
  const ebitda=ok(row?.operating) && ok(row?.depreciation) ? row.operating+row.depreciation : null;
  return {
    price,market,pe:market>0?quotient(market,earnings):null,
    ps:market>0&&!financial?quotient(market,sales):null,
    evEbitda:!financial&&ev>0?quotient(ev,ebitda):null,
    fcfYield:quotient(cashFlow,market),
    margin,
  };
}

export function completedBars(input,asOf) {
  if (!asOf) return [];
  const unique=new Map();
  for(const bar of input || []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.d) || bar.d>asOf || !ok(bar.c) || bar.c<=0) continue;
    unique.set(bar.d,bar);
  }
  return [...unique.values()].sort((a,b)=>a.d.localeCompare(b.d));
}

const mean = values => values.reduce((sum,value)=>sum+value,0)/values.length;

export function priceStudy(bars) {
  if (bars.length<21) return null;
  const [last,...prior] = bars.slice(-21).reverse();
  const volumes=prior.map(row=>row.v);
  const priorVolume=volumes.every(n=>ok(n)&&n>0)?mean(volumes):null;
  const support=prior.every(row=>row.l>0)?Math.min(...prior.map(row=>row.l)):null;
  const resistance=prior.every(row=>row.h>0)?Math.max(...prior.map(row=>row.h)):null;
  const closes=bars.map(row=>row.c);
  const sma20=mean(closes.slice(-20));
  const sma50=bars.length>=50?mean(closes.slice(-50)):null;
  const moves=closes.slice(-15).slice(1).map((value,i)=>value-closes.at(i-15));
  const advances=mean(moves.map(value=>Math.max(value,0)));
  const declines=mean(moves.map(value=>Math.max(-value,0)));
  const rsi=declines===0?(advances===0?50:100):100-100/(1+advances/declines);
  return {
    date:last.d,last:last.c,momentum:growth(last.c,prior.at(-1).c),sma20,sma50,support,resistance,rsi,
    volume:last.v>0?quotient(last.v,priorVolume):null,
    trend:sma50===null?'Chưa đủ 50 phiên':last.c>sma20&&sma20>sma50?'Tăng':last.c<sma20&&sma20<sma50?'Giảm':'Đan xen',
    pattern:resistance!==null && last.c>resistance?'Đóng cửa vượt đỉnh 20 phiên trước':support!==null && last.c<support?'Đóng cửa dưới đáy 20 phiên trước':'Chưa có tín hiệu vượt biên 20 phiên',
  };
}

export function historicalSnapshots(annual,bars,financial) {
  return (annual || []).flatMap(row=>{
    if (!row.firstFiled || Date.parse(row.firstFiled)-Date.parse(row.end)>130*day) return [];
    const price=bars.find(bar=>bar.d>row.firstFiled && Date.parse(bar.d)-Date.parse(row.firstFiled)<=7*day);
    if (!price) return [];
    return [{date:price.d,period:row.end,...valuation(row,price.c,row.shares,financial)}];
  });
}
