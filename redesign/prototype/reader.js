import {analysisContext} from './analysis-context.js';

Desk.mount();
const field = name => document.getElementById(name);
const entry = new URLSearchParams(location.hash.slice(1));
const title = entry.get('t'), sourceName = entry.get('s');
let original;
try {
  const url = new URL(entry.get('u'));
  if (['http:','https:'].includes(url.protocol) && !url.username && !url.password && !url.port) original = url;
} catch {}
const officialPatterns = {
  'www.eia.gov': /^\/todayinenergy\/detail\.php$/,
  'www.bea.gov': /^\/news\/20\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/,
  'www.federalreserve.gov': /^\/newsevents\/pressreleases\/monetary20\d{6}[a-z][0-9]?\.htm$/,
  'www.bls.gov': /^\/news\.release\/archives\/(?:cpi|empsit)_\d{8}\.htm$/,
};
const official = original && Object.hasOwn(officialPatterns,original.hostname) && officialPatterns[original.hostname].test(original.pathname);
field('article-title').textContent = title || 'Chưa tìm thấy bài viết';
document.title = (title || 'Trình đọc')+' · Phố Wall Desk';
const published = new Date(entry.get('d') || '');
field('article-meta').textContent = [sourceName,Number.isNaN(+published) ? '' : published.toLocaleString(I18N.loc(),{timeZone:'Asia/Ho_Chi_Minh',dateStyle:'long',timeStyle:'short'})].filter(Boolean).join(' · ');
const summary = entry.get('b')?.trim();
const hasSummary = Boolean(summary && summary !== title?.trim());
field('reader-type').textContent = official ? 'BẢN DỊCH TOÀN VĂN' : hasSummary ? 'TRÍCH ĐOẠN TIẾNG VIỆT' : 'TIÊU ĐỀ TIẾNG VIỆT';
field('reader-intro').textContent = hasSummary ? summary : '';
if (original) {
  field('publisher').href = original.href;
  field('publisher').hidden = false;
}
function renderAnalysis(description, fromFullText = false) {
  const points = analysisContext(title || '',description,{official:fromFullText});
  if (!points.length) return;
  const section = field('desk-analysis');
  field('analysis-copy').replaceChildren(...points.map(text => {
    const node = document.createElement('p');
    node.textContent = text;
    return node;
  }));
  field('analysis-note').textContent = !description && !fromFullText
    ? 'Bối cảnh theo chủ đề của tiêu đề. Chờ thêm dữ kiện để phân tích sự kiện cụ thể.'
    : 'Phần giải thích theo chủ đề do ElevateGears biên soạn tự động.';
  section.hidden = false;
}

async function loadPreview() {
  if (!original || !title || !['www.cnbc.com','www.marketwatch.com','seekingalpha.com'].includes(original.hostname)) return;
  const body = field('article-body');
  body.textContent = 'Đang kiểm tra phần giới thiệu công khai từ nhà xuất bản…';
  try {
    const result = await fetch('/api/article/preview?url='+encodeURIComponent(original.href),{signal:AbortSignal.timeout(18000)});
    const data = result.ok && await result.json();
    if (data?.description && data.description.trim() !== title.trim()) {
      field('reader-intro').textContent = data.description;
      field('reader-type').textContent = 'TIN VÀ GÓC NHÌN';
      field('reader-credit').textContent = 'Phần giới thiệu công khai của nhà xuất bản được dịch sang tiếng Việt.';
      body.textContent = '';
      renderAnalysis(data.description);
      return;
    }
  } catch {}
  body.textContent = 'Nguồn hiện chỉ cung cấp tiêu đề.';
}

async function fullText() {
  const body = field('article-body');
  field('retry-body').hidden = true;
  body.textContent = 'Đang tải bản dịch nội dung…';
  try {
    const response = await fetch('/api/article/official?url='+encodeURIComponent(original.href),{signal:AbortSignal.timeout(80000)});
    if (!response.ok) throw Error();
    const data = await response.json();
    if (!data.paragraphs?.length) throw Error();
    body.replaceChildren(...data.paragraphs.map(text => {
      const paragraph = document.createElement('p');
      paragraph.textContent = text;
      return paragraph;
    }));
    field('reader-intro').textContent = '';
    renderAnalysis(data.paragraphs.slice(0,3).join(' '), true);
    field('reader-credit').textContent = 'Nguồn '+data.source+' · Bản dịch tự động của ElevateGears. Bảng dữ liệu và tài liệu đính kèm có tại nguồn công bố.';
  } catch {
    body.textContent = 'Chưa tải được bản dịch toàn văn. Bạn có thể thử lại.';
    field('retry-body').hidden = false;
  }
}
if (official) {
  field('retry-body').addEventListener('click',fullText);
  fullText();
} else {
  renderAnalysis(hasSummary ? summary : '');
  if (hasSummary) {
    field('reader-type').textContent = 'TIN VÀ GÓC NHÌN';
    field('reader-credit').textContent = 'Bản dịch phần nội dung nhà xuất bản cung cấp qua RSS.';
  } else {
    field('article-body').textContent = title ? 'Nguồn RSS của mục này chỉ cung cấp tiêu đề.' : 'Chọn một bài viết trong bảng tin để đọc.';
    loadPreview();
  }
  field('official-news-link').hidden = false;
}
