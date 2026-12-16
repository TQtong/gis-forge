import { afterEach, expect, it, vi } from 'vitest';
import { projectTerrainPoint, terrainPixelSpace } from '../../src/packages/camera-25d/src/terrain-camera.ts';
import type { RasterTileLayer } from '../../src/packages/layer-tile-raster/src/index.ts';
import { createMap } from '../preset-25d/map-fixture.ts';
import { terrainViewport } from '../fixtures/terrain-loading.ts';

const center: [number, number] = [113.7086, 32.542];
const { width, height } = terrainViewport;
/** 用同一真实地形图层调整夸张倍数，触发两次独立的高程版本变化。 */
const sourceMetres = 200;
/** 目标和相机眼点分别落在相邻的两块 20 级瓦片，限定数据范围以隔离远景加载。 */
const imagery = [[20, 855488, 423952], [20, 855487, 423952]] as const;
/** 每次推进 25 毫秒，覆盖 250 毫秒网格过渡的起点、中间和终点。 */
const stepMs = 25;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * 接入预设已经持有的设备和交换链，仅替代网络与 WebGPU 边界。
 * @param canvas 预设初始化时创建的模拟画布
 * @returns 实际提交给顶点着色器的相机矩阵副本及绘制记录
 * @example const gpu = await recordDevice(canvas);
 */
async function recordDevice(canvas: Awaited<ReturnType<typeof createMap>>['canvas']) {
  vi.stubGlobal('GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 });
  vi.stubGlobal('GPUTextureUsage', { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUMapMode', { READ: 1, WRITE: 2 });
  vi.stubGlobal('fetch', async (url: string) => imagery.some(tile => url.endsWith('/' + tile.join('/')))
    ? new Response('image', { headers: { 'Content-Type': 'image/jpeg' } })
    : new Response(null, { status: 404 }));
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: vi.fn() }));

  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter!.requestDevice();
  const swapchain = canvas.getContext.mock.results[0].value;
  Object.assign(swapchain, { getCurrentTexture: () => ({ width, height, createView: () => ({}) }) });

  // 矩阵来自实际上传而非帧末重新计算。相机对象池会复用底层数组，必须在写入时复制。
  const matrices: Float32Array[] = [];
  const queue = {
    writeBuffer(buffer: GPUBuffer, _offset: number, data: ArrayBuffer, start: number, size: number) {
      if (buffer.size === 64 && size === 64 && data instanceof ArrayBuffer) {
        matrices.push(new Float32Array(data, start, 16).slice());
      }
    },
    submit: vi.fn(), copyExternalImageToTexture: vi.fn(), onSubmittedWorkDone: vi.fn(async () => undefined),
  };
  const draw = vi.fn();
  const pipeline = { getBindGroupLayout: () => ({}) };
  Object.assign(device, {
    queue, limits: { minUniformBufferOffsetAlignment: 256, maxTextureDimension2D: 8192, maxBufferSize: 256 * 1024 * 1024 },
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline: vi.fn(), setBindGroup: vi.fn(), setIndexBuffer: vi.fn(),
        setVertexBuffer: vi.fn(), drawIndexed: draw, end: vi.fn(),
      }),
      finish: () => ({}), copyBufferToBuffer: vi.fn(),
    }),
    createBuffer: ({ size, usage }: GPUBufferDescriptor) => ({
      size, usage, getMappedRange: () => new ArrayBuffer(size), unmap: vi.fn(), mapAsync: vi.fn(async () => undefined), destroy: vi.fn(),
    }),
    createTexture: () => ({ width, height, createView: () => ({}), destroy: vi.fn() }),
    createSampler: () => ({}), createBindGroup: () => ({}), createBindGroupLayout: () => ({}),
    createShaderModule: () => ({}), createPipelineLayout: () => ({}),
    createRenderPipeline: () => pipeline, createRenderPipelineAsync: async () => pipeline,
  });
  return { matrices, draw };
}

