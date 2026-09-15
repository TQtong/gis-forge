/** Earth scattering model shared by CPU validation and native GPU preparation. */
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';

/** Density at height h is clamp(expTerm*exp(expScale*h)+linearTerm*h+constantTerm,0,1). */
export interface AtmosphereDensityLayer {
  /** Layer boundary height in metres; only the first layer's width selects the profile. */ readonly width: number;
  /** Dimensionless exponential coefficient. */ readonly expTerm: number;
  /** Exponential coefficient in inverse metres. */ readonly expScale: number;
  /** Linear coefficient in inverse metres. */ readonly linearTerm: number;
  /** Dimensionless constant coefficient. */ readonly constantTerm: number;
}
/** Complete physical inputs; all lengths and inverse lengths use metres on the CPU. */
export interface GlobeAtmosphereParameters {
  /** Radius of the reference sphere in metres. */ readonly bottomRadius: number;
  /** Outer radius, strictly larger than bottomRadius. */ readonly topRadius: number;
  /** Solar angular radius used by the precomputed horizon integral, radians. */ readonly sunAngularRadius: number;
  /** Cornette–Shanks asymmetry parameter, strictly between -1 and 1. */ readonly mieG: number;
  /** Global density multiplier in [0,5]. */ readonly densityScale: number;
  /** Minimum precomputed solar zenith cosine, in [-1,0). */ readonly minCosLight: number;
  /** Rayleigh number-density profile. */ readonly rayleighDensity: readonly [AtmosphereDensityLayer,AtmosphereDensityLayer];
  /** Mie number-density profile. */ readonly mieDensity: readonly [AtmosphereDensityLayer,AtmosphereDensityLayer];
  /** Absorbing molecule density profile. */ readonly absorptionDensity: readonly [AtmosphereDensityLayer,AtmosphereDensityLayer];
  /** Rayleigh RGB scattering coefficients, inverse metres. */ readonly rayleighScattering: readonly [number,number,number];
  /** Mie RGB scattering coefficients, inverse metres. */ readonly mieScattering: readonly [number,number,number];
  /** Mie RGB extinction, at least the scattering coefficient. */ readonly mieExtinction: readonly [number,number,number];
  /** Absorption RGB extinction, inverse metres. */ readonly absorptionExtinction: readonly [number,number,number];
  /** Solar spectral irradiance, reference model RGB samples. */ readonly solarIrradiance: readonly [number,number,number];
  /** Average ground reflectance in [0,1]. */ readonly groundAlbedo: readonly [number,number,number];
}
/** Reference model conversion from metres to kilometres on GPU. */
export const ATMOSPHERE_METRES_TO_UNIT = .001;
/** 8 vec4 physical blocks and six 32-byte density layers. */
export const ATMOSPHERE_PARAMETER_BYTES = 320;

/** Build a complete independent Earth model based on three-geospatial/Bruneton.
 * @param densityScale Dimensionless density, default one. @returns Immutable physical parameters.
 * @stability experimental @example const parameters=createEarthAtmosphereParameters();
 */
export function createEarthAtmosphereParameters(densityScale=1): GlobeAtmosphereParameters {
  const layer=(width=0,expTerm=0,expScale=0,linearTerm=0,constantTerm=0):AtmosphereDensityLayer=>Object.freeze({width,expTerm,expScale,linearTerm,constantTerm});
  const triple=(x:number,y=x,z=x):readonly [number,number,number]=>Object.freeze([x,y,z]);
  const profile=(a:AtmosphereDensityLayer,b:AtmosphereDensityLayer):readonly [AtmosphereDensityLayer,AtmosphereDensityLayer]=>Object.freeze([a,b]);
  const result:GlobeAtmosphereParameters=Object.freeze({bottomRadius:6360000,topRadius:6420000,sunAngularRadius:.004675,mieG:.8,densityScale,minCosLight:-.5,
    rayleighDensity:profile(layer(),layer(0,1,-1/8000)),mieDensity:profile(layer(),layer(0,1,-1/1200)),
    absorptionDensity:profile(layer(25000,0,0,1/15000,-2/3),layer(0,0,0,-1/15000,8/3)),
    rayleighScattering:triple(.000005802,.000013558,.0000331),mieScattering:triple(.000003996),mieExtinction:triple(.00000444),
    absorptionExtinction:triple(.00000065,.000001881,.000000085),solarIrradiance:triple(1.474,1.8504,1.91198),groundAlbedo:triple(.3)});
  validateAtmosphereParameters(result);return result;
}

