import { describe, expect, it } from 'vitest';
import {
  NORTH_HARMONIC_OFFSET,
  POLAR_HARMONICS_FLOATS,
  SOUTH_HARMONIC_OFFSET,
  evaluatePolarHarmonic,
  fitPolarHarmonics,
  resolvePolarStripRect,
  type PolarBoundaryStrip,
} from '../../src/packages/scene/src/polar-cap-harmonics.ts';

function makeStrip(
  tileX: number,
  columns: number,
  width: number,
  height: number,
  colorAtLon: (lonRad: number, row: number) => readonly [number, number, number, number],
  bytesPerRow = width * 4,
): PolarBoundaryStrip {
  const rgba = new Uint8Array(bytesPerRow * height);
  const totalCols = columns * width;
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const lon = -Math.PI + (2 * Math.PI * (tileX * width + px + 0.5)) / totalCols;
      const [r, g, b, a] = colorAtLon(lon, py);
      const idx = py * bytesPerRow + px * 4;
      rgba[idx] = Math.round(r * 255);
      rgba[idx + 1] = Math.round(g * 255);
      rgba[idx + 2] = Math.round(b * 255);
      rgba[idx + 3] = Math.round(a * 255);
    }
  }
  return { tileX, columns, width, height, rgba, bytesPerRow };
}

