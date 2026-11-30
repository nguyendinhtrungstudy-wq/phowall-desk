import {equitySessionClose} from './daily-signal-model.js';
export const minute = 60000;
const nyDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const nyClock = new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export const nyDay = time=>nyDate.format(time);

export function inRegularHours(time) {
  const close = equitySessionClose(nyDay(time));
  const hour = nyClock.format(time);
  return Boolean(close && hour>='09:30' && hour<close);
}

export function flowBook(amountMode) {
  const symbols=new Map();
  function ingest(tick) {
    if (!symbols.has(tick.s)) symbols.set(tick.s,{p:0,t:0,side:0,buckets:new Map(),ids:new Map()});
    const stock=symbols.get(tick.s);
    let corrected;
    if(tick.remove) {
      corrected=stock.ids.get(tick.remove);
      if(!corrected)return false;
      const old=stock.buckets.get(corrected.at);
      if(old) {
        old[corrected.side]-=corrected.amount;
        old.count--;
      }
      stock.ids.delete(tick.remove);
      if(!tick.correction)return true;
    }
    if(!Number.isFinite(tick.p)||tick.p<=0||!Number.isFinite(tick.t)||
        (!corrected&&tick.t<stock.t)||(amountMode&&(!Number.isFinite(tick.v)||tick.v<=0)))return Boolean(corrected);
    if(tick.sourceId&&stock.ids.has(tick.sourceId))return false;
    const side=corrected?.side ?? (!stock.p?0:Math.sign(tick.p-stock.p)||stock.side);
    if(!corrected)Object.assign(stock,{p:tick.p,t:tick.t,side});
    const amount=amountMode?tick.p*tick.v:1;
    const at=corrected?.at ?? Math.floor(tick.t/minute)*minute;
    const key=side===1||side==='buy'?'buy':side===-1||side==='sell'?'sell':'neutral';
    const bucket=stock.buckets.get(at)||{buy:0,sell:0,neutral:0,count:0};
    bucket[key]+=amount;bucket.count++;
    stock.buckets.set(at,bucket);
    if(tick.sourceId) {
      stock.ids.set(tick.sourceId,{at,side:key,amount});
      if(stock.ids.size>10000)stock.ids.delete(stock.ids.keys().next().value);
    }
    return true;
  }
  function snapshot(from) {
    return [...symbols].map(([symbol,{buckets,t}])=>{
      const summary={symbol,t,buy:0,sell:0,neutral:0,count:0,series:[]};
      for(const [at,bucket] of [...buckets].sort(([a],[b])=>a-b)) {
        if(at<from||bucket.count===0)continue;
        summary.buy+=bucket.buy;summary.sell+=bucket.sell;summary.neutral+=bucket.neutral;summary.count+=bucket.count;
        summary.series.push({at,value:summary.buy-summary.sell});
      }
      summary.net=summary.buy-summary.sell;
      return summary;
    }).filter(row=>row.count>0);
  }
  return {ingest,snapshot};
}
