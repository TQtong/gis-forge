/** Column-major homogeneous unprojection, including tiny positive reversed depths. */
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';

/**
 * Unproject a WebGPU NDC point into the coordinate space of an inverse VP.
 * @param out - Three-element Float32/Float64 destination, unchanged on invalid input.
 * @param x - Finite NDC horizontal coordinate; outside the viewport is allowed.
 * @param y - Finite NDC vertical coordinate.
 * @param depth - Reversed depth in [0,1], including the far endpoint for rays.
 * @param inverseVP - Finite column-major inverse matrix, at least sixteen elements.
 * @returns The supplied output after perspective division.
 * @example unprojectNormalized(out, 0, 0, 1, inverseVP);
 * @stability stable
 */
export function unprojectNormalized<T extends Float32Array | Float64Array>(
  out: T, x: number, y: number, depth: number, inverseVP: ArrayLike<number>,
): T {
  if (out.length < 3 || !inverseVP || inverseVP.length < 16 || !Number.isFinite(x)
    || !Number.isFinite(y) || !Number.isFinite(depth) || depth < 0 || depth > 1) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Invalid unprojection input.', { x, y, depth });
  }
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(inverseVP[i])) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Inverse projection must be finite.', { index: i });
    }
  }
  // A fixed positive epsilon would incorrectly reject finite distant points.
  const w = inverseVP[3]*x + inverseVP[7]*y + inverseVP[11]*depth + inverseVP[15];
  const px = (inverseVP[0]*x + inverseVP[4]*y + inverseVP[8]*depth + inverseVP[12]) / w;
  const py = (inverseVP[1]*x + inverseVP[5]*y + inverseVP[9]*depth + inverseVP[13]) / w;
  const pz = (inverseVP[2]*x + inverseVP[6]*y + inverseVP[10]*depth + inverseVP[14]) / w;
  const convert = out instanceof Float32Array ? Math.fround : Number;
  if (w === 0 || !Number.isFinite(convert(px)) || !Number.isFinite(convert(py)) || !Number.isFinite(convert(pz))) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Unprojection has no finite Cartesian position.');
  }
  out[0] = px; out[1] = py; out[2] = pz;
  return out;
}
