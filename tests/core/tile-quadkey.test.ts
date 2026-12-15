import { describe, expect, it } from 'vitest';
import { tileQuadkey } from '../../src/packages/core/src/index.ts';
import { createTileSource, Geographic, WebMercator, tileQuadkey as geoKey, tileUrl } from '../../src/packages/core/src/geo/index.ts';

const template = 'https://tiles.example.test/a{quadkey}.jpeg?g=10';

describe('Web Mercator quadkeys', () => {
  it('exports the same north-origin encoder and distinguishes all four first-level cells', () => {
    expect(geoKey).toBe(tileQuadkey);
    expect(tileQuadkey(0, 0, 0)).toBe('');
    expect(tileQuadkey(1, 0, 0)).toBe('0');
    expect(tileQuadkey(1, 1, 0)).toBe('1');
    expect(tileQuadkey(1, 0, 1)).toBe('2');
    expect(tileQuadkey(1, 1, 1)).toBe('3');
    expect(tileQuadkey(3, 3, 5)).toBe('213');
    expect(tileQuadkey(3, 1, 0)).toBe('001');
    expect(tileQuadkey(21, 2 ** 21 - 1, 2 ** 21 - 1)).toBe('3'.repeat(21));
  });

  it.each([[0, 1, 0], [-1, 0, 0], [22, 0, 0], [2.1, 0, 0], [NaN, 0, 0], [1, -1, 0], [2, 4, 0],
    [2, 0, 4], [2, 2, 0.5], [3, NaN, 1], [3, 1, Infinity]])('rejects invalid XYZ (%d,%d,%d)', (z, x, y) => {
    expect(() => tileQuadkey(z, x, y)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
  });

  it('expands exactly one quadkey and rejects the empty root or an overzoomed request', () => {
    const source = createTileSource({ scheme: WebMercator, urlTemplate: template });
    expect(source).toMatchObject({ minZoom: 1, maxZoom: 21, tmsFlipY: false });
    expect(tileUrl(source, 3, 3, 5)).toBe('https://tiles.example.test/a213.jpeg?g=10');
    expect(() => tileUrl(source, 0, 0, 0)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
    const capped = createTileSource({ scheme: WebMercator, urlTemplate: template, maxZoom: 2 });
    expect(() => tileUrl(capped, 3, 3, 5)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
  });

  it('rejects incompatible options without changing legacy XYZ and TMS behavior', () => {
    const invalid = [{ scheme: Geographic }, { tmsFlipY: true }, { minZoom: 0 }, { maxZoom: 22 }, { maxZoom: 1.5 },
      { subdomains: ['a'] }, { urlTemplate: template + '&x={x}' }, { urlTemplate: template + '{quadkey}' }];
    for (const override of invalid) {
      expect(() => createTileSource({ scheme: WebMercator, urlTemplate: template, ...override }))
        .toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
    }
    const legacy = createTileSource({ scheme: Geographic, urlTemplate: '/{s}/{z}/{x}/{y}', subdomains: ['a'], tmsFlipY: true });
    expect(legacy).toMatchObject({ minZoom: 0, maxZoom: 22 });
    expect(tileUrl(legacy, 2, 7, 0)).toBe('/a/2/7/3');
  });
});
