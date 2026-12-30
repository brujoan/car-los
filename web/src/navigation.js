import {VectorTile,Pbf} from '../vendor/vector.js';
import {instructionText,atDistance} from './routing.js';

const rad=Math.PI/180;
function axes([lon,lat]){
  const m=111320*Math.cos(lat*rad);
  return ([x,y])=>[(x-lon)*m,(y-lat)*111132.92];
}
// Download a bounded corridor of OpenFreeMap road geometry once per selected trip.
export async function streetLines(track,signal){
  const n=16384,xy=axes(track.points[0]),tiles=new Map(),cells=new Set();
  for(let d=0;d<=Math.min(45000,track.distance+50);d+=50){
    const p=atDistance(track,d).position,[x,y]=xy(p);
    const i=Math.floor(x/100),j=Math.floor(y/100);
    for(let a=-2;a<=2;a++)for(let b=-2;b<=2;b++)cells.add([i+a,j+b].join());
    const tx=(p[0]+180)*n/360,ty=(1-Math.asinh(Math.tan(p[1]*rad))/Math.PI)*n/2;
    for(let a=Math.floor(tx-.1);a<=tx+.1;a++)for(let b=Math.floor(ty-.1);b<=ty+.1;b++)
      if(tiles.size<16)tiles.set(a+'/'+b,[a,b]);
  }
  const lines=[],seen=new Set();
  async function load([a,b]){
    const res=await fetch('https://tiles.openfreemap.org/planet/latest/14/'+a+'/'+b+'.pbf',{signal});
    if(!res.ok)return;
    const layer=new VectorTile(new Pbf(new Uint8Array(await res.arrayBuffer()))).layers.transportation;
    if(!layer)return;
    const coords=p=>xy([(a+p.x/layer.extent)*360/n-180,Math.atan(Math.sinh(Math.PI*(1-2*(b+p.y/layer.extent)/n)))/rad]).map(Math.round);
    for(let i=0;i<layer.length;i++){
      const f=layer.feature(i);
      if(f.type!==2||!['motorway','trunk','primary','secondary','tertiary','minor','residential','service','unclassified','living_street'].includes(f.properties.class))continue;
      for(const path of f.loadGeometry()){
        let last=coords(path[0]);
        for(let k=1;k<path.length;k++){
          const next=coords(path[k]),[x,y]=last,[u,v]=next;
          if(k<path.length-1&&Math.hypot(u-x,v-y)<8)continue;
          last=next;
          if(Math.max(Math.abs(x),Math.abs(y),Math.abs(u),Math.abs(v))>32760)continue;
          if(!cells.has([Math.floor((x+u)/200),Math.floor((y+v)/200)].join()))continue;
          const key=[x,y,u,v].join();
          if(!seen.has(key)){seen.add(key);lines.push([x,y,u,v]);}
        }
      }
    }
  }
  const queue=[...tiles.values()];
  await Promise.all(Array.from({length:4},async()=>{
    while(queue.length&&!signal.aborted){try{await load(queue.shift());}catch{}}
  }));
  return lines;
}
export function encodeNavigation(route,lines,zoom,pitch){
  const {track,maneuvers}=route,points=track.points;
  const fixed=24+points.length*12+maneuvers.length*32;
  if(fixed>49152)throw Error('Ruta demasiado detallada para la placa. Divide el trayecto en etapas.');
  const count=Math.min(lines.length,Math.floor((49152-fixed)/8));
  const data=new Uint8Array(fixed+count*8),view=new DataView(data.buffer);
  const [lon,lat]=points[0],xy=axes(points[0]);
  data.set([78,65,86,56]);
  view.setUint16(4,points.length,true);view.setUint16(6,maneuvers.length,true);view.setUint16(8,count,true);
  data[10]=pitch;
  view.setInt32(12,Math.round(lon*1e6),true);view.setInt32(16,Math.round(lat*1e6),true);
  view.setFloat32(20,512*2**zoom/(40075016.69*Math.cos(lat*rad)),true);
  let offset=24;
  const jams=new Set((route.jams||[]).flatMap(path=>path.slice(1).map(p=>p.join())));
  points.forEach((point,i)=>{
    const [x,y]=xy(point);
    view.setFloat32(offset,x,true);view.setFloat32(offset+4,y,true);
    view.setFloat32(offset+8,track.cumulative[i]*(jams.has(point.join())?-1:1),true);offset+=12;
  });
  for(const turn of maneuvers){
    view.setFloat32(offset,turn.at,true);
    const mod=turn.modifier||'';
    data[offset+4]=turn.type==='arrive'?4:turn.type==='roundabout'?3:mod.includes('left')?1:mod.includes('right')?2:0;
    const label=(turn.name||instructionText(turn)).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^ -~]/g,' ').slice(0,26);
    data.set(new TextEncoder().encode(label),offset+5);offset+=32;
  }
  for(let i=0;i<count;i++)for(const value of lines[Math.floor(i*lines.length/count)]){
    view.setInt16(offset,value,true);offset+=2;
  }
  return data;
}
