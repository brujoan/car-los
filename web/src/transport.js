import {crc32} from './protocol.js';
export class ESPLink {
  constructor(onStatus,onGPS,onStats){
    Object.assign(this,{onStatus,onGPS,onStats,ws:null,ready:false,pending:null});
  }
  connect(host,token){
    if(location.protocol!=='http:'||host!==location.hostname)throw Error('Abre http://IP-DE-LA-PLACA/app para conectar.');
    if(token.length<12)throw Error('Introduce el PIN de la TFT.');
    this.disconnect();
    const ws=this.ws=new WebSocket('ws://'+host+':81/');
    this.onStatus('Conectando…');
    ws.onopen=()=>ws.send('AUTH '+token);
    ws.onclose=()=>{if(this.ws===ws){this.disconnect();this.onStatus('ESP32 desconectado');}};
    ws.onerror=()=>this.onStatus('Error de conexión Wi-Fi');
    ws.onmessage=({data})=>{
      if(this.ws===ws)this.onMessage(data);
    };
  }
  onMessage(data){
      if(data==='NAV8 OK'){this.ready=true;this.onStatus('ESP32 conectado · 0.8');return;}
      if(data==='AUTH OK'||data==='AUTH FAIL'){
        this.disconnect();this.onStatus(data==='AUTH OK'?'Instala el firmware 0.8':'PIN incorrecto');return;
      }
      if(data==='NAV READY'||data==='NAV ERROR'){this.pending?.(data==='NAV READY');return;}
      if(data==='STOP OK'){this.onStatus('ESP32 en espera');return;}
      let msg;
      try{msg=JSON.parse(data);}catch{return;}
      if(msg.type==='gps')this.onGPS(msg);
      if(msg.type==='stats')this.onStats(msg);
  }
  disconnect(){
    this.ready=false;this.pending?.(false);
    const old=this.ws;this.ws=null;old?.close();
  }
  stop(){this.pending?.(false);if(this.ready)this.ws.send('STOP');}
  upload(data){
    if(!this.ready||this.pending)throw Error('Conecta el ESP32 antes de enviar la ruta.');
    const header=new Uint8Array(9),v=new DataView(header.buffer);
    header[0]=0xd0;v.setUint32(1,data.length,true);v.setUint32(5,crc32(data),true);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.pending?.(false),15000);
      this.pending=ok=>{
        clearTimeout(timer);this.pending=null;
        if(ok)resolve();else reject(Error('La placa no confirmó la ruta. Comprueba la conexión.'));
      };
      try{
        this.ws.send(header);
        for(let i=0;i<data.length;i+=1024){
          const part=data.subarray(i,i+1024),packet=new Uint8Array(5+part.length);
          packet[0]=0xd1;new DataView(packet.buffer).setUint32(1,i,true);packet.set(part,5);this.ws.send(packet);
        }
        this.ws.send(new Uint8Array([0xd2]));
      }catch{this.pending(false);}
    });
  }
}
