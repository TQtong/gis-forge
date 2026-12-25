import { describe, expect, it } from 'vitest';
import {
  POLAR_CAP_RINGS,
  buildDualGrid,
  type DualGridOptions,
} from '../../src/packages/core/src/algorithm/dual-grid.ts';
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

  it('maps a fine DEM mesh to its actual imagery ancestor without stretching the whole image', () => {
    const image = { ...root, x: 10, y: 7, z: 4, geographic: false, textureZoom: 2 };
    const vertices = buildDualGrid(image);
    expect(Array.from(vertices.slice(16,18))).toEqual([0.5,0.75]);
    const uv = Array.from({length: vertices.length / 20}, (_,i) => vertices.slice(i * 20 + 16, i * 20 + 18));
    expect(Math.max(...uv.map(v => v[0]))).toBe(0.75);
    expect(Math.max(...uv.map(v => v[1]))).toBe(1);
    expect(buildDualGrid({...image, x:11})[16]).toBe(0.75);
    expect(buildDualGrid({...image, textureZoom:4})[16]).toBe(0);
  });

  it('shades oriented slopes while preserving flat oceans and validating illumination', () => {
    const mesh = { ...root, z:14, x:8000, y:8000, segments:1, geographic:false, ambient:0.15 };
    const east = [1,0,1] as const, west = [-1,0,1] as const;
    const heights = new Float32Array([0,800,0,800]);
    expect(buildDualGrid({...mesh, heights, light:east})[11]).toBeLessThan(1);
    expect(buildDualGrid({...mesh, heights, light:west})[11]).toBeGreaterThan(1);
    expect(buildDualGrid({...mesh, heights:new Float32Array(4), light:west})[11]).toBe(1);
    expect(() => buildDualGrid({...mesh, light:[0,0,0]})).toThrow();
    expect(() => buildDualGrid({...mesh, light:west, ambient:Infinity})).toThrow();
  });

  it('matches boundary normals from a padded non-linear height field on both sides of a tile', () => {
    const options = { ...root, z:12, x:3200, y:2010, segments:2, padded:true, light:[-1,0,1] as const };
    const heights = (offset: number) => Float32Array.from({length:25}, (_,i) => ((i%5)+offset)**2 * 400);
    const a = buildDualGrid({...options, heights:heights(0)});
    const b = buildDualGrid({...options, x:options.x+1, heights:heights(2)});
    const east = Array.from({length:a.length/20},(_,i)=>i*20).find(i=>a[i+16]===1 && a[i+17]===0.5)!;
    const west = Array.from({length:b.length/20},(_,i)=>i*20).find(i=>b[i+16]===0 && b[i+17]===0.5)!;
    expect(a[east+11]).toBeGreaterThan(0);
    expect(a[east+11]).toBe(b[west+11]);
    expect(() => buildDualGrid({...options, heights:new Float32Array(9)})).toThrow();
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
    { textureZoom:-1 }, { textureZoom:1 }, {textureZoom:NaN},
    { segments: 0 }, { segments: 1.5 }, { segments: 513 }, { y: NaN }, { x: Infinity }])(
    'rejects invalid tile or grid inputs %o before allocation', patch => {
      expect(() => buildDualGrid({ ...root, ...patch })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
    });

  it.each([new Float32Array(), new Float32Array([1, 2, 3, NaN]), new Float32Array([Infinity, 2, 3, 4])])(
    'rejects truncated or nonfinite DEMs', heights => {
      expect(() => buildDualGrid({ ...root, segments: 1, heights }))
        .toThrow(expect.objectContaining({ code: 'DATA_TILE_DECODE' }));
    });

  it('extends Web Mercator polar boundary tiles smoothly to ±90° with clamped UVs, zero planar area, and watertight pole convergence', () => {
    const segments = 4;
    // z=0 Web Mercator tile touches BOTH North and South poles.
    const z0 = buildDualGrid({
      z: 0, x: 0, y: 0, geographic: false, segments, extendPoles: true,
      northPoleHeight: 12, southPoleHeight: 2800,
    });
    expect(z0).toHaveLength((segments + 2 * POLAR_CAP_RINGS) * segments * 6 * STRIDE);

    // Every first-row triangle vertex on the North cap apex must converge bit-for-bit to (0, 0, WGS84_B + 12)
    // with UV v === 0 and Mercator Y clamped to +WGS84_A * Math.PI (zero 2D/2.5D area).
    const cellsPerRow = segments * 6 * STRIDE;
    for (let col = 0; col < segments; col++) {
      const base = col * 6 * STRIDE;
      const nwX = z0[base + 4] + z0[base + 7];
      const nwY = z0[base + 5] + z0[base + 8];
      const nwZ = z0[base + 6] + z0[base + 9];
      expect(nwX).toBe(0);
      expect(nwY).toBe(0);
      expect(nwZ).toBeCloseTo(WGS84_B + 12, 6);
      expect(z0[base + 17]).toBe(0);
      expect(z0[base + 1] + z0[base + 3]).toBeCloseTo(WGS84_A * Math.PI, 6);
      expect(z0[base + 11]).toBe(1);
    }

    // All polar cap bands clamp Mercator Y to ±HALF_WORLD so flat 2D/2.5D triangles collapse to zero area.
    for (let band = 0; band < POLAR_CAP_RINGS; band++) {
      for (let col = 0; col < segments; col++) {
        const base = (band * segments + col) * 6 * STRIDE;
        for (let v = 0; v < 6; v++) {
          const off = base + v * STRIDE;
          expect(z0[off + 1] + z0[off + 3]).toBeCloseTo(WGS84_A * Math.PI, 5);
          expect(z0[off + 17]).toBe(0);
        }
      }
      const southBandOffset = ((POLAR_CAP_RINGS + segments + band) * segments) * 6 * STRIDE;
      for (let col = 0; col < segments; col++) {
        const base = southBandOffset + col * 6 * STRIDE;
        for (let v = 0; v < 6; v++) {
          const off = base + v * STRIDE;
          expect(z0[off + 1] + z0[off + 3]).toBeCloseTo(-WGS84_A * Math.PI, 5);
          expect(z0[off + 17]).toBe(1);
        }
      }
    }

    // Final South cap row converges bit-for-bit to (0, 0, -(WGS84_B + 2800)).
    const lastRowBase = (POLAR_CAP_RINGS + segments + POLAR_CAP_RINGS - 1) * cellsPerRow;
    for (let col = 0; col < segments; col++) {
      // SW vertex of the last band is index 1 inside the 6-vertex cell.
      const sw = lastRowBase + col * 6 * STRIDE + STRIDE;
      expect(z0[sw + 4] + z0[sw + 7]).toBe(0);
      expect(z0[sw + 5] + z0[sw + 8]).toBe(0);
      expect(z0[sw + 6] + z0[sw + 9]).toBeCloseTo(-(WGS84_B + 2800), 5);
      expect(z0[sw + 17]).toBe(1);
    }

    // Interior Web Mercator tile (z=2, y=1) adds ZERO polar rows even when extendPoles=true.
    const interior = buildDualGrid({ z: 2, x: 1, y: 1, geographic: false, segments, extendPoles: true });
    expect(interior).toHaveLength(segments * segments * 6 * STRIDE);

    // Adjacent North boundary tiles (z=2, x=0/1, y=0) weld bit-for-bit along their shared polar meridian
    // and match the exact +MAX_LATITUDE surface seam of a non-extended build.
    const n0 = buildDualGrid({ z: 2, x: 0, y: 0, geographic: false, segments, extendPoles: true });
    const n1 = buildDualGrid({ z: 2, x: 1, y: 0, geographic: false, segments, extendPoles: true });
    const plain = buildDualGrid({ z: 2, x: 0, y: 0, geographic: false, segments, extendPoles: false });
    expect(n0).toHaveLength((segments + POLAR_CAP_RINGS) * segments * 6 * STRIDE);
    // Surface slice of n0 starts right after the north cap bands and matches plain bit-for-bit.
    expect(n0.subarray(POLAR_CAP_RINGS * cellsPerRow)).toEqual(plain);
    // East edge of n0 (NE vertex of last col) equals west edge of n1 (NW vertex of col 0) at every cap ring.
    for (let band = 0; band < POLAR_CAP_RINGS; band++) {
      const eastVert = (band * segments + (segments - 1)) * 6 * STRIDE + 5 * STRIDE;
      const westVert = (band * segments + 0) * 6 * STRIDE;
      expect(Array.from(n0.subarray(eastVert + 4, eastVert + 10)))
        .toEqual(Array.from(n1.subarray(westVert + 4, westVert + 10)));
    }

    // Reject non-finite polar elevations cleanly.
    expect(() => buildDualGrid({
      z: 1, x: 0, y: 0, geographic: false, segments: 2, extendPoles: true, northPoleHeight: NaN,
    })).toThrow(expect.objectContaining({ code: 'DATA_TILE_DECODE' }));
    expect(() => buildDualGrid({
      z: 1, x: 0, y: 1, geographic: false, segments: 2, extendPoles: true, southPoleHeight: Infinity,
    })).toThrow(expect.objectContaining({ code: 'DATA_TILE_DECODE' }));
  });
});
