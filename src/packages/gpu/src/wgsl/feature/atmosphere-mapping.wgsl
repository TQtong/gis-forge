fn atmosphereHorizonDistance(r:f32)->f32 {
  let bottom=atmosphere.radiiAndPhase.x;return sqrt(max((r-bottom)*(r+bottom),0.0));
}
fn atmosphereTopDistance(r:f32,mu:f32)->f32 {
  let top=atmosphere.radiiAndPhase.y;
  let root=sqrt(max((top-r)*(top+r)+r*r*mu*mu,0.0));
  // Rationalize the outward root near the outer boundary to avoid cancellation.
  if(mu>=0.0){return max((top-r)*(top+r)/max(root+r*mu,1e-20),0.0);}
  return max(-r*mu+root,0.0);
}
fn atmosphereGroundDistance(r:f32,mu:f32)->f32 {
  let rho=atmosphereHorizonDistance(r);let root=sqrt(max(r*r*mu*mu-rho*rho,0.0));
  return max(rho*rho/max(-r*mu+root,1e-20),0.0);
}
fn atmosphereIntersectsGround(r:f32,mu:f32)->bool {
  let rho=atmosphereHorizonDistance(r);return mu<0.0&&r*r*mu*mu>=rho*rho;
}
fn atmosphereNearestDistance(r:f32,mu:f32,ground:bool)->f32 {
  if(ground){return atmosphereGroundDistance(r,mu);}return atmosphereTopDistance(r,mu);
}
fn atmosphereSubUV(unit:vec2<f32>,size:vec2<f32>)->vec2<f32> {return (0.5+clamp(unit,vec2<f32>(0.0),vec2<f32>(1.0))*(size-1.0))/size;}
fn atmosphereUnit(uv:vec2<f32>,size:vec2<f32>)->vec2<f32> {return clamp((uv*size-0.5)/(size-1.0),vec2<f32>(0.0),vec2<f32>(1.0));}
fn atmosphereTransmittanceUV(r:f32,mu:f32)->vec2<f32> {
  let top=atmosphere.radiiAndPhase.y;let H=atmosphereHorizonDistance(top);let rho=atmosphereHorizonDistance(r);
  let minimum=top-r;let maximum=rho+H;
  return atmosphereSubUV(vec2<f32>((atmosphereTopDistance(r,mu)-minimum)/max(maximum-minimum,1e-20),rho/H),ATMO_TRANS_SIZE);
}
fn atmosphereTransmittanceParameters(pixel:vec2<f32>)->vec2<f32> {
  let unit=atmosphereUnit(pixel/ATMO_TRANS_SIZE,ATMO_TRANS_SIZE);
  let bottom=atmosphere.radiiAndPhase.x;let top=atmosphere.radiiAndPhase.y;let H=atmosphereHorizonDistance(top);
  let rho=unit.y*H;let r=sqrt(rho*rho+bottom*bottom);let d=mix(top-r,rho+H,unit.x);
  var mu=1.0;if(d>0.0){mu=clamp((H*H-rho*rho-d*d)/(2.0*r*d),-1.0,1.0);}return vec2<f32>(r,mu);
}
struct AtmosphereScatteringParameters {r:f32,mu:f32,muS:f32,nu:f32,ground:bool};
// Packed 4D texture: x=nu(8)*muS(32), y=mu(128 split at horizon), z=radius(32).
fn atmosphereScatteringParameters(pixel:vec3<f32>)->AtmosphereScatteringParameters {
  let bottom=atmosphere.radiiAndPhase.x;let top=atmosphere.radiiAndPhase.y;let H=atmosphereHorizonDistance(top);
  let rho=H*clamp((pixel.z-0.5)/31.0,0.0,1.0);let r=sqrt(rho*rho+bottom*bottom);let ground=pixel.y<64.0;
  var mu=1.0;
  if(ground){let d=mix(r-bottom,rho,clamp(((1.0-pixel.y/64.0)*64.0-0.5)/63.0,0.0,1.0));
    mu=-1.0;if(d>0.0){mu=clamp(-(rho*rho+d*d)/(2.0*r*d),-1.0,1.0);}
  }else{let d=mix(top-r,rho+H,clamp((pixel.y-64.5)/63.0,0.0,1.0));
    if(d>0.0){mu=clamp((H*H-rho*rho-d*d)/(2.0*r*d),-1.0,1.0);}}
  let xMuS=clamp((pixel.x-floor(pixel.x/32.0)*32.0-0.5)/31.0,0.0,1.0);
  let dMin=top-bottom;let A=(atmosphereTopDistance(bottom,atmosphere.mieAndMinCosLight.w)-dMin)/(H-dMin);
  let a=(A-xMuS*A)/(1.0+xMuS*A);let d=dMin+min(a,A)*(H-dMin);
  let muS=clamp((H*H-d*d)/(2.0*bottom*d),-1.0,1.0);
  let span=sqrt(max((1.0-mu*mu)*(1.0-muS*muS),0.0));
  let nu=clamp(floor(pixel.x/32.0)/7.0*2.0-1.0,mu*muS-span,mu*muS+span);
  return AtmosphereScatteringParameters(r,mu,muS,nu,ground);
}
fn atmosphereScatteringCoord(r:f32,mu:f32,muS:f32,nu:f32,ground:bool)->vec4<f32> {
  let bottom=atmosphere.radiiAndPhase.x;let top=atmosphere.radiiAndPhase.y;let H=atmosphereHorizonDistance(top);let rho=atmosphereHorizonDistance(r);
  let rCoord=(0.5+rho/H*31.0)/32.0;var muCoord=0.0;
  if(ground){let dMin=r-bottom;let d=atmosphereGroundDistance(r,mu);var x=0.0;
    if(rho>dMin){x=(d-dMin)/(rho-dMin);}muCoord=0.5-0.5*(0.5+clamp(x,0.0,1.0)*63.0)/64.0;
  }else{let dMin=top-r;let x=(atmosphereTopDistance(r,mu)-dMin)/max(rho+H-dMin,1e-20);
    muCoord=0.5+0.5*(0.5+clamp(x,0.0,1.0)*63.0)/64.0;}
  let dMin=top-bottom;let a=(atmosphereTopDistance(bottom,muS)-dMin)/(H-dMin);
  let A=(atmosphereTopDistance(bottom,atmosphere.mieAndMinCosLight.w)-dMin)/(H-dMin);
  let muSCoord=(0.5+max(1.0-a/A,0.0)/(1.0+a)*31.0)/32.0;
  return vec4<f32>(clamp(nu*.5+.5,0.0,1.0),muSCoord,muCoord,rCoord);
}
