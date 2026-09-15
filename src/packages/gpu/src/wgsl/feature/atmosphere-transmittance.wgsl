// Read-only optical queries shared by precomputation and the scene integrator.
@group(3) @binding(0) var atmosphereSampler: sampler;
@group(3) @binding(1) var atmosphereTransmittanceTexture: texture_2d<f32>;
fn atmosphereTransmittanceToTop(r:f32,mu:f32)->vec3<f32> {
  return textureSampleLevel(atmosphereTransmittanceTexture,atmosphereSampler,atmosphereTransmittanceUV(r,mu),0.0).rgb;
}
fn atmosphereTransmittanceToSun(r:f32,muS:f32)->vec3<f32> {
  let sinHorizon=atmosphere.radiiAndPhase.x/r;
  let cosHorizon=-sqrt(max(1.0-sinHorizon*sinHorizon,0.0));
  let halfWidth=sinHorizon*atmosphere.radiiAndPhase.z;
  return atmosphereTransmittanceToTop(r,muS)*smoothstep(-halfWidth,halfWidth,muS-cosHorizon);
}
