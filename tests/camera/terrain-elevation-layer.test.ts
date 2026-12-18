import { afterEach, describe, expect, it, vi } from 'vitest';
import { constrainCameraToTerrain, createCamera25D, unprojectTerrainPoint } from '../../src/packages/camera-25d/src/index.ts';
import { createTerrainElevationLayer } from '../../src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts';
import { QuantizedMeshSampler } from '../../src/packages/layer-cesium-terrain/src/quantized-mesh-sampler.ts';
import type { QuantizedMeshRaw } from '../../src/packages/layer-cesium-terrain/src/quantized-mesh-decoder.ts';

const { raw } = vi.hoisted(() => ({ raw: {
  header: { minimumHeight: 1000, maximumHeight: 1200 },
  vertexCount: 4,
  uArray: new Uint16Array([0, 32767, 0, 32767]),
  vArray: new Uint16Array([0, 0, 32767, 32767]),
  hArray: new Uint16Array([0, 16384, 16384, 32767]),
  triangleIndices: new Uint16Array([0, 1, 2, 1, 3, 2]),
} }));
vi.mock('../../src/packages/layer-cesium-terrain/src/quantized-mesh-decoder.ts', () => ({ decodeQuantizedMesh: () => raw }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const viewport = { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 };

/**
 * 固定冷启动的零高程相机，避免加载过程中视点移动影响覆盖率比较。
 * @param center 目标经纬度，度
 * @param zoom 地图缩放级别
 * @param pitch 俯仰角，度
 * @param bearing 方位角，度
 * @returns 对应地形裁剪范围的 2.5D 相机快照
 * @example const camera = coldView();
 */
function coldView(center: [number, number] = [116.3974, 39.9093], zoom = 10, pitch = 80, bearing = 0) {
  const camera = createCamera25D({ center, zoom, pitch: pitch * Math.PI / 180, bearing: bearing * Math.PI / 180 });
  return constrainCameraToTerrain(camera.update(0, viewport), viewport, () => 0, [-21600, 16200]);
}

/**
 * 只替换网络边界，保留正式的可用性判断、调度、三角形采样和资源释放。
 * @param metadata 可选的 layer.json 覆盖范围和层级约束
 * @returns 高程图层、请求及异步刷新记录
 * @example const { layer } = await coldTerrain();
 */
async function coldTerrain(metadata: Record<string, unknown> = {}) {
  vi.stubGlobal('fetch', async () => Response.json({ maxzoom: 14, scheme: 'tms', ...metadata }));
  const layer = createTerrainElevationLayer({ id: 'elevation', source: 'dem', url: 'https://terrain.invalid/', exaggeration: 1.8 });
  const requestRender = vi.fn();
  layer.onAdd({ canvasSize: [viewport.width, viewport.height], services: { requestRender } });
  await layer.provider.initialize();
  const load = vi.spyOn(layer.provider, 'loadTile').mockResolvedValue(plateau(1200));
  return { layer, load, requestRender };
}

/**
 * 生成水平量化网格，排除真实坡度或缺失三角形造成的高度跳变。
 * @param height 整个瓦片的真实高程，米
 * @returns 包括四条边的双三角形瓦片
 * @example const tile = plateau(1200);
 */
function plateau(height: number): QuantizedMeshRaw {
  return {
    ...raw,
    header: {
      minimumHeight: height, maximumHeight: height,
      centerX: 0, centerY: 0, centerZ: 0, boundingSphereCenter: [0, 0, 0],
      boundingSphereRadius: 1, horizonOcclusionPoint: [0, 0, 0],
    },
    westIndices: new Uint16Array([0, 2]), eastIndices: new Uint16Array([1, 3]),
    southIndices: new Uint16Array([0, 1]), northIndices: new Uint16Array([2, 3]),
    octNormals: null, waterMask: null, metadata: null,
  };
}

/**
 * 让同一批请求的 then、catch 和 finally 均有机会执行，暂不发起下一批。
 * @returns 当前任务完成后的定时器
 * @example await settleBatch();
 */
function settleBatch(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe('terrain ancestor coverage', () => {
  it('blends only the display surface while the neighbouring geographic tile uses an ancestor', async () => {
    const { layer, load } = await coldTerrain();
    const camera = coldView(undefined, 14, 75);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    let first: readonly [number, number] | undefined;
    let ready = false;
    load.mockImplementation(async (z, x, y) => {
      if (z < 14) { return plateau(400); }
      if (first && !ready) { throw new TypeError('neighbour delayed'); }
      first ??= [x, y];
      return plateau(1200);
    });
    for (let batch = 0; batch < 40; batch++) {
      layer.onUpdate(0, camera);
      await settleBatch();
    }
    expect(first).toBeDefined();
    const [x, y] = first!;
    const span = 180 / 2 ** 14, lon = (x + 0.5) * span - 180, edge = (y + 1) * span - 90;
    const near = edge - span / 256;
    expect(layer.sampleElevation(lon, near)).toBeCloseTo(1200);
    expect(layer.sampleElevation(lon, edge + span / 256)).toBeCloseTo(400);
    const display = layer.sampleElevation(lon, near, 'surface');
    expect(display).toBeGreaterThan(400);
    expect(display).toBeLessThan(405);
    expect(layer.sampleElevation(lon, edge - span / 2, 'surface')).toBeCloseTo(1200);
    // 同级邻居到达后整块恢复原始细节，不能永久磨平正常地形。
    ready = true;
    clock.mockReturnValue(5000);
    for (let batch = 0; batch < 40 && !layer.isLoaded; batch++) {
      layer.onUpdate(0, camera);
      await settleBatch();
    }
    expect(layer.sampleElevation(lon, edge + span / 256)).toBeCloseTo(1200);
    expect(layer.sampleElevation(lon, near, 'surface')).toBeCloseTo(1200);
    layer.onRemove();
  });

  it.each([
    { camera: coldView(), visible: 450 },
    { camera: coldView([113.7086, 32.542], 20.33, 77.9, 331.5), visible: 480 },
  ])('covers all $visible visible ground samples within one six-request batch', async ({ camera, visible }) => {
    const { layer, load, requestRender } = await coldTerrain();
    const availability = vi.spyOn(layer.provider, 'isTileAvailable');
    await settleBatch();
    requestRender.mockClear();
    layer.onUpdate(0, camera);
    await settleBatch();
    expect(load).toHaveBeenCalledTimes(6);
    expect(layer.sampleElevation(...camera.center)).toBe(1200);

    // 只计算射线真正击中地面的点，地平线以上不要求有地形数据。
    const heights: Array<number | null> = [];
    for (let y = 20; y < viewport.height; y += 40) {
      for (let x = 20; x < viewport.width; x += 40) {
        const point = unprojectTerrainPoint(camera, viewport.width, viewport.height, [x, y], () => 0);
        if (point) heights.push(layer.sampleElevation(...point));
      }
    }
    expect(heights).toHaveLength(visible);
    expect(new Set(heights)).toEqual(new Set([1200]));
    expect(requestRender).toHaveBeenCalled();
    expect(layer.isLoaded).toBe(false);

    // 数据到达会推进待加载队列，但同一相机和裁剪范围无需重做视锥。
    availability.mockClear();
    layer.onUpdate(0, camera);
    expect(load).toHaveBeenCalledTimes(12);
    expect(availability).not.toHaveBeenCalled();
    layer.onRemove();
    await settleBatch();
    expect(layer.getData()).toMatchObject({ loadingCount: 0, cachedTiles: 0 });
  });

  it.each([
    { pitch: 80, gap: 5, x: 52, y: 23, parent: [4, 26, 11] },
    { pitch: 70, gap: 10, x: 1686, y: 739, parent: [9, 843, 369] },
  ])('keeps the nearest available parent of missing branch $gap/$x/$y', async ({ pitch, gap, x, y, parent }) => {
    // 剔除一整支，保留其父级和相邻分支。第二种场景的最近父级比首批粗覆盖更细。
    const available = Array.from({ length: 15 }, (_, z) => {
      const endX = 2 ** (z + 1) - 1, endY = 2 ** z - 1, scale = 2 ** (z - gap);
      if (z < gap) return [{ startX: 0, startY: 0, endX, endY }];
      return [
        { startX: 0, startY: 0, endX: x * scale - 1, endY },
        { startX: (x + 1) * scale, startY: 0, endX, endY },
        { startX: x * scale, startY: 0, endX: (x + 1) * scale - 1, endY: y * scale - 1 },
        { startX: x * scale, startY: (y + 1) * scale, endX: (x + 1) * scale - 1, endY },
      ];
    });
    const { layer, load } = await coldTerrain({ available });
    const camera = coldView(undefined, 10, pitch);
    load.mockImplementation(async z => plateau(z === parent[0] ? 1200 : 300));
    for (let batch = 0; batch < 32; batch++) {
      layer.onUpdate(0, camera);
      await settleBatch();
      if (layer.isLoaded) break;
    }
    expect(layer.isLoaded).toBe(true);
    expect(load).toHaveBeenCalledWith(...parent);
    expect(layer.sampleElevation(...camera.center)).toBe(1200);
    expect(load.mock.calls.every(([z, x, y]) => layer.provider.isTileAvailable(z, x, y))).toBe(true);
    expect(new Set(load.mock.calls.map(args => args.join('/'))).size).toBe(load.mock.calls.length);
    layer.onRemove();
  });

  it('retries a failed ancestor after backoff and preserves genuine zero elevations', async () => {
    const { layer, load } = await coldTerrain({ minzoom: 1, maxzoom: 1, bounds: [90, 0, 180, 85] });
    const camera = coldView();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    load.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(plateau(0));
    layer.onUpdate(0, camera);
    await settleBatch();
    layer.onUpdate(0, camera);
    expect(load.mock.calls).toEqual([[1, 3, 1]]);
    expect(layer.isLoaded).toBe(false);
    expect(layer.sampleElevation(...camera.center)).toBeNull();

    // 同一视口不应永久跳过失败任务，也不能请求 minzoom 以下的全局根瓦片。
    clock.mockReturnValue(5000);
    layer.onUpdate(0, camera);
    await settleBatch();
    expect(load.mock.calls).toEqual([[1, 3, 1], [1, 3, 1]]);
    expect(layer.sampleElevation(...camera.center)).toBe(0);
    expect(layer.sampleElevation(20, 40)).toBeNull();
    expect(layer.isLoaded).toBe(true);
    layer.onRemove();
  });

  it('wakes a sleeping map after retry backoff and cancels the wakeup on removal', async () => {
    const { layer, load, requestRender } = await coldTerrain({ minzoom: 1, maxzoom: 1, bounds: [90, 0, 180, 85] });
    const camera = coldView();
    vi.useFakeTimers();
    try {
      load.mockRejectedValue(new TypeError('offline'));
      layer.onUpdate(0, camera);
      await vi.advanceTimersByTimeAsync(5);
      requestRender.mockClear();
      await vi.advanceTimersByTimeAsync(700);
      expect(requestRender).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300);
      expect(requestRender).toHaveBeenCalledTimes(1);
      layer.onUpdate(0, camera);
      await vi.advanceTimersByTimeAsync(5);
      expect(load).toHaveBeenCalledTimes(2);
      layer.onRemove();
      requestRender.mockClear();
      await vi.advanceTimersByTimeAsync(3000);
      expect(requestRender).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retires a failed preview once the static view has all required leaf tiles', async () => {
    const { layer, load } = await coldTerrain();
    const camera = coldView();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
    load.mockImplementation(async (z, x, y) => {
      if (z === 4 && x === 26 && y === 11) { throw new TypeError('missing preview'); }
      return plateau(1200);
    });
    for (let i = 0; i < 40; i++) {
      layer.onUpdate(0, camera);
      await settleBatch();
    }
    expect(load).toHaveBeenCalledWith(4, 26, 11);
    expect(layer.sampleElevation(...camera.center)).toBe(1200);
    expect(layer.isLoaded).toBe(true);
    load.mockClear();
    clock.mockReturnValue(5000);
    layer.onUpdate(0, camera);
    expect(load).not.toHaveBeenCalled();
    layer.onRemove();
  });

  it('discards superseded batches and stops requesting renders after removal', async () => {
    const { layer, load, requestRender } = await coldTerrain();
    const retain = vi.spyOn(layer.provider, 'retainRequests');
    const old = coldView(), next = coldView([-116, -20], 10, 45);
    layer.onUpdate(0, old);
    layer.onUpdate(0, next);
    expect(retain).toHaveBeenCalledTimes(2);
    expect(retain.mock.calls[1][0].has('4/26/11')).toBe(false);
    expect(load).toHaveBeenCalledTimes(6);
    await settleBatch();
    expect(layer.sampleElevation(...old.center)).toBeNull();

    // 新视口仍有任务，释放并发名额后再更新。卸载须阻止最后一批微任务发布。
    layer.onUpdate(0, next);
    expect(load.mock.calls.length).toBeGreaterThan(6);
    requestRender.mockClear();
    layer.onRemove();
    await settleBatch();
    expect(requestRender).not.toHaveBeenCalled();
    expect(layer.getData()).toMatchObject({ scheduledTiles: 0, loadingCount: 0, cachedTiles: 0 });
  });

  it('does not back off a tile after an A-to-B-to-A viewport cancellation', async () => {
    const { layer, load } = await coldTerrain();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
    const deferred = new Map<string, { reject: (error: Error) => void }>();
    load.mockImplementation((z, x, y) => new Promise((_resolve, reject) => {
      deferred.set(`${z}/${x}/${y}`, { reject });
    }));
    const first = coldView();
    const second = coldView([-116, -20], 10, 45);

    try {
      layer.onUpdate(0, first);
      expect(load).toHaveBeenCalledTimes(6);
      layer.onUpdate(0, second);
      // Returning before the first abort settles must not create a duplicate request.
      layer.onUpdate(0, first);
      expect(load).toHaveBeenCalledTimes(6);

      for (const request of deferred.values()) {
        request.reject(new Error('[TERRAIN_TILE_ABORTED]'));
      }
      await settleBatch();

      // The cancelled batch is not a network failure, so the same viewport can
      // refill immediately instead of waiting for RETRY_BASE_MS.
      layer.onUpdate(0, first);
      expect(load).toHaveBeenCalledTimes(12);
    } finally {
      clock.mockRestore();
      layer.onRemove();
    }
  });

  it('does not publish a stale same-key result when the same source is reattached immediately', async () => {
    const { layer, load } = await coldTerrain({ maxzoom: 0, bounds: [0, 0, 180, 85] });
    const camera = coldView();
    let resolveFirst!: (value: QuantizedMeshRaw) => void;
    let resolveSecond!: (value: QuantizedMeshRaw) => void;
    load.mockReset();
    load.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
    load.mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
    layer.onUpdate(0, camera);
    layer.onRemove();
    layer.onAdd({ canvasSize: [viewport.width, viewport.height] });
    layer.onUpdate(0, camera);
    await settleBatch();
    expect(layer.sampleElevation(...camera.center)).toBeNull();

    resolveFirst(plateau(1200));
    await settleBatch();
    expect(layer.sampleElevation(...camera.center)).toBeNull();
    resolveSecond(plateau(-25));
    await settleBatch();
    expect(layer.sampleElevation(...camera.center)).toBe(-25);
    expect(load.mock.calls).toEqual([[0, 1, 0], [0, 1, 0]]);
    layer.onRemove();
  });
});

describe('unified terrain elevation service', () => {
  it('interpolates triangle elevations without holes and rejects coordinates outside the tile', () => {
    const sampler = new QuantizedMeshSampler(raw as QuantizedMeshRaw);
    expect(sampler.sample(0, 0)).toBe(1000);
    expect(sampler.sample(1, 1)).toBe(1200);
    expect(sampler.sample(0.5, 0.5)).toBeCloseTo(1100, 2);
    expect(sampler.sample(1.1, 0.5)).toBeNull();
    for (let y = 0; y <= 32; y++) for (let x = 0; x <= 32; x++) { expect(sampler.sample(x / 32, y / 32)).not.toBeNull(); }
  });

  it('loads elevations without creating GPU geometry, requesting imagery, or drawing another map', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url);
      return url.endsWith('layer.json')
        ? new Response(JSON.stringify({ maxzoom: 14, tiles: ['{z}/{x}/{y}.terrain'] }))
        : new Response(new ArrayBuffer(0));
    }));
    const layer = createTerrainElevationLayer({ id: 'terrain', source: 'terrain', url: 'https://terrain.example/', exaggeration: 1.8 });
    const createRenderPipeline = vi.fn(), drawIndexed = vi.fn();
    layer.onAdd({ canvasSize: [1200, 800], gpuDevice: { createRenderPipeline } } as unknown as Parameters<typeof layer.onAdd>[0]);
    await layer.provider.initialize();
    const camera = createCamera25D({ center: [116, 40], zoom: 10, pitch: 0.7 }).update(0, { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 });
    for (let i = 0; i < 25; i++) {
      layer.onUpdate(1 / 60, camera);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(layer.sampleElevation(116, 40)).toBeGreaterThanOrEqual(1000);
    expect(layer.revision).toBeGreaterThan(0);
    expect(layer.exaggeration).toBe(1.8);
    layer.encode({ drawIndexed } as unknown as GPURenderPassEncoder, camera);
    expect(drawIndexed).not.toHaveBeenCalled();
    expect(createRenderPipeline).not.toHaveBeenCalled();
    expect(urls.every(url => url.endsWith('layer.json') || url.endsWith('.terrain'))).toBe(true);
    layer.setLayoutProperty('visibility', 'none');
    expect(layer.sampleElevation(116, 40)).toBeNull();
    layer.onRemove();
    expect(layer.getData()).toMatchObject({ cachedTiles: 0, cacheBytes: 0 });
  });
});
