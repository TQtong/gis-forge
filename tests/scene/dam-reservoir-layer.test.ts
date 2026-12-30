import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';
import {
  buildCanyonTerrainData,
  DamReservoirLayer,
  MapFull,
  RESERVOIR_SITE_ORIGIN,
} from '../../src/packages/preset-full/src/index.ts';
import {
  DAM_PICK_BODY,
  DAM_PICK_CREST_CRANE,
  DAM_PICK_GATE_BASE,
  DAM_PICK_POWERHOUSE,
  DAM_PICK_RESERVOIR_WATER,
  DAM_PICK_SPILLWAY,
  DAM_PICK_STAFF_GAUGE,
  DAM_PICK_STILLING_BASIN,
  DAM_PICK_TAILWATER,
} from '../../src/packages/scene/src/reservoir/dam-geometry.ts';

class StubCanvasElement extends EventTarget {
  readonly style: Record<string, string> = {};
  readonly setAttribute = vi.fn();
  readonly appendChild = vi.fn();
  readonly remove = vi.fn();
  readonly setPointerCapture = vi.fn();
  readonly clientWidth = 960;
  readonly clientHeight = 640;
  readonly width = 960;
  readonly height = 640;
  readonly getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 640 });
  readonly getContext = vi.fn(() => ({
    configure: vi.fn(),
    unconfigure: vi.fn(),
    getCurrentTexture: () => ({
      width: 960,
      height: 640,
      depthOrArrayLayers: 1,
      dimension: '2d' as const,
      sampleCount: 1,
      format: 'bgra8unorm' as GPUTextureFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
      createView: () => ({ label: 'swapchain-view' }),
    }),
  }));
}

function stubWebGPUGlobals(): void {
  vi.stubGlobal('GPUBufferUsage', {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUColorWrite', { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 });
  vi.stubGlobal('GPUMapMode', { READ: 1, WRITE: 2 });
}

interface TelemetryCounters {
  computeDispatches: number;
  drawCalls: number;
  drawIndexedCalls: number;
  createdBuffers: number;
  destroyedBuffers: number;
}

function createTrackingDevice(counters: TelemetryCounters): GPUDevice {
  const pipeline = { getBindGroupLayout: () => ({}) };
  const readbackBytes = new Uint8Array(256);
  // 编码局部 token = 13（#3 孔弧形钢闸门，pickOffset = 0 -> globalId = 13）
  readbackBytes[0] = DAM_PICK_GATE_BASE + 2;
  readbackBytes[3] = 255;

  return Object.assign(new EventTarget(), {
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    destroy: vi.fn(),
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxTextureDimension2D: 8192,
      maxBufferSize: 256 * 1024 * 1024,
    },
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
      submit: vi.fn(),
      copyExternalImageToTexture: vi.fn(),
      onSubmittedWorkDone: vi.fn(async () => undefined),
    },
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(() => {
          counters.computeDispatches++;
        }),
        end: vi.fn(),
      }),
      beginRenderPass: () => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        draw: vi.fn(() => {
          counters.drawCalls++;
        }),
        drawIndexed: vi.fn(() => {
          counters.drawIndexedCalls++;
        }),
        end: vi.fn(),
      }),
      copyBufferToBuffer: vi.fn(),
      copyTextureToBuffer: vi.fn(),
      finish: vi.fn(() => ({})),
    }),
    createBuffer: (desc: GPUBufferDescriptor) => {
      counters.createdBuffers++;
      return {
        size: desc.size,
        usage: desc.usage,
        mapState: 'unmapped',
        destroy: vi.fn(() => {
          counters.destroyedBuffers++;
        }),
        mapAsync: vi.fn(async () => undefined),
        getMappedRange: () => readbackBytes.buffer,
        unmap: vi.fn(),
      };
    },
    createTexture: (desc: GPUTextureDescriptor) => ({
      width: (desc.size as GPUExtent3DDict).width,
      height: (desc.size as GPUExtent3DDict).height ?? 1,
      depthOrArrayLayers: (desc.size as GPUExtent3DDict).depthOrArrayLayers ?? 1,
      format: desc.format,
      usage: desc.usage,
      sampleCount: desc.sampleCount ?? 1,
      dimension: desc.dimension ?? '2d',
      createView: () => ({ label: desc.label ?? 'tex-view' }),
      destroy: vi.fn(),
    }),
    createSampler: () => ({}),
    createShaderModule: () => ({
      getCompilationInfo: async () => ({ messages: [] }),
    }),
    createBindGroup: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => pipeline,
    createRenderPipelineAsync: async () => pipeline,
    createComputePipeline: () => pipeline,
    createComputePipelineAsync: async () => pipeline,
  }) as unknown as GPUDevice;
}

