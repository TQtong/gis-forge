/** L2 compatibility factories for the shared L0 reversed-depth cascade mathematics. */
import { writeCascadeLightVP, writeCascadeSplits, type CascadeProjection } from '../../../core/src/math/csm.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';

/** Directional shadow split and projection parameters, in the camera's coordinate space. */
export interface CSMParams extends CascadeProjection {
  /** Integer cascade count, 1 through 4. */
  readonly numCascades:number;
  /** Effective shadow cutoff in metres, bounded by the camera far plane. */
  readonly shadowDistance:number;
  /** Logarithmic split weight in [0,1]; zero is uniform, one logarithmic. */
  readonly lambda:number;
}
/** Cascade output storage; may be reused when calling computeCSMCascades. */
export interface CSMCascades {
  /** End distance of every cascade. */
  readonly splits:Float64Array;
  /** Packed column-major light matrices, 16 elements per cascade. */
  readonly lightViewProj:Float64Array;
}

/**
 * Compute practical cascade splits, optionally reusing caller storage.
 * @param params Validated camera clip distances and split controls.
 * @param out Optional output with room for every cascade.
 * @returns Split distances with the last equal to min(far, shadowDistance).
 * @example computeCascadeSplits(params, cachedSplits);
 * @stability experimental
 */
export function computeCascadeSplits(params:CSMParams,out?:Float64Array):Float64Array {
  if(!Number.isInteger(params.numCascades) || params.numCascades<1 || params.numCascades>4) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'CSM requires one to four cascades.');
  }
  return writeCascadeSplits(out ?? new Float64Array(params.numCascades),params.numCascades,
    params.near,params.far,params.shadowDistance,params.lambda);
}

/**
 * Fit a reversed orthographic matrix for a cascade, preserving the existing output argument.
 * @param invViewProj Column-major full camera inverse VP in Float64 ECEF or RTE coordinates.
 * @param nearDistance Cascade near distance.
 * @param farDistance Cascade far distance.
 * @param lightDir World direction towards the light source.
 * @param out Sixteen-element destination.
 * @param camera Full camera clip distances; omitted calls treat the supplied slice as the full frustum.
 * @returns Nothing; the output is updated in place.
 * @example computeLightSpaceVP(inv,1,100,light,out,{near:1,far:1000});
 * @stability experimental
 */
export function computeLightSpaceVP(invViewProj:Float64Array|number[],nearDistance:number,farDistance:number,
  lightDir:readonly[number,number,number],out:Float64Array,camera?:CascadeProjection):void {
  writeCascadeLightVP(out,invViewProj,nearDistance,farDistance,lightDir,camera ?? {near:nearDistance,far:farDistance});
}

/**
 * Compute all splits and column-major matrices, optionally using persistent output storage.
 * @param params Full camera projection and split settings.
 * @param invViewProj Full camera inverse VP; its coordinate origin must match all casters.
 * @param lightDir Direction towards the light source.
 * @param out Optional storage with capacity for all cascades.
 * @returns The supplied or newly allocated cascade storage.
 * @example computeCSMCascades(params,frame.inverseVP,sunDirection,cachedCascades);
 * @stability experimental
 */
export function computeCSMCascades(params:CSMParams,invViewProj:Float64Array|number[],
  lightDir:readonly[number,number,number],out?:CSMCascades):CSMCascades {
  const splits=computeCascadeSplits(params,out?.splits);
  const lightViewProj=out?.lightViewProj ?? new Float64Array(16*params.numCascades);
  if(lightViewProj.length<16*params.numCascades) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Insufficient cascade matrix storage.');
  }
  for(let i=0;i<params.numCascades;i++) {
    writeCascadeLightVP(lightViewProj,invViewProj,i===0?params.near:splits[i-1],splits[i],lightDir,params,i*16);
  }
  return out ?? {splits,lightViewProj};
}
