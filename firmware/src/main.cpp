#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <WebSocketsServer.h>
#include <ESPmDNS.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_GC9A01A.h>

#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#warning "Set firmware/include/secrets.h with your Wi-Fi and device PIN."
#endif

// Hardware retained from original ESP32-WROOM + GC9A01 wiring.
constexpr int TFT_CS = 5, TFT_DC = 27, TFT_RST = 4;
constexpr int TFT_SCLK = 18, TFT_MOSI = 23;
constexpr uint16_t W = 240, H = 240;
constexpr size_t PIXELS_4BPP = W * H / 2;
// 4bpp frame is 28,800 bytes; worst-case PackBits adds one header per 128 bytes.
constexpr size_t MAX_ENCODED = PIXELS_4BPP + (PIXELS_4BPP + 127) / 128 + 16;
constexpr size_t MAX_WS_CLIENTS = 8;

Adafruit_GC9A01A tft(TFT_CS, TFT_DC, TFT_RST);
WebServer http(80);
WebSocketsServer webSocket(81);

// Native RGB565 palette exactly matches web/src/protocol.js.
const uint16_t palette[16] = {
  0x0000,0x0021,0x10a3,0x2925,0x40e4,0x6125,0x90e4,0xc125,
  0xf905,0xfaec,0x7bcf,0xc618,0xef5d,0x1062,0x3041,0xffff
};
static uint8_t active[PIXELS_4BPP];
static uint8_t staging[PIXELS_4BPP];
// Keep the incoming packet buffer on the heap: 58 KB of static BSS overflowed ESP32 DRAM.
static uint8_t* encoded = nullptr;
static uint16_t rgbRow[W];
static bool authorized[MAX_WS_CLIENTS] = {};
static uint8_t transmittingClient = 0xff;
static uint32_t frameID = 0, expectedCRC = 0;
static size_t expectedLength = 0, receivedLength = 0;
static uint8_t encoding = 0;
static bool hasFrame = false, frameDirty = false;
static uint32_t lastDraw = 0, lastFpsReport = 0, framesDrawn = 0;

static uint32_t read32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static void write32(uint8_t *p,uint32_t x){
  p[0]=x&255;p[1]=(x>>8)&255;p[2]=(x>>16)&255;p[3]=(x>>24)&255;
}
static uint32_t crc32(const uint8_t *p,size_t n){
  uint32_t crc=0xffffffff;
  for(size_t i=0;i<n;i++){
    crc ^= p[i];
    for(int b=0;b<8;b++)crc=(crc>>1)^((crc&1)?0xedb88320UL:0);
  }
  return crc^0xffffffff;
}
static bool decodePackBits(const uint8_t *p,size_t n,uint8_t *out,size_t cap){
  size_t i=0,o=0;
  while(i<n){
    uint8_t h=p[i++];
    if(h<=127){
      size_t count=(size_t)h+1;
      if(i+count>n || o+count>cap)return false;
      memcpy(out+o,p+i,count);o+=count;i+=count;
    }else if(h>=129){
      size_t count=257-h;
      if(i>=n || o+count>cap)return false;
      memset(out+o,p[i++],count);o+=count;
    }// 128 = noop
  }
  return o==cap;
}
static void sendACK(uint8_t client,uint32_t id,bool ok){
  uint8_t packet[6]={0xA1,0,0,0,0,(uint8_t)(ok?1:0)};
  write32(packet+1,id);
  webSocket.sendBIN(client,packet,sizeof(packet));
}
static void showFrame(){
  if(!hasFrame)return;
  const uint32_t begin=millis();
  for(int y=0;y<H;y++){
    const uint8_t *row=active+(y*W/2);
    for(int x=0;x<W;x+=2){
      uint8_t v=row[x/2];rgbRow[x]=palette[v>>4];rgbRow[x+1]=palette[v&15];
    }
    tft.drawRGBBitmap(0,y,rgbRow,W,1);
  }
  // Vehicle arrow stays locally on the TFT (never packed into a keyframe).
  tft.fillTriangle(120,136,135,174,120,165,0x0000);
  tft.fillTriangle(120,136,105,174,120,165,0x0000);
  tft.fillTriangle(120,140,132,169,120,161,0xf905);
  tft.fillTriangle(120,140,108,169,120,161,0xf905);
  framesDrawn++;
  if(millis()-lastFpsReport>4000){
    Serial.printf("[car-los] TFT %.2f fps, draw=%lu ms\n",
      framesDrawn*1000.f/(millis()-lastFpsReport),millis()-begin);
    framesDrawn=0;lastFpsReport=millis();
  }
}

