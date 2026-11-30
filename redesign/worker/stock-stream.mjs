function stockFeedConfig(env) {
  return {
    configured:Boolean(env?.ALPACA_API_KEY && env?.ALPACA_API_SECRET),
    venue:env?.ALPACA_STOCK_FEED === 'sip' ? 'sip' : 'iex',
  };
}

async function stockTradeSocket(request,url,env) {
  const {configured,venue} = stockFeedConfig(env);
  if (!configured) return jsonError('Kết nối nguồn giao dịch Alpaca để xem giá trị USD.',503);
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' || request.headers.get('Origin') !== url.origin) return jsonError('Yêu cầu WebSocket cùng nguồn.',400);
  const symbols = [...new Set((url.searchParams.get('symbols') || '').split(','))];
  if (!symbols.length || symbols.length > 24 || symbols.some(s=>!/^[A-Z]{1,6}(\.[A-Z])?$/.test(s))) return jsonError('Chọn tối đa 24 mã hợp lệ.',400);
  let upstream;
  try {
    upstream = await env.runtime.connect('wss://stream.data.alpaca.markets/v2/' + venue);
    if (!upstream) return jsonError('Chưa kết nối được nguồn giao dịch.',502);
    const server = await env.runtime.accept();
    let stopped=false;
    const send = data=>{if (server.readyState===1) server.send(JSON.stringify(data));};
    const finish = note=>{
      if(stopped)return;
      stopped=true;
      if(note)send({state:'error',message:note});
      if(upstream.readyState<2)upstream.close(1000);
      if(server.readyState<2)server.close(1000);
    };
    upstream.addEventListener('message',event=>{
      try {
        const ticks=[];
        for(const entry of JSON.parse(event.data)) {
          if(entry.T==='success' && entry.msg==='connected') upstream.send(JSON.stringify({action:'auth',key:env.ALPACA_API_KEY,secret:env.ALPACA_API_SECRET}));
          else if(entry.T==='success' && entry.msg==='authenticated') upstream.send(JSON.stringify({action:'subscribe',trades:symbols}));
          else if(entry.T==='subscription') send({state:'connected'});
          else if(entry.T==='error') {finish('Nguồn Alpaca từ chối quyền truy cập hoặc đăng ký mã.');return;}
          else if((entry.T==='t'||entry.T==='c'||entry.T==='x') && symbols.includes(entry.S)) {
            // Alpaca sends corrections and cancels when trades are subscribed.
            if(entry.T==='t') ticks.push({s:entry.S,p:entry.p,v:entry.s,t:Date.parse(entry.t),sourceId:String(entry.x)+':'+String(entry.i)});
            else if(entry.T==='x') ticks.push({s:entry.S,remove:String(entry.x)+':'+String(entry.i)});
            else ticks.push({s:entry.S,remove:String(entry.x)+':'+String(entry.oi),p:entry.cp,v:entry.cs,t:Date.parse(entry.t),sourceId:String(entry.x)+':'+String(entry.ci),correction:true});
          }
        }
        if(ticks.length)send({ticks});
      } catch {finish('Gián đoạn khi đọc luồng Alpaca.');}
    });
    upstream.addEventListener('close',()=>finish());
    upstream.addEventListener('error',()=>finish('Luồng Alpaca bị gián đoạn.'));
    server.addEventListener('close',()=>finish());
    server.addEventListener('error',()=>finish());
    return new Response(null,{status:204});
  } catch {
    if(upstream?.readyState===1)upstream.close(1000);
    return jsonError('Chưa kết nối được nguồn giao dịch.',502);
  }
}
