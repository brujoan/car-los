import { test } from 'node:test';
import assert from 'node:assert/strict';
import {ESPLink} from '../web/src/transport.js';
import {PACKED_BYTES,crc32,unpackBits,ackPacket} from '../web/src/protocol.js';

test('ESP protocol builds CRC verified chunked frame and waits for ACK',()=>{
 globalThis.WebSocket={OPEN:1};
 const link=new ESPLink();
 const messages=[];link.ws={readyState:1,bufferedAmount:0,send:x=>messages.push(x)};
 link.authenticated=true;
 const data=new Uint8ClampedArray(240*240*4);
 for(let i=0;i<data.length;i+=4){data[i]=255;data[i+3]=255;}
 const ctx={getImageData:()=>({data})};
 assert.equal(link.sendFrame(ctx),true);
 assert.equal(link.sendFrame(ctx),false,'in-flight backpressure');
 const first=messages[0],last=messages.at(-1),v=new DataView(first.buffer);
 assert.equal(first[0],0xc0);assert.equal(last[0],0xc2);
 const id=v.getUint32(1,true),len=v.getUint32(5,true);
 const parts=messages.slice(1,-1);
 let result=new Uint8Array(len),offset=0;
 for(const c of parts){assert.equal(c[0],0xc1);let cv=new DataView(c.buffer);assert.equal(cv.getUint32(5,true),offset);result.set(c.subarray(9),offset);offset+=c.length-9;}
 assert.equal(offset,len);assert.equal(crc32(result),v.getUint32(9,true));
 assert.equal(unpackBits(result).length,PACKED_BYTES);
 link.onMessage(ackPacket(id,true).buffer);
 assert.equal(link.pending,null);assert.equal(link.lastAck>0,true);
});