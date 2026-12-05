// Publish only the publisher's short public description. Never read articleBody.
const previewPublishers = new Map([
  ['www.cnbc.com',/^\/20\d{2}\/\d{2}\/\d{2}\/[a-z0-9-]+\.html$/i],
  ['www.marketwatch.com',/^\/story\/[a-z0-9-]+$/i],
  ['seekingalpha.com',/^\/(?:news|article)\/\d+-[a-z0-9-]+$/i],
]);
const previewCache = new Map();

function publicDescription(html) {
  for (const field of ['og:description','description','twitter:description']) {
    for (const [,markup] of html.matchAll(/<meta\s+([^>]+)>/gi)) {
      const attributes = Object.fromEntries([...markup.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([,key,double,single])=>[key.toLowerCase(),double??single]));
      if ((attributes.property || attributes.name)?.toLowerCase() !== field) continue;
      const preview = eiaPlain(attributes.content || '');
      if (preview.length >= 60 && preview.length <= 450 &&
          !/enable javascript|access denied|sign in|verify your identity|subscribe to (?:continue|read)|captcha/i.test(preview)) return preview;
    }
  }
  return '';
}

async function newsPreview(url,env) {
  const english = url.searchParams.get('lang') === 'en';
  let target;
  try {
    target = new URL(url.searchParams.get('url'));
    if (target.protocol!=='https:' || target.username || target.password || target.port ||
        !previewPublishers.get(target.hostname)?.test(target.pathname) || target.pathname.length>420) throw Error();
  } catch {return jsonError('Nguồn chưa có phần giới thiệu công khai để đọc.',400);}
  target.search='';target.hash='';
  const key=target.href,now=Date.now(),cacheKey=english ? key+'#en' : key;
  const hit=previewCache.get(cacheKey);
  if (hit?.until>now) return researchJson(hit.data);
  try {
    const response=await fetch(key,{redirect:'manual',headers:{Accept:'text/html'},signal:AbortSignal.timeout(6000)});
    if(!response.ok) {await response.body?.cancel();return researchJson({description:''});}
    const stream=response.body?.getReader();
    if(!stream)return researchJson({description:''});
    const decoder=new TextDecoder();
    let head='',size=0;
    try {
      while (size<196608 && !/<\/head\s*>/i.test(head)) {
        const chunk=await stream.read();
        if(chunk.done)break;
        size+=chunk.value.byteLength;
        head+=decoder.decode(chunk.value,{stream:true});
      }
    } finally {await stream.cancel().catch(()=>{});}
    const text=publicDescription(head.split(/<\/head\s*>/i)[0]);
    let description='';
    if (text) {
      if (english) description=text;
      else {
        try { description=(await vietnameseTexts([text],env))[0] || text; }
        catch { description=text; }
      }
    }
    const data={description};
    if(previewCache.size>=500)previewCache.delete(previewCache.keys().next().value);
    previewCache.set(cacheKey,{data,until:now+3600000});
    return researchJson(data);
  } catch {return researchJson({description:''});}
}
