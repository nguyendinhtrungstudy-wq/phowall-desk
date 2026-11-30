import {createServer,request as httpRequest} from 'node:http';
import {spawn} from 'node:child_process';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {WebSocket,WebSocketServer} from 'ws';

const port = Number(process.env.PORT || 8080);
const backendPort = port === 18081 ? 18082 : 18081;
process.env.LEGACY_MARKET_ORIGIN = 'http://127.0.0.1:' + backendPort;
const app = (await import('../dist/server/index.js')).default;
const python = spawn('python3',['server.py',String(backendPort)],{
  env:{...process.env,HOST:'127.0.0.1',PYTHONUNBUFFERED:'1'},stdio:'inherit',
});
const sockets = new WebSocketServer({noServer:true, maxPayload: 2048});
const streamRoutes = new Set(['/api/research/options/stream','/api/research/stock-flow/stream']);
function requestUrl(req) {
  // Relative path is always resolved on this site, while TCP remains on loopback for legacy routes.
  const scheme = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const url = new URL(scheme+'://'+(req.headers.host || 'localhost'));
  const split = (req.url || '/').indexOf('?');
  url.pathname = split < 0 ? req.url : req.url.slice(0,split);
  if(split>=0) url.search = req.url.slice(split);
  return url;
}
function proxy(req,res) {
  const upstream = httpRequest(process.env.LEGACY_MARKET_ORIGIN + req.url,{
    method:req.method,headers:{Accept:req.headers.accept||'*/*'},
  },backend=>{
    const headers={...backend.headers};
    delete headers.connection;
    res.writeHead(backend.statusCode,headers);
    void pipeline(backend,res).catch(()=>{});
  });
  upstream.on('error',()=>{
    if (!res.headersSent) res.writeHead(502,{'Content-Type':'application/json'});
    res.end('{"error":"Nguồn dữ liệu đang khởi động."}');
  });
  res.on('close',()=>upstream.destroy());
  upstream.end();
}
const server = createServer(async(req,res)=>{
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) {res.writeHead(400).end();return;}
    if (req.method!=='GET' && req.method!=='HEAD') {res.writeHead(405).end();return;}
    const url=requestUrl(req);
    if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/research/') &&
      !url.pathname.startsWith('/api/article/') && url.pathname!=='/api/news') {proxy(req,res);return;}
    const result=await app.fetch(new Request(url,{method:req.method,headers:req.headers}),process.env);
    if (result.status===404 && !url.pathname.startsWith('/api/')) {proxy(req,res);return;}
    res.writeHead(result.status,Object.fromEntries(result.headers));
    if (result.body && req.method!=='HEAD') await pipeline(Readable.fromWeb(result.body),res);
    else res.end();
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.on('upgrade',async(req,socket,head)=>{
  let upstream, accepted=false;
  socket.on('error',()=>upstream?.terminate());
  socket.once('close',()=>upstream?.close());
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) {socket.destroy();return;}
    const url = requestUrl(req);
    if (!streamRoutes.has(url.pathname)) {socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');return;}
    const runtime = {
      connect(address) {
        return new Promise((resolve,reject)=>{
          upstream = new WebSocket(address,{handshakeTimeout:12000,maxPayload:2*1024*1024});
          upstream.on('error',reject);
          upstream.once('open',()=>resolve(upstream));
          upstream.once('close',()=>reject(new Error('Provider closed')));
        });
      },
      accept() {
        return new Promise(resolve=>sockets.handleUpgrade(req,socket,head,client=>{
          accepted=true;
          client.on('error',()=>{});
          resolve(client);
        }));
      },
    };
    const result=await app.fetch(new Request(url,{headers:req.headers}),{...process.env,runtime});
    if (!accepted && !socket.destroyed) socket.end('HTTP/1.1 '+result.status+' Upgrade Unavailable\r\nConnection: close\r\n\r\n');
  } catch {
    upstream?.terminate();
    socket.destroy();
  }
});
function shutdown() {
  python.kill();
  for (const client of sockets.clients) client.terminate();
  server.closeAllConnections();
  server.close();
}
python.once('error',error=>{console.error(error);process.exit(1);});
python.once('exit',code=>{server.closeAllConnections();process.exit(code??1);});
process.once('SIGINT',shutdown);
process.once('SIGTERM',shutdown);
server.listen(port,'0.0.0.0',()=>console.log('ElevateGears HTTP on port '+port));
