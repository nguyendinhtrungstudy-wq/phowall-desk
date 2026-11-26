PW.init('more');
const feeds = [['all', 'Tất cả'], ['top', 'Top (CNBC)'], ['markets', 'Thị trường'], ['investing', 'Đầu tư'], ['economy', 'Kinh tế'], ['tech', 'Công nghệ'], ['marketwatch', 'MarketWatch'], ['seekingalpha', 'Seeking Alpha']];
let cur = new URLSearchParams(location.search).get('feed') || 'all';
const $ = PW.$;
$('#nw-tabs').innerHTML = feeds.map(([k, l]) => `<button class="pw-tab" data-k="${k}">${l}</button>`).join('');
async function load() {
  PW.$$('.pw-tab').forEach((b) => b.classList.toggle('active', b.dataset.k === cur));
  try {
    const it = await PW.api('/api/news?feed=' + cur + '&limit=60');
    $('#nw-list').innerHTML = it.map((i) => `<a href="${PW.esc(i.link)}" target="_blank" rel="noopener"><div class="th no-img" ${i.image ? `style="background-image:url('${PW.esc(i.image)}')"` : `data-og="${PW.esc(i.link)}"`}>${i.image ? '' : PW.esc((i.source || '?')[0])}</div><div><h3>${PW.esc(i.title)}</h3><p>${PW.esc(i.summary)}</p><div class="mt">${PW.esc(i.source)} · ${PW.ago(i.published)}</div></div></a>`).join('');
    PW.fillImages(document.getElementById('nw-list'));
  } catch (e) { $('#nw-list').innerHTML = `<div class="pw-err">${PW.esc(e.message)}</div>`; }
}
document.addEventListener('click', (e) => { const b = e.target.closest('.pw-tab'); if (b) { cur = b.dataset.k; history.replaceState(null, '', '?feed=' + cur); load(); } });
load(); setInterval(load, 120000);
