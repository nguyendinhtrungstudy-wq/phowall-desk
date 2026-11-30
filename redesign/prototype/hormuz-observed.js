import {byId,localTime,readJson,dayMs} from './research-data.js';
try {
  const {data} = await readJson('/api/research/hormuz-observations');
  const {date,total,tankers} = data.rows[0];
  const days = Math.floor((Date.now()-Date.parse(date))/dayMs);
  byId('ship-data').textContent = localTime(date)+' (UTC) · '+total+' lượt tàu thương mại · '+tankers+' lượt tàu chở dầu hoặc chất lỏng.';
  if (days > 10) byId('ship-data').textContent += ' Kỳ quan sát đã cách hiện tại '+days+' ngày.';
} catch {
  byId('ship-data').textContent = 'Chưa tải được số lượt tàu từ IMF PortWatch.';
}
