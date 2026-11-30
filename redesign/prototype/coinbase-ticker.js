import {readJson} from './research-data.js';

export function watchCoinbase(pair,onTrade,onUnavailable = () => {}) {
  let socket, timer;
  let latest = 0;
  let lastSocketTick = 0;
  let polling = false;

  function update(last,time,live,open) {
    const when = Date.parse(time);
    if (!(last > 0) || !Number.isFinite(when) || when < latest || (when === latest && !live && lastSocketTick === when)) return;
    latest = when;
    onTrade({last,time:when,live,changePct:open > 0 ? (last / open - 1) * 100 : null});
  }

  async function poll() {
    if (polling || Date.now() - lastSocketTick < 12000) return;
    polling = true;
    try {
      const {data} = await readJson('/api/research/crypto/last?symbol='+encodeURIComponent(pair));
      update(data.last,data.time,false);
    } catch { onUnavailable(latest); }
    finally { polling = false; }
  }

  function refresh() {
    if (document.hidden) return;
    poll();
    if (socket?.readyState < 2) return;
    try {
      const connection = new WebSocket('wss://ws-feed.exchange.coinbase.com');
      socket = connection;
      connection.addEventListener('open',() => {
        connection.send(JSON.stringify({type:'subscribe',product_ids:[pair],channels:['ticker']}));
      });
      connection.addEventListener('message',event => {
        if (socket !== connection) return;
        let quote;
        try { quote = JSON.parse(event.data); } catch { return; }
        if (quote.type !== 'ticker' || quote.product_id !== pair) return;
        lastSocketTick = Date.parse(quote.time) || 0;
        update(Number(quote.price),quote.time,true,Number(quote.open_24h));
      });
    } catch {}
  }

  function start() {
    refresh();
    timer = setInterval(refresh,15000);
  }
  window.addEventListener('pagehide',() => {
    clearInterval(timer);
    socket?.close();
    socket = undefined;
  });
  window.addEventListener('pageshow',event => { if (event.persisted) start(); });
  document.addEventListener('visibilitychange',refresh);
  start();
}

export function watchBitcoin(onTrade,onUnavailable) {
  return watchCoinbase('BTC-USD',onTrade,onUnavailable);
}
