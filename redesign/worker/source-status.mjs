async function equityFeedStatus() {
  const abort = AbortSignal.timeout(12000);
  try {
    const res = await fetch(source+'/api/live/stream?symbols=NVDA,AAPL,SPY',{
      redirect:'manual',headers:{Accept:'text/event-stream'},signal:abort,
    });
    if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) {
      await res.body?.cancel();
      return jsonError('Nguồn IEX hiện chưa trả trạng thái.',502);
    }
    const reader=res.body.getReader();
    const decoder=new TextDecoder();
    try {
      let buffer = '';
      while (buffer.length < 24000) {
        const {done,value}=await reader.read();
        if(done)break;
        buffer+=decoder.decode(value,{stream:true});
        const first=buffer.match(/^data:\s*([^\r\n]+)\r?\n\r?\n/m);
        if (!first) continue;
        const packet=JSON.parse(first[1]);
        const time=Date.now();
        const recent=Object.entries(packet.items || {}).filter(([symbol,tick])=>
          ['NVDA','AAPL','SPY'].includes(symbol) && tick.reg===true && tick.src!=='rest' &&
          Number.isFinite(tick.t) && tick.t<=time+10000 && time-tick.t<90000).sort(([,a],[,b])=>b.t-a.t)[0];
        return researchJson({enabled:packet.enabled!==false,session:packet.session,state:packet.state,
          ...(recent && packet.session!==false ? {trade:{symbol:recent[0],time:recent[1].t}} : {}),
        });
      }
    } finally {void reader.cancel().catch(()=>{});}
  } catch {}
  return jsonError('Chưa xác nhận được trạng thái luồng IEX.',502);
}
