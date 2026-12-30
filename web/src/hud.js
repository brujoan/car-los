// Render the same transparent HUD in web preview and 4bpp ESP32 captures.
// This module NEVER paints a background rectangle over the map.
export function compactDistance(m){
 if(!Number.isFinite(m))return '—';
 if(m>=1000)return (m/1000).toFixed(1)+' km';
 if(m>=100)return Math.round(m/10)*10+' m';
 return Math.max(0,Math.round(m/5)*5)+' m';
}
// Black halos preserve the original large text at 240px without an opaque HUD panel.
function legibleText(ctx,text,x,y,maxWidth,font,fill,outline=4){
 ctx.save();
 ctx.font=font;ctx.textBaseline='alphabetic';ctx.textAlign='left';
 ctx.lineJoin='round';ctx.lineWidth=outline;
 ctx.strokeStyle='rgba(0,0,0,0.98)';
 ctx.shadowColor='rgba(0,0,0,0.9)';ctx.shadowBlur=5;
 ctx.strokeText(text,x,y,maxWidth);
 ctx.shadowBlur=0;ctx.fillStyle=fill;ctx.fillText(text,x,y,maxWidth);
 ctx.restore();
}
function arrow(ctx,turn,arrived){
 ctx.save();ctx.translate(56,60);
 ctx.strokeStyle='#ff3039';ctx.lineWidth=5;ctx.lineCap='round';ctx.lineJoin='round';
 ctx.shadowColor='rgba(0,0,0,0.98)';ctx.shadowBlur=5;
 const mod=(turn?.modifier||'').toLowerCase();
 if(arrived){ctx.beginPath();ctx.arc(0,0,9,0,Math.PI*2);ctx.stroke();}
 else{
  const left=mod.includes('left'),right=mod.includes('right');
  ctx.beginPath();
  if(left){ctx.moveTo(6,11);ctx.lineTo(6,-6);ctx.quadraticCurveTo(6,-11,-2,-11);ctx.lineTo(-8,-11);}
  else if(right){ctx.moveTo(-6,11);ctx.lineTo(-6,-6);ctx.quadraticCurveTo(-6,-11,2,-11);ctx.lineTo(8,-11);}
  else{ctx.moveTo(0,11);ctx.lineTo(0,-12);}
  ctx.stroke();ctx.beginPath();
  if(left){ctx.moveTo(-2,-18);ctx.lineTo(-9,-11);ctx.lineTo(-2,-4);}
  else if(right){ctx.moveTo(2,-18);ctx.lineTo(9,-11);ctx.lineTo(2,-4);}
  else{ctx.moveTo(-7,-5);ctx.lineTo(0,-13);ctx.lineTo(7,-5);}
  ctx.stroke();
 }
 ctx.restore();
}
export function drawNavigationHUD(ctx,{distance,text,turn,arrived=false,available=true}={}){
 ctx.save();
 // Map remains completely visible. Only the glyphs have contrast halos.
 arrow(ctx,turn,arrived);
 legibleText(ctx,available?compactDistance(distance):'—',87,48,119,
   '800 27px system-ui,Arial,sans-serif','#fffafa',4.5);
 const parts=String(text||'Calculando ruta').split(' · ');
 legibleText(ctx,parts[0].slice(0,35),87,68,129,
   '700 13.5px system-ui,Arial,sans-serif','#fff5f5',3.6);
 if(parts.length>1){
   legibleText(ctx,parts.slice(1).join(' · ').slice(0,42),87,84,135,
     '650 11.5px system-ui,Arial,sans-serif','#e9cdd0',3.3);
 }
 ctx.restore();
}
