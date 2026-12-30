import {SIZE,rgbaTo4bpp,packBits,beginPacket,chunkPacket,commitPacket,parseAck} from './protocol.js';

// Only connects from HTTP local-origin/localhost. HTTPS→ws://LAN is mixed content.
// A single in-flight frame keeps memory bounded and avoids queueing stale maps.
export class ESPLink {
  constructor(onStatus=()=>{},onGPS=()=>{}) {
    this.ws=null;this.onStatus=onStatus;this.onGPS=onGPS;
    this.pending=null;this.sequence=0;this.lastAck=0;this.sent=0;this.confirmed=0;this.authenticated=false;
  }
  connect(host,token){
    if(this.ws)this.disconnect();
    this.authenticated=false;
    if(!/^([a-z0-9.-]+|\[[a-f0-9:]+\])$/i.test(host)) throw Error('Dirección de placa inválida');
    if(location.protocol==='https:') throw Error('Abre la web local HTTP del ESP32 para usar Wi-Fi; HTTPS bloquea ws:// local.');
    this.token=token;
    const ws=new WebSocket(`ws://${host}:81/`);
    ws.binaryType='arraybuffer';this.ws=ws;
    ws.onopen=()=>{ws.send('AUTH '+token);this.onStatus('Autenticando ESP32…');};
    ws.onmessage=e=>this.onMessage(e.data);
    ws.onclose=()=>{if(this.ws===ws){this.ws=null;this.pending=null;this.authenticated=false;this.onStatus('ESP32 desconectado');}};
    ws.onerror=()=>this.onStatus('Error de conexión Wi-Fi');
  }
  disconnect(){const old=this.ws;this.ws=null;this.pending=null;this.authenticated=false;if(old)old.close();}
  get ready(){return this.ws?.readyState===WebSocket.OPEN && this.authenticated;}
  onMessage(data){
    if(typeof data==='string'){
      if(data==='AUTH OK'){this.authenticated=true;this.onStatus('ESP32 listo');return;}
      if(data==='AUTH FAIL'){this.authenticated=false;this.onStatus('PIN incorrecto');return;}
      try{const msg=JSON.parse(data);if(msg.type==='gps')this.onGPS(msg);}catch{}
      return;
    }
    const ack=parseAck(data);
    if(ack && this.pending?.id===ack.id){
      this.pending=null;
      if(ack.ok){this.confirmed++;this.lastAck=performance.now();this.onStatus('ESP32 · fotograma confirmado');}
      else this.onStatus('ESP32 rechazó fotograma');
    }
  }
  sendFrame(ctx){
    const image=ctx.getImageData(0,0,SIZE,SIZE);
    return this.send4bpp(rgbaTo4bpp(image.data));
  }
  send4bpp(raw){
    if(!this.ready||this.pending)return false;
    if(this.ws.bufferedAmount>16_384)return false;
    if(!(raw instanceof Uint8Array)||raw.length!==SIZE*SIZE/2)throw Error('Packed frame must be 28,800 bytes');
    const compressed=packBits(raw);
    const encoding=compressed.length<raw.length?1:0;
    const payload=encoding?compressed:raw;
    const id=++this.sequence;
    this.pending={id,when:performance.now()};
    this.ws.send(beginPacket(id,payload,encoding));
    for(let offset=0;offset<payload.length;offset+=1400){
      this.ws.send(chunkPacket(id,offset,payload.subarray(offset,offset+1400)));
    }
    this.ws.send(commitPacket(id));this.sent++;
    return true;
  }
  tick(){
    if(this.pending&&performance.now()-this.pending.when>2500){
      this.onStatus('ESP32 sin respuesta: reiniciando cola');
      this.pending=null;this.ws?.close();
    }
  }
}
