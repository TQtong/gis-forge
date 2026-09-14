import { describe, expect, it } from 'vitest';
import * as mat4 from '../../../src/packages/core/src/math/mat4.ts';
import * as mat4d from '../../../src/packages/core/src/math/mat4d.ts';
import { hasGeometryDepth, linearizeReversedDepth } from '../../../src/packages/core/src/math/depth.ts';
import { computeGlobeClipPlanes } from '../../../src/packages/core/src/geo/globe-depth.ts';
import { createDefaultConfig, mergeConfig } from '../../../src/packages/core/src/infra/config.ts';
import { createDepthManager } from '../../../src/packages/gpu/src/l2/depth-manager.ts';

describe('mandatory reversed depth', () => {
  it('preserves the mandatory default for omitted overrides and reports matching GPU state', () => {
    expect(mergeConfig(createDefaultConfig(), { reversedZ: undefined }).reversedZ).toBe(true);
    const manager = createDepthManager({} as GPUDevice, { antialias: false, reversedZ: true });
    expect(manager.depthCompare).toBe('greater');
    expect(manager.clearDepthValue).toBe(0);
    expect(manager.config.depthFormat).toBe('depth32float');
    expect(() => manager.updateClipPlanes(1, 1)).toThrow();
  });
  it('rejects disabling reversed depth in external configuration', () => {
    expect(() => mergeConfig(createDefaultConfig(), { reversedZ: false as unknown as true }))
      .toThrowError(expect.objectContaining({ code: 'CONFIG_REVERSED_Z_REQUIRED' }));
  });

  it('rejects disabling reversed depth at the GPU boundary', () => {
    expect(() => createDepthManager({} as GPUDevice, { antialias: false, reversedZ: false as unknown as true }))
      .toThrowError(expect.objectContaining({ code: 'CONFIG_REVERSED_Z_REQUIRED' }));
  });

  it.each([
    [0, 1, 1, 10], [Math.PI, 1, 1, 10], [1, 0, 1, 10],
    [1, 1, 0, 10], [1, 1, 10, 1], [1, 1, 1, 1], [NaN, 1, 1, 10],
  ])('rejects invalid perspective inputs %j without corrupting output', (fov, aspect, near, far) => {
    const out = new Float32Array(16).fill(7);
    expect(() => mat4.perspectiveReversedZ(out, fov, aspect, near, far))
      .toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_PROJECTION' }));
    expect([...out]).toEqual(Array(16).fill(7));
  });
});

describe('finite reversed projection and reconstruction', () => {
  it.each([[1, 1000], [0.001, 1e9], [1e8, 1e9]])('maps clip endpoints and decreasing depth for %j', (near, far) => {
    const matrix = mat4d.perspectiveReversedZ(new Float64Array(16), Math.PI / 3, 16 / 9, near, far);
    const float = mat4.perspectiveReversedZ(new Float32Array(16), Math.PI / 3, 16 / 9, near, far);
    const distances = [near, Math.sqrt(near * far), far];
    const depths = distances.map(distance => (matrix[14] - matrix[10] * distance) / distance);
    expect(depths[0]).toBeCloseTo(1, 12);
    expect(depths[2]).toBeCloseTo(0, 12);
    expect(depths[0]).toBeGreaterThan(depths[1]);
    expect(depths[1]).toBeGreaterThan(depths[2]);
    for (let i = 0; i < 16; i++) expect(float[i]).toBe(Math.fround(matrix[i]));
    for (let i = 0; i < distances.length; i++) {
      // Depth attachments clamp roundoff at clip endpoints to the legal [0,1] range.
      const reconstructed = linearizeReversedDepth(Math.min(1, Math.max(0, depths[i])), near, far);
      expect(Math.abs(reconstructed - distances[i]) / distances[i]).toBeLessThan(1e-12);
    }
  });

  it('preserves tiny positive geometry depths and distinguishes exact clear and invalid values', () => {
    for (const value of [Number.MIN_VALUE, 0.00001, 0.5, 1]) expect(hasGeometryDepth(value)).toBe(true);
    for (const value of [0, -1, 1.1, NaN, Infinity]) expect(hasGeometryDepth(value)).toBe(false);
    expect(linearizeReversedDepth(0.00001, 1, 1000000)).toBeGreaterThan(90000);
  });

  it('reconstructs orthographic distances independently of perspective', () => {
    expect(linearizeReversedDepth(1, 2, 10, true)).toBe(2);
    expect(linearizeReversedDepth(0.5, 2, 10, true)).toBe(6);
    expect(linearizeReversedDepth(0, 2, 10, true)).toBe(10);
  });

  it('retains exact endpoints when subtraction or the clip ratio loses precision', () => {
    for (const orthographic of [false, true]) {
      expect(linearizeReversedDepth(1, 1e-8, 1e30, orthographic)).toBe(1e-8);
      expect(linearizeReversedDepth(0, 1e-300, 1e300, orthographic)).toBe(1e300);
    }
    expect(linearizeReversedDepth(0.5, 1e20, 1e30, true)).toBe(5.0000000005e29);
  });

  it.each([NaN, Infinity, -0.1, 1.1])('rejects invalid raw depth %s', depth => {
    expect(() => linearizeReversedDepth(depth, 1, 1000)).toThrow();
  });

  it('keeps caller output unchanged on overflow and insufficient storage', () => {
    const out = new Float64Array(16).fill(3);
    expect(() => mat4d.perspectiveReversedZ(out, Number.MIN_VALUE, 1, 1, 2)).toThrow();
    expect([...out]).toEqual(Array(16).fill(3));
    expect(() => mat4d.perspectiveReversedZ(new Float64Array(15), 1, 1, 1, 2)).toThrow();
  });
});

describe('shared globe clip distances', () => {
  it.each([0, -0.001, 0.01, 1, 1000, 2000000, 20000000])('keeps the near plane below ground for altitude %s', altitude => {
    const out = new Float64Array(3);
    expect(computeGlobeClipPlanes(out, altitude)).toBe(out);
    expect(out[0]).toBeGreaterThan(0);
    expect(out[0]).toBeLessThan(Math.max(altitude, 0.001));
    expect(out[1]).toBeGreaterThan(out[2]);
    expect(out[1]).toBeGreaterThan(out[0]);
    expect(out.every(Number.isFinite)).toBe(true);
  });

  it('matches the analytic tangent distance and supports an isolated sphere radius', () => {
    const out = computeGlobeClipPlanes(new Float64Array(3), 5, 12);
    expect(out[2]).toBeCloseTo(Math.sqrt(145), 13);
    expect(out[1]).toBeCloseTo(2 * Math.sqrt(145) + 5, 13);
  });

  it('rejects invalid inputs before writing distances', () => {
    const out = new Float64Array([1, 2, 3]);
    for (const altitude of [NaN, Infinity, Number.MAX_VALUE]) expect(() => computeGlobeClipPlanes(out, altitude)).toThrow();
    expect(() => computeGlobeClipPlanes(out, 1, 0)).toThrow();
    expect([...out]).toEqual([1, 2, 3]);
  });
});
