import { describe, expect, it } from 'vitest';
import { GeoForgeError, GeoForgeErrorCode } from '../../src/packages/core/src/index.ts';
import { parseGeoJSON } from '../../src/packages/runtime/src/geojson-parser.ts';

/** 验证失败类型、解析错误码和可选的数据位置。
 * @param input 传给 Worker 解析器的数据。
 * @param path 预期首个错误位置。
 * @returns 无返回值。
 * @example expectFailure(null, '$')
 */
function expectFailure(input: unknown, path?: string): void {
  try {
    parseGeoJSON(input);
  } catch (error) {
    expect(error).toBeInstanceOf(GeoForgeError);
    expect(error).toHaveProperty('code', GeoForgeErrorCode.GEOJSON_PARSE_FAILED);
    if (path !== undefined) {
      expect(error).toHaveProperty('context.path', path);
      expect(error).toHaveProperty('message', expect.stringContaining(path));
    }
    return;
  }
  expect.fail('Expected invalid GeoJSON to fail atomically');
}

describe('GeoJSON Worker parser', () => {
  const origin = { type: 'Point', coordinates: [0, 0] };
  const line = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
  const polygon = {
    type: 'Polygon',
    coordinates: [
      [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]],
      [[1, 1], [1, 2], [2, 1], [1, 1]],
    ],
  };

  it('preserves UTF-8, 3D positions, zero IDs and double precision across all input forms', () => {
    const feature = {
      type: 'Feature', id: 0,
      geometry: { type: 'Point', coordinates: [116.3974000123456, 39.9093000123456, -110] },
      properties: { name: '北京', values: [true, null, { level: 4 }] },
    };
    const text = '\uFEFF' + JSON.stringify(feature);
    for (const input of [feature, text, new TextEncoder().encode(text).buffer, structuredClone(feature)]) {
      const result = parseGeoJSON(input);
      expect(result.type).toBe('FeatureCollection');
      expect(result.features).toStrictEqual([feature]);
      expect(result.circlePoints).toStrictEqual(new Float64Array([0, 116.3974000123456, 39.9093000123456]));
    }
  });

  it('associates nested points with the compact feature index and excludes line and polygon vertices', () => {
    const collection = {
      type: 'GeometryCollection',
      geometries: [
        line, { type: 'MultiLineString', coordinates: [line.coordinates] },
        polygon, { type: 'MultiPolygon', coordinates: [polygon.coordinates] },
        origin,
        { type: 'GeometryCollection', geometries: [
          { type: 'MultiPoint', coordinates: [[-180, -90], [180, 90, 0]] },
        ] },
      ],
    };
    const result = parseGeoJSON({ type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: null, properties: null },
      { type: 'Feature', geometry: line, properties: {} },
      { type: 'Feature', id: 'test', geometry: collection, properties: null },
      { type: 'Feature', id: '', geometry: origin },
    ] });
    expect(result.features).toStrictEqual([
      { type: 'Feature', geometry: line, properties: {} },
      { type: 'Feature', id: 'test', geometry: collection, properties: {} },
      { type: 'Feature', id: '', geometry: origin, properties: {} },
    ]);
    expect(result.circlePoints).toStrictEqual(new Float64Array([
      1, 0, 0, 1, -180, -90, 1, 180, 90, 2, 0, 0,
    ]));
  });

  it('wraps bare geometries and accepts empty collections without fabricating a point', () => {
    const result = parseGeoJSON(origin);
    expect(result.features).toStrictEqual([{ type: 'Feature', geometry: origin, properties: {} }]);
    expect(result.circlePoints).toStrictEqual(new Float64Array([0, 0, 0]));
    expect(parseGeoJSON({ type: 'FeatureCollection', features: [] })).toStrictEqual({
      type: 'FeatureCollection', features: [], circlePoints: new Float64Array(),
    });
    for (const empty of [
      { type: 'GeometryCollection', geometries: [] },
      { type: 'MultiPoint', coordinates: [] },
      { type: 'MultiLineString', coordinates: [] },
      { type: 'MultiPolygon', coordinates: [] },
    ]) {
      const parsed = parseGeoJSON(empty);
      expect(parsed.features[0].geometry).toStrictEqual(empty);
      expect(parsed.circlePoints).toHaveLength(0);
    }
  });

  it('isolates mutable input and preserves data members named __proto__', () => {
    const point = { type: 'Point', coordinates: [10, 20] };
    const properties = { ['__proto__']: { name: 'only data' }, nested: [{ value: 1 }] };
    const { features, circlePoints } = parseGeoJSON({ type: 'Feature', geometry: point, properties });
    point.coordinates[0] = 30;
    properties.nested[0].value = 2;
    expect(features[0].geometry).toStrictEqual({ type: 'Point', coordinates: [10, 20] });
    expect(features[0].properties.nested).toStrictEqual([{ value: 1 }]);
    expect(Object.hasOwn(features[0].properties, '__proto__')).toBe(true);
    expect(features[0].properties.name).toBeUndefined();
    expect(circlePoints).toStrictEqual(new Float64Array([0, 10, 20]));
  });

  it('rejects corrupt UTF-8 even in a string field and reports malformed documents', () => {
    const bytes = new TextEncoder().encode('{"type":"Feature","geometry":null,"properties":{"id":"x"}}');
    bytes[bytes.indexOf('x'.charCodeAt(0))] = 0xff;
    for (const invalid of [bytes.buffer, '{', '', null, undefined, '[]', 'true', 0]) expectFailure(invalid, '$');
    expectFailure({ type: 'FeatureCollection' }, '$.features');
    expectFailure({ type: 'FeatureCollection', features: [origin] }, '$.features[0].type');
    expectFailure({ type: 'Feature' }, '$.geometry');
    expectFailure({ type: 'Feature', geometry: origin, id: Infinity }, '$.id');
    expectFailure({ type: 'Feature', geometry: origin, properties: [] }, '$.properties');
    expectFailure({ type: 'Feature', geometry: null, properties: { a: NaN } }, '$.properties.a');
    expectFailure({ type: 'GeometryCollection', geometries: [null] }, '$.geometries[0]');
    expectFailure({ type: 'GeometryCollection', geometries: [{ type: 'Feature' }] }, '$.geometries[0].type');
  });

  it('rejects non-finite, malformed, sparse and out-of-range positions before returning partial results', () => {
    for (const coordinates of [
      [], [0], [0, 0, 0, 0], [1, '2'], [0, null], [0, 0, undefined], [NaN, 1], [0, Infinity],
      [0, 0, -Infinity], [-180.01, 0], [180.01, 0], [1, -90.01], [1, 90.01], new Array(2),
    ]) expectFailure({ type: 'Point', coordinates });
    expectFailure({ type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: origin },
      { type: 'Feature', geometry: { type: 'MultiPoint', coordinates: [[1, 2], [0, 91]] } },
    ] }, '$.features[1].geometry.coordinates[1][1]');
    expectFailure({ type: 'MultiPoint', coordinates: new Array(1) }, '$.coordinates[0]');
  });

  it('validates line lengths, polygon holes and exact 3D ring closure', () => {
    expectFailure({ type: 'LineString', coordinates: [[1, 2]] }, '$.coordinates');
    expectFailure({ type: 'MultiLineString', coordinates: [[]] }, '$.coordinates[0]');
    expectFailure({ type: 'Polygon', coordinates: [] }, '$.coordinates');
    expectFailure({ type: 'Polygon', coordinates: [polygon.coordinates[0], [[0, 0], [1, 0], [0, 0]]] }, '$.coordinates[1]');
    for (const end of [[0, 1, 2], [0, 0], [0, 0, 1]]) {
      const ring = [[0, 0, 2], [1, 0, 2], [0, 1, 2], end];
      expectFailure({ type: 'MultiPolygon', coordinates: [[ring]] }, '$.coordinates[0][0]');
    }
  });

  it('bounds nested and cyclic structures without leaking a native stack error', () => {
    let deep: unknown = origin;
    for (let i = 0; i < 128; i++) deep = { type: 'GeometryCollection', geometries: [deep] };
    expectFailure(deep);
    const geometries: unknown[] = [];
    const cycle = { type: 'GeometryCollection', geometries };
    geometries.push(cycle);
    expectFailure(cycle);
    const properties: Record<string, unknown> = {};
    properties.self = properties;
    expectFailure({ type: 'Feature', geometry: origin, properties });
  });
});
