@group(3) @binding(2) var atmosphereMultipleTexture: texture_2d<f32>;
// Isotropic multiple-scattering transfer per unit solar irradiance.
fn atmosphereMultiple(r:f32,muS:f32)->vec3<f32> {
  let unit=vec2<f32>(muS*.5+.5,(r-atmosphere.radiiAndPhase.x)/(atmosphere.radiiAndPhase.y-atmosphere.radiiAndPhase.x));
  return textureSampleLevel(atmosphereMultipleTexture,atmosphereSampler,atmosphereSubUV(unit,ATMO_MULTI_SIZE),0.0).rgb;
}
