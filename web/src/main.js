import {ESPLink} from './transport.js';
import {rgbaTo4bpp,PALETTE} from './protocol.js';

const $=id=>document.getElementById(id);
const SIZE=240;
const BARCELONA=[[2.1568,41.3745],[2.1585,41.3764],[2.1602,41.3787],[2.1623,41.3805],[2.1653,41.3815],[2.1676,41.3832],[2.1693,41.3857],[2.1701,41.3870]];
const COAST=[[2.1892,41.3763],[2.1894,41.3788],[2.1930,41.3813],[2.1968,41.3835],[2.1995,41.3858]];
const presets={barcelona:BARCELONA, coast:COAST};
let route=BARCELONA.map(a=>[...a]);
let gps=route[0];let bearing=0, simMeters=0, running=false, lastTick=performance.now();
let mapReady=false, source='SIM', webWatch=null, lastDraw=0, redraws=0, measureAt=performance.now();
let latestRouteInfo='Sigue la ruta', distanceToNext=0;
let remoteGPS=null;
const baseCanvas=document.createElement('canvas');baseCanvas.width=SIZE;baseCanvas.height=SIZE;
const baseCtx=baseCanvas.getContext('2d',{willReadFrequently:true});
const overlayCtx=$('hud-overlay').getContext('2d');
const tftCtx=$('tft-preview').getContext('2d');
const tftImage=tftCtx.createImageData(SIZE,SIZE);
const link=new ESPLink(status=>$('wifi-status').textContent=status,msg=>{
  if(msg.fixAgeMs>12_000)return;
  remoteGPS=msg;source='iPhone';$('gps-source').textContent='iPhone';
  gps=[msg.lon,msg.lat];if(Number.isFinite(msg.heading)) bearing=msg.heading;
  $('speed').textContent=Math.round(msg.speedKmh??0);jumpToGPS();
});

function style(){return {
  version:8, name:'car-los V9', glyphs:'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources:{roads:{type:'vector',url:'https://tiles.openfreemap.org/planet'},route:{type:'geojson',data:routeGeoJson()}},
  layers:[
   {id:'night',type:'background',paint:{'background-color':'#030406'}},
   {id:'land',type:'fill',source:'roads','source-layer':'landuse',paint:{'fill-color':'#060607','fill-opacity':0.82}},
   {id:'water',type:'fill',source:'roads','source-layer':'water',paint:{'fill-color':'#000000'}},
   {id:'roads-under',type:'line',source:'roads','source-layer':'transportation',paint:{'line-color':'#1a070a','line-width':['interpolate',['linear'],['zoom'],12,1,16,5,19,10]}},
   {id:'roads-minor',type:'line',source:'roads','source-layer':'transportation',filter:['match',['get','class'],['minor','service','track','path'],true,false],paint:{'line-color':'#492024','line-width':['interpolate',['linear'],['zoom'],12,.5,16,1.8,19,3]}},
   {id:'roads-street',type:'line',source:'roads','source-layer':'transportation',filter:['match',['get','class'],['residential','tertiary','secondary'],true,false],paint:{'line-color':'#87383d','line-width':['interpolate',['linear'],['zoom'],12,1.2,16,3,19,6]}},
   {id:'roads-primary',type:'line',source:'roads','source-layer':'transportation',filter:['match',['get','class'],['primary','trunk','motorway'],true,false],paint:{'line-color':'#c2575c','line-width':['interpolate',['linear'],['zoom'],12,2,16,5,19,9]}},
   {id:'route-case',type:'line',source:'route',paint:{'line-color':'#500508','line-width':12,'line-opacity':1},layout:{'line-join':'round','line-cap':'round'}},
   {id:'route-red',type:'line',source:'route',paint:{'line-color':'#ff252e','line-width':5},layout:{'line-join':'round','line-cap':'round'}},
   {id:'street-labels',type:'symbol',source:'roads','source-layer':'transportation_name',minzoom:15,layout:{'text-field':['coalesce',['get','name'],''],'text-font':['Noto Sans Regular'],'text-size':10,'text-allow-overlap':false},paint:{'text-color':'#9b7378','text-halo-color':'#090608','text-halo-width':1}}
  ]
};}
function routeGeoJson(){return {type:'Feature',properties:{},geometry:{type:'LineString',coordinates:route}};}
let map;
try{
 if(!window.maplibregl) throw Error('MapLibre no se ha cargado (comprueba la conexión a internet)');
 map=new maplibregl.Map({container:'map',style:style(),center:gps,zoom:17,pitch:60,maxPitch:60,bearing:0,
  interactive:false,attributionControl:false,renderWorldCopies:false,fadeDuration:0,
  canvasContextAttributes:{antialias:false,preserveDrawingBuffer:true}});
 map.on('load',()=>{mapReady=true;$('map-status').textContent='Cartografía disponible';updateRoute();jumpToGPS();});
 map.on('error',e=>{$('map-status').textContent='Mapa: '+(e.error?.message??'revisar conexión');});
}catch(e){$('map-status').textContent='Error: '+e.message;console.error(e);}

