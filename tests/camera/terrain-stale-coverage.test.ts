import { describe, expect, it } from 'vitest';
import { surfaceTile, terrainLoading } from '../fixtures/terrain-loading.ts';

// 这一地理 TMS 数据块的东北角位于墨卡托显示网格内部。缺口横穿第 36/37 行和第 31/32 列。
const tiles = [surfaceTile(13, 6744, 3103)];
const GRID = 64;
const EXAGGERATION = 1.8;
const HIGH = 3500;
const LOW = 1200;
// 此处 z13 每格约 58.63 米。把超过 80° 的单格突变作为本组缺测实验的竖墙判据。
const CELL_METRES = 40075016.68557849 * Math.cos(39.91 * Math.PI / 180) / (2 ** 13 * GRID);
const WALL_STEP = CELL_METRES * Math.tan(80 * Math.PI / 180);

/**
 * 以地理 TMS 的两列根瓦片和南起行号判定缺测范围。
 * @param lng 经度，度。
 * @param lat 纬度，度。
 * @returns 当前点是否落在暂时失去覆盖的地理数据块内。
 * @example insideGap(116.38, 39.92)
 */
function insideGap(lng: number, lat: number): boolean {
  return Math.floor((lng + 180) / 360 * 16384) === 13488 &&
    Math.floor((lat + 90) / 180 * 8192) === 5912;
}

/**
 * 沿缺失区的南北和东西方向分别截取剖面，覆盖整段过渡区，避免只把断点挪到下一行。
 * @param height 对最近绘制帧查询米制高度的公开接口封装。
 * @returns 从有当前数据的一侧向缺失区内部延伸的两条高程剖面。
 * @example profiles(f.height)
 */
function profiles(height: ReturnType<typeof terrainLoading>['height']): number[][] {
  return [
    Array.from({ length: 28 }, (_, i) => height(13, 6744.25, 3103 + (36 + i) / GRID)),
    Array.from({ length: 32 }, (_, i) => height(13, 6744 + (32 - i) / GRID, 3103.75)),
  ];
}

/**
 * 统计两个方向中最陡的一格，单位米。
 * @param sections 已绘制地表的横纵剖面。
 * @returns 最大相邻采样高差。
 * @example largestStep(profiles(f.height))
 */
function largestStep(sections: number[][]): number {
  let step = 0;
  for (const line of sections) {
    for (let i = 1; i < line.length; i++) step = Math.max(step, Math.abs(line[i] - line[i - 1]));
  }
  return step;
}

describe('2.5D 已缓存地形局部失去覆盖', () => {
  it('旧高程与新 DEM 交接时不会在主体网格内留下永久竖墙', () => {
    let previous = true;
    const f = terrainLoading((lng, lat) => previous ? HIGH / EXAGGERATION :
      insideGap(lng, lat) ? null : LOW / EXAGGERATION);
    f.source.exaggeration = EXAGGERATION;
    f.frame(0, tiles);
    expect(f.height(13, 6744.25, 3103.75)).toBeCloseTo(HIGH);
    previous = false;
    f.source.revision++;

    // 从过渡首帧检查到完全静止。测量主体三角面，无需依赖裙边索引或着色器字段。
    const steps = [16, 141, 266].map(time => {
      f.frame(time, tiles);
      return largestStep(profiles(f.height));
    });
    expect(f.surface.needsRedraw).toBe(false);
    for (const line of profiles(f.height)) expect(line[0]).toBeCloseTo(LOW);
    expect(largestStep(profiles(f.height))).toBeCloseTo(0, 3);
    expect(Math.max(...steps), `各帧最大单格高差 ${steps.join(', ')} 米`).toBeLessThan(WALL_STEP);
  });

  it('近似的历史高度从真实边缘渐变接入，不重复混合显示结果', () => {
    let missing = false;
    const f = terrainLoading((lng, lat) => !missing ? LOW + 180 : insideGap(lng, lat) ? null : LOW);
    f.frame(0, tiles);
    missing = true;
    for (const t of [16, 316]) {
      f.source.revision++;
      f.frame(t, tiles);
      f.frame(t + 250, tiles);
      const lines = profiles(f.height);
      expect(largestStep(lines)).toBeLessThan(60);
      for (const line of lines) {
        expect(line[0]).toBeCloseTo(LOW);
        expect(line[5]).toBeCloseTo(LOW + 180);
      }
    }
  });

  it('相同缺口反复更新时，重建结果不会逐次漂移或恢复断崖', () => {
    let previous = true;
    const f = terrainLoading((lng, lat) => previous ? HIGH : insideGap(lng, lat) ? null : LOW);
    f.frame(0, tiles);
    previous = false;
    const snapshots = [16, 316, 616, 916].map(time => {
      f.source.revision++;
      f.frame(time, tiles);
      f.frame(time + 250, tiles);
      expect(f.surface.needsRedraw).toBe(false);
      return profiles(f.height);
    });
    for (const next of snapshots.slice(1)) {
      for (const [axis, line] of next.entries()) {
        line.forEach((value, i) => expect(value).toBeCloseTo(snapshots[0][axis][i], 3));
      }
    }
    expect(largestStep(snapshots[3])).toBeLessThan(WALL_STEP);
  });

  it.each([false, true])('当前数据完整时，同位置的真实陡面仍保留，先缺测=%s', initiallyMissing => {
    let missing = initiallyMissing;
    const f = terrainLoading((lng, lat) => insideGap(lng, lat) ? (missing ? null : HIGH) : LOW);
    f.frame(0, tiles);
    if (missing) {
      expect(largestStep(profiles(f.height))).toBeCloseTo(0);
      missing = false;
      f.source.revision++;
      f.frame(16, tiles);
      f.frame(266, tiles);
    }
    // 此时陡面两侧均为真实命中，不能无条件裁平合法的原始高程。
    for (const line of profiles(f.height)) {
      expect(line[0]).toBeCloseTo(LOW);
      expect(line[1]).toBeCloseTo(HIGH);
    }
  });
});
