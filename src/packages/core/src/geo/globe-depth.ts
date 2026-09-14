/** Globe clip distances shared by the public camera and high precision globe rendering. */
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';
import { WGS84_A } from './ellipsoid.ts';

/** Numerical altitude floor; below-ground input must still produce a nonsingular projection. */
const MIN_PROJECTION_ALTITUDE = 0.001;
/** Near distance is five percent of altitude, preserving the existing globe's close coverage. */
const NEAR_ALTITUDE_RATIO = 0.05;
/** At low altitude keep the near plane at most halfway to the ground. */
const MAX_NEAR_ALTITUDE_RATIO = 0.5;
/** Preferred near distance in metres, reduced when the camera is close to the ground. */
const PREFERRED_NEAR = 1;
/** The far plane covers the horizon plus the visible side of the planet. */
const HORIZON_FAR_FACTOR = 2;

/**
 * Compute near, far and horizon distances without cancellation or per-frame allocations.
 * @param out - At least three Float64 elements: [near, far, horizon], in metres.
 * @param altitude - Finite height in metres; nonpositive values use a numerical safety floor.
 * @param radius - Positive ellipsoid bounding radius in metres, default WGS84 semi-major axis.
 * @returns The destination distances.
 * @example computeGlobeClipPlanes(new Float64Array(3), 2000000);
 * @stability stable
 */
export function computeGlobeClipPlanes(out: Float64Array, altitude: number, radius = WGS84_A): Float64Array {
  if (out.length < 3 || !Number.isFinite(altitude) || !Number.isFinite(radius) || radius <= 0) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
      'Globe clip distances require finite altitude, positive radius and a three-element output.',
      { altitude, radius, outputLength: out.length });
  }
  const height = Math.max(altitude, MIN_PROJECTION_ALTITUDE);
  // Factorization avoids subtracting nearly equal squared radii at low altitude.
  const horizon = Math.sqrt(height) * Math.sqrt(2 * radius + height);
  const near = Math.min(Math.max(height * NEAR_ALTITUDE_RATIO, PREFERRED_NEAR), height * MAX_NEAR_ALTITUDE_RATIO);
  const far = horizon * HORIZON_FAR_FACTOR + height;
  if (!Number.isFinite(far) || far <= near) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
      'Globe clip distances exceed the finite projection range.', { altitude, radius });
  }
  out[0] = near; out[1] = far; out[2] = horizon;
  return out;
}
