import test from 'node:test';
import assert from 'node:assert/strict';
import {markers} from '../web/api/gas.js';
import {conflicts,gasPlan} from '../web/src/gas.js';
test('distance to entire segment and endpoints',()=>{
 const path=[[-.001,0],[.001,0]], m=1/110574.276;
 assert.equal(conflicts(path,[[0,19.99*m],[0,20.01*m]]).length,1);
 assert.equal(conflicts(path,[[.001,0],[-.001,0],[.002,0]]).length,2);
});
test('reject incomplete point data',()=>{
 assert.throws(()=>markers('<kml><Point></Point></kml>'));
 assert.deepEqual(markers('<kml><Point><coordinates>2.1,41,0</coordinates></Point></kml>'),[[2.1,41]]);
});
test('check detours and suppress conflicting alternatives',async t=>{
 const start=[-.001,0],end=[.001,0],bad={track:{points:[start,end]}};
 t.mock.method(globalThis,'fetch',async()=>Response.json({points:[[0,0]]}));
 const result=await gasPlan(start,end,async()=>bad,async()=>({track:{points:[start,[0,.001],end]},alternatives:[bad]}),()=>true);
 assert.equal(result.alternatives.length,0);
 await assert.rejects(gasPlan(start,end,async()=>bad,async()=>bad,()=>true),/20 m/);
 await assert.rejects(gasPlan([0,0],end),/Origen/);
});
