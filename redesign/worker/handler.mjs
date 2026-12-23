// Keep the prototype on its own origin. The original site only supplies public data.
const source = process.env.LEGACY_MARKET_ORIGIN;
const routes = new Set([
  '/api/13f','/api/13f/funds','/api/bars','/api/congress','/api/earnings','/api/er','/api/financials',
  '/api/flow','/api/gex','/api/heatmap','/api/internals','/api/internals/history','/api/liquidity',
  '/api/live/stream','/api/news','/api/og','/api/quotes','/api/rrg','/api/screener/all','/api/search',
  '/api/symbols','/api/technicals',
  '/api/quant/klines','/api/quant/exchanges','/api/quant/fundamentals','/api/quant/liquidity',
  '/api/quant/volsurface','/api/quant/ticks','/api/quant/network','/api/quant/market3d',
]);
const publishers = new Set(['www.cnbc.com','cnbc.com','www.marketwatch.com','marketwatch.com','seekingalpha.com','www.seekingalpha.com','news.google.com']);
const robotHeader = {};
function jsonError(message, status) {
  return Response.json({error: message}, {status, headers:{...robotHeader,'Cache-Control':'no-store'}});
}
async function readData(url, method) {
  if (!routes.has(url.pathname)) return jsonError('Không tìm thấy nguồn dữ liệu.',404);
  if (url.pathname === '/api/og') {
    try {
      const publisher = new URL(url.searchParams.get('url'));
      if (publisher.protocol !== 'https:' || publisher.port || !publishers.has(publisher.hostname)) return jsonError('Nguồn tin không hỗ trợ ảnh xem trước.',400);
    } catch { return jsonError('Liên kết không hợp lệ.',400); }
  }
  try {
    const live = url.pathname === '/api/live/stream';
    const upstream = await fetch(source + url.pathname + url.search, {
      method, redirect:'manual', signal: live ? undefined : AbortSignal.timeout(11000),
      headers:{Accept: live ? 'text/event-stream' : 'application/json'}
    });
    // Workers supports manual redirects. Keep each data request on the configured origin.
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      return jsonError('Nguồn dữ liệu chuyển hướng ngoài dự kiến.',502);
    }
    const headers = new Headers({...robotHeader,'Cache-Control':'no-store'});
    for (const [name,value] of upstream.headers) {
      if (name === 'content-type' || name.startsWith('x-pw-')) headers.set(name,value);
    }
    return new Response(upstream.body,{status:upstream.status, headers});
  } catch { return jsonError('Nguồn dữ liệu tạm thời không phản hồi.',502); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const {method} = request;
    if (method !== 'GET' && method !== 'HEAD') return jsonError('Phương thức không được hỗ trợ.',405);
    if (url.pathname === '/api/article/preview') return newsPreview(url,env);
    if (url.pathname === '/api/news' || url.pathname === '/api/article/eia' || url.pathname === '/api/article/official') return newsVietnamese(url,env);
    if (url.pathname.startsWith('/api/research/')) return researchRequest(request, url, env);
    if (url.pathname.startsWith('/api/')) return readData(url, method);
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const asset = assets[path] || assets[path + '.html'];
    if (!asset) return new Response('Không tìm thấy trang.',{status:404,headers:{...robotHeader,'Content-Type':'text/plain; charset=utf-8'}});
    const [type,data,binary] = asset;
    return new Response(method === 'HEAD' ? null : binary ? Uint8Array.from(atob(data), ch => ch.charCodeAt(0)) : data, {
      headers:{...robotHeader,'Content-Type':type,'Cache-Control':'private, max-age=0, must-revalidate','X-Content-Type-Options':'nosniff'}
    });
  },
};
