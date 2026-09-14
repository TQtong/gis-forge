import { describe, expect, it } from 'vitest';
import { createGlobeCelestialState } from '../../src/packages/core/src/geo/celestial.ts';
import { GLOBE_SKY_UNIFORM_BYTES, writeGlobeSolarUniforms } from '../../src/packages/gpu/src/l2/globe-solar-disc.ts';

describe('production solar source', () => {
  it('preserves the original sky block and observer solution', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 5, 21, 4));
    const out = new Float32Array(GLOBE_SKY_UNIFORM_BYTES / 4).fill(7), direction = [...state.sunObserverDirectionECEF];
    expect(writeGlobeSolarUniforms(out, state)).toBe(out);
    expect(GLOBE_SKY_UNIFORM_BYTES).toBe(out.byteLength);
    expect([...out.slice(0, 24)]).toEqual(Array(24).fill(7));
    expect([...out.slice(32)]).toEqual(Array(out.length - 32).fill(7));
    expect([...state.sunObserverDirectionECEF]).toEqual(direction);
    for (let i = 0; i < 3; i++) expect(out[24 + i]).toBeCloseTo(direction[i], 7);
    expect(out[31]).toBe(1);
  });

  it('conserves disk-integrated irradiance at different angular radii', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 0, 1)), out = new Float32Array(32);
    // Integrate a uniform circular source with the projected solid angle.
    // Independent expected irradiance includes the reference display normalization.
    const irradiance = [1.9125070644544515, 1.7095646843531302, 1.6785978615157635];
    for (const radius of [0.0045, 0.006, 0.01]) {
      state.sunAngularRadius = radius; writeGlobeSolarUniforms(out, state);
      for (let i = 0; i < 3; i++) expect(out[28 + i] * Math.PI * Math.sin(radius) ** 2).toBeCloseTo(irradiance[i], 5);
      // Recover angular radius from the uploaded chord to detect swapped size/diameter.
      expect(2 * Math.asin(Math.sqrt(out[27]) / 2)).toBeCloseTo(radius, 8);
    }
  });

  it('turns off the source exactly without changing other sky values', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 5, 21)), out = new Float32Array(32).fill(9);
    writeGlobeSolarUniforms(out, state, false);
    expect([...out.slice(24)]).toEqual(Array(8).fill(0));
    expect(out[0]).toBe(9);
    out.fill(8); writeGlobeSolarUniforms(out);
    expect([...out.slice(24)]).toEqual(Array(8).fill(0));
  });

  it('rejects malformed input atomically and bounds the half-float output', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 5, 21)), out = new Float32Array(32).fill(2);
    expect(() => writeGlobeSolarUniforms(new Float32Array(24), state)).toThrow();
    for (const radius of [0, -1, NaN, Infinity, Math.PI]) {
      state.sunAngularRadius = radius;
      expect(() => writeGlobeSolarUniforms(out, state)).toThrow();
      expect([...out]).toEqual(Array(32).fill(2));
    }
    state.sunAngularRadius = 1e-10; writeGlobeSolarUniforms(out, state);
    expect([...out.slice(28, 31)]).toEqual([65504, 65504, 65504]);
    state.sunObserverDirectionECEF.fill(0);
    expect(() => writeGlobeSolarUniforms(out, state)).toThrow();
  });
});
