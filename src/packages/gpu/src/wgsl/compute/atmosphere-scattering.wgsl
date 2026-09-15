// {{FEATURE_MODULES}}
@group(1) @binding(0) var<uniform> atmosphereJob: vec4<u32>;
@group(2) @binding(0) var outputRayleigh: texture_storage_3d<rgba16float,write>;
@group(2) @binding(1) var outputMie: texture_storage_3d<rgba16float,write>;
@group(2) @binding(2) var outputHigher: texture_storage_3d<rgba16float,write>;
@compute @workgroup_size(8,8,1) fn cs_main(@builtin(global_invocation_id) id:vec3<u32>) {
  let pixel=id+atmosphereJob.xyz;if(any(pixel>=ATMO_SCATTER_SIZE)){return;}
  let p=atmosphereScatteringParameters(vec3<f32>(pixel)+.5);
  let distance=atmosphereNearestDistance(p.r,p.mu,p.ground);
  let samples=mix(14.0,30.0,distance/100.0);let count=floor(samples);let floorDistance=distance*count/samples;
  var rayleigh=vec3<f32>(0.0);var mie=vec3<f32>(0.0);var higher=vec3<f32>(0.0);var transmission=vec3<f32>(1.0);
  // Quadratic intervals concentrate samples near the observer; include the final partial interval.
  for(var i=0u;f32(i)<samples;i++){
    let a=f32(i)/count;let b=f32(i+1u)/count;
    let start=a*a*floorDistance;let end=select(b*b*floorDistance,distance,b*b>1.0);
    let step=max(end-start,0.0);let d=start+.3*step;
    let radius=clamp(sqrt(max(p.r*p.r+2.0*p.r*p.mu*d+d*d,0.0)),atmosphere.radiiAndPhase.x,atmosphere.radiiAndPhase.y);
    let lightCos=clamp((p.r*p.muS+d*p.nu)/radius,-1.0,1.0);let medium=atmosphereMedium(radius-atmosphere.radiiAndPhase.x);
    let weight=transmission*atmosphereSegmentWeight(medium.extinction,step)*atmosphere.solarIrradiance.rgb;
    let sunlight=atmosphereTransmittanceToSun(radius,lightCos);
    rayleigh+=weight*sunlight*medium.rayleigh;mie+=weight*sunlight*medium.mie;
    higher+=weight*atmosphereMultiple(radius,lightCos)*medium.scattering;
    transmission*=exp(-medium.extinction*step);
  }
  textureStore(outputRayleigh,pixel,vec4<f32>(rayleigh,1.0));textureStore(outputMie,pixel,vec4<f32>(mie,1.0));
  textureStore(outputHigher,pixel,vec4<f32>(higher,1.0));
}
