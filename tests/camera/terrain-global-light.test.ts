import { afterEach, describe, expect, it, vi } from 'vitest';
import { Map25D } from '../../src/packages/preset-25d/src/map-25d.ts';
import { createRasterTileLayer, resolveTerrainLight, type RasterTileLayer, type TerrainLight } from '../../src/packages/layer-tile-raster/src/index.ts';
import { RasterTerrainSurface } from '../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { createGPUMemoryTracker } from '../../src/packages/gpu/src/index.ts';
import { createLayerShaderServices, createRenderResourceScope } from '../../src/packages/runtime/src/index.ts';
import type { LightSpec } from '../../src/packages/core/src/types/style-spec.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Map25D 地表全局光照', () => {
  it('setLight 把更新分发给已挂载的影像层', async () => {
    const map = new Map25D({ container: planarContainer(1200, 800), center: [116.3974, 39.9093], zoom: 10, pitch: 45 });
    await map.ready();
    const raster = createRasterTileLayer({ id: 'base', source: 'imagery', tiles: [] });
    (map.scene.layers as Map<string, RasterTileLayer>).set(raster.id, raster);
    const sync = vi.spyOn(raster, 'setTerrainSource');
    try {
      map.setLight({});
      expect(sync).not.toHaveBeenCalled();
      map.setLight({ anchor: 'map', color: '#f00', intensity: 0.8, position: [1.15, 90, 90] });
      expect(map.getLight().color).toBe('#f00');
      expect(sync).toHaveBeenCalledOnce();
    } finally { map.remove(); }
  });

  it('拒绝越界、无效位置和无效颜色并保留原光照快照', async () => {
    const map = new Map25D({ container: planarContainer(1200, 800), zoom: 10 });
    await map.ready();
    try {
      const before = map.getLight();
      const invalid = [{ intensity: 1.5 }, { intensity: -1 }, { intensity: NaN }, { position: [0.9, 0, 0] },
        { position: [1, 360, 0] }, { position: [1, -1, 0] }, { position: [1, 0, 91] }, { position: [1, 0] },
        { position: null }, { anchor: 'screen' }, { color: 'unknown' }, { color: 'rgb(1,2,)' }, { color: null }, null];
      for (const value of invalid) expect(() => map.setLight(value as LightSpec)).toThrow();
      expect(map.getLight()).toEqual(before);
    } finally { map.remove(); }
  });

  it('初始样式在 GPU 挂载前读取，后续图层继承最新的完整参数，外部修改不影响快照', async () => {
    const position: [number, number, number] = [1, 90, 90];
    const map = new Map25D({ container: planarContainer(1200, 800), style: {
      version: 8, sources: {}, layers: [], light: { anchor: 'map', position, color: '#f00' },
    } });
    const startup = map.ready();
    try {
      position[1] = 0;
      expect(map.getLight().position).toEqual([1, 90, 90]);
      map.setLight({ intensity: 0.75 });
      map.addSource('imagery', { type: 'raster', tiles: ['https://example.test/{z}/{x}/{y}'] });
      map.addLayer({ id: 'first', type: 'raster', source: 'imagery' });
      const first = map.scene.layers.get('first') as RasterTileLayer;
      const sync = vi.spyOn(first, 'setTerrainSource');
      map.addLayer({ id: 'second', type: 'raster', source: 'imagery' });
      expect(sync.mock.calls[0]?.[2]).toMatchObject({ viewport: false, colorIntensity: [1, 0, 0, 0.75] });
      const second = map.scene.layers.get('second') as RasterTileLayer;
      const next = vi.spyOn(second, 'setTerrainSource');
      map.setLight({ color: 'blue' });
      expect(next.mock.calls[0]?.[2]?.colorIntensity).toEqual([0, 0, 1, 0.75]);
      expect(next.mock.calls[0]?.[2]).toBe(sync.mock.calls.at(-1)?.[2]);
    } finally {
      map.remove();
      await expect(startup).rejects.toMatchObject({ code: 'MAP_DESTROYED' });
    }
  });

  it('初始光照无效时在 DOM 和设备初始化前终止', () => {
    const container = planarContainer(1200, 800);
    const adapter = vi.spyOn(navigator.gpu, 'requestAdapter');
    expect(() => new Map25D({ container, style: {
      version: 8, sources: {}, layers: [], light: { intensity: -1 },
    } })).toThrow();
    expect(container.appendChild).not.toHaveBeenCalled();
    expect(adapter).not.toHaveBeenCalled();
  });
});

