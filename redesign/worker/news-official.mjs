const officialNewsFeeds = [
  { key:'bea', publisher:'BEA', url:'https://www.bea.gov/news/rss' },
  { key:'fed', publisher:'Federal Reserve', url:'https://www.federalreserve.gov/feeds/press_monetary.xml' },
  { key:'bls', publisher:'BLS', url:'https://www.bls.gov/feed/cpi.rss' },
  { key:'bls', publisher:'BLS', url:'https://www.bls.gov/feed/empsit.rss' },
];

function officialNewsLink(value) {
  try {
    const url = new URL(value);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    const {hostname,pathname} = url;
    let key = '';
    if (hostname === 'www.bea.gov' && /^\/news\/20\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(pathname)) key = 'bea';
    if (hostname === 'www.federalreserve.gov' && /^\/newsevents\/pressreleases\/monetary20\d{6}[a-z][0-9]?\.htm$/.test(pathname)) key = 'fed';
    if (hostname === 'www.bls.gov' && /^\/news\.release\/archives\/(?:cpi|empsit)_\d{8}\.htm$/.test(pathname)) key = 'bls';
    if (hostname === 'www.eia.gov' && pathname === '/todayinenergy/detail.php' && eiaIdPattern.test(url.searchParams.get('id') || '')) {
      return {key:'eia',url:'https://www.eia.gov'+pathname+'?id='+url.searchParams.get('id'),id:url.searchParams.get('id')};
    }
    return key ? {key,url:'https://'+hostname+pathname} : null;
  } catch { return null; }
}

async function fetchOfficialNews(url,accept) {
  const response = await fetch(url,{headers:{Accept:accept},redirect:'manual',signal:AbortSignal.timeout(11000)});
  if (!response.ok) throw new Error('Official news response '+response.status);
  const maximum = 2000000;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > maximum) throw new Error('Official release too large');
  return new TextDecoder().decode(bytes);
}

function officialFeedItems(xml,feed) {
  const stories = [];
  for (const [,kind,item] of xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const get = tag => eiaPlain(item.match(new RegExp('<'+tag+'\\b[^>]*>([\\s\\S]*?)</'+tag+'>','i'))?.[1] || '');
    const rawLink = kind.toLowerCase() === 'entry' ? item.match(/<link\b[^>]*href=["']([^"']+)/i)?.[1] : get('link');
    const link = officialNewsLink(rawLink);
    const title = get('title');
    const timestamp = Date.parse(get('pubDate') || get('published') || get('updated'));
    if (link?.key !== feed.key || !title || !Number.isFinite(timestamp)) continue;
    const desc = get('description') || get('summary') || get('content');
    stories.push({title,summary:desc === title ? '' : desc,link:link.url,published:new Date(timestamp).toISOString(),source:feed.publisher,image:null});
  }
  return stories;
}

async function officialNewsStories(count) {
  const sources = await Promise.allSettled(officialNewsFeeds.map(async feed => officialFeedItems(await fetchOfficialNews(feed.url,'application/rss+xml, application/atom+xml, text/xml'),feed)));
  const stories = sources.flatMap(item => item.status === 'fulfilled' ? item.value : []);
  return [...new Map(stories.map(story => [story.link,story])).values()]
    .sort((a,b) => b.published.localeCompare(a.published)).slice(0,count);
}

function officialNewsPlain(markup) {
  return eiaPlain(markup.replace(/&amp;nbsp;|&nbsp;|&#160;/g,' ').replace(/<br\s*\/?>/gi,' '));
}

function officialBodyContent(html,key) {
  if (key === 'fed') {
    const start = html.search(/<div\b[^>]*\bid=["']article["']/i);
    const end = html.search(/<div\b[^>]*\bid=["']lastUpdate["']/i);
    if (start >= 0 && end > start) {
      const body = html.slice(start,end);
      // Keep the board's narrative, plus linked PDF outside the article if provided.
      return body.slice(body.indexOf('</ul>')+5).replace(/<div[^>]*class=["'][^"']*panel-attachments[\s\S]*$/i,'');
    }
  }
  if (key === 'bea') {
    const start = html.search(/<div\b[^>]*\bclass=["'][^"']*\brelease-body\b/i);
    if (start >= 0) {
      const body = html.slice(start);
      const end = body.search(/<\/(?:article|section|main)>|<div\b[^>]*\bclass=["'][^"']*(?:release-page-title|footer|block-bea)[^"']*["']/i);
      if (end >= 0) return body.slice(0,end);
    }
  }
  if (key === 'bls') {
    const start = html.search(/<div\b[^>]*\bclass=["']normalnews["']/i);
    if (start >= 0) {
      // BLS uses preformatted blocks. The first carries payrolls, while CPI
      // continues in a second block after the first set of embedded tables.
      const blocks = [...html.slice(start).matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi)];
      return blocks.slice(0,1).map(block=>block[1]).join('\n\n') +
        (/\bCONSUMER PRICE INDEX -/i.test(blocks[0]?.[1] || '') ? '\n\n'+(blocks[1]?.[1] || '') : '');
    }
  }
  return '';
}
function officialBlsParagraphs(body) {
  const text = body.replace(/<[^>]*>/g,'').replace(/\r/g,'');
  const start = text.search(/^\s*(?:THE EMPLOYMENT SITUATION|CONSUMER PRICE INDEX)\s*-/im);
  return text.slice(start < 0 ? 0 : start).split(/\n[\t ]*\n/).map(officialNewsPlain)
    .filter(line => line && !/^[-_=\s]+$/.test(line));
}

async function officialArticle(link) {
  if (link.key === 'eia') return {paragraphs:await eiaText(link.id),source:'EIA'};
  const feed = officialNewsFeeds.find(item=>item.key===link.key);
  const html = await fetchOfficialNews(link.url,'text/html');
  const body = officialBodyContent(html,link.key).replace(/<!--[\s\S]*?-->/g,'')
    .replace(/<(script|style|figure|table|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .replace(/<ul[^>]*class=["'][^"']*shareDL[^"']*["'][\s\S]*?<\/ul>/gi,'');
  if (/(?:reprinted (?:with|by) permission|all rights reserved|©)/i.test(officialNewsPlain(body))) {
    throw new Error('Article may have third-party material');
  }
  const parts = link.key === 'bls' ? officialBlsParagraphs(body) : Array.from(
    body.matchAll(/<(p|h[2-5]|li)\b[^>]*>((?:(?!<(?:p|h[2-5]|li)\b)[\s\S])*?)(?:<\/\1>|(?=<(?:p|h[2-5]|li)\b|$))/gi),
    match => officialNewsPlain(match[2])
  ).filter(part=>part && !/^(For media inquiries|attachment \(pdf\)|share\s*$|page last (?:updated|modified))/i.test(part));
  if (!parts.length) throw new Error('Article content unavailable');
  // Release text can contain appendices; distinguish resource limits here.
  if (parts.join(' ').length > 45000) throw new Error('Release text exceeds translation budget');
  return {paragraphs:parts,source:feed.publisher};
}
