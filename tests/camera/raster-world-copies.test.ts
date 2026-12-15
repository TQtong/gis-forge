import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { computePerspectiveTileCover, wrapTileColumn } from '../../src/packages/core/src/geo/perspective-tile-cover.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import { createRasterTileLayer, computeRasterCoveringTiles } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { TerrainMeshBudget } from '../../src/packages/layer-tile-raster/src/index.ts';
import type { LayerContext } from '../../src/packages/scene/src/layer-manager.ts';

const viewport = { width: 1024, height: 512, physicalWidth: 1024, physicalHeight: 512, pixelRatio: 1 };
afterEach(() => { vi.unstubAllGlobals(); });

/**
 * 创建与 Map2D 相同的居中正交视口，允许输入未规范化的中心经度。
 * @param lng 中心经度，度。
 * @param zoom 连续缩放级别。
 * @returns 1024 × 512 的相机快照。
 * @example planar(179, 4)
 */
function planar(lng: number, zoom: number): CameraState {
  const vp = new Float32Array([1 / 512, 0, 0, 0, 0, -1 / 256, 0, 0, 0, 0, 0.5, 0, 0, 0, 0.5, 1]);
  return {
    center: [lng, 0], zoom, bearing: 0, pitch: 0, roll: 0, fov: Math.PI / 4, altitude: 0,
    viewMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    projectionMatrix: vp, vpMatrix: vp, position: new Float32Array(3),
    inverseVPMatrix: new Float32Array([512, 0, 0, 0, 0, -256, 0, 0, 0, 0, 2, 0, 0, 0, -1, 1]),
  };
}

describe('continuous raster display coordinates', () => {
  it.each([[0, 1, 0], [-1, 16, 15], [16, 16, 0], [18, 16, 2], [-33, 16, 15]])(
    'maps column %i of %i into its source world', (x, columns, expected) => {
      expect(wrapTileColumn(x, columns)).toBe(expected);
    },
  );
  it('rejects invalid columns and invalid viewports', () => {
    expect(wrapTileColumn(Infinity, 16)).toBeNaN();
    expect(wrapTileColumn(1, 0)).toBeNaN();
    expect(computeRasterCoveringTiles(planar(0, 0), 0, 512, 0, 22)).toEqual([]);
    expect(computeRasterCoveringTiles(planar(NaN, 4), 1024, 512, 0, 22)).toEqual([]);
  });
  it.each([179, 214.15625, -179, -214.15625, 540])('covers the whole viewport at %i°', lng => {
    const tiles = computeRasterCoveringTiles(planar(lng, 4), 1024, 512, 0, 22);
    // 用屏幕独立采样验证所有可见象限，而非只检查非空。
    for (let px = 0; px < 1024; px += 8) {
      const column = Math.floor((lng + 180) / 22.5 + (px - 512) / 512);
      for (const y of [7, 8]) { expect(tiles).toContainEqual({ z: 4, x: column, y }); }
    }
  });
  it('shares one perspective budget across worlds and preserves opt-out callers', () => {
    const camera = createCamera25D({ center: [179, 0], zoom: 4, pitch: Math.PI / 4 }).update(0, viewport);
    const options = { scheme: 'mercator' as const, minZoom: 0, maxZoom: 22, maxTiles: 6, viewportHeight: 512 };
    const base = computePerspectiveTileCover(camera, options);
    expect(base.length).toBeGreaterThan(0);
    expect(base.every(t => t.x >= 0 && t.x < 2 ** t.z)).toBe(true);
    const wrap = computePerspectiveTileCover(camera, { ...options, wrapX: true });
    expect(wrap.some(t => t.x >= 2 ** t.z)).toBe(true);
    expect(wrap.some(t => t.x === 2 ** t.z - 1)).toBe(true);
    expect(wrap.length).toBeLessThanOrEqual(options.maxTiles);
    expect(computePerspectiveTileCover(camera, { ...options, wrapX: true, maxTiles: 0 })).toEqual([]);
    const west = computeRasterCoveringTiles({ ...camera, center: [-179, 0] }, 1024, 512, 0, 22);
    expect(west.some(t => t.x < 0)).toBe(true);
  });
});

/**
 * 记录图层发出的网络请求和 GPU 顶点写入。只让根纹理可用，强制进入祖先路径。
 * @param maxNativeZoom 影像数据源最大层级。
 * @returns 图层、请求、上传和销毁记录。
 * @example rasterFixture(0)
 */
function rasterFixture(maxNativeZoom: number) {
  const urls: string[] = [];
  const writes: Float32Array[] = [];
  const destroy = vi.fn();
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
  vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    return new Response(null, { status: url === '0/0/0' ? 200 : 404 });
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: vi.fn() }));
  const device = {
    createBindGroupLayout: vi.fn(() => ({})), createRenderPipeline: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})), createSampler: vi.fn(() => ({})), createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() })), createTexture: vi.fn(() => ({ createView: vi.fn(() => ({})), destroy })),
    queue: { copyExternalImageToTexture: vi.fn(), writeBuffer: (_buffer: GPUBuffer, _offset: number, data: ArrayBufferView) => {
      if (data instanceof Float32Array && data.length >= 24) { writes.push(data.slice()); }
    } },
  };
  const pass = {
    setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(), drawIndexed: vi.fn(),
  };
  const layer = createRasterTileLayer({ id: 'base', source: 'xyz', tiles: ['{z}/{x}/{y}'], maxNativeZoom });
  layer.onAdd({ gpuDevice: device, canvasSize: [1024, 512] } as unknown as LayerContext);
  return { layer, urls, writes, destroy, pass: pass as unknown as GPURenderPassEncoder };
}

