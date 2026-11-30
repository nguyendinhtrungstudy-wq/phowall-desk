import {dayMs,isoDay} from './research-data.js';

const newYorkDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const newYorkHour = new Intl.DateTimeFormat('en-GB', {timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'});
// Published NYSE calendar. A missing close on an unlisted closure suppresses the signal.
const holidays = new Set([
  '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24',
  '2028-01-17','2028-02-21','2028-04-14','2028-05-29','2028-06-19','2028-07-04','2028-09-04','2028-11-23','2028-12-25',
]);
const earlyCloses = new Set(['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
function isSession(date) {
  const day = new Date(date).getUTCDay();
  return day > 0 && day < 6 && !holidays.has(date);
}
export function equitySessionClose(date) {
  return isSession(date) ? (earlyCloses.has(date) ? '13:00' : '16:00') : '';
}
export function latestSession(now = new Date()) {
  const today = newYorkDate.format(now);
  const closeHour = earlyCloses.has(today) ? 13 : 16;
  if (isSession(today) && Number(newYorkHour.format(now)) >= closeHour) return {today,expected:today};
  let cursor = Date.parse(today);
  do { cursor -= dayMs; } while (!isSession(isoDay(cursor)));
  return {today,expected:isoDay(cursor)};
}

export function dailySignal(bars,quote,now = new Date()) {
  if (!['STOCK','EQUITY','ETF','ADR'].includes(quote?.type?.toUpperCase())) return {message:'Khuyến nghị theo phiên dành cho cổ phiếu và ETF Mỹ.'};
  const {today,expected} = latestSession(now);
  const closes = new Map();
  for (const bar of bars) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(bar.d) && bar.d <= expected && bar.d < today &&
        isSession(bar.d) && Number.isFinite(bar.c) && bar.c > 0) closes.set(bar.d,bar.c);
  }
  // Today's merged candle can be cached intraday. Only accept the regular-session
  // last with explicit post-market confirmation; do not use the extended-hours price.
  if (expected === quote.time?.slice(0,10) && ['POST_MKT','CLOSED','POST'].includes(quote.mktStatus) &&
      Number.isFinite(quote.last) && quote.last > 0) closes.set(expected,quote.last);
  const dates = [...closes.keys()].sort().slice(-50);
  const asOf = dates.at(-1);
  if (asOf !== expected) return {asOf,expected,message:'Đang chờ giá đóng cửa của phiên mới nhất.'};
  if (dates.length < 50) return {asOf,message:'Cần ít nhất 50 phiên có giá đóng cửa để tính khuyến nghị.'};
  const prices = dates.map(date => closes.get(date));
  const last = prices.at(-1);
  const average = length => prices.slice(-length).reduce((sum,price) => sum + price,0) / length;
  const sma20 = average(20), sma50 = average(50), past = prices.at(-21);
  const compare = (a,b) => Math.abs(a-b) < Math.max(a,b) * 1e-10 ? 0 : Math.sign(a-b);
  const votes = [compare(last,sma50), compare(sma20,sma50), compare(last,past)];
  const tone = votes.every(v => v === 1) ? 'buy' : votes.every(v => v === -1) ? 'caution' : 'watch';
  return {asOf,tone,last,sma20,sma50,momentum:100*(last/past-1),votes};
}
