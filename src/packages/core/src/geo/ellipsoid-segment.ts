/** Finite ray segment intersection with the WGS84 ellipsoid in Float64 ECEF. */
import type { Vec3d } from '../types/math-types.ts';
import { WGS84_A, WGS84_B } from './ellipsoid.ts';

/**
 * Find the nearest ellipsoid surface on the closed near-to-far segment.
 * @param out - ECEF hit in metres, untouched when no finite intersection exists.
 * @param near - ECEF near endpoint; may be inside the ellipsoid.
 * @param far - ECEF far endpoint; hits beyond it are rejected.
 * @returns The output on hit or null for a miss, invalid input or zero-length segment.
 * @example intersectWGS84Segment(hit, nearPoint, farPoint);
 * @stability stable
 */
export function intersectWGS84Segment(out: Vec3d, near: ArrayLike<number>, far: ArrayLike<number>): Vec3d | null {
  if (out.length < 3 || !near || !far || near.length < 3 || far.length < 3) return null;
  // Scale into the unit sphere to keep the quadratic coefficients well conditioned.
  const ox = near[0]/WGS84_A, oy = near[1]/WGS84_A, oz = near[2]/WGS84_B;
  const dx = (far[0]-near[0])/WGS84_A, dy = (far[1]-near[1])/WGS84_A, dz = (far[2]-near[2])/WGS84_B;
  const a = dx*dx + dy*dy + dz*dz;
  const b = 2*(ox*dx + oy*dy + oz*dz);
  // Subtract one from the dominant squared component before adding small terms.
  // This preserves the offset of a ray tangent to an axis instead of losing it in 1 + epsilon.
  const c = Math.abs(ox) >= Math.abs(oy) && Math.abs(ox) >= Math.abs(oz)
    ? (ox-1)*(ox+1) + oy*oy + oz*oz
    : Math.abs(oy) >= Math.abs(oz) ? ox*ox + (oy-1)*(oy+1) + oz*oz : ox*ox + oy*oy + (oz-1)*(oz+1);
  const discriminant = b*b - 4*a*c;
  const roundoff = 8*Number.EPSILON*(b*b + Math.abs(4*a*c));
  if (!(a > 0) || !Number.isFinite(a) || !Number.isFinite(discriminant) || discriminant < -roundoff) return null;
  // Stable roots avoid cancellation when the near endpoint almost touches the ground.
  const q = -0.5*(b + (b >= 0 ? 1 : -1)*Math.sqrt(Math.max(0,discriminant)));
  const t0 = q/a, t1 = q === 0 ? -b/(2*a) : c/q;
  const first = Math.min(t0,t1), second = Math.max(t0,t1);
  const t = first >= 0 ? first : second;
  if (!Number.isFinite(t) || t < 0 || t > 1) return null;
  out[0] = near[0] + t*(far[0]-near[0]);
  out[1] = near[1] + t*(far[1]-near[1]);
  out[2] = near[2] + t*(far[2]-near[2]);
  return out;
}
