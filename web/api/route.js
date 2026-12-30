import {local} from '../lib/local.js';
const requests=new Map();
export default async function handler(req,res){
  const esp=local(req,res);
  if(esp&&req.method==='OPTIONS')return res.status(204).end();
  res.setHeader('Cache-Control','private, no-store');
  if(req.method!=='POST')return res.status(405).end();
  if((!esp&&req.headers.origin!=='https://'+req.headers.host) ||
     !req.headers['content-type']?.startsWith('application/json'))return res.status(403).end();
  const key=process.env.TOMTOM_API_KEY?.trim();
  if(!key)return res.status(503).json({error:'missing_key'});
  const {start,end,avoid=[],live=true}=req.body||{};
  const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90;
  if(!valid(start)||!valid(end)||!Array.isArray(avoid)||avoid.length>10||!avoid.every(valid))return res.status(400).end();
  // Per-instance burst protection. Provider quotas remain the hard limit.
  const ip=req.headers['x-real-ip']||'unknown',now=Date.now();
  for(const [id,v] of requests)if(now-v.time>=60000)requests.delete(id);
  const entry=requests.get(ip)||{time:now,count:0};
  requests.set(ip,entry);
  if(++entry.count>12)return res.status(429).end();
  const points=[start,end].map(([x,y])=>y.toFixed(6)+','+x.toFixed(6)).join(':');
  const params=new URLSearchParams({key,traffic:live!==false,travelMode:'car',routeType:'fastest',
    maxAlternatives:2,sectionType:'traffic',instructionsType:'text',language:'es-ES'});
  const options={signal:AbortSignal.timeout(8000),redirect:'error'};
  if(avoid.length){
    const rectangles=avoid.map(([lon,lat])=>{
      const dy=21/110500,dx=dy/Math.max(.01,Math.cos(lat*Math.PI/180));
      return {southWestCorner:{latitude:lat-dy,longitude:lon-dx},northEastCorner:{latitude:lat+dy,longitude:lon+dx}};
    });
    Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({avoidAreas:{rectangles}})});
  }
  try{
    const reply=await fetch('https://api.tomtom.com/routing/1/calculateRoute/'+points+'/json?'+params,
      options);
    if(!reply.ok)return res.status(reply.status===429?429:502).json({error:[401,403].includes(reply.status)?'access':'provider'});
    const {routes}=await reply.json();
    if(!Array.isArray(routes)||!routes.length)throw Error();
    return res.status(200).json({routes});
  }catch{return res.status(502).json({error:'provider'});}
}

