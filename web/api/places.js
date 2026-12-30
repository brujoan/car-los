import {local} from '../lib/local.js';
export default async function places(req,res){
  const esp=local(req,res);
  if(esp&&req.method==='OPTIONS')return res.status(204).end();
  if(req.method!=='GET')return res.status(405).end();
  const q=typeof req.query.q==='string'?req.query.q.trim():'';
  if(q.length<3||q.length>160)return res.status(400).end();
  const params=new URLSearchParams({q,lat:41.38,lon:2.17,limit:5});
  try{
    const response=await fetch('https://photon.komoot.io/api/?'+params,{
      headers:{Accept:'application/json','User-Agent':'car-los/0.5 (+https://car-los.vercel.app)'},
      signal:AbortSignal.timeout(6500)
    });
    if(!response.ok)throw Error();
    const {features}=await response.json();
    if(!Array.isArray(features))throw Error();
    res.setHeader('Cache-Control','private, max-age=300');
    return res.status(200).json({features:features.slice(0,5)});
  }catch{return res.status(502).json({error:'Búsqueda temporalmente no disponible'});}
}
