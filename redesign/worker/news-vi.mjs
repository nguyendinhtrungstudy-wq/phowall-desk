const localizedStrings = new Map();
const ongoingTranslations = new Map();
const lastGoodNews = new Map();
let diskSaveTimer = null;
let diskReady = null;

function newsCachePath(name) {
  try {
    const path = (process.cwd && process.cwd()) || '.';
    return path.endsWith('/redesign') ? path + '/../data/' + name : path + '/data/' + name;
  } catch { return 'data/' + name; }
}

async function loadVietnameseDisk() {
  if (diskReady) return diskReady;
  diskReady = (async () => {
    try {
      const {readFile} = await import('node:fs/promises');
      for (const name of ['news-vi-node-cache.json','news-vi-cache.json']) {
        try {
          const data = JSON.parse(await readFile(newsCachePath(name),'utf8'));
          const items = data && data.items;
          if (!items || typeof items !== 'object') continue;
          for (const [key, rec] of Object.entries(items)) {
            if (typeof rec === 'string' && rec.trim()) {
              if (!localizedStrings.has(key)) localizedStrings.set(key, rec);
            } else if (rec && typeof rec.src === 'string' && typeof rec.vi === 'string' && rec.vi.trim()) {
              if (!localizedStrings.has(rec.src)) localizedStrings.set(rec.src, rec.vi);
            }
          }
        } catch {}
      }
    } catch {}
  })();
  return diskReady;
}

async function saveVietnameseDisk() {
  try {
    const {mkdir, writeFile, rename} = await import('node:fs/promises');
    const file = newsCachePath('news-vi-node-cache.json');
    const dir = file.replace(/\/[^/]+$/, '');
    await mkdir(dir, {recursive: true});
    const items = Object.fromEntries(localizedStrings);
    const tmp = file + '.tmp';
    await writeFile(tmp, JSON.stringify({v:1,items}));
    await rename(tmp, file);
  } catch {}
}

function cacheVietnamese(original,translation) {
  localizedStrings.set(original,translation);
  if (localizedStrings.size > 3000) localizedStrings.delete(localizedStrings.keys().next().value);
  if (diskSaveTimer) return;
  diskSaveTimer = setTimeout(() => { diskSaveTimer = null; void saveVietnameseDisk(); }, 2000);
}

void loadVietnameseDisk();

async function translateGroup(group,env) {
  const body = JSON.stringify(group);
  const signature = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body))),n => n.toString(16).padStart(2,'0')).join('');
  const key = 'https://translation-cache.invalid/v1/vi/' + signature;
  const cache = globalThis.caches?.default;
  const saved = cache && await cache.match(key).catch(() => null);
  if (saved) return saved.json();
  if (ongoingTranslations.has(key)) return ongoingTranslations.get(key);
  const job = (async () => {
    const official = env?.GOOGLE_TRANSLATION_API_KEY;
    const url = official ? 'https://translation.googleapis.com/language/translate/v2' : 'https://translate.wmcloud.org/api/translate';
    const headers = {'Content-Type':'application/json',Accept:'application/json'};
    if (official) headers['X-Goog-Api-Key'] = official;
    const response = await fetch(url, {method:'POST',headers,redirect:'manual',signal:AbortSignal.timeout(32000),
      body:JSON.stringify(official ? {q:group,source:'en',target:'vi',format:'text'} :
        {content:body,source_language:'en',target_language:'vi',format:'json'})});
    if (!response.ok) throw new Error('Translation HTTP '+response.status);
    const answer = await response.json();
    const values = official ? answer.data.translations.map(row => eiaPlain(row.translatedText)) : JSON.parse(answer.translation);
    if (!Array.isArray(values) || values.length !== group.length || values.some(text => typeof text !== 'string' || !text.trim())) throw new Error('Invalid translation');
    if (cache) await cache.put(key,Response.json(values,{headers:{'Cache-Control':'public,max-age=604800'}})).catch(() => {});
    return values;
  })();
  ongoingTranslations.set(key,job);
  try {return await job;} finally {ongoingTranslations.delete(key);}
}

async function vietnameseTexts(strings,env) {
  await loadVietnameseDisk();
  // Split long paragraphs at sentence boundaries so the model sees complete sentences.
  const segmenter = Intl.Segmenter && new Intl.Segmenter('en',{granularity:'sentence'});
  const parts = strings.map(text => (segmenter ? [...segmenter.segment(text)].map(item => item.segment) : text.split(/(?<=[.!?])\s+/)).map(part => part.trim()).filter(Boolean));
  const translations = new Map();
  const unique = [...new Set(parts.flat())];
  const missing = unique.filter(text => {
    if (!localizedStrings.has(text)) return true;
    translations.set(text,localizedStrings.get(text));
    return false;
  });
  const groups = [];
  let size = 0, group = [];
  for (const text of missing) {
    if (group.length && (size + text.length > 3200 || group.length >= 36)) {groups.push(group);group=[];size=0;}
    group.push(text);
    size += text.length;
  }
  if (group.length) groups.push(group);
  for (let i=0;i<groups.length;i+=3) {
    await Promise.all(groups.slice(i,i+3).map(async batch => {
      try {
        const translated = await translateGroup(batch,env);
        batch.forEach((text,j) => {
          translations.set(text,translated[j]);
          cacheVietnamese(text,translated[j]);
        });
      } catch (err) {
        console.warn('Vietnamese newsroom translate', String(err && err.message || err).slice(0,100));
        // Last-good cache, then the original English — never fail the whole feed for a translator outage.
        batch.forEach(text => translations.set(text, localizedStrings.get(text) || text));
      }
    }));
  }
  return parts.map(chunks => chunks.map(text => translations.get(text) || text).join(' '));
}

