PW.init('heatmap');

const marketSources = {'tv-sp':'SPX500','tv-nq':'NASDAQ100','tv-all':'AllUSA'};
const tabs = PW.$$('#hm-tabs button');
const selected = new URLSearchParams(location.search).get('market');
let active = Object.hasOwn(marketSources,selected) ? selected : 'tv-sp';

function draw() {
  for (const button of tabs) {
    const pressed = button.dataset.t === active;
    button.classList.toggle('active',pressed);
    button.setAttribute('aria-pressed',String(pressed));
  }
  PW.tv('hm-tv','stock-heatmap',{
    dataSource:marketSources[active],grouping:'sector',blockSize:'market_cap_basic',
    blockColor:'change',hasTopBar:true,isZoomEnabled:true,hasSymbolTooltip:true,
  });
}
for (const button of tabs) {
  button.addEventListener('click',() => {
    if (active === button.dataset.t) return;
    active=button.dataset.t;
    const url=new URL(location.href);
    url.searchParams.set('market',active);
    history.replaceState(null,'',url);
    draw();
  });
}
PW.rerender = draw;
draw();
