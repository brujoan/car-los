import {gasPlan} from './gas.js';
import {initOverview,initPlaces} from './planner.js';
import {ESPLink} from './transport.js';
import {streetLines,encodeNavigation} from './navigation.js';
import {CameraFollower,routeLookaheadBearing,AdaptiveETA,shortestTurn} from './motion.js';
import {drawNavigationHUD} from './hud.js';
import {OfficialTraffic} from './traffic.js';
import {planRoute,atDistance,projectOntoTrack,nextManeuver,metersBetween} from './routing.js';

const $=id=>document.getElementById(id);
let route=null,routeOptions=[],selectedEndpoints=null,progress=0;
let gps=[2.17,41.387],bearing=0,mapReady=false,watch=null,lastCamera=0;
let navigating=false,busy=false,routeRequest=0,lastReroute=0,misses=0,lastTrafficCheck=0;
let officialTraffic=null,fix=null,transfer=0,lastFixAt=0,usingBoard=false;
const local=location.protocol==='http:';
const follower=new CameraFollower({position:gps,bearing});
const adaptiveETA=new AdaptiveETA();
const overlayCtx=$('hud-overlay').getContext('2d');
const say=text=>$('nav-state').textContent=text;
const device=text=>$('device-state').textContent=text;
const link=new ESPLink(text=>{
  $('wifi-status').textContent=text;device(text);
  if(!link.ready){fix=null;$('tft-rate').textContent='—';$('gps-rate').textContent='—';}
},msg=>receive([msg.lon,msg.lat],msg.heading,msg.speedKmh,'iPhone',msg.accuracy??25,Date.now()-msg.fixAgeMs),msg=>{
  $('tft-rate').textContent=msg.fps.toFixed(1);
  $('gps-rate').textContent=msg.hz.toFixed(1);
  if(msg.active){usingBoard=true;$('stop-nav').disabled=false;}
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
   canvasContextAttributes:{antialias:false}});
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
   title(route?'Mapa y ruta disponibles':'Mapa disponible');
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
function renderHud(){
 overlayCtx.clearRect(0,0,240,240);
 if(!route)return;
 const next=nextManeuver(route,progress),arrived=progress>=route.track.distance-10;
 drawNavigationHUD(overlayCtx,{distance:next.distance,text:arrived?'Llegada al destino':next.text,turn:next.turn,arrived,available:true});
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
 renderHud();
}
function controls(){
 $('start-nav').disabled=busy||!route||navigating;
 $('stop-nav').disabled=!navigating&&!usingBoard;
 for(const id of ['gas','live-route','route-online','locate','start-place','end-place'])$(id).disabled=busy;
}
function clearRoute(){
 route=null;routeOptions=[];progress=0;showOverview([]);applyRouteToMap();renderHud();
 $('progress').value=0;$('eta-status').textContent='';
 $('nav-summary').textContent='Elige un destino y calcula la ruta.';
 $('alternatives-status').textContent='Sin ruta seleccionada.';
 controls();
}
function stop(){
 ++transfer;busy=false;
 if(link.ready)link.stop();
 else if(usingBoard)device('La placa está desconectada. Detén el GPS en el iPhone para interrumpir el seguimiento.');
 usingBoard=false;navigating=false;misses=0;
 if(watch!==null){navigator.geolocation.clearWatch(watch);watch=null;}
 $('speed').textContent='—';$('gps-source').textContent='—';
 say(local?'Navegación finalizada. Detén también el GPS en la app del iPhone.':'Navegación finalizada.');
 controls();
}
function changed(){
 if(navigating||usingBoard)stop();
 if(route)clearRoute();
}
function select(option){
 route=option;progress=0;adaptiveETA.reset();misses=0;
 gps=[...route.track.points[0]];bearing=routeLookaheadBearing(route.track,0);
 applyRouteToMap();updateStats();camera(true);controls();
 status(route.provider+' · '+km(route.meters));
}
async function calculate(start,end,resume=false){
 if(busy)return;
 if(!resume&&(navigating||usingBoard))stop();
 const id=++routeRequest,gas=$('gas').checked,live=$('live-route').checked;
 selectedEndpoints={start,end};busy=true;
 clearRoute();
 $('gas-note').hidden=!gas;
 $('gas-note').textContent=gas?'Verificando el recorrido…':'';
 $('alternatives-status').textContent='Calculando rutas…';
 say(resume?'Recalculando desde tu posición…':'Calculando…');
 let ok=false;
 try{
   const plan=()=>planRoute(start,end,live);
   const result=gas?await gasPlan(start,end,plan,avoid=>planRoute(start,end,live,avoid),()=>id===routeRequest):await plan();
   if(gas)$('gas-note').textContent='Gas · '+result.checkedMarkers+' puntos comprobados a 20 m. No verifica el permiso de circulación en la ZBE.';
   routeOptions=[result,...(result.alternatives||[])];
   showOverview(routeOptions);select(result);
   $('alternatives-status').textContent=[result.fallback,result.provider,routeOptions.length===1?'Una ruta':routeOptions.length+' rutas',
      result.live?'Tráfico incluido · '+new Date().toLocaleTimeString('es-ES'):'Sin tráfico en directo'].filter(Boolean).join(' · ');
   say('Ruta lista. Elige un recorrido e inicia la navegación.');ok=true;
 }catch(e){
   if(gas)$('gas-note').textContent='Gas · Sin recorrido verificado.';
   $('alternatives-status').textContent=e.message;say(e.message);
   if(resume){stop();say('Sin ruta actualizada. '+e.message);}
 }finally{busy=false;controls();}
 if(resume&&ok&&navigating)await start(true);
}
function fresh(){return fix&&Date.now()-fix.time<8000&&(!local||link.ready);}
function browserFix({coords:c,timestamp}){
 receive([c.longitude,c.latitude],c.heading,c.speed==null?0:c.speed*3.6,'Web',c.accuracy,timestamp);
}
async function locate(){
 if(fresh())return fix.point;
 if(local)throw Error(link.ready?'Esperando ubicación. Activa car-los GPS en el iPhone.':'Conecta el ESP32 e inicia car-los GPS en el iPhone.');
 if(!navigator.geolocation)throw Error('GPS no disponible en este navegador.');
 say('Buscando tu posición…');
 await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(p=>{browserFix(p);resolve();},
  e=>reject(Error(e.code===1?'Permite el acceso a tu ubicación.':'No se pudo obtener el GPS. Vuelve a intentarlo.')),
  {enableHighAccuracy:true,maximumAge:2000,timeout:14000}));
 if(!fresh())throw Error('La ubicación es demasiado imprecisa para iniciar.');
 say('Ubicación recibida.');return fix.point;
}
function receive(point,course,speed,source,accuracy,time){
 if(!point.every(Number.isFinite)||!Number.isFinite(time)||Date.now()-time>8000||accuracy>65)return;
 fix={point,course,speed,source,accuracy,time};
 $('gps-source').textContent=source;$('speed').textContent=Math.round(Math.max(0,speed));
 if(navigating&&source==='Web'&&lastFixAt&&time>lastFixAt&&time-lastFixAt<5000)$('gps-rate').textContent=(1000/(time-lastFixAt)).toFixed(1);
 lastFixAt=time;
 if(!navigating){
   if(!route){gps=point;camera(true);}
   return;
 }
 if(!route)return;
 const match=projectOntoTrack(route.track,point,Math.max(0,progress-80),Math.min(route.track.distance,progress+1200));
 if(match&&match.error<=35){
   misses=0;
   gps=match.position;progress=Math.max(progress-3,match.distance);
   bearing=Number.isFinite(course)&&course>=0&&speed>5?course:routeLookaheadBearing(route.track,progress,14);
   adaptiveETA.add({at:time,speedKmh:speed,progressMeters:progress});
   if(mapReady)map.getSource('carlos-completed')?.setData(progressGeoJson());
   updateStats();camera();
   if(route.track.distance-progress<=10){
     if(watch!==null){navigator.geolocation.clearWatch(watch);watch=null;}
     say('Has llegado al destino.');return;
   }
   say(usingBoard?'Navegación activa · GPS del iPhone':'Navegación activa · Mantén esta página visible.');
 }else{
   gps=point;camera();say('Fuera de ruta. Comprobando tu posición…');
   if(++misses>=3&&!busy&&Date.now()-lastReroute>20000){
     lastReroute=Date.now();misses=0;setCurrent();
     calculate(point,selectedEndpoints.end,true);
   }
 }
}
async function start(replanned=false){
 if(!route||busy)return;
 const id=++transfer,selected=route;
 busy=true;controls();
 try{
   const point=await locate();
   if(id!==transfer||route!==selected)return;
   if(metersBetween(point,route.track.points[0])>80){
     if(replanned)throw Error('El GPS está lejos de la vía de salida. Busca una posición más precisa.');
     busy=false;navigating=true;setCurrent();
     return calculate(point,selectedEndpoints.end,true);
   }
   if(local){
     if(!link.ready)throw Error('Conecta el ESP32 para enviar la ruta.');
     say('Preparando calles y maniobras…');
     const lines=await streetLines(route.track,AbortSignal.timeout(8500)).catch(()=>[]);
     if(id!==transfer||selected!==route)return;
     const payload=encodeNavigation(route,lines,Number($('zoom').value),Number($('pitch').value));
     await link.upload(payload);
     if(id!==transfer)return;
     usingBoard=true;
     device('Ruta guardada en la placa · '+(payload.length/1024).toFixed(1)+' KB · '+(lines.length?'Calles cercanas incluidas':'Solo trazado y maniobras')+'. Mantén car-los GPS activo.');
   }else if(watch===null){
     watch=navigator.geolocation.watchPosition(browserFix,()=>say('Se ha perdido el GPS. Comprueba los permisos.'),{enableHighAccuracy:true,timeout:12000,maximumAge:1000});
   }
   navigating=true;
   if(fresh())receive(fix.point,fix.course,fix.speed,fix.source,fix.accuracy,fix.time);
   else say('Esperando posición GPS…');
 }catch(e){if(id===transfer){if(usingBoard)stop();navigating=false;say(e.message);}}
 finally{if(id===transfer){busy=false;controls();}}
}
const showOverview=initOverview(index=>{
 if(!routeOptions[index]||busy)return false;
 const resume=navigating;
 select(routeOptions[index]);
 if(resume)start();
},km);
const setCurrent=initPlaces(calculate,locate,changed);
setCurrent();
$('gas').onchange=$('live-route').onchange=()=>{
 if(!selectedEndpoints||!route)return;
 const moving=navigating&&fresh();
 if(moving)setCurrent();
 calculate(moving?fix.point:selectedEndpoints.start,selectedEndpoints.end,moving);
};
$('start-nav').onclick=()=>start();
$('stop-nav').onclick=stop;
$('zoom').oninput=e=>{$('zoom-label').textContent=Number(e.target.value).toFixed(1);camera(true);};
$('pitch').oninput=e=>{$('pitch-label').textContent=e.target.value+'°';camera(true);};
$('traffic-enabled').onchange=e=>{
  officialTraffic?.toggle(e.target.checked);
  if(e.target.checked)officialTraffic?.refresh(gps,{force:true});
};
$('device-ip').value=local?location.hostname:'';
$('connect').onclick=()=>{try{link.connect(location.hostname,$('device-token').value.trim());}catch(e){device(e.message);}};
$('disconnect').onclick=()=>{link.disconnect();device('Web desconectada. La placa conserva la ruta cargada.');$('wifi-status').textContent='ESP32 sin conectar';};
if(!local){
 for(const id of ['device-ip','device-token','connect','disconnect'])$(id).disabled=true;
 $('wifi-status').textContent='GPS web · Primer plano';
}
function tick(now){

 camera();
 if(now-lastTrafficCheck>15000){lastTrafficCheck=now;officialTraffic?.refresh(gps);}
 if(navigating&&route&&route.track.distance-progress>10&&!fresh()&&$('gps-source').textContent!=='—'){
   $('gps-source').textContent='—';$('speed').textContent='—';say('Sin GPS reciente en la web. Comprueba la conexión.');
 }
 requestAnimationFrame(tick);
}
controls();requestAnimationFrame(tick);
