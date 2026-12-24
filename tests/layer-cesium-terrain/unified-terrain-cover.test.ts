import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorldCamera } from '../../src/packages/view-morph/src/index.ts';
import { createTerrainElevationLayer } from '../../src/packages/layer-cesium-terrain/src/index.ts';
import type { QuantizedMeshRaw } from '../../src/packages/layer-cesium-terrain/src/quantized-mesh-decoder.ts';
import { computeUnifiedTerrainCover } from '../../src/packages/layer-cesium-terrain/src/unified-terrain-cover.ts';

const width = 1200, height = 800;
const options = { id: 'terrain', source: 'dem', url: '/terrain/' };
const schedule = { minZoom: 0, maxZoom: 14, viewportWidth: width, viewportHeight: height };
const plateau: QuantizedMeshRaw = {
  header: {
    minimumHeight: 250, maximumHeight: 250, centerX: 0, centerY: 0, centerZ: 0,
    boundingSphereCenter: [0, 0, 0], boundingSphereRadius: 1, horizonOcclusionPoint: [0, 0, 0],
  },
  vertexCount: 4, uArray: new Uint16Array([0, 32767, 0, 32767]), vArray: new Uint16Array([0, 0, 32767, 32767]),
  hArray: new Uint16Array(4), triangleIndices: new Uint16Array([0, 1, 2, 1, 3, 2]),
  westIndices: new Uint16Array([0, 2]), eastIndices: new Uint16Array([1, 3]),
  southIndices: new Uint16Array([0, 1]), northIndices: new Uint16Array([2, 3]),
  octNormals: null, waterMask: null, metadata: null,
};

/** 等待当前一批瓦片结算。@returns 下一个任务。@example await settle() */
function settle(): Promise<void> { return new Promise(resolve => setTimeout(resolve, 0)); }

/**
 * 使用真实统一相机与地形数据源，仅在网络边界替换元数据和地形三角网。
 * @param pose 相机参数，经纬度、zoom、方向、倾角、透视权重和曲率。
 * @param metadata 可用范围等元数据。
 * @returns 可切换视图的相机及在途请求观测点。
 * @example await fixture([120,30,10,30,45,1,0])
 */
