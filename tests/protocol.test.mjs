import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
 SIZE,PACKED_BYTES,PALETTE,rgbaTo4bpp,packBits,unpackBits,crc32,
 beginPacket,chunkPacket,commitPacket,ackPacket,parseAck,palette565
} from '../web/src/protocol.js';
function bytes(n,seed) {const a=new Uint8Array(n);for(let i=0;i<n;i++)a[i]=(i*19+seed+((i/7)|0))&255;return a;}
for(const n of [1,2,3,4,127,128,129,256,PACKED_BYTES]) {
 test('PackBits roundtrip '+n,()=>{
  const inp=bytes(n,13);assert.deepEqual(unpackBits(packBits(inp),n),inp);
 });
}
test('PackBits compresses flat frame',()=>{
 const raw=new Uint8Array(PACKED_BYTES).fill(0x11);
 assert.ok(packBits(raw).length<550);
 assert.deepEqual(unpackBits(packBits(raw)),raw);
});
test('CRC32 reference 123456789',()=>assert.equal(crc32(new TextEncoder().encode('123456789')),0xcbf43926));
test('valid transport header',()=>{
 const p=bytes(64,22),id=100;
 const begin=beginPacket(id,p),view=new DataView(begin.buffer);
 assert.equal(begin.length,14);assert.equal(view.getUint32(1,true),id);
 assert.equal(view.getUint32(5,true),64);assert.equal(view.getUint32(9,true),crc32(p));
 const ch=chunkPacket(id,11,p);assert.equal(ch[0],0xc1);assert.equal(ch.length,73);
 assert.equal(commitPacket(id)[0],0xc2);
 assert.deepEqual(parseAck(ackPacket(id,true)),{id,ok:true});
});
test('quantization and palette',()=>{
 assert.equal(SIZE,240);assert.equal(PALETTE.length,16);
 const rgba=new Uint8Array(SIZE*SIZE*4);
 rgba.fill(0);for(let i=0;i<rgba.length;i+=4){rgba[i]=255;rgba[i+3]=255;}
 const pack=rgbaTo4bpp(rgba);assert.equal(pack.length,PACKED_BYTES);
 assert.equal(palette565().length,16);
});