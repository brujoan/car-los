// car-los 0.8 · ESP32-WROOM-32 + GC9A01A 240 x 240
// Arduino IDE: ESP32 Dev Module. Monitor serie a 115200.
// Edita estas dos líneas. Usa una red de confianza de 2,4 GHz.
#ifndef PLATFORMIO
#define CARLOS_WIFI_SSID "TU_WIFI"
#define CARLOS_WIFI_PASSWORD "TU_CLAVE_WIFI"

// El PIN de 12 caracteres se genera al arrancar y se muestra en la TFT.
// Sin configurar la Wi-Fi, puedes comprobar la pantalla con la prueba de color.
#define CARLOS_WEB_URL "https://car-los.vercel.app"
static char CARLOS_DEVICE_PIN[13] = {};
#else
#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif
#endif

#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <WebSocketsServer.h>
#include <ESPmDNS.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_GC9A01A.h>

// Hardware retained from original ESP32-WROOM + GC9A01 wiring.
constexpr int TFT_CS = 5, TFT_DC = 27, TFT_RST = 4;
constexpr int TFT_SCLK = 18, TFT_MOSI = 23;
constexpr uint16_t W = 240, H = 240;
constexpr size_t MAX_WS_CLIENTS = 8;

Adafruit_GC9A01A tft(TFT_CS, TFT_DC, TFT_RST);
WebServer http(80);
WebSocketsServer webSocket(81);

