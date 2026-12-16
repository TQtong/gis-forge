import { describe, expect, it } from 'vitest';
import { surfaceTile, terrainLoading } from '../fixtures/terrain-loading.ts';

// z10 的第 512 列从本初子午线向东，左右两半的采样范围可以独立控制。
const tiles = [surfaceTile(10, 512, 512)];
const middleLongitude = 180 / 1024;

describe('2.5D 地形加载中的缺失高程', () => {
  it('第 63 行开始缺失时沿用上一行，重新夸张时保留原始米制高度', () => {
    let lost = false;
    const f = terrainLoading((_lng, lat) => lost ? NaN : lat >= 39.91 ? 1200 : null);
    const area = [surfaceTile(14, 13489, 6207)];
    f.frame(0, area);
    for (const row of [62, 63, 63.75]) {
      expect(f.height(14, 13489.5, 6207 + row / 64)).toBeCloseTo(1200);
    }
    lost = true;
    f.source.revision++;
    f.source.exaggeration = 1.8;
    f.frame(16, area);
    f.frame(266, area);
    expect(f.height(14, 13489.5, 6207 + 63 / 64)).toBeCloseTo(2160);
  });

  it.each([1200, -100])('只有半块 DEM 就绪时，恒高 %i 米的地表不在缺失处跌回海平面', elevation => {
    const f = terrainLoading(lng => lng < middleLongitude ? elevation : null);
    f.frame(0, tiles);
    // 同时检查分界两侧和远离分界的内点，避免只修补紧邻有效区的一列。
    for (const x of [0.25, 31 / 64, 32 / 64, 33 / 64, 0.75, 63 / 64]) {
      expect(f.height(10, 512 + x, 512.5)).toBeCloseTo(elevation, 3);
    }
  });

  it('后续版本局部缺测时沿用此前有效值，已返回的新高程继续更新', () => {
    let missing = false;
    const f = terrainLoading(lng => missing ? (lng < middleLongitude ? 1500 : null) : 800);
    f.frame(0, tiles);
    expect(f.height(10, 512.75, 512.5)).toBeCloseTo(800);
    missing = true;
    f.source.revision++;
    for (const time of [16, 141, 266]) {
      f.frame(time, tiles);
      expect(f.height(10, 512.75, 512.5)).toBeCloseTo(800);
    }
    expect(f.height(10, 512.25, 512.5)).toBeCloseTo(1500);
  });

  it('冷启动完全没有 DEM 时使用零高程，首批有效样本到达后填补缺失区域', () => {
    let ready = false;
    const f = terrainLoading(lng => ready && lng < middleLongitude ? 1200 : null);
    f.frame(0, tiles);
    expect(f.height(10, 512.75, 512.5)).toBe(0);
    ready = true;
    f.source.revision++;
    f.frame(16, tiles);
    f.frame(266, tiles);
    // 冷启动的临时零值不能冒充真实数据，阻止缺失区获得新的有效高程。
    expect(f.height(10, 512.25, 512.5)).toBeCloseTo(1200);
    expect(f.height(10, 512.75, 512.5)).toBeCloseTo(1200);
  });

  it('有效的海平面、负高程与孤立高点不会被旧值或邻点覆盖', () => {
    let revised = false;
    const f = terrainLoading(lng => {
      if (!revised) return 800;
      if (lng === middleLongitude) return 1350;
      if (lng < middleLongitude) return 0;
      return lng <= 1.5 * middleLongitude ? -100 : null;
    });
    f.frame(0, tiles);
    revised = true;
    f.source.revision++;
    f.frame(16, tiles);
    f.frame(266, tiles);
    expect(f.height(10, 512.25, 512.5)).toBeCloseTo(0, 4);
    expect(f.height(10, 512.5, 512.5)).toBeCloseTo(1350, 4);
    expect(f.height(10, 512.75, 512.5)).toBeCloseTo(-100, 4);
  });
});
