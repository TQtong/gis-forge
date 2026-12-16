import { describe, expect, it } from 'vitest';
import {
  buildUnifiedMesh,
  UNIFIED_VERTEX_FLOATS,
} from '../../src/packages/core/src/algorithm/unified-geometry.ts';
import { harborData } from '../../src/native-scene/harbor-data.ts';
import { regionData } from '../../src/native-scene/region-data.ts';

const data = { ...regionData, ...harborData };
const layers = [
  ['land', 'fill'],
  ['routes', 'line'],
  ['places', 'circle'],
  ['ground', 'fill'],
  ['water', 'fill'],
  ['parks', 'fill'],
  ['roads', 'line'],
  ['buildings', 'fill-extrusion'],
  ['mesh', 'mesh'],
  ['points', 'circle'],
] as const;

describe('Jiangwan Harbor offline data', () => {
  it.each(layers)('packs %s as finite, identifiable triangles for both projections', (id, kind) => {
    const features = data[id];
    const ids = new Set(features.map((f) => f.id));
    expect(ids.size).toBe(features.length);
    expect(ids.has(undefined)).toBe(false);
    const mesh = buildUnifiedMesh(features, {
      firstId: 1,
      kind,
      color: '#ffffff',
      selectionMarker: id === 'buildings',
    });
    expect(mesh.length).toBeGreaterThan(0);
    expect(mesh.length % (3 * UNIFIED_VERTEX_FLOATS)).toBe(0);
    expect(mesh.every(Number.isFinite)).toBe(true);
    const encoded = new Set<number>();
    for (let i = 0; i < mesh.length; i += UNIFIED_VERTEX_FLOATS) encoded.add(mesh[i + 15]);
    expect(encoded.size).toBe(features.length);
  });

  it('keeps the selected tower anchored to its roof at overview scales', () => {
    const feature = harborData.buildings.find((f) => f.id === 'beacon')!;
    const mesh = buildUnifiedMesh([feature], {
      firstId: 27,
      kind: 'fill-extrusion',
      color: '#ffffff',
      selectionMarker: true,
    });
    let markers = 0;
    for (let i = 0; i < mesh.length; i += UNIFIED_VERTEX_FLOATS) {
      if (mesh[i + 18] !== 3) continue;
      markers++;
      expect(mesh[i + 10]).toBe(274);
      expect(mesh[i + 15]).toBe(27);
    }
    expect(markers).toBe(6);
  });

  it('keeps the bridge towers and cables as triangles at different elevations', () => {
    const batch = buildUnifiedMesh(harborData.mesh, { firstId: 1, kind: 'mesh', color: '#ffffff' });
    let min = Infinity,
      max = -Infinity,
      slopes = 0;
    for (let i = 0; i < batch.length; i += 3 * UNIFIED_VERTEX_FLOATS) {
      const z = batch[i + 10];
      min = Math.min(min, z);
      max = Math.max(max, z);
      if (Math.abs(batch[i + 10 + UNIFIED_VERTEX_FLOATS] - z) > 1) slopes++;
    }
    expect(max - min).toBeGreaterThan(30);
    expect(slopes).toBeGreaterThan(50);
  });
});