static void sendGPS(String gpsJSON){
  for(size_t i=0;i<MAX_WS_CLIENTS;i++)if(authorized[i])webSocket.sendTXT(i,gpsJSON);
}
static void socketEvent(uint8_t num,WStype_t type,uint8_t *payload,size_t length){
  if(num>=MAX_WS_CLIENTS)return;
  if(type==WStype_DISCONNECTED){
    authorized[num]=false;if(transmittingClient==num)transmittingClient=0xff;return;
  }
  if(type==WStype_CONNECTED){authorized[num]=false;return;}
  if(type==WStype_TEXT){
    String message;
    for(size_t i=0;i<length;i++)message+=(char)payload[i];
    if(message.startsWith("AUTH ")){
      authorized[num]=(message.substring(5)==CARLOS_DEVICE_PIN &&
                       strlen(CARLOS_DEVICE_PIN)>=12 &&
                       strcmp(CARLOS_DEVICE_PIN,"CHANGE_ME_LONG_RANDOM_TOKEN")!=0);
      webSocket.sendTXT(num,authorized[num]?"AUTH OK":"AUTH FAIL");
    }
    return;
  }
  if(type!=WStype_BIN || !authorized[num] || length<1)return;
  switch(payload[0]){
  case 0xC0:
    if(length!=14)return;
    frameID=read32(payload+1);
    expectedLength=read32(payload+5);
    expectedCRC=read32(payload+9);
    encoding=payload[13];receivedLength=0;
    transmittingClient=num;
    if(expectedLength==0 || expectedLength>MAX_ENCODED || encoding>1){
      sendACK(num,frameID,false);transmittingClient=0xff;
    }
    break;
  case 0xC1:
    if(num!=transmittingClient || length<9)return;
    if(read32(payload+1)!=frameID || read32(payload+5)!=receivedLength ||
       receivedLength+length-9>expectedLength){
      sendACK(num,frameID,false);transmittingClient=0xff;return;
    }
    memcpy(encoded+receivedLength,payload+9,length-9);
    receivedLength+=length-9;
    break;
  case 0xC2:
    if(num!=transmittingClient || length!=5 || read32(payload+1)!=frameID)return;
    {
      bool ok=receivedLength==expectedLength && crc32(encoded,receivedLength)==expectedCRC;
      if(ok){
        if(encoding==0 && receivedLength==PIXELS_4BPP)
          memcpy(staging,encoded,PIXELS_4BPP);
        else if(encoding==1)ok=decodePackBits(encoded,receivedLength,staging,PIXELS_4BPP);
        else ok=false;
      }
      if(ok){memcpy(active,staging,PIXELS_4BPP);hasFrame=true;frameDirty=true;}
      sendACK(num,frameID,ok);transmittingClient=0xff;
    }
    break;
  default:break;
  }
}

