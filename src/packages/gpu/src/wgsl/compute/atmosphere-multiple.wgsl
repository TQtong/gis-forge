// {{FEATURE_MODULES}}
@group(1) @binding(0) var<uniform> atmosphereJob: vec4<u32>;
@group(2) @binding(0) var outputLUT: texture_storage_2d<rgba16float,write>;
var<workgroup> multipleSamples: array<vec3<f32>,64>;
var<workgroup> transferSamples: array<vec3<f32>,64>;
@compute @workgroup_size(1,1,64) fn cs_main(@builtin(workgroup_id) group:vec3<u32>,@builtin(local_invocation_index) index:u32) {
  let pixel=group.xy+atmosphereJob.xy;
  let unit=atmosphereUnit((vec2<f32>(pixel)+.5)/ATMO_MULTI_SIZE,ATMO_MULTI_SIZE);
  let muS=unit.x*2.0-1.0;let r=mix(atmosphere.radiiAndPhase.x,atmosphere.radiiAndPhase.y,unit.y);
  // Spherical Fibonacci directions remove the polar bias of a latitude grid.
  let mu=1.0-(f32(index)+.5)*2.0/64.0;let theta=f32(index)*(2.0*ATMO_PI/1.618033988749895);
  let direction=vec3<f32>(cos(theta)*sqrt(1.0-mu*mu),sin(theta)*sqrt(1.0-mu*mu),mu);
  let nu=dot(direction,vec3<f32>(0.0,sqrt(max(1.0-muS*muS,0.0)),muS));
  let ground=atmosphereIntersectsGround(r,mu);let distance=atmosphereNearestDistance(r,mu,ground);
  var radiance=vec3<f32>(0.0);var transfer=vec3<f32>(0.0);var transmission=vec3<f32>(1.0);var previous=0.0;
  for(var i=0u;i<20u;i++){
    let d=distance*(f32(i)+.3)/20.0;let step=d-previous;previous=d;
    let radius=clamp(sqrt(max(r*r+2.0*r*mu*d+d*d,0.0)),atmosphere.radiiAndPhase.x,atmosphere.radiiAndPhase.y);
    let lightCos=clamp((r*muS+d*nu)/radius,-1.0,1.0);let medium=atmosphereMedium(radius-atmosphere.radiiAndPhase.x);
    let weight=atmosphereSegmentWeight(medium.extinction,step);
    transfer+=transmission*medium.scattering*weight;
    radiance+=transmission*atmosphereTransmittanceToSun(radius,lightCos)*medium.scattering*weight/(4.0*ATMO_PI);
    transmission*=exp(-medium.extinction*step);
  }
  if(ground){
    let lightCos=clamp((r*muS+distance*nu)/atmosphere.radiiAndPhase.x,-1.0,1.0);
    // This table is per unit solar irradiance. Apply the solar spectrum once,
    // when integrating scattering, including this ground-reflected source.
    radiance+=atmosphereTransmittanceToSun(atmosphere.radiiAndPhase.x,lightCos)*transmission*max(lightCos,0.0)*atmosphere.groundAlbedo.rgb/ATMO_PI;
  }
  multipleSamples[index]=radiance/64.0;transferSamples[index]=transfer/64.0;workgroupBarrier();
  for(var stride=32u;stride>0u;stride/=2u){
    if(index<stride){multipleSamples[index]+=multipleSamples[index+stride];transferSamples[index]+=transferSamples[index+stride];}
    workgroupBarrier();
  }
  if(index==0u){textureStore(outputLUT,pixel,vec4<f32>(multipleSamples[0]/max(1.0-transferSamples[0],vec3<f32>(1e-6)),1.0));}
}
