import { afterEach, expect, it, vi } from 'vitest';
import { constrainCameraToTerrain, createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import type { TileCoord } from '../../src/packages/core/src/types/tile.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import { createTerrainElevationLayer, type TerrainElevationLayer } from '../../src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts';
import type { QuantizedMeshRaw } from '../../src/packages/layer-cesium-terrain/src/quantized-mesh-decoder.ts';
import { computeRasterCoveringTiles } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { RasterTerrainSurface, type SurfaceTile } from '../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts';
import { surfaceTile, terrainViewport } from '../fixtures/terrain-loading.ts';

const ZOOM = 10;
const DEG_PER_PIXEL = 360 / (512 * 2 ** ZOOM);
const GRID_SAMPLES = 65 * 65;
const VISIBLE_COUNT = 118;
const CHANGED_POINT = [116.47705078125, 39.30029918615029] as const;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * 构造覆盖完整 TMS 数据块的两个真实量化三角形，排除高程本身的空间起伏。
 * @param height 未夸张的米制高程。
 * @returns 可以直接交给生产采样器的瓦片。
 * @example plateau(1000)
 */
function plateau(height: number): QuantizedMeshRaw {
  return {
    header: {
      centerX: 0, centerY: 0, centerZ: 0, minimumHeight: height, maximumHeight: height,
      boundingSphereCenter: [0, 0, 0], boundingSphereRadius: 1, horizonOcclusionPoint: [0, 0, 0],
    },
    vertexCount: 4, uArray: new Uint16Array([0, 32767, 0, 32767]), vArray: new Uint16Array([0, 0, 32767, 32767]),
    hArray: new Uint16Array(4), triangleIndices: new Uint16Array([0, 1, 2, 1, 3, 2]),
    westIndices: new Uint16Array([0, 2]), eastIndices: new Uint16Array([1, 3]),
    southIndices: new Uint16Array([0, 1]), northIndices: new Uint16Array([2, 3]),
    octNormals: null, waterMask: null, metadata: null,
  };
}

/**
 * 固定轨道与地形范围，只修改中心经度，保持实际透视裁剪和细分滞回。
 * @param pixels 向东平移的 CSS 像素。
 * @returns 用于地理 DEM 与墨卡托影像覆盖的同一帧相机。
 * @example view(1)
 */
function view(pixels: number): CameraState {
  const camera = createCamera25D({
    center: [116.3974 + pixels * DEG_PER_PIXEL, 39.9093], zoom: ZOOM, pitch: 80 * Math.PI / 180, bearing: 0,
  });
  return constrainCameraToTerrain(camera.update(0, terrainViewport), terrainViewport, () => 1800, [-21600, 16200]);
}

/**
 * 等待当前一批异步瓦片的回调和 finally 清理完成。
 * @returns 下一轮事件循环的完成信号。
 * @example await settleBatch()
 */
function settleBatch(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * 以实际绘制绑定识别每个位置的顶点句柄，同时区分几何上传和每帧的 Uniform 更新。
 * @param layer 保留动态版本、空间变更信息及正式采样函数的地形图层。
 * @returns 可推进到静止帧的地表、按位置记录的句柄与上传列表。
 * @example const gpu = observeSurface(layer)
 */
function observeSurface(layer: TerrainElevationLayer) {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8 });
  const vertices = new Set<GPUBuffer>();
  const uploads: GPUBuffer[] = [];
  const device = {
    createBuffer: ({ usage }: GPUBufferDescriptor) => {
      const buffer = { destroy: vi.fn() } as unknown as GPUBuffer;
      if (usage & GPUBufferUsage.VERTEX) vertices.add(buffer);
      return buffer;
    },
    createBindGroupLayout: vi.fn(() => ({})), createPipelineLayout: vi.fn(() => ({})), createBindGroup: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})),
    queue: { writeBuffer: (buffer: GPUBuffer) => { if (vertices.has(buffer)) uploads.push(buffer); } },
  } as unknown as GPUDevice;
  const surface = new RasterTerrainSurface(device, [], undefined, 'bgra8unorm');
  const group = {} as GPUBindGroup;
  const bound = new Map<string, GPUBuffer>();

  /**
   * 对同一可见集合持续编码，直到采样队列和过渡均结束。上限覆盖 118 块按每帧六块分批和 250 ms 动画。
   * @param camera 当前透视相机。
   * @param tiles 已具备影像绑定的可见集合。
   * @param finishFrame 可选的逐帧观测清理回调，防止保留整轮采样的 spy 参数。
   * @returns 更新本轮的上传列表和最终绘制句柄。
   * @example settle(camera, tiles)
   */
  function settle(camera: CameraState, tiles: SurfaceTile[], finishFrame?: () => void): void {
    for (let frame = 0; frame < 64; frame++) {
      bound.clear();
      const pass = {
        setPipeline: vi.fn(), setBindGroup: vi.fn(), setIndexBuffer: vi.fn(), drawIndexed: vi.fn(),
        setVertexBuffer: (_slot: number, vertex: GPUBuffer) => {
          const { z, x, y } = tiles[bound.size].targetCoord;
          bound.set(`${z}/${x}/${y}`, vertex);
        },
      } as unknown as GPURenderPassEncoder;
      surface.encode(pass, camera, tiles, layer, group, group, 1);
      finishFrame?.();
      now += 16;
      if (!surface.needsRedraw) break;
    }
    expect(surface.needsRedraw).toBe(false);
    expect(bound.size).toBe(VISIBLE_COUNT);
  }
  return { surface, bound, uploads, settle };
}

