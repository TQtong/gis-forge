/** Observer-dependent Moon geometry and radiometry for the production sky. */
import type { GlobeCelestialState } from '../../../core/src/geo/celestial.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { CELESTIAL_IRRADIANCE, GLOBE_SKY_UNIFORM_BYTES, MAX_CELESTIAL_HDR } from './globe-celestial-radiometry.ts';

/** Reference MoonNode calibration (about 15.5 arcminutes), independent of observer distance. */
const REFERENCE_LUNAR_RADIUS = 0.0045;
/** Reference full-Moon/Sun visual magnitude ratio, before the lunar surface BRDF. */
const REFERENCE_LUNAR_IRRADIANCE_RATIO = 2.5e-6;

/**
 * Pack the lunar sphere, illumination and body-fixed orientation without changing the solar input.
 * @param out Reusable sky block with at least 56 Float32 elements.
 * @param celestial Shared state for the current UTC instant and observer.
 * @param enabled True only when the requested lunar texture is ready.
 * @returns out, with the complete lunar region replaced after validation.
 * @stability experimental
 * @example writeGlobeLunarUniforms(skyData, frame.celestial, moonTexture !== null);
 */
export function writeGlobeLunarUniforms(out: Float32Array, celestial?: GlobeCelestialState, enabled = true): Float32Array {
  if (out.length < GLOBE_SKY_UNIFORM_BYTES / 4) throw new GeoForgeError(
    GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Lunar sky output requires 56 floats.', { length: out.length });
  if (!enabled || celestial === undefined) { out.fill(0, 32, 56); return out; }
  const direction = celestial.moonDirectionECEF, light = celestial.moonSunDirectionECEF;
  const matrix = celestial.moonFixedToECEF, radius = celestial.moonAngularRadius;
  if (!Number.isFinite(radius) || radius <= 0 || radius > Math.PI / 2
    || direction.length !== 3 || light.length !== 3 || matrix.length !== 9
    || !direction.every(Number.isFinite) || !light.every(Number.isFinite) || !matrix.every(Number.isFinite)
    || Math.abs(Math.hypot(direction[0], direction[1], direction[2]) - 1) > 1e-6
    || Math.abs(Math.hypot(light[0], light[1], light[2]) - 1) > 1e-6) throw new GeoForgeError(
    GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Moon geometry requires finite directions, orientation and angular radius.', {});
  // The apparent sphere has unit centre distance. sin(radius) is its true radius,
  // unlike the small-angle approximation, which distorts close observers.
  const sphereRadius = Math.sin(radius), chord = 2 * Math.sin(radius / 2);
  out.set(direction, 32); out[35] = sphereRadius; out.set(light, 36); out[39] = chord * chord;
  for (let column = 0; column < 3; column++) {
    const offset = 40 + column * 4, source = column * 3;
    out[offset] = matrix[source]; out[offset + 1] = matrix[source + 1]; out[offset + 2] = matrix[source + 2]; out[offset + 3] = 0;
  }
  // Calibrate using the reference angular radius, never the observer-dependent
  // disk area: moving closer enlarges the Moon without dimming its surface.
  // The BRDF determines phase spatially; no global phase multiplier is applied.
  const scale = REFERENCE_LUNAR_IRRADIANCE_RATIO / (Math.PI * Math.sin(REFERENCE_LUNAR_RADIUS) ** 2);
  for (let i = 0; i < 3; i++) out[52 + i] = Math.min(MAX_CELESTIAL_HDR, CELESTIAL_IRRADIANCE[i] * scale);
  out[55] = 1;
  return out;
}