/** Reject invalid physical parameters before publishing a candidate LUT generation.
 * @param p Complete candidate. @returns No value. @stability internal @example validateAtmosphereParameters(parameters);
 */
export function validateAtmosphereParameters(p:GlobeAtmosphereParameters):void {
  const invalid=():never=>{throw new GeoForgeError(GeoForgeErrorCode.INVALID_EFFECTS_CONFIG,'Atmosphere parameters require finite physical coefficients and ordered positive radii.');};
  if(!p||![p.bottomRadius,p.topRadius,p.sunAngularRadius,p.mieG,p.densityScale,p.minCosLight].every(Number.isFinite)
    ||p.bottomRadius<=0||p.topRadius<=p.bottomRadius||p.topRadius>1e9||Math.fround(p.topRadius*.001)<=Math.fround(p.bottomRadius*.001)||p.sunAngularRadius<=0||p.sunAngularRadius>=Math.PI/2
    ||Math.abs(p.mieG)>=.999||p.densityScale<0||p.densityScale>5||p.minCosLight< -1||p.minCosLight>=0)invalid();
  for(const v of [p.rayleighScattering,p.mieScattering,p.mieExtinction,p.absorptionExtinction,p.solarIrradiance,p.groundAlbedo])
    if(!Array.isArray(v)||v.length!==3||v.some(x=>!Number.isFinite(x)||x<0||x>1e10))invalid();
  for(let i=0;i<3;i++)if(p.mieScattering[i]>p.mieExtinction[i]||p.groundAlbedo[i]>1)invalid();
  for(const profile of [p.rayleighDensity,p.mieDensity,p.absorptionDensity]){
    if(!Array.isArray(profile)||profile.length!==2)invalid();
    for(const layer of profile)if(!layer||![layer.width,layer.expTerm,layer.expScale,layer.linearTerm,layer.constantTerm].every(Number.isFinite)
      ||layer.width<0||layer.width>p.topRadius||layer.expTerm<0||layer.expScale>0)invalid();
  }
}

/** Pack validated SI parameters into the padded kilometre-based WGSL block.
 * @param out At least 80 reusable floats. @param p Complete physical parameters.
 * @returns The same buffer; validation failures preserve it. @stability internal @example writeAtmosphereParameters(out,parameters);
 */
export function writeAtmosphereParameters(out:Float32Array,p:GlobeAtmosphereParameters):Float32Array {
  if(out.length<80)throw new GeoForgeError(GeoForgeErrorCode.INVALID_EFFECTS_CONFIG,'Atmosphere parameter block requires 80 floats.');
  validateAtmosphereParameters(p);out.fill(0,0,80);
  out[0]=p.bottomRadius*.001;out[1]=p.topRadius*.001;out[2]=p.sunAngularRadius;out[3]=p.mieG;
  const vectors=[p.rayleighScattering,p.mieScattering,p.mieExtinction,p.absorptionExtinction,p.solarIrradiance,p.groundAlbedo];
  for(let block=0;block<6;block++)for(let c=0;c<3;c++)out[4+block*4+c]=vectors[block][c]*(block<4?1000:1);
  out[7]=p.densityScale;out[11]=p.minCosLight;
  // First 128 bytes reserve an additional vec4 for compatible future spectral controls.
  let offset=32;for(const profile of [p.rayleighDensity,p.mieDensity,p.absorptionDensity])for(const layer of profile){
    out[offset]=layer.width*.001;out[offset+1]=layer.expTerm;out[offset+2]=layer.expScale*1000;
    out[offset+3]=layer.linearTerm*1000;out[offset+4]=layer.constantTerm;offset+=8;
  }
  return out;
}
