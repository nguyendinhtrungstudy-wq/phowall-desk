import {byId,localTime,readJson} from './research-data.js';
import {minute,nyDay,inRegularHours,flowBook} from './stock-flow-model.js';

Desk.mount();
const compact = new Intl.NumberFormat('vi-VN',{notation:'compact',maximumFractionDigits:2});
const plain = new Intl.NumberFormat('vi-VN',{maximumFractionDigits:0});
const initial = byId('flow-symbols').value;
const urlSymbols = new URLSearchParams(location.search).get('symbols');
if(urlSymbols)byId('flow-symbols').value=urlSymbols;
let symbols=[],selected='',conn,book,venue='iex',money=false,connected=false,last=0,started=0,error='',session,seq=new Map(),generation=0,day='';
const symbolList = value => [...new Set(value.toUpperCase().split(/[\s,]+/).filter(Boolean))];
const close = () => {conn?.close();conn=null;};
const display = n => (money?compact:plain).format(n)+(money?' USD':'');
const delta = n => (n>0?'+':'')+display(n);
let fallback=null, fallbackMode=false;
function volNum(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s=String(v||'').trim().toUpperCase().replace(/,/g,'');
  const m=s.match(/^([0-9]*\.?[0-9]+)([KMBT])?$/);
  if (!m) return 0;
  return Number(m[1])*({K:1e3,M:1e6,B:1e9,T:1e12}[m[2]]||1);
}
function readStored() {
  try {
    const raw=localStorage.getItem('pw.stock-flow.last');
    const j=raw?JSON.parse(raw):null;
    if (j && Array.isArray(j.rows) && j.rows.length) return j;
  } catch {}
  return null;
}
function writeStored(payload) {
  try { localStorage.setItem('pw.stock-flow.last', JSON.stringify(payload)); } catch {}
}
async function loadSessionFallback() {
  const stored=readStored();
  if (stored) fallback=stored;
  try {
    const res=await fetch('/api/quotes?symbols='+encodeURIComponent(symbols.join(',')));
    if (!res.ok) throw new Error('quotes '+res.status);
    const q=await res.json();
    const rows=[];
    let asOf='';
    for (const s of symbols) {
      const it=q[s]||q[s.toUpperCase()];
      if (!it) continue;
      const last=Number(it.last);
      const prev=Number(it.prevClose);
      let ch=Number(it.change);
      if (!Number.isFinite(ch) && Number.isFinite(last) && Number.isFinite(prev)) ch=last-prev;
      if (!Number.isFinite(ch) && Number.isFinite(it.changePct) && Number.isFinite(last)) ch=last*(Number(it.changePct)/100);
      const vol=volNum(it.volume)||volNum(it.avgVol10d);
      if (!Number.isFinite(ch) || !Number.isFinite(last)) continue;
      const net=ch*vol;
      const rawTime=it.time||it.ext&&it.ext.time||'';
      const t=Date.parse(String(rawTime).replace(/-/g,'/')) || Date.now();
      asOf=it.time||asOf;
      rows.push({symbol:s, net, buy:net>0?net:0, sell:net<0?-net:0, neutral:0, count:Math.max(1,Math.round(vol||1)), series:[{at:t-3600000,value:0},{at:t,value:net}], asOf:it.time});
    }
    if (rows.length) {
      fallback={asOf, rows, source:'quotes', saved:Date.now()};
      writeStored(fallback);
    }
  } catch (e) {
    if (!fallback) fallback=stored;
  }
}


function update(tick) {
  const now=Date.now();
  if(!symbols.includes(tick.s))return;
  if(!tick.remove && (!Number.isFinite(tick.t)||tick.t>now+10000||tick.t<now-180000||!inRegularHours(tick.t)))return;
  if(book.ingest(tick) && !tick.remove) last=Math.max(last,tick.t);
}

