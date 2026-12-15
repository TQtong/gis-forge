import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { createTerrainElevationLayer } from '../../src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts';
import { computeGeographicCoveringTiles } from '../../src/packages/layer-cesium-terrain/src/geographic-tile-scheduler.ts';
import { RasterTerrainSurface } from '../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts';

const viewport = { width: 1024, height: 512, physicalWidth: 1024, physicalHeight: 512, pixelRatio: 1 };
const options = { viewportWidth: 1024, viewportHeight: 512, minZoom: 0, maxZoom: 14, minElevation: 0, maxElevation: 0 };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('2.5D terrain across the antimeridian', () => {
  it.each([-179.99, 179.99])('requests both sides once, using legal geographic columns near %f°', async lng => {
    const camera = createCamera25D({ center: [lng, 0], zoom: 10, pitch: Math.PI / 4 }).update(0, viewport);
    const available = { isTileAvailable: vi.fn((z: number, x: number) => x >= 0 && x < 2 ** (z + 1)) };
    const cover = computeGeographicCoveringTiles(camera, available, { ...options, wrapX: true });
    expect(cover.some(t => t.x < 0 || t.x >= 2 ** (t.z + 1))).toBe(true);
    expect(cover.length).toBeLessThanOrEqual(128);
    expect(computeGeographicCoveringTiles(camera, available, options)
      .every(t => t.x >= 0 && t.x < 2 ** (t.z + 1))).toBe(true);
    for (const [z, x] of available.isTileAvailable.mock.calls) {
      expect(x >= 0 && x < 2 ** (z + 1)).toBe(true);
    }

    // 模拟等高的两个三角形；规范化与插值使用正式的 DEM 调度器和采样器。
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ maxzoom: 14, tiles: ['{z}/{x}/{y}.terrain'] })));
    const layer = createTerrainElevationLayer({ id: 'dem', source: 'dem', url: 'https://terrain.example/' });
    const load = vi.spyOn(layer.provider, 'loadTile').mockResolvedValue({
      header: { minimumHeight: 100, maximumHeight: 100 }, vertexCount: 4,
      uArray: new Uint16Array([0, 32767, 0, 32767]), vArray: new Uint16Array([0, 0, 32767, 32767]),
      hArray: new Uint16Array(4), triangleIndices: new Uint16Array([0, 1, 2, 1, 3, 2]),
    } as Awaited<ReturnType<typeof layer.provider.loadTile>>);
    layer.onAdd({ canvasSize: [1024, 512] });
    await layer.provider.initialize();
    for (let i = 0; i < 24; i++) {
      layer.onUpdate(1 / 60, camera);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    for (const [z, x] of load.mock.calls) { expect(x >= 0 && x < 2 ** (z + 1)).toBe(true); }
    expect(new Set(load.mock.calls.map(args => args.join('/'))).size).toBe(load.mock.calls.length);
    for (const x of [-180.01, -179.99, 179.99, 180.01]) { expect(layer.sampleElevation(x, 0)).toBeCloseTo(100); }
    expect(layer.sampleElevation(NaN, 0)).toBeNull();
    layer.onRemove();
    expect(layer.sampleElevation(179.99, 0)).toBeNull();
  });

  it('uses normalized sample positions while retaining distinct GPU origins', () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8 });
    vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
    const origins: number[] = [];
    const device = {
      createBindGroupLayout: vi.fn(() => ({})), createRenderPipeline: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})), createBindGroup: vi.fn(() => ({})), createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      queue: { writeBuffer: (_buffer: GPUBuffer, _offset: number, data: ArrayBuffer | ArrayBufferView) => {
        if (data instanceof ArrayBuffer && data.byteLength === 64) { origins.push(new Float32Array(data)[0]); }
      } },
    } as unknown as GPUDevice;
    const pass = {
      setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(), drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const camera = createCamera25D({ center: [-180, 0], zoom: 4, pitch: Math.PI / 4 }).update(0, viewport);
    const surface = new RasterTerrainSurface(device, []);
    const group = {} as GPUBindGroup;
    const tiles = [-1, 0].map(x => ({
      targetCoord: { z: 4, x, y: 8 }, uvScale: [1, 1] as const, uvOffset: [0, 0] as const,
      entry: { bindGroup: group, fadeProgress: 1 },
    }));
    const source = {
      revision: 0, exaggeration: 1, hillshade: 0, lightDirection: [0, 0, 1] as const, elevationRange: [0, 360] as const,
      sampleElevation: (lng: number) => lng >= -180 && lng < 180 ? lng + 180 : null,
    };
    surface.encode(pass, { ...camera, center: [-180, 0] }, tiles, source, group, group, 1);
    expect(origins).toEqual([-512, 0]);
    expect(surface.sampleElevation(179, -1)).toBeCloseTo(359);
    expect(surface.sampleElevation(-181, -1)).toBeCloseTo(359);
    expect(surface.sampleElevation(-179, -1)).toBeCloseTo(1);
    expect(surface.sampleElevation(180, -1)).toBeCloseTo(0);
    surface.destroy();
    expect(surface.sampleElevation(179, -1)).toBeNull();
  });
});