// Only the bootstrap page lives on the ESP. JS/CSS are updated via GitHub
// hosting without rebuilding firmware. The phone must have internet access.
void rootPage(){
  http.sendHeader("Location","/app");
  http.send(302,"text/plain","open /app");
}
void serveApp(){
  // Remote static page is fetched by ESP32 over TLS, which would add a heavy
  // runtime dependency. Instead serve a minimal same-origin HTML bootstrap
  // with stable remote JS/CSS and an optional fallback link.
  String base=String(CARLOS_WEB_URL);
  String html="<!doctype html><html lang='es'><head><meta charset='utf-8'>";
  html+="<meta name='viewport' content='width=device-width,initial-scale=1'>";
  html+="<title>car-los local</title>";
  html+="<link rel='stylesheet' href='https://unpkg.com/maplibre-gl@5.14.0/dist/maplibre-gl.css'>";
  html+="<link rel='stylesheet' href='"+base+"/style.css'>";
  html+="<script defer src='https://unpkg.com/maplibre-gl@5.14.0/dist/maplibre-gl.js'></script>";
  html+="</head><body>";
  // UI shell is loaded by the browser from the public site using fetch();
  // inserted markup preserves the ESP32 origin for ws:// and local GPS.
  html+="<script>fetch('"+base+"/index.html').then(r=>r.text()).then(s=>{";
  html+="let d=new DOMParser().parseFromString(s,'text/html');";
  html+="document.body.innerHTML=d.body.innerHTML;";
  html+="let x=document.createElement('script');x.type='module';";
  html+="x.src='"+base+"/src/main.js';document.body.appendChild(x);";
  html+="}).catch(()=>document.body.textContent='Sin conexión con web: " + base + "');</script>";
  html+="</body></html>";
  http.send(200,"text/html; charset=utf-8",html);
}

void setup(){
  Serial.begin(115200);
  encoded = static_cast<uint8_t*>(malloc(MAX_ENCODED));
  if(!encoded) {
    Serial.printf("[car-los] FATAL: cannot allocate %u bytes for frame RX (free heap: %u)\n",
                  (unsigned)MAX_ENCODED, (unsigned)ESP.getFreeHeap());
    while(true) delay(1000);
  }
  memset(active,0,sizeof(active));
  SPI.begin(TFT_SCLK,-1,TFT_MOSI,TFT_CS);
  tft.begin(40000000);tft.setRotation(0);tft.fillScreen(0x0000);
  WiFi.mode(WIFI_STA);
  WiFi.begin(CARLOS_WIFI_SSID,CARLOS_WIFI_PASSWORD);
  uint32_t deadline=millis()+20000;
  while(WiFi.status()!=WL_CONNECTED && millis()<deadline){delay(250);Serial.print('.');}
  if(WiFi.status()!=WL_CONNECTED){
    Serial.println("\nWi-Fi STA failed; falling back to car-los AP (no internet unless phone has data)");
    WiFi.mode(WIFI_AP);
    WiFi.softAP("car-los-setup","carlos-demo-only");
  }
  Serial.printf("\ncar-los IP: %s\n",(WiFi.status()==WL_CONNECTED?WiFi.localIP():WiFi.softAPIP()).toString().c_str());
  MDNS.begin("car-los");
  const char* names[]={"X-CarLos-Token"};http.collectHeaders(names,1);
  http.on("/",HTTP_GET,rootPage);
  http.on("/app",HTTP_GET,serveApp);
  http.on("/health",HTTP_GET,[]{http.send(200,"application/json","{\"service\":\"car-los\",\"ready\":true}");});
  http.on("/gps",HTTP_POST,[]{
    if(http.header("X-CarLos-Token")!=CARLOS_DEVICE_PIN || strlen(CARLOS_DEVICE_PIN)<12){
      http.send(403,"text/plain","Denied");return;
    }
    if(!http.hasArg("lat")||!http.hasArg("lon")){http.send(400,"text/plain","Missing coordinates");return;}
    float lat=http.arg("lat").toFloat(),lon=http.arg("lon").toFloat();
    if(lat<-90||lat>90||lon<-180||lon>180){http.send(400,"text/plain","Bad coordinates");return;}
    String json="{\"type\":\"gps\",\"lat\":"+String(lat,7)+",\"lon\":"+String(lon,7);
    json+=",\"heading\":"+http.arg("heading")+",\"speedKmh\":"+http.arg("speedKmh");
    json+=",\"fixAgeMs\":"+http.arg("fixAgeMs")+"}";
    sendGPS(json);http.send(200,"text/plain","OK");
  });
  http.begin();webSocket.begin();webSocket.onEvent(socketEvent);
  lastFpsReport=millis();
}

void loop(){
  http.handleClient();webSocket.loop();
  if(frameDirty && millis()-lastDraw>=66){
    frameDirty=false;lastDraw=millis();showFrame();
  }
  delay(1);
}