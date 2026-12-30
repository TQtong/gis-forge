import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DualGridOptions } from '../../src/packages/core/src/algorithm/dual-grid.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';
import { handleWorkerMessage } from '../../src/packages/runtime/src/worker-entry.ts';
import type { WorkerTask } from '../../src/packages/runtime/src/worker-pool.ts';
import { UnifiedRaster, type UnifiedRasterOptions } from '../../src/packages/scene/src/unified-raster.ts';
import type { UnifiedStyle } from '../../src/packages/scene/src/unified-draw.ts';
import { UnifiedView } from '../../src/packages/view-morph/src/unified-view.ts';
import { Geographic } from '../../src/packages/core/src/geo/geographic-tiling-scheme.ts';
import { WebMercator } from '../../src/packages/core/src/geo/web-mercator-tiling-scheme.ts';
import { planarCover, unifiedCover } from '../../src/packages/scene/src/unified-planar-cover.ts';
import { UnifiedTerrain } from '../../src/packages/scene/src/unified-terrain.ts';

/** Use actual worker and projection code; observe the final GPU allocation/encoding boundary. */
const gpu = vi.hoisted(() => ({
  uploads: 0,
  releases: 0,
  draws: [] as string[],
  elevations: [] as number[],
  lastHarmonics: undefined as Float32Array | undefined,
}));
vi.mock('../../src/packages/scene/src/unified-draw.ts', () => ({
  UnifiedDraw: class {
    readonly url: string;
    readonly textureGroup = {} as GPUBindGroup;
    readonly imageryTexture: { width: number; height: number; url: string };
    constructor(_device: unknown, _services: unknown, vertices: Float32Array, _pipeline: unknown, image: { url: string; width?: number; height?: number }) {
      gpu.uploads++; gpu.elevations.push(vertices[10]);
      this.url = image.url;
      this.imageryTexture = { width: image.width ?? 256, height: image.height ?? 256, url: image.url };
    }
    encode(
      _pass?: unknown,
      _style?: unknown,
      _token?: unknown,
      _opacity?: unknown,
      _shadow?: unknown,
      _marker?: unknown,
      _cartography?: unknown,
      _relief?: unknown,
      _polarOnly?: unknown,
      polarHarmonics?: Float32Array,
    ): boolean {
      gpu.draws.push(this.url);
      if (polarHarmonics) gpu.lastHarmonics = new Float32Array(polarHarmonics);
      return true;
    }
    destroy(): void { gpu.releases++; }
  },
}));

