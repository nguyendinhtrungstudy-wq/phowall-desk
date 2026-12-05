PW.init('more');
const feeds = [['all', 'Tất cả'], ['public','Toàn văn từ nguồn chính thức'], ['top', 'Tin chính CNBC'], ['eia','Năng lượng EIA'], ['markets', 'Thị trường'], ['investing', 'Đầu tư'], ['economy', 'Kinh tế'], ['tech', 'Công nghệ'], ['marketwatch', 'MarketWatch'], ['seekingalpha', 'Seeking Alpha']];
let cur = new URLSearchParams(location.search).get('feed') || 'all';
const $ = PW.$;
$('#nw-tabs').innerHTML = feeds.map(([k, l]) => `<button class="pw-tab" data-k="${k}">${l}</button>`).join('');
let run = 0, displayed = 0;
async function load(more = false) {
  const request = ++run;
  const offset = more ? displayed : 0;
  const moreButton = $('#nw-more');
  moreButton.disabled = true;
  if (!more) {moreButton.hidden=true;$('#nw-list').textContent='Đang tải bản tin tiếng Việt…';}

  PW.$$('.pw-tab').forEach((b) => b.classList.toggle('active', b.dataset.k === cur));
  try {
    const it = await PW.api('/api/news?feed=' + cur + '&limit=12&offset='+offset);
    if (request !== run) return;
    const html = it.map((i) => `<a href="${PW.esc(PW.articleLink(i))}"><div class="th no-img" ${i.image ? `style="background-image:url('${PW.esc(i.image)}')"` : `data-og="${PW.esc(i.link)}"`}>${i.image ? '' : PW.esc((i.source || '?')[0])}</div><div><h3>${PW.esc(i.title)}</h3><p>${PW.esc(i.summary)}</p><div class="mt">${PW.esc(i.source)} · ${PW.ago(i.published)}${i.fullText ? ' · Toàn văn tiếng Việt' : i.summary ? ' · Trích đoạn tiếng Việt' : ' · Chỉ có tiêu đề'}</div></div></a>`).join('');
    if (more) $('#nw-list').insertAdjacentHTML('beforeend',html);
    else $('#nw-list').innerHTML=html || '<p>Chưa có tin cho mục này.</p>';
    displayed = offset+it.length;
    moreButton.hidden = it.length !== 12 || displayed >= 120;
    moreButton.disabled = false;
    moreButton.textContent = 'Xem thêm';
    PW.fillImages(document.getElementById('nw-list'));
  } catch (e) { if (request !== run) return; moreButton.disabled=false; if(more){moreButton.textContent='Thử tải thêm';return;} $('#nw-list').innerHTML = `<div class="pw-err">${PW.esc(e.message)}</div>`; }
}
document.addEventListener('click', (e) => { const b = e.target.closest('.pw-tab'); if (b) { cur = b.dataset.k; history.replaceState(null, '', '?feed=' + cur); load(); } });
$('#nw-more').onclick=()=>load(true);
I18N.onChange(() => load());
load(); setInterval(()=>{if(!document.hidden && displayed <= 12)load();},120000);
