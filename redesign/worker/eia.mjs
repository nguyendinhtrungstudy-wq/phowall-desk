const eiaBase = 'https://www.eia.gov';
const eiaIdPattern = /^[1-9]\d{0,6}$/;

function eiaPlain(markup) {
  const entities = {
    amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ', ndash:'–', mdash:'—',
    lsquo:'‘',rsquo:'’',ldquo:'“',rdquo:'”',hellip:'…',percnt:'%',deg:'°',
  };
  return markup.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]*>/g,' ')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi,(entity,key) => {
      if (key[0] !== '#') return entities[key.toLowerCase()] ?? entity;
      const point = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2),16) : Number(key.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    }).replace(/\s+/g,' ').replace(/\s+([,.?!;:%)])/g,'$1').trim();
}

async function eiaFetch(path,accept) {
  const response = await fetch(eiaBase + path,{
    redirect:'manual', headers:{Accept:accept},signal:AbortSignal.timeout(14000),
  });
  if (!response.ok) throw new Error('EIA HTTP ' + response.status);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 2000000) throw new Error('EIA response too large');
  try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

async function eiaStories(limit = 12) {
  const rss = await eiaFetch('/rss/todayinenergy.xml','application/rss+xml, text/xml');
  const count = Math.max(0,Math.min(50,Math.floor(Number(limit) || 0)));
  const candidates = new Map();
  for (const [,item] of rss.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const field = tag => eiaPlain(item.match(new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>','i'))?.[1] || '');
    const url = field('link').match(/^https?:\/\/www\.eia\.gov\/todayinenergy\/detail\.php\?id=([1-9]\d{0,6})$/i);
    const title = field('title'), timestamp = Date.parse(field('pubDate'));
    if (!url || !title || !Number.isFinite(timestamp)) continue;
    const stories = candidates.get(url[1]) || [];
    if (!stories.some(story => story.title === title)) {
      stories.push({title,summary:field('description'),link:eiaBase + '/todayinenergy/detail.php?id=' + url[1],
        published:new Date(timestamp).toISOString(),source:'EIA'});
    }
    candidates.set(url[1],stories);
  }
  // Occasionally the RSS feed assigns one article ID to two distinct headlines.
  const selected = await Promise.all([...candidates.entries()].slice(0,count).map(async ([id,stories]) => {
    if (stories.length === 1) return stories[0];
    try {
      const article = await eiaArticle(id);
      const title = eiaPlain(article.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '').toLowerCase();
      return stories.find(story => story.title.toLowerCase() === title);
    } catch { return undefined; }
  }));
  return selected.filter(Boolean).sort((a,b) => b.published.localeCompare(a.published));
}

async function eiaArticle(id) {
  if (!eiaIdPattern.test(String(id))) throw new Error('Invalid EIA article ID');
  const html = await eiaFetch('/todayinenergy/detail.php?id=' + id,'text/html');
  const start = /<div\b[^>]*class=["']tie-article["'][^>]*>/i.exec(html);
  if (!start) throw new Error('EIA article missing');
  const content = html.slice(start.index + start[0].length);
  const end = content.search(/<div\b[^>]*class=["'](?:do-not-print|tie-archive-section)["']|<\/section\s*>/i);
  if (end < 0) throw new Error('Unexpected EIA article format');
  return content.slice(0,end);
}

async function eiaText(id) {
  const article = (await eiaArticle(id))
    .replace(/<!--[\s\S]*?-->/g,'')
    .replace(/<(script|style|figure|table|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .replace(/<div\b[^>]*class=["'](?:source|caption|image-credit)["'][^>]*>[\s\S]*?<\/div>/gi,'')
    .replace(/<img\b[^>]*>/gi,'');
  if (/(?:reprinted (?:with|by) permission|all rights reserved)/i.test(eiaPlain(article))) {
    throw new Error('EIA third-party text');
  }
  const paragraphs = [];
  for (const match of article.matchAll(/<(p|li|h[2-4])\b[^>]*>((?:(?!<(?:p|li|h[2-4])\b)[\s\S])*?)(?:<\/\1>|(?=<(?:p|li|h[2-4])\b|$))/gi)) {
    const paragraph = eiaPlain(match[2]);
    if (/^(?:principal contributor|tags?:|related articles?|related content)/i.test(paragraph)) break;
    if (paragraph && !/^(?:data source|source|image credit|photo credit|click to enlarge|download data)\b/i.test(paragraph)) {
      paragraphs.push(paragraph);
    }
  }
  if (!paragraphs.length) throw new Error('EIA body unavailable');
  return paragraphs;
}
