import {gasPlan} from './gas.js';
import {initOverview,initPlaces} from './planner.js';
import {ESPLink} from './transport.js';
import {rgbaTo4bpp,PALETTE} from './protocol.js';
import {CameraFollower,routeLookaheadBearing,AdaptiveETA,shortestTurn} from './motion.js';
import {drawNavigationHUD} from './hud.js';
import {OfficialTraffic} from './traffic.js';
import {ROUTE_PRESETS,planRoute,atDistance,projectOntoTrack,nextManeuver,metersBetween,bearingBetween} from './routing.js';

const $=id=>document.getElementById(id);
const SIZE=240;
const initial=ROUTE_PRESETS.cross;
let route=null,routeOptions=[],selectedEndpoints={start:initial.start,end:initial.end};
let gps=[...initial.start],bearing=0,progress=0,running=false,source='SIM';
let mapReady=false,webWatch=null,lastTick=performance.now(),lastDraw=0,lastCamera=0;
let lastConfirmed=0,redraws=0,measureAt=performance.now(),lastReroute=0,offRouteCount=0;
let routeRequest=0,remoteGPS=null,officialTraffic=null,lastTrafficCheck=0;
const follower=new CameraFollower({position:gps,bearing});
const adaptiveETA=new AdaptiveETA();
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
 const layers=map.getStyle()?.layers||[];
 const roads=layers.find(l=>l.type==='line'&&l['source-layer']==='transportation'&&l.source);
 if(!roads){console.warn('Missing transportation layer');return;}
 // The old 'first symbol' insertion was BEFORE the dark road layers, so
 // the basemap repainted them black. Insert above all basemap roads, but
 // below street labels, so branching streets stay visible.
 const before=layers.find(l=>l.id==='highway_name_other')?.id
   ||layers.find(l=>l.type==='symbol'&&l['source-layer']==='transportation_name')?.id;
 const filter=['match',['get','class'],['motorway','trunk','primary','secondary','tertiary','minor','residential','service','unclassified','living_street'],true,false];
 try{
   map.addLayer({id:'carlos-street-border',type:'line',source:roads.source,'source-layer':'transportation',filter,
     layout:{'line-join':'round','line-cap':'round'},paint:{
       'line-color':'#140a0d','line-width':['interpolate',['linear'],['zoom'],13,2,16,5.5,18,8,20,11],'line-opacity':1}},before);
   map.addLayer({id:'carlos-street-red',type:'line',source:roads.source,'source-layer':'transportation',filter,
     layout:{'line-join':'round','line-cap':'round'},paint:{
       // Muted red variants stay distinct from route #ff2734 in the 4bpp palette.
       'line-color':['match',['get','class'],['motorway','trunk','primary'],'#cf6873',
         ['secondary','tertiary'],'#b8515c',
         ['minor','residential','living_street'],'#ad4a54','#9a3743'],
       'line-width':['interpolate',['linear'],['zoom'],13,1.1,16,3.6,17,4.8,19,7.3],'line-opacity':1}},before);
 }catch(e){console.warn('Street highlight unavailable',e);}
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
   map.addSource('carlos-jams',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
   for(const [id,src,color,width] of [
     ['carlos-outline','carlos-route','#450408',12],
     ['carlos-line','carlos-route','#ff2734',6],
     ['carlos-traffic-delay','carlos-jams','#ffd722',6],
     ['carlos-travelled','carlos-completed','#83242c',6]
   ])map.addLayer({id,type:'line',source:src,layout:{'line-join':'round','line-cap':'round'},
     paint:{'line-color':color,'line-width':width,'line-opacity':0.97}});
   mapReady=true;map.resize();camera(true);
   officialTraffic=new OfficialTraffic(map,{status:text=>{
     if($('traffic-status'))$('traffic-status').textContent=text;
   }});
   officialTraffic.enabled=$('traffic-enabled')?.checked??true;
   officialTraffic.refresh(gps);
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
 map.getSource('carlos-jams')?.setData({type:'FeatureCollection',features:(route?.jams||[]).map(coordinates=>({
   type:'Feature',properties:{},geometry:{type:'LineString',coordinates}
 }))});
 map.getSource('carlos-route')?.setData(routeGeoJson());
 map.getSource('carlos-completed')?.setData(progressGeoJson());
}
function camera(force=false){
 if(!mapReady)return;
 const now=performance.now(),dt=Math.max(0.001,(now-lastCamera)/1000);
 if(!force&&now-lastCamera<30)return;
 lastCamera=now;
 if(force)follower.reset(gps,bearing);
 else{
   follower.target(gps,bearing);
   if(metersBetween(follower.position,follower.targetPosition)<0.02
      &&Math.abs(shortestTurn(follower.bearing,follower.targetBearing))<0.08)return;
 }
 const pose=force?{position:gps,bearing}:follower.step(dt);
 map.jumpTo({center:pose.position,zoom:Number($('zoom').value),pitch:Number($('pitch').value),
   bearing:pose.bearing,padding:{top:66,right:0,bottom:0,left:0}});
}
function renderHud(ctx,overlay=false){
 // Never clear map pixels in 16-color captures; only clear separate overlay.
 if(overlay)ctx.clearRect(0,0,SIZE,SIZE);
 const next=nextManeuver(route,progress),arrived=!!route&&progress>=route.track.distance-3;
 drawNavigationHUD(ctx,{distance:next.distance,text:!route?($('play').disabled&&!$('route-online').disabled?'Sin ruta':'Calculando calles...'):
   arrived?'Llegada al destino':next.text,turn:next.turn,arrived,available:!!route});
}
function updateStats(){
 const distance=route?.track.distance||0;
 $('progress').value=distance?String(Math.round(progress/distance*1000)):'0';
 if(route){
   const remaining=Math.max(0,distance-progress);
   const est=adaptiveETA.calculate(route,progress);
   const minutes=Math.max(0,Math.ceil((est?.seconds||0)/60));
   const arrival=new Date(Date.now()+(est?.seconds||0)*1000)
      .toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'});
   $('nav-summary').textContent=`${km(remaining)} · ${minutes} min · Llegada ${arrival} · ${est?.mode==='observed'?'ETA ajustada al ritmo':route.live?'Tráfico al calcular':'ETA sin tráfico en directo'}`;
   if($('eta-status')) $('eta-status').textContent=route.live
     ?'© TomTom · Tráfico al calcular la ruta. Los tramos afectados aparecen en amarillo. Vuelve a calcular para actualizar.'
     :est?.mode==='observed'
     ?'Estimación ajustada por el avance GPS, no por una API de congestión.'
     :'Esta ruta no incluye tráfico en vivo. La estimación se ajustará a tu ritmo cuando estés circulando.';
 }
 renderHud(overlayCtx,true);
}
async function calculate(start,end,{origin='manual'}={}){
 const id=++routeRequest,gas=$('gas').checked,live=$('live-route').checked;
 selectedEndpoints={start,end};
 $('gas').disabled=true;
 $('gas-note').hidden=!gas;
 $('gas-note').textContent=gas?'Comprobando los marcadores de My Maps…':'';
 $('eta-status').textContent='';
 tftCtx.clearRect(0,0,SIZE,SIZE);
 overlayCtx.clearRect(0,0,SIZE,SIZE);
 routeOptions=[];showOverview([]);
 $('alternatives-status').textContent='Consultando alternativas…';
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
   const plan=()=>planRoute(start,end,live);
   const result=gas?await gasPlan(start,end,plan,avoid=>planRoute(start,end,live,avoid),()=>id===routeRequest):await plan();
   if(id!==routeRequest)return;
   if(gas)$('gas-note').textContent='Gas · '+result.checkedMarkers+' marcadores comprobados · Radio de 20 m. Cámaras ZBE 2024. No verifica el permiso de circulación en la ZBE.';
   route=result;
   routeOptions=[result,...(result.alternatives||[])];
   showOverview(routeOptions);
   const count=routeOptions.length;
   $('alternatives-status').textContent=[result.fallback,result.provider,count===1?'Una ruta':count+' rutas',
     result.live?'Tráfico incluido · '+new Date().toLocaleTimeString('es-ES'):'Sin tráfico en directo'].filter(Boolean).join(' · ');
   adaptiveETA.reset();
   selectedEndpoints={start,end};
   progress=0;
   if(origin!=='reroute'){
     gps=[...result.track.points[0]];
     source='SIM';$('gps-source').textContent='SIM';$('speed').textContent='0';
   }
   bearing=routeLookaheadBearing(result.track,0);
   if(origin!=='reroute')follower.reset(gps,bearing);
   applyRouteToMap();updateStats();camera(true);
   $('play').disabled=false;
   title(mapReady?'Mapa y ruta real disponibles':'Ruta lista · cargando mapa');
   status(`${result.provider} · ${km(result.meters)} · ${Math.ceil(result.seconds/60)} min · ${result.track.points.length} puntos de calle`);
 }catch(e){if(id!==routeRequest)return;
   if(gas)$('gas-note').textContent='Gas · Sin recorrido verificado.';
   $('alternatives-status').textContent=e.message;
   // Fail closed: never show beeline paths through buildings.
   status('Ruta NO disponible: '+e.message);
   $('nav-summary').textContent='No hay ruta válida; no se trazará ninguna línea recta.';
   console.error('car-los routing',e);
 }finally{if(id===routeRequest){$('gas').disabled=false;$('route-online').disabled=false;$('load-route').disabled=false;renderHud(overlayCtx,true);}}
}
function setSimulationPosition(meters){
 if(!route)return;
 progress=Math.max(0,Math.min(meters,route.track.distance));
 const pos=atDistance(route.track,progress);
 gps=pos.position;bearing=routeLookaheadBearing(route.track,progress,14);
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
   adaptiveETA.add({at:Date.now(),speedKmh:speed,progressMeters:progress});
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
 const period=1000/Number($('send-fps').value);
 const sending=$('send-enabled').checked&&link.ready;
 const preview=$('preview-paletted').checked;
 if(mapReady&&route&&timestamp-lastDraw>=period-.1&&(preview||!sending||!link.pending)){
   lastDraw=timestamp-lastDraw>=2*period?timestamp:lastDraw+period;
   redraws++;
   try{
     baseCtx.clearRect(0,0,SIZE,SIZE);
     // Crop the overscan in physical pixels, keeping the arrow and HUD at 1:1.
     const canvas=map.getCanvas(),ratio=SIZE/$('map').clientWidth;
     const w=canvas.width*ratio,h=canvas.height*ratio;
     baseCtx.drawImage(canvas,(canvas.width-w)/2,(canvas.height-h)/2,w,h,0,0,SIZE,SIZE);
     renderHud(baseCtx);
     const packed=rgbaTo4bpp(baseCtx.getImageData(0,0,SIZE,SIZE).data);
     if(preview){
     const img=tftImage.data;
     for(let i=0;i<SIZE*SIZE;i++){
       const value=packed[i>>1],color=PALETTE[(i&1)?value&15:value>>4];
       const j=i*4;img[j]=color[0];img[j+1]=color[1];img[j+2]=color[2];img[j+3]=255;
     }
     tftCtx.putImageData(tftImage,0,0);
     }
     if(sending)link.send4bpp(packed);
   }catch(e){title('Captura: '+e.message);console.error(e);}
 }
 link.tick();
 if(timestamp-measureAt>1500){$('frame-rate').textContent=(redraws*1000/(timestamp-measureAt)).toFixed(1);
   $('ack-rate').textContent=sending?((link.confirmed-lastConfirmed)*1000/(timestamp-measureAt)).toFixed(1):'—';
   lastConfirmed=link.confirmed;
   $('acks').textContent=String(link.sent);measureAt=timestamp;redraws=0;}
 requestAnimationFrame(capture);
}
function tick(now){
 const elapsed=Math.min(0.3,(now-lastTick)/1000);lastTick=now;
 if(running&&source==='SIM'&&route){
   setSimulationPosition(progress+elapsed*Number($('sim-speed').value)/3.6);
   if(running)$('speed').textContent=$('sim-speed').value;
 }
 camera(); // Smoothly approach latest GPS even between GPS events.
 if(now-lastTrafficCheck>15000){
   lastTrafficCheck=now;
   // Official WMS is cached and refreshed sparingly, never at the capture rate.
   officialTraffic?.refresh(gps);
 }
 requestAnimationFrame(tick);
}
$('play').disabled=true;
$('play').onclick=()=>{if(!route)return;source='SIM';$('gps-source').textContent='SIM';running=true;};
$('pause').onclick=()=>{running=false;};
$('reset').onclick=()=>{running=false;adaptiveETA.reset();source='SIM';$('gps-source').textContent='SIM';setSimulationPosition(0);$('speed').textContent='0';};
$('progress').oninput=e=>{running=false;adaptiveETA.reset();source='SIM';$('gps-source').textContent='SIM';setSimulationPosition((route?.track.distance||0)*Number(e.target.value)/1000);};
$('load-route').onclick=()=>{const p=ROUTE_PRESETS[$('route-preset').value]||ROUTE_PRESETS.barcelona;fillPlaces(p);calculate(p.start,p.end);};
const showOverview=initOverview(index=>{
 const selection=routeOptions[index];if(!selection)return;
 route=selection;progress=0;running=false;adaptiveETA.reset();source='SIM';
 gps=[...route.track.points[0]];bearing=routeLookaheadBearing(route.track,0);
 follower.reset(gps,bearing);$('gps-source').textContent='SIM';$('speed').textContent='0';
 applyRouteToMap();camera(true);updateStats();
 status(`${selection.provider} · ${km(selection.meters)} · ${Math.ceil(selection.seconds/60)} min · ruta ${index+1}`);
},km);
const fillPlaces=initPlaces(calculate);
fillPlaces(initial);
$('gas').onchange=()=>{
 const moving=source!=='SIM'||progress>0;
 calculate(moving?gps:selectedEndpoints.start,selectedEndpoints.end,{origin:moving?'reroute':'manual'});
};
$('zoom').oninput=e=>{$('zoom-label').textContent=Number(e.target.value).toFixed(1);camera(true);};
$('pitch').oninput=e=>{$('pitch-label').textContent=e.target.value+'°';camera(true);};
$('sim-speed').oninput=e=>$('sim-speed-label').textContent=e.target.value+' km/h';
$('send-fps').oninput=e=>$('send-fps-label').textContent=e.target.value+' Hz';
$('traffic-enabled').onchange=e=>{
  officialTraffic?.toggle(e.target.checked);
  if(e.target.checked)officialTraffic?.refresh(gps,{force:true});
};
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
renderHud(overlayCtx,true);
calculate(initial.start,initial.end);
requestAnimationFrame(tick);requestAnimationFrame(capture);

