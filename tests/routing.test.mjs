import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ROUTE_PRESETS,routeGeometry,atDistance,projectOntoTrack,metersBetween,fromOSRM,fromValhalla,decodePolyline6,osrmInstructions,nextManeuver,instructionText,coordsFromInput,fetchRoadRoute} from '../web/src/routing.js';
const A=[2.1568,41.3745];
const B=[2.1590,41.3760];
const C=[2.1613,41.3760];
const D=[2.1620,41.3780];
const sample=[A,B,C,D];
const length=routeGeometry(sample).distance;
const osrm={code:'Ok',routes:[{distance:length,duration:190,geometry:{type:'LineString',coordinates:sample},legs:[{steps:[
 {name:'Carrer inicial',distance:metersBetween(A,B),maneuver:{type:'depart',modifier:'straight'}},
 {name:'Carrer transversal',distance:metersBetween(B,C),maneuver:{type:'turn',modifier:'right'}},
 {name:'Carrer final',distance:metersBetween(C,D),maneuver:{type:'turn',modifier:'left'}},
 {name:'',distance:0,maneuver:{type:'arrive',modifier:'straight'}}
 ]}]}]};
// Encode to test Valhalla polyline6 fallback deterministically.
function encode6(points){let output='',lat=0,lon=0;const push=v=>{let i=v<0?~(v<<1):(v<<1);while(i>=32){output+=String.fromCharCode((32|(i&31))+63);i>>=5;}output+=String.fromCharCode(i+63);};for(const p of points){const x=Math.round(p[1]*1e6),y=Math.round(p[0]*1e6);push(x-lat);push(y-lon);lat=x;lon=y;}return output;}

test('all four preset journeys have independent start/end, no fabricated route geometry',()=>{
 assert.equal(Object.keys(ROUTE_PRESETS).length,4);
 for(const p of Object.values(ROUTE_PRESETS)){assert.ok(metersBetween(p.start,p.end)>250);assert.equal(p.start.length,2);}
});
test('route shape and cumulative distance preserve actual corners, not a beeline',()=>{
 const t=routeGeometry(sample);assert.equal(t.points.length,4);assert.ok(t.distance>metersBetween(A,D));
 assert.ok(metersBetween(atDistance(t,t.cumulative[1]).position,B)<0.001);
 assert.ok(metersBetween(atDistance(t,t.cumulative[2]).position,C)<0.001);
 assert.ok(metersBetween(atDistance(t,t.distance).position,D)<0.001);
 assert.ok(metersBetween(atDistance(t,t.distance/2).position,A)>1);
});
test('GPS snap projects onto route street and does not jump to another block',()=>{
 const track=routeGeometry(sample);
 const near=[B[0]+0.000035,B[1]+0.00002];
 const snapped=projectOntoTrack(track,near);
 assert.ok(snapped.error<10);
 assert.ok(snapped.distance>=0&&snapped.distance<=track.distance);
 assert.ok(metersBetween(snapped.position,near)<10);
 assert.equal(projectOntoTrack(track,[2.19,41.40]).error>100,true);
});
test('OSRM route yields turn names, distance and arrival from real street steps',()=>{
 const r=fromOSRM(osrm,A,D);assert.equal(r.provider,'OSRM / OpenStreetMap');
 assert.ok(r.track.points.length===4);assert.ok(r.maneuvers.some(m=>m.type==='turn'&&m.name==='Carrer transversal'));
 assert.match(instructionText(r.maneuvers.find(m=>m.type==='turn')),/derecha/);
 assert.ok(nextManeuver(r,10).distance>0);
 assert.equal(nextManeuver(r,r.track.distance).turn.type,'arrive');
});
test('reject straight-line pseudo-routes and unrelated road geometry',()=>{
 const bad=structuredClone(osrm);bad.routes[0].geometry.coordinates=[A,D];
 assert.throws(()=>fromOSRM(bad,A,D),/simplificado|coinciden/);
 bad.routes[0].geometry.coordinates=sample.map(p=>[p[0]+0.03,p[1]]);
 assert.throws(()=>fromOSRM(bad,A,D),/desviado/);
});
test('Valhalla polyline6 route parses correctly with Spanish turns',()=>{
 const encoded=encode6(sample);assert.deepEqual(decodePolyline6(encoded),sample.map(p=>[Number(p[0].toFixed(6)),Number(p[1].toFixed(6))]));
 const json={trip:{status:0,summary:{length:length/1000,time:190},legs:[{shape:encoded,maneuvers:[{type:1,begin_shape_index:0,instruction:'Inicio'},{type:10,begin_shape_index:2,instruction:'Gira a la derecha'}]}]}};
 const route=fromValhalla(json,A,D);assert.equal(route.provider,'Valhalla / OpenStreetMap');
 assert.ok(route.maneuvers.some(m=>m.instruction==='Gira a la derecha'));
 assert.ok(route.maneuvers.at(-1).type==='arrive');
});
test('three simulated actual street trips do not leave their road geometry at any animation step',()=>{
 const routes=[sample,[A,[A[0]+0.001,A[1]],B,C,D],[A,[A[0],A[1]+0.001],B,C,D]];
 for(const coords of routes){const t=routeGeometry(coords);for(let i=0;i<=150;i++){
   const state=atDistance(t,t.distance*i/150),snap=projectOntoTrack(t,state.position);
   assert.ok(snap.error<0.25,`off street by ${snap.error}m`);
   assert.ok(snap.distance>=0&&snap.distance<=t.distance);
 }}
});
test('bad coordinates rejected',()=>{
 assert.deepEqual(coordsFromInput('41.3745, 2.1568'),A);
 assert.throws(()=>coordsFromInput('100, 2.1'));
 assert.throws(()=>routeGeometry([]));
});
test('routing fails closed: OSRM and Valhalla errors never emit a straight line',async()=>{
 const mock=async()=>({ok:false,status:503});
 await assert.rejects(()=>fetchRoadRoute(A,D,{fetchImpl:mock}),/Sin rutas disponibles/);
});
test('routing falls back to Valhalla if OSRM fails',async()=>{
 const route={trip:{status:0,summary:{length:length/1000,time:190},legs:[{shape:encode6(sample),maneuvers:[{type:1,begin_shape_index:0,instruction:'Inicio'}]}]}};
 let calls=[];
 const mock=async url=>{calls.push(url);return url.includes('router.project-osrm.org')?{ok:false,status:503}:{ok:true,json:async()=>route};};
 const r=await fetchRoadRoute(A,D,{fetchImpl:mock});assert.equal(r.provider,'Valhalla / OpenStreetMap');assert.equal(calls.length,2);
});