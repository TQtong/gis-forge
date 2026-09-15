@group(3) @binding(3) var atmosphereScatteringTexture: texture_3d<f32>;
@group(3) @binding(4) var atmosphereMieTexture: texture_3d<f32>;
@group(3) @binding(5) var atmosphereHigherTexture: texture_3d<f32>;
// Hardware filtering resolves r/mu/muS; explicit interpolation resolves nu.
fn atmosphereScatteringSample(lut:texture_3d<f32>,coord:vec4<f32>)->vec3<f32> {
  let nu=coord.x*7.0;let slice=floor(nu);let weight=nu-slice;
  let a=vec3<f32>((slice+coord.y)/8.0,coord.z,coord.w);
  let b=vec3<f32>((min(slice+1.0,7.0)+coord.y)/8.0,coord.z,coord.w);
  return mix(textureSampleLevel(lut,atmosphereSampler,a,0.0).rgb,textureSampleLevel(lut,atmosphereSampler,b,0.0).rgb,weight);
}
fn atmosphereSkyRadiance(r:f32,mu:f32,muS:f32,nu:f32,ground:bool)->vec3<f32> {
  let coord=atmosphereScatteringCoord(r,mu,muS,nu,ground);
  return atmosphereScatteringSample(atmosphereScatteringTexture,coord)*atmosphereRayleighPhase(nu)
    +atmosphereScatteringSample(atmosphereMieTexture,coord)*atmosphereMiePhase(nu)
    +atmosphereScatteringSample(atmosphereHigherTexture,coord);
}
