// Draw HUD on transparent browser overlay OR on the captured map.
// IMPORTANT: this function does not clearRect(), so the captured map survives.
function roundedBox(ctx,x,y,w,h,r){
 if(typeof ctx.roundRect==='function'){ctx.beginPath();ctx.roundRect(x,y,w,h,r);return;}
 ctx.beginPath();ctx.moveTo(x+r,y);ctx.lineTo(x+w-r,y);ctx.quadraticCurveTo(x+w,y,x+w,y+r);
 ctx.lineTo(x+w,y+h-r);ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
 ctx.lineTo(x+r,y+h);ctx.quadraticCurveTo(x,y+h,x,y+h-r);
 ctx.lineTo(x,y+r);ctx.quadraticCurveTo(x,y,x+r,y);ctx.closePath();
}
export function compactDistance(m){
 if(!Number.isFinite(m))return '—';
 if(m>=1000)return (m/1000).toFixed(1)+' km';
 if(m>=100)return Math.round(m/10)*10+' m';
 return Math.max(0,Math.round(m/5)*5)+' m';
}
function arrow(ctx,turn,arrived){
 ctx.save();ctx.translate(61,60);
 ctx.strokeStyle='#ff3039';ctx.lineWidth=5;ctx.lineCap='round';ctx.lineJoin='round';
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
 // Map occupies the full circle; floating panel does not overlap vehicle y=154.
 // Smaller, less opaque floating HUD: the street network remains visible behind it.
 roundedBox(ctx,43,31,154,52,13);
 ctx.fillStyle='rgba(5,6,9,0.78)';ctx.fill();
 ctx.lineWidth=1;ctx.strokeStyle='rgba(146,105,109,0.38)';ctx.stroke();
 arrow(ctx,turn,arrived);
 ctx.fillStyle='#f6f2f2';ctx.textBaseline='alphabetic';
 ctx.font='bold 20px system-ui,Arial,sans-serif';
 ctx.fillText(available?compactDistance(distance):'—',85,54,104);
 ctx.fillStyle='#ffc2c6';ctx.font='bold 9.5px system-ui,Arial,sans-serif';
 const parts=String(text||'Calculando ruta').split(' · ');
 ctx.fillText(parts[0].slice(0,26),85,67,103);
 if(parts.length>1){
   ctx.fillStyle='#c9aeb3';ctx.font='8.5px system-ui,Arial,sans-serif';
   ctx.fillText(parts.slice(1).join(' · ').slice(0,30),85,78,103);
 }
 ctx.restore();
}
