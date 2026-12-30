// Opt-in live integration smoke tests. Uses public, keyless demonstration services.
// NOT included in normal unit tests, to avoid constant traffic or noisy failures.
import {ROUTE_PRESETS,fetchRoadRoute,metersBetween,atDistance,projectOntoTrack,nextManeuver} from '../web/src/routing.js';
let failures=0;
for(const [key,preset] of Object.entries(ROUTE_PRESETS)){
  try{
    const result=await fetchRoadRoute(preset.start,preset.end);
    const direct=metersBetween(preset.start,preset.end);
    if(result.track.points.length<5)throw Error('Insufficient road vertices');
    if(result.track.distance <direct*0.9)throw Error('Route shorter than direct displacement');
    if(result.track.distance>direct*8)throw Error('Implausibly large detour');
    if(result.maneuvers.length<2)throw Error('No turn instructions');
    if(!Number.isFinite(result.seconds)||result.seconds<=0)throw Error('Invalid duration');
    let maxError=0;
    for(let i=0;i<60;i++){
      const p=atDistance(result.track,result.track.distance*i/59),snap=projectOntoTrack(result.track,p.position);
      if(!snap)throw Error('GPS map matching failed');
      maxError=Math.max(maxError,snap.error);
      if(snap.error>1)throw Error(`Simulated car departed route by ${snap.error.toFixed(2)}m`);
      if(!nextManeuver(result,p.progress)?.turn)throw Error('No navigation instruction');
    }
    console.log(`PASS ${key}: provider=${result.provider}, vertices=${result.track.points.length}, length=${Math.round(result.meters)}m, ETA=${Math.round(result.seconds)}s, turns=${result.maneuvers.length}, maxProjectionError=${maxError.toFixed(3)}m`);
  }catch(e){failures++;console.error(`FAIL ${key}: ${e.message}`);}
}
if(failures){console.error(`${failures} live route tests failed.`);process.exitCode=1;}
else console.log('PASS ALL FOUR LIVE ROAD-NETWORK ROUTES');