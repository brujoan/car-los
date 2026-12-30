// car-los routing core. Coordinate order for geometry is always [longitude, latitude].
// Free public endpoints are community demo services, not production SLAs.
export const ROUTE_PRESETS = Object.freeze({
  cross: {name:"Sants → Sagrada Família", start:[2.1379,41.3781], end:[2.1744,41.4036]},
  barcelona: {name:'Poble-sec → Plaça Catalunya', start:[2.1568,41.3745], end:[2.1701,41.3870]},
  coast: {name:'Barceloneta → Port Olímpic', start:[2.1892,41.3763], end:[2.1995,41.3858]},
  sants: {name:'Plaça Espanya → Sants', start:[2.1491,41.3750], end:[2.1379,41.3781]},
  eixample: {name:'Sagrada Família → Arc de Triomf', start:[2.1744,41.4036], end:[2.1805,41.3913]},
});
const RAD=Math.PI/180;
export const pointOK=p=>Array.isArray(p)&&p.length===2&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90;
export function metersBetween(a,b){
  if(!pointOK(a)||!pointOK(b))return Infinity;
  const mean=(a[1]+b[1])*.5*RAD;
  return Math.hypot((a[1]-b[1])*111132.92,(a[0]-b[0])*111320*Math.cos(mean));
}
export function bearingBetween(a,b){
  const lat=(a[1]+b[1])*.5*RAD;
  return (Math.atan2((b[0]-a[0])*Math.cos(lat),b[1]-a[1])*180/Math.PI+360)%360;
}
export function routeGeometry(coords){
  if(!Array.isArray(coords)||coords.length<2||coords.length>100000||!coords.every(pointOK))throw Error('Geometría de ruta inválida');
  const points=[...coords.map(p=>[p[0],p[1]])].filter((p,i,all)=>i===0||metersBetween(p,all[i-1])>0.02);
  if(points.length<2)throw Error('La ruta no tiene recorrido');
  const cumulative=[0];
  for(let i=1;i<points.length;i++)cumulative.push(cumulative[i-1]+metersBetween(points[i-1],points[i]));
  return {points,cumulative,distance:cumulative.at(-1)};
}
export function atDistance(track,meters){
  const target=Math.max(0,Math.min(track.distance,Number.isFinite(meters)?meters:0));
  let lo=1,hi=track.points.length-1;
  while(lo<hi){const mid=(lo+hi)>>1;if(track.cumulative[mid]<target)lo=mid+1;else hi=mid;}
  const i=lo,prev=track.cumulative[i-1],segment=track.cumulative[i]-prev;
  const t=segment>0?(target-prev)/segment:0,a=track.points[i-1],b=track.points[i];
  return {position:[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t],bearing:bearingBetween(a,b),remaining:track.distance-target,index:i,progress:target};
}
// Returns a monotonically increasing distance along the route, not a beeline to the GPS fix.
export function projectOntoTrack(track,position,minDistance=0,maxDistance=Infinity){
  if(!pointOK(position))return null;
  let nearest=null;const lat=position[1]*RAD;
  for(let i=1;i<track.points.length;i++){
    const d0=track.cumulative[i-1],d1=track.cumulative[i];
    if(d1<minDistance-25||d0>maxDistance+25)continue;
    const a=track.points[i-1],b=track.points[i];
    const dx=(b[0]-a[0])*111320*Math.cos(lat),dy=(b[1]-a[1])*111132.92;
    const px=(position[0]-a[0])*111320*Math.cos(lat),py=(position[1]-a[1])*111132.92;
    const t=Math.max(0,Math.min(1,(px*dx+py*dy)/Math.max(1e-8,dx*dx+dy*dy)));
    const error=Math.hypot(px-t*dx,py-t*dy),distance=d0+(d1-d0)*t;
    if(!nearest||error<nearest.error)nearest={distance,error,position:[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])],bearing:bearingBetween(a,b)};
  }
  return nearest;
}
function verifyRoute(coords,distance,start,end){
  const track=routeGeometry(coords);
  if(!Number.isFinite(distance)||distance<10||distance>400000)throw Error('Distancia inválida del servicio de rutas');
  if(metersBetween(track.points[0],start)>250||metersBetween(track.points.at(-1),end)>250)throw Error('El servicio ha desviado demasiado el origen o destino');
  // Avoid accidentally treating a straight-line interpolation as a real street route.
  if(distance>600&&track.points.length<4)throw Error('Trazado demasiado simplificado: no se puede validar como ruta de calles');
  const ratio=track.distance/distance;
  if(ratio<0.7||ratio>1.3)throw Error('Geometría y distancia del servicio no coinciden');
  return track;
}
export function osrmInstructions(steps,distance){
  if(!Array.isArray(steps)||!steps.length)throw Error('La ruta no trae maniobras');
  let travelled=0;
  const turns=[];
  for(let i=0;i<steps.length;i++){
    const s=steps[i],m=s.maneuver||{};
    if(i>0){
      const type=m.type||'continue';
      if(!['notification','new name'].includes(type))turns.push({at:Math.min(distance,travelled),type,modifier:m.modifier||'straight',name:s.name||s.ref||'',exit:m.exit||null});
    }
    travelled+=Number.isFinite(s.distance)?Math.max(0,s.distance):0;
  }
  if(turns.length===0||turns.at(-1).type!=='arrive')turns.push({at:distance,type:'arrive',modifier:'straight',name:''});
  turns.sort((a,b)=>a.at-b.at);
  return turns;
}
export function fromOSRM(data,start,end){
  if(data?.code!=='Ok'||!Array.isArray(data.routes)||!data.routes[0])throw Error(data?.message||'No se encontró una ruta en coche');
  const r=data.routes[0];
  if(!r.geometry||r.geometry.type!=='LineString')throw Error('El servicio no devolvió una ruta de calles');
  const track=verifyRoute(r.geometry.coordinates,r.distance,start,end);
  const steps=r.legs?.flatMap(leg=>leg.steps||[])||[];
  const primary={track,meters:r.distance,seconds:r.duration,
    maneuvers:osrmInstructions(steps,r.distance).map(m=>({...m,at:m.at*track.distance/r.distance})),
    provider:'OSRM / OpenStreetMap'};
  // OSRM alternatives are real separate road-network routes, never beelines.
  if(data.routes.length>1){
    primary.alternatives=data.routes.slice(1,4).flatMap(option=>{
      try{
        const alternate=fromOSRM({code:'Ok',routes:[option]},start,end);
        // Reject duplicates and tiny deviations; they make confusing UI options.
        const difference=Math.abs(alternate.track.distance-primary.track.distance);
        return (difference<5 && alternate.track.points.length===primary.track.points.length)?[]:[alternate];
      }catch{return [];}
    });
  }
  return primary;
}
// Valhalla encodes its route with polyline6 (latitude first, precision 1e6).
export function decodePolyline6(encoded){
  if(typeof encoded!=='string'||encoded.length>2000000)throw Error('Polyline6 inválida');
  let index=0,lat=0,lon=0,coords=[];
  const decode=()=>{
    let shift=0,result=0,byte;
    do{if(index>=encoded.length||shift>30)throw Error('Polyline6 truncada');byte=encoded.charCodeAt(index++)-63;result|=(byte&31)<<shift;shift+=5;}while(byte>=32);
    return (result&1)?~(result>>1):(result>>1);
  };
  while(index<encoded.length){lat+=decode();lon+=decode();coords.push([lon/1e6,lat/1e6]);}
  return coords;
}
export function fromValhalla(data,start,end){
  const trip=data?.trip,legs=trip?.legs;
  if(trip?.status!==0||!Array.isArray(legs)||!legs.length)throw Error(trip?.status_message||'Valhalla no encontró ruta');
  const coords=decodePolyline6(legs[0].shape);
  const meters=Number(trip.summary?.length)*1000;
  const track=verifyRoute(coords,meters,start,end);
  const turns=[];
  for(const leg of legs){for(const m of leg.maneuvers||[]){
    const i=Math.min(track.cumulative.length-1,Math.max(0,Number(m.begin_shape_index)||0));
    turns.push({at:track.cumulative[i],type:m.type===4?'arrive':(m.type===8?'turn':'continue'),modifier:'straight',name:m.street_names?.[0]||'',instruction:m.instruction||''});
  }}
  if(!turns.length)throw Error('Valhalla no devolvió maniobras');
  turns.push({at:track.distance,type:'arrive',modifier:'straight',name:''});
  return {track,meters,seconds:Number(trip.summary?.time)||0,maneuvers:turns.sort((a,b)=>a.at-b.at),provider:'Valhalla / OpenStreetMap'};
}
export function instructionText(turn){
  if(!turn)return 'Sigue la ruta';
  if(turn.instruction)return turn.instruction;
  const road=turn.name?` · ${turn.name}`:'';
  switch(turn.type){
    case 'arrive':return 'Llegada al destino';
    case 'depart':return 'Inicia la marcha'+road;
    case 'roundabout':return 'Entra en la rotonda'+(turn.exit?` · salida ${turn.exit}`:'');
    case 'exit roundabout':return 'Sal de la rotonda'+road;
    case 'merge':return 'Incorpórate'+road;
    case 'on ramp':return 'Toma el acceso'+road;
    case 'off ramp':return 'Toma la salida'+road;
    case 'fork':return 'Mantente '+(turn.modifier?.includes('left')?'a la izquierda':'a la derecha')+road;
    case 'end of road':case 'turn':return 'Gira '+(turn.modifier?.includes('left')?'a la izquierda':turn.modifier?.includes('right')?'a la derecha':'y continúa')+road;
    default:return 'Continúa'+road;
  }
}
export function nextManeuver(result,progress){
  const next=result?.maneuvers?.find(m=>m.at>progress+2)||result?.maneuvers?.at(-1);
  return {turn:next,distance:next?Math.max(0,next.at-progress):0,text:instructionText(next)};
}
const OSRM='https://router.project-osrm.org/route/v1/driving/';
const VALHALLA='https://valhalla1.openstreetmap.de/route';
let lastRequestedAt=0;
let activeRequest=null;
// One outstanding route at a time; OSRM demo fair-use <= 1 request/sec.
export async function fetchRoadRoute(start,end,{signal,fetchImpl=fetch}={}){
  if(!pointOK(start)||!pointOK(end)||metersBetween(start,end)<15)throw Error('Selecciona dos puntos distintos');
  if(activeRequest) activeRequest.abort();
  const controller=new AbortController();activeRequest=controller;
  if(signal)signal.addEventListener('abort',()=>controller.abort(),{once:true});
  const errors=[];
  try{
    // Avoid hammering the public demo if the user taps controls repeatedly.
    const delay=Math.max(0,1050-(Date.now()-lastRequestedAt));
    if(delay)await new Promise(r=>setTimeout(r,delay));
    if(controller.signal.aborted)throw new DOMException('Cancelado','AbortError');
    lastRequestedAt=Date.now();
    const source=[start,end].map(p=>p.join(',')).join(';');
    const url=`${OSRM}${source}?overview=full&geometries=geojson&steps=true&alternatives=3`;
    try{
      const res=await fetchWithTimeout(fetchImpl,url,controller.signal);
      if(!res.ok)throw Error(`OSRM HTTP ${res.status}`);
      return fromOSRM(await res.json(),start,end);
    }catch(e){if(controller.signal.aborted)throw e;errors.push(`OSRM: ${e.message}`);}
    // A second independent free service; never replace failure with a straight line.
    const q={locations:[{lat:start[1],lon:start[0]},{lat:end[1],lon:end[0]}],costing:'auto',units:'kilometers',directions_options:{units:'kilometers',language:'es-ES'}};
    try{
      const url=`${VALHALLA}?json=${encodeURIComponent(JSON.stringify(q))}`;
      const res=await fetchWithTimeout(fetchImpl,url,controller.signal);
      if(!res.ok)throw Error(`Valhalla HTTP ${res.status}`);
      return fromValhalla(await res.json(),start,end);
    }catch(e){if(controller.signal.aborted)throw e;errors.push(`Valhalla: ${e.message}`);}
    throw Error(`Sin rutas disponibles. ${errors.join(' · ')}`);
  }finally{if(activeRequest===controller)activeRequest=null;}
}
async function fetchWithTimeout(fetchImpl,url,signal){
  const controller=new AbortController();const onAbort=()=>controller.abort();signal.addEventListener('abort',onAbort,{once:true});
  const timeout=setTimeout(()=>controller.abort(),11000);
  try{return await fetchImpl(url,{signal:controller.signal,headers:{'Accept':'application/json'}});}
  finally{clearTimeout(timeout);signal.removeEventListener('abort',onAbort);}
}
export const coordsFromInput=(text)=>{const a=text.split(',').map(s=>Number(s.trim()));if(a.length!==2||a.some(n=>!Number.isFinite(n))||Math.abs(a[0])>90||Math.abs(a[1])>180)throw Error('Introduce latitud,longitud válidas');return[a[1],a[0]];};

