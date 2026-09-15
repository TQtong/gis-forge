@group(3) @binding(6) var atmosphereIrradianceTexture: texture_2d<f32>;
fn atmosphereIrradiance(r:f32,muS:f32)->vec3<f32> {
  let unit=vec2<f32>(muS*.5+.5,(r-atmosphere.radiiAndPhase.x)/(atmosphere.radiiAndPhase.y-atmosphere.radiiAndPhase.x));
  return textureSampleLevel(atmosphereIrradianceTexture,atmosphereSampler,atmosphereSubUV(unit,ATMO_IRR_SIZE),0.0).rgb;
}
