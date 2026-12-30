// Smooth navigation camera and adaptive ETA, independent of browser UI.
import {atDistance,bearingBetween,metersBetween} from './routing.js';
export const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
export const shortestTurn=(from,to)=>((to-from+540)%360+360)%360-180;
export const normalizeBearing=v=>((v%360)+360)%360;
export const lerpBearing=(from,to,alpha)=>normalizeBearing(from+shortestTurn(from,to)*clamp(alpha,0,1));
export function routeLookaheadBearing(track,distance,radius=10){
 if(!track?.points?.length||track.points.length<2)return 0;
 const d=clamp(distance,0,track.distance);
 const near=atDistance(track,Math.max(0,d-radius)).position;
 const far=atDistance(track,Math.min(track.distance,d+radius)).position;
 return metersBetween(near,far)>0.3?bearingBetween(near,far):atDistance(track,d).bearing;
}
export class CameraFollower{
 constructor({position=[0,0],bearing=0,positionTime=0.16,headingTime=0.24}={}){
  this.position=[...position];this.bearing=normalizeBearing(bearing);
  this.targetPosition=[...position];this.targetBearing=this.bearing;
  this.positionTime=positionTime;this.headingTime=headingTime;
 }
 target(position,bearing){
  if(!Array.isArray(position)||position.length!==2||!position.every(Number.isFinite))return;
  this.targetPosition=[...position];
  if(Number.isFinite(bearing))this.targetBearing=normalizeBearing(bearing);
 }
 reset(position,bearing=0){
  this.position=[...position];this.targetPosition=[...position];
  this.bearing=normalizeBearing(bearing);this.targetBearing=this.bearing;
 }
 step(seconds){
  const dt=clamp(seconds||0,0,0.12);
  const p=1-Math.exp(-dt/this.positionTime);
  const h=1-Math.exp(-dt/this.headingTime);
  this.position[0]+=(this.targetPosition[0]-this.position[0])*p;
  this.position[1]+=(this.targetPosition[1]-this.position[1])*p;
  this.bearing=lerpBearing(this.bearing,this.targetBearing,h);
  return {position:[...this.position],bearing:this.bearing};
 }
}
export class AdaptiveETA{
 constructor(){this.samples=[];}
 reset(){this.samples=[];}
 add({at=Date.now(),speedKmh,progressMeters}){
  if(!Number.isFinite(speedKmh)||!Number.isFinite(progressMeters))return;
  this.samples.push({at,speedKmh:clamp(speedKmh,0,160),progressMeters});
  const cutoff=at-90000;
  this.samples=this.samples.filter(s=>s.at>=cutoff).slice(-180);
 }
 calculate(route,progressMeters,now=Date.now()){
  if(!route?.track?.distance||!Number.isFinite(route.seconds))return null;
  const remaining=Math.max(0,route.track.distance-progressMeters);
  const baseline=Math.max(0,route.seconds*remaining/route.track.distance);
  const samples=this.samples.filter(s=>s.at>=now-60000);
  if(samples.length<3||samples.at(-1).at-samples[0].at<18000||remaining<60)
   return {seconds:baseline,mode:'base',reference:baseline};
  const elapsed=(samples.at(-1).at-samples[0].at)/1000;
  const driven=samples.at(-1).progressMeters-samples[0].progressMeters;
  const observed=driven/Math.max(1,elapsed);
  const reference=route.track.distance/Math.max(1,route.seconds);
  const factor=clamp(reference/Math.max(observed,reference/2.5),0.8,2.5);
  const trust=clamp((elapsed-18)/42,0,0.65);
  return {seconds:baseline*(1+(factor-1)*trust),mode:'observed',reference:baseline,factor:1+(factor-1)*trust};
 }
}
