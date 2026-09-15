// {{FEATURE_MODULES}}
@group(1) @binding(0) var<uniform> atmosphereJob: vec4<u32>;
@group(2) @binding(0) var outputLUT: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,2,1) fn cs_main(@builtin(global_invocation_id) id:vec3<u32>) {
  let pixel=id.xy+atmosphereJob.xy;if(any(pixel>=vec2<u32>(ATMO_IRR_SIZE))){return;}
  let unit=atmosphereUnit((vec2<f32>(pixel)+.5)/ATMO_IRR_SIZE,ATMO_IRR_SIZE);
  let muS=unit.x*2.0-1.0;let r=mix(atmosphere.radiiAndPhase.x,atmosphere.radiiAndPhase.y,unit.y);
  let light=vec3<f32>(sqrt(max(1.0-muS*muS,0.0)),0.0,muS);let delta=ATMO_PI/32.0;var irradiance=vec3<f32>(0.0);
  // Integrate the upper hemisphere, including projected solid angle cos(theta).
  for(var j=0u;j<16u;j++){
    let theta=(f32(j)+.5)*delta;let sinTheta=sin(theta);let mu=cos(theta);
    for(var i=0u;i<64u;i++){
      let phi=(f32(i)+.5)*delta;let direction=vec3<f32>(cos(phi)*sinTheta,sin(phi)*sinTheta,mu);
      irradiance+=atmosphereSkyRadiance(r,mu,muS,dot(direction,light),false)*mu*sinTheta*delta*delta;
    }
  }
  textureStore(outputLUT,pixel,vec4<f32>(irradiance,1.0));
}
