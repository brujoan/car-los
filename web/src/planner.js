const $=id=>document.getElementById(id);
function placeField(key){
  const input=$(key+'-place'), list=$(key+'-results');
  let point=null,timer,request;
  function reset(){
    clearTimeout(timer);
    request?.abort();
    point=null;
    list.replaceChildren();
  }
  function select(label,coords){
    reset();
    input.value=label;
    point=coords;
  }
  async function search(){
    reset();
    const q=input.value.trim();
    if(q.length<3){list.textContent='Escribe al menos 3 caracteres.';return;}
    request=new AbortController();
    const {signal}=request, timeout=setTimeout(()=>request===current&&current.abort(),9000),current=request;
    list.textContent='Buscando…';
    try{
      const params=new URLSearchParams({q});
      const res=await fetch(new URL('/api/places?'+params,import.meta.url),{signal});
      if(!res.ok)throw Error();
      const {features}=await res.json();
      if(signal.aborted)return;
      list.replaceChildren();
      const seen=new Set();
      for(const {properties:p,geometry:g} of features){
        if(g?.type!=='Point')continue;
        const street=[p.street,p.housenumber].filter(Boolean).join(' ');
        const label=[...new Set([p.name,street,p.city,p.postcode,p.country].filter(Boolean))].join(', ');
        if(!label||seen.has(label))continue;
        seen.add(label);
        const b=document.createElement('button');
        b.textContent=label;
        b.onclick=()=>select(label,g.coordinates);
        list.append(b);
      }
      if(!list.children.length)list.textContent='Sin resultados. Prueba a añadir la ciudad.';
    }catch{
      if(current===request&&!point)list.textContent='No se pudo buscar. Pulsa Intro para reintentar.';
    }finally{clearTimeout(timeout);}
  }
  input.oninput=()=>{
    reset();request=null;
    if(input.value.trim().length>=3)timer=setTimeout(search,480);
  };
  input.onkeydown=e=>{
    if(e.key==='Escape'){clearTimeout(timer);request?.abort();request=null;list.replaceChildren();}
    if(e.key==='ArrowDown'||e.key==='Enter'){
      e.preventDefault();
      if(list.firstElementChild)list.firstElementChild.focus();
      else if(!point)search();
    }
  };
  return {select,get(){
    if(!point){input.focus();if(!list.children.length)search();}
    return point;
  }};
}
export function initPlaces(calculate){
  const start=placeField('start'),end=placeField('end');
  $('route-online').onclick=()=>{
    const a=start.get(),b=a&&end.get();
    if(b)calculate(a,b);
  };
  return preset=>{
    const [a,b]=preset.name.split(' → ');
    start.select(a,preset.start);end.select(b,preset.end);
  };
}

const colors=['#ff505c','#56c5ff','#b299ff','#56dfad'];
function svg(parent,tag,attrs){
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);
  parent.append(el);
  return el;
}
// Project each real road vertex into the same Web Mercator viewport as the tiles.
function project([lon,lat]){
  return [(lon+180)/360,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2];
}
export function initOverview(choose,km){
  const host=$('overview'),cards=$('choices');
  let routes=[],active=0;
  function draw(){
    const w=host.clientWidth,h=host.clientHeight;
    if(!routes.length||!w||!h)return;
    const tracks=routes.map(r=>r.track.points.map(project));
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const track of tracks)for(const [x,y] of track){
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
    const scale=Math.min((w-54)/(right-left),(h-54)/(bottom-top),256*2**18);
    const ox=(w-scale*(right+left))/2,oy=(h-scale*(bottom+top))/2;
    const z=Math.max(0,Math.ceil(Math.log2(scale/256))),tile=scale/2**z;
    host.replaceChildren();
    const root=svg(host,'svg',{viewBox:'0 0 '+w+' '+h,role:'img','aria-label':'Rutas en coche de A a B'});
    for(let i=Math.floor(-ox/tile);i<(w-ox)/tile;i++)
      for(let j=Math.floor(-oy/tile);j<(h-oy)/tile;j++)
        svg(root,'image',{x:ox+i*tile,y:oy+j*tile,width:tile+.5,height:tile+.5,
          href:'https://tile.openstreetmap.org/'+z+'/'+i+'/'+j+'.png'});
    const pixel=([x,y])=>[(x*scale+ox).toFixed(2),(y*scale+oy).toFixed(2)];
    const paths=tracks.map((track,i)=>{
      const line=svg(root,'polyline',{points:track.map(pixel).join(' '),fill:'none',stroke:colors[i],
        'stroke-linecap':'round','stroke-linejoin':'round',cursor:'pointer'});
      line.onclick=()=>activate(i);
      return line;
    });
    const delays=svg(root,'g',{'pointer-events':'none'});
    const pins=svg(root,'g',{'pointer-events':'none'});
    for(const [label,p] of [['A',tracks[0][0]],['B',tracks[0].at(-1)]]){
      const [x,y]=pixel(p);
      svg(pins,'circle',{cx:x,cy:y,r:10,fill:'#fff',stroke:'#15161a','stroke-width':2});
      svg(pins,'text',{x,y:+y+4,'text-anchor':'middle','font-size':11,'font-weight':800,fill:'#131418'}).textContent=label;
    }
    const credit=document.createElement('a');
    credit.href='https://www.openstreetmap.org/copyright';credit.target='_blank';credit.rel='noopener';
    credit.textContent='© OpenStreetMap contributors';host.append(credit);
    function activate(i){
      if(active!==i){active=i;choose(i);}
      paths.forEach((line,n)=>{
        line.setAttribute('stroke-width',i===n?5:3.5);
        line.setAttribute('opacity',i===n?1:.8);
        cards.children[n].setAttribute('aria-pressed',String(i===n));
        cards.children[n].onclick=()=>activate(n);
      });
      root.insertBefore(paths[i],delays);
      delays.replaceChildren();
      for(const jam of routes[i].jams||[])svg(delays,'polyline',{
        points:jam.map(p=>pixel(project(p))).join(' '),fill:'none',stroke:'#ffd722','stroke-width':5,'stroke-linecap':'round'
      });
    }
    activate(active);
  }
  new ResizeObserver(draw).observe(host);
  return options=>{
    routes=options;active=0;
    $('comparison').hidden=!routes.length;
    host.replaceChildren();cards.replaceChildren();
    routes.forEach((r,i)=>{
      const b=document.createElement('button'),time=document.createElement('strong');
      b.style.setProperty('--line',colors[i]);
      const seconds=Math.round(r.seconds);
      time.textContent=seconds>0?Math.floor(seconds/60)+' min '+String(seconds%60).padStart(2,'0')+' s':'Sin tiempo';
      b.append(i?'Alternativa '+i:'Recomendada',time,km(r.meters));
      if(r.live&&r.delay!=null){
        const delay=document.createElement('span');
        delay.style.color='#ffd722';
        delay.textContent=r.delay>0?'Demora incluida · '+Math.ceil(r.delay/60)+' min':'Sin demora reportada';
        b.append(delay);
      }
      cards.append(b);
    });
    draw();
  };
}
