const svgNS='http://www.w3.org/2000/svg';
const format=new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2});
const project=([lon,lat])=>[Math.round((lon-29.3)*28.4),Math.round((39.15-lat)*34.4)];
const routes=[
  {key:'ceyhan',name:'Kirkuk → Ceyhan',color:'#d9adff',label:[290,40],points:[[44.38,35.47],[43.7,35.65],[42.85,36.13],[42.38,37.06],[41.2,37.13],[40.5,37.23],[38.82,37.36],[37.21,37.06],[36.22,36.89],[35.93,36.77]]},
  {key:'iran',name:'Dầu Iran',color:'#ffd27e',label:[592,170],points:[[50.32,29.24],[50.54,28.7],[51.36,28.04],[52.12,27.54],[53.6,26.75],[54.7,26.65],[55.55,26.67],[56.15,26.82]]},
  {key:'yanbu',name:'Đông–Tây → Yanbu',color:'#71edc8',label:[319,464],points:[[49.68,25.94],[48.85,25.3],[47.62,25.01],[46.36,24.93],[45,24.69],[43.4,24.44],[41.63,24.33],[40.38,24.28],[39.28,24.26],[38.34,24.08],[38.05,23.96]]},
  {key:'fujairah',name:'Habshan → Fujairah',color:'#75c9ff',label:[691,521],points:[[53.68,23.83],[54.2,24.03],[54.77,24.28],[55.26,24.48],[55.77,24.74],[56.05,25.03],[56.36,25.18]]},
  {key:'strait',name:'Eo Hormuz',color:'#ff9380',label:[852,368],points:[[48.75,29.16],[49.52,28.27],[50.65,27.43],[52.15,26.79],[53.54,26.34],[54.61,26.29],[55.58,26.51],[56.33,26.61],[56.79,26.38],[56.87,25.94],[57.47,25.61],[58.18,25.33],[59.11,25.04]]}
];
const cities=[['Kirkuk',44.38,35.47,7,-6],['Ceyhan',35.93,36.77,0,16],['Đảo Kharg',50.32,29.24,-7,-9],['Abqaiq',49.68,25.94,-8,-7],['Yanbu',38.05,23.96,-6,-8],['Habshan',53.68,23.83,-5,16],['Fujairah',56.36,25.18,8,12]];
const countries=[['THỔ NHĨ KỲ',39.4,38.28],['SÍP',33.2,35.08],['SYRIA',38.8,34.95],['IRAQ',43.4,32.6],['IRAN',54.8,33.55],['AI CẬP',31.5,26.65],['JORDAN',36.8,31.15],['KUWAIT',47.02,29.61],['Ả RẬP XÊ ÚT',42.55,27],['QATAR',50.63,25.45],['UAE',54.89,23.35],['OMAN',58.7,23.55]];
let mapNumber=0;
function node(type,attrs={},value) {
  const el=document.createElementNS(svgNS,type);
  for(const [key,val] of Object.entries(attrs)) el.setAttribute(key,val);
  if(value!=null) el.textContent=value;
  return el;
}
function line(points,closed=false) {
  return points.map((p,i)=>(i?'L':'M')+p.join(' ')).join('')+(closed?'Z':'');
}
function controls() {
  const commands=[
    ['plus','Phóng to','M12 5v14M5 12h14'],['minus','Thu nhỏ','M5 12h14'],
    ['reset','Đặt lại góc nhìn','M4.5 11a7.5 7.5 0 1 1 1.7 6.2M4.5 5v6h6'],
    ['expand','Toàn màn hình','M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5']
  ];
  return commands.map(([cmd,label,d])=>'<button type="button" data-cmd="'+cmd+'" title="'+label+'" aria-label="'+label+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+d+'"/></svg></button>').join('');
}

