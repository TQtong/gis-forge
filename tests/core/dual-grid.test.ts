import { describe, expect, it } from 'vitest';
import { buildDualGrid, type DualGridOptions } from '../../src/packages/core/src/algorithm/dual-grid.ts';
import { WGS84_A, WGS84_B } from '../../src/packages/core/src/geo/ellipsoid.ts';

/** The unified render pipeline uses an 80-byte vertex. */
const STRIDE = 20;
const root: DualGridOptions = { x: 0, y: 0, z: 0, geographic: true, segments: 4 };

/**
 * Find a specific sample independently of triangle order.
 * @param data Non-indexed geometry.
 * @param u Texture u.
 * @param v Texture v.
 * @returns Reconstructed [MercX, MercY, ECEF X, ECEF Y, ECEF Z, height] in metres.
 * @example readNode(data, 0, 1)
 */
function readNode(data: Float32Array, u: number, v: number): number[] {
  for (let i = 0; i < data.length; i += STRIDE) {
    if (data[i + 16] === u && data[i + 17] === v) {
      return [
        data[i] + data[i + 2], data[i + 1] + data[i + 3], data[i + 4] + data[i + 7],
        data[i + 5] + data[i + 8], data[i + 6] + data[i + 9], data[i + 10],
      ];
    }
  }
  return [];
}

describe('Unified geographic and Mercator raster grid', () => {
  it('retains exact WGS84 poles and welds the two hemispheres, including the date line', () => {
    const west = buildDualGrid(root), east = buildDualGrid({ ...root, x: 1 });
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      for (const grid of [west, east]) {
        const north = readNode(grid, u, 0), south = readNode(grid, u, 1);
        expect(north[1]).toBeCloseTo(WGS84_A * Math.PI, 6);
        expect(south[1]).toBeCloseTo(-WGS84_A * Math.PI, 6);
        expect(north.slice(2, 4)).toEqual([0, 0]);
        expect(south.slice(2, 4)).toEqual([0, 0]);
        expect(north[4]).toBeCloseTo(WGS84_B, 6);
        expect(south[4]).toBeCloseTo(-WGS84_B, 6);
      }
      expect(readNode(west, 1, u)).toEqual(readNode(east, 0, u));
      expect(readNode(west, 0, u).slice(2)).toEqual(readNode(east, 1, u).slice(2));
    }
    expect(readNode(east, 0.5, 0.5)[3]).toBeCloseTo(WGS84_A, 7);
  });

  it('distributes Mercator samples in projected metres and leaves the polar cap outside its matrix', () => {
    const mesh = buildDualGrid({ ...root, geographic: false });
    expect(mesh).toHaveLength(4 * 4 * 6 * STRIDE);
    expect(readNode(mesh, 0.5, 0.25)[1]).toBeCloseTo(WGS84_A * Math.PI / 2, 6);
    expect(readNode(mesh, 0.25, 0.5)[0]).toBeCloseTo(-WGS84_A * Math.PI / 2, 6);
    expect(readNode(mesh, 0.5, 0)[4]).toBeLessThan(WGS84_B);
    expect(readNode(mesh, 0.5, 1)[4]).toBeGreaterThan(-WGS84_B);
    expect(readNode(mesh, 0.5, 0.5)[2]).toBe(WGS84_A);
  });

  it('writes all UV and material channels and conserves the signed texture area', () => {
    const mesh = buildDualGrid({ ...root, segments: 7 });
    let twiceArea = 0;
    for (let i = 0; i < mesh.length; i += STRIDE) {
      expect(Array.from(mesh.subarray(i + 11, i + 16))).toEqual([1, 1, 1, 1, 0]);
      expect(mesh[i + 18]).toBe(2);
      expect(mesh[i + 19]).toBe(Math.fround(-Math.PI * WGS84_A / 2));
      if (i % (STRIDE * 3) !== 0) continue;
      // Texture V grows south, so a front-facing triangle has negative signed UV area.
      const j = i + STRIDE, k = j + STRIDE;
      const area = (mesh[j + 16] - mesh[i + 16]) * (mesh[k + 17] - mesh[i + 17])
        - (mesh[k + 16] - mesh[i + 16]) * (mesh[j + 17] - mesh[i + 17]);
      expect(area).toBeLessThan(0);
      twiceArea += area;
    }
    expect(twiceArea).toBeCloseTo(-2, 9);
  });

  it('uses row-major DEM samples consistently in both positions and leaves the source intact', () => {
    const heights = new Float32Array([10, 22, -3, 132.25]);
    const mesh = buildDualGrid({ ...root, z: 1, x: 1, segments: 1, heights });
    expect(mesh).toHaveLength(6 * STRIDE);
    expect(readNode(mesh, 0, 0)[4]).toBeCloseTo(WGS84_B + 10, 6);
    expect(readNode(mesh, 1, 0)[5]).toBe(22);
    expect(readNode(mesh, 0, 1)[3]).toBeCloseTo(-(WGS84_A - 3), 7);
    expect(readNode(mesh, 1, 1)[2]).toBe(WGS84_A + 132.25);
    expect(readNode(mesh, 1, 1)[5]).toBe(132.25);
    expect(Array.from(heights)).toEqual([10, 22, -3, 132.25]);
  });

  it('preserves centimetre-scale samples across shared tile boundaries at high zoom', () => {
    const tile = { ...root, geographic: false, x: 2 ** 24 - 2, y: 2 ** 23, z: 24, segments: 32 };
    const a = buildDualGrid(tile), b = buildDualGrid({ ...tile, x: tile.x + 1 });
    const edge = readNode(a, 1, 0.5);
    expect(edge).toEqual(readNode(b, 0, 0.5));
    const dx = edge[0] - readNode(a, 31 / 32, 0.5)[0];
    expect(dx).toBeCloseTo(2 * Math.PI * WGS84_A / 2 ** 24 / 32, 7);
  });

  it.each([{ z: -1 }, { z: 30 }, { x: 2 }, { y: 1 }, { x: 1, geographic: false },
    { segments: 0 }, { segments: 1.5 }, { segments: 513 }, { y: NaN }, { x: Infinity }])(
    'rejects invalid tile or grid inputs %o before allocation', patch => {
      expect(() => buildDualGrid({ ...root, ...patch })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
    });

  it.each([new Float32Array(), new Float32Array([1, 2, 3, NaN]), new Float32Array([Infinity, 2, 3, 4])])(
    'rejects truncated or nonfinite DEMs', heights => {
      expect(() => buildDualGrid({ ...root, segments: 1, heights }))
        .toThrow(expect.objectContaining({ code: 'DATA_TILE_DECODE' }));
    });
});
