import {local} from '../lib/local.js';
const url='https://www.google.com/maps/d/kml?mid=1wyaqybdGXJ8kYtXw-a9_1Nkd12-kojI&forcekml=1';
export function markers(xml){
  const n=(xml.match(/<Point\b/g)||[]).length;
  const points=Array.from(xml.matchAll(/<Point\b[^>]*>([\s\S]*?)<\/Point>/g),m=>{
    const value=m[1].match(/<coordinates>\s*([^<\s]+)\s*<\/coordinates>/)?.[1];
    if(!value||!/^[-+\d.]+,[-+\d.]+(?:,[-+\d.]+)?$/.test(value))throw Error();
    const [x,y]=value.split(',').map(Number);
    if(!(Math.abs(x)<=180&&Math.abs(y)<=90))throw Error();
    return [x,y];
  });
  if(!xml.includes('</kml>')||!n||points.length!==n||n>5000)throw Error();
  return points;
}
export default async function handler(req,res){
  const esp=local(req,res);
  if(esp&&req.method==='OPTIONS')return res.status(204).end();
  if(req.method!=='GET')return res.status(405).end();
  try{
    const reply=await fetch(url,{signal:AbortSignal.timeout(8000)});
    if(!reply.ok)throw Error();
    const points=markers(await reply.text());
    res.setHeader('Cache-Control','public, max-age=60, s-maxage=300');
    return res.status(200).json({points});
  }catch{return res.status(502).json({error:'map_unavailable'});}
}
