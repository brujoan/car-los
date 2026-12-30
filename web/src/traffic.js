// Official SCT WMS overlay for car-los, not Google TrafficLayer.
// WMS supports EPSG:4326 (not MapLibre tile EPSG:3857), so request a
// bounded georeferenced image instead of misaligned web-mercator tiles.
const TRAFFIC_API='https://car-los.vercel.app/api/traffic';
const RADIUS_METERS=1100,MAX_AGE_MS=8*60*1000,MIN_RETRY_MS=25000;
const EMPTY='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
export function isCatalonia([lon,lat]){
 return Number.isFinite(lon)&&Number.isFinite(lat)&&lon>0&&lon<4.4&&lat>40.35&&lat<43.15;
}
export function boundsAround([lon,lat],meters=RADIUS_METERS){
 const dlat=meters/111132;
 const dlon=meters/(111320*Math.cos(lat*Math.PI/180));
 return [lon-dlon,lat-dlat,lon+dlon,lat+dlat];
}
export function corners([west,south,east,north]){
 return [[west,north],[east,north],[east,south],[west,south]];
}
export function separationMeters(a,b){
 const lat=(a[1]+b[1])/2*Math.PI/180;
 return Math.hypot((a[1]-b[1])*111132,(a[0]-b[0])*111320*Math.cos(lat));
}
// The SCT legend is blue=normal, green=intense, yellow=retentions,
// red=congestion, black=closed. Show only genuinely affected stretches;
// never invent all-yellow traffic on roads the service does not report.
export function classifySCT(r,g,b,a){
 if(a<55)return false;
 const yellow=r>130&&g>95&&b<Math.min(r,g)*0.82;
 const congested=r>130&&r>g*1.58&&r>b*1.5;
 const closure=Math.max(r,g,b)<58&&a>170;
 return yellow||congested||closure;
}
export function colorizeAffectedPixels(imageData){
 const pixels=imageData.data;let changed=0;
 for(let i=0;i<pixels.length;i+=4){
   if(classifySCT(pixels[i],pixels[i+1],pixels[i+2],pixels[i+3])){
     pixels[i]=255;pixels[i+1]=215;pixels[i+2]=34;
     pixels[i+3]=Math.min(255,Math.round(pixels[i+3]*0.92));
     changed++;
   }else{pixels[i+3]=0;}
 }
 return changed;
}
async function decodePNG(blob){
 if(typeof createImageBitmap==='function')return createImageBitmap(blob);
 const url=URL.createObjectURL(blob);
 try{const img=new Image();img.src=url;await img.decode();return img;}finally{URL.revokeObjectURL(url);}
}
async function trafficImage(blob){
 const image=await decodePNG(blob);
 const c=document.createElement('canvas');c.width=image.width;c.height=image.height;
 const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
 const frame=ctx.getImageData(0,0,c.width,c.height);
 const count=colorizeAffectedPixels(frame);
 ctx.putImageData(frame,0,0);
 if(typeof image.close==='function')image.close();
 return {url:c.toDataURL('image/png'),count};
}
export class OfficialTraffic{
 constructor(map,{status=()=>{}}={}){
   this.map=map;this.status=status;this.enabled=true;
   this.lastAttempt=0;this.lastSuccess=0;this.center=null;
   this.pending=false;this.lastCount=0;this.hasLayer=false;
 }
 toggle(value){
   this.enabled=!!value;
   if(this.hasLayer)this.map.setLayoutProperty('carlos-traffic','visibility',this.enabled?'visible':'none');
   this.status(this.enabled?'Consultando tráfico oficial…':'Tráfico oculto');
 }
 async refresh(point,{force=false}={}){
   if(!this.enabled||!this.map?.isStyleLoaded()||!isCatalonia(point))return false;
   const now=Date.now();
   if(this.pending||now-this.lastAttempt<MIN_RETRY_MS)return false;
   if(!force&&this.center&&separationMeters(this.center,point)<420
       &&now-this.lastSuccess<MAX_AGE_MS)return false;
   this.pending=true;this.lastAttempt=now;
   const box=boundsAround(point),params=new URLSearchParams({bbox:box.map(x=>x.toFixed(7)).join(',')});
   try{
     const response=await fetch(TRAFFIC_API+'?'+params.toString(),{cache:'default'});
     if(!response.ok)throw Error('HTTP '+response.status);
     const type=response.headers.get('content-type')||'';
     if(!type.includes('image/png'))throw Error('Respuesta no es PNG');
     const image=await trafficImage(await response.blob());
     const coords=corners(box);
     if(!this.map.getSource('carlos-traffic')){
       this.map.addSource('carlos-traffic',{type:'image',url:image.url,coordinates:coords});
       this.map.addLayer({id:'carlos-traffic',type:'raster',source:'carlos-traffic',
          paint:{'raster-opacity':0.98,'raster-fade-duration':0}},
          this.map.getLayer('carlos-outline')?'carlos-outline':undefined);
       this.hasLayer=true;
     }else{
       this.map.getSource('carlos-traffic').updateImage({url:image.url,coordinates:coords});
     }
     this.center=[...point];this.lastSuccess=Date.now();this.lastCount=image.count;
     this.status(image.count?'SCT · retenciones señaladas en amarillo · consulta reciente'
       :'SCT · no identifica retenciones en esta zona');
     return true;
   }catch(e){
     if(Date.now()-this.lastSuccess>12*60*1000&&this.hasLayer){
       this.map.setLayoutProperty('carlos-traffic','visibility','none');
     }
     this.status('Tráfico SCT no disponible · sin inventar incidencias ('+e.message+')');
     return false;
   }finally{this.pending=false;}
 }
}
