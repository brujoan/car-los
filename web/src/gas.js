// Local WGS84 tangent plane at each marker. Test entire road segments, including endpoints.
export function conflicts(points,markers){
  const hits=[];
  for(const marker of markers){
    const [lon,lat]=marker,rad=Math.PI/180,phi=lat*rad;
    const den=1-0.00669437999*Math.sin(phi)**2;
    const sx=rad*6378137*Math.cos(phi)/Math.sqrt(den),sy=rad*6335439.327/den**1.5;
    let x=(points[0][0]-lon)*sx,y=(points[0][1]-lat)*sy;
    for(let i=0;i<points.length;i++){
      const u=(points[i][0]-lon)*sx,v=(points[i][1]-lat)*sy;
      if(!(x>20&&u>20||x< -20&&u< -20||y>20&&v>20||y< -20&&v< -20)){
        const dx=u-x,dy=v-y,len=dx*dx+dy*dy;
        const t=len?Math.max(0,Math.min(1,-(x*dx+y*dy)/len)):0;
        if((x+t*dx)**2+(y+t*dy)**2<=400){hits.push(marker);break;}
      }
      x=u;y=v;
    }
  }
  return hits;
}
export async function gasPlan(start,end,plan,retry,active){
  let markers;
  try{
    const res=await fetch(new URL('/api/gas',import.meta.url),{signal:AbortSignal.timeout(10000)});
    if(!res.ok)throw Error();
    markers=(await res.json()).points;
    if(!markers?.length)throw Error();
  }catch{throw Error('Gas · No se pudo comprobar el mapa. Vuelve a intentarlo.');}
  if(conflicts([start],markers).length||conflicts([end],markers).length)
    throw Error('Gas · Origen o destino dentro de un radio de 20 m. Cambia la ubicación.');
  if(!active())return;
  let result=await plan();
  const blocked=new Map();
  for(let attempt=0;attempt<=3;attempt++){
    if(!active())return;
    const previous=blocked.size,allowed=[];
    for(const option of [result,...(result.alternatives||[])]){
      const hits=conflicts(option.track.points,markers);
      for(const point of hits)blocked.set(point.join(','),point);
      if(!hits.length)allowed.push(option);
    }
    if(allowed.length){
      const fallback=result.fallback;
      for(const r of allowed){delete r.alternatives;r.checkedMarkers=markers.length;}
      return {...allowed[0],alternatives:allowed.slice(1),fallback,gasMarkers:markers};
    }
    // TomTom accepts ten avoidance rectangles. Always check the full set again.
    if(attempt===3||previous===blocked.size)break;
    result=await retry([...blocked.values()].slice(0,10));
  }
  throw Error('Gas · No se encontró una ruta que respete los 20 m. Prueba otro origen o destino.');
}