describe('polar-cap-harmonics', () => {
  it('computes safe interior strip rectangles for standard and tiny textures', () => {
    expect(resolvePolarStripRect(256, 'north')).toEqual({ y: 2, height: 4 });
    expect(resolvePolarStripRect(256, 'south')).toEqual({ y: 250, height: 4 });
    expect(resolvePolarStripRect(512, 'north')).toEqual({ y: 2, height: 4 });
    expect(resolvePolarStripRect(512, 'south')).toEqual({ y: 506, height: 4 });
    expect(resolvePolarStripRect(4, 'north')).toEqual({ y: 2, height: 2 });
    expect(resolvePolarStripRect(4, 'south')).toEqual({ y: 0, height: 4 });
    expect(resolvePolarStripRect(1, 'north')).toEqual({ y: 0, height: 1 });
    expect(resolvePolarStripRect(1, 'south')).toEqual({ y: 0, height: 1 });
    expect(() => resolvePolarStripRect(0, 'north')).toThrow();
  });

  it('recovers exact uniform Arctic ocean and Antarctic ice sheet colors with zero dipole/quadrupole drift', () => {
    const coeffs = new Float32Array(POLAR_HARMONICS_FLOATS);
    const arctic = [10 / 255, 38 / 255, 58 / 255, 1] as const;
    const antarctic = [240 / 255, 245 / 255, 250 / 255, 1] as const;

    const northStrips = [
      makeStrip(0, 2, 64, 4, () => arctic),
      makeStrip(1, 2, 64, 4, () => arctic),
    ];
    const southStrips = [
      makeStrip(0, 2, 64, 4, () => antarctic),
      makeStrip(1, 2, 64, 4, () => antarctic),
    ];

    expect(fitPolarHarmonics(coeffs, NORTH_HARMONIC_OFFSET, northStrips)).toBe(true);
    expect(fitPolarHarmonics(coeffs, SOUTH_HARMONIC_OFFSET, southStrips)).toBe(true);
    expect(coeffs[NORTH_HARMONIC_OFFSET + 3]).toBe(1);
    expect(coeffs[SOUTH_HARMONIC_OFFSET + 3]).toBe(1);

    const out = new Float32Array(3);
    for (const [x, y] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0.5, -0.5]] as const) {
      evaluatePolarHarmonic(out, coeffs, NORTH_HARMONIC_OFFSET, x, y);
      expect(out[0]).toBeCloseTo(arctic[0], 3);
      expect(out[1]).toBeCloseTo(arctic[1], 3);
      expect(out[2]).toBeCloseTo(arctic[2], 3);

      evaluatePolarHarmonic(out, coeffs, SOUTH_HARMONIC_OFFSET, x, y);
      expect(out[0]).toBeCloseTo(antarctic[0], 3);
      expect(out[1]).toBeCloseTo(antarctic[1], 3);
      expect(out[2]).toBeCloseTo(antarctic[2], 3);
    }
  });

  it('tracks smooth dipole/quadrupole gradients and converges identically at (0, 0) with zero meridian seam', () => {
    const coeffs = new Float32Array(POLAR_HARMONICS_FLOATS);
    const strips = [0, 1, 2, 3].map((x) =>
      makeStrip(x, 4, 64, 4, (lon) => [
        0.2 + 0.1 * Math.cos(lon) + 0.05 * Math.cos(2 * lon),
        0.4 + 0.15 * Math.sin(lon),
        0.55 + 0.08 * Math.sin(2 * lon),
        1,
      ], 320),
    );

    expect(fitPolarHarmonics(coeffs, NORTH_HARMONIC_OFFSET, strips)).toBe(true);

    // At the pole apex (0, 0), every direction converges to c0 exactly.
    const pole = evaluatePolarHarmonic(new Float32Array(3), coeffs, NORTH_HARMONIC_OFFSET, 0, 0);
    expect(pole[0]).toBeCloseTo(0.2, 2);
    expect(pole[1]).toBeCloseTo(0.4, 2);
    expect(pole[2]).toBeCloseTo(0.55, 2);

    // Continuity across both Prime Meridian (lon = 0°) and Antimeridian (lon = ±180°).
    const eps = 1e-5;
    const westZero = evaluatePolarHarmonic(new Float32Array(3), coeffs, NORTH_HARMONIC_OFFSET, Math.cos(-eps), Math.sin(-eps));
    const eastZero = evaluatePolarHarmonic(new Float32Array(3), coeffs, NORTH_HARMONIC_OFFSET, Math.cos(eps), Math.sin(eps));
    const westDate = evaluatePolarHarmonic(new Float32Array(3), coeffs, NORTH_HARMONIC_OFFSET, Math.cos(-Math.PI + eps), Math.sin(-Math.PI + eps));
    const eastDate = evaluatePolarHarmonic(new Float32Array(3), coeffs, NORTH_HARMONIC_OFFSET, Math.cos(Math.PI - eps), Math.sin(Math.PI - eps));
    for (let c = 0; c < 3; c++) {
      expect(Math.abs(westZero[c] - eastZero[c])).toBeLessThan(1e-4);
      expect(Math.abs(westDate[c] - eastDate[c])).toBeLessThan(1e-4);
    }

    // Brighter on +X (lon = 0°) than -X (lon = ±180°) in red channel, matching the dipole term.
    expect(westZero[0]).toBeGreaterThan(westDate[0] + 0.12);
  });

  it('zeroes the harmonic block on empty or fully transparent strips and rejects invalid inputs', () => {
    const coeffs = new Float32Array(POLAR_HARMONICS_FLOATS).fill(0.5);
    expect(fitPolarHarmonics(coeffs, NORTH_HARMONIC_OFFSET, [])).toBe(false);
    expect(coeffs[NORTH_HARMONIC_OFFSET + 3]).toBe(0);
    // South block remains untouched when only North block is cleared.
    expect(coeffs[SOUTH_HARMONIC_OFFSET + 3]).toBe(0.5);

    const transparent = makeStrip(0, 1, 16, 4, () => [1, 1, 1, 0]);
    expect(fitPolarHarmonics(coeffs, SOUTH_HARMONIC_OFFSET, [transparent])).toBe(false);
    expect(coeffs[SOUTH_HARMONIC_OFFSET + 3]).toBe(0);

    expect(() => fitPolarHarmonics(new Float32Array(10), 0, [])).toThrow();
    expect(() =>
      fitPolarHarmonics(coeffs, 0, [{ tileX: 2, columns: 2, width: 4, height: 4, rgba: new Uint8Array(64) }]),
    ).toThrow();
  });
});