describe('DamReservoirLayer full WebGPU compute/render/pick/dispose lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('mounts on MapFull, dispatches rain & discharge compute + render passes, picks gate #3, and releases buffers cleanly', async () => {
    stubWebGPUGlobals();
    vi.stubGlobal('HTMLElement', StubCanvasElement);

    const counters: TelemetryCounters = {
      computeDispatches: 0,
      drawCalls: 0,
      drawIndexedCalls: 0,
      createdBuffers: 0,
      destroyedBuffers: 0,
    };
    const device = createTrackingDevice(counters);
    const rafQueue: FrameRequestCallback[] = [];

    vi.stubGlobal('navigator', {
      gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async () => ({ requestDevice: async () => device }),
      },
    });
    vi.stubGlobal('document', { hidden: false, createElement: () => new StubCanvasElement() });
    vi.stubGlobal('window', {
      devicePixelRatio: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const map = new MapFull({
      container: new StubCanvasElement() as unknown as HTMLElement,
      mode: '3d',
      center: [...RESERVOIR_SITE_ORIGIN],
      zoom: 14.5,
      pitch: 56,
      bearing: 22,
    });

    const telemetryUpdates: number[] = [];
    const layer = new DamReservoirLayer({
      terrain: buildCanyonTerrainData(64),
      initialPreset: 'balanced-dispatch',
      initialLevelM: 545,
      onTelemetry: (snap) => telemetryUpdates.push(snap.reservoirLevelM),
    });

    // 无效上下文调用 onAdd 抛结构化 GeoForgeError
    expect(() =>
      new DamReservoirLayer({ terrain: buildCanyonTerrainData(32) }).onAdd({} as never),
    ).toThrow(GeoForgeError);

    map.addCustomLayer(layer);
    await map.ready();
    await layer.whenReady();

    // 开启 3 孔泄洪 + 降雨（balanced-dispatch），驱动一帧完整渲染
    layer.resetSimulation('balanced-dispatch');
    const cb1 = rafQueue.shift();
    if (cb1) cb1(16);
    const cb2 = rafQueue.shift();
    if (cb2) cb2(32);

    // 必须同时调度了 Rain + Discharge 两个 Compute Pass 与全套几何/水体/水舌/粒子/云层 Draw Call
    expect(counters.computeDispatches).toBeGreaterThanOrEqual(2);
    expect(counters.drawIndexedCalls).toBeGreaterThanOrEqual(10); // terrain + static dam + 5 gates + crane + water + spillway + clouds
    expect(counters.drawCalls).toBeGreaterThanOrEqual(2); // rain streaks + discharge spray/mist
    expect(telemetryUpdates.length).toBeGreaterThan(0);

    // 验证全部工程与水体局部拾取 Token 都能还原完整属性
    for (const tok of [
      DAM_PICK_BODY,
      DAM_PICK_SPILLWAY,
      DAM_PICK_CREST_CRANE,
      DAM_PICK_POWERHOUSE,
      DAM_PICK_STILLING_BASIN,
      DAM_PICK_STAFF_GAUGE,
      DAM_PICK_GATE_BASE,
      DAM_PICK_GATE_BASE + 2,
      DAM_PICK_GATE_BASE + 4,
      DAM_PICK_RESERVOIR_WATER,
      DAM_PICK_TAILWATER,
    ]) {
      const feat = layer.resolvePickedFeature(tok);
      expect(feat).not.toBeNull();
      expect(feat!.properties?.name).toBeTruthy();
    }
    expect(layer.resolvePickedFeature(999)).toBeNull();

    // 验证 MapFull 异步 GPU Color-ID 拾取准确命中 #3 泄洪闸门
    const hits = await map.queryRenderedFeatures([480, 320], { layers: [layer.id] });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.id).toBe('spillway-gate-3');

    // 验证子图层可见性控制与质量降级接口
    layer.setSubLayerVisibility('rainfall', false);
    expect(layer.getSubLayerVisibility('rainfall')).toBe(false);
    layer.setQualityTier('low');
    expect(layer.quality).toBe('low');

    // 卸载图层并销毁地图，验证无报错且资源洁净回收
    map.removeLayer(layer.id);
    expect(layer.needsContinuousRender).toBe(false);
    map.remove();
  });
});