/**
 * 使用真实 L1 缓冲池和 L2 管线缓存捕获地表提交的 Uniform 和着色器。
 * @param shared 是否通过实际资源作用域借用共享编译缓存
 * @returns 延迟或拒绝原生编译的可控设备及绘制轨迹
 * @example const h = harness()
 */
function harness(shared = false) {
  vi.stubGlobal('GPUBufferUsage', { MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  const tile: Float32Array[] = [], color: Float32Array[] = [], shaders: string[] = [];
  const compile = Promise.withResolvers<GPURenderPipeline>();
  const released = vi.fn(), draw = vi.fn();
  const create = vi.fn(({ size, usage }: GPUBufferDescriptor) => ({
    size, usage, getMappedRange: () => new ArrayBuffer(size), unmap: vi.fn(), destroy: released,
  }));
  const asyncPipeline = vi.fn(() => compile.promise);
  const device = {
    createBindGroupLayout: vi.fn(() => ({})), createPipelineLayout: vi.fn(() => ({})),
    createRenderPipelineAsync: asyncPipeline, createBuffer: create, createBindGroup: vi.fn(() => ({})),
    createShaderModule: ({ code }: GPUShaderModuleDescriptor) => { shaders.push(code); return {}; },
    queue: { writeBuffer: (_buffer: GPUBuffer, _offset: number, data: ArrayBuffer | ArrayBufferView) => {
      if (data instanceof ArrayBuffer && data.byteLength === 64) tile.push(new Float32Array(data).slice());
      if (data instanceof ArrayBuffer && data.byteLength === 16) color.push(new Float32Array(data).slice());
    } },
  } as unknown as GPUDevice;
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), setIndexBuffer: vi.fn(),
    setVertexBuffer: vi.fn(), drawIndexed: draw } as unknown as GPURenderPassEncoder;
  const group = {} as GPUBindGroup;
  const cache = createLayerShaderServices(device);
  const scope = shared ? createRenderResourceScope(device, createGPUMemoryTracker(), cache.shaderAssembler, cache.pipelineCache) : null;
  const surface = new RasterTerrainSurface(device, [], scope?.services);
  const camera = createCamera25D({ center: [0, 0], zoom: 10, pitch: Math.PI / 4 }).update(0,
    { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 });
  const source = { revision: 1, exaggeration: 1, elevationRange: [0, 500] as const, hillshade: 0.3,
    lightDirection: [-0.5, -0.7, 1] as const, sampleElevation: vi.fn((lng: number) => 10 + lng) };
  const tiles = [{ targetCoord: { z: 10, x: 512, y: 512 }, uvScale: [1, 1] as const, uvOffset: [0, 0] as const,
    entry: { bindGroup: group, fadeProgress: 1 } }];
  return { device, cache, scope, compile, surface, tile, color, shaders, released, draw, create, asyncPipeline, source,
    render(light?: TerrainLight, bearing = 0) {
      surface.encode(pass, { ...camera, bearing }, tiles, source, group, group, 1, undefined, light);
    } };
}

