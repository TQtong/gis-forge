import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { RasterTerrainSurface, type SurfaceTile } from '../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts';
import type { TerrainSurfaceSource } from '../../src/packages/scene/src/terrain-surface.ts';
import { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';

const viewport = { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 };
const samplesPerGrid = 65 * 65;
const group = {} as GPUBindGroup;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/**
 * 构造相邻列的已就绪影像区域，独立于实际视锥的最坏情况计数。
 * @param count 显示瓦片数量。
 * @param start 起始显示列。
 * @returns 可直接交给统一地表的瓦片。
 * @example tiles(200)
 */
function tiles(count: number, start = 300): SurfaceTile[] {
  return Array.from({ length: count }, (_, i) => ({
    targetCoord: { z: 10, x: start + i, y: 512 },
    uvScale: [1, 1], uvOffset: [0, 0], entry: { bindGroup: group, fadeProgress: 1 },
  }));
}

/**
 * 运行真实 CPU 网格和 L1 池，拦截设备命令以统计逐帧成本。
 * @returns 可控制时间与版本的绘制环境和观测值。
 * @example const f = fixture(); f.frame(tiles(7));
 */
function fixture() {
  let now = 0, samples = 0, draws = 0, allocations = 0, releases = 0;
  const offsets = new Set<number>();
  const vertices = new Set<GPUBuffer>();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8 });
  vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  const write = vi.fn();
  const device = {
    limits: { minUniformBufferOffsetAlignment: 256 },
    createBindGroupLayout: vi.fn(() => ({})), createRenderPipeline: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})), createBindGroup: vi.fn(() => ({})),
    createBuffer: () => { allocations++; return { destroy: () => { releases++; } }; },
    queue: { writeBuffer: write },
  } as unknown as GPUDevice;
  const pass = {
    setPipeline: vi.fn(), setIndexBuffer: vi.fn(), drawIndexed: () => { draws++; },
    setVertexBuffer: (_slot: number, vertex: GPUBuffer) => { vertices.add(vertex); },
    setBindGroup: (slot: number, _group: GPUBindGroup, values: Uint32Array) => {
      if (slot === 3) { offsets.add(values[0]); }
    },
  } as unknown as GPURenderPassEncoder;
  const source = {
    revision: 0, elevationRange: [0, 1000] as const, exaggeration: 1, hillshade: 0, lightDirection: [0, 0, 1] as const,
    sampleElevation: () => { samples++; return 10; },
  };
  const camera = createCamera25D({ center: [0, 0], zoom: 10, pitch: Math.PI / 4 }).update(0, viewport);
  const surface = new RasterTerrainSurface(device, []);
  return {
    surface, source, write, offsets, vertices,
    frame(visible: SurfaceTile[], dem: TerrainSurfaceSource | null = source) {
      samples = draws = 0;
      offsets.clear(); vertices.clear();
      surface.encode(pass, camera, visible, dem, group, group, 1);
      return { samples, draws, allocations, releases };
    },
    height(column: number) { return surface.sampleElevation((column + 0.5) / 1024 * 360 - 180, -0.1); },
    advance(ms: number) { now += ms; },
  };
}

describe('terrain mesh budget', () => {
  it('draws all 200 images every frame, completes 200 full meshes in 34 frames and settles', () => {
    const f = fixture();
    const visible = tiles(200);
    const first = f.frame(visible);
    expect(first).toMatchObject({ samples: 25350, draws: 200, allocations: 9 });
    expect(f.vertices.size).toBe(7); // 六块新网格加一份共享平地。
    expect(f.offsets.size).toBe(200);
    expect([...f.offsets].every(v => v % 256 === 0)).toBe(true);
    expect(f.height(300)).toBe(10);
    expect(f.height(499)).toBe(0);
    let total = first.samples;
    for (let i = 2; i <= 34; i++) {
      f.advance(16);
      const frame = f.frame(visible);
      total += frame.samples;
      expect(frame.samples).toBeLessThanOrEqual(25350);
      expect(frame.draws).toBe(200);
    }
    expect(total).toBe(845000);
    expect(f.surface.needsRedraw).toBe(true);
    f.advance(125);
    expect(f.height(499)).toBe(0);
    expect(f.frame(visible).samples).toBe(0);
    expect(f.height(499)).toBeCloseTo(5);
    f.advance(125);
    expect(f.frame(visible).samples).toBe(0);
    expect(f.height(499)).toBe(10);
    expect(f.surface.needsRedraw).toBe(false);
    f.surface.destroy();
    f.surface.destroy();
    const end = f.frame(visible);
    expect(end.draws).toBe(0);
    expect(end.releases).toBe(end.allocations);
  });

  it('shares one budget between new and stale meshes without starving the last tile', () => {
    const f = fixture();
    const visible = tiles(13);
    for (let frame = 0; frame < 3; frame++) {
      f.source.revision++;
      expect(f.frame(visible).samples).toBe(6 * samplesPerGrid);
      f.advance(260);
    }
    f.frame(visible);
    expect(f.height(312)).toBe(10);
    f.frame(visible);
    expect(f.frame(visible).samples).toBe(0);
    expect(f.surface.needsRedraw).toBe(false);
    f.surface.destroy();
  });

  it('drops offscreen work, shares world copies and clears the queue when the source is removed', () => {
    const f = fixture();
    f.frame(tiles(7));
    const copies = [...tiles(1, 700), ...tiles(1, 700 + 1024)];
    expect(f.frame(copies)).toMatchObject({ samples: samplesPerGrid, draws: 2 });
    expect(f.height(306)).toBeNull();
    expect(f.vertices.size).toBe(1);
    expect(f.offsets.size).toBe(2);
    f.frame(tiles(20));
    expect(f.frame(tiles(20), null)).toMatchObject({ samples: 0, draws: 20 });
    expect(f.surface.needsRedraw).toBe(false);
    expect(f.height(300)).toBe(0);
    expect(f.frame([]).draws).toBe(0);
    expect(f.height(300)).toBeNull();
    f.surface.destroy();
  });

  it('keeps failed uploads queued for retry without leaking buffers', () => {
    const f = fixture();
    f.write.mockImplementationOnce(() => { throw new TypeError('injected write failure'); });
    expect(() => f.frame(tiles(1))).toThrow(GeoForgeError);
    expect(f.surface.needsRedraw).toBe(true);
    expect(f.frame(tiles(1))).toMatchObject({ samples: samplesPerGrid, draws: 1 });
    expect(f.surface.needsRedraw).toBe(false);
    f.surface.destroy();
    const end = f.frame([]);
    expect(end.releases).toBe(end.allocations);
  });
});
