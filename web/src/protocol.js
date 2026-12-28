// car-los/1 — Palette-based 240×240 Wi-Fi frames. Browser and firmware must agree.
export const SIZE = 240;
export const PACKED_BYTES = SIZE * SIZE / 2;
export const PALETTE = [
  [0,0,0], [5,7,10], [19,22,27], [42,37,42],
  [71,29,34], [101,37,42], [145,29,34], [193,37,42],
  [255,32,40], [255,92,98], [124,120,125], [194,192,195],
  [235,233,236], [18,13,16], [50,8,13], [255,255,255],
];

export function nearestColor(r,g,b) {
  let best = 0, distance = Infinity;
  for (let i=0;i<PALETTE.length;i++) {
    const p=PALETTE[i];
    const d=(r-p[0])**2*0.3+(g-p[1])**2*0.59+(b-p[2])**2*0.11;
    if(d<distance) {distance=d;best=i;}
  }
  return best;
}

export function rgbaTo4bpp(data, width=SIZE, height=SIZE) {
  if(width!==SIZE || height!==SIZE || data.length !== width*height*4) throw Error('Expected RGBA 240×240');
  const out=new Uint8Array(PACKED_BYTES);
  for(let px=0;px<width*height;px+=2) {
    const a=px*4,b=(px+1)*4;
    out[px>>1]=(nearestColor(data[a],data[a+1],data[a+2])<<4)
      | nearestColor(data[b],data[b+1],data[b+2]);
  }
  return out;
}

export function packBits(src) {
  const bytes=[];
  let i=0;
  while(i<src.length) {
    let run=1;
    while(run<128 && i+run<src.length && src[i+run]===src[i]) run++;
    if(run>=3) {bytes.push(257-run, src[i]);i+=run;continue;}
    const start=i;
    while(i<src.length && i-start<128) {
      let repeat=1;
      while(repeat<3 && i+repeat<src.length && src[i+repeat]===src[i]) repeat++;
      if(repeat>=3) break;
      i++;
    }
    bytes.push(i-start-1);
    for(let j=start;j<i;j++)bytes.push(src[j]);
  }
  return Uint8Array.from(bytes);
}

export function unpackBits(src,expected=PACKED_BYTES) {
  const out=new Uint8Array(expected);
  let index=0,offset=0;
  while(index<src.length) {
    const header=src[index++];
    if(header<=127) {
      const count=header+1;
      if(offset+count>expected || index+count>src.length) throw Error('Bad PackBits literal');
      out.set(src.subarray(index,index+count),offset);
      offset+=count;index+=count;
    } else if(header>=129) {
      const count=257-header;
      if(offset+count>expected || index>=src.length)throw Error('Bad PackBits run');
      out.fill(src[index++],offset,offset+count);offset+=count;
    } // header 128 = noop
  }
  if(offset!==expected)throw Error('Wrong decoded length');
  return out;
}

export function crc32(bytes) {
  let crc=0xFFFFFFFF;
  for(let i=0;i<bytes.length;i++){
    crc^=bytes[i];
    for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xEDB88320:0);
  }
  return (crc^0xFFFFFFFF)>>>0;
}

function packet(size,opcode,id) {
  const arr=new Uint8Array(size);
  const v=new DataView(arr.buffer);
  v.setUint8(0,opcode);v.setUint32(1,id,true);
  return {arr,v};
}
export function beginPacket(id, payload, encoding=1) {
  const {arr,v}=packet(14,0xC0,id);
  v.setUint32(5,payload.length,true);v.setUint32(9,crc32(payload),true);
  v.setUint8(13,encoding);return arr;
}
export function chunkPacket(id, offset, payload) {
  const {arr,v}=packet(9+payload.length,0xC1,id);
  v.setUint32(5,offset,true);arr.set(payload,9);return arr;
}
export function commitPacket(id) { return packet(5,0xC2,id).arr; }
export function ackPacket(id,ok) {
  const {arr,v}=packet(6,0xA1,id);v.setUint8(5,ok?1:0);return arr;
}
export function parseAck(data) {
  const arr=new Uint8Array(data);
  if(arr.length!==6||arr[0]!==0xA1)return null;
  const v=new DataView(arr.buffer,arr.byteOffset,arr.byteLength);
  return {id:v.getUint32(1,true),ok:v.getUint8(5)===1};
}
export function palette565() {
  return PALETTE.map(([r,g,b])=>((r>>3)<<11)|((g>>2)<<5)|(b>>3));
}