/**
 * 将生产覆盖转换为具有就绪影像绑定的显示瓦片。
 * @param c 墨卡托显示坐标。
 * @returns 可提交给地表的影像瓦片。
 * @example toSurfaceTile({ z: 11, x: 1686, y: 780 })
 */
function toSurfaceTile(c: TileCoord): SurfaceTile {
  return surfaceTile(c.z, c.x, c.y);
}

it('向东平移一个像素时，仅重采新增两块地理 DEM 涉及的两块显示网格', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ maxzoom: 14, scheme: 'tms' }));
  const layer = createTerrainElevationLayer({
    id: 'terrain', source: 'dem', url: 'https://terrain.invalid/', exaggeration: 1.8, maxZoom: 14,
  });
  const load = vi.spyOn(layer.provider, 'loadTile').mockResolvedValue(plateau(1000));
  const gpu = observeSurface(layer);
  const { width, height } = terrainViewport;
  try {
    layer.onAdd({ canvasSize: [width, height] });
    await layer.provider.initialize();
    const initial = view(0);
    // 保留每批六个请求的生产调度和采样器安装过程，不在测试中直接构造地形缓存。
    for (let batch = 0; batch < 64; batch++) {
      layer.onUpdate(0, initial);
      await settleBatch();
      if (layer.isLoaded) break;
    }
    expect(layer.isLoaded).toBe(true);
    const previous = computeRasterCoveringTiles(initial, width, height, 1, 25);
    expect(previous).toHaveLength(VISIBLE_COUNT);
    gpu.settle(initial, previous.map(toSurfaceTile));
    const before = new Map(gpu.bound);
    expect(new Set(before.values()).size).toBe(VISIBLE_COUNT);
    expect(gpu.surface.sampleElevation(...CHANGED_POINT)).toBeCloseTo(1800);

    const moved = view(1);
    const current = computeRasterCoveringTiles(moved, width, height, 1, 25, previous);
    expect(new Set(current.map(c => `${c.z}/${c.x}/${c.y}`))).toEqual(new Set(before.keys()));
    const tiles = current.map(toSurfaceTile);
    load.mockClear().mockResolvedValue(plateau(1400));
    gpu.uploads.length = 0;

    // 先同步完成移动帧，新增 DEM 在本帧结束后才可见。只统计地表采样，不计相机等其他查询。
    let samples = 0;
    const sample = layer.sampleElevation.bind(layer);
    const spy = vi.spyOn(layer, 'sampleElevation').mockImplementation((lng, lat, mode) => {
      if (mode === 'surface') samples++;
      return sample(lng, lat, mode);
    });
    layer.onUpdate(0, moved);
    gpu.settle(moved, tiles, () => spy.mockClear());
    expect(samples).toBe(0);
    await settleBatch();
    expect(layer.isLoaded).toBe(true);
    expect(load.mock.calls.map(([z, x, y]) => `${z}/${x}/${y}`).sort()).toEqual(['12/6746/2942', '12/6746/2943']);

    layer.onUpdate(0, moved);
    gpu.settle(moved, tiles, () => spy.mockClear());
    expect(gpu.surface.sampleElevation(...CHANGED_POINT)).toBeCloseTo(2520);
    expect(gpu.surface.sampleElevation(...moved.center)).toBeCloseTo(1800);
    for (const [key, buffer] of before) expect(gpu.bound.get(key), key).toBe(buffer);

    // 两块 TMS 经、纬跨度各外扩 1/8 后，仅与下列两块墨卡托网格相交。
    expect(gpu.uploads).toHaveLength(2);
    for (const key of ['11/1686/779', '11/1686/780']) {
      expect(gpu.uploads.includes(before.get(key)!)).toBe(true);
    }
    expect(samples).toBe(2 * GRID_SAMPLES);
    // 相同夸张倍数和非零透明度变化不改几何。真实夸张变化则必须影响所有可见位置。
    const revision = layer.revision;
    layer.setPaintProperty('terrain-exaggeration', 1.8);
    layer.setPaintProperty('terrain-opacity', 0.6);
    expect(layer.revision).toBe(revision);
    layer.setPaintProperty('terrain-exaggeration', 2);
    expect(gpu.surface.prepare(tiles, layer)).toBe(VISIBLE_COUNT);
    const next = layer.revision;
    layer.setPaintProperty('terrain-opacity', 0);
    expect(layer.affectsTileSince?.(current[0], next)).toBe(true);
  } finally {
    gpu.surface.destroy();
    layer.onRemove();
  }
}, 30000);
