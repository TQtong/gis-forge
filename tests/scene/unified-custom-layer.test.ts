import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MapFull,
  GeoForgeError,
  isUnifiedCustomLayer,
  type UnifiedCustomLayer,
} from '../../src/packages/preset-full/src/index.ts';
import type { CameraState, Feature } from '../../src/packages/core/src/types/index.ts';
import type { LayerContext, UnifiedStyle } from '../../src/packages/scene/src/index.ts';
import {
  createDepthManager,
  createGPUMemoryTracker,
  createPipelineCache,
  createShaderAssembler,
  createUniformLayoutBuilder,
  UnifiedFrame,
} from '../../src/packages/gpu/src/index.ts';
import { createRenderResourceScope } from '../../src/packages/runtime/src/index.ts';

/** Minimal DOM/canvas stub matching MapFull test requirements. */
class StubCanvasElement extends EventTarget {
  readonly style: Record<string, string> = {};
  readonly setAttribute = vi.fn();
  readonly appendChild = vi.fn();
  readonly remove = vi.fn();
  readonly setPointerCapture = vi.fn();
  readonly clientWidth = 800;
  readonly clientHeight = 600;
  readonly width = 800;
  readonly height = 600;
  readonly getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  readonly getContext = vi.fn(() => ({
    configure: vi.fn(),
    unconfigure: vi.fn(),
    getCurrentTexture: () => ({
      width: 800,
      height: 600,
      depthOrArrayLayers: 1,
      dimension: '2d' as const,
      sampleCount: 1,
      format: 'bgra8unorm' as GPUTextureFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
      createView: () => ({ label: 'swapchain-view' }),
    }),
  }));
}

/**
 * Create a lightweight WebGPU device stub that records compute/render pass execution order
 * and supports deterministic RGB8 identity texture readback for picking tests.
 *
 * @param events - Ordered timeline log filled during command encoding
 * @param pickPixel - Optional `[r, g, b, a]` pixel bytes returned on texture readback
 * @returns Stub GPUDevice
 */
function createStubDevice(events: string[], pickPixel: readonly [number, number, number, number] = [0, 0, 0, 0]): GPUDevice {
  let stagedReadback = new Uint8Array(256);
  for (let i = 0; i < stagedReadback.length; i += 4) {
    stagedReadback[i] = pickPixel[0];
    stagedReadback[i + 1] = pickPixel[1];
    stagedReadback[i + 2] = pickPixel[2];
    stagedReadback[i + 3] = pickPixel[3];
  }
  const pipeline = { getBindGroupLayout: () => ({}) };
  return Object.assign(new EventTarget(), {
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    destroy: vi.fn(),
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxTextureDimension2D: 8192,
      maxBufferSize: 256 * 1024 * 1024,
    },
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
      submit: vi.fn(() => {
        events.push('submit');
      }),
      copyExternalImageToTexture: vi.fn(),
      onSubmittedWorkDone: vi.fn(async () => undefined),
    },
    createCommandEncoder: () => ({
      beginComputePass: () => {
        events.push('beginComputePass');
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          dispatchWorkgroups: vi.fn(),
          end: vi.fn(() => events.push('endComputePass')),
        };
      },
      beginRenderPass: (desc?: { label?: string }) => {
        events.push(`beginRenderPass:${desc?.label ?? 'unnamed'}`);
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          draw: vi.fn(),
          drawIndexed: vi.fn(),
          end: vi.fn(() => events.push(`endRenderPass:${desc?.label ?? 'unnamed'}`)),
        };
      },
      copyBufferToBuffer: vi.fn(),
      copyTextureToBuffer: vi.fn(),
      finish: vi.fn(() => ({})),
    }),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      size: desc.size,
      usage: desc.usage,
      mapState: 'unmapped',
      destroy: vi.fn(),
      mapAsync: vi.fn(async () => undefined),
      getMappedRange: () => stagedReadback.buffer,
      unmap: vi.fn(),
    }),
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
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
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