// Native RGB565 palette exactly matches web/src/protocol.js.
const uint16_t palette[16] = {
  0x0000,0x0021,0x10a3,0x2925,0x40e4,0x6125,0x90e4,0xc125,
  0xf905,0xfaec,0xfea4,0xc618,0xef5d,0x1062,0x3041,0xffff
};
static uint32_t crc32(const uint8_t *p,size_t n){
  uint32_t crc=0xffffffff;
  for(size_t i=0;i<n;i++){
    crc ^= p[i];
    for(int b=0;b<8;b++)crc=(crc>>1)^((crc&1)?0xedb88320UL:0);
  }
  return crc^0xffffffff;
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
  html+="<script src='https://unpkg.com/maplibre-gl@5.14.0/dist/maplibre-gl.js'></script>";
  html+="</head><body style='background:#101115;color:white'>Cargando car-los...";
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

static void centerLine(int y,const String &label,uint16_t color,uint8_t scale){
  tft.setTextSize(scale);
  tft.setTextColor(color);
  tft.setCursor((240-int(label.length())*6*scale)/2,y);
  tft.print(label);
}
static void panel(const String &state,const String &detail,bool ready){
  tft.fillScreen(0);
  tft.drawCircle(120,120,116,0xF905);
  centerLine(36,"car-los",0xF905,3);
  centerLine(77,state,0xFFFF,2);
  centerLine(107,detail,0xFFFF,2);
  if(ready){
    centerLine(138,"PIN WIFI",0xBDF7,1);
    centerLine(155,CARLOS_DEVICE_PIN,0xFEA4,2);
    centerLine(188,"Abre http://IP/app",0xBDF7,1);
  }else{
    tft.fillRect(60,151,40,16,0xF800);
    tft.fillRect(100,151,40,16,0x07E0);
    tft.fillRect(140,151,40,16,0x001F);
    centerLine(184,"GC9A01A  240 x 240",0xBDF7,1);
  }
}

// Local vector navigation. All offsets are little endian, distances in metres.
static constexpr size_t CAP=49152;
alignas(4) static uint8_t navData[CAP];
static GFXcanvas8 canvas(240,240);
static uint16_t rgbRow[W];
static bool authorized[MAX_WS_CLIENTS]={};
static uint8_t owner=255;
static uint32_t expected=0,received=0,checksum=0,rxTime=0;
static int currentSegment=1;
static uint16_t vertices=0,turns=0,roads=0;
static float east=0,north=0,px=0,py=0,dir=0,targetDir=0,travel=0,velocity=0;
static float mapScale=1,tilt=0;
static double originLon=0,originLat=0,lonScale=0,fixLon=0,fixLat=0;
static bool loaded=false,haveFix=false,matched=false,off=false,dirty=true;
static uint32_t fixTime=0,lastDraw=0,lastReport=0,frames=0,fixes=0;
static String lastJSON;
static uint16_t u16(const uint8_t* p){return p[0]|(p[1]<<8);}
static uint32_t u32(const uint8_t* p){return u16(p)|(uint32_t(u16(p+2))<<16);}
static float val(int i){float f;memcpy(&f,navData+i,4);return f;}
static int vAt(int i){return 24+i*12;}
static float distAt(int i){return fabsf(val(vAt(i)+8));}
static float clampf(float a,float lo,float hi){return fmaxf(lo,fminf(hi,a));}
static bool fresh(){return haveFix && millis()-fixTime<8000;}
static bool validRoute(){
  if(expected<48||memcmp(navData,"NAV8",4))return false;
  vertices=u16(navData+4);turns=u16(navData+6);roads=u16(navData+8);
  if(vertices<2||24u+12u*vertices+32u*turns+8u*roads!=expected)return false;
  originLon=(int32_t)u32(navData+12)*1e-6;originLat=(int32_t)u32(navData+16)*1e-6;
  if(fabs(originLat)>85||fabs(originLon)>180)return false;
  lonScale=111320*cos(originLat*DEG_TO_RAD);
  mapScale=clampf(val(20),0.15f,6.f);
  tilt=clampf(navData[10]/60.f,0,1);
  for(int i=0;i<vertices;i++){
    int j=vAt(i);
    if(!(fabsf(val(j))<500000 && fabsf(val(j+4))<500000 && distAt(i)<500000))return false;
    if(i && distAt(i)<distAt(i-1))return false;
  }
  for(int i=0;i<turns;i++){
    int j=vAt(vertices)+32*i;
    if(!(val(j)>=0 && val(j)<500000)||navData[j+31]!=0)return false;
  }
  return distAt(vertices-1)>0;
}
static void locate(){
  if(!loaded||!fresh())return;
  float x=(fixLon-originLon)*lonScale,y=(fixLat-originLat)*111132.92;
  float best=1e20f,at=0,bx=x,by=y,heading=targetDir;
  for(int i=1;i<vertices;i++){
    int j=vAt(i-1);
    float ax=val(j),ay=val(j+4),dx=val(j+12)-ax,dy=val(j+16)-ay;
    float t=clampf(((x-ax)*dx+(y-ay)*dy)/fmaxf(.001f,dx*dx+dy*dy),0,1);
    float tx=ax+t*dx,ty=ay+t*dy,d=distAt(i-1)+t*(distAt(i)-distAt(i-1));
    float diff=(x-tx)*(x-tx)+(y-ty)*(y-ty);
    if(matched&&fabsf(d-travel)>120)diff+=144;
    if(diff<best){
      best=diff;currentSegment=i;at=d;bx=tx;by=ty;heading=atan2f(dx,dy);
    }
  }
  off=best>35*35;
  east=off?x:bx;north=off?y:by;
  if(!off){travel=at;targetDir=heading;}
  if(!matched||hypotf(px-east,py-north)>80){px=east;py=north;dir=targetDir;}
  matched=true;dirty=true;
}
static float sn,cs;
static void projectXY(float a,float b,int &x,int &y){
  float dx=(a-px)*mapScale,dy=(b-py)*mapScale;
  float forward=dx*sn+dy*cs;
  float k=1.f/fmaxf(.55f,1.f+forward*tilt*.003f);
  x=roundf(clampf(120+(dx*cs-dy*sn)*k,-500,740));
  y=roundf(clampf(154-forward*(1-.44f*tilt)*k,-500,740));
}
static void stroke(float ax,float ay,float bx,float by,int color,int radius){
  int x,y,u,v;
  projectXY(ax,ay,x,y);projectXY(bx,by,u,v);
  if((x<0&&u<0)||(x>239&&u>239)||(y<0&&v<0)||(y>239&&v>239))return;
  bool wide=abs(v-y)>abs(u-x);
  for(int k=-radius;k<=radius;k++){
    int a=wide?k:0,b=wide?0:k;
    canvas.drawLine(x+a,y+b,u+a,v+b,color);
  }
  if(radius>1)canvas.fillCircle(u,v,radius,color);
}
static void textLine(int y,const char *label,int size,int color){
  int x=120-3*size*strlen(label);
  canvas.setTextSize(size);canvas.setTextColor(0);
  for(int i=-2;i<=2;i+=2)for(int j=-2;j<=2;j+=2){
    canvas.setCursor(x+i,y+j);canvas.print(label);
  }
  canvas.setTextColor(color);canvas.setCursor(x,y);canvas.print(label);
}
static void drawNavigation(){
  uint32_t now=millis();
  if(!loaded||now-lastDraw<40)return;
  bool valid=fresh();
  float angle=atan2f(sinf(targetDir-dir),cosf(targetDir-dir));
  // Interpolate on the measured road segment only. Limit prediction at a turn
  // or after a missed GPS update. Instructions always use measured travel.
  float targetX=east,targetY=north;
  if(valid && matched && !off && velocity>4){
    float advance=fminf(12.f,velocity/3.6f*fminf(.9f,(now-fixTime)*.001f));
    float remaining=distAt(currentSegment)-travel;
    if(remaining>0){
      int j=vAt(currentSegment);
      float fraction=fminf(1,advance/remaining);
      targetX+=fraction*(val(j)-east);targetY+=fraction*(val(j+4)-north);
    }
  }
  if(!dirty&&now-lastDraw<1000&&(!valid||(fabsf(angle)<.001f&&fabsf(targetX-px)+fabsf(targetY-py)<.05f)))return;
  float alpha=1-expf(-fminf(100,now-lastDraw)/185.f);
  if(valid){px+=(targetX-px)*alpha;py+=(targetY-py)*alpha;dir+=angle*alpha;}
  lastDraw=now;dirty=false;sn=sinf(dir);cs=cosf(dir);
  canvas.fillScreen(1);
  if(matched){
    int base=vAt(vertices)+turns*32;
    float range=540/mapScale;
    for(int i=0;i<roads;i++){
      uint8_t *p=navData+base+i*8;
      float x=(int16_t)u16(p),y=(int16_t)u16(p+2);
      float u=(int16_t)u16(p+4),v=(int16_t)u16(p+6);
      if(fabsf(x+u-2*px)>2*range+fabsf(x-u)||fabsf(y+v-2*py)>2*range+fabsf(y-v))continue;
      stroke(x,y,u,v,5,0);
    }
    for(int i=1;i<vertices;i++){
      int j=vAt(i-1);
      if(distAt(i)<travel-range||distAt(i-1)>travel+range*2)continue;
      stroke(val(j),val(j+4),val(j+12),val(j+16),distAt(i)<travel?6:(val(j+20)<0?10:8),3);
    }
    canvas.fillTriangle(120,135,104,174,120,166,0);
    canvas.fillTriangle(120,135,136,174,120,166,0);
    canvas.fillTriangle(120,139,107,170,120,162,8);
    canvas.fillTriangle(120,139,133,170,120,162,8);
  }
  char line[36];
  if(!valid){textLine(49,"SIN GPS",2,10);textLine(79,"Abre car-los GPS",1,15);}
  else if(off){textLine(49,"FUERA DE RUTA",2,10);textLine(79,"Recalcula en la web",1,15);}
  else if(distAt(vertices-1)-travel<10)textLine(49,"DESTINO",2,15);
  else{
    float next=distAt(vertices-1);const char* label="Destino";int turn=0;
    for(int i=0;i<turns;i++){
      int j=vAt(vertices)+32*i;
      if(val(j)>travel+2){next=val(j);turn=navData[j+4];label=(char*)navData+j+5;break;}
    }
    float d=next-travel;
    if(d>=1000)snprintf(line,sizeof(line),"%.1f km",d/1000);
    else snprintf(line,sizeof(line),"%d m",(int)roundf(d));
    textLine(33,line,3,15);
    textLine(62,turn==1?"IZQUIERDA":turn==2?"DERECHA":turn==3?"ROTONDA":turn==4?"DESTINO":"RECTO",2,15);
    textLine(84,label,1,15);
  }
  if(valid){snprintf(line,sizeof(line),"%d km/h",(int)roundf(velocity));textLine(193,line,2,15);}
  tft.startWrite();tft.setAddrWindow(0,0,W,H);
  for(int y=0;y<240;y++){
    uint8_t *p=canvas.getBuffer()+240*y;
    for(int x=0;x<240;x++)rgbRow[x]=palette[p[x]&15];
    tft.writePixels(rgbRow,240);
  }
  tft.endWrite();frames++;
}
static void notifyClients(String msg){
  for(int i=0;i<MAX_WS_CLIENTS;i++)if(authorized[i])webSocket.sendTXT(i,msg);
}
static void standby(){
  loaded=false;matched=false;owner=255;
  panel("WiFi OK",WiFi.localIP().toString(),true);
}
static void socketEvent(uint8_t num,WStype_t type,uint8_t *p,size_t n){
  if(num>=MAX_WS_CLIENTS)return;
  if(type==WStype_DISCONNECTED||type==WStype_CONNECTED){
    authorized[num]=false;if(owner==num)standby();return;
  }
  if(type==WStype_TEXT){
    if(n>80)return;
    String msg;for(int i=0;i<n;i++)msg+=char(p[i]);
    if(msg.startsWith("AUTH ")){
      authorized[num]=msg.substring(5)==CARLOS_DEVICE_PIN && strlen(CARLOS_DEVICE_PIN)>=12;
      webSocket.sendTXT(num,authorized[num]?"NAV8 OK":"AUTH FAIL");
      if(authorized[num]&&fresh())webSocket.sendTXT(num,lastJSON);
    }else if(authorized[num]&&msg=="STOP"){standby();webSocket.sendTXT(num,"STOP OK");}
    return;
  }
  if(type!=WStype_BIN||!authorized[num]||n<1)return;
  if(p[0]==0xd0&&n==9&&(owner==255||owner==num)){
    expected=u32(p+1);checksum=u32(p+5);
    if(expected>CAP||expected<48){webSocket.sendTXT(num,"NAV ERROR");return;}
    loaded=matched=false;owner=num;received=0;rxTime=millis();
    panel("Ruta","Cargando...",false);
  }else if(owner==num&&p[0]==0xd1&&n>5&&u32(p+1)==received&&received+n-5<=expected){
    memcpy(navData+received,p+5,n-5);received+=n-5;rxTime=millis();
  }else if(owner==num&&p[0]==0xd2&&received==expected&&crc32(navData,received)==checksum&&validRoute()){
    owner=255;loaded=true;travel=0;dirty=true;locate();webSocket.sendTXT(num,"NAV READY");
  }else{
    if(owner==num)standby();
    webSocket.sendTXT(num,"NAV ERROR");
  }
}
void setup(){
  Serial.begin(115200);
  if(!canvas.getBuffer()){Serial.println("Sin memoria TFT");while(true)delay(1000);}
  canvas.setTextWrap(false);
  SPI.begin(TFT_SCLK,-1,TFT_MOSI,TFT_CS);
  tft.begin(40000000);tft.setRotation(0);tft.fillScreen(0x0000);
  tft.setTextWrap(false);
  if(!strcmp(CARLOS_WIFI_SSID,"TU_WIFI")){
    panel("TEST TFT","Configura WiFi",false);
    Serial.println("Configura la red en el .ino y vuelve a subirlo.");
    for(;;)delay(1000);
  }
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  WiFi.begin(CARLOS_WIFI_SSID,CARLOS_WIFI_PASSWORD);
  panel("WiFi 2.4 GHz","Conectando...",false);
  uint32_t started=millis();
  while(WiFi.status()!=WL_CONNECTED){
    delay(250);
    if(millis()-started>20000){
      panel("Sin conexion","Revisa WiFi",false);
      Serial.println("Sin WiFi. Revisa SSID, clave y cobertura. Reintentando...");
      WiFi.reconnect();
      started=millis();
    }
  }
#ifndef PLATFORMIO
  snprintf(CARLOS_DEVICE_PIN,sizeof(CARLOS_DEVICE_PIN),"%08lX%04lX",
           (unsigned long)esp_random(),(unsigned long)(esp_random()&0xffff));
#else
  if(strlen(CARLOS_DEVICE_PIN)<12||!strcmp(CARLOS_DEVICE_PIN,"CHANGE_ME_LONG_RANDOM_TOKEN")){
    panel("Configura PIN","secrets.h",false);while(true)delay(1000);
  }
#endif
  String ip=WiFi.localIP().toString();
  panel("WiFi OK",ip,true);
  Serial.printf("\n[car-los] http://%s/app  |  http://car-los.local/app\n",ip.c_str());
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
    double lat=http.arg("lat").toDouble(),lon=http.arg("lon").toDouble();
    long age=http.arg("fixAgeMs").toInt();
    float speed=http.arg("speedKmh").toFloat(),course=http.arg("heading").toFloat();
    float accuracy=http.hasArg("accuracy")?http.arg("accuracy").toFloat():25;
    if(!(fabs(lat)<=90&&fabs(lon)<=180&&age>=0&&age<6500&&speed>=0&&speed<500&&accuracy>=0&&accuracy<=65&&fabsf(course)<=360)){
      http.send(400,"text/plain","Invalid GPS");return;
    }
    fixLon=lon;fixLat=lat;velocity=speed;fixTime=millis()-age;haveFix=true;fixes++;
    locate();
    lastJSON=String("{\"type\":\"gps\",\"lat\":")+String(lat,7)+",\"lon\":"+String(lon,7)+
      ",\"accuracy\":"+String(accuracy,1)+",\"heading\":"+String(course,1)+",\"speedKmh\":"+String(speed,1)+",\"fixAgeMs\":"+String(age)+"}";
    http.send(200,"text/plain","OK");notifyClients(lastJSON);
  });
  http.begin();webSocket.begin();webSocket.onEvent(socketEvent);
  lastReport=millis();
}
void loop(){
  http.handleClient();webSocket.loop();
  if(owner!=255&&millis()-rxTime>12000)standby();
  drawNavigation();
  uint32_t elapsed=millis()-lastReport;
  if(elapsed>=3000){
    float fps=frames*1000.f/elapsed,hz=fixes*1000.f/elapsed;
    Serial.printf("TFT %.1f FPS | GPS %.2f Hz | %s | heap %u\n",fps,hz,loaded?"NAV":"IDLE",ESP.getFreeHeap());
    notifyClients(String("{\"type\":\"stats\",\"fps\":")+String(fps,1)+",\"hz\":"+String(hz,2)+",\"active\":"+(loaded?"true":"false")+"}");
    lastReport=millis();frames=fixes=0;
  }
  delay(1);
}
