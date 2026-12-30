import {test} from 'node:test';
import assert from 'node:assert/strict';
import {routeGeometry,fromOSRM,metersBetween} from '../web/src/routing.js';
import {CameraFollower,shortestTurn,lerpBearing,routeLookaheadBearing,AdaptiveETA} from '../web/src/motion.js';
import {drawNavigationHUD,compactDistance} from '../web/src/hud.js';
import {nearestColor,PALETTE,rgbaTo4bpp,PACKED_BYTES,packBits,unpackBits} from '../web/src/protocol.js';
test('no discontinuity at 360 degrees',()=>{
 assert.equal(shortestTurn(359,1),2);assert.equal(shortestTurn(1,359),-2);
 assert.ok(lerpBearing(359,1,0.5)<2);
});
test('camera moves smoothly with 60 frame updates and 1 Hz GPS',()=>{
 const c=new CameraFollower({position:[2,41],bearing:355});
 c.target([2.001,41.001],5);let lastAngle=c.bearing,previous=c.position[0];
 for(let k=0;k<60;k++){const v=c.step(1/60);
  assert.ok(v.position[0]>=previous);assert.ok(Math.abs(shortestTurn(lastAngle,v.bearing))<2);
  previous=v.position[0];lastAngle=v.bearing;
 }
 assert.ok(c.position[0]>2.0009&&c.position[0]<2.001);
});
test('curve lookahead gradually anticipates a 90 degree bend',()=>{
 const track=routeGeometry([[2,41],[2.001,41],[2.001,41.001]]);
 const corner=track.cumulative[1];
 const headings=[-15,-8,-2,2,8,15].map(offset=>routeLookaheadBearing(track,corner+offset,20));
 for(let k=1;k<headings.length;k++)assert.ok(shortestTurn(headings[k-1],headings[k])<30);
});
test('HUD does not wipe the underlying map or paint a solid top quarter',()=>{
 const operations=[];
 const context=new Proxy({}, {get(t,k){if(k in t)return t[k];return (...args)=>operations.push([k,...args]);},
  set(t,k,v){t[k]=v;return true;}});
 drawNavigationHUD(context,{distance:230,text:'Gira derecha',turn:{modifier:'right'}});
 assert.ok(operations.some(x=>x[0]==='fillText'));
 assert.equal(operations.filter(x=>x[0]==='clearRect'||x[0]==='fillRect').length,0);
});
test('roads route and text survive 16-color quantization and PackBits roundtrip',()=>{
 const a=[nearestColor(6,7,10),nearestColor(170,66,79),
    nearestColor(255,45,57),nearestColor(246,242,242)];
 assert.equal(new Set(a).size,4);assert.equal(PALETTE.length,16);
 const data=new Uint8ClampedArray(240*240*4);
 const colors=[[6,7,10],[170,66,79],[255,45,57],[246,242,242]];
 for(let i=0;i<240*240;i++){const c=colors[Math.floor((i%240)/60)];data.set([...c,255],i*4);}
 const packed=rgbaTo4bpp(data);assert.equal(packed.length,PACKED_BYTES);
 assert.deepEqual(unpackBits(packBits(packed)),packed);
});
test('ETA only adapts after 18s of observed GPS progress',()=>{
 const e=new AdaptiveETA(),track=routeGeometry([[2,41],[2.01,41]]),route={track,seconds:90};
 assert.equal(e.calculate(route,20,90000).mode,'base');
 for(let sec=0;sec<=60;sec+=5)e.add({at:100000+sec*1000,speedKmh:15,progressMeters:20+sec*2.5});
 const t=e.calculate(route,170,160000);assert.equal(t.mode,'observed');
 assert.ok(t.seconds>t.reference);
});
test('HUD compact labels fit 240x240',()=>{
 assert.equal(compactDistance(35),'35 m');assert.equal(compactDistance(110),'110 m');
 assert.equal(compactDistance(1240),'1.2 km');
});
test('OSRM alternative retains real vertices and is not a fabricated straight line',()=>{
 const coords=[[2.1568,41.3745],[2.1590,41.3760],[2.1613,41.3760],[2.1620,41.3780]];
 const len=coords.slice(1).reduce((s,c,i)=>s+metersBetween(coords[i],c),0);
 const route={distance:len,duration:190,geometry:{type:'LineString',coordinates:coords},
 legs:[{steps:[{distance:len/2,name:'inicio',maneuver:{type:'depart'}},
  {distance:len/2,name:'final',maneuver:{type:'turn',modifier:'right'}}]}]};
 const alt={...route,duration:230,geometry:{type:'LineString',
  coordinates:[coords[0],[2.1568,41.3760],[2.1600,41.3760],coords[3]]}};
 alt.distance=alt.geometry.coordinates.slice(1).reduce((s,c,i)=>s+metersBetween(alt.geometry.coordinates[i],c),0);
 const result=fromOSRM({code:'Ok',routes:[route,alt]},coords[0],coords.at(-1));
 assert.equal(result.alternatives.length,1);assert.ok(result.alternatives[0].track.points.length>2);
});

test('HUD leaves the complete map visible while preserving large readable text',()=>{
 const ops=[];
 const ctx=new Proxy({}, {get(obj,key){if(key in obj)return obj[key];return (...args)=>ops.push([key,...args]);},
  set(obj,key,val){obj[key]=val;return true;}});
 drawNavigationHUD(ctx,{distance:170,text:'Gira a la izquierda · Carrer de Calàbria',
   turn:{type:'turn',modifier:'left'}});
 assert.ok(!ops.some(op=>['roundRect','fillRect','fill','clearRect'].includes(op[0])), 'no opaque HUD block');
 const txt=ops.filter(op=>op[0]==='fillText');
 assert.deepEqual(txt.map(x=>x[1]),['170 m','Gira a la izquierda','Carrer de Calàbria']);
 assert.equal(txt.length,3);
 assert.equal(ops.filter(op=>op[0]==='strokeText').length,3,'halo ensures 240px contrast');
});
test('road tint layer stacks above basemap roads and below road labels',()=>{
 const before=layers=>layers.find(l=>l.id==='highway_name_other')?.id
  ||layers.find(l=>l.type==='symbol'&&l['source-layer']==='transportation_name')?.id;
 const layers=[{id:'road_pier',type:'line'},{id:'early_symbol',type:'symbol'},
  {id:'highway_secondary',type:'line'},{id:'building',type:'fill-extrusion'},
  {id:'highway_name_other',type:'symbol','source-layer':'transportation_name'}];
 assert.equal(before(layers),'highway_name_other');
 assert.ok(layers.findIndex(l=>l.id==='highway_secondary')<layers.findIndex(l=>l.id===before(layers)));
});
test('road highlight colors remain distinct from route in the real 16-color TFT palette',()=>{
 const color=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
 const indices=['#cf6873','#b8515c','#ad4a54','#9a3743','#ff2734']
   .map(hex=>nearestColor(...color(hex)));
 assert.deepEqual(indices,[9,7,7,6,8]);
 assert.ok(indices[3]!==indices[4], 'service streets differ from active navigation route');
});
