import { expect, it } from 'vitest';
import { constrainCameraToTerrain, createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import type { TileCoord } from '../../src/packages/core/src/types/tile.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import { computeRasterCoveringTiles } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { surfaceTile, terrainLoading, terrainViewport } from '../fixtures/terrain-loading.ts';

const LON = 113.7086, LAT = 32.542;
const START_ZOOM = 20, END_ZOOM = 22, STEP = 0.125;
const FRAME_MS = 16;
const EXAGGERATION = 1.8;
const METRES_PER_DEGREE = 40075016.68557849 * Math.cos(LAT * Math.PI / 180) / 360;
const COLUMNS = 2 ** START_ZOOM;
const CENTER_X = (LON + 180) * COLUMNS / 360;
const CENTER_Y = (1 - Math.asinh(Math.tan(LAT * Math.PI / 180)) / Math.PI) * COLUMNS / 2;
// 在纬度 32.542°、z22，1 厘米对应不到 1 个世界像素，且明显大于米制高程转 f32 的舍入误差。
const TOLERANCE_METRES = 0.01;

it('有高程过渡的父块细分后，直接接入与排队的子块共用原本的结束时间', () => {
  let value = 100;
  const f = terrainLoading(() => value);
  const parents = [surfaceTile(10, 300, 512), surfaceTile(10, 301, 512)];
  const children = Array.from({ length: 8 }, (_, i) => surfaceTile(11, 600 + i % 4, 1024 + Math.floor(i / 4)));
  f.frame(0, parents);
  value = 200;
  f.source.revision++;
  f.frame(100, parents);
  f.frame(125, parents);
  expect(f.height(10, 300.25, 512.25)).toBeCloseTo(110);

  // 前六块直接接入，后两块先借用 50 ms，再取得自有网格。全部应在 t=350 ms 到达目标。
  for (const time of [150, 200, 250, 350]) {
    f.frame(time, children);
    const expected = 100 + (time - 100) * 100 / 250;
    for (const { targetCoord: c } of children) {
      expect(f.height(c.z, c.x + 0.5, c.y + 0.5), `t=${time} ms，列 ${c.x} 行 ${c.y}`).toBeCloseTo(expected, 3);
    }
  }
  expect(f.surface.needsRedraw).toBe(false);
});

it('父块过渡途中被新高程取代，排队子块保留上一次实际高度再向新目标过渡', () => {
  let value = 100;
  const f = terrainLoading(() => value);
  const parent = [surfaceTile(10, 300, 512)];
  f.frame(0, parent);
  value = 200;
  f.source.revision++;
  f.frame(100, parent);
  f.frame(125, parent);
  // 同区有了新版本，不能在排队期间继续上升到已经失效的 200 米。
  value = 90;
  f.source.revision++;
  const child = surfaceTile(11, 600, 1024);
  const queued = Array.from({ length: 6 }, (_, i) => surfaceTile(11, 700 + i, 1024));
  f.frame(150, [...queued, child]);
  expect(f.height(11, 600.5, 1024.5)).toBeCloseTo(110);
  for (const [time, expected] of [[200, 110], [325, 100], [450, 90]]) {
    f.frame(time, [child]);
    expect(f.height(11, 600.5, 1024.5)).toBeCloseTo(expected);
  }
  expect(f.surface.needsRedraw).toBe(false);
});

it('连续细分的多个子块共享过期父面时，在六块额度内同步更新仍排在队尾的区域', () => {
  let samples = 0, value = 100;
  const f = terrainLoading(() => { samples++; return value; });
  const parent = [surfaceTile(10, 300, 512)];
  f.frame(0, parent);
  value = 200;
  f.source.revision++;
  f.frame(100, parent);
  f.frame(125, parent);
  value = 90;
  f.source.revision++;
  // 远处 24 块先入队。两块相邻的近景在取到自己的配额之前应能同时看到新数据逐渐接入。
  const queue = Array.from({ length: 24 }, (_, i) => surfaceTile(11, 700 + i, 1024));
  queue.push(surfaceTile(11, 600, 1024), surfaceTile(11, 601, 1024));
  for (const time of [150, 175, 300]) {
    samples = 0;
    f.frame(time, queue);
    expect(samples).toBe(6 * 65 * 65);
    for (const x of [600.5, 601.5]) {
      expect(f.height(11, x, 1024.5)).toBeCloseTo(time === 300 ? 100 : 110);
    }
  }
  f.frame(425, queue);
  expect(f.height(11, 601.5, 1024.5)).toBeCloseTo(90);
  // 先前有一个额度用于旧父面，故第四批后还剩一个远景和两个近景。最后一块远景还要从平地过渡。
  expect(f.surface.prepare(queue, f.source)).toBe(3);
  f.frame(675, queue);
  expect(f.surface.prepare(queue, f.source)).toBe(0);
  expect(f.height(11, 601.5, 1024.5)).toBeCloseTo(90);
  f.frame(925, queue);
  expect(f.surface.needsRedraw).toBe(false);
});

it('连续收到相同的目标高度时，共享父面的进度不会在每次刷新时清零', () => {
  let value = 100;
  const f = terrainLoading(() => value);
  f.frame(0, [surfaceTile(10, 300, 512)]);
  const queue = Array.from({ length: 30 }, (_, i) => surfaceTile(11, 700 + i, 1024));
  queue.push(surfaceTile(11, 600, 1024), surfaceTile(11, 601, 1024));
  f.frame(100, queue);
  value = 200;
  for (const time of [125, 250, 375]) {
    f.source.revision++;
    f.frame(time, queue);
    expect(f.height(11, 600.5, 1024.5)).toBeCloseTo(100 + (time - 125) * 100 / 250);
  }
});

/**
 * 构造向东升高 5% 的平面。父网格和子网格的三角形都能精确表示该坡度。
 * @param lng 经度，度。
 * @returns 未夸张的原始高程，米。
 * @example slope(113.7086)
 */
function slope(lng: number): number {
  return 1000 + (lng - LON) * METRES_PER_DEGREE * 0.05;
}

/**
 * 与地图使用同一套透视相机和地形约束，目标高程及裁剪范围均经过夸张。
 * @param zoom 连续缩放级别。
 * @returns 对应地表视锥的相机快照。
 * @example view(20.125)
 */
function view(zoom: number): CameraState {
  const camera = createCamera25D({
    center: [LON, LAT], zoom, pitch: 77.9 * Math.PI / 180, bearing: 331.5 * Math.PI / 180,
  });
  return constrainCameraToTerrain(camera.update(0, terrainViewport), terrainViewport,
    lng => slope(lng) * EXAGGERATION, [-21600, 16200]);
}

/**
 * 只检查最初和当前都落在显示范围内的固定地理点，避免把移出视锥当成高程丢失。
 * @param tiles 当前帧的可见瓦片。
 * @param x 目标附近的 z20 连续列，行号固定在目标纬度。
 * @returns 有显示位置覆盖该点时为真。
 * @example covered(tiles, CENTER_X)
 */
function covered(tiles: readonly TileCoord[], x: number): boolean {
  return tiles.some(c => {
    const scale = 2 ** (c.z - START_ZOOM);
    return Math.floor(x * scale) === c.x && Math.floor(CENTER_Y * scale) === c.y;
  });
}

it('贴地连续放大时，原视口已显示的东西坡不会在分批建立子网格时跳回水平面', () => {
  const { width, height } = terrainViewport;
  const camera = { ...view(START_ZOOM) };
  const f = terrainLoading(slope, camera);
  f.source.exaggeration = EXAGGERATION;
  let cover = computeRasterCoveringTiles(camera, width, height, 1, 25);
  const initial = cover.map(c => surfaceTile(c.z, c.x, c.y));
  // 预留足够的帧数给最多 200 块网格及 250 ms 高度过渡。缩放开始时不含冷启动误差。
  let time = 0;
  for (let frame = 0; frame < 64; frame++) {
    f.frame(time, initial);
    if (!f.surface.needsRedraw) break;
    time += FRAME_MS;
  }
  expect(f.surface.needsRedraw).toBe(false);
  const columns = [-0.25, -0.125, 0.125, 0.25].map(dx => CENTER_X + dx).filter(x => covered(cover, x));
  expect(columns.length).toBeGreaterThanOrEqual(2);
  const baseline = columns.map(x => f.height(START_ZOOM, x, CENTER_Y));
  for (const [index, x] of columns.entries()) {
    const expected = slope(x / COLUMNS * 360 - 180) * EXAGGERATION;
    expect(Math.abs(baseline[index] - expected)).toBeLessThan(TOLERANCE_METRES);
  }

  let worst = 0, worstZoom = 0;
  for (let zoom = START_ZOOM + STEP; zoom <= END_ZOOM; zoom += STEP) {
    // 夹具持有相机对象，每帧用新的生产快照更新它，覆盖计算也沿用前帧的细分滞回。
    Object.assign(camera, view(zoom));
    cover = computeRasterCoveringTiles(camera, width, height, 1, 25, cover);
    time += FRAME_MS;
    f.frame(time, cover.map(c => surfaceTile(c.z, c.x, c.y)));
    let checked = 0;
    for (const [index, x] of columns.entries()) {
      if (!covered(cover, x)) continue;
      const error = Math.abs(f.height(START_ZOOM, x, CENTER_Y) - baseline[index]);
      if (error > worst) { worst = error; worstZoom = zoom; }
      checked++;
    }
    expect(checked, `z${zoom} 缺少可比较的覆盖`).toBeGreaterThan(0);
  }
  expect(worst, `z${worstZoom} 固定地理点最大跳变 ${worst} 米`).toBeLessThan(TOLERANCE_METRES);
});

it('两个父块换成八个子块时，排队中的显示区域沿用完整父坡且无重复绘制', () => {
  const camera = { ...view(START_ZOOM) };
  const f = terrainLoading(slope, camera);
  f.source.exaggeration = EXAGGERATION;
  const parents = [0, 1].map(dx => surfaceTile(START_ZOOM, Math.floor(CENTER_X) + dx, Math.floor(CENTER_Y)));
  f.frame(0, parents);
  expect(f.surface.needsRedraw).toBe(false);
  const children = parents.flatMap(({ targetCoord: c }) => [0, 1].flatMap(dy =>
    [0, 1].map(dx => surfaceTile(c.z + 1, c.x * 2 + dx, c.y * 2 + dy))));
  // 在每块内部横向取三点，单一父块均值或只有共边正确都无法通过。
  const probes = children.flatMap(({ targetCoord: c }) => [0.25, 0.5, 0.75].map(dx => {
    const x = c.x + dx, y = c.y + 0.5;
    return { x, y, expected: f.height(c.z, x, y) };
  }));
  Object.assign(camera, view(START_ZOOM + 1));
  for (const time of [16, 32, 157, 282]) {
    const draws = f.frame(time, children);
    expect(draws.length).toBeLessThanOrEqual(children.length);
    expect(draws.length).toBeGreaterThan(0);
    const errors = probes.map(p => Math.abs(f.height(START_ZOOM + 1, p.x, p.y) - p.expected));
    expect(Math.max(...errors), `切换后第 ${time} ms 的最大高度误差`).toBeLessThan(TOLERANCE_METRES);
  }
  expect(f.surface.needsRedraw).toBe(false);
});
