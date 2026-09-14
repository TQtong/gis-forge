/** Native solar-disc input; radiometric constants follow the atmosphere reference model. */
import type { GlobeCelestialState } from '../../../core/src/geo/celestial.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';

/** The first 96 bytes retain the gradient sky ABI; two vec4s add the solar disc. */
export const GLOBE_SKY_UNIFORM_BYTES = 128;
/** Reference solar RGB irradiance multiplied by radiance-to-luminance conversion. */
const SOLAR_RGB = [1.474 * 98242.786222, 1.8504 * 69954.398112, 1.91198 * 66475.012354] as const;
/** Reference normalization makes direct sunlight approximately unit luminance. */
const SOLAR_LUMINANCE = 0.2126 * 98242.786222 + 0.7152 * 69954.398112 + 0.0722 * 66475.012354;
/** Largest finite rgba16float component; protects extreme observer distances. */
const MAX_HDR_COMPONENT = 65504;

/**
 * Write solar direction, angular extent and linear HDR radiance into a reusable sky block.
 * @param out At least 32 Float32 elements; the preceding legacy sky fields are preserved.
 * @param celestial Shared observer-dependent solution, or undefined for a legacy sky caller.
 * @param enabled Whether the visible Sun is requested; illumination inputs remain unchanged.
 * @returns out, with the solar fields replaced atomically after validation.
 * @stability experimental
 * @example writeGlobeSolarUniforms(skyData, frame.celestial, effects.sky.sun);
 */
export function writeGlobeSolarUniforms(out: Float32Array, celestial?: GlobeCelestialState, enabled = true): Float32Array {
  if (out.length < GLOBE_SKY_UNIFORM_BYTES / 4) throw new GeoForgeError(
    GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Solar sky output requires 32 floats.', { length: out.length });
  if (!enabled || celestial === undefined) { out.fill(0, 24, 32); return out; }
  const direction = celestial.sunObserverDirectionECEF, radius = celestial.sunAngularRadius;
  if (!Number.isFinite(radius) || radius <= 0 || radius > Math.PI / 2
    || !direction.every(Number.isFinite) || Math.abs(Math.hypot(direction[0], direction[1], direction[2]) - 1) > 1e-6) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT,
      'Solar disc requires a finite unit observer direction and angular radius.', {});
  }
  // Chord distance avoids cancellation in f32 dot(ray, sun) near the tiny disc.
  // Irradiance = radiance * pi * sin(radius)^2 for a uniform circular source.
  const chord = 2 * Math.sin(radius / 2), scale = 1 / (Math.PI * Math.sin(radius) ** 2 * SOLAR_LUMINANCE);
  out.set(direction, 24); out[27] = chord * chord;
  for (let i = 0; i < 3; i++) out[28 + i] = Math.min(MAX_HDR_COMPONENT, SOLAR_RGB[i] * scale);
  out[31] = 1;
  return out;
}
