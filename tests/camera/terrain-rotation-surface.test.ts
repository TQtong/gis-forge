import { expect, it } from 'vitest';
import { constrainCameraToTerrain, createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import type { TileCoord } from '../../src/packages/core/src/types/tile.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import { computeRasterCoveringTiles } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { surfaceTile, terrainLoading } from '../fixtures/terrain-loading.ts';

const viewport = { width: 1903, height: 741, physicalWidth: 1903, physicalHeight: 741, pixelRatio: 1 };
const LON = 104.2026, LAT = 32.8093, ZOOM = 13.78;
const BEARING = 306.5, PITCH = 83.4, MAX_PITCH = 84.9;
const TURN_STEP = 2.5, TILT_STEP = 2, FRAMES = 12;
const FRAME_MS = 16, WARMUP_LIMIT = 64;
const EXAGGERATION = 1.8;
const METRES_PER_DEGREE = 111319.49079327358 * Math.cos(LAT * Math.PI / 180);
// A 位于中心以东的线性坡面，B 位于西侧低平台。两个探针都远离坡面折点。
const A = [104.23791351350832, 32.81075272682526] as const;
const B = [103.69804128651373, 32.844679613969234] as const;

it.each([false, true])('高程换版后折返到有旧缓存的父块或子块时不得回退，排队=%s', queued => {
  const z = 20, x = 524300, y = 524288;
  const parent = [surfaceTile(z, x, y)];
  const fine = [0, 1, 2, 3].map(q => surfaceTile(z + 1, 2 * x + q % 2, 2 * y + Math.floor(q / 2)));
  const busy = Array.from({ length: 6 }, (_, i) => surfaceTile(z, x + 40 + i, y));
  for (const [old, current] of [[parent, fine], [fine, parent]]) {
    let value = 100;
    const f = terrainLoading(() => value);
    f.frame(0, old);
    f.frame(16, current);
    value = 200;
    f.source.revision++;
    f.frame(32, current);
    f.frame(300, current);
    expect(f.height(z, x + 0.25, y + 0.25)).toBe(200);
    // 一组直接接管，一组把接管推迟到下一帧，两组都不能先闪回换版前的 100 米。
    for (const time of [316, 332, 580]) {
      f.frame(time, queued ? [...busy, ...old] : old);
      for (const u of [0.25, 0.75]) for (const v of [0.25, 0.75]) {
        expect.soft(f.height(z, x + u, y + v), `t=${time}，返回 z${old[0].targetCoord.z}`).toBe(200);
      }
    }
    f.surface.destroy();
  }
});

it('合并日期线两侧的子网格能复用同版 DEM 和过渡时钟，换版后重新采样', () => {
  let altitude = 100, samples = 0;
  const f = terrainLoading(() => { samples++; return altitude; });
  // 两个连续世界副本只需要四个不同的子网格；负列与世界最右列覆盖相同地理位置。
  const parents = [-1, 1023].map(x => surfaceTile(10, x, 512));
  const fine = parents.flatMap(({ targetCoord: c }) => [0, 1, 2, 3].map(q =>
    surfaceTile(11, c.x * 2 + q % 2, c.y * 2 + Math.floor(q / 2))));
  const busy = Array.from({ length: 6 }, (_, i) => surfaceTile(10, 300 + i, 512));
  f.frame(0, fine);
  altitude = 200;
  f.source.revision++;
  f.frame(100, fine);
  samples = 0;
  // t=150 毫秒时六份新建额度已用尽，两块父位置必须直接借用四子块。
  expect(f.frame(150, [...busy, ...parents])).toHaveLength(busy.length + parents.length);
  expect(samples).toBe(busy.length * 65 ** 2);
  expect(f.surface.needsRedraw).toBe(true);
  samples = 0;
  for (const time of [150, 200, 300, 350]) {
    if (time > 150) expect(f.frame(time, parents)).toHaveLength(parents.length);
    for (const { targetCoord: c } of parents) {
      for (const x of [0.25, 0.5, 0.75]) for (const y of [0.25, 0.5, 0.75]) {
        expect(f.height(c.z, c.x + x, c.y + y)).toBeCloseTo(100 + (time - 100) * 100 / 250, 3);
      }
    }
  }
  expect(samples).toBe(0);
  expect(f.surface.needsRedraw).toBe(false);
  // 祖孙关系不能绕过失效检查。两个世界副本只需重新计算一遍共同父块。
  f.source.revision++;
  altitude = 300;
  f.frame(400, parents);
  f.frame(650, parents);
  expect(samples).toBe(65 ** 2);
  expect(f.height(10, -0.25, 512.25)).toBe(300);
  f.surface.destroy();
  expect(f.surface.sampleElevation(...A)).toBeNull();
});

it('上下两对子块分帧更新后，合并到父块及取得自有网格时中线仍连续', () => {
  let value = 100;
  const f = terrainLoading(() => value);
  const z = 20, x = 524300, y = 524288;
  const parent = surfaceTile(z, x, y);
  const children = [0, 1, 2, 3].map(q => surfaceTile(z + 1, 2 * x + q % 2, 2 * y + Math.floor(q / 2)));
  // 远处四块先占额度，北侧两块先开始过渡，南侧两块晚一帧。外块不与中线相邻。
  const busyFine = Array.from({ length: 4 }, (_, i) => surfaceTile(z + 1, 2 * x + 20 + i, 2 * y));
  const busyCoarse = Array.from({ length: 6 }, (_, i) => surfaceTile(z, x + 40 + i, y));
  f.frame(0, children);
  value = 200;
  f.source.revision++;
  f.frame(100, [...busyFine, ...children]);

  // 沿西半块的南北剖面等距采样，在父网格中线两侧各检查 9 个顶点。
  const radius = 9, segments = 64;
  const merged = [...busyCoarse, parent];
  for (const time of [116, 132, 148]) {
    f.frame(time, time === 116 ? children : merged);
    const profile = Array.from({ length: radius * 2 + 1 }, (_, i) =>
      f.height(z, x + 0.25, y + 0.5 + (i - radius) / segments));
    const steps = profile.slice(1).map((height, i) => Math.abs(height - profile[i]));
    // 赤道 z20 相邻顶点约隔 0.60 米。两批过渡的整段高差不能集中在单格内。
    expect.soft(Math.max(...steps), `t=${time} ms 中线附近最大单格高差`).toBeLessThan(1);
    if (time === 132) {
      const north = profile[0], south = profile[2 * radius];
      expect(north).toBeGreaterThan(south);
      expect.soft(profile[radius], '合并首帧中线应平分南北两侧高差').toBeCloseTo((north + south) / 2, 3);
    }
  }
});

/**
 * 向东升高 5% 的坡面，两端限制在中心海拔上下 300 米，避免远景被过度抬高。
 * @param lng 经度，度。
 * @returns 夸张前的高程，米。
 * @example slope(104.2026)
 */
function slope(lng: number): number {
  return 1000 + Math.max(-300, Math.min(300, (lng - LON) * METRES_PER_DEGREE * 0.05));
}

/**
 * 固定中心与缩放，只改变相机方向，裁剪范围与地表使用同一夸张倍率。
 * @param bearing 方位角，度。
 * @param pitch 俯仰角，度。
 * @returns 经过地形约束的真实透视相机快照。
 * @example view(306.5, 83.4)
 */
function view(bearing: number, pitch: number): CameraState {
  const camera = createCamera25D({
    center: [LON, LAT], zoom: ZOOM, bearing: bearing * Math.PI / 180, pitch: pitch * Math.PI / 180,
  });
  try {
    return constrainCameraToTerrain(camera.update(0, viewport), viewport, lng => slope(lng) * EXAGGERATION, [-21600, 16200]);
  } finally { camera.destroy(); }
}

it('只旋转和俯仰时，已经显示的坡面与低平台在切换网格和回正后保持原高程', () => {
  const camera = { ...view(BEARING, PITCH) };
  const f = terrainLoading(slope, camera);
  f.source.exaggeration = EXAGGERATION;
  let cover: TileCoord[] = [], time = 0;

  /**
   * 保持前一帧覆盖的细分滞回，按真实绘制顺序推进时间。
   * @param bearing 方位角，度。
   * @param pitch 俯仰角，度。
   * @returns 无返回值，绘制后可查询这一帧的地表。
   * @example frame(BEARING, PITCH)
   */
  function frame(bearing: number, pitch: number): void {
    Object.assign(camera, view(bearing, pitch));
    cover = computeRasterCoveringTiles(camera, viewport.width, viewport.height, 1, 25, cover);
    time += FRAME_MS;
    f.frame(time, cover.map(c => surfaceTile(c.z, c.x, c.y)));
  }

  // 等首批网格和过渡全部完成，并用解析高程验证初始值，避免把占位平面当成基准。
  for (let i = 0; i < WARMUP_LIMIT; i++) {
    frame(BEARING, PITCH);
    if (!f.surface.needsRedraw) break;
  }
  expect(f.surface.needsRedraw).toBe(false);
  const initialA = f.surface.sampleElevation(...A), initialB = f.surface.sampleElevation(...B);
  expect(initialA).toBeCloseTo(slope(A[0]) * EXAGGERATION, 2);
  expect(initialB).toBeCloseTo(slope(B[0]) * EXAGGERATION, 2);

  // 左转 30°、右转 60°、左转 30° 回正。右转第 16 帧 A 正好处于覆盖层级变化的位置。
  for (let i = 1; i <= FRAMES; i++) frame(BEARING - i * TURN_STEP, PITCH);
  for (let i = 1; i <= FRAMES * 2; i++) {
    frame(BEARING + (i - FRAMES) * TURN_STEP, PITCH);
    if (i === 16) expect.soft(f.surface.sampleElevation(...A), '右转第 16 帧坡面').toBeCloseTo(initialA!, 2);
  }
  for (let i = 1; i <= FRAMES; i++) frame(BEARING + (FRAMES - i) * TURN_STEP, PITCH);
  expect.soft(f.surface.sampleElevation(...A), '旋转回正后的坡面').toBeCloseTo(initialA!, 2);

  // 不等待重建队列清空，连续压低再抬升。第 7 帧两个点都在视野内，且有确定的初始高程。
  for (let i = 1; i <= FRAMES; i++) frame(BEARING, PITCH - i * TILT_STEP);
  const lowPitch = PITCH - FRAMES * TILT_STEP;
  for (let i = 1; i <= FRAMES + 1; i++) {
    frame(BEARING, lowPitch + (MAX_PITCH - lowPitch) * i / (FRAMES + 1));
    if (i !== 7) continue;
    expect.soft(f.surface.sampleElevation(...A), '抬升第 7 帧坡面').toBeCloseTo(initialA!, 2);
    expect.soft(f.surface.sampleElevation(...B), '抬升第 7 帧低平台').toBeCloseTo(initialB!, 2);
  }
  frame(BEARING, PITCH);
  expect.soft(f.surface.sampleElevation(...A), '俯仰回正后的坡面').toBeCloseTo(initialA!, 2);
  expect.soft(f.surface.sampleElevation(...B), '俯仰回正后的低平台').toBeCloseTo(initialB!, 2);
});