export function mountHormuzMap(container,onSelect) {
  container.classList.add('hm-map');
  const id='hm'+(++mapNumber);
  container.innerHTML='<div class="hm-stage"><svg class="hm-canvas" role="group" aria-label="Bản đồ các tuyến dầu, dùng phím mũi tên để di chuyển" tabindex="0"></svg><div class="hm-bar">'+controls()+'</div><span class="hm-credit">Tuyến minh họa · Nền Natural Earth</span></div><div class="hm-routes" role="group" aria-label="Chọn tuyến để chỉnh lưu lượng"></div>';
  const stage=container.querySelector('.hm-stage'), svg=container.querySelector('.hm-canvas');
  const bar=container.querySelector('.hm-bar'), list=container.querySelector('.hm-routes');
  const defs=node('defs'),grid=node('g',{class:'hm-grid'}),base=node('g',{class:'hm-land'}),names=node('g',{class:'hm-names'}),ways=node('g'),ports=node('g',{class:'hm-cities'}),labels=node('g');
  svg.append(defs,grid,base,names,ways,ports,labels);
  for(let lon=25;lon<=70;lon+=5) grid.append(node('path',{d:'M'+project([lon,0])[0]+' -300V900'}));
  for(let lat=15;lat<=45;lat+=5) grid.append(node('path',{d:'M-300 '+project([0,lat])[1]+'H1300'}));
  fetch(new URL('./assets/gulf-map.json',import.meta.url)).then(response=>{
    if(!response.ok) throw Error();return response.json();
  }).then(data=>{
    for(const country of data.countries) base.append(node('path',{d:country.rings.map(r=>line(r.map(project),true)).join(''),'fill-rule':'evenodd'}));
  }).catch(()=>{container.querySelector('.hm-credit').textContent='Tuyến minh họa · Chưa tải được bản đồ nền';});
  for(const [name,lon,lat] of countries) {
    const [x,y]=project([lon,lat]);names.append(node('text',{x,y},name));
  }
  for(const [name,lon,lat,angle] of [['Địa Trung Hải',32.3,33.36,0],['Biển Đỏ',36.35,24.85,-62],['Vịnh Ba Tư',51.85,27.05,16],['Vịnh Oman',59.55,24.23,-7]]) {
    const [x,y]=project([lon,lat]);names.append(node('text',{x,y,class:'hm-water',transform:'rotate('+angle+' '+x+' '+y+')'},name));
  }
  for(const [name,lon,lat,dx,dy] of cities) {
    const [x,y]=project([lon,lat]);ports.append(node('circle',{cx:x,cy:y,r:2.4}),node('text',{x:x+dx,y:y+dy,'text-anchor':dx<0?'end':'start'},name));
  }
  const items=new Map();
  let dragged=false;
  function select(key) {
    if(dragged) return;
    for(const [k,v] of items) {
      v.way.classList.toggle('is-selected',k===key);
      v.label.classList.toggle('is-selected',k===key);
      v.chip.setAttribute('aria-pressed',String(k===key));
    }
    onSelect?.(key);
  }
  for(const route of routes) {
    const d=line(route.points.map(project)),markerId=id+'-'+route.key;
    const marker=node('marker',{id:markerId,markerUnits:'userSpaceOnUse',viewBox:'0 0 12 12',refX:10,refY:6,markerWidth:10,markerHeight:10,orient:'auto'});
    marker.append(node('path',{d:'M1 1L11 6 1 11 3 6Z',fill:route.color}));defs.append(marker);
    const way=node('g',{class:'hm-route'}),stroke=node('path',{class:'hm-flow',d,'marker-end':'url(#'+markerId+')'});
    way.style.setProperty('--hm-route',route.color);way.append(node('path',{class:'hm-route-hit',d}),stroke);ways.append(way);
    const label=node('g',{class:'hm-label',transform:'translate('+route.label.join(' ')+')',role:'button',tabindex:0});
    label.style.setProperty('--hm-route',route.color);
    const value=node('text',{class:'hm-value',x:11,y:33});
    label.append(node('rect',{width:route.name.length>14?146:123,height:43,rx:7}),node('path',{d:'M2 10V33',stroke:route.color,'stroke-width':3}),node('text',{class:'hm-route-name',x:11,y:15},route.name),value);
    labels.append(label);
    const chip=document.createElement('button');chip.type='button';chip.setAttribute('aria-pressed','false');chip.style.setProperty('--hm-route',route.color);
    const name=document.createElement('span'),amount=document.createElement('strong');name.textContent=route.name;
    chip.append(name,amount);list.append(chip);
    const activate=()=>select(route.key);
    for(const el of [way,label,chip]) el.addEventListener('click',activate);
    label.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();activate();}});
    items.set(route.key,{way,stroke,label,value,chip,amount,name:route.name});
  }
  let zoom=1,cx=500,cy=285,width=1000,height=570;
  function draw() {
    const aspect=(stage.clientWidth||1000)/(stage.clientHeight||570);
    width=Math.max(1000,570*aspect)/zoom;height=width/aspect;
    const dx=Math.max(0,(1000-width)/2),dy=Math.max(0,(570-height)/2);
    cx=Math.min(500+dx,Math.max(500-dx,cx));cy=Math.min(285+dy,Math.max(285-dy,cy));
    svg.setAttribute('viewBox',[cx-width/2,cy-height/2,width,height].join(' '));
    svg.style.touchAction=zoom>1?'none':'pan-y';
    bar.querySelector('[data-cmd=minus]').disabled=zoom<=1;
    bar.querySelector('[data-cmd=plus]').disabled=zoom>=4;
  }
  function magnify(factor,x,y) {
    const old=zoom,rect=stage.getBoundingClientRect();
    zoom=Math.min(4,Math.max(1,zoom*factor));
    if(x!=null&&rect.width&&rect.height) {
      cx+=((x-rect.left)/rect.width-.5)*width*(1-old/zoom);
      cy+=((y-rect.top)/rect.height-.5)*height*(1-old/zoom);
    }
    draw();
  }
  function reset(){zoom=1;cx=500;cy=285;draw();}
  function full() {
    if(document.fullscreenElement===container) document.exitFullscreen().catch(()=>{});
    else if(container.classList.contains('hm-expanded')) container.classList.remove('hm-expanded');
    else if(container.requestFullscreen) container.requestFullscreen().catch(()=>container.classList.add('hm-expanded'));
    else container.classList.add('hm-expanded');
  }
  bar.addEventListener('click',e=>{
    const cmd=e.target.closest('button')?.dataset.cmd;
    if(cmd==='plus') magnify(1.45);
    if(cmd==='minus') magnify(1/1.45);
    if(cmd==='reset') reset();
    if(cmd==='expand') full();
  });
  container.addEventListener('keydown',e=>{
    if(e.key==='Escape') container.classList.remove('hm-expanded');
    if(e.target!==svg) return;
    const step=width*.06;
    switch(e.key){
      case 'ArrowLeft':cx-=step;break;case 'ArrowRight':cx+=step;break;
      case 'ArrowUp':cy-=step;break;case 'ArrowDown':cy+=step;break;
      case '+':case '=':magnify(1.45);break;case '-':magnify(1/1.45);break;
      case 'Home':reset();break;default:return;
    }
    e.preventDefault();draw();
  });
  let pointer;
  svg.addEventListener('pointerdown',e=>{
    if(!e.isPrimary||e.button!==0) return;
    dragged=false;pointer={id:e.pointerId,x:e.clientX,y:e.clientY,cx,cy};
  });
  svg.addEventListener('pointermove',e=>{
    if(e.pointerId!==pointer?.id) return;
    const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;
    if(!dragged&&Math.hypot(dx,dy)<5) return;
    if(!dragged) svg.setPointerCapture(e.pointerId);
    dragged=true;cx=pointer.cx-dx*width/stage.clientWidth;cy=pointer.cy-dy*height/stage.clientHeight;draw();
  });
  const release=e=>{if(pointer?.id===e.pointerId){pointer=null;setTimeout(()=>{dragged=false;},0);}};
  svg.addEventListener('pointerup',release);svg.addEventListener('pointercancel',release);
  svg.addEventListener('pointerleave',e=>{if(!dragged)release(e);});
  svg.addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();magnify(Math.exp(-e.deltaY*.004),e.clientX,e.clientY);}},{passive:false});
  new ResizeObserver(draw).observe(stage);draw();
  function update(flows={}) {
    for(const [key,item] of items) {
      const n=flows[key],valid=typeof n==='number'&&Number.isFinite(n)&&n>=0;
      const v=valid?format.format(n):'—',title=item.name+' · '+v+' triệu thùng/ngày';
      item.value.textContent=v+' tr thùng/ngày';item.amount.textContent=v;
      item.chip.setAttribute('aria-label',title);item.label.setAttribute('aria-label',title);
      item.stroke.style.strokeWidth=String(valid?Math.min(13,1.1+Math.sqrt(n)*2.15):1.1);
      item.stroke.style.strokeDasharray=!valid||!n?'3 5':'';
    }
  }
  update();return update;
}

