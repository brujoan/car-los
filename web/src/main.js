import {ESPLink} from './transport.js';
import {rgbaTo4bpp,PALETTE} from './protocol.js';
import {ROUTE_PRESETS,fetchRoadRoute,coordsFromInput,atDistance,projectOntoTrack,nextManeuver,metersBetween,bearingBetween} from './routing.js';

const $=id=>document.getElementById(id);
const SIZE=240;
const initial=ROUTE_PRESETS.barcelona;
let route=null,selectedEndpoints={start:initial.start,end:initial.end};
let gps=[...initial.start],bearing=0,progress=0,running=false,source='SIM';
let mapReady=false,webWatch=null,lastTick=performance.now(),lastDraw=0,lastCamera=0;
let redraws=0,measureAt=performance.now(),lastReroute=0,offRouteCount=0;
let routeRequest=0,remoteGPS=null;
const baseCanvas=document.createElement('canvas');baseCanvas.width=SIZE;baseCanvas.height=SIZE;
const baseCtx=baseCanvas.getContext('2d',{willReadFrequently:true});
const overlayCtx=$('hud-overlay').getContext('2d');
const tftCtx=$('tft-preview').getContext('2d');
const tftImage=tftCtx.createImageData(SIZE,SIZE);
const link=new ESPLink(status=>$('wifi-status').textContent=status,msg=>{
  if(!Number.isFinite(msg.lat)||!Number.isFinite(msg.lon)||!(msg.fixAgeMs>=0)||msg.fixAgeMs>12000)return;
  remoteGPS=msg;
  usePosition([msg.lon,msg.lat],Number(msg.heading),Number(msg.speedKmh)||0,'iPhone',35);
});
const status=(s)=>{$('info').textContent=s;};
const title=(s)=>{$('map-status').textContent=s;};
const km=m=>m>=1000?`${(m/1000).toFixed(1)} km`:`${Math.max(0,Math.round(m/10)*10)} m`;

// This is the documented, public and keyless OpenFreeMap dark style.
const styleUrl='https://tiles.openfreemap.org/styles/dark';
let map=null;
// One subtle layer of red-tinted road casing recreates the old V9 night look,
// without replacing the real OSM street network or hiding its labels.
function tintStreetNetwork(){
  if(typeof map.getStyle!=='function')return;
  try{
    const layers=map.getStyle()?.layers||[];
    const roads=layers.find(l=>l.type==='line'&&l['source-layer']==='transportation'&&l.source);
    if(!roads)return;
    const before=layers.find(l=>l.type==='symbol')?.id;
    map.addLayer({id:'carlos-v9-streets',type:'line',source:roads.source,'source-layer':'transportation',
      filter:['match',['get','class'],['motorway','trunk','primary','secondary','tertiary','minor','residential','service'],true,false],
      layout:{'line-join':'round','line-cap':'round'},
      paint:{'line-color':['match',['get','class'],['motorway','trunk','primary'],'#bc5962',
        ['secondary','tertiary'],'#86363d','#51282e'],
        'line-width':['interpolate',['linear'],['zoom'],13,0.5,16,2,18,3.3,20,5.3],
        'line-opacity':0.80}},before);
  }catch(e){console.warn('V9 tint fallback: original map style retained',e);}
}
try{
 if(!window.maplibregl)throw Error('MapLibre no cargó. Comprueba internet o el bloqueador de scripts.');
 map=new maplibregl.Map({container:'map',style:styleUrl,center:gps,zoom:17,pitch:60,maxPitch:60,
   bearing:0,interactive:false,attributionControl:false,renderWorldCopies:false,fadeDuration:0,
   canvasContextAttributes:{antialias:false,preserveDrawingBuffer:true}});
 map.on('load',()=>{
   tintStreetNetwork();
   map.addSource('carlos-route',{type:'geojson',data:routeGeoJson()});
   map.addSource('carlos-completed',{type:'geojson',data:emptyGeoJson()});
   for(const [id,src,color,width] of [
     ['carlos-outline','carlos-route','#450408',12],
     ['carlos-line','carlos-route','#ff2734',6],
     ['carlos-travelled','carlos-completed','#83242c',6]
   ])map.addLayer({id,type:'line',source:src,layout:{'line-join':'round','line-cap':'round'},
     paint:{'line-color':color,'line-width':width,'line-opacity':0.97}});
   mapReady=true;map.resize();camera(true);
   title(route?'Mapa y ruta disponibles':'Mapa disponible · buscando ruta...');
   if(route)applyRouteToMap();
 });
 map.on('error',e=>{title('Cartografía: '+String(e.error?.message||'fallo de conexión').slice(0,95));console.error('car-los map',e.error||e);});
 map.on('webglcontextlost',()=>title('Error WebGL: activa la aceleración gráfica del navegador.'));
 setTimeout(()=>{if(!mapReady)title('Mapa sin cargar. Revisa internet, WebGL y la consola (F12).');},12000);
}catch(e){title('Error: '+e.message);console.error(e);}

