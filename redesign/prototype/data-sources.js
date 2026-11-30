import {byId,localTime} from './research-data.js';
Desk.mount();

const priceSymbols = [['.SPX','S&P 500'],['US10Y','US 10Y'],['.DXY','DXY'],['FUT:ES','ES'],['FUT:NQ','NQ'],['@CL.1','WTI'],['@GC.1','Vàng']];
const date = time => time ? localTime(time) : 'nguồn chưa ghi thời điểm';
function makeStatus(headers) {
  const value = headers.get('X-PW-Fresh');
  if (headers.get('X-PW-Stale') === '1') return '· bản lưu cũ do nguồn gián đoạn';
  return {'closed':'· phiên đã đóng cửa','delayed':'· có độ trễ','eod':'· cuối ngày','daily':'· theo ngày','weekly':'· theo tuần'}[value] || '';
}

async function request(id,path,render) {
  const element = byId(id);
  element.textContent = 'Đang kiểm tra…';
  try {
    const response = await fetch(path,{signal:AbortSignal.timeout(30000)});
    if(response.status===202) {element.textContent = 'Nguồn đang chuẩn bị dữ liệu.';return;}
    if(!response.ok) throw Error();
    await render(await response.json(),response.headers,element);
  } catch {element.textContent = 'Nguồn hiện chưa trả dữ liệu.';}
}

async function check() {
  const button = byId('source-refresh');
  button.disabled = true;
  await Promise.allSettled([
    request('data-stock','/api/research/equity-feed/status',(data,_h,el)=>{
      el.textContent = !data.enabled ? 'Nguồn IEX chưa được bật.' : data.session === false
        ? 'Phiên chính đã đóng cửa. Giá hiển thị theo phiên gần nhất.'
        : data.trade ? 'Giao dịch '+data.trade.symbol+' gần nhất · '+localTime(data.trade.time)
        : 'Luồng chưa xác nhận giao dịch mới ở các mã kiểm tra.';
    }),
    request('data-crypto','/api/research/crypto/last?symbol=BTC-USD',async (btc,_header,el)=>{
      try {
        const response = await fetch('/api/research/crypto/last?symbol=ETH-USD',{signal:AbortSignal.timeout(10000)});
        if (!response.ok) throw Error();
        const eth = await response.json();
        el.textContent = 'BTC · '+date(btc.time)+' | ETH · '+date(eth.time);
      } catch {el.textContent='BTC · '+date(btc.time)+' | ETH chưa xác minh được.';}
    }),
    request('data-cnbc','/api/quotes?symbols='+encodeURIComponent(priceSymbols.map(([symbol])=>symbol).join(',')),(quotes,_headers,el)=>{
      el.replaceChildren(...priceSymbols.map(([symbol,label])=>{
        const quote = quotes[symbol];
        const li = document.createElement('li');
        li.textContent = label + ' · ' + (quote ? date(quote.time) + (String(quote.realTime)==='false' ? ' · nguồn đánh dấu trễ' : '') : 'chưa có báo giá');
        return li;
      }));
    }),
    request('data-flow','/api/research/stock-flow/status',(status,_h,el)=>{el.textContent=status.configured?'Alpaca '+status.venue.toUpperCase()+' đã cấu hình cho giao dịch.':'Dòng tiền USD đang chờ luồng Alpaca có khối lượng. Hiện dùng số nhịp IEX.';}),
    request('data-options','/api/research/options/status',(status,_h,el)=>{el.textContent=status.configured?'Luồng OPRA (Massive, tùy chọn trả phí) đã cấu hình, xác minh khi mở băng giao dịch.':'Options Flow chính dùng bộ quét chuỗi Nasdaq/Yahoo (trễ ~15 phút). Băng giao dịch từng lệnh OPRA là tính năng trả phí tùy chọn, chưa bật.';}),
    request('data-screener','/api/screener/all',(_data,h,el)=>{el.textContent='Bộ lọc · '+date(h.get('X-PW-Data-Time'))+' '+makeStatus(h);}),
    request('data-internals','/api/internals',(_data,h,el)=>{el.textContent='Độ rộng · '+date(h.get('X-PW-Data-Time'))+' '+makeStatus(h);}),
    request('data-oil','/api/research/oil',(data,_h,el)=>{el.textContent='Giá dầu gần nhất · '+date(data.rows.at(-1)?.date);}),
    request('data-ships','/api/research/hormuz-observations',(data,_h,el)=>{el.textContent='Số lượt tàu gần nhất · '+date(data.rows[0]?.date);}),
    request('data-macro','/api/research/macro',(data,_h,el)=>{el.textContent='Lợi suất 10Y · '+date(data.rate?.date)+' | NFCI · '+date(data.nfci?.date);}),
    request('data-filings','/api/research/filings?symbol=NVDA',(data,_h,el)=>{el.textContent='Kỳ công bố NVDA · '+date(data.rows[0]?.published || data.rows[0]?.filed)+' · '+data.source;}),
    request('data-news','/api/news?feed=top&limit=1',(data,_h,el)=>{el.textContent='Giờ đăng tin đầu bảng · '+date(data[0]?.published);}),
  ]);
  button.disabled = false;
}
byId('source-refresh').onclick = check;
check();
