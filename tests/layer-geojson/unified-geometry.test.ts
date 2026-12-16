import { describe, expect, it } from 'vitest';
import { buildUnifiedMesh, type UnifiedMeshOptions } from '../../src/packages/layer-geojson/src/index.ts';
import type { Feature, Geometry, Position } from '../../src/packages/core/src/types/index.ts';

/** 以约定的 80 字节步长读取输出，防止布局与 WGSL 脱节。 */
const STRIDE = 20;
const plan: UnifiedMeshOptions = { kind: 'fill', firstId: 7, color: '#fff' };
const square: Position[] = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
const hole: Position[] = [[0.25, 0.25], [0.25, 0.75], [0.75, 0.75], [0.75, 0.25], [0.25, 0.25]];

/**
 * 生成不依赖渲染器的源数据。
 * @param geometry 测试形状。
 * @param properties 样式值。
 * @returns 一个 GeoJSON 要素。
 * @example item({type: 'Point', coordinates: [0,0]})
 */
function item(geometry: Geometry, properties: Feature['properties'] = {}): Feature {
  return { type: 'Feature', geometry, properties };
}

/**
 * 用三角形叉积计算投影面积，独立于生产环方向和三角剖分。
 * @param data 顶点数组。
 * @returns 投影平面上的总面积。
 * @example area(buildUnifiedMesh(features, plan))
 */
function area(data: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 3 * STRIDE) {
    const x = data[i] + data[i + 2], y = data[i + 1] + data[i + 3];
    const bx = data[i + STRIDE] + data[i + STRIDE + 2], by = data[i + STRIDE + 1] + data[i + STRIDE + 3];
    const cx = data[i + STRIDE * 2] + data[i + STRIDE * 2 + 2], cy = data[i + STRIDE * 2 + 1] + data[i + STRIDE * 2 + 3];
    sum += Math.abs((bx - x) * (cy - y) - (cx - x) * (by - y)) / 2;
  }
  return sum;
}