function emptyGeoJson(){return {type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[]}};}
function routeGeoJson(){return route?{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:route.track.points}}:emptyGeoJson();}
function progressGeoJson(){
 if(!route||progress<=0)return emptyGeoJson();
 const track=route.track,pts=[track.points[0]];
 for(let i=1;i<track.points.length;i++){
   if(track.cumulative[i]<progress)pts.push(track.points[i]);
   else{pts.push(atDistance(track,progress).position);break;}
 }
 return {type:'Feature',properties:{},geometry:{type:'LineString',coordinates:pts}};
}
function applyRouteToMap(){
 if(!mapReady)return;
 map.getSource('carlos-route')?.setData(routeGeoJson());
 map.getSource('carlos-completed')?.setData(progressGeoJson());
}
function camera(force=false){
 if(!mapReady)return;
 const now=performance.now();
 if(!force&&now-lastCamera<100)return;
 lastCamera=now;
 const zoom=Number($('zoom').value),pitch=Number($('pitch').value);
 // The tilt plus viewport padding puts the car near the lower half of the 240px panel.
 map.jumpTo({center:gps,zoom,pitch,bearing,padding:{top:66,right:0,bottom:0,left:0}});
}
function renderHud(ctx){
 ctx.save();ctx.clearRect(0,0,SIZE,SIZE);
 ctx.fillStyle='#030305';ctx.fillRect(0,0,240,67);
 const next=nextManeuver(route,progress),arrived=route&&progress>=route.track.distance-3;
 const label=!route?'Calculando calles...':arrived?'Llegada al destino':next.text;
 const dist=!route?'--':km(next.distance);
 const dir=next.turn?.modifier||'';
 const icon=arrived?'●':dir.includes('left')?'↰':dir.includes('right')?'↱':next.turn?.type==='roundabout'?'⟳':'↑';
 ctx.fillStyle='#ff3039';ctx.font='bold 30px Arial,sans-serif';ctx.fillText(icon,8,35);
 ctx.font='bold 24px system-ui,Arial,sans-serif';ctx.fillText(dist,58,33);
 ctx.fillStyle='#f6b1b5';ctx.font='bold 11px system-ui,Arial,sans-serif';
 const line=label.length>36?label.slice(0,35)+'…':label;
 ctx.fillText(line,10,53,218);
 ctx.fillStyle='#ac9b9f';ctx.font='7px Arial,sans-serif';ctx.fillText('© OpenStreetMap contributors',7,235);
 ctx.restore();
}
function updateStats(){
 const distance=route?.track.distance||0;
 $('progress').value=distance?String(Math.round(progress/distance*1000)):'0';
 if(route){const eta=Math.round(route.seconds/60),remaining=route.track.distance-progress;
   $('nav-summary').textContent=`${route.provider} · ${km(remaining)} restantes · ${Math.max(1,Math.round((remaining/route.track.distance)*eta))} min estimados`;
 }
 renderHud(overlayCtx);
}
async function calculate(start,end,{origin='manual'}={}){
 const id=++routeRequest;
 running=false;
 route=null;
 progress=0;
 $('play').disabled=true;
 $('route-online').disabled=true;
 $('load-route').disabled=true;
 $('nav-summary').textContent='Consultando carreteras y giros reales...';
 status('Consultando servicio de rutas...');
 applyRouteToMap();
 try{
   const result=await fetchRoadRoute(start,end);
   if(id!==routeRequest)return;
   route=result;
   selectedEndpoints={start,end};
   progress=0;
   if(origin!=='reroute'){
     gps=[...result.track.points[0]];
     source='SIM';$('gps-source').textContent='SIM';$('speed').textContent='0';
   }
   bearing=atDistance(result.track,0).bearing;
   applyRouteToMap();updateStats();camera(true);
   $('play').disabled=false;
   title(mapReady?'Mapa y ruta real disponibles':'Ruta lista · cargando mapa');
   status(`${result.provider} · ${km(result.meters)} · ${Math.ceil(result.seconds/60)} min · ${result.track.points.length} puntos de calle`);
 }catch(e){if(id!==routeRequest)return;
   // Fail closed: never show beeline paths through buildings.
   status('Ruta NO disponible: '+e.message);
   $('nav-summary').textContent='No hay ruta válida; no se trazará ninguna línea recta.';
   console.error('car-los routing',e);
 }finally{if(id===routeRequest){$('route-online').disabled=false;$('load-route').disabled=false;renderHud(overlayCtx);}}
}
function setSimulationPosition(meters){
 if(!route)return;
 progress=Math.max(0,Math.min(meters,route.track.distance));
 const pos=atDistance(route.track,progress);
 gps=pos.position;bearing=pos.bearing;
 if(progress>=route.track.distance-1){running=false;$('speed').textContent='0';}
 camera();updateStats();
}
function usePosition(point,orientation,speed,origin,accuracy){
 if(point?.length!==2||point.some(n=>!Number.isFinite(n)))return;
 running=false;source=origin;$('gps-source').textContent=origin==='iPhone'?'iPhone':'WEB';
 $('speed').textContent=Math.round(Math.max(0,speed));
 if(!route){gps=point;camera();return;}
 const match=projectOntoTrack(route.track,point,Math.max(0,progress-60),Math.min(route.track.distance,progress+900));
 if(match&&match.error<=Math.max(25,accuracy*1.6)){
   gps=match.position;
   progress=Math.max(progress-5,match.distance);
   bearing=Number.isFinite(orientation)&&speed>4?orientation:match.bearing;
   offRouteCount=0;
   updateStats();camera();
 }else{
   gps=point;if(Number.isFinite(orientation))bearing=orientation;
   camera();
   offRouteCount++;
   if(offRouteCount>=4&&Date.now()-lastReroute>30000){
     lastReroute=Date.now();offRouteCount=0;
     status('Fuera de ruta; recalculando desde GPS...');
     calculate(point,selectedEndpoints.end,{origin:'reroute'});
   }
 }
}
function capture(timestamp){
 if(mapReady&&route&&timestamp-lastDraw>=1000/Number($('send-fps').value)){
   lastDraw=timestamp;redraws++;
   try{
     baseCtx.clearRect(0,0,SIZE,SIZE);
     baseCtx.drawImage(map.getCanvas(),0,0,SIZE,SIZE);
     renderHud(baseCtx);
     const packed=rgbaTo4bpp(baseCtx.getImageData(0,0,SIZE,SIZE).data);
     const img=tftImage.data;
     for(let i=0;i<SIZE*SIZE;i++){
       const value=packed[i>>1],color=PALETTE[(i&1)?value&15:value>>4];
       const j=i*4;img[j]=color[0];img[j+1]=color[1];img[j+2]=color[2];img[j+3]=255;
     }
     tftCtx.putImageData(tftImage,0,0);
     if($('send-enabled').checked)link.send4bpp(packed);
   }catch(e){title('Captura: '+e.message);console.error(e);}
 }
 link.tick();
 if(timestamp-measureAt>1500){$('frame-rate').textContent=(redraws*1000/(timestamp-measureAt)).toFixed(1);
   $('acks').textContent=String(link.sent);measureAt=timestamp;redraws=0;}
 requestAnimationFrame(capture);
}
function tick(now){
 const elapsed=Math.min(0.3,(now-lastTick)/1000);lastTick=now;
 if(running&&source==='SIM'&&route){
   setSimulationPosition(progress+elapsed*Number($('sim-speed').value)/3.6);
   if(running)$('speed').textContent=$('sim-speed').value;
 }
 requestAnimationFrame(tick);
}
$('play').disabled=true;
$('play').onclick=()=>{if(!route)return;source='SIM';$('gps-source').textContent='SIM';running=true;};
$('pause').onclick=()=>{running=false;};
$('reset').onclick=()=>{running=false;source='SIM';$('gps-source').textContent='SIM';setSimulationPosition(0);$('speed').textContent='0';};
$('progress').oninput=e=>{running=false;source='SIM';$('gps-source').textContent='SIM';setSimulationPosition((route?.track.distance||0)*Number(e.target.value)/1000);};
$('load-route').onclick=()=>{const p=ROUTE_PRESETS[$('route-preset').value]||ROUTE_PRESETS.barcelona;calculate(p.start,p.end);};
$('route-online').onclick=()=>{try{calculate(coordsFromInput($('start-coord').value),coordsFromInput($('end-coord').value));}catch(e){status(e.message);}};
$('zoom').oninput=e=>{$('zoom-label').textContent=Number(e.target.value).toFixed(1);camera(true);};
$('pitch').oninput=e=>{$('pitch-label').textContent=e.target.value+'°';camera(true);};
$('sim-speed').oninput=e=>$('sim-speed-label').textContent=e.target.value+' km/h';
$('send-fps').oninput=e=>$('send-fps-label').textContent=e.target.value+' Hz';
$('preview-paletted').onchange=e=>document.body.classList.toggle('preview-paletted',e.target.checked);
$('connect').onclick=()=>{try{link.connect($('device-ip').value.trim(),$('device-token').value);}catch(e){$('wifi-status').textContent=e.message;}};
$('disconnect').onclick=()=>link.disconnect();
$('use-gps').onclick=()=>{
 if(!navigator.geolocation){status('Este navegador no admite GPS');return;}
 if(webWatch!==null)navigator.geolocation.clearWatch(webWatch);
 webWatch=navigator.geolocation.watchPosition(p=>usePosition([p.coords.longitude,p.coords.latitude],p.coords.heading,(p.coords.speed||0)*3.6,'WEB',p.coords.accuracy||35),e=>status('GPS web: '+e.message),{enableHighAccuracy:true,maximumAge:1000,timeout:10000});
};
$('use-simulator').onclick=()=>{if(webWatch!==null){navigator.geolocation.clearWatch(webWatch);webWatch=null;}running=false;source='SIM';$('gps-source').textContent='SIM';setSimulationPosition(progress);};
$('device-ip').value=location.hostname.includes('localhost')?'192.168.1.50':location.protocol==='http:'?location.hostname:'';
renderHud(overlayCtx);
calculate(initial.start,initial.end);
requestAnimationFrame(tick);requestAnimationFrame(capture);