const fixtures: UnifiedRaster[] = [];
afterEach(() => {
  for (const raster of fixtures.splice(0)) raster.destroy();
  gpu.uploads = gpu.releases = gpu.draws.length = gpu.elevations.length = 0;
  gpu.lastHarmonics = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Set up the scheduler against deterministic URL-bearing blobs.
 * @param overrides Any source parameter.
 * @returns Raster and asynchronous observation points.
 * @example await setup().raster.initialize()
 */
function setup(overrides: Partial<UnifiedRasterOptions> = {}) {
  const fetch = vi.fn(async (url: string) => new Response(url));
  const closed = vi.fn(), report = vi.fn(), dirty = vi.fn();
  const bitmap = vi.fn(async (blob: Blob) => ({ width: 256, height: 256, url: await blob.text(), close: closed }));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('createImageBitmap', bitmap);
  const requests: DualGridOptions[] = [];
  const submit = vi.fn(async (task: WorkerTask<{ operation: string; options: DualGridOptions }>) => {
    requests.push(task.input.options);
    const result = handleWorkerMessage({ id: task.id, type: task.type, payload: task.input });
    if (!result.ok) throw new TypeError(result.error);
    return { output: result.result };
  });
  const services = {
    uploader: { uploadFromTransferable: vi.fn((buffer: ArrayBuffer) => ({ buffer } as unknown)) },
    bufferPool: { release: vi.fn() },
  } as unknown as UnifiedRasterOptions['services'];
  const raster = new UnifiedRaster({
    device: {} as GPUDevice, services,
    workers: { submit } as unknown as UnifiedRasterOptions['workers'], pipeline: {} as GPURenderPipeline,
    url: '/earth/{z}/{x}/{y}.jpg', geographic: true, maxzoom: 2, tms: true, report, dirty, ...overrides,
  });
  fixtures.push(raster);
  const style: UnifiedStyle = { width: 500, height: 300, sun: new Float32Array(3), curvature: 0, perspective: 0,
    atmosphere: false, shadows: false, view: new UnifiedView() };
  const scissor = vi.fn();
  const draw = (lon = 0, lat = 0, zoom = 8, curve = 0): string[] => {
    style.curvature = curve;
    style.perspective = curve;
    style.view.update(lon, lat, zoom, 0, 0, curve, curve, style.width, style.height);
    raster.update(lon, lat, zoom, style);
    raster.updateTerrain(lon, lat, zoom, style);
    gpu.draws.length = 0;
    scissor.mockClear();
    raster.encode({ setScissorRect: scissor } as unknown as GPURenderPassEncoder, style, 1);
    return [...gpu.draws];
  };
  return { raster, fetch, bitmap, requests, closed, report, dirty, draw, style, services, submit, scissor };
}

describe('unified raster lifetime', () => {
  it('spends spare 2D slots on prefetch without changing zoom when a column appears', async () => {
    const { raster, style, draw, dirty } = setup({ geographic: false, tms: false, maxzoom: 10 });
    style.width = 1500;
    style.height = 1300;
    await raster.initialize();
    draw(0, 0, 6);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(dirty).toHaveBeenCalled();
    expect(raster.imageryLevel).toBe(7);
    draw(1, 0, 6);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(raster.imageryLevel).toBe(7);
    expect(draw(1, 0, 6).length).toBeLessThanOrEqual(64);
  });

  it.each([1, 2])('retains loaded detail and clips ancestors to the missing strip at DPR %i', async ratio => {
    const { raster, style, draw, bitmap, dirty, scissor } = setup({ geographic: false, tms: false, maxzoom: 10 });
    style.width = 800;
    style.height = 500;
    // 在高 DPI 场景从日期线起步，向东平移会切换到西经的规范列。
    style.viewport = { width: 800, height: 500, pixelRatio: ratio, physicalWidth: 800 * ratio, physicalHeight: 500 * ratio };
    const lon = ratio === 1 ? 0 : 180;
    await raster.initialize();
    draw(lon, 0, 6);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(dirty).toHaveBeenCalled();
    const initial = draw(lon, 0, 6);
    const gate = Promise.withResolvers<void>();
    const decode = bitmap.getMockImplementation()!;
    bitmap.mockImplementation(async blob => { await gate.promise; return decode(blob); });
    // z6 的世界宽 32768 px，z7 列宽 256 px。初始缓存从中心向东延伸 768 px。
    const pan = (pixels: number) => draw((lon + pixels * 360 / 32768 + 540) % 360 - 180, 0, 6);
    try {
      const prefetch = pan(114);
      expect(prefetch.length).toBeGreaterThan(0);
      expect(prefetch.every(key => initial.includes(key))).toBe(true);
      expect(scissor).not.toHaveBeenCalled();
      // 先越过整个缓存范围再折返，之前的可见列仍能直接复用。
      expect(pan(1800).some(key => key.startsWith('/earth/1/'))).toBe(true);
      expect(pan(114)).toEqual(prefetch);
      expect(scissor).not.toHaveBeenCalled();
      const shifted = pan(500);
      expect(shifted.some(key => key.startsWith('/earth/7/'))).toBe(true);
      expect(shifted.some(key => key.startsWith('/earth/1/'))).toBe(true);
      expect(scissor.mock.calls).toContainEqual([668 * ratio, 0, 132 * ratio, 250 * ratio]);
      expect(scissor.mock.calls).toContainEqual([668 * ratio, 250 * ratio, 132 * ratio, 250 * ratio]);
      expect(scissor).toHaveBeenLastCalledWith(0, 0, 800 * ratio, 500 * ratio);
      pan(-500);
      expect(scissor.mock.calls).toContainEqual([0, 0, 132 * ratio, 250 * ratio]);
      expect(scissor).toHaveBeenLastCalledWith(0, 0, 800 * ratio, 500 * ratio);
      expect(pan(0)).toEqual(initial);
      expect(scissor).not.toHaveBeenCalled();
      pan(500);
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(pan(500).every(key => key.startsWith('/earth/7/'))).toBe(true);
    expect(scissor).not.toHaveBeenCalled();
  });

  it('aligns the fallback edge with rasterized detail at fractional DPR', async () => {
    const { raster, style, draw, scissor, dirty } = setup({ geographic: false, tms: false, maxzoom: 10 });
    style.width = 801;
    style.height = 500;
    style.viewport = { width: 801, height: 500, pixelRatio: 1.25, physicalWidth: 1001, physicalHeight: 625 };
    await raster.initialize();
    draw(116.3974, 0, 6);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(dirty).toHaveBeenCalled();
    draw(116.3974 + 470 * 360 / 32768, 0, 6);
    // WebGPU 回读确认最后一个细图像素为 748，749 必须落入祖先裁剪区。
    expect(scissor.mock.calls).toContainEqual([749, 0, 252, 312]);
    expect(scissor.mock.calls).toContainEqual([749, 312, 252, 313]);
  });

  it('keeps clear neighbours on decode failure and stops filling strips outside 2D', async () => {
    const { raster, bitmap, style, dirty, report, scissor, draw } = setup({ maxzoom: 10 });
    style.width = 800;
    style.height = 500;
    await raster.initialize();
    draw(0, 0, 6);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(dirty).toHaveBeenCalled();
    bitmap.mockRejectedValue(new TypeError('Image format error'));
    draw(5, 0, 6);
    await vi.waitFor(() => expect(report).toHaveBeenCalled());
    const partial = draw(5, 0, 6);
    expect(partial.some(key => key.startsWith('/earth/6/'))).toBe(true);
    expect(partial.some(key => key.startsWith('/earth/1/'))).toBe(true);
    expect(scissor).toHaveBeenCalled();
    draw(5, 0, 6, 1);
    expect(scissor).not.toHaveBeenCalled();
    raster.destroy();
    expect(raster.pendingTiles).toBe(0);
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('loads every canonical column exactly once when a 2D viewport spans multiple worlds', async () => {
    const { raster, style, draw, fetch, dirty } = setup({ geographic: false, tms: false, maxzoom: 10 });
    await raster.initialize();
    style.width = 4096;
    // 在 z2 视口中左右边缘的经度与中心相同，仍然需要 z3 全部 8 列。
    draw(179, 0, 2);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(dirty).toHaveBeenCalled();
    const tiles = draw(179, 0, 2);
    expect(tiles).toHaveLength(32);
    expect(new Set(tiles.map(url => url.split('/')[3]))).toEqual(new Set('01234567'));
    expect(draw(-179, 0, 2)).toEqual(tiles);
    expect(fetch).toHaveBeenCalledTimes(4 + tiles.length);
    expect(gpu.uploads).toBe(4 + tiles.length);
  });

  it('keeps a missing near row from creating a cliff while ignoring offscreen neighbours', async () => {
    const { raster, style, requests } = setup({ geographic: false, maxzoom: 2 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    // At 80° the lower edge looks through a different TMS row from the target.
    const boundary = 40.4296875;
    let nearReady = false;
    const terrain = {
      revision: 1, elevationRange: [0, 1000] as const, exaggeration: 1, isLoaded: false,
      lightDirection: [0, 0, 1] as const, hillshade: 0,
      pendingAt: (lon: number, lat: number) => lat < boundary && (!nearReady || lon > 116.1),
      sampleElevation: (_lon: number, lat: number) => lat >= boundary || nearReady ? 490 : null,
    };
    style.terrain = terrain;
    style.width = 1400; style.height = 900; style.perspective = 1;
    style.view.update(115.96, 40.46, 13, 0, 80, 1, 0, style.width, style.height);
    await raster.initialize();
    expect(style.view.unproject(700, 900)![1]).toBeLessThan(boundary);
    raster.updateTerrain(115.96, 40.46, 13, style);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(requests.some(t => t.heights)).toBe(false);
    nearReady = true;
    terrain.revision++;
    raster.updateTerrain(115.96, 40.46, 13, style);
    await vi.waitFor(() => expect(raster.terrainTileCount).toBeGreaterThan(0), { timeout: 3000 });
    // Preloading establishes a usable texture set without covering the active basemap.
    raster.encode({} as GPURenderPassEncoder, style, 1, true);
    expect(raster.hasTerrainImagery).toBe(true);
    expect(raster.visibleTiles).toBe(0);
    expect(gpu.draws).toHaveLength(0);
    raster.encode({} as GPURenderPassEncoder, style, 1);
    expect(gpu.draws).toHaveLength(raster.terrainTileCount);
    expect(terrain.pendingAt(116.2, 40.40)).toBe(true);
    expect(requests.filter(t => t.heights).every(t => t.heights!.every(h => h === 490))).toBe(true);
  });

  it('cancels a slow mesh generation when successive one-column pans leave its actual footprint', async () => {
    const { services, submit, dirty, report } = setup();
    const workers = { submit } as unknown as UnifiedRasterOptions['workers'];
    const relief = new UnifiedTerrain(services, workers, false, dirty, report);
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const slow = Promise.withResolvers<void>();
    const worker = submit.getMockImplementation()!;
    submit.mockImplementationOnce(async task => {
      await slow.promise;
      return worker(task);
    });
    const terrain = {
      revision: 0, elevationRange: [0, 1000] as const, exaggeration: 1,
      lightDirection: [0, 0, 1] as const, hillshade: 0, sampleElevation: () => 600,
    };
    /** Request three columns focused on the middle one. @param x Left column. @example pan(100) */
    function pan(x: number): void {
      const tiles = [x, x + 1, x + 2].map(column => ({ x: column, y: 1536, z: 12 }));
      relief.update(terrain, tiles, true, tiles[1]);
    }
    try {
      pan(100);
      await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
      const signal = submit.mock.calls[0][0].abortSignal!;
      pan(99);
      expect(signal.aborted).toBe(false);
      for (let x = 100; x <= 105; x++) pan(x);
      expect(signal.aborted).toBe(true);
      slow.resolve();
      await vi.waitFor(() => expect(relief.patches.map(p => p.tile.x)).toEqual([105, 106, 107]));
      expect(report).not.toHaveBeenCalled();
    } finally {
      slow.resolve();
      relief.destroy();
    }
  });

  it('keeps pending DEMs off the plane and publishes one consistent surface during streaming', async () => {
    const { raster, style, requests } = setup({ geographic: false, maxzoom: 2 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    let height: number | null = null;
    const terrain = {
      revision: 0, elevationRange: [0, 1000] as const, exaggeration: 1,
      lightDirection: [0, 0, 1] as const, hillshade: 0, isLoaded: false,
      sampleElevation: () => height,
      captureSurface() {
        const captured = height;
        // A later network response arrives while the snapshot is in use.
        const revision = this.revision++;
        return { ...this, revision, sampleElevation: () => captured };
      },
    };
    style.terrain = terrain;
    style.perspective = 1;
    await raster.initialize();
    /** Observe actual encoded patches. @param lon Target degrees. @returns Draw count. @example frame(110) */
    function frame(lon: number): number {
      style.view.update(lon, 34, 11, 0, 35, 1, 0, style.width, style.height);
      raster.updateTerrain(lon, 34, 11, style);
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return raster.visibleTiles;
    }
    expect(frame(110)).toBe(0);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(frame(110)).toBe(0);
    expect(requests.some(t => t.heights)).toBe(false);
    height = 780;
    terrain.revision++;
    frame(110);
    await vi.waitFor(() => expect(raster.terrainTileCount).toBeGreaterThan(0), { timeout: 3000 });
    expect(requests.filter(t => t.heights).every(t => t.heights!.every(v => v === 780))).toBe(true);
    height = null;
    const count = requests.length;
    expect(frame(112)).toBeGreaterThan(0);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(requests).toHaveLength(count);
    // A real sea-level sample must not be treated as a missing tile.
    height = 0;
    frame(112);
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(count));
    expect(requests.at(-1)?.heights?.[0]).toBe(0);
  });

  it('keeps near imagery and joins coarse terrain edges when the top ray sees sky', async () => {
    const { raster, style, requests } = setup({ geographic: false, tms: false, maxzoom: 18 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    style.terrain = {
      revision: 1, elevationRange: [-12000, 9000], exaggeration: 1.8,
      lightDirection: [0, 0, 1], hillshade: 0,
      sampleElevation: (lon, lat) => 500 + 50 * Math.cos(100 * lon) * Math.cos(200 * lat),
    };
    style.width = 1400;
    style.height = 900;
    style.perspective = 1;
    await raster.initialize();
    style.view.update(115.96, 40.46, 13, 0, 80, 1, 0, 1400, 900);
    expect(style.view.unproject(700, 0)).toBeNull();
    raster.updateTerrain(115.96, 40.46, 13, style);
    await vi.waitFor(() => {
      // A bitmap arrival requests a new frame before staging can begin.
      raster.updateTerrain(115.96, 40.46, 13, style);
      expect(raster.terrainTileCount).toBeGreaterThan(0);
      expect(raster.pendingTiles).toBe(0);
    }, { timeout: 5000 });
    raster.encode({} as GPURenderPassEncoder, style, 1);
    const grids = requests.filter(t => t.heights);
    expect(grids.length).toBeLessThanOrEqual(64);
    expect(gpu.draws.length).toBe(grids.length);
    const center = grids.findIndex(t => t.x === Math.floor(WebMercator.lngX(115.96, t.z))
      && t.y === Math.floor(WebMercator.latY(40.46, t.z)));
    expect(center).toBeGreaterThanOrEqual(0);
    expect(grids[center].z).toBeGreaterThanOrEqual(12);
    expect(gpu.draws[center]).toBe(`/earth/${grids[center].z}/${grids[center].x}/${grids[center].y}.jpg`);
    // Compare the actual uploaded odd nodes against the adjacent coarse line.
    let checked = 0;
    for (const t of grids) {
      const n = t.segments;
      const right = grids.find(a => a.z === t.z - 1 && a.segments === n &&
        a.x * 2 === t.x + 1 && a.y === Math.floor(t.y / 2));
      if (!right) continue;
      const stride = n + 3;
      for (let row = 1; row < n; row += 2) {
        const k = (1 + (t.y % 2 * n + row - 1) / 2) * stride + 1;
        const midpoint = (right.heights![k] + right.heights![k + stride]) / 2;
        expect(t.heights![(row + 1) * stride + n + 1]).toBeCloseTo(midpoint, 3);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it.each([0, 80, 195])('covers ground rays exactly once across the date line at bearing %i', bearing => {
    const { style } = setup();
    style.width = 2200;
    style.height = 1200;
    style.perspective = 1;
    style.view.update(179.998, 41, 13, bearing, 85, 1, 0, style.width, style.height);
    const tiles = planarCover(style, WebMercator, 1, 14, 64);
    expect(tiles.length).toBeLessThanOrEqual(64);
    let hits = 0;
    for (let y = 0; y <= style.height; y += 50) for (let x = 0; x <= style.width; x += 100) {
      const point = style.view.unproject(x, y);
      if (!point) continue;
      const covering = tiles.filter(t => t.x === Math.floor(WebMercator.lngX(point[0], t.z)) &&
        t.y === Math.floor(WebMercator.latY(point[1], t.z)));
      expect(covering, String(point)).toHaveLength(1);
      hits++;
    }
    expect(hits).toBeGreaterThan(200);
  });

  it('keeps the previous relief over the newly exposed ground during a one-screen pan', () => {
    const { style } = setup();
    style.width = 1400; style.height = 900; style.perspective = 1;
    style.terrain = {
      revision: 1, elevationRange: [-12000, 9000], exaggeration: 1.8,
      lightDirection: [0, 0, 1], hillshade: 0, sampleElevation: () => 490,
    };
    style.view.update(115.96, 40.46, 13, 0, 80, 1, 0, style.width, style.height);
    const previous = planarCover(style, WebMercator, 1, 14, 64);
    expect(previous.length).toBeLessThanOrEqual(64);
    for (const lon of [115.84, 116.08]) {
      style.view.update(lon, 40.46, 13, 0, 80, 1, 0, style.width, style.height);
      for (let y = 0; y <= style.height; y += 50) for (let x = 0; x <= style.width; x += 100) {
        const point = style.view.unproject(x, y);
        if (!point) continue;
        const cover = previous.filter(t => t.x === Math.floor(WebMercator.lngX(point[0], t.z)) &&
          t.y === Math.floor(WebMercator.latY(point[1], t.z)));
        expect(cover, String(point)).toHaveLength(1);
      }
    }
  });

  it('retains sharp overlapping imagery and upgrades one late texture without rebuilding terrain', async () => {
    const { raster, bitmap, style, requests } = setup({ geographic: false, tms: false, maxzoom: 18 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    style.terrain = {
      revision: 1, elevationRange: [0, 2000], exaggeration: 1,
      lightDirection: [0, 0, 1], hillshade: 0, sampleElevation: (lon, lat) => lon + lat,
    };
    style.width = 980;
    style.height = 668;
    style.perspective = 1;
    await raster.initialize();
    /** Run the same two update steps as UnifiedLayer. @param lon Centre longitude. @returns Encoded URLs. @example render(110.08) */
    function render(lon: number): string[] {
      style.view.update(lon, 34.485, 12, 0, 45, 1, 0, 980, 668);
      raster.update(lon, 34.485, 12, style);
      raster.updateTerrain(lon, 34.485, 12, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return [...gpu.draws];
    }
    const overlap = '/earth/13/6600/3259.jpg';
    const late = '/earth/13/6604/3259.jpg';
    await vi.waitFor(() => expect(render(110.08)).toContain(overlap), { timeout: 3000 });
    const gate = Promise.withResolvers<void>();
    bitmap.mockImplementation(async blob => {
      const url = await blob.text();
      if (url === late) await gate.promise;
      return { width: 256, height: 256, url, close: vi.fn() };
    });
    try {
      await vi.waitFor(() => {
        const images = render(110.17);
        expect(raster.pendingTiles).toBe(1);
        expect(images).toHaveLength(63);
        expect(images.filter(url => url.startsWith('/earth/13/'))).toHaveLength(39);
        expect(images).toContain(overlap);
        expect(images).not.toContain(late);
      }, { timeout: 2000 });
    } finally { gate.resolve(); }
    const grids = requests.filter(r => r.heights).length;
    await vi.waitFor(() => expect(render(110.17)).toContain(late));
    expect(requests.filter(r => r.heights)).toHaveLength(grids);
    expect(raster.focalTerrainReady).toBe(true);
    // Re-enabling after a distant offline pan must not hand off to the old meshes.
    raster.suspend();
    style.view.update(120.08, 34.485, 12, 0, 45, 1, 0, 980, 668);
    raster.updateTerrain(120.08, 34.485, 12, style);
    raster.encode({} as GPURenderPassEncoder, style, 1, true);
    expect(raster.pendingTiles).toBeGreaterThan(0);
    expect(raster.hasTerrainImagery).toBe(true);
    expect(raster.focalTerrainReady).toBe(false);
    expect(raster.visibleTiles).toBe(0);
    await vi.waitFor(() => {
      render(120.08);
      expect(raster.focalTerrainReady).toBe(true);
    }, { timeout: 3000 });
  });

  it('shares one complete TMS matrix through a pole, the date line and all projection endpoints', async () => {
    const { raster, fetch, requests, draw, closed } = setup();
    await Promise.all([raster.initialize(), raster.initialize()]);
    expect(new Set(fetch.mock.calls.map(([url]) => url)).size).toBe(32);
    const expected = draw(179.5, 89, 1.5, 1);
    expect(expected).toHaveLength(32);
    expect(expected[0]).toBe('/earth/2/0/3.jpg');
    expect(expected.at(-1)).toBe('/earth/2/7/0.jpg');
    expect(requests[0]).toMatchObject({ x: 0, y: 0, z: 2, geographic: true });
    expect(draw(-179.5, -88, 1.5, 0.4)).toEqual(expected);
    expect(draw(121.495, 31.24, 15.5, 0)).toEqual(expected);
    expect(fetch).toHaveBeenCalledTimes(32);
    expect(closed).toHaveBeenCalledTimes(32);
    raster.destroy(); raster.destroy();
    expect(gpu.releases).toBe(32);
    expect(draw()).toEqual([]);
  });

  it('renders arrived 2D detail tiles progressively with scissored fallback for pending tiles, then draws only the replacement set', async () => {
    const { raster, bitmap, dirty, draw, fetch, scissor } = setup({ geographic: false, tms: false, maxzoom: 10 });
    await raster.initialize();
    const gate = Promise.withResolvers<void>();
    bitmap.mockImplementationOnce(async blob => {
      await gate.promise;
      return { width: 256, height: 256, url: await blob.text(), close: vi.fn() };
    });
    const parents = draw(179.99, 0);
    expect(parents).toHaveLength(4);
    expect(scissor).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(gpu.uploads).toBeGreaterThan(5));
    // 已到达的 2D 屏内细节块立即清晰上屏，仅对仍在解码的 1 块通过亚像素裁剪绘制其祖先回退。
    const progressive = draw(179.99, 0);
    expect(progressive.some(url => url.startsWith('/earth/9/'))).toBe(true);
    expect(progressive.some(url => url.startsWith('/earth/1/'))).toBe(true);
    expect(scissor).toHaveBeenCalled();
    gate.resolve();
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    expect(dirty).toHaveBeenCalled();
    const children = draw(179.99, 0);
    expect(scissor).not.toHaveBeenCalled();
    expect(children.every(url => url.startsWith('/earth/9/'))).toBe(true);
    expect(children.some(url => url.includes('/9/511/'))).toBe(true);
    expect(children.some(url => url.includes('/9/0/'))).toBe(true);
    const count = fetch.mock.calls.length;
    expect(draw(0, 0, 0)).toEqual(parents);
    expect(draw(179.99, 0)).toEqual(children);
    expect(fetch).toHaveBeenCalledTimes(count);
    // A new close-up can reuse its complete previously visible ancestor set
    // rather than falling all the way back to a world-resolution bitmap.
    const previous = draw(179.99, 0, 9);
    expect(previous.length).toBeGreaterThan(0);
    expect(previous.every(url => children.includes(url))).toBe(true);
    expect(scissor).not.toHaveBeenCalled();
  });

  it('does not draw imagery on a flat plane while unified terrain is staging', async () => {
    const { raster, draw, style } = setup({ geographic: false, tms: false, maxzoom: 2 });
    const terrain = {
      revision: 0, elevationRange: [0, 1000] as const, exaggeration: 1,
      lightDirection: [0, 0, 1] as const, hillshade: 0,
      sampleElevation: () => 80,
    };
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    style.terrain = terrain;
    await raster.initialize();
    expect(draw(0, 0, 1, 1)).toEqual([]);
    await vi.waitFor(() => expect(draw(0, 0, 1, 1).length).toBeGreaterThan(0), { timeout: 2000 });
  });

  it('rejects failed elevation refresh atomically, and refreshes from encoded imagery without another request', async () => {
    let height = 15;
    const { raster, draw, fetch } = setup({ maxzoom: 0, sample: () => height });
    await raster.initialize();
    const before = draw();
    expect(gpu.elevations).toEqual([15, 15]);
    height = NaN;
    await expect(raster.invalidateTerrain()).rejects.toThrow();
    expect(draw()).toEqual(before);
    expect(gpu.releases).toBe(0);
    height = -3;
    await raster.invalidateTerrain();
    expect(gpu.elevations).toEqual([15, 15, -3, -3]);
    expect(gpu.releases).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(draw()).toEqual(before);
  });

  it('discards a bitmap delivered after removal and never publishes a stale ready event', async () => {
    const { bitmap, raster, closed, dirty } = setup({ maxzoom: 0, geographic: false });
    const gate = Promise.withResolvers<void>();
    bitmap.mockImplementationOnce(async blob => {
      await gate.promise;
      return { width: 256, height: 256, url: await blob.text(), close: closed };
    });
    const promise = raster.initialize();
    await vi.waitFor(() => expect(bitmap).toHaveBeenCalled());
    raster.destroy();
    gate.resolve();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    await expect(raster.initialize()).rejects.toMatchObject({ name: 'AbortError' });
    expect(gpu.uploads).toBe(0);
    expect(closed).toHaveBeenCalledOnce();
    expect(dirty).not.toHaveBeenCalled();
  });

  it('keeps parent areas visible on decode failure without blocking healthy 2D neighbours and cancels pending retries on removal', async () => {
    const { bitmap, raster, draw, report, scissor } = setup({ layerId: 'online', maxzoom: 8, geographic: false, tms: false });
    await raster.initialize();
    bitmap.mockRejectedValueOnce(new TypeError('Image format error'));
    const parents = draw();
    expect(parents).toHaveLength(4);
    await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
    expect(report.mock.calls[0][0]).toMatchObject({ code: 'DATA_TILE_LOAD' });
    expect(report.mock.calls[0][0].context).toMatchObject({ layerId: 'online', stage: 'decode' });
    // 健康邻块保持渐进清晰渲染，仅失败块所在区域通过亚像素裁剪由其父瓦片填补，零空洞。
    await vi.waitFor(() => {
      const partial = draw();
      expect(partial.some(url => url.startsWith('/earth/8/'))).toBe(true);
      expect(partial.some(url => parents.includes(url))).toBe(true);
    });
    expect(scissor).toHaveBeenCalled();
    raster.destroy();
    expect(raster.pendingTiles).toBe(0);
    expect(gpu.releases).toEqual(gpu.uploads);
  });

  it('samples published relief triangles accurately across diagonals, antimeridian, and source transitions', async () => {
    const { raster, draw, style, requests } = setup({ geographic: false, tms: false, maxzoom: 4 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    let sourceHeight: (lon: number, lat: number) => number | null = (lon, lat) => {
      // Saddle function: differs cleanly across the NW-SE diagonal of each grid cell.
      const x = lon * 0.5, y = lat * 0.5;
      return 600 + x * y * 4;
    };
    const terrain = {
      revision: 0,
      elevationRange: [0, 3000] as const,
      exaggeration: 1.5,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0.3,
      sampleElevation: (lon: number, lat: number) => sourceHeight(lon, lat),
    };
    style.terrain = terrain;
    await raster.initialize();
    expect(raster.querySurfaceElevation(0, 0)).toBeNull();
    const render25D = (lon: number, lat: number, zoom: number): string[] => {
      style.curvature = 0;
      style.perspective = 1;
      style.view.update(lon, lat, zoom, 0, 45, 1, 0, style.width, style.height);
      raster.update(lon, lat, zoom, style);
      raster.updateTerrain(lon, lat, zoom, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return [...gpu.draws];
    };
    await vi.waitFor(() => {
      render25D(10, 20, 4);
      expect(raster.terrainTileCount).toBeGreaterThan(0);
    }, { timeout: 2000 });

    // Query at grid cell interior points on both sides of the NW-SE diagonal of the published focal tile.
    const focalJob = requests.find(r => r.heights &&
      r.x === Math.floor(WebMercator.lngX(10, r.z)) &&
      r.y === Math.floor(WebMercator.latY(20, r.z)))!;
    expect(focalJob).toBeDefined();
    const { z, x, y, segments } = focalJob;
    const col = 10, row = 10;
    const nwLon = WebMercator.xLng(x + col / segments, z);
    const neLon = WebMercator.xLng(x + (col + 1) / segments, z);
    const nwLat = WebMercator.yLat(y + row / segments, z);
    const swLat = WebMercator.yLat(y + (row + 1) / segments, z);
    const hNW = Math.fround(sourceHeight(nwLon, nwLat)! * 1.5);
    const hNE = Math.fround(sourceHeight(neLon, nwLat)! * 1.5);
    const hSW = Math.fround(sourceHeight(nwLon, swLat)! * 1.5);
    const hSE = Math.fround(sourceHeight(neLon, swLat)! * 1.5);

    // Lower-left triangle (fv = 0.75 >= fu = 0.25): hNW + (hSW - hNW) * fv + (hSE - hSW) * fu.
    const lowLon = WebMercator.xLng(x + (col + 0.25) / segments, z);
    const lowLat = WebMercator.yLat(y + (row + 0.75) / segments, z);
    expect(raster.querySurfaceElevation(lowLon, lowLat)).toBeCloseTo(
      hNW + (hSW - hNW) * 0.75 + (hSE - hSW) * 0.25,
      4,
    );
    // Upper-right triangle (fu = 0.75 > fv = 0.25): hNW + (hNE - hNW) * fu + (hSE - hNE) * fv.
    const highLon = WebMercator.xLng(x + (col + 0.75) / segments, z);
    const highLat = WebMercator.yLat(y + (row + 0.25) / segments, z);
    expect(raster.querySurfaceElevation(highLon, highLat)).toBeCloseTo(
      hNW + (hNE - hNW) * 0.75 + (hSE - hNE) * 0.25,
      4,
    );
    // Wrapped equivalent longitudes sample the exact same rendered triangle.
    expect(raster.querySurfaceElevation(lowLon + 360, lowLat)).toBeCloseTo(
      raster.querySurfaceElevation(lowLon, lowLat)!,
      5,
    );
    expect(raster.querySurfaceElevation(lowLon - 360, lowLat)).toBeCloseTo(
      raster.querySurfaceElevation(lowLon, lowLat)!,
      5,
    );

    // While live source returns null before a rebuild finishes, rendered query retains GPU mesh height.
    const rendered = raster.querySurfaceElevation(lowLon, lowLat)!;
    sourceHeight = () => null;
    expect(raster.querySurfaceElevation(lowLon, lowLat)).toBeCloseTo(rendered, 5);

    // Invalid coordinates and post-destroy queries return null safely.
    expect(raster.querySurfaceElevation(NaN, 20)).toBeNull();
    expect(raster.querySurfaceElevation(10, Infinity)).toBeNull();
    expect(raster.querySurfaceElevation(10, 89)).toBeNull();
    expect(raster.querySurfaceElevation(10, -95)).toBeNull();
    raster.destroy();
    expect(raster.querySurfaceElevation(lowLon, lowLat)).toBeNull();
    void draw;
  });

  it('aligns rendered surface height queries across coarse/fine boundaries and geographic rows', async () => {
    const { services, submit, report, dirty } = setup();
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const relief = new UnifiedTerrain(services, { submit } as unknown as UnifiedRasterOptions['workers'], true, dirty, report);
    const source = {
      revision: 0,
      elevationRange: [0, 2000] as const,
      exaggeration: 1,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0.3,
      sampleElevation: (lon: number, lat: number) => 500 + Math.abs(lon) * 2 + lat * 3,
    };
    const tiles = [{ z: 2, x: 4, y: 1 }, { z: 3, x: 10, y: 2 }, { z: 3, x: 10, y: 3 }];
    relief.update(source, tiles, true, tiles[0]);
    await vi.waitFor(() => expect(relief.patches).toHaveLength(3), { timeout: 2000 });
    // Shared meridian between z=2,x=4 (east edge 45°) and z=3,x=10 (west edge 45°).
    const westSide = relief.sampleElevation(45 - 1e-7, 22.5);
    const eastSide = relief.sampleElevation(45 + 1e-7, 22.5);
    expect(westSide).not.toBeNull();
    expect(eastSide).not.toBeNull();
    expect(westSide!).toBeCloseTo(eastSide!, 2);
    // Geographic polar-only raster reports null for relief queries.
    const { raster } = setup({ geographic: true, maxzoom: 2 });
    await raster.initialize();
    raster.setPolarOnly(true);
    expect(raster.querySurfaceElevation(45, 22.5)).toBeNull();
    relief.destroy();
    expect(relief.sampleElevation(45, 22.5)).toBeNull();
  });

  it('keeps fine 3D curved foreground terrain and imagery at high pitch when sky enters the viewport', async () => {
    const { raster, style, requests } = setup({ geographic: false, tms: false, maxzoom: 19 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    style.terrain = {
      revision: 1,
      elevationRange: [-12000, 9000],
      exaggeration: 1.8,
      lightDirection: [-0.5, -0.7, 1],
      hillshade: 0.3,
      sampleElevation: (lon, lat) => 2200 + 80 * Math.cos(120 * lon) * Math.cos(120 * lat),
    };
    style.targetElevation = 4140;
    style.width = 1400;
    style.height = 900;
    style.perspective = 1;
    style.curvature = 1;
    await raster.initialize();
    // 华山峰顶 3D 高倾角：顶边射线进入天空，旧实现会坍缩回全球 z=3（64 块 5000 km 瓦片）。
    style.view.update(110.08, 34.485, 17.1, 90, 88, 1, 1, 1400, 900);
    expect(style.view.unproject(700, 0)).toBeNull();
    raster.updateTerrain(110.08, 34.485, 17.1, style);
    await vi.waitFor(() => {
      raster.updateTerrain(110.08, 34.485, 17.1, style);
      expect(raster.terrainTileCount).toBeGreaterThan(0);
      expect(raster.pendingTiles).toBe(0);
    }, { timeout: 5000 });
    raster.encode({} as GPURenderPassEncoder, style, 1);
    const grids = requests.filter(t => t.heights);
    expect(grids.length).toBeGreaterThan(0);
    expect(grids.length).toBeLessThanOrEqual(64);
    expect(gpu.draws.length).toBe(grids.length);
    const focusIdx = grids.findIndex(t =>
      t.x === Math.floor(WebMercator.lngX(110.08, t.z)) &&
      t.y === Math.floor(WebMercator.latY(34.485, t.z)));
    expect(focusIdx).toBeGreaterThanOrEqual(0);
    // 焦点必须保持高精层级而非退化到 z=3，且绑定对应高清航空影像。
    expect(grids[focusIdx].z).toBeGreaterThanOrEqual(16);
    expect(gpu.draws[focusIdx]).toBe(`/earth/${grids[focusIdx].z}/${grids[focusIdx].x}/${grids[focusIdx].y}.jpg`);
  });

  it('covers 3D curved close-zoom mountain valleys, date-line tilts, global overviews, geographic poles, and morphs without gaps or back-side leaks', () => {
    const { style } = setup();
    style.width = 1400;
    style.height = 900;
    style.perspective = 1;
    style.terrain = {
      revision: 1,
      elevationRange: [-12000, 9000],
      exaggeration: 1.8,
      lightDirection: [0, 0, 1],
      hillshade: 0.3,
      sampleElevation: () => 2300,
    };
    style.targetElevation = 4140;

    // 1. 3D 近景 Z18 P0° 俯视 4140 m 山顶，视口外侧低至 0 m 深谷瓦片必须因 3D 包围盒被覆盖。
    style.curvature = 1;
    style.view.update(110.08, 34.485, 18, 0, 0, 1, 1, 1400, 900);
    const close3d = unifiedCover(style, WebMercator, 1, 19, 64);
    expect(close3d.length).toBeLessThanOrEqual(64);
    // 屏幕边角下探至 0 m 深谷（偏离焦点约 ±0.008°）必须存在单层覆盖，消除边缘黑洞。
    const edgeValleyPoints: [number, number][] = [
      [110.08, 34.485],
      [110.088, 34.485],
      [110.072, 34.485],
      [110.08, 34.491],
      [110.08, 34.479],
    ];
    for (const [lon, lat] of edgeValleyPoints) {
      const covering = close3d.filter(t =>
        t.x === Math.floor(WebMercator.lngX(lon, t.z)) &&
        t.y === Math.floor(WebMercator.latY(lat, t.z)));
      expect(covering, `${lon},${lat}`).toHaveLength(1);
    }

    // 2. 3D 日界线高倾角（Z15, P85°）：屏幕命中地面处全部精确覆盖一次且焦点不降级。
    style.targetElevation = 0;
    style.view.update(179.998, 34, 15, 45, 85, 1, 1, 1400, 900);
    const dateline3d = unifiedCover(style, WebMercator, 1, 16, 64);
    expect(dateline3d.length).toBeLessThanOrEqual(64);
    const focusDL = dateline3d.find(t =>
      t.x === Math.floor(WebMercator.lngX(179.998, t.z)) &&
      t.y === Math.floor(WebMercator.latY(34, t.z)));
    expect(focusDL?.z).toBeGreaterThanOrEqual(15);
    let hits = 0;
    for (let y = 0; y <= 900; y += 60) for (let x = 0; x <= 1400; x += 100) {
      const point = style.view.unproject(x, y);
      if (!point || Math.abs(point[1]) > 85) continue;
      const covering = dateline3d.filter(t =>
        t.x === Math.floor(WebMercator.lngX(point[0], t.z)) &&
        t.y === Math.floor(WebMercator.latY(point[1], t.z)));
      expect(covering, String(point)).toHaveLength(1);
      hits++;
    }
    expect(hits).toBeGreaterThan(80);

    // 3. 3D 全球总览（zoom=2.25, P0°）：剔除背面半球瓦片，正面完整可见。
    style.terrain = undefined;
    style.view.update(0, 0, 2.25, 0, 0, 1, 1, 1400, 900);
    const globe = unifiedCover(style, WebMercator, 1, 3, 64);
    expect(globe.length).toBeGreaterThan(0);
    expect(globe.length).toBeLessThan(64);
    // 0° 本初子午线正面应剔除 180° 对跖点瓦片（z=3 的 x=0 或 x=7 对应 ±135°..±180°）。
    expect(globe.every(t => !(t.z === 3 && (t.x === 0 || t.x === 7)))).toBe(true);

    // 4. 地理瓦片极区与弯曲过渡态（curvature=0.5, P80°）均保持焦点高精且无异常。
    style.view.update(0, 89.5, 5, 0, 15, 1, 1, 1400, 900);
    const northPole = unifiedCover(style, Geographic, 1, 5, 64);
    expect(northPole.length).toBeGreaterThan(0);
    expect(northPole.length).toBeLessThanOrEqual(64);

    style.curvature = 0.5;
    style.view.update(110.08, 34.485, 15, 0, 80, 1, 0.5, 1400, 900);
    const morph = unifiedCover(style, WebMercator, 1, 16, 64);
    expect(morph.length).toBeLessThanOrEqual(64);
    const morphFocus = morph.find(t =>
      t.x === Math.floor(WebMercator.lngX(110.08, t.z)) &&
      t.y === Math.floor(WebMercator.latY(34.485, t.z)));
    expect(morphFocus?.z).toBeGreaterThanOrEqual(15);
  });

  it('holds the previous 3D terrain mesh while streaming DEM tiles at focus are still pending', async () => {
    const { raster, style, requests } = setup({ geographic: false, tms: false, maxzoom: 2 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    let pending = true;
    const terrain = {
      revision: 0,
      elevationRange: [0, 3000] as const,
      exaggeration: 1,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0,
      isLoaded: false,
      pendingAt: () => pending,
      sampleElevation: () => (pending ? null : 1850),
    };
    style.terrain = terrain;
    style.perspective = 1;
    style.curvature = 1;
    await raster.initialize();
    style.view.update(110.08, 34.485, 15, 0, 60, 1, 1, style.width, style.height);
    raster.updateTerrain(110.08, 34.485, 15, style);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(requests.some(t => t.heights)).toBe(false);
    pending = false;
    terrain.revision++;
    raster.updateTerrain(110.08, 34.485, 15, style);
    await vi.waitFor(() => expect(raster.terrainTileCount).toBeGreaterThan(0), { timeout: 3000 });
    expect(requests.filter(t => t.heights).every(t => t.heights!.every(h => h === 1850))).toBe(true);
  });

  it('publishes the first relief generation across a ±1 LOD morph shift and then refines while still aborting teleports', async () => {
    const { services, submit, dirty, report } = setup();
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const workers = { submit } as unknown as UnifiedRasterOptions['workers'];
    const relief = new UnifiedTerrain(services, workers, false, dirty, report);
    const gate = Promise.withResolvers<void>();
    const worker = submit.getMockImplementation()!;
    submit.mockImplementationOnce(async task => {
      await gate.promise;
      return worker(task);
    });
    const terrain = {
      revision: 0, elevationRange: [0, 2000] as const, exaggeration: 1,
      lightDirection: [0, 0, 1] as const, hillshade: 0, sampleElevation: () => 920,
    };
    const fineCover = [{ z: 16, x: 52806, y: 26058 }, { z: 16, x: 52807, y: 26059 }];
    const morphCover = [{ z: 15, x: 26403, y: 13029 }];
    try {
      // 首代在建时焦点从 z16 平滑退一级到同地理格子的 z15：不得中止首代构建。
      relief.update(terrain, fineCover, true, fineCover[1]);
      await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
      const firstSignal = submit.mock.calls[0][0].abortSignal!;
      relief.update(terrain, morphCover, true, morphCover[0]);
      expect(firstSignal.aborted).toBe(false);
      gate.resolve();
      await vi.waitFor(() => expect(relief.patches.map(p => p.tile)).toEqual(fineCover), { timeout: 2000 });
      // 首代发布后，因最终 cover 已变化，下一轮会自动细化到 morphCover。
      relief.update(terrain, morphCover, true, morphCover[0]);
      await vi.waitFor(() => expect(relief.patches.map(p => p.tile)).toEqual(morphCover), { timeout: 2000 });
      // 大跨度缩放跳转（|Δz| > 1）仍会立即中止过时任务，不发布陈旧层级。
      const secondGate = Promise.withResolvers<void>();
      submit.mockImplementationOnce(async task => {
        await secondGate.promise;
        return worker(task);
      });
      const teleportCover = [{ z: 4, x: 12, y: 6 }];
      relief.update(terrain, [{ z: 15, x: 26404, y: 13029 }], true, { z: 15, x: 26404, y: 13029 });
      await vi.waitFor(() => expect(submit.mock.calls.length).toBeGreaterThanOrEqual(4));
      const secondSignal = submit.mock.calls.at(-1)![0].abortSignal!;
      relief.update(terrain, teleportCover, true, teleportCover[0]);
      expect(secondSignal.aborted).toBe(true);
      secondGate.resolve();
      await vi.waitFor(() => expect(relief.patches.map(p => p.tile)).toEqual(teleportCover), { timeout: 2000 });
      expect(report).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      relief.destroy();
    }
  });

  it('bridges 2D imagery seamlessly into 2.5D and 3D with zero blank frames while terrain stages or DEM is pending', async () => {
    const { raster, bitmap, style } = setup({ geographic: false, tms: false, maxzoom: 18 });
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    let pending = true;
    const terrain = {
      revision: 0,
      elevationRange: [-12000, 9000] as const,
      exaggeration: 1.8,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0.3,
      isLoaded: false,
      pendingAt: () => pending,
      sampleElevation: () => (pending ? null : 1400),
    };
    style.width = 1280;
    style.height = 800;
    await raster.initialize();

    const renderFrame = (
      lon: number,
      lat: number,
      zoom: number,
      pitch: number,
      perspective: number,
      curvature: number,
      withTerrain: boolean,
      preload = false,
    ): string[] => {
      style.perspective = perspective;
      style.curvature = curvature;
      style.terrain = withTerrain ? terrain : undefined;
      style.view.update(lon, lat, zoom, 0, pitch, perspective, curvature, style.width, style.height);
      raster.update(lon, lat, zoom, style);
      raster.updateTerrain(lon, lat, zoom, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1, preload);
      return [...gpu.draws];
    };

    // 1. 在 2D 稳定加载华山 Z15（清晰 z=16 瓦片）。
    renderFrame(110.08, 34.485, 15, 0, 0, 0, false);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });
    const flat2d = renderFrame(110.08, 34.485, 15, 0, 0, 0, false);
    expect(flat2d.length).toBeGreaterThan(0);
    expect(flat2d.every(url => url.startsWith('/earth/16/'))).toBe(true);

    // 阻塞后续瓦片解码，验证即使新视角瓦片与 DEM 均未到达也绝不黑屏。
    const decodeGate = Promise.withResolvers<void>();
    const originalDecode = bitmap.getMockImplementation()!;
    bitmap.mockImplementation(async blob => {
      await decodeGate.promise;
      return originalDecode(blob);
    });
    try {
      // 2. 2D → 3D（Z15 P0°）且 DEM 尚未就绪：必须零空帧并继续复用清晰的 z=16 2D 桥接快照。
      const bridge3d = renderFrame(110.08, 34.485, 15, 0, 1, 1, true);
      expect(raster.terrainTileCount).toBe(0);
      expect(bridge3d.length).toBe(flat2d.length);
      expect(bridge3d.every(url => url.startsWith('/earth/16/'))).toBe(true);

      // 预加载门控仍严格不绘制。
      expect(renderFrame(110.08, 34.485, 15, 0, 1, 1, true, true)).toEqual([]);
      expect(raster.visibleTiles).toBe(0);

      // 3. 2D → 2.5D 高倾角（P75°）露出远方地平线超出 2D 范围：自动切换完整覆盖集，既无黑屏也无地平线缺口。
      const bridge25dHorizon = renderFrame(110.08, 34.485, 15, 75, 1, 0, true);
      expect(raster.terrainTileCount).toBe(0);
      expect(bridge25dHorizon.length).toBeGreaterThan(0);
      expect(bridge25dHorizon.every(url => url.startsWith('/earth/1/'))).toBe(true);
    } finally {
      decodeGate.resolve();
    }

    // 4. DEM 就绪后首代地形网格构建完成，原子切换为真实地形曲面绘制。
    pending = false;
    terrain.revision++;
    await vi.waitFor(() => {
      renderFrame(110.08, 34.485, 15, 0, 1, 1, true);
      expect(raster.terrainTileCount).toBeGreaterThan(0);
    }, { timeout: 3000 });
    const reliefDraws = renderFrame(110.08, 34.485, 15, 0, 1, 1, true);
    expect(reliefDraws).toHaveLength(raster.terrainTileCount);

    // 5. 从已出图 3D 零时长切到 2D（期间不调用 encode）再立刻切回 3D：仍零空帧。
    style.perspective = 0;
    style.curvature = 0;
    style.terrain = undefined;
    style.view.update(110.08, 34.485, 15, 0, 0, 0, 0, style.width, style.height);
    raster.update(110.08, 34.485, 15, style);
    raster.updateTerrain(110.08, 34.485, 15, style);
    expect(raster.terrainTileCount).toBe(0);

    pending = true;
    const bounceBack = renderFrame(110.08, 34.485, 15, 0, 1, 1, true);
    expect(raster.terrainTileCount).toBe(0);
    expect(bounceBack.length).toBeGreaterThan(0);

    // 6. suspend() 清除桥接状态，隐藏后在异地重新进入 3D 仍保持冷启动原子门控。
    raster.suspend();
    expect(renderFrame(120.5, 31.2, 15, 0, 1, 1, true)).toEqual([]);

    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('generalizes mixed-zoom ancestors to the finest uniform cached level without overlap', async () => {
    const { raster, bitmap, style } = setup({ geographic: false, tms: false, maxzoom: 10 });
    style.width = 1280;
    style.height = 800;
    await raster.initialize();

    // 在 2D zoom=1 完整预热全部 16 块 z=2 瓦片。
    style.perspective = 0;
    style.curvature = 0;
    style.view.update(116.3974, 39.9093, 1, 0, 0, 0, 0, style.width, style.height);
    raster.update(116.3974, 39.9093, 1, style);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });

    // 阻塞新层级解码，再切到产生混合层级（z=3 + z=2）的 3D 倾斜视角。
    const gate = Promise.withResolvers<void>();
    const originalDecode = bitmap.getMockImplementation()!;
    bitmap.mockImplementation(async blob => {
      await gate.promise;
      return originalDecode(blob);
    });
    try {
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(116.3974, 39.9093, 2.5, 0, 65, 1, 1, style.width, style.height);
      raster.update(116.3974, 39.9093, 2.5, style);
      expect(raster.pendingTiles).toBeGreaterThan(0);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      // 混合层级目标应复用已缓存的完整 z=2 祖先层（而非退化到 z=1 世界根层），且无重复块。
      expect(gpu.draws.length).toBeGreaterThan(0);
      expect(gpu.draws.every(url => url.startsWith('/earth/2/'))).toBe(true);
      expect(new Set(gpu.draws).size).toBe(gpu.draws.length);
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });
    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('reuses unchanged terrain patches incrementally across pans, pan-backs, and localized DEM updates with zero leaks', async () => {
    const { services, submit, dirty, report } = setup();
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const uploadSpy = services.uploader.uploadFromTransferable as ReturnType<typeof vi.fn>;
    const releaseSpy = services.bufferPool.release as ReturnType<typeof vi.fn>;
    const workers = { submit, workerCount: 4 } as unknown as UnifiedRasterOptions['workers'];
    const relief = new UnifiedTerrain(services, workers, false, dirty, report);

    const affected = new Set<string>();
    let baseElevation = 500;
    const terrain = {
      revision: 1,
      elevationRange: [0, 3000] as const,
      exaggeration: 1,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0.2,
      sampleElevation: () => baseElevation,
      affectsTileSince: (tile: { z: number; x: number; y: number }, rev: number) =>
        rev < terrain.revision && affected.has(`${tile.z}/${tile.x}/${tile.y}`),
    };

    try {
      const coverA = [
        { z: 12, x: 100, y: 1536 },
        { z: 12, x: 101, y: 1536 },
        { z: 12, x: 102, y: 1536 },
        { z: 12, x: 103, y: 1536 },
      ];
      relief.update(terrain, coverA, true, coverA[1]);
      await vi.waitFor(() => expect(relief.patches).toHaveLength(4), { timeout: 2000 });
      expect(submit).toHaveBeenCalledTimes(4);
      const originalVertices = new Map(relief.patches.map(p => [`${p.tile.z}/${p.tile.x}/${p.tile.y}`, p.vertices]));

      // 向东平移一列：3 块已有瓦片零重算复用，仅新进入的 x=104 走一次 Worker。
      submit.mockClear();
      const coverB = [
        { z: 12, x: 101, y: 1536 },
        { z: 12, x: 102, y: 1536 },
        { z: 12, x: 103, y: 1536 },
        { z: 12, x: 104, y: 1536 },
      ];
      relief.update(terrain, coverB, true, coverB[1]);
      await vi.waitFor(() => expect(relief.patches.map(p => p.tile.x)).toEqual([101, 102, 103, 104]), { timeout: 2000 });
      expect(submit).toHaveBeenCalledTimes(1);
      for (const p of relief.patches) {
        if (p.tile.x <= 103) {
          expect(p.vertices).toBe(originalVertices.get(`12/${p.tile.x}/1536`));
        }
      }

      // 折返回 coverA：x=100 从 retained LRU 直接命中，0 次 Worker 调用。
      submit.mockClear();
      relief.update(terrain, coverA, true, coverA[1]);
      await vi.waitFor(() => expect(relief.patches.map(p => p.tile.x)).toEqual([100, 101, 102, 103]), { timeout: 2000 });
      expect(submit).toHaveBeenCalledTimes(0);

      // 仅 x=102 受新 DEM 到达影响：其余 3 块复用，仅重建 x=102。
      submit.mockClear();
      baseElevation = 900;
      affected.clear();
      affected.add('12/102/1536');
      terrain.revision++;
      relief.update(terrain, coverA, true, coverA[1]);
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1), { timeout: 2000 });
      await vi.waitFor(() => expect(relief.patches.find(p => p.tile.x === 102)?.heights[0]).toBeCloseTo(900, 1), { timeout: 2000 });
      expect(relief.patches.find(p => p.tile.x === 100)?.vertices).toBe(originalVertices.get('12/100/1536'));
      expect(relief.patches.find(p => p.tile.x === 102)?.vertices).not.toBe(originalVertices.get('12/102/1536'));

      // 粗邻接关系变化时，接缝旁的细块必须重建而不是沿用旧边界。
      submit.mockClear();
      const mixedCover = [
        { z: 11, x: 50, y: 768 }, // 覆盖 z12 的 x=100..101，与 12/102/1536 共边
        { z: 12, x: 102, y: 1536 },
        { z: 12, x: 103, y: 1536 },
      ];
      relief.update(terrain, mixedCover, true, mixedCover[1]);
      await vi.waitFor(() => expect(relief.patches.map(p => `${p.tile.z}/${p.tile.x}`)).toEqual(['11/50', '12/102', '12/103']), { timeout: 2000 });
      // 11/50 新建 + 12/102 因新粗邻居接缝重建；12/103 无粗邻居直接复用 -> 共 2 次提交。
      expect(submit).toHaveBeenCalledTimes(2);
      expect(report).not.toHaveBeenCalled();
    } finally {
      relief.destroy();
    }
    expect(releaseSpy).toHaveBeenCalledTimes(uploadSpy.mock.calls.length);
  });

  it('dispatches terrain dual-grid builds in parallel across workerCount lanes and cleans up on abort', async () => {
    const { services, submit, dirty, report } = setup();
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const uploadSpy = services.uploader.uploadFromTransferable as ReturnType<typeof vi.fn>;
    const releaseSpy = services.bufferPool.release as ReturnType<typeof vi.fn>;
    const baseWorker = submit.getMockImplementation()!;

    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];
    submit.mockImplementation(async (task) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => gates.push(resolve));
      inFlight--;
      return baseWorker(task);
    });

    const workers = { submit, workerCount: 4 } as unknown as UnifiedRasterOptions['workers'];
    const relief = new UnifiedTerrain(services, workers, false, dirty, report);
    const terrain = {
      revision: 0,
      elevationRange: [0, 1000] as const,
      exaggeration: 1,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0.2,
      sampleElevation: () => 300,
    };

    try {
      const sixTiles = Array.from({ length: 6 }, (_, i) => ({ z: 12, x: 200 + i, y: 1536 }));
      relief.update(terrain, sixTiles, true, sixTiles[0]);
      await vi.waitFor(() => expect(gates).toHaveLength(4), { timeout: 2000 });
      expect(maxInFlight).toBe(4);

      // 先放行前 2 个任务完成 GPU 上传，再通过跳转中止整批任务，验证已上传缓冲零泄漏。
      gates.shift()!();
      gates.shift()!();
      await vi.waitFor(() => expect(uploadSpy.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 2000 });
      const teleport = [{ z: 4, x: 1, y: 1 }];
      relief.update(terrain, teleport, true, teleport[0]);
      while (gates.length > 0) gates.shift()!();
      // 放行新任务并等待完成。
      submit.mockImplementation(baseWorker);
      await vi.waitFor(() => expect(relief.patches.map(p => p.tile)).toEqual(teleport), { timeout: 2000 });
      expect(report).not.toHaveBeenCalled();
    } finally {
      while (gates.length > 0) gates.shift()!();
      relief.destroy();
    }
    expect(releaseSpy).toHaveBeenCalledTimes(uploadSpy.mock.calls.length);
  });

  it.each([{ maxzoom: NaN }, { maxzoom: 30 }, { maxzoom: -1 }, { url: '/bad/{x}' },
    { url: '/q/{quadkey}.jpg', geographic: true }])('rejects incompatible matrix options %o', options => {
    expect(() => setup(options)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
  });

  it('covers all 360° longitude wedges around both poles for Web Mercator imagery in 3D without missing quadrants', async () => {
    const { raster, style, requests, draw } = setup({ geographic: false, tms: false, maxzoom: 12 });
    style.width = 1070;
    style.height = 750;
    await raster.initialize();
    // Root Web Mercator tiles are built with polar cap extension enabled.
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.extendPoles === true)).toBe(true);

    // Zoomed directly onto North Pole (90°N, z=4) and South Pole (-90°S, z=4) in 3D:
    // unifiedCover must keep boundary tiles across EVERY 30° longitude wedge with zero gap.
    for (const poleLat of [90, -90]) {
      style.curvature = 1;
      style.perspective = 1;
      style.view.update(107, poleLat, 4, 0, 0, 1, 1, 1070, 750);
      const cover = unifiedCover(style, WebMercator, 1, 5, 64);
      expect(cover.length).toBeGreaterThan(0);
      expect(cover.length).toBeLessThanOrEqual(64);
      for (let deg = -180; deg < 180; deg += 30) {
        const covered = cover.some((t) => {
          const expectedRow = poleLat > 0 ? 0 : WebMercator.numY(t.z) - 1;
          const x = ((Math.floor(WebMercator.lngX(deg + 15, t.z)) % WebMercator.numX(t.z)) + WebMercator.numX(t.z)) % WebMercator.numX(t.z);
          return t.y === expectedRow && t.x === x;
        });
        expect(covered, `pole ${poleLat} wedge ${deg}°`).toBe(true);
      }
      // Non-terrain UnifiedRaster draw at the pole also requests and covers all polar wedges cleanly.
      draw(107, poleLat, 4, 1);
      await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });
      const drawn = draw(107, poleLat, 4, 1);
      expect(drawn.length).toBeGreaterThan(0);
    }
  });

  it('fits North and South polar harmonics once from Web Mercator root textures via readbackTexture', async () => {
    const { raster, services, dirty, draw } = setup({ geographic: false, tms: false, maxzoom: 12 });
    const readbackTexture = vi.fn(async (tex: { url: string }, _x: number, y: number, w: number, h: number) => {
      const rgba = new Uint8Array(w * h * 4);
      const isNorth = y < 128;
      for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = isNorth ? 12 : 240;
        rgba[i * 4 + 1] = isNorth ? 44 : 245;
        rgba[i * 4 + 2] = isNorth ? 64 : 252;
        rgba[i * 4 + 3] = 255;
      }
      return rgba.buffer;
    });
    (services.uploader as unknown as { readbackTexture: typeof readbackTexture }).readbackTexture = readbackTexture;

    await raster.initialize();
    await vi.waitFor(() => expect(readbackTexture).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(dirty).toHaveBeenCalled());
    draw(0, 90, 3, 1);
    expect(gpu.lastHarmonics).toBeDefined();
    expect(gpu.lastHarmonics![3]).toBe(1);
    expect(gpu.lastHarmonics![0]).toBeCloseTo(12 / 255, 2);
    expect(gpu.lastHarmonics![1]).toBeCloseTo(44 / 255, 2);
    expect(gpu.lastHarmonics![2]).toBeCloseTo(64 / 255, 2);
    expect(gpu.lastHarmonics![23]).toBe(1);
    expect(gpu.lastHarmonics![20]).toBeCloseTo(240 / 255, 2);
  });

  it('overlaps tile fetch, dual-grid worker mesh, and pending surface pipeline compilation', async () => {
    const fetchGate = Promise.withResolvers<void>();
    const pipelineGate = Promise.withResolvers<GPURenderPipeline>();
    const { raster, fetch, submit, draw } = setup({
      geographic: true,
      maxzoom: 2,
      rootLevel: 0,
      pipeline: pipelineGate.promise,
    });
    fetch.mockImplementation(async (url: string) => {
      await fetchGate.promise;
      return new Response(url);
    });

    const initPromise = raster.initialize();
    // 即使网络响应与渲染管线均尚未返回，dual-grid Worker 网格构建也应立即并行派发。
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(gpu.uploads).toBe(0);

    fetchGate.resolve();
    pipelineGate.resolve({} as GPURenderPipeline);
    await initPromise;
    expect(gpu.uploads).toBe(2);
    expect(draw(104, 34, 0, 1)).toEqual(['/earth/0/0/0.jpg', '/earth/0/1/0.jpg']);
  });

  it('boots geographic maxzoom=2 with 2 z=0 roots (<=64 segments) and streams z=2 detail in background', async () => {
    const { raster, fetch, requests, draw } = setup({
      geographic: true,
      tms: true,
      maxzoom: 2,
      rootLevel: 0,
    });
    await raster.initialize();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(2);
    expect(requests.every((r) => r.z === 0 && r.segments === 64)).toBe(true);

    // 首帧在 3D zoom=2.6 立即用 z=0 根瓦片出图（零黑屏），同时后台流式拉取可见 z=2 瓦片。
    const firstFrame = draw(104, 34, 2.6, 1);
    expect(firstFrame).toHaveLength(2);
    expect(firstFrame.every((url) => url.startsWith('/earth/0/'))).toBe(true);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });
    const refined = draw(104, 34, 2.6, 1);
    expect(refined.length).toBeGreaterThan(2);
    expect(refined.some((url) => url.startsWith('/earth/2/'))).toBe(true);

    // 非法 rootLevel 必须抛出 CONFIG_INVALID_LAYER。
    expect(() => setup({ maxzoom: 2, rootLevel: 3 })).toThrowError(
      expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }),
    );
    expect(() => setup({ maxzoom: 2, rootLevel: -1 })).toThrowError(
      expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }),
    );
  });

  it('defers lazy terrainPipeline compilation until style.terrain activates and handles compilation errors', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1, UNIFORM: 2, COPY_DST: 4, STORAGE: 8 });
    const terrainGate = Promise.withResolvers<GPURenderPipeline>();
    const terrainFactory = vi.fn(() => terrainGate.promise);
    const { raster, style, draw, dirty } = setup({
      geographic: false,
      tms: false,
      maxzoom: 2,
      terrainPipeline: terrainFactory,
    });
    await raster.initialize();
    // 常规无地形冷启动与平坦渲染绝不触发地形管线编译。
    expect(draw(110, 34, 2, 1)).toHaveLength(16);
    expect(terrainFactory).not.toHaveBeenCalled();

    // 开启地形后首次进入透视视图，按需触发一次编译，且编译期间保留 2D/平坦桥接零黑屏。
    style.terrain = {
      revision: 1,
      elevationRange: [0, 2000],
      exaggeration: 1,
      lightDirection: [0, 0, 1],
      hillshade: 0.3,
      sampleElevation: () => 500,
    };
    const duringCompile = draw(110, 34, 2, 1);
    expect(terrainFactory).toHaveBeenCalledTimes(1);
    expect(duringCompile.length).toBeGreaterThan(0);

    // 同一帧或后续帧重复更新不会重复编译；编译完成后触发 dirty 通知。
    draw(110, 34, 2, 1);
    expect(terrainFactory).toHaveBeenCalledTimes(1);
    const dirtyBefore = dirty.mock.calls.length;
    terrainGate.resolve({ getBindGroupLayout: vi.fn(() => ({})) } as unknown as GPURenderPipeline);
    await vi.waitFor(() => expect(dirty.mock.calls.length).toBeGreaterThan(dirtyBefore));

    // 编译失败时应通过 report 上报错误，且后续帧降级走 CPU 地形不再死循环重编译。
    const failingFactory = vi.fn(async () => {
      throw new Error('terrain shader failed');
    });
    const failed = setup({
      geographic: false,
      tms: false,
      maxzoom: 2,
      terrainPipeline: failingFactory,
    });
    await failed.raster.initialize();
    failed.style.terrain = style.terrain;
    failed.draw(110, 34, 2, 1);
    await vi.waitFor(() => expect(failed.report).toHaveBeenCalledTimes(1));
    failed.draw(110, 34, 2, 1);
    expect(failingFactory).toHaveBeenCalledTimes(1);
  });

  it('preserves worker and pipeline root errors instead of misreporting sibling-aborted fetch as TILE_LOAD_FAILED', async () => {
    // 场景 1：Worker 网格任务失败触发对侧 fetch 取消时，必须抛出真正的 WORKER_CRASH 而非 TILE_LOAD_FAILED。
    const abortedSignals: AbortSignal[] = [];
    const hangingFetch = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const sig = init?.signal;
      if (sig) {
        abortedSignals.push(sig);
        sig.addEventListener('abort', () => {
          reject(new DOMException('Request cancelled', 'AbortError'));
        }, { once: true });
      }
    }));
    const workerCrash = new GeoForgeError(GeoForgeErrorCode.WORKER_CRASH, 'Dual-grid worker crashed.');
    const workerSetup = setup({ maxzoom: 2 });
    workerSetup.fetch.mockImplementation(hangingFetch);
    workerSetup.submit.mockRejectedValue(workerCrash);

    await expect(workerSetup.raster.initialize()).rejects.toBe(workerCrash);
    expect(abortedSignals.length).toBeGreaterThan(0);
    expect(abortedSignals.every((sig) => sig.aborted)).toBe(true);

    // 场景 2：并行渲染管线编译失败时，必须立即中止挂起的影像下载与网格任务并抛出 SHADER_COMPILE_FAILED。
    const pipeAbortedFetch: AbortSignal[] = [];
    const pipeAbortedGrid: AbortSignal[] = [];
    const pipelineErr = new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Surface WGSL compile failed.');
    const pipelinePromise = Promise.reject(pipelineErr);
    // 挂载 noop catch 防止 Node 在进入 setup 前上报未处理拒绝。
    pipelinePromise.catch(() => undefined);
    const pipelineSetup = setup({ maxzoom: 2, pipeline: pipelinePromise });
    pipelineSetup.fetch.mockImplementation((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const sig = init?.signal;
      if (sig) {
        pipeAbortedFetch.push(sig);
        sig.addEventListener('abort', () => reject(new DOMException('Request cancelled', 'AbortError')), { once: true });
      }
    }));
    pipelineSetup.submit.mockImplementation((task) => new Promise((_resolve, reject) => {
      const sig = task.abortSignal;
      if (sig) {
        pipeAbortedGrid.push(sig);
        sig.addEventListener('abort', () => reject(new DOMException('Worker cancelled', 'AbortError')), { once: true });
      }
    }));

    await expect(pipelineSetup.raster.initialize()).rejects.toBe(pipelineErr);
    expect(pipeAbortedFetch.length).toBeGreaterThan(0);
    expect(pipeAbortedFetch.every((sig) => sig.aborted)).toBe(true);
    expect(pipeAbortedGrid.length).toBeGreaterThan(0);
    expect(pipeAbortedGrid.every((sig) => sig.aborted)).toBe(true);
  });

  it('keeps sharp 3D foreground tiles progressively during partial loads, promotes parents on 404/empty (&n=z), and retains in-flight ancestors on pitch wiggle', async () => {
    const { raster, fetch, bitmap, style, services, report } = setup({
      geographic: false,
      tms: false,
      maxzoom: 18,
    });
    const uploadSpy = services.uploader.uploadFromTransferable as ReturnType<typeof vi.fn>;
    const releaseSpy = services.bufferPool.release as ReturnType<typeof vi.fn>;
    style.width = 700;
    style.height = 720;
    await raster.initialize();

    // 模拟真实 Bing &n=z 农村区域：z=17 返回 404 或 0 字节空响应，z<=16 正常返回影像。
    fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/earth/17/')) {
        const col = Number(url.split('/')[3]);
        return col % 2 === 0
          ? new Response(null, { status: 404, statusText: 'Not Found' })
          : new Response('');
      }
      return new Response(url);
    });

    const render3D = (zoom: number, pitch: number): string[] => {
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(107.968, 34.0, zoom, 0, pitch, 1, 1, style.width, style.height);
      raster.update(107.968, 34.0, zoom, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return [...gpu.draws];
    };

    // 1. 快速跳至 Z16.4 P78°：z=17 404/空体不得进入 30s 死锁重试，自动升级拉取 z=16 清晰父块。
    render3D(16.4, 78);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 5000 });
    expect(raster.failedTiles).toBe(0);
    expect(report).not.toHaveBeenCalled();
    const settled = render3D(16.4, 78);
    expect(settled.some((url) => url.startsWith('/earth/16/'))).toBe(true);
    expect(settled.every((url) => !url.startsWith('/earth/1/'))).toBe(true);
    expect(raster.imageryLevel).toBeGreaterThanOrEqual(16);

    // 2. 阻塞新瓦片解码后再进行中键快速改变倾角（P78° -> P86°）：已加载前景 z=16 清晰块绝不得坍缩回 z=1。
    const gate = Promise.withResolvers<void>();
    const baseDecode = bitmap.getMockImplementation()!;
    bitmap.mockImplementation(async (blob) => {
      await gate.promise;
      return baseDecode(blob);
    });
    const abortedWhileWiggling: AbortSignal[] = [];
    const baseFetch = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.signal && url.startsWith('/earth/14/')) abortedWhileWiggling.push(init.signal);
      return baseFetch(url, init);
    });
    try {
      const tilted = render3D(16.4, 86);
      expect(tilted.some((url) => url.startsWith('/earth/16/'))).toBe(true);
      // 模拟中键轻微来回振荡倾角（P86° -> P82° -> P85°），仍在途的祖先瓦片应被保留而不全部中止。
      const oscillated = render3D(16.4, 82);
      expect(oscillated.some((url) => url.startsWith('/earth/16/'))).toBe(true);
      const back = render3D(16.4, 85);
      expect(back.some((url) => url.startsWith('/earth/16/'))).toBe(true);
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 5000 });

    // 3. 销毁时全部影像纹理与平坦回退补丁顶点缓冲严格成对释放，零泄漏。
    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
    expect(releaseSpy.mock.calls.length).toBe(uploadSpy.mock.calls.length);
  });

  it('prevents global terrain AABB starvation on widescreen 3D views and orders on-screen leaves ahead of offscreen margin', () => {
    const { style } = setup();
    style.width = 1280;
    style.height = 720;
    style.perspective = 1;
    style.curvature = 1;
    style.terrain = {
      revision: 1,
      elevationRange: [-12000, 9000],
      exaggeration: 1.8,
      lightDirection: [0, 0, 1],
      hillshade: 0.3,
      sampleElevation: () => 1400,
    };
    style.targetElevation = 1400 * 1.8;

    // 1. 地形开启时，Z6.44 / Z8 / Z13 / Z14 在 16:9 宽屏下全部可见屏幕格点均须达到满级目标分辨率（z+1）。
    for (const zoom of [6.44, 8, 13, 14]) {
      const targetZ = Math.floor(zoom) + 1;
      style.view.update(108, 34, zoom, 0, 0, 1, 1, 1280, 720, undefined, 1400 * 1.8);
      const cover = unifiedCover(style, WebMercator, 1, targetZ, 64);
      expect(cover.length).toBeLessThanOrEqual(64);
      const onScreenSet = new Set<string>();
      for (let sy = 40; sy <= 680; sy += 80) {
        for (let sx = 40; sx <= 1240; sx += 120) {
          const pt = style.view.unproject(sx, sy);
          if (!pt) continue;
          const leaf = cover.find(
            (t) =>
              t.x === Math.floor(WebMercator.lngX(pt[0], t.z)) &&
              t.y === Math.floor(WebMercator.latY(pt[1], t.z)),
          );
          expect(leaf, `Z=${zoom} screen (${sx},${sy})`).toBeDefined();
          expect(leaf!.z, `Z=${zoom} screen (${sx},${sy})`).toBe(targetZ);
          onScreenSet.add(`${leaf!.z}/${leaf!.x}/${leaf!.y}`);
        }
      }
      // 全部屏幕内叶节点必须严格排在屏幕外保守/边缘叶之前，避免宽屏上下屏外块抢占下载队列。
      let lastOn = -1;
      let firstOff = cover.length;
      for (let i = 0; i < cover.length; i++) {
        const key = `${cover[i].z}/${cover[i].x}/${cover[i].y}`;
        if (onScreenSet.has(key)) lastOn = i;
        else if (firstOff === cover.length) firstOff = i;
      }
      expect(lastOn).toBeGreaterThanOrEqual(0);
      expect(lastOn).toBeLessThan(firstOff);
    }

    // 2. 无地形大尺度倾斜（Z7.64 P43°）与直视（Z13 P0°）同样保持紧凑边缘，屏幕内 100% 满级。
    style.terrain = undefined;
    style.targetElevation = 0;
    for (const [zoom, pitch] of [[7.64, 43], [13, 0]] as const) {
      const targetZ = Math.floor(zoom) + 1;
      style.view.update(108, 34, zoom, 0, pitch, 1, 1, 1280, 720);
      const cover = unifiedCover(style, WebMercator, 1, targetZ, 64);
      expect(cover.length).toBeLessThanOrEqual(64);
      const centerLeaf = cover.find(
        (t) =>
          t.x === Math.floor(WebMercator.lngX(108, t.z)) &&
          t.y === Math.floor(WebMercator.latY(34, t.z)),
      );
      expect(centerLeaf?.z).toBe(targetZ);
    }
  });

  it('downloads center on-screen tiles before offscreen top-row borders in uniform perspective cover', async () => {
    const { raster, fetch, style } = setup({ geographic: false, tms: false, maxzoom: 18 });
    style.width = 1280;
    style.height = 720;
    await raster.initialize();

    const requested: string[] = [];
    const gate = Promise.withResolvers<void>();
    fetch.mockImplementation(async (url: string) => {
      requested.push(url);
      await gate.promise;
      return new Response(url);
    });

    try {
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(108, 34, 6.44, 0, 0, 1, 1, 1280, 720);
      raster.update(108, 34, 6.44, style);

      const centerX = Math.floor(WebMercator.lngX(108, 7));
      const centerY = Math.floor(WebMercator.latY(34, 7));
      const centerUrl = `/earth/7/${centerX}/${centerY}.jpg`;
      await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(4), { timeout: 2000 });
      // 中心视口瓦片必须出现在首批并发下载中，而不是等北侧屏外整排下完才轮到。
      expect(requested.slice(0, 4)).toContain(centerUrl);
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });
    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('preserves partial sharp cached quadrants on zoom-out in flat 3D and holds cached child meshes in terrain 3D', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const { raster, bitmap, style } = setup({ geographic: false, tms: false, maxzoom: 18 });
    style.width = 1280;
    style.height = 720;
    await raster.initialize();

    // 1. 无地形 3D：在 Z=7.6（z=8）加载中心视野（只覆盖某 z=7 父块的部分子象限），然后迅速拉远至 Z=6.4（z=7）。
    const renderFlat = (lon: number, lat: number, zoom: number): string[] => {
      style.terrain = undefined;
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(lon, lat, zoom, 0, 0, 1, 1, 1280, 720);
      raster.update(lon, lat, zoom, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return [...gpu.draws];
    };

    renderFlat(108, 34, 7.6);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });
    const sharpZ8 = renderFlat(108, 34, 7.6);
    expect(sharpZ8.some((u) => u.startsWith('/earth/8/'))).toBe(true);

    // 阻塞 z=7 下载并偏移拉远至 Z=6.4，即使部分 z=7 仅覆盖 1~3 个已缓存 z=8 子象限，也必须保活清晰 z=8 而非整块退回 z=1。
    const flatGate = Promise.withResolvers<void>();
    const baseDecode = bitmap.getMockImplementation()!;
    bitmap.mockImplementation(async (blob) => {
      await flatGate.promise;
      return baseDecode(blob);
    });
    try {
      const zoomedOut = renderFlat(109.2, 34.4, 6.4);
      expect(zoomedOut.some((u) => u.startsWith('/earth/8/'))).toBe(true);
    } finally {
      flatGate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 3000 });

    // 2. 开启 3D 地形：先加载 Z=13（z=14 地形与影像），再快速拉远至 Z=12（z=13 未缓存）并阻塞 z=13 下载；
    //    holdCachedReliefChildren 必须继续复用清晰 z=14 地形子网格（绝不闪回 z=1），待 z=13 到达后自动无缝折叠。
    const terrain = {
      revision: 1,
      elevationRange: [-12000, 9000] as const,
      exaggeration: 1.8,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0.3,
      sampleElevation: () => 1400,
    };
    const renderTerrain = (zoom: number): string[] => {
      style.terrain = terrain;
      style.targetElevation = 1400 * 1.8;
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(108, 34, zoom, 0, 0, 1, 1, 1280, 720, undefined, 1400 * 1.8);
      raster.update(108, 34, zoom, style);
      raster.updateTerrain(108, 34, zoom, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return [...gpu.draws];
    };

    renderTerrain(13);
    await vi.waitFor(() => {
      const d = renderTerrain(13);
      expect(raster.pendingTiles).toBe(0);
      expect(d.some((u) => u.startsWith('/earth/14/'))).toBe(true);
    }, { timeout: 5000 });

    const reliefGate = Promise.withResolvers<void>();
    bitmap.mockImplementation(async (blob) => {
      const url = await blob.text();
      if (url.startsWith('/earth/13/')) await reliefGate.promise;
      return baseDecode(blob);
    });
    try {
      // 拉远至 Z=12 且 z=13 在途期间：核心视野仍绘制 z=14 清晰子块，不得整片闪回 z=1。
      await vi.waitFor(() => {
        const held = renderTerrain(12);
        expect(held.some((u) => u.startsWith('/earth/14/'))).toBe(true);
      }, { timeout: 4000 });
    } finally {
      reliefGate.resolve();
    }
    // 放行 z=13 影像后，heldReliefParents 清除并无缝切换为 z=13 父网格。
    await vi.waitFor(() => {
      const swapped = renderTerrain(12);
      expect(raster.pendingTiles).toBe(0);
      expect(swapped.some((u) => u.startsWith('/earth/13/'))).toBe(true);
      expect(swapped.every((u) => !u.startsWith('/earth/14/'))).toBe(true);
    }, { timeout: 5000 });

    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('queues midpoint stepping stones for severe deficit holes and preserves regional pyramid ancestors during LRU eviction', async () => {
    const { raster, fetch, bitmap, style } = setup({ geographic: false, tms: false, maxzoom: 18 });
    style.width = 1280;
    style.height = 720;
    await raster.initialize();

    // 1. 预热 Z=3.4（z=4 区域金字塔）与多组 Z=14（z=15 深层瓦片），在超 96 MiB 缓存压力下验证两阶段 LRU：
    //    深层陈旧 z=15 必须先被淘汰，已访问过的 z=4 区域金字塔在预算允许时保持常驻，且总字节严格不超限。
    const largeImage = (url: string): { width: number; height: number; url: string; close: ReturnType<typeof vi.fn> } => ({
      width: 512,
      height: 512,
      url,
      close: vi.fn(),
    });
    bitmap.mockImplementation(async (blob) => largeImage(await blob.text()));

    const visit = async (lon: number, lat: number, zoom: number): Promise<void> => {
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(lon, lat, zoom, 0, 0, 1, 1, 1280, 720);
      raster.update(lon, lat, zoom, style);
      await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 4000 });
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
    };

    await visit(108, 34, 3.4); // 缓存 z=4 区域金字塔（~1 MiB/块）
    const z4Key = `4/${Math.floor(WebMercator.lngX(108, 4))}/${Math.floor(WebMercator.latY(34, 4))}`;
    // 连续访问多组深层位置把缓存推过 96 MiB 触发两阶段淘汰（单屏 ~35 MiB，4 组累计 > 140 MiB）。
    await visit(108.0, 34.0, 14);
    await visit(108.5, 34.0, 14);
    await visit(109.0, 34.0, 14);
    await visit(109.5, 34.0, 14);
    expect(raster.cacheBytes).toBeLessThanOrEqual(96 * 1024 * 1024);
    // 跳回 Z=3.4 并阻塞网络：若 z=4 金字塔被 Pass 1 保护住，则无需任何网络请求即可直接画出 z=4。
    const blockedUrls: string[] = [];
    const gate = Promise.withResolvers<void>();
    fetch.mockImplementation(async (url: string) => {
      blockedUrls.push(url);
      await gate.promise;
      return new Response(url);
    });
    try {
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(108, 34, 3.4, 0, 0, 1, 1, 1280, 720);
      raster.update(108, 34, 3.4, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      expect(gpu.draws).toContain(`/earth/${z4Key}.jpg`);

      // 2. 跨大尺度跳至远地 Z=8.4（仅 z=1 根缓存，落差 8 级 >= EXTREME_DEFICIT_GAP）：
      //    首批并发下载必须包含中点垫脚石（z=5），避免出现整块 z=1 纯色闪动。
      blockedUrls.length = 0;
      style.view.update(-98, 39, 8.4, 0, 0, 1, 1, 1280, 720);
      raster.update(-98, 39, 8.4, style);
      await vi.waitFor(() => expect(blockedUrls.length).toBeGreaterThanOrEqual(3), { timeout: 2000 });
      expect(blockedUrls.some((u) => u.startsWith('/earth/5/'))).toBe(true);
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 4000 });
    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('fills uncovered terrain perimeter holes with disjoint complement tiles on rapid zoom-out and falls back seamlessly on extreme jumps', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const { raster, submit, style, services } = setup({
      geographic: true,
      tms: true,
      maxzoom: 2,
      rootLevel: 0,
    });
    const uploadSpy = services.uploader.uploadFromTransferable as ReturnType<typeof vi.fn>;
    const releaseSpy = services.bufferPool.release as ReturnType<typeof vi.fn>;
    style.width = 1224;
    style.height = 636;
    await raster.initialize();

    let elev = 500;
    const terrain = {
      revision: 1,
      elevationRange: [-12000, 9000] as const,
      exaggeration: 1.8,
      lightDirection: [0, 0, 1] as const,
      hillshade: 0.3,
      sampleElevation: () => elev,
    };

    const renderTerrain = (zoom: number): string[] => {
      style.terrain = terrain;
      style.targetElevation = elev * 1.8;
      style.perspective = 1;
      style.curvature = 1;
      style.view.update(107.9726, 34.2084, zoom, 0, 0, 1, 1, style.width, style.height, undefined, elev * 1.8);
      raster.update(107.9726, 34.2084, zoom, style);
      raster.updateTerrain(107.9726, 34.2084, zoom, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return [...gpu.draws];
    };

    // 1. 先稳定加载 Z=7.2 3D 地形（覆盖局部区域，不含 Z=5.42 新暴露外缘瓦片）。
    renderTerrain(7.2);
    await vi.waitFor(() => {
      renderTerrain(7.2);
      expect(raster.terrainTileCount).toBeGreaterThan(0);
    }, { timeout: 4000 });
    const steadyCount = raster.terrainTileCount;
    const steadyDraws = renderTerrain(7.2);
    // 稳态帧 patches 完全覆盖 meshTiles：补集为空，绘制数精确等于 terrainTileCount。
    expect(steadyDraws).toHaveLength(steadyCount);

    // 2. 阻塞新地形生成，模拟滚轮快速拉远 Z=7.2 -> Z=5.42（中等拉远）：
    //    在保留全部 live 3D 地形补丁的同时，必须追加严格不重叠的补集瓦片填满新暴露外缘，零黑洞。
    const terrainGate = Promise.withResolvers<void>();
    const baseWorker = submit.getMockImplementation()!;
    submit.mockImplementation(async (task) => {
      await terrainGate.promise;
      return baseWorker(task);
    });
    try {
      const zoomedModerate = renderTerrain(5.42);
      expect(raster.terrainTileCount).toBe(steadyCount);
      expect(zoomedModerate.length).toBeGreaterThan(steadyCount);
      expect(zoomedModerate.length).toBeLessThanOrEqual(steadyCount + 48);
    } finally {
      submit.mockImplementation(baseWorker);
      terrainGate.resolve();
    }

    // 3. 极端跨级快速拉远（Z=14 -> Z=2.6）：先确认 Z=14 地形代已真实发布，再阻塞地形构建直接拉到全球 Z=2.6，
    //    此时补集溢出上限，必须自动切由全屏渐进底图无缝覆盖全球（<= 32 瓦片，零黑洞/零孤岛）。
    elev = 1400;
    terrain.revision++;
    renderTerrain(14);
    await vi.waitFor(() => {
      renderTerrain(14);
      expect(raster.querySurfaceElevation(107.9726, 34.2084)).toBeCloseTo(1400 * 1.8, 0);
    }, { timeout: 4000 });
    const extremeGate = Promise.withResolvers<void>();
    submit.mockImplementation(async (task) => {
      await extremeGate.promise;
      return baseWorker(task);
    });
    try {
      const zoomedExtreme = renderTerrain(2.6);
      expect(zoomedExtreme.length).toBeGreaterThan(0);
      expect(zoomedExtreme.length).toBeLessThanOrEqual(32);
    } finally {
      submit.mockImplementation(baseWorker);
      extremeGate.resolve();
    }

    // 放行后新 Z=2.6 地形发布并恢复稳态零补集。
    await vi.waitFor(() => {
      const settled = renderTerrain(2.6);
      expect(raster.terrainTileCount).toBeGreaterThan(0);
      expect(settled).toHaveLength(raster.terrainTileCount);
    }, { timeout: 4000 });

    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
    expect(releaseSpy.mock.calls.length).toBe(uploadSpy.mock.calls.length);
  });

  it('downloads 2D visible tiles center-out before offscreen border prefetch and keeps offscreen completions quiet', async () => {
    const { raster, fetch, style, draw, dirty } = setup({ geographic: false, tms: false, maxzoom: 18 });
    style.width = 609;
    style.height = 716;
    await raster.initialize();
    dirty.mockClear();

    // 计算 2D 视口在 zoom=6（目标 z=7）下的精确可见瓦片与屏外 1 圈预取边框。
    style.view.update(108, 34, 6, 0, 0, 0, 0, style.width, style.height);
    const bounds = style.view.planarBounds()!;
    const vx0 = Math.floor(WebMercator.lngX(bounds.west, 7));
    const vx1 = Math.ceil(WebMercator.lngX(bounds.east, 7)) - 1;
    const vy0 = Math.floor(WebMercator.latY(bounds.north, 7));
    const vy1 = Math.ceil(WebMercator.latY(bounds.south, 7)) - 1;
    const visibleUrls = new Set<string>();
    for (let y = vy0; y <= vy1; y++) {
      for (let x = vx0; x <= vx1; x++) visibleUrls.add(`/earth/7/${x}/${y}.jpg`);
    }
    const centerUrl = `/earth/7/${Math.floor(WebMercator.lngX(108, 7))}/${Math.floor(WebMercator.latY(34, 7))}.jpg`;

    const requested: string[] = [];
    const visibleGate = Promise.withResolvers<void>();
    const offscreenGate = Promise.withResolvers<void>();
    fetch.mockImplementation(async (url: string) => {
      requested.push(url);
      if (visibleUrls.has(url)) await visibleGate.promise;
      else await offscreenGate.promise;
      return new Response(url);
    });

    try {
      draw(108, 34, 6);
      // 全部首批并发请求必须属于屏内可见集合且包含视口中心块，绝不被北侧屏外边框抢占。
      await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(Math.min(12, visibleUrls.size)));
      expect(requested.every((url) => visibleUrls.has(url))).toBe(true);
      expect(requested.slice(0, 4)).toContain(centerUrl);

      // 放行屏内可见瓦片：全部屏内块立即上屏后，后台才开始派发屏外边框预取。
      visibleGate.resolve();
      await vi.waitFor(() => {
        const rendered = draw(108, 34, 6);
        for (const url of visibleUrls) expect(rendered).toContain(url);
      });
      await vi.waitFor(() => expect(requested.some((url) => !visibleUrls.has(url))).toBe(true));

      // 记录屏外预取完成前的 dirty 次数：所有屏外块静默入缓存，仅最终完整切换时触发 1 次收尾 dirty。
      const dirtyBeforeOffscreen = dirty.mock.calls.length;
      const offscreenCount = requested.filter((url) => !visibleUrls.has(url)).length;
      expect(offscreenCount).toBeGreaterThan(2);
      offscreenGate.resolve();
      await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
      expect(dirty.mock.calls.length - dirtyBeforeOffscreen).toBeLessThanOrEqual(1);
    } finally {
      visibleGate.resolve();
      offscreenGate.resolve();
    }
    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('preserves cached 2D child tiles on rapid zoom-out instead of flashing back to world roots', async () => {
    const { raster, bitmap, style, draw } = setup({ geographic: false, tms: false, maxzoom: 18 });
    style.width = 800;
    style.height = 600;
    await raster.initialize();

    draw(108, 34, 7);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    const sharpZ8 = draw(108, 34, 7);
    expect(sharpZ8.every((url) => url.startsWith('/earth/8/'))).toBe(true);

    // 阻塞 z=7 解码并快速拉远至 zoom=6：屏幕内应直接复用已有清晰 z=8 子块，绝不闪回 z=1 根层。
    const gate = Promise.withResolvers<void>();
    const baseDecode = bitmap.getMockImplementation()!;
    bitmap.mockImplementation(async (blob) => {
      await gate.promise;
      return baseDecode(blob);
    });
    try {
      const zoomedOut = draw(108, 34, 6);
      expect(zoomedOut.some((url) => url.startsWith('/earth/8/'))).toBe(true);
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0));
    const settled = draw(108, 34, 6);
    expect(settled.every((url) => url.startsWith('/earth/7/'))).toBe(true);
    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('promotes parent tiles in 2D on 404 or empty (&n=z) responses without 30s lockup or black holes', async () => {
    const { raster, fetch, style, draw, report, scissor } = setup({
      geographic: false,
      tms: false,
      maxzoom: 18,
    });
    style.width = 600;
    style.height = 500;
    await raster.initialize();

    // 模拟 Bing `&n=z` 高缩放 z=17 全部返回 404 或 0 字节空响应，且 z=16 尚未缓存。
    fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/earth/17/')) {
        const col = Number(url.split('/')[3]);
        return col % 2 === 0 ? new Response(null, { status: 404 }) : new Response(new Uint8Array(0), { status: 200 });
      }
      return new Response(url);
    });

    draw(108, 34, 16);
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 4000 });
    expect(raster.failedTiles).toBe(0);
    expect(report).not.toHaveBeenCalled();
    expect(raster.imageryLevel).toBe(16);

    // 所有 2D 屏内区域必须通过亚像素裁剪由已升级拉取的 z=16 父块完整覆盖，绝无黑洞或退回 z=1。
    const settled = draw(108, 34, 16);
    expect(settled.length).toBeGreaterThan(0);
    expect(settled.every((url) => url.startsWith('/earth/16/'))).toBe(true);
    expect(scissor).toHaveBeenCalled();

    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('applies host-aware HTTP/2 concurrency (12 non-OSM vs 6 OSM) without queuing worker grids ahead of network cap', async () => {
    const measureInFlight = async (urlTemplate: string): Promise<{ fetches: number; workers: number }> => {
      const { raster, fetch, submit, style, draw } = setup({
        url: urlTemplate,
        geographic: false,
        tms: false,
        maxzoom: 18,
      });
      style.width = 1400;
      style.height = 900;
      await raster.initialize();

      const gate = Promise.withResolvers<void>();
      let activeFetches = 0;
      let peakFetches = 0;
      let activeWorkers = 0;
      let peakWorkers = 0;

      fetch.mockImplementation(async (url: string) => {
        activeFetches++;
        if (activeFetches > peakFetches) peakFetches = activeFetches;
        await gate.promise;
        activeFetches--;
        return new Response(url);
      });
      const baseSubmit = submit.getMockImplementation()!;
      submit.mockImplementation(async (task) => {
        activeWorkers++;
        if (activeWorkers > peakWorkers) peakWorkers = activeWorkers;
        await gate.promise;
        activeWorkers--;
        return baseSubmit(task);
      });

      try {
        draw(108, 34, 6);
        // 等待所有可用槽位饱和（microtask 推进至上限）。
        await new Promise((resolve) => setTimeout(resolve, 40));
      } finally {
        gate.resolve();
      }
      await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 4000 });
      raster.destroy();
      return { fetches: peakFetches, workers: peakWorkers };
    };

    const bing = await measureInFlight('https://ecn.t0.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=15664&n=z');
    expect(bing.fetches).toBe(12);
    expect(bing.workers).toBe(12);

    const osm = await measureInFlight('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(osm.fetches).toBe(6);
    expect(osm.workers).toBe(6);
  });

  it('re-prioritizes newly exposed offscreen tiles on small 2D pan without aborting in-flight requests', async () => {
    const { raster, fetch, style, draw } = setup({ geographic: false, tms: false, maxzoom: 18 });
    style.width = 609;
    style.height = 716;
    await raster.initialize();

    const gate = Promise.withResolvers<void>();
    const aborted: string[] = [];
    fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => aborted.push(url), { once: true });
      await gate.promise;
      return new Response(url);
    });

    try {
      draw(108, 34, 6);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      const beforeCount = fetch.mock.calls.length;
      // 轻微平移使原屏外右缘进入视口但整体 desired 矩阵不变，不得中止已在途的请求。
      draw(108.4, 34, 6);
      expect(aborted).toHaveLength(0);
      expect(fetch.mock.calls.length).toBeGreaterThanOrEqual(beforeCount);
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(raster.pendingTiles).toBe(0), { timeout: 4000 });
    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('keeps adaptive detail tiles rendered in flat 2.5D high-pitch views and after disabling terrain', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1 });
    const { raster, style } = setup({ geographic: false, tms: false, maxzoom: 19 });
    style.width = 1360;
    style.height = 880;
    style.perspective = 1;
    style.curvature = 0;
    await raster.initialize();

    const terrain = {
      revision: 1,
      elevationRange: [-12000, 9000] as const,
      exaggeration: 1.8,
      lightDirection: [-0.5, -0.7, 1] as const,
      hillshade: 0.3,
      sampleElevation: () => 950,
      isLoaded: true,
    };

    const render25d = (pitch: number, bearing: number, withTerrain: boolean): string[] => {
      style.terrain = withTerrain ? terrain : undefined;
      style.targetElevation = withTerrain ? 950 * 1.8 : 0;
      style.view.update(110.071, 34.497, 12.8, bearing, pitch, 1, 0, style.width, style.height, undefined, style.targetElevation);
      raster.update(110.071, 34.497, 12.8, style);
      raster.updateTerrain(110.071, 34.497, 12.8, style);
      gpu.draws.length = 0;
      raster.encode({} as GPURenderPassEncoder, style, 1);
      return [...gpu.draws];
    };

    // 1. 先在 2.5D 开启地形的高倾角视角（P73.6°, B186°, Z12.80）加载完整地形与精细瓦片。
    await vi.waitFor(() => {
      const draws = render25d(73.6, 186, true);
      expect(raster.terrainTileCount).toBeGreaterThan(0);
      expect(draws.some((url) => url.startsWith('/earth/13/'))).toBe(true);
    }, { timeout: 4000 });
    expect(style.view.unproject(style.width / 2, 0)).toBeNull();

    // 2. 动态关闭地形（切回平滑 WGS84 / 2.5D 平面）：顶边仍命中天空，不得坍缩回 z=3 全球糊块或白板。
    const immediateOff = render25d(73.6, 186, false);
    expect(raster.terrainTileCount).toBe(0);
    expect(immediateOff.length).toBeGreaterThan(0);
    expect(immediateOff.some((url) => url.startsWith('/earth/13/') || url.startsWith('/earth/12/'))).toBe(true);
    expect(immediateOff.every((url) => !url.startsWith('/earth/3/'))).toBe(true);

    // 3. 等待无地形 2.5D 稳态加载完成，并在更高倾角 P85° 下持续验证焦点保持 z=13 精细瓦片。
    await vi.waitFor(() => {
      const settled = render25d(73.6, 186, false);
      expect(raster.pendingTiles).toBe(0);
      expect(settled.filter((url) => url.startsWith('/earth/13/')).length).toBeGreaterThanOrEqual(20);
      expect(settled.every((url) => !url.startsWith('/earth/3/'))).toBe(true);
    }, { timeout: 4000 });

    await vi.waitFor(() => {
      const grazing = render25d(85, 201.5, false);
      expect(raster.pendingTiles).toBe(0);
      expect(grazing.filter((url) => url.startsWith('/earth/13/')).length).toBeGreaterThanOrEqual(20);
      expect(grazing.every((url) => !url.startsWith('/earth/3/'))).toBe(true);
    }, { timeout: 4000 });

    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
  });

  it('never flashes 2.5D GPU terrain flat to sea level during continuous middle-mouse pitch oscillation', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08 });
    let terrainIndexedDraws = 0;
    const terrainPipeline = { getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline;
    const bufferUploads: unknown[] = [];
    const bufferReleases: unknown[] = [];
    const customServices = {
      bufferPool: {
        acquire: vi.fn((size: number) => {
          const lease = { buffer: { size }, size };
          bufferUploads.push(lease);
          return lease;
        }),
        release: vi.fn((lease: unknown) => {
          bufferReleases.push(lease);
        }),
      },
      uploader: {
        uploadBuffer: vi.fn((data: ArrayBufferView) => {
          const lease = { buffer: { size: data.byteLength }, size: data.byteLength };
          bufferUploads.push(lease);
          return lease;
        }),
        uploadFromTransferable: vi.fn((buffer: ArrayBuffer) => {
          const lease = { buffer: { size: buffer.byteLength }, size: buffer.byteLength };
          bufferUploads.push(lease);
          return lease;
        }),
        writeUniform: vi.fn(),
      },
    } as unknown as UnifiedRasterOptions['services'];
    const customDevice = {
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    } as unknown as GPUDevice;
    const { raster, style } = setup({
      geographic: false,
      tms: false,
      maxzoom: 19,
      device: customDevice,
      services: customServices,
      terrainPipeline,
    });

    const huashanElevation = (lon: number, lat: number): number => {
      if (lat > 34.505) return 380 + 40 * Math.sin(lon * 40);
      const t = Math.min(1, (34.505 - lat) / 0.04);
      return 400 + t * 1500 + 250 * Math.sin(lon * 90) * Math.cos(lat * 90);
    };
    const terrain = {
      revision: 1,
      geometryRevision: 1,
      elevationRange: [-12000, 9000] as const,
      exaggeration: 1.8,
      lightDirection: [-0.5, -0.7, 1] as const,
      hillshade: 0.3,
      sampleElevation: huashanElevation,
      isLoaded: true,
    };

    const pass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      setScissorRect: vi.fn(),
      drawIndexed: vi.fn(() => { terrainIndexedDraws++; }),
    } as unknown as GPURenderPassEncoder;

    style.width = 1360;
    style.height = 880;
    style.perspective = 1;
    style.curvature = 0;
    style.terrain = terrain;
    await raster.initialize();

    // 与真实 MapFull.renderWorld() 相同：同帧依次执行 update -> updateTerrain -> encode。
    const renderGpuFrame = (
      lon: number,
      lat: number,
      zoom: number,
      pitch: number,
    ): { patches: number; terrainDraws: number; flatDraws: number } => {
      const elev = huashanElevation(lon, lat) * 1.8;
      style.targetElevation = elev;
      style.view.update(lon, lat, zoom, 201.5, pitch, 1, 0, style.width, style.height, undefined, elev);
      raster.update(lon, lat, zoom, style);
      raster.updateTerrain(lon, lat, zoom, style);
      terrainIndexedDraws = 0;
      gpu.draws.length = 0;
      raster.encode(pass, style, 1);
      return { patches: raster.terrainTileCount, terrainDraws: terrainIndexedDraws, flatDraws: gpu.draws.length };
    };

    // 先稳定加载 P85° 首代 2.5D GPU 地形。
    await vi.waitFor(() => {
      const s = renderGpuFrame(110.071, 34.497, 12.8, 85);
      expect(s.patches).toBeGreaterThanOrEqual(48);
      expect(s.terrainDraws).toBe(s.patches);
      expect(s.flatDraws).toBe(0);
    }, { timeout: 4000 });

    // 连续模拟按住鼠标中键上下反复拖拽（P85 -> P35 -> P85 与 P85 <-> P50 振荡）：
    // 每帧均必须持续绘制完整 3D 山体，绝不得出现 terrainDraws === 0 的全屏压平闪动或大量前景平坦补块。
    const pitchSequence = [
      82, 76, 70, 64, 60, 56, 50, 44, 38, 35,
      41, 47, 53, 59, 62, 66, 72, 78, 85,
      78, 70, 62, 56, 52, 58, 64, 72, 80, 85,
      75, 65, 58, 52, 60, 66, 76, 85,
    ];
    for (const pitch of pitchSequence) {
      const stats = renderGpuFrame(110.071, 34.497, 12.8, pitch);
      expect(stats.patches, `pitch=${pitch}`).toBeGreaterThan(0);
      expect(stats.terrainDraws, `pitch=${pitch} must not flash terrain flat`).toBe(stats.patches);
      expect(stats.flatDraws, `pitch=${pitch} flat complement stays minimal`).toBeLessThanOrEqual(12);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }

    // 极端高缩放（Z16）同帧从 P0° 暴拉至 P85°：即使远景粗地平线块拆分触发补集上限，
    // 只要旧地形仍覆盖当前焦点，也必须保活 3D 地形补丁绝不整屏压平闪动。
    await vi.waitFor(() => {
      const s = renderGpuFrame(110.071, 34.497, 16, 0);
      expect(s.patches).toBeGreaterThan(0);
      expect(s.terrainDraws).toBe(s.patches);
      expect(s.flatDraws).toBe(0);
    }, { timeout: 4000 });
    const extremeTilt = renderGpuFrame(110.071, 34.497, 16, 85);
    expect(extremeTilt.terrainDraws).toBe(extremeTilt.patches);
    expect(extremeTilt.flatDraws).toBeLessThanOrEqual(48);

    // 跨洲瞬移（同缩放但焦点完全脱离旧地形）：仍必须走全屏渐进兜底，不残留缺洞。
    const teleport = renderGpuFrame(-74.006, 40.7128, 16, 65);
    expect(teleport.terrainDraws).toBe(0);
    expect(teleport.flatDraws).toBeGreaterThan(0);

    raster.destroy();
    expect(gpu.releases).toBe(gpu.uploads);
    expect(bufferReleases.length).toBe(bufferUploads.length);
  });
});