function interpolate(a,b,t){return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];}
function metersBetween(a,b){
 const lat=(a[1]+b[1])*.5*Math.PI/180;
 return Math.hypot((a[1]-b[1])*111132,(a[0]-b[0])*111320*Math.cos(lat));
}
function heading(a,b){const lat=(a[1]+b[1])*.5*Math.PI/180;
 return (Math.atan2((b[0]-a[0])*Math.cos(lat),b[1]-a[1])*180/Math.PI+360)%360;
}
function routeLength(){return route.slice(1).reduce((sum,p,i)=>sum+metersBetween(route[i],p),0);}
function locateOnRoute(meters){
 const total=routeLength();let left=Math.max(0,Math.min(meters,total));
 for(let i=1;i<route.length;i++){
  const part=metersBetween(route[i-1],route[i]);
  if(left<=part || i===route.length-1){const position=interpolate(route[i-1],route[i],part>0?left/part:0);
   return {position,bearing:heading(route[i-1],route[i]),remaining:Math.max(0,total-meters),next:part-left,index:i};}
  left-=part;
 }
 return {position:route[0],bearing:0,remaining:total,next:0,index:0};
}
function jumpToGPS(){if(!mapReady)return;
 map.jumpTo({center:gps,zoom:Number($('zoom').value),pitch:Number($('pitch').value),bearing:source==='SIM'?bearing:bearing,
 padding:{top:68,right:0,bottom:0,left:0}});
}
function updateRoute(){if(!mapReady)return;map.getSource('route')?.setData(routeGeoJson());}
function renderHud(ctx){
 ctx.save();ctx.clearRect(0,0,SIZE,SIZE);
 ctx.fillStyle='#020202';ctx.fillRect(0,0,240,67);
 const nav=locateOnRoute(simMeters);
 const display=source==='SIM'?nav.remaining:Math.max(0,routeLength()-simMeters);
 const toNext=source==='SIM'?nav.next:distanceToNext;
 const distance=toNext>999?(toNext/1000).toFixed(1)+' km':Math.round(Math.max(0,toNext))+' m';
 ctx.fillStyle='#ff3039';ctx.font='bold 27px ui-monospace,Menlo,monospace';ctx.fillText('↱',9,32);
 ctx.font='bold 22px ui-monospace,Menlo,monospace';ctx.fillText(distance,54,30);
 ctx.fillStyle='#ec787c';ctx.font='bold 11px system-ui,Arial,sans-serif';ctx.fillText(latestRouteInfo.slice(0,33),10,53);
 ctx.fillStyle='#9e8d92';ctx.font='7px system-ui,Arial,sans-serif';ctx.fillText('© OpenStreetMap contributors',7,235);
 ctx.restore();
}
function capture(timestamp){
 if(mapReady && timestamp-lastDraw>=1000/Number($('send-fps').value)){
  lastDraw=timestamp;redraws++;
  try{baseCtx.drawImage(map.getCanvas(),0,0,240,240);renderHud(baseCtx);
   const pixels=rgbaTo4bpp(baseCtx.getImageData(0,0,SIZE,SIZE).data);
   // Preview the exact 4-bit palette the ESP32 will draw, not full-color WebGL.
   for(let i=0;i<SIZE*SIZE;i++){
     const packed=pixels[i>>1],color=PALETTE[(i&1)?packed&15:packed>>4];
     const j=i*4;tftImage.data[j]=color[0];tftImage.data[j+1]=color[1];
     tftImage.data[j+2]=color[2];tftImage.data[j+3]=255;
   }
   tftCtx.putImageData(tftImage,0,0);
   if($('send-enabled').checked)link.send4bpp(pixels);
  }catch(e){$('map-status').textContent='Captura: '+e.message;}
 }
 link.tick();
 if(timestamp-measureAt>1500){$('frame-rate').textContent=(redraws*1000/(timestamp-measureAt)).toFixed(1);
  $('acks').textContent=String(link.sent);measureAt=timestamp;redraws=0;}
 requestAnimationFrame(capture);
}
function tick(now){
 const delta=Math.min(.3,(now-lastTick)/1000);lastTick=now;
 if(running && source==='SIM'){
  simMeters+=delta*Number($('sim-speed').value)/3.6;
  const pos=locateOnRoute(simMeters);gps=pos.position;bearing=pos.bearing;
  $('speed').textContent=$('sim-speed').value;
  $('progress').value=String(Math.round(simMeters/Math.max(1,routeLength())*1000));
  const up=route[pos.index],down=route[pos.index+1];
  latestRouteInfo=down&&Math.abs(((heading(route[pos.index-1],up)-heading(up,down)+540)%360)-180)>25
   ? 'Próximo giro': 'Continúa por la vía';
  if(pos.remaining<=.1){running=false;latestRouteInfo='Llegada al destino';}
  jumpToGPS();
 }
 requestAnimationFrame(tick);
}
function setRoute(points){
 if(!Array.isArray(points)||points.length<2 || !points.every(p=>Array.isArray(p)&&p.length===2&&Number.isFinite(p[0])&&Number.isFinite(p[1])))throw Error('Ruta inválida');
 route=points.map(p=>[...p]);simMeters=0;gps=route[0];bearing=heading(route[0],route[1]);
 running=false;source='SIM';$('gps-source').textContent='SIM';$('speed').textContent='0';$('progress').value='0';
 updateRoute();jumpToGPS();latestRouteInfo='Continúa por la vía';
}
function coords(text){const p=text.split(',').map(s=>Number(s.trim()));if(p.length!==2||!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>90||Math.abs(p[1])>180)throw Error('Usa latitud,longitud');return [p[1],p[0]];}
$('play').onclick=()=>{source='SIM';$('gps-source').textContent='SIM';running=true;};
$('pause').onclick=()=>running=false;
$('reset').onclick=()=>setRoute(route);
$('progress').oninput=e=>{simMeters=routeLength()*Number(e.target.value)/1000;const p=locateOnRoute(simMeters);gps=p.position;bearing=p.bearing;jumpToGPS();};
$('load-route').onclick=()=>setRoute(presets[$('route-preset').value]);
$('route-online').onclick=async()=>{
 try{
  const start=coords($('start-coord').value),end=coords($('end-coord').value);
  $('info').textContent='Calculando ruta de prueba…';
  const url=`https://router.project-osrm.org/route/v1/driving/${start.join(',')};${end.join(',')}?overview=full&geometries=geojson&steps=false`;
  const r=await fetch(url);if(!r.ok)throw Error('Servicio de rutas no disponible');
  const data=await r.json();if(data.code!=='Ok'||!data.routes?.[0]?.geometry?.coordinates)throw Error('No se encontró una ruta');
  setRoute(data.routes[0].geometry.coordinates);$('info').textContent='Ruta OSRM demo cargada';
 }catch(e){$('info').textContent=e.message;}
};
$('zoom').oninput=e=>{$('zoom-label').textContent=Number(e.target.value).toFixed(1);jumpToGPS();};
$('pitch').oninput=e=>{$('pitch-label').textContent=e.target.value+'°';jumpToGPS();};
$('sim-speed').oninput=e=>$('sim-speed-label').textContent=e.target.value+' km/h';
$('send-fps').oninput=e=>$('send-fps-label').textContent=e.target.value+' Hz';
$('connect').onclick=()=>{try{link.connect($('device-ip').value.trim(),$('device-token').value);}catch(e){$('wifi-status').textContent=e.message;}};
$('disconnect').onclick=()=>link.disconnect();
$('use-gps').onclick=()=>{
 if(!navigator.geolocation){$('info').textContent='El navegador no admite GPS';return;}
 if(webWatch!==null)navigator.geolocation.clearWatch(webWatch);
 webWatch=navigator.geolocation.watchPosition(p=>{
  source='WEB GPS';$('gps-source').textContent='WEB';running=false;
  gps=[p.coords.longitude,p.coords.latitude];if(Number.isFinite(p.coords.heading))bearing=p.coords.heading;
  $('speed').textContent=Math.round((p.coords.speed||0)*3.6);jumpToGPS();
 },e=>$('info').textContent='GPS web: '+e.message,{enableHighAccuracy:true,maximumAge:1000,timeout:10000});
};
$('use-simulator').onclick=()=>{if(webWatch!==null){navigator.geolocation.clearWatch(webWatch);webWatch=null;}setRoute(route);};
$('device-ip').value=location.hostname.includes('localhost')?'192.168.1.50':
 location.protocol==='http:'?location.hostname:'';
requestAnimationFrame(tick);requestAnimationFrame(capture);