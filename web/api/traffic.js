// Official Servei Català de Trànsit WMS. No credentials, Google content or open URL proxy.
const SCT='https://sctwms.gencat.cat/WMS/mapserv.exe';
const PNG=[137,80,78,71,13,10,26,10];
export function validateBbox(value){
  if(typeof value!=='string')throw Error('Missing bbox');
  const a=value.split(',').map(Number);
  if(a.length!==4||!a.every(Number.isFinite))throw Error('Invalid bbox');
  const [west,south,east,north]=a;
  if(west<0||east>4.5||south<40.3||north>43.2||
     east<=west||north<=south||east-west>0.15||north-south>0.15)
    throw Error('Bbox must be within Catalonia and less than 0.15 degrees');
  return a.map(n=>n.toFixed(7)).join(',');
}
export function buildWmsURL(bbox){
  const u=new URL(SCT);
  // Exact map argument published by the SCT. It selects a fixed server-side mapfile.
  u.searchParams.set('map','\\\\localhost\\AGATA\\EstatDelTransit.map');
  const params={SERVICE:'WMS',VERSION:'1.1.1',REQUEST:'GetMap',LAYERS:'AFECTACIONS_DE_CIRCULACIO',
    STYLES:'',TRANSPARENT:'TRUE',FORMAT:'image/png',SRS:'EPSG:4326',
    BBOX:bbox,WIDTH:'640',HEIGHT:'640'};
  for(const [k,v] of Object.entries(params))u.searchParams.set(k,v);
  return u.toString();
}
export const isPNG=bytes=>PNG.every((v,i)=>bytes?.[i]===v);
export default async function handler(req,res){
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Vary','Origin');
  if(req.method!=='GET'){res.setHeader('Allow','GET');return res.status(405).json({error:'GET only'});}
  let bbox;try{bbox=validateBbox(String(req.query?.bbox??''));}
  catch(e){return res.status(400).json({error:e.message});}
  try{
    const response=await fetch(buildWmsURL(bbox),{signal:AbortSignal.timeout(9000),
      headers:{Accept:'image/png','User-Agent':'car-los-open-traffic/0.4 (+https://car-los.vercel.app)'}});
    if(!response.ok)throw Error('SCT HTTP '+response.status);
    const bytes=new Uint8Array(await response.arrayBuffer());
    if(bytes.length>5_000_000||!isPNG(bytes))throw Error('SCT did not return a PNG WMS map');
    res.setHeader('Content-Type','image/png');
    res.setHeader('Cache-Control','public, max-age=60, s-maxage=480, stale-while-revalidate=120');
    res.setHeader('X-Traffic-Source','SCT-WMS-affected-roads');
    return res.status(200).send(Buffer.from(bytes));
  }catch(e){
    // No fabricated traffic overlay if the official service is down.
    res.setHeader('Cache-Control','no-store');
    return res.status(502).json({error:'Official SCT traffic unavailable',detail:String(e.message||e).slice(0,120)});
  }
}
