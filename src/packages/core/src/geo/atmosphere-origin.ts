/** Float64 connection between the WGS84 surface and the spherical optical model. */
import { closestPointOnEllipsoid, WGS84_A, WGS84_B } from './ellipsoid.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';

/**
 * Write the negative center of the optical sphere tangent at the observer's footpoint.
 * Add this offset to both camera and endpoints before converting metres to GPU kilometres.
 * @param out Reusable three-component Float64 output.
 * @param position Absolute observer ECEF position in metres.
 * @param radius Optical ground radius in metres.
 * @returns The same output, containing the common ECEF offset.
 * @stability internal
 * @example writeAtmosphereAltitudeCorrection(offset,cameraECEF,6360000);
 */
export function writeAtmosphereAltitudeCorrection(out:Float64Array,position:ArrayLike<number>,radius:number):Float64Array {
  if(out.length<3||position.length<3||!Number.isFinite(radius)||radius<=0
    ||!Number.isFinite(position[0])||!Number.isFinite(position[1])||!Number.isFinite(position[2]))
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_EFFECTS_CONFIG,'Atmosphere origin requires a finite ECEF position and positive radius.');
  const x=position[0]!,y=position[1]!,z=position[2]!;
  if(x===0&&y===0&&z===0){out.fill(0,0,3);return out;}
  closestPointOnEllipsoid(out,x,y,z);
  const nx=out[0]!/(WGS84_A*WGS84_A),ny=out[1]!/(WGS84_A*WGS84_A),nz=out[2]!/(WGS84_B*WGS84_B);
  const scale=radius/Math.hypot(nx,ny,nz);
  // A single tangent-sphere center keeps terrain lighting and sky queries aligned.
  out[0]=nx*scale-out[0]!;out[1]=ny*scale-out[1]!;out[2]=nz*scale-out[2]!;return out;
}
