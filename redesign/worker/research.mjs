const cryptoPairs = new Set(['BTC-USD', 'ETH-USD']);
const coinbaseOrigin = 'https://api.exchange.coinbase.com';
const dayMilliseconds = 86400000;
const contractPattern = /^O:[A-Z0-9]{1,6}\d{6}[CP]\d{8}$/;

function researchJson(payload) {
  return Response.json(payload, {headers:{...robotHeader,'Cache-Control':'private, no-store'}});
}

async function fetchResearch(url, accept) {
  const response = await fetch(url, {redirect:'manual', signal:AbortSignal.timeout(16000), headers:{Accept:accept}});
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Provider HTTP ' + response.status);
  }
  return response;
}

async function researchRequest(request, url, env) {
  const path = url.pathname;
  if (path === '/api/research/filings') return filingContext(url);
  if (path === '/api/research/company') return companyDossier(url);
  if (path === '/api/research/macro') return macroContext();
  if (path === '/api/research/hormuz-observations') return hormuzContext();
  if (path === '/api/research/equity-feed/status') return equityFeedStatus();
  if (path === '/api/research/stock-flow/status') return researchJson(stockFeedConfig(env));
  if (path === '/api/research/stock-flow/stream') return stockTradeSocket(request,url,env);
  if (path === '/api/research/options/status') return researchJson({configured:Boolean(env?.MASSIVE_OPTIONS_API_KEY),source:'Massive / OPRA'});
  if (path === '/api/research/options/stream') return openOptionsStream(request,url,env);
  try {
    if (path === '/api/research/oil') {
      const start = new Date(Date.now() - 150 * dayMilliseconds).toISOString().slice(0,10);
      const response = await fetchResearch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=DCOILBRENTEU,DCOILWTICO&cosd=' + start,'text/csv');
      const [header,...lines] = (await response.text()).trim().split(/\r?\n/);
      if (!header.includes('DCOILBRENTEU,DCOILWTICO')) throw new Error('Unexpected oil columns');
      const numeric = v => v && v !== '.' && Number.isFinite(Number(v)) ? Number(v) : null;
      const rows = lines.map(line => {
        const [date,brent,wti] = line.split(',');
        return {date,brent:numeric(brent),wti:numeric(wti)};
      }).filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.date >= start && (row.brent !== null || row.wti !== null));
      if (!rows.length) throw new Error('No oil observations');
      return researchJson({source:'EIA/FRED',frequency:'daily',rows});
    }

    if (path !== '/api/research/crypto/last' && path !== '/api/research/crypto/history') return jsonError('Không tìm thấy nguồn dữ liệu.',404);
    const symbol = url.searchParams.get('symbol') || 'BTC-USD';
    if (!cryptoPairs.has(symbol)) return jsonError('Cặp tiền chưa được hỗ trợ.',400);
    const product = coinbaseOrigin + '/products/' + symbol;
    if (path.endsWith('/last')) {
      const response = await fetchResearch(product + '/ticker','application/json');
      const {price,time} = await response.json();
      if (!(Number(price) > 0) || !Number.isFinite(Date.parse(time))) throw new Error('Missing ticker');
      return researchJson({source:'Coinbase Exchange',symbol,last:Number(price),time});
    }
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0,10);
    const start = new Date(now - 278 * dayMilliseconds).toISOString().slice(0,10);
    const response = await fetchResearch(product + '/candles?granularity=86400','application/json');
    const candles = await response.json();
    const rows = candles.filter(row => Number.isFinite(row[0]) && row[4] > 0).map(row => ({
      date:new Date(row[0] * 1000).toISOString().slice(0,10), close:row[4],
    })).filter(row => row.date >= start && row.date < today).sort((a,b) => a.date.localeCompare(b.date));
    if (!rows.length) throw new Error('No candle observations');
    return researchJson({source:'Coinbase Exchange',symbol,rows});
  } catch (error) {
    console.warn('Research data request failed',path,error.message);
    return jsonError('Nguồn dữ liệu tạm thời không phản hồi.',502);
  }
}

async function openOptionsStream(request,url,env) {
  if (!env?.MASSIVE_OPTIONS_API_KEY) return jsonError('Cần kết nối nguồn dữ liệu Massive có quyền OPRA.',503);
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return jsonError('Cần kết nối WebSocket.',426);
  if (request.headers.get('Origin') !== url.origin) return jsonError('Nguồn kết nối không hợp lệ.',403);
  const symbols = [...new Set((url.searchParams.get('contracts') || '').split(',').filter(Boolean))];
  if (!symbols.length || symbols.length > 12 || symbols.some(symbol => !contractPattern.test(symbol))) {
    return jsonError('Chọn từ 1 đến 12 mã quyền chọn hợp lệ.',400);
  }
  try {
    const provider = await env.runtime.connect('wss://socket.massive.com/options');
    if (!provider) throw new Error('No provider socket');
    const server = await env.runtime.accept();
    let ready = false;
    const send = packet => { if (server.readyState === 1) server.send(JSON.stringify(packet)); };
    const close = socket => { if (socket.readyState < 2) socket.close(1000); };
    const cleanup = () => { clearTimeout(handshake); close(provider); close(server); };
    const fail = message => { send({type:'status',state:'error',message}); cleanup(); };
    const handshake = setTimeout(() => fail('Không xác nhận được quyền truy cập OPRA.'),14000);
    const connected = () => {
      if (ready) return;
      ready = true;
      clearTimeout(handshake);
      send({type:'status',state:'connected'});
    };
    provider.addEventListener('message',event => {
      try {
        for (const item of JSON.parse(event.data)) {
          if (item.status === 'auth_success') {
            provider.send(JSON.stringify({action:'subscribe',params:symbols.map(symbol => 'T.' + symbol).join(',')}));
          } else if (['auth_failed','error','not_authorized'].includes(item.status)) {
            fail('Massive từ chối kết nối hoặc quyền dữ liệu OPRA.');
            return;
          } else if (item.status === 'success' && /subscrib/i.test(item.message || '')) {
            connected();
          } else if (item.ev === 'T' && symbols.includes(item.sym) && Number.isFinite(item.t) && item.p > 0 && item.s > 0) {
            if (Date.now() - item.t > 120000 || item.t > Date.now() + 10000) continue;
            connected();
            send({type:'trade',symbol:item.sym,time:item.t,price:item.p,size:item.s,sequence:item.q});
          }
        }
      } catch { fail('Không đọc được luồng dữ liệu OPRA.'); }
    });
    provider.addEventListener('error',() => fail('Luồng OPRA bị gián đoạn.'));
    provider.addEventListener('close',cleanup);
    server.addEventListener('close',cleanup);
    server.addEventListener('error',cleanup);
    provider.send(JSON.stringify({action:'auth',params:env.MASSIVE_OPTIONS_API_KEY}));
    return new Response(null,{status:204});
  } catch {
    return jsonError('Không kết nối được nguồn giao dịch OPRA.',502);
  }
}
