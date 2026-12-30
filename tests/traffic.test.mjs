import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isCatalonia,boundsAround,corners,separationMeters,classifySCT,colorizeAffectedPixels} from '../web/src/traffic.js';
import {validateBbox,buildWmsURL,isPNG} from '../web/api/traffic.js';
import {nearestColor,palette565,PALETTE} from '../web/src/protocol.js';

test('SCT WMS EPSG4326 bounds exactly cover geographic image corners',()=>{
 const center=[2.1602,41.3832],bbox=boundsAround(center);
 assert.equal(isCatalonia(center),true);
 assert.equal(isCatalonia([-3,40]),false);
 assert.ok(bbox[0]<center[0]&&bbox[1]<center[1]&&bbox[2]>center[0]&&bbox[3]>center[1]);
 assert.equal(corners(bbox).length,4);
 assert.ok(separationMeters(center,[center[0]+0.001,center[1]])>60);
 assert.doesNotThrow(()=>validateBbox(bbox.join(',')));
 assert.throws(()=>validateBbox('2,41,20,45'));
 assert.throws(()=>validateBbox('-100,40,5,50'));
 const u=new URL(buildWmsURL(validateBbox(bbox.join(','))));
 assert.equal(u.searchParams.get('SRS'),'EPSG:4326');
 assert.equal(u.searchParams.get('LAYERS'),'AFECTACIONS_DE_CIRCULACIO');
 assert.equal(u.searchParams.get('BBOX'),bbox.map(n=>n.toFixed(7)).join(','));
 assert.equal(u.searchParams.get('TRANSPARENT'),'TRUE');
 assert.ok(u.searchParams.get('map').includes('EstatDelTransit.map'));
});
test('only affected SCT road pixels become yellow; normal traffic remains transparent',()=>{
 const data={data:new Uint8ClampedArray([
  0,0,255,255, // normal blue
  0,255,0,255, // dense but not necessarily stopped (green)
  255,240,0,255, // yellow retention
  255,0,0,255, // red congestion
  0,0,0,255, // black road closure
  0,0,0,0, // transparent
 ])};
 assert.equal(classifySCT(255,230,0,255),true);
 assert.equal(classifySCT(0,250,0,255),false);
 const changed=colorizeAffectedPixels(data);
 assert.equal(changed,3);
 assert.deepEqual(Array.from(data.data.slice(0,8)).filter((v,i)=>i===3||i===7),[0,0]);
 assert.deepEqual(Array.from(data.data.slice(8,11)),[255,215,34]);
 assert.deepEqual(Array.from(data.data.slice(12,15)),[255,215,34]);
 assert.equal(data.data[23],0);
});
test('yellow is a true dedicated 16-color TFT palette entry matching firmware RGB565',()=>{
 assert.deepEqual(PALETTE[10],[255,215,34]);
 assert.equal(nearestColor(255,215,34),10);
 assert.equal(palette565()[10],0xfea4);
});
test('reject invalid PNG and allow only the fixed official WMS upstream',()=>{
 assert.equal(isPNG(new Uint8Array([137,80,78,71,13,10,26,10,0])),true);
 assert.equal(isPNG(new TextEncoder().encode('<Exception>')),false);
 const uri=buildWmsURL('2.1200000,41.3300000,2.1500000,41.3700000');
 assert.equal(new URL(uri).hostname,'sctwms.gencat.cat');
});