async function newsVietnamese(url,env) {
  // ?lang=en (sent by the English UI): return the publisher's original English text, no machine translation.
  const english = url.searchParams.get('lang') === 'en';
  try {
    if (url.pathname === '/api/article/eia') {
      const id = url.searchParams.get('id') || '';
      if (!eiaIdPattern.test(id)) return jsonError('Mã bài không hợp lệ.',400);
      const paragraphs = await eiaText(id);
      if (english) return researchJson({paragraphs});
      try { return researchJson({paragraphs:await vietnameseTexts(paragraphs,env)}); }
      catch { return researchJson({paragraphs}); }
    }
    if (url.pathname === '/api/article/official') {
      const link = officialNewsLink(url.searchParams.get('url'));
      if (!link) return jsonError('Chưa có bản toàn văn cho nguồn này.',400);
      const article = await officialArticle(link);
      if (english) return researchJson({source:article.source,paragraphs:article.paragraphs});
      try { return researchJson({source:article.source,paragraphs:await vietnameseTexts(article.paragraphs,env)}); }
      catch { return researchJson({source:article.source,paragraphs:article.paragraphs}); }
    }
    const feed = url.searchParams.get('feed') || 'all';
    const symbol = url.searchParams.get('symbol');
    if (symbol && !/^[a-zA-Z0-9.^:=@-]{1,24}$/.test(symbol)) return jsonError('Mã chứng khoán không hợp lệ.',400);
    const limit = Math.max(1,Math.min(30,Number(url.searchParams.get('limit'))||12));
    const offset = Math.max(0,Math.min(110,Math.floor(Number(url.searchParams.get('offset'))||0)));
    let stories;
    const requested = limit+offset;
    if (feed === 'eia' && !symbol) stories = await eiaStories(requested);
    else if (feed === 'public' && !symbol) {
      const feeds = await Promise.allSettled([officialNewsStories(requested),eiaStories(requested)]);
      stories = feeds.flatMap(result => result.status === 'fulfilled' ? result.value : []);
      if (!stories.length) return jsonError('Chưa lấy được bản tin từ các cơ quan công bố.',503);
      stories.sort((a,b) => Date.parse(b.published)-Date.parse(a.published));
    } else {
      const query = new URLSearchParams(symbol ? {symbol} : {feed});
      query.set('limit',String(Math.min(120,requested)));
      const response = await readData(new URL(source+'/api/news?'+query),'GET');
      if (!response.ok || response.status === 202) return response;
      stories = await response.json();
    }
    const rows = stories.filter(row => row.title && /^https?:\/\//i.test(row.link)).slice(offset,offset+limit);
    if (english) {
      return Response.json(rows.map(row => ({...row,title:eiaPlain(row.title),summary:eiaPlain(row.summary || ''),fullText:Boolean(officialNewsLink(row.link))})),{headers:{...robotHeader,'Cache-Control':'private,no-cache','X-PW-Source':'RSS','X-PW-Fresh':'news','Content-Language':'en'}});
    }
    const strings = rows.flatMap(row => [eiaPlain(row.title),eiaPlain(row.summary || '')]);
    await loadVietnameseDisk();
    let translated;
    try { translated = await vietnameseTexts(strings,env); }
    catch (err) {
      console.warn('Vietnamese newsroom',url.pathname,String(err && err.message || err).slice(0,100));
      translated = strings.map(text => localizedStrings.get(text) || text);
    }
    const payload = rows.map((row,i) => ({...row,title:translated[i*2] || eiaPlain(row.title),summary:translated[i*2+1] || eiaPlain(row.summary || ''),fullText:Boolean(officialNewsLink(row.link))}));
    const headers = {...robotHeader,'Cache-Control':'private,no-cache','X-PW-Source':'RSS','X-PW-Fresh':'news','Content-Language':'vi'};
    lastGoodNews.set(url.pathname + url.search, payload);
    if (lastGoodNews.size > 80) lastGoodNews.delete(lastGoodNews.keys().next().value);
    return Response.json(payload,{headers});
  } catch(err) {
    console.warn('Vietnamese newsroom',url.pathname,String(err && err.message || err).slice(0,100));
    const cached = lastGoodNews.get(url.pathname + url.search);
    if (cached) return Response.json(cached,{headers:{...robotHeader,'Cache-Control':'private,no-cache','X-PW-Source':'RSS','X-PW-Fresh':'news','Content-Language':'vi'}});
    return jsonError('Tạm thời chưa tải được bản tiếng Việt. Vui lòng thử lại.',503);
  }
}
