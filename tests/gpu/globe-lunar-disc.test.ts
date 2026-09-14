import { describe, expect, it } from 'vitest';
import { createGlobeCelestialState } from '../../src/packages/core/src/geo/celestial.ts';
import { writeGlobeLunarUniforms } from '../../src/packages/gpu/src/l2/globe-lunar-disc.ts';
import { GLOBE_SKY_UNIFORM_BYTES } from '../../src/packages/gpu/src/l2/globe-solar-disc.ts';

describe('lunar uniform geometry', () => {
  it('preserves solar data and pads the body rotation for WGSL column-major layout', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 5, 29)), out = new Float32Array(56).fill(9);
    expect(writeGlobeLunarUniforms(out, state)).toBe(out); expect(out.byteLength).toBe(GLOBE_SKY_UNIFORM_BYTES);
    expect([...out.slice(0, 32)]).toEqual(Array(32).fill(9));
    for (let col = 0; col < 3; col++) {
      for (let row = 0; row < 3; row++) expect(out[40 + col * 4 + row]).toBeCloseTo(state.moonFixedToECEF[col * 3 + row], 7);
      expect(out[43 + col * 4]).toBe(0);
    }
    expect(out[55]).toBe(1); expect(Math.asin(out[35])).toBeCloseTo(state.moonAngularRadius, 8);
    expect(2 * Math.asin(Math.sqrt(out[39]) / 2)).toBeCloseTo(state.moonAngularRadius, 8);
  });
  it('uses geometric lighting, independent of the reported phase fraction', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 5, 15)), out = new Float32Array(56);
    writeGlobeLunarUniforms(out, state); const before = out.slice();
    state.moonIlluminatedFraction = 1; writeGlobeLunarUniforms(out, state);
    expect(out).toEqual(before);
    for (let i = 0; i < 3; i++) expect(out[36 + i]).toBeCloseTo(state.moonSunDirectionECEF[i], 7);
  });
  it('preserves surface radiance as observer distance changes', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 0, 1)), out = new Float32Array(56);
    for (const radius of [1e-10, 0.0045, .03, .8]) {
      state.moonAngularRadius = radius; writeGlobeLunarUniforms(out, state);
      expect(out[52] * Math.PI * Math.sin(.0045) ** 2).toBeCloseTo(1.9125070644544515 * 2.5e-6, 11);
      expect([...out.slice(52, 55)].every(value => Number.isFinite(value) && value > 0 && value < 65504)).toBe(true);
    }
  });
  it('clears only the lunar block, including stale texture orientation', () => {
    const out = new Float32Array(60).fill(3);
    writeGlobeLunarUniforms(out, undefined, false);
    expect([...out.slice(32, 56)]).toEqual(Array(24).fill(0));
    expect(out[0]).toBe(3); expect(out[56]).toBe(3);
  });
  it('rejects invalid geometry without partial writes', () => {
    const state = createGlobeCelestialState(Date.UTC(2026, 0, 1)), out = new Float32Array(56).fill(4);
    expect(() => writeGlobeLunarUniforms(new Float32Array(55), state)).toThrow();
    for (const radius of [0, -1, NaN, Infinity, Math.PI]) {
      state.moonAngularRadius = radius; expect(() => writeGlobeLunarUniforms(out, state)).toThrow();
      expect([...out]).toEqual(Array(56).fill(4));
    }
    state.moonAngularRadius = .0045; state.moonDirectionECEF.fill(0);
    expect(() => writeGlobeLunarUniforms(out, state)).toThrow();
  });
});