describe('raster geometry and texture ownership', () => {
  it('rotates across more participants than available slots and never grants twice per pass', () => {
    const budget = new TerrainMeshBudget();
    const owners = Array.from({ length: 13 }, () => ({}));
    const visited = new Set<object>();
    for (let frame = 0; frame < 3; frame++) {
      for (const owner of owners) { budget.request(owner, 6); }
      const pass = {} as GPURenderPassEncoder;
      let total = 0;
      // 领取顺序与登记顺序相反，验证公平性独立于绘制顺序。
      for (const owner of [...owners].reverse()) {
        const slots = budget.take(pass, owner);
        if (slots > 0) { visited.add(owner); }
        total += slots;
        expect(budget.take(pass, owner)).toBe(0);
      }
      expect(total).toBe(6);
    }
    expect(visited.size).toBe(owners.length);
    // 隐藏和移除的图层不参与下一帧，未用份额允许流向剩余图层。
    const pass = {} as GPURenderPassEncoder;
    budget.request(owners[0], 1);
    budget.request(owners[1], 9);
    budget.request(owners[2], 5);
    budget.release(owners[2]);
    expect(budget.take(pass, owners[0])).toBe(1);
    expect(budget.take(pass, owners[1])).toBe(5);
    expect(budget.take(pass, owners[2])).toBe(0);
    const other = new TerrainMeshBudget();
    other.request(owners[0], 6);
    expect(other.take(pass, owners[0])).toBe(6);
  });

  it('shares one six-grid budget between two layers under a continuously changing DEM', async () => {
    const maps = [rasterFixture(0), rasterFixture(0)];
    const budget = new TerrainMeshBudget();
    let samples = 0;
    const source = {
      revision: 0, elevationRange: [0, 100] as const, exaggeration: 1, hillshade: 0,
      lightDirection: [0, 0, 1] as const, sampleElevation: () => { samples++; return 50; },
    };
    const camera = planar(-180, 4);
    for (const { layer } of maps) {
      layer.setTerrainSource(() => source, budget);
      layer.onUpdate(0, camera);
    }
    await Promise.all(maps.map(m => m.layer.waitForIdle()));
    try {
      for (let i = 0; i < 4; i++) {
        source.revision++;
        const pass = Object.create(maps[0].pass) as GPURenderPassEncoder;
        for (const { layer } of maps) { layer.onUpdate(1 / 60, camera); }
        const work: number[] = [];
        for (const { layer } of maps) {
          const before = samples;
          layer.encode(pass, camera);
          work.push(samples - before);
        }
        expect(work[0] + work[1]).toBe(25350);
        expect(work).toEqual([12675, 12675]);
      }
    } finally {
      for (const { layer } of maps) { layer.onRemove(); }
    }
  });

  it.each([0, 4, 5])('uses wrapped UVs for overzoom and ancestors at native zoom %i', async maxZoom => {
    const { layer, urls, writes, destroy, pass } = rasterFixture(maxZoom);
    const camera = planar(-180, 4);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    // 以屏幕中央日期线为界，西侧 UV 结束于 1，东侧从 0 开始。
    const data = writes.at(-1)!;
    const west: number[] = [], east: number[] = [];
    for (let i = 0; i < data.length; i += 24) {
      if (data[i + 6] === 0) { west.push(data[i + 9]); }
      if (data[i] === 0) { east.push(data[i + 3]); }
    }
    expect(new Set(west)).toEqual(new Set([1]));
    expect(new Set(east)).toEqual(new Set([0]));
    expect(urls.filter(url => url === '0/0/0')).toHaveLength(1);
    for (const url of urls) {
      const [z, x, y] = url.split('/').map(Number);
      expect(z).toBeLessThanOrEqual(maxZoom);
      expect(x >= 0 && x < 2 ** z && y >= 0 && y < 2 ** z).toBe(true);
    }
    expect(layer.getTextureForTile(0, -1, 0)).toBe(layer.getTextureForTile(0, 0, 0));
    layer.onRemove();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
  it('draws multiple worlds on a wide viewport from one root texture', async () => {
    const { layer, urls, pass } = rasterFixture(0);
    const camera = planar(0, 0);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    expect(urls).toEqual(['0/0/0']);
    expect(layer.visibleTiles).toBeGreaterThanOrEqual(3);
    expect(pass.drawIndexed).toHaveBeenCalledTimes(layer.visibleTiles);
    layer.onRemove();
  });

  it('waits for queued terrain and interpolation even when a single root texture is already ready', async () => {
    const { layer, pass } = rasterFixture(0);
    const source = {
      revision: 0, elevationRange: [0, 100] as const, exaggeration: 1, hillshade: 0,
      lightDirection: [0, 0, 1] as const, sampleElevation: () => 100,
    };
    layer.setTerrainSource(() => source);
    const camera = planar(-180, 4);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    expect(layer.visibleTiles).toBeGreaterThan(6);
    expect(layer.isIdle()).toBe(false);
    const settled = vi.fn();
    const completion = layer.waitForIdle().then(settled);
    const now = performance.now();
    const time = vi.spyOn(performance, 'now');
    try {
      // 完成剩余网格时仍有高度插值，待最后一帧提交后才允许触发 idle。
      time.mockReturnValue(now + 16);
      layer.encode(pass, camera);
      expect(layer.isIdle()).toBe(false);
      await Promise.resolve();
      expect(settled).not.toHaveBeenCalled();
      time.mockReturnValue(now + 300);
      layer.encode(pass, camera);
      expect(layer.isIdle()).toBe(true);
      await completion;
      expect(settled).toHaveBeenCalledTimes(1);
    } finally {
      time.mockRestore();
      layer.onRemove();
    }
  });
});
