// {{FEATURE_MODULES}}
@group(1) @binding(0) var<uniform> atmosphereJob: vec4<u32>;
@group(2) @binding(0) var outputLUT: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8,1) fn cs_main(@builtin(global_invocation_id) id:vec3<u32>) {
  let pixel=id.xy+atmosphereJob.xy;
  if(any(pixel>=vec2<u32>(ATMO_TRANS_SIZE))){return;}
  let parameters=atmosphereTransmittanceParameters(vec2<f32>(pixel)+.5);
  let r=parameters.x;let mu=parameters.y;let distance=atmosphereTopDistance(r,mu);let step=distance/500.0;
  var optical=vec3<f32>(0.0);
  // Trapezoidal optical-depth integral, including both end points.
  for(var i=0u;i<=500u;i++){
    let d=f32(i)*step;let height=max(sqrt(max(r*r+2.0*r*mu*d+d*d,0.0))-atmosphere.radiiAndPhase.x,0.0);
    let weight=select(1.0,.5,i==0u||i==500u);
    optical+=atmosphereMedium(height).extinction*weight*step;
  }
  textureStore(outputLUT,pixel,vec4<f32>(exp(-optical),1.0));
}
