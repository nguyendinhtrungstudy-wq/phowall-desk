import {byId,localTime,status,readJson} from './research-data.js';
Desk.mount();
const contractPattern = /^O:[A-Z0-9]{1,6}\d{6}[CP]\d{8}$/;
const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});
const price = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2});
const contracts = [];
const observed = new Set();
let feed, available = false, received = [], count = 0, call = 0, put = 0, drawFrame;
function fitControls() {
  const pending = Boolean(feed);
  byId('connect-options').disabled = !available || pending || !contracts.length;
  byId('stop-options').disabled = !pending;
  byId('contract-input').disabled = pending;
  byId('contracts').querySelectorAll('button').forEach(button => { button.disabled = pending; });
  byId('contracts-form').querySelector('button').disabled = pending || contracts.length >= 12;
}
function showContracts() {
  byId('contracts').replaceChildren(...contracts.map(symbol => {
    const li = document.createElement('li'), button = document.createElement('button');
    button.type = 'button';
    button.dataset.symbol = symbol;
    button.textContent = symbol + ' ×';
    button.setAttribute('aria-label','Bỏ ' + symbol);
    li.append(button);
    return li;
  }));
  fitControls();
}
function contractStatus(state,message) {
  byId('contract-status').hidden = !message;
  status('contract-status',state,message);
}
byId('contracts-form').addEventListener('submit',event => {
  event.preventDefault();
  const raw = byId('contract-input').value.trim().toUpperCase();
  const symbol = raw.startsWith('O:') ? raw : 'O:' + raw;
  if (!contractPattern.test(symbol)) { contractStatus('error','Nhập đúng mã OCC của nhà cung cấp.'); return; }
  if (contracts.length === 12 || contracts.includes(symbol)) { contractStatus('error','Mã đã có hoặc danh sách đã đủ 12 hợp đồng.'); return; }
  contracts.push(symbol);
  byId('contract-input').value = '';
  contractStatus('ready','');
  showContracts();
});
byId('contracts').addEventListener('click',event => {
  const button = event.target.closest('[data-symbol]');
  if (!button || feed) return;
  contracts.splice(contracts.indexOf(button.dataset.symbol),1);
  showContracts();
});
function paintTape() {
  drawFrame = undefined;
  byId('trades-count').textContent = count.toLocaleString(I18N.loc());
  byId('call-value').textContent = count ? money.format(call) : '—';
  byId('put-value').textContent = count ? money.format(put) : '—';
  const kind = byId('options-kind').value, min = Number(byId('options-min').value);
  const filtered = received.filter(item => (!kind || item.kind === kind) && item.premium >= min);
  byId('options-tape').innerHTML = filtered.slice(0,80).map(item =>
    `<tr><td>${localTime(item.time)}</td><td>${item.symbol}</td><td>${item.kind === 'C' ? 'Call' : 'Put'}</td><td>${price.format(item.price)}</td><td>${item.size.toLocaleString(I18N.loc())}</td><td>${money.format(item.premium)}</td></tr>`
  ).join('') || '<tr><td colspan="6">' + (count ? 'Không có giao dịch khớp bộ lọc trong các giao dịch mới nhất.' : 'Chưa nhận giao dịch từ OPRA.') + '</td></tr>';
}
function onTrade(trade) {
  if (!contracts.includes(trade.symbol) || !Number.isFinite(trade.time) || !(trade.price > 0) || !(trade.size > 0)) return;
  const key = trade.symbol + ':' + (trade.sequence ?? [trade.time,trade.price,trade.size].join('/'));
  if (observed.has(key)) return;
  observed.add(key);
  if (observed.size > 1000) observed.delete(observed.values().next().value);
  const kind = trade.symbol.at(-9), premium = trade.price * trade.size * 100;
  count++;
  if (kind === 'C') call += premium;
  else put += premium;
  received.unshift({...trade,kind,premium});
  if (received.length > 400) received.pop();
  status('options-status','live','Massive / OPRA · giao dịch mới nhất ' + localTime(trade.time));
  if (drawFrame === undefined) drawFrame = requestAnimationFrame(paintTape);
}
byId('options-kind').addEventListener('change',paintTape);
byId('options-min').addEventListener('change',paintTape);
byId('connect-options').addEventListener('click',() => {
  if (!available || feed || !contracts.length) return;
  const url = new URL('/api/research/options/stream',location.origin);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('contracts',contracts.join(','));
  const socket = new WebSocket(url);
  feed = socket;
  received = []; observed.clear(); count = 0; call = 0; put = 0;
  paintTape(); fitControls();
  status('options-status','loading','Đang kết nối Massive / OPRA…');
  socket.addEventListener('message',event => {
    if (feed !== socket) return;
    try {
      const packet = JSON.parse(event.data);
      if (packet.type === 'trade') onTrade(packet);
      else if (packet.state === 'connected') status('options-status','ready','Đã kết nối OPRA · đang chờ giao dịch.');
      else if (packet.state === 'error') status('options-status','error',packet.message);
    } catch {}
  });
  socket.addEventListener('error',() => { if (feed === socket) status('options-status','error','Kết nối OPRA không thành công.'); });
  socket.addEventListener('close',() => {
    if (feed !== socket) return;
    feed = null; fitControls();
    if (byId('options-status').dataset.state !== 'error') status('options-status','ready','Đã ngắt luồng dữ liệu.');
  });
});
byId('stop-options').addEventListener('click',() => feed?.close());
window.addEventListener('pagehide',() => feed?.close());
async function checkProvider() {
  try {
    const {data} = await readJson('/api/research/options/status');
    available = data.configured;
    if (available) status('options-status','ready','Massive / OPRA · thêm mã hợp đồng để kết nối luồng.');
    else status('options-status','ready','Băng giao dịch từng lệnh cần nguồn OPRA trả phí (Massive). Đây là tính năng tùy chọn — mở tab Bộ quét chuỗi Nasdaq để xem hoạt động quyền chọn miễn phí, không cần tài khoản.');
  } catch (error) { status('options-status','error',error.message); }
  showContracts();
}
checkProvider();