describe('dual projection worker geometry', () => {
  it('preserves coordinate and color precision, height, sprite extent and source indices across mixed features', () => {
    const data = buildUnifiedMesh([item({ type: 'Polygon', coordinates: [square] }), item({
      type: 'GeometryCollection', geometries: [
        { type: 'Point', coordinates: [90, 0, 24.125] },
        { type: 'MultiPoint', coordinates: [[0, 90], [-180, 0]] },
      ],
    }, { color: '#f808', radius: 7 })], { ...plan, kind: 'circle' });
    expect(data.length).toBe(18 * STRIDE);
    expect(data[0] + data[2]).toBeCloseTo(10018754.171394622, 6);
    expect(data[5] + data[8]).toBeCloseTo(6378137 + 24.125, 6);
    expect(data[10]).toBe(24.125);
    expect(data[11]).toBe(1);
    expect(data[12]).toBeCloseTo(8 / 15);
    expect(data[14]).toBeCloseTo(8 / 15);
    expect([...data.slice(15, 20)]).toEqual([8, -1, -1, 1, 7]);
    const north = STRIDE * 6;
    expect(data[north + 6] + data[north + 9]).toBeCloseTo(6356752.314245179, 6);
    expect(data.every(Number.isFinite)).toBe(true);
  });

  it('conserves net area across holes, reversed rings and multiple polygons', () => {
    const exterior = buildUnifiedMesh([item({ type: 'Polygon', coordinates: [square] })], plan);
    const interior = buildUnifiedMesh([item({ type: 'Polygon', coordinates: [hole] })], plan);
    const mesh = buildUnifiedMesh([item({ type: 'MultiPolygon', coordinates: [
      [square, hole], [square.toReversed(), hole.toReversed()],
    ] })], plan);
    expect(mesh.length).toBe(16 * 3 * STRIDE);
    expect(area(mesh)).toBeCloseTo(2 * (area(exterior) - area(interior)), 3);
  });

  it('emits both outer and courtyard walls between absolute elevations and keeps a bright roof', () => {
    const data = buildUnifiedMesh([item({ type: 'Polygon', coordinates: [square, hole] },
      { base: 12, height: 75 })], { ...plan, kind: 'fill-extrusion', base: 3, height: 7 });
    expect(data.length).toBe((8 * 6 + 8 * 3) * STRIDE);
    const elevations = data.filter((_, i) => i % STRIDE === 10);
    expect(new Set(elevations)).toEqual(new Set([12, 75]));
    expect(data[11]).toBeLessThan(1);
    expect(data[2 * STRIDE + 17]).toBe(63);
    expect([...data.slice(-10, -4)]).toEqual([75, 1, 1, 1, 1, 7]);
    expect(data.filter((_, i) => i % STRIDE === 15).every(id => id === 7)).toBe(true);
  });

  it('retains a vertical triangular face with two coincident longitude/latitude pairs', () => {
    const data = buildUnifiedMesh([item({ type: 'MultiPolygon', coordinates: [
      [[[0, 0, 25], [0, 0, 100], [0, 1, 25], [0, 0, 25]]],
    ] })], { ...plan, kind: 'mesh' });
    expect([...data.filter((_, i) => i % STRIDE === 10)]).toEqual([25, 100, 25]);
  });

  it('measures linear width in metres near the date line, skips repeated points and bounds acute miters', () => {
    const data = buildUnifiedMesh([item({ type: 'MultiLineString', coordinates: [
      [[179.999, 62, 5], [179.999, 62, 5], [-179.999, 62, 5]],
      [[0, 0], [1, 0], [0, 0.0000001]],
    ] }, { width: 12 })], { ...plan, kind: 'line' });
    expect(data.length).toBe((6 + 12 + 3) * STRIDE);
    expect(data.every(Number.isFinite)).toBe(true);
    const delta = [4, 5, 6].map(j => data[j] + data[j + 3] - data[j + STRIDE] - data[j + 3 + STRIDE]);
    expect(Math.hypot(...delta)).toBeCloseTo(12, 5);
    expect(data[10]).toBe(5);
    expect(Math.abs(data[2 * STRIDE + 1])).toBeGreaterThan(8e6);
  });

  it('handles no features, zero radii, repeated points, degenerate rings and flat extrusions', () => {
    expect(buildUnifiedMesh([], plan)).toHaveLength(0);
    expect(buildUnifiedMesh([item({ type: 'Point', coordinates: [0, 0] })],
      { ...plan, kind: 'circle', radius: 0 })).toHaveLength(0);
    expect(buildUnifiedMesh([item({ type: 'LineString', coordinates: [[0, 0], [0, 0]] })],
      { ...plan, kind: 'line' })).toHaveLength(0);
    expect(buildUnifiedMesh([item({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [2, 0]]] })], plan)).toHaveLength(0);
    expect(buildUnifiedMesh([item({ type: 'Polygon', coordinates: [square] })],
      { ...plan, kind: 'fill-extrusion', base: 0, height: 0 })).toHaveLength(6 * STRIDE);
  });

  it('rejects malformed coordinates, invalid styles and RGB8 pick collisions', () => {
    const point = item({ type: 'Point', coordinates: [0, 0] });
    for (const firstId of [-1, 0, 0.25, NaN, Infinity, 0xffffff]) {
      expect(() => buildUnifiedMesh([point, point], { ...plan, firstId })).toThrowError(
        expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
    }
    expect(() => buildUnifiedMesh([point], { ...plan, kind: 'circle', radius: -1 })).toThrow();
    expect(() => buildUnifiedMesh([point], { ...plan, color: '#x' })).toThrow();
    expect(() => buildUnifiedMesh([item({ type: 'Point', coordinates: [0, NaN] })],
      { ...plan, kind: 'circle' })).toThrowError(expect.objectContaining({ code: 'DATA_GEOJSON_PARSE' }));
    expect(() => buildUnifiedMesh([item({ type: 'Polygon', coordinates: [square] })],
      { ...plan, kind: 'fill-extrusion', base: 100, height: 25 })).toThrow();
  });
});
