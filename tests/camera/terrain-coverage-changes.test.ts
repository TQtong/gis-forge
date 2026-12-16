import { describe, expect, it } from 'vitest';
import { TERRAIN_CACHE_LIMIT, TerrainCoverageChanges } from '../../src/packages/layer-cesium-terrain/src/terrain-coverage-changes.ts';

const margin = 1 / 8;
const near = { z: 11, x: 1686, y: 780 };
const far = { z: 11, x: 1799, y: 780 };

describe('地形高程变化范围', () => {
  it('保留独立图层和离屏网格的版本，覆盖跨行接缝，不漏掉两次变更中的第一次', () => {
    const changes = new TerrainCoverageChanges();
    changes.record(12, 6746, 2942, margin);
    const previous = changes.revision;
    changes.record(12, 6746, 2943, margin);
    changes.record(12, 0, 0, margin);
    expect(changes.affects(near, 0)).toBe(true);
    expect(changes.affects({ ...near, y: 779 }, previous)).toBe(true);
    expect(changes.affects(near, previous + 1)).toBe(false);
    expect(changes.affects(far, 0)).toBe(false);
    expect(changes.affects({ ...near, x: 1687 }, 0)).toBe(false);
    expect(changes.affects(near, 0)).toBe(true);
  });

  it.each([0, 7])('日期线两侧和多个世界副本均收到第 %i 列的接缝更新', column => {
    const changes = new TerrainCoverageChanges();
    changes.record(2, column, 2, margin);
    for (const x of [-17, -16, -1, 0, 15, 16, 31, 32]) {
      expect(changes.affects({ z: 4, x, y: 7 }, 0)).toBe(true);
    }
    expect(changes.affects({ z: 4, x: 8, y: 7 }, 0)).toBe(false);
    expect(changes.affects({ z: 4, x: 15, y: 12 }, 0)).toBe(false);
  });

  it('正好一轮记录仍可精确判定，溢出、全局失效和无效版本保守重建', () => {
    const changes = new TerrainCoverageChanges();
    for (let i = 0; i < TERRAIN_CACHE_LIMIT; i++) { changes.record(12, 6746, 2942, margin); }
    expect(changes.affects(far, 0)).toBe(false);
    changes.record(12, 6746, 2942, margin);
    expect(changes.affects(far, 0)).toBe(true);
    expect(changes.affects(far, 1)).toBe(false);
    const last = changes.revision;
    changes.invalidateAll();
    for (const revision of [last, NaN, -1, Infinity, last + 2]) {
      expect(changes.affects(far, revision)).toBe(true);
    }
    expect(changes.affects(far, changes.revision)).toBe(false);
  });
});
