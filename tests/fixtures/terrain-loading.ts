import { expect, onTestFinished, vi } from 'vitest';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import type { TerrainSurfaceSource } from '../../src/packages/scene/src/terrain-surface.ts';
import { RasterTerrainSurface, type SurfaceTile } from '../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts';

/** 地形测试视口，单位为 CSS 像素，DPR 为 1。 */
export const terrainViewport = { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 };

/**
 * 提供就绪的影像绑定，让地形调度只受可见集合和网格预算影响。
 * @param z 瓦片层级。
 * @param x 含世界副本偏移的连续列。
 * @param y 北向 XYZ 行。
 * @returns 可交给生产地表编码器的瓦片。
 * @example surfaceTile(10, 300, 512)
 */
export function surfaceTile(z: number, x: number, y: number): SurfaceTile {
  return {
    targetCoord: { z, x, y }, uvScale: [1, 1], uvOffset: [0, 0],
    entry: { bindGroup: {} as GPUBindGroup, fadeProgress: 1 },
  };
}

/**
 * 运行真实地表调度、网格生成和查询，仅在设备边界记录绘制命令。
 * @param sample 输入的原始高程函数，单位米，null 表示当前缺少 DEM。
 * @param camera 透视相机，默认使用 z10 测试视图。
 * @returns 可控制时间和数据版本的地表，以及按连续瓦片坐标查询高程的工具。
 * @example const f = terrainLoading(() => 1200); f.frame(0, [surfaceTile(10, 300, 512)]);
 */
export function terrainLoading(sample: TerrainSurfaceSource['sampleElevation'], camera: CameraState =
  createCamera25D({ center: [0, 0], zoom: 10, pitch: Math.PI / 4 }).update(0, terrainViewport)) {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8 });
  const device = {
    limits: { minUniformBufferOffsetAlignment: 256 },
    createBuffer: vi.fn(() => ({ destroy: vi.fn() })), createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})), createBindGroup: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})), queue: { writeBuffer: vi.fn() },
  } as unknown as GPUDevice;
  const group = {} as GPUBindGroup;
  const surface = new RasterTerrainSurface(device, [], undefined, 'bgra8unorm');
  onTestFinished(() => { surface.destroy(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const source = {
    sampleElevation: sample, revision: 0, exaggeration: 1, hillshade: 0,
    lightDirection: [0, 0, 1], elevationRange: [-12000, 9000],
  } satisfies TerrainSurfaceSource;

  /**
   * 每帧新建通道以匹配宿主的调用顺序，同时保留网格队列和上一帧的过渡状态。
   * @param time 单调时钟，毫秒。
   * @param tiles 本帧有纹理的可见瓦片。
   * @returns 每次 drawIndexed 提交的索引数。
   * @example frame(16, tiles)
   */
  function frame(time: number, tiles: readonly SurfaceTile[]): number[] {
    now = time;
    const counts: number[] = [];
    const pass = {
      setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(),
      drawIndexed: (count: number) => { counts.push(count); },
    } as unknown as GPURenderPassEncoder;
    surface.encode(pass, camera, tiles, source, group, group, 1);
    return counts;
  }

  /**
   * 用墨卡托反投影构造经纬度，从公开接口查询最近一帧地表。
   * @param z 查询使用的坐标层级，可与覆盖层级不同。
   * @param x 连续列，小数部分为瓦片内横向位置。
   * @param y 连续行，小数部分为瓦片内纵向位置。
   * @returns 非空且有限的已绘制高程，米。
   * @example height(10, 300.5, 512.5)
   */
  function height(z: number, x: number, y: number): number {
    const n = 2 ** z;
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
    const value = surface.sampleElevation(x / n * 360 - 180, lat);
    expect(Number.isFinite(value), `missing rendered height at ${z}/${x}/${y}`).toBe(true);
    return value!;
  }
  return { frame, height, source, surface };
}