export function fromTomTom(routes,start,end){
  const options=[];
  for(const r of routes.slice(0,3)){
    try{
      const {lengthInMeters:meters,travelTimeInSeconds:seconds,trafficDelayInSeconds:delay}=r.summary;
      if(!(Number.isFinite(seconds)&&seconds>0)||r.legs.length!==1)continue;
      const coords=r.legs[0].points.map(p=>[p.longitude,p.latitude]);
      const track=verifyRoute(coords,meters,start,end);
      const maneuvers=[];
      for(const step of r.guidance.instructions){
        const at=step.routeOffsetInMeters,code=step.maneuver||'';
        if(!Number.isFinite(at)||at<1||at>=meters-1||step.instructionType==='LOCATION_ARRIVAL')continue;
        const modifier=code.includes('LEFT')?'left':code.includes('RIGHT')?'right':'straight';
        const type=code.includes('ROUNDABOUT')?'roundabout':modifier==='straight'?'continue':'turn';
        const instruction=step.message?.replace(/^(.{1,26})\s(?=\S)/,'$1 · ');
        maneuvers.push({at:at*track.distance/meters,modifier,type,name:step.street||'',instruction});
      }
      maneuvers.push({at:track.distance,type:'arrive',modifier:'straight'});
      const jams=[];
      for(const section of r.sections||[]){
        const {startPointIndex:a,endPointIndex:b}=section;
        if(section.sectionType==='TRAFFIC'&&(section.delayInSeconds>0||section.simpleCategory==='JAM')&&
           Number.isInteger(a)&&Number.isInteger(b)&&a>=0&&a<b&&b<coords.length)jams.push(coords.slice(a,b+1));
      }
      options.push({track,meters,seconds,maneuvers,jams,delay:Number.isFinite(delay)?delay:null,provider:'TomTom',live:true});
    }catch{ /* Ignore incomplete alternatives. */ }
  }
  if(!options.length)throw Error('Ruta de TomTom incompleta');
  options.sort((a,b)=>a.seconds-b.seconds);
  return {...options[0],alternatives:options.slice(1)};
}
export async function planRoute(start,end,live,avoid=[]){
  if((!live&&!avoid.length)||metersBetween(start,end)<15)return fetchRoadRoute(start,end);
  let reason='TomTom no disponible';
  try{
    const reply=await fetch(new URL('/api/route',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({start,end,live,avoid}),signal:AbortSignal.timeout(10000)});
    const data=await reply.json().catch(()=>({}));
    if(reply.ok){
      const result=fromTomTom(data.routes,start,end);
      if(!live)for(const r of [result,...result.alternatives]){
        r.live=false;r.delay=null;r.jams=[];
      }
      return result;
    }
    if(data.error==='missing_key')reason='Falta configurar la clave de TomTom';
    if(data.error==='access')reason='TomTom rechazó la clave o el acceso a Routing';
    if(reply.status===429)reason='Límite de consultas de TomTom';
  }catch{}
  if(avoid.length)throw Error('Gas · No se pudo obtener un desvío verificado. '+reason);
  const result=await fetchRoadRoute(start,end);
  result.fallback=reason;
  return result;
}