async function fixture(pose: number[], metadata: Record<string, unknown> = {}) {
  const camera = new WorldCamera();
  camera.values.set(pose);
  const state = camera.snapshot(width, height);
  const requestRender = vi.fn();
  vi.stubGlobal('fetch', async () => Response.json({ maxzoom: 14, ...metadata }));
  const layer = createTerrainElevationLayer(options, camera.view);
  layer.onAdd({ canvasSize: [width, height], services: { requestRender } });
  await layer.provider.initialize();
  await settle();
  const load = vi.spyOn(layer.provider, 'loadTile').mockResolvedValue(plateau);
  return { camera, state, layer, load, requestRender };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('unified elevation scheduling', () => {
  it('does not wait for a diagonal preview after the focal DEM arrives', async () => {
    const { layer, state, load } = await fixture([115.96, 40.46, 13, 0, 80, 1, 0]);
    const delayed = Promise.withResolvers<QuantizedMeshRaw>();
    load.mockImplementation(async (z, x, y) => z === 10 && x === 1684 && y === 741 ? delayed.promise : plateau);
    try {
      layer.onUpdate(0, state);
      await settle();
      expect(load).toHaveBeenCalledWith(10, 1684, 741);
      expect(layer.sampleElevation(...state.center)).toBe(250);
      expect(layer.pendingAt?.(...state.center)).toBe(false);
      expect(layer.isLoaded).toBe(false);
    } finally {
      delayed.resolve(plateau);
      layer.onRemove();
    }
  });

  it('reserves a local preview on the first horizon batch and isolates its samples from later DEMs', async () => {
    const { layer, state, load } = await fixture([115.96, 40.46, 13, 0, 80, 1, 0]);
    const local = Promise.withResolvers<QuantizedMeshRaw>();
    load.mockImplementation(async z => z >= 9 ? local.promise : plateau);
    layer.onUpdate(0, state);
    await settle();
    // A world tile is a valid source height but not enough detail for this close-up.
    expect(load.mock.calls.length).toBeLessThanOrEqual(6);
    expect(load.mock.calls.filter(([z]) => z >= 9)).toHaveLength(4);
    expect(layer.sampleElevation(...state.center)).toBe(250);
    expect(layer.pendingAt?.(...state.center)).toBe(true);
    const before = layer.captureSurface!();
    local.resolve({ ...plateau, header: { ...plateau.header, minimumHeight: 800, maximumHeight: 800 } });
    await settle();
    expect(layer.isLoaded).toBe(false);
    expect(layer.pendingAt?.(...state.center)).toBe(false);
    expect(layer.sampleElevation(...state.center)).toBe(800);
    expect(before.sampleElevation(...state.center)).toBe(250);
    expect(before.revision).toBeLessThan(layer.revision);
    layer.onRemove();
    expect(before.sampleElevation(...state.center)).toBeNull();
  });

  it.each([
    { mode: 'pitched plane', pose: [116.3974, 39.9093, 10, 0, 80, 1, 0] },
    { mode: 'date line', pose: [179.999, -31, 11, 25, 55, 1, 1] },
    { mode: 'north cap', pose: [-170, 89.999, 5, 20, 10, 1, 1] },
    { mode: 'south cap', pose: [-179, -86, 3, 10, 0, 1, 1] },
    { mode: 'bending world', pose: [120, 31, 5, 12, 30, 1, 0.5] },
  ])('covers $mode with the first six TMS requests and advances on render notifications', async ({ pose }) => {
    const { camera, state, layer, load, requestRender } = await fixture(pose);
    expect(requestRender).toHaveBeenCalledTimes(1);
    layer.onUpdate(0, state);
    await settle();
    expect(requestRender).toHaveBeenCalledTimes(2);
    expect(load.mock.calls.length).toBeLessThanOrEqual(6);
    // 以独立的屏幕射线求交为准，同时验证冷启动采样和最终叶块覆盖，避免粗级缓存掩盖缺口。
    const leaves = computeUnifiedTerrainCover(state, camera.view, schedule);
    let hits = 0;
    for (let y = 20; y < height; y += 40) for (let x = 20; x < width; x += 40) {
      const hit = camera.view.unproject(x, y);
      if (!hit) continue;
      hits++;
      expect(layer.sampleElevation(...hit), String(hit)).toBeCloseTo(250);
      const [lon, lat] = hit;
      expect(leaves.some(tile => tile.x === Math.floor((lon + 180) / 180 * 2 ** tile.z)
        && tile.y === Math.floor((lat + 90) / 180 * 2 ** tile.z)), String(hit)).toBe(true);
    }
    expect(hits).toBeGreaterThan(0);
    for (const [z, x, y] of load.mock.calls) {
      expect(x >= 0 && x < 2 ** (z + 1) && y >= 0 && y < 2 ** z).toBe(true);
    }
    if (pose[2] > 8) {
      for (let batch = 0; batch < 50 && !layer.isLoaded; batch++) { layer.onUpdate(0, state); await settle(); }
      expect(layer.isLoaded).toBe(true);
      const [lon, lat] = pose;
      const focus = load.mock.calls.filter(([z, x, y]) =>
        x === Math.floor((lon + 180) / 180 * 2 ** z) && y === Math.floor((lat + 90) / 180 * 2 ** z));
      expect(Math.max(...focus.map(([z]) => z))).toBeGreaterThanOrEqual(pose[2] - 2);
    }
    layer.onRemove();
  });

  it('skips hidden sources and cancels metadata on hide before resuming without a retry delay', async () => {
    const camera = new WorldCamera();
    camera.values.set([116, 38, 10, 0, 45, 1, 0]);
    const state = camera.snapshot(width, height);
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      const signal = init.signal!;
      signals.push(signal);
      return new Promise<Response>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }));
    const layer = createTerrainElevationLayer({ ...options, layout: { visibility: 'none' } }, camera.view);
    layer.onAdd({ canvasSize: [width, height] });
    layer.onUpdate(0, state);
    expect(signals).toHaveLength(0);
    layer.setLayoutProperty('visibility', 'visible');
    layer.onUpdate(0, state);
    expect(signals).toHaveLength(1);
    layer.visible = false;
    expect(signals[0].aborted).toBe(true);
    layer.visible = true;
    layer.onUpdate(0, state);
    await settle();
    expect(signals).toHaveLength(2);
    expect(signals[1].aborted).toBe(false);
    // Keep the layer installed. A 2D frame has no use for relief and must
    // release the in-flight request until the next explicit perspective view.
    camera.values.set([116, 38, 10, 0, 0, 0, 0]);
    layer.onUpdate(0, camera.snapshot(width, height));
    expect(signals[1].aborted).toBe(true);
    expect(signals).toHaveLength(2);
    camera.values.set([116, 38, 10, 0, 0, 1, 1]);
    layer.onUpdate(0, camera.snapshot(width, height));
    expect(signals).toHaveLength(3);
    expect(signals[2].aborted).toBe(false);
    layer.onRemove();
    expect(signals[2].aborted).toBe(true);
  });

  it('uses geographic TMS on both sides of the date line, observes SSE and clips the far hemisphere', () => {
    const camera = new WorldCamera();
    camera.values.set([179.999, -31, 11, 25, 55, 1, 1]);
    const state = camera.snapshot(width, height);
    const base = computeUnifiedTerrainCover(state, camera.view, schedule);
    const fine = computeUnifiedTerrainCover(state, camera.view, { ...schedule, maxScreenSpaceError: 1 });
    const coarser = computeUnifiedTerrainCover(state, camera.view, { ...schedule, maxScreenSpaceError: 8 });
    expect(Math.max(...fine.map(t => t.z))).toBeGreaterThan(Math.max(...base.map(t => t.z)));
    expect(Math.max(...base.map(t => t.z))).toBeGreaterThan(Math.max(...coarser.map(t => t.z)));
    expect(fine.length).toBeLessThanOrEqual(128);
    for (const lon of [179.995, -179.995]) {
      expect(base.some(({ x, y, z }) => x === Math.floor((lon + 180) / 180 * 2 ** z)
        && y === Math.floor((90 - 31) / 180 * 2 ** z))).toBe(true);
    }
    // 均匀分到第 4 级，穿过球心的反面瓦片绝不能被选中。
    camera.values.set([0, 0, 4, 0, 0, 1, 1]);
    const globe = computeUnifiedTerrainCover(camera.snapshot(width, height), camera.view,
      { ...schedule, minZoom: 4, maxZoom: 4 });
    expect(globe.length).toBeGreaterThan(0);
    expect(globe.every(t => t.x > 8 && t.x < 24)).toBe(true);
    expect(computeUnifiedTerrainCover(state, camera.view, { ...schedule, minZoom: 16 })).toEqual([]);
    expect(computeUnifiedTerrainCover(state, camera.view, { ...schedule, viewportHeight: NaN })).toEqual([]);
    expect(computeUnifiedTerrainCover(state, camera.view, { ...schedule, maxElevation: Infinity })).toEqual([]);
    expect(computeUnifiedTerrainCover(state, camera.view, schedule, undefined, 0)).toEqual([]);
  });

  it('pins the nearest available ancestor of a missing TMS branch even when its siblings refine', async () => {
    // 5/52/23 覆盖北京。移除该地理块与所有后代，仅保留同一列两侧的可用分支。
    const available = Array.from({ length: 15 }, (_, z) => {
      const endX = 2 ** (z + 1) - 1, endY = 2 ** z - 1;
      if (z < 5) return [{ startX: 0, startY: 0, endX, endY }];
      const scale = 2 ** (z - 5);
      return [
        { startX: 0, startY: 0, endX: 52 * scale - 1, endY },
        { startX: 53 * scale, startY: 0, endX, endY },
        { startX: 52 * scale, startY: 0, endX: 53 * scale - 1, endY: 23 * scale - 1 },
        { startX: 52 * scale, startY: 24 * scale, endX: 53 * scale - 1, endY },
      ];
    });
    const { layer, load, state } = await fixture([116.3974, 39.9093, 10, 0, 65, 1, 1], { available });
    for (let batch = 0; batch < 50; batch++) {
      layer.onUpdate(0, state);
      await settle();
      if (layer.isLoaded) break;
    }
    expect(layer.isLoaded).toBe(true);
    expect(load).toHaveBeenCalledWith(4, 26, 11);
    expect(load.mock.calls.every(([z, x, y]) => layer.provider.isTileAvailable(z, x, y))).toBe(true);
    expect(layer.sampleElevation(...state.center)).toBeCloseTo(250);
    expect(new Set(load.mock.calls.map(args => args.join('/'))).size).toBe(load.mock.calls.length);
    layer.onRemove();
  });

  it('cancels running DEM fetches at zero opacity, restores on the same view and keeps cached meshes', async () => {
    const { layer, state, load, requestRender } = await fixture([100, 30, 9, 25, 50, 1, 1]);
    load.mockRestore();
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      const signal = init.signal!;
      signals.push(signal);
      return new Promise<Response>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    });
    layer.onUpdate(0, state);
    expect(signals).toHaveLength(6);
    layer.setPaintProperty('terrain-opacity', 0);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    await settle();
    expect(layer.getData()).toMatchObject({ loadingCount: 0, scheduledTiles: 0 });
    requestRender.mockClear();
    const resumed = vi.spyOn(layer.provider, 'loadTile').mockResolvedValue(plateau);
    layer.opacity = 1;
    await settle();
    expect(requestRender).toHaveBeenCalledTimes(1);
    layer.onUpdate(0, state);
    await settle();
    expect(resumed).toHaveBeenCalledTimes(6);
    layer.visible = false;
    expect(layer.sampleElevation(...state.center)).toBeNull();
    layer.visible = true;
    expect(layer.sampleElevation(...state.center)).toBeCloseTo(250);
    layer.onRemove();
  });

  it('accounts for elevated targetElevation in 3D horizon culling and shifted frustum bounds', () => {
    const camera = new WorldCamera();
    // 华山峰顶 4140 m（夸张后），近景 Z18、高倾角 88°，相机相对焦点高约 16 m、绝对海拔 4156 m。
    camera.values.set([110.08, 34.485, 18, 0, 88, 1, 1]);
    const shifted = camera.snapshot(width, height, 4140);
    // 绝对海拔 4156 m 的理论地平线约 230 km（约 2° 纬度），向北 1°（约 111 km）处的海平面瓦片必须可见。
    const elevatedCover = computeUnifiedTerrainCover(shifted, camera.view, {
      ...schedule,
      minElevation: 0,
      maxElevation: 4200,
    });
    const coversPoint = (tiles: readonly { z: number; x: number; y: number }[], lon: number, lat: number) =>
      tiles.some(t => t.x === Math.floor((lon + 180) / 180 * 2 ** t.z)
        && t.y === Math.floor((lat + 90) / 180 * 2 ** t.z));
    // 焦点与向北约 111 km 的远处平原都应在覆盖集内（旧实现把视点当成海拔 16 m，14 km 外即被错误剔除）。
    expect(coversPoint(elevatedCover, 110.08, 34.485)).toBe(true);
    expect(coversPoint(elevatedCover, 110.08, 35.485)).toBe(true);
    expect(elevatedCover.length).toBeLessThanOrEqual(128);
    // 聚焦处仍应细分到高精层级。
    const focusTile = elevatedCover.find(t =>
      t.x === Math.floor((110.08 + 180) / 180 * 2 ** t.z)
      && t.y === Math.floor((34.485 + 90) / 180 * 2 ** t.z));
    expect(focusTile?.z).toBeGreaterThanOrEqual(13);

    // 当 minElevation/maxElevation 省略时，仍须以 targetElevation 覆盖当前焦点山峰。
    const defaultRangeCover = computeUnifiedTerrainCover(shifted, camera.view, schedule);
    expect(coversPoint(defaultRangeCover, 110.08, 34.485)).toBe(true);

    // 低于海平面的死海盆地（targetElevation = -430 m）下，eye2 <= 1 不得产生 NaN 或漏选焦点。
    camera.values.set([35.5, 31.5, 19, 0, 80, 1, 1]);
    const basin = camera.snapshot(width, height, -430);
    const basinCover = computeUnifiedTerrainCover(basin, camera.view, {
      ...schedule,
      minElevation: -500,
      maxElevation: 200,
    });
    expect(coversPoint(basinCover, 35.5, 31.5)).toBe(true);
  });
});