function connect(useMoney) {
  close();
  const token=++generation;
  money=useMoney; book=flowBook(money); day=nyDay(Date.now());
  started=Date.now();last=0;session=null;connected=false;seq=new Map();
  const query='?symbols='+encodeURIComponent(symbols.join(','));
  if(money) {
    const socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/api/research/stock-flow/stream'+query);
    conn=socket;
    socket.onmessage=event=>{
      if(token!==generation)return;
      const message=JSON.parse(event.data);
      if(message.state==='connected') {connected=true;error='';}
      if(message.state==='error') error=message.message;
      (message.ticks || []).forEach(update);
    };
    socket.onclose=()=>{
      if(token!==generation)return;
      connected=false;
      error=(error || 'Luồng Alpaca tạm thời gián đoạn.')+' Đang dùng nhịp giá Finnhub.';
      connect(false);
    };
  } else {
    const feed=new EventSource('/api/live/stream'+query);
    conn=feed;
    function read(event) {
      if(token!==generation)return;
      let d;
      try {d=JSON.parse(event.data);} catch{return;}
      connected=d.enabled!==false && d.state==='live';
      if(typeof d.session==='boolean')session=d.session;
      if(event.type!=='tick' || session===false)return;
      for(const [symbol,tick] of Object.entries(d.items || {})) {
        if(tick.src==='rest'||tick.reg!==true||!Number.isFinite(tick.seq)||tick.seq<=0)continue;
        if(seq.get(symbol)===tick.seq)continue;
        seq.set(symbol,tick.seq);
        update({...tick,s:symbol});
      }
    }
    feed.addEventListener('snapshot',read);
    feed.addEventListener('tick',read);
    feed.onerror=()=>{if(token===generation)connected=false;};
  }
}

function trend(row) {
  const canvas=byId('flow-plot');
  const bounds=canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height)return;
  const ratio=devicePixelRatio || 1;
  const w=bounds.width,h=bounds.height;
  canvas.width=w*ratio;canvas.height=h*ratio;
  const ctx=canvas.getContext('2d');
  ctx.scale(ratio,ratio);
  const series=row.series;
  const cap=Math.max(1,...series.map(p=>Math.abs(p.value)));
  const first=series[0].at,span=Math.max(minute,series.at(-1).at-first);
  ctx.strokeStyle=getComputedStyle(canvas).getPropertyValue('--desk-line');
  ctx.beginPath();ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);ctx.stroke();
  ctx.strokeStyle=getComputedStyle(canvas).getPropertyValue(row.net<0?'--desk-red':'--desk-accent');
  ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(0,h/2);
  for(const point of series)ctx.lineTo(5+(point.at-first)/span*(w-10),h/2-(point.value/cap)*(h/2-8));
  ctx.stroke();
  canvas.setAttribute('aria-label','Lực mua trừ lực bán tích lũy '+delta(row.net));
  canvas.setAttribute('role','img');
}