it('z22 地表高程从 220 米升至 240 米再回落时，提交的相机始终对准同帧地表并保留净空', async () => {
  const { map, canvas } = await createMap({ center, zoom: 22, pitch: 77.9, bearing: 124.5 });
  try {
    const gpu = await recordDevice(canvas);
    map.useTerrain(() => sourceMetres);
    const terrain = map.scene.layers.get('mountain')!;
    terrain.setPaintProperty('terrain-exaggeration', 220 / sourceMetres);
    map.addSource('image', { type: 'raster', tiles: ['https://fixture.invalid/{z}/{x}/{y}'], maxzoom: 20 });
    map.addLayer({ id: 'ground', source: 'image', type: 'raster' });
    const raster = map.scene.layers.get('ground') as RasterTileLayer;
    await raster.whenReady?.();
    for (const tile of imagery) raster.requireTile(tile[0], tile[1], tile[2]);
    await raster.waitForIdle();
    const encode = vi.spyOn(raster, 'encode');
    let now = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    /**
     * 沿预设实际注册的帧回调推进，不在断言时调用会重建相机的 map.project。
     * @returns 目标经纬度的显示高程、同帧投影误差及相机距眼下地表的垂直净空
     * @example const observation = frame();
     */
    function frame() {
      now += stepMs;
      gpu.matrices.length = 0;
      gpu.draw.mockClear();
      encode.mockClear();
      const tick = vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0];
      tick(now);
      expect(encode).toHaveBeenCalledOnce();
      expect(gpu.draw).toHaveBeenCalled();
      expect(gpu.matrices).toHaveLength(1);

      const camera = encode.mock.calls[0][1];
      const sample = (lng: number, lat: number) => raster.querySurfaceElevation(lng, lat);
      const visible = sample(...center);
      expect(visible).not.toBeNull();
      const screen = projectTerrainPoint({ ...camera, vpMatrix: gpu.matrices[0] }, width, height, center, sample);

      // 用正交视图基转置恢复眼点相对位置，安全距必须按眼下而非目标点的地表检查。
      const v = camera.viewMatrix;
      const x = -(v[0] * v[12] + v[1] * v[13] + v[2] * v[14]);
      const y = -(v[4] * v[12] + v[5] * v[13] + v[6] * v[14]);
      const below = sample(...terrainPixelSpace(camera).toLngLat(x, y));
      expect(below).not.toBeNull();
      return { visible: visible!, clearance: camera.altitude - below!, error: Math.hypot(screen[0] - width / 2, screen[1] - height / 2) };
    }

    // 根据实际绘制的网格数预留每帧六块的刷新预算，再额外保留一轮过渡时间。
    frame();
    const frames = Math.ceil(gpu.draw.mock.calls.length / 6) + Math.ceil(250 / stepMs) + 2;
    for (let i = 0; i < frames; i++) frame();
    expect(raster.querySurfaceElevation(...center)).toBeCloseTo(220, 3);
    for (const target of [240, 220]) {
      terrain.setPaintProperty('terrain-exaggeration', target / sourceMetres);
      const observations = Array.from({ length: frames }, frame);
      expect(observations.some(f => f.visible > 221 && f.visible < 239)).toBe(true);
      expect(observations.at(-1)!.visible).toBeCloseTo(target, 3);
      expect.soft(Math.max(...observations.map(f => f.error)), `目标 ${target} 米，中心误差（CSS px）`).toBeLessThan(1);
      expect.soft(Math.min(...observations.map(f => f.clearance)), `目标 ${target} 米，垂直净空（米）`).toBeGreaterThanOrEqual(5 - 1e-3);
    }

    // 两次相机计算不能跨过允许业务跳转的事件。即使新中心没有影像，调度和编码也要在同一视角。
    const destination: [number, number] = [center[0] + 0.1, center[1]];
    const update = vi.spyOn(raster, 'onUpdate');
    map.once('prerender', () => map.jumpTo({ center: destination }));
    encode.mockClear();
    now += stepMs;
    vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](now);
    expect(update).toHaveBeenCalledOnce();
    expect(encode).toHaveBeenCalledOnce();
    expect(update.mock.calls[0][1].center).toEqual(destination);
    expect(encode.mock.calls[0][1].center).toEqual(destination);
  } finally {
    map.remove();
  }
});
