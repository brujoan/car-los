// The ESP32 serves the UI over HTTP on a private IPv4 address or mDNS name.
export function local(req,res){
  try{
    const origin=req.headers.origin,u=new URL(origin);
    if(u.origin!==origin||u.protocol!=='http:'||!/^((10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+|[a-z0-9-]+\.local)$/.test(u.hostname))return false;
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Methods','POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Content-Type');
    return true;
  }catch{return false;}
}