/** Stub WebGPU flag globals needed in Vitest's Node environment. */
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

describe('UnifiedCustomLayer contract & MapFull compute/render integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('validates UnifiedCustomLayer instances strictly via isUnifiedCustomLayer', () => {
    const valid: UnifiedCustomLayer = {
      id: 'dam-sim',
      type: 'custom',
      source: 'dam-sim',
      projection: 'geodetic',
      visible: true,
      opacity: 1,
      zIndex: 0,
      needsContinuousRender: true,
      onAdd: vi.fn(),
      onRemove: vi.fn(),
      onUpdate: vi.fn(),
      encode: vi.fn(),
      encodeUnified: vi.fn(),
      setPaintProperty: vi.fn(),
      setLayoutProperty: vi.fn(),
      getPaintProperty: () => undefined,
      getLayoutProperty: () => undefined,
    };

    expect(isUnifiedCustomLayer(valid)).toBe(true);
    expect(isUnifiedCustomLayer(null)).toBe(false);
    expect(isUnifiedCustomLayer(undefined)).toBe(false);
    expect(isUnifiedCustomLayer({ ...valid, id: '' })).toBe(false);
    expect(isUnifiedCustomLayer({ ...valid, type: 'fill' })).toBe(false);
    expect(isUnifiedCustomLayer({ ...valid, encodeUnified: undefined })).toBe(false);
  });

  it('executes UnifiedFrame compute pass strictly before world render pass in one submission', async () => {
    stubWebGPUGlobals();
    const events: string[] = [];
    const device = createStubDevice(events);
    const canvas = new StubCanvasElement() as unknown as HTMLCanvasElement;
    const assembler = createShaderAssembler(createUniformLayoutBuilder());
    const scope = createRenderResourceScope(
      device,
      createGPUMemoryTracker(),
      assembler,
      createPipelineCache(device, assembler),
    );
    const depthManager = createDepthManager(device, {
      reversedZ: true,
      depthFormat: 'depth32float',
      antialias: false,
    });
    const frame = new UnifiedFrame(
      device,
      canvas,
      'bgra8unorm',
      scope.services,
      depthManager,
      { near: 1, far: 1e6, orthographic: false },
      () => {
        events.push('encode:world');
      },
      (encoder) => {
        const pass = encoder.beginComputePass();
        events.push('encode:compute');
        pass.end();
      },
    );

    const camera = {
      center: [102.905, 27.223] as [number, number],
      zoom: 14,
      bearing: 0,
      pitch: 0.7,
      roll: 0,
      fov: Math.PI / 4,
      altitude: 1200,
      viewMatrix: new Float32Array(16),
      projectionMatrix: new Float32Array(16),
      vpMatrix: new Float32Array(16),
      inverseVPMatrix: new Float32Array(16),
      position: new Float32Array(3),
    } as CameraState;

    await frame.render(
      camera,
      { width: 800, height: 600, physicalWidth: 800, physicalHeight: 600, pixelRatio: 1 },
      1,
    );

    const computeIdx = events.indexOf('encode:compute');
    const worldIdx = events.indexOf('encode:world');
    const submitIdx = events.indexOf('submit');
    expect(computeIdx).toBeGreaterThan(-1);
    expect(worldIdx).toBeGreaterThan(computeIdx);
    expect(submitIdx).toBeGreaterThan(worldIdx);

    frame.destroy();
    depthManager.destroy();
    scope.dispose();
  });

  it('mounts, animates, picks, and tears down UnifiedCustomLayer on MapFull', async () => {
    stubWebGPUGlobals();
    const events: string[] = [];
    const device = createStubDevice(events, [3, 0, 0, 255]); // token = 3
    vi.stubGlobal('HTMLElement', StubCanvasElement);
    const container = new StubCanvasElement();
    const rafQueue: FrameRequestCallback[] = [];

    vi.stubGlobal('navigator', {
      gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async () => ({
          requestDevice: async () => device,
        }),
      },
    });
    vi.stubGlobal('document', {
      hidden: false,
      createElement: () => new StubCanvasElement(),
    });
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
      container: container as unknown as HTMLElement,
      mode: '3d',
      center: [102.905, 27.223],
      zoom: 14.5,
      pitch: 52,
      bearing: 20,
    });

    // Rejects invalid layer objects with structured GeoForgeError
    expect(() => map.addCustomLayer({ id: 'bad' } as unknown as UnifiedCustomLayer)).toThrow(GeoForgeError);

    let addedCtx: LayerContext | null = null;
    let removed = false;
    let continuous = true;
    const pickedGate: Feature = {
      type: 'Feature',
      id: 'gate-3',
      geometry: { type: 'Point', coordinates: [102.905, 27.223, 520] },
      properties: { name: '3号泄洪弧形闸门', opening: 0.75 },
    };

    const customLayer: UnifiedCustomLayer = {
      id: 'reservoir-custom',
      type: 'custom',
      source: 'reservoir-custom',
      projection: 'geodetic',
      visible: true,
      opacity: 1,
      zIndex: 0,
      get needsContinuousRender() {
        return continuous;
      },
      pickTokenCount: 16,
      onAdd(ctx: LayerContext) {
        addedCtx = ctx;
      },
      onRemove() {
        removed = true;
      },
      onUpdate(_dt: number, _camera: CameraState) {
        events.push('custom:onUpdate');
      },
      encode: vi.fn(),
      encodeCompute(encoder: GPUCommandEncoder, _style: UnifiedStyle, dt: number) {
        expect(dt).toBeGreaterThanOrEqual(0);
        expect(dt).toBeLessThanOrEqual(0.1);
        const pass = encoder.beginComputePass();
        events.push('custom:compute');
        pass.end();
      },
      encodeUnified(_pass: GPURenderPassEncoder, _style: UnifiedStyle, pickBase: number) {
        events.push(`custom:render:${pickBase}`);
      },
      resolvePickedFeature(localToken: number) {
        return localToken === 3 ? pickedGate : null;
      },
      setPaintProperty: vi.fn(),
      setLayoutProperty: vi.fn(),
      getPaintProperty: () => undefined,
      getLayoutProperty: () => undefined,
    };

    map.addCustomLayer(customLayer);
    await map.ready();

    expect(addedCtx).not.toBeNull();
    expect(addedCtx!.gpuDevice).toBe(device);
    expect(addedCtx!.renderServices).toBeDefined();

    // Drive two rAF ticks while needsContinuousRender = true
    const runNextFrame = (t: number): void => {
      const cb = rafQueue.shift();
      if (cb) cb(t);
    };
    runNextFrame(16);
    const computeCountAfterFrame1 = events.filter((e) => e === 'custom:compute').length;
    const renderCountAfterFrame1 = events.filter((e) => e.startsWith('custom:render:')).length;
    expect(computeCountAfterFrame1).toBe(1);
    expect(renderCountAfterFrame1).toBe(1);
    expect(events.indexOf('custom:compute')).toBeLessThan(events.indexOf('custom:render:0'));

    runNextFrame(32);
    expect(events.filter((e) => e === 'custom:compute').length).toBe(2);

    // Stop continuous rendering -> subsequent idle frame should skip re-encoding
    continuous = false;
    runNextFrame(48);
    expect(events.filter((e) => e === 'custom:compute').length).toBe(2);

    // Verify GPU Color-ID picking maps global token 3 -> localToken 3 -> gate-3 feature
    const hits = await map.queryRenderedFeatures([400, 300], { layers: ['reservoir-custom'] });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.id).toBe('gate-3');
    expect(hits[0]!._layerId).toBe('reservoir-custom');

    // Removing the layer calls onRemove cleanly
    map.removeLayer('reservoir-custom');
    expect(removed).toBe(true);
    expect(map.getLayer('reservoir-custom')).toBeUndefined();

    map.remove();
  });
});