function render() {
  const now=Date.now();
  if(!book)return;
  if(nyDay(now)!==day){connect(money);return;}
  const win=byId('flow-window').value;
  const from=win==='session'?0:Math.floor(now/minute)*minute-(Number(win)-1)*minute;
  const open=session!==false && inRegularHours(now);
  let rows=book.snapshot(open?from:0).sort((a,b)=>b.net-a.net || a.symbol.localeCompare(b.symbol));
  fallbackMode=false;
  if ((!last || !rows.length) && fallback && fallback.rows && fallback.rows.length && (!open || !connected || !last)) {
    rows=fallback.rows.slice().sort((a,b)=>b.net-a.net || a.symbol.localeCompare(b.symbol));
    fallbackMode=true;
  }
  const max=Math.max(1,...rows.map(r=>Math.abs(r.net)));
  if(!rows.some(r=>r.symbol===selected))selected=rows[0]?.symbol || '';
  const state=byId('flow-state');
  const dateLabel=fallback&&fallback.asOf?fallback.asOf:'phiên gần nhất';
  const message = fallbackMode?'Ngoài phiên chính tại Mỹ. Đang hiện ước tính phiên '+dateLabel+' theo biến động giá × khối lượng (CNBC). Bảng giao dịch từng lệnh chạy khi phiên mở.'
    :!open?'Ngoài phiên chính tại Mỹ. Đang lấy ước tính phiên gần nhất từ CNBC…'
    :!connected?'Đang chờ kết nối nguồn.'
    :!last?'Đã kết nối. Đang chờ giao dịch mới.'
    :now-last>120000?'Đang chờ nhịp giao dịch mới.'
    :'Đang nhận dữ liệu phiên chính.';
  const detail=message+(last && !fallbackMode?' · lần cuối '+localTime(last):'')+(error && !fallbackMode?' '+error:'');
  if(state.textContent!==detail)state.textContent=detail;
  byId('flow-scope').textContent=fallbackMode
    ?('Ước tính phiên '+dateLabel+' · (giá đóng − giá đóng trước) × khối lượng phiên. Không phải luồng lệnh từng giao dịch.')
    :(money?'Alpaca '+venue.toUpperCase()+' · giá trị USD ước tính theo chiều.':'Finnhub IEX · chênh lệch số nhịp giá tăng/giảm nhận được.')+' Bắt đầu '+localTime(started)+'.';
  const list=byId('flow-rank');
  const key=JSON.stringify([rows.map(r=>[r.symbol,r.net,r.count,r.buy,r.sell]),selected,open,connected]);
  if(list.dataset.key!==key) {
    list.dataset.key=key;
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.stock;
    list.innerHTML=rows.length ? rows.map(r=>
      '<button type="button" class="flow-row" data-stock="'+r.symbol+'" aria-pressed="'+(r.symbol===selected)+'"><strong>'+r.symbol+'</strong><span class="flow-track"><i class="flow-bar'+(r.net<0?' sell':'')+'" style="--flow:'+Math.abs(r.net)/max*50+'%"></i></span><strong>'+delta(r.net)+'</strong></button>').join('') :
      '<p>'+(open?'Chưa có số liệu trong cửa sổ đã chọn.':'Chưa lấy được ước tính phiên gần nhất từ CNBC. Bấm Theo dõi để thử lại; bảng giao dịch từng lệnh chạy khi phiên chính mở.')+'</p>';
    if (focused) Array.from(list.querySelectorAll('[data-stock]')).find(button=>button.dataset.stock===focused)?.focus({preventScroll:true});
  }
  const row=rows.find(r=>r.symbol===selected);
  byId('flow-detail').hidden=!row;
  if(row) {
    byId('flow-detail-title').textContent=row.symbol+' · '+delta(row.net);
    byId('flow-detail-summary').textContent=fallbackMode?('Biến động giá × khối lượng: '+delta(row.net)+' · khối lượng '+plain.format(row.count)+'.'):('Mua '+display(row.buy)+' · Bán '+display(row.sell)+' · Chưa phân loại '+display(row.neutral)+' · '+plain.format(row.count)+(money?' giao dịch.':' nhịp giá.'));
    byId('flow-detail-link').innerHTML='<a href="/stock.html?symbol='+encodeURIComponent(row.symbol)+'">Mở trang '+row.symbol+' ↗</a>';
    trend(row);
  }
}
byId('flow-rank').onclick=event=>{const row=event.target.closest('[data-stock]');if(!row)return;selected=row.dataset.stock;render();byId('flow-rank').querySelector('[aria-pressed=true]')?.focus();};
byId('flow-window').onchange=render;
let preferred=false;
function start(event) {
  event?.preventDefault();
  const field=byId('flow-symbols'), list=symbolList(field.value);
  if(!list.length||list.length>24||list.some(s=>!/^[A-Z]{1,6}([.][A-Z])?$/.test(s))) {
    field.setCustomValidity('Nhập từ 1 đến 24 mã cổ phiếu Mỹ hợp lệ.');
    field.reportValidity();
    return;
  }
  symbols=list;
  error='';
  if(event)history.replaceState(null,'','?symbols='+encodeURIComponent(symbols.join(',')));
  connect(preferred);
  loadSessionFallback().then(render);
  render();
}
byId('flow-symbols').oninput=event=>event.target.setCustomValidity('');
byId('flow-config').onsubmit=start;
try {const {data}=await readJson('/api/research/stock-flow/status');preferred=Boolean(data.configured);venue=data.venue;} catch{}
if(!symbolList(byId('flow-symbols').value).every(s=>/^[A-Z]{1,6}([.][A-Z])?$/.test(s))||symbolList(byId('flow-symbols').value).length>24)byId('flow-symbols').value=initial;
start();
setInterval(render,1000);
window.addEventListener('pagehide',()=>{generation++;close();});
window.addEventListener('pageshow',event=>{if(event.persisted)start();});
