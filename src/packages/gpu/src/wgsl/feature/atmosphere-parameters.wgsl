// Bruneton / three-geospatial Earth model. Units: kilometres, inverse kilometres.
// Copyright and redistribution notices: public/3d-effects/licenses/atmosphere-BSD.txt.
struct AtmosphereDensityLayer { terms: vec4<f32>, constantAndPadding: vec4<f32> };
struct AtmosphereParameters {
  radiiAndPhase: vec4<f32>,
  rayleighAndDensity: vec4<f32>,
  mieAndMinCosLight: vec4<f32>,
  mieExtinction: vec4<f32>,
  absorptionExtinction: vec4<f32>,
  solarIrradiance: vec4<f32>,
  groundAlbedo: vec4<f32>,
  reserved: vec4<f32>,
  rayleighDensity: array<AtmosphereDensityLayer,2>,
  mieDensity: array<AtmosphereDensityLayer,2>,
  absorptionDensity: array<AtmosphereDensityLayer,2>,
};
@group(0) @binding(0) var<uniform> atmosphere: AtmosphereParameters;
const ATMO_PI=3.141592653589793;
const ATMO_TRANS_SIZE=vec2<f32>(256.0,64.0);
const ATMO_MULTI_SIZE=vec2<f32>(64.0,64.0);
const ATMO_IRR_SIZE=vec2<f32>(64.0,16.0);
const ATMO_SCATTER_SIZE=vec3<u32>(256u,128u,32u);
struct AtmosphereMedium { rayleigh:vec3<f32>, mie:vec3<f32>, scattering:vec3<f32>, extinction:vec3<f32> };
fn atmosphereLayerDensity(layer:AtmosphereDensityLayer,h:f32)->f32 {
  return clamp(layer.terms.y*exp(layer.terms.z*h)+layer.terms.w*h+layer.constantAndPadding.x,0.0,1.0);
}
fn atmosphereDensity(profile:array<AtmosphereDensityLayer,2>,h:f32)->f32 {
  if(h<profile[0].terms.x){return atmosphereLayerDensity(profile[0],h)*atmosphere.rayleighAndDensity.w;}
  return atmosphereLayerDensity(profile[1],h)*atmosphere.rayleighAndDensity.w;
}
fn atmosphereMedium(h:f32)->AtmosphereMedium {
  let rayleigh=atmosphere.rayleighAndDensity.rgb*atmosphereDensity(atmosphere.rayleighDensity,h);
  let mieDensity=atmosphereDensity(atmosphere.mieDensity,h);
  let mie=atmosphere.mieAndMinCosLight.rgb*mieDensity;
  let extinction=rayleigh+atmosphere.mieExtinction.rgb*mieDensity
    +atmosphere.absorptionExtinction.rgb*atmosphereDensity(atmosphere.absorptionDensity,h);
  return AtmosphereMedium(rayleigh,mie,rayleigh+mie,extinction);
}
// Analytic constant-medium integration, using the continuous zero-extinction limit.
fn atmosphereSegmentWeight(extinction:vec3<f32>,distance:f32)->vec3<f32> {
  let optical=extinction*distance;
  let series=vec3<f32>(distance)*(1.0-optical*0.5+optical*optical/6.0);
  return select((1.0-exp(-optical))/max(extinction,vec3<f32>(1e-30)),series,optical<vec3<f32>(1e-3));
}
fn atmosphereRayleighPhase(nu:f32)->f32 {return 3.0/(16.0*ATMO_PI)*(1.0+nu*nu);}
fn atmosphereMiePhase(nu:f32)->f32 {
  let g=atmosphere.radiiAndPhase.w;
  return 3.0/(8.0*ATMO_PI)*(1.0-g*g)/(2.0+g*g)*(1.0+nu*nu)/pow(max(1.0+g*g-2.0*g*nu,1e-6),1.5);
}