describe('统一地表方向光提交', () => {
  it('朝北、朝东和天顶方向，地图固定与视口固定，更新不会重建网格及管线', async () => {
    const h = harness();
    h.render(); expect(h.draw).not.toHaveBeenCalled();
    h.compile.resolve({} as GPURenderPipeline); await h.surface.whenReady();
    h.render();
    const allocations = h.create.mock.calls.length, samples = h.source.sampleElevation.mock.calls.length;
    expect(h.shaders.join('')).toContain('sun.rgb * max(incidence, 0.0)');
    expect(h.shaders.join('')).not.toContain('{{');
    expect(h.tile[0][10]).toBeCloseTo(0.3);
    expect(h.tile[0][11]).toBe(0);
    expect(h.tile[0][12]).toBeCloseTo(-0.5);
    const light = resolveTerrainLight({ anchor: 'viewport', position: [1, 0, 90], color: 'rgb(255 128 0 / 50%)', intensity: 0.8 });
    h.render(light);
    expect(h.tile[1][11]).toBe(1);
    expect(h.tile[1][13]).toBeCloseTo(-1);
    expect(h.color[0][1]).toBeCloseTo(128 / 255);
    expect(h.color[0][3]).toBeCloseTo(0.4);
    h.render(light, Math.PI / 2);
    expect(h.tile[2][12]).toBeCloseTo(1);
    expect(h.tile[2][13]).toBeCloseTo(0);
    expect(h.color).toHaveLength(1);
    h.render(resolveTerrainLight({ anchor: 'map', position: [1, 0, 90], color: 'white' }), Math.PI / 2);
    expect(h.tile[3][13]).toBeCloseTo(-1);
    h.render(resolveTerrainLight({ position: [10, 210, 0], intensity: 0, color: '#f00' }));
    expect(h.tile[4][14]).toBeCloseTo(1);
    expect(h.color.at(-1)?.[3]).toBe(0);
    expect(h.asyncPipeline).toHaveBeenCalledOnce();
    expect(h.create).toHaveBeenCalledTimes(allocations);
    expect(h.source.sampleElevation).toHaveBeenCalledTimes(samples);
    h.surface.destroy(); h.surface.destroy();
    expect(h.released).toHaveBeenCalledTimes(allocations);
  });

  it('编译失败和卸载竞态均释放资源，旧管线不会恢复绘制', async () => {
    const failed = harness();
    failed.compile.reject(new Error('shader failure'));
    await expect(failed.surface.whenReady()).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE' });
    expect(failed.released).toHaveBeenCalledTimes(failed.create.mock.calls.length);
    const removed = harness();
    removed.surface.destroy();
    removed.compile.resolve({} as GPURenderPipeline);
    await removed.surface.whenReady();
    removed.render();
    expect(removed.draw).not.toHaveBeenCalled();
    expect(removed.released).toHaveBeenCalledTimes(removed.create.mock.calls.length);
  });

  it('共享设备下移除一个实例不撤销另一实例正在等待的管线', async () => {
    const h = harness(true);
    const other = new RasterTerrainSurface(h.device, [], h.scope!.services);
    expect(h.asyncPipeline).toHaveBeenCalledOnce();
    other.destroy();
    expect(h.cache.pipelineCache.stats.compilationQueue).toBe(1);
    h.compile.resolve({} as GPURenderPipeline);
    await Promise.all([h.surface.whenReady(), other.whenReady()]);
    h.render(resolveTerrainLight({ color: 'red' }));
    expect(h.draw).toHaveBeenCalledOnce();
    h.surface.destroy();
    expect(h.cache.pipelineCache.stats.cacheSize).toBe(1);
    h.scope!.dispose();
    expect(h.scope!.gpuMemoryBytes).toBe(0);
    expect(h.released).toHaveBeenCalledTimes(h.create.mock.calls.length);
    h.cache.pipelineCache.clear();
  });

  it('颜色上传失败不发布新状态，下次编码重试同一光照', async () => {
    const h = harness();
    h.compile.resolve({} as GPURenderPipeline);
    await h.surface.whenReady();
    h.render();
    const light = resolveTerrainLight({ color: '#4080ff' });
    vi.spyOn(h.device.queue, 'writeBuffer').mockImplementationOnce(() => { throw new Error('upload'); });
    expect(() => h.render(light)).toThrow(/upload terrain light/);
    expect(h.draw).toHaveBeenCalledOnce();
    h.render(light);
    expect(h.draw).toHaveBeenCalledTimes(2);
    expect(h.color[0][0]).toBeCloseTo(64 / 255);
    h.surface.destroy();
  });

  it('命名色、百分比、HSL 和含 alpha 的十六进制色产生相同通道语义', () => {
    expect(resolveTerrainLight({ color: 'white' }).colorIntensity).toEqual([1, 1, 1, 0.5]);
    expect(resolveTerrainLight({ color: 'rgb(100%,0%,0%)' }).colorIntensity).toEqual([1, 0, 0, 0.5]);
    expect(resolveTerrainLight({ color: 'hsl(120deg 100% 50%)' }).colorIntensity).toEqual([0, 1, 0, 0.5]);
    expect(resolveTerrainLight({ color: '#0f08' }).colorIntensity[3]).toBeCloseTo(68 / 255);
  });
});
