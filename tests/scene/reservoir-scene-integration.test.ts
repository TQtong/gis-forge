/**
 * @file 金沙峡谷水库大坝案例全链路集成测试。
 * 覆盖 Studio 场景注册表、快捷书签、功能实验室示例、实时代码生成（中/英双语无泄漏）、
 * 以及 `MapFull` + `DamReservoirLayer` 工况切换、2D/2.5D/3D 切换、子图层开关与资源销毁。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCanyonTerrainData,
  DamReservoirLayer,
  MapFull,
  RESERVOIR_SITE_ORIGIN,
} from '../../src/packages/preset-full/src/index.ts';
import { DAM_PICK_BODY } from '../../src/packages/scene/src/reservoir/dam-geometry.ts';
import { generateLiveWorkbenchCode } from '../../src/studio/codegen.ts';
import { STUDIO_EXAMPLES } from '../../src/studio/ExamplesPage.tsx';
import { getStudioScene, STUDIO_SCENES } from '../../src/studio/scenes.ts';
import { WORKBENCH_BOOKMARKS } from '../../src/studio/WorkbenchLeftDrawer.tsx';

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

function createStubDevice(): GPUDevice {
  const pipeline = { getBindGroupLayout: () => ({}) };
  const readbackBytes = new Uint8Array(256);
  // 模拟拾取主坝主体 token = DAM_PICK_BODY (1)
  readbackBytes[0] = DAM_PICK_BODY;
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
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      }),
      beginRenderPass: () => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        draw: vi.fn(),
        drawIndexed: vi.fn(),
        end: vi.fn(),
      }),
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
      getMappedRange: () => readbackBytes.buffer,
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

describe('Reservoir-dam Studio registration and live codegen integration', () => {
  it('registers reservoir-dam across Workbench scenes, camera bookmarks, and Examples Lab without English CJK leaks', () => {
    const cjk = /[\u4e00-\u9fff]/;

    const scene = STUDIO_SCENES.find((s) => s.id === 'reservoir-dam');
    expect(scene).toBeDefined();
    expect(getStudioScene('reservoir-dam')).toEqual(scene);
    expect(scene!.engine).toBe('map-full');
    expect(scene!.defaultMode).toBe('3d');
    expect(scene!.hasTerrain).toBe(false);
    expect(scene!.center[0]).toBeCloseTo(RESERVOIR_SITE_ORIGIN[0], 5);
    expect(scene!.center[1]).toBeCloseTo(RESERVOIR_SITE_ORIGIN[1], 5);
    expect(cjk.test(scene!.nameEn)).toBe(false);
    expect(cjk.test(scene!.descEn)).toBe(false);

    const bookmarks = WORKBENCH_BOOKMARKS.filter((b) => b.sceneId === 'reservoir-dam');
    expect(bookmarks.length).toBe(5);
    expect(bookmarks.some((b) => b.id === 'reservoir-plan-2d' && b.pitch === 0)).toBe(true);
    for (const bm of bookmarks) {
      expect(cjk.test(bm.labelEn)).toBe(false);
      expect(Number.isFinite(bm.center[0]) && Number.isFinite(bm.center[1])).toBe(true);
    }

    const example = STUDIO_EXAMPLES.find((e) => e.id === 'reservoir-dam');
    expect(example).toBeDefined();
    expect(example!.workbenchScene).toBe('reservoir-dam');
    expect(example!.engineBadge).toBe('MapFull');
    expect(example!.code).toContain('DamReservoirLayer');
    expect(example!.code).toContain('addCustomLayer');
    expect(cjk.test(example!.titleEn)).toBe(false);
    expect(cjk.test(example!.descEn)).toBe(false);
    expect(cjk.test(example!.code)).toBe(false);
  });

  it('generates synced TypeScript SDK code for reservoir-dam in both zh and en locales', () => {
    const cjk = /[\u4e00-\u9fff]/;
    const baseState = {
      sceneId: 'reservoir-dam',
      mode: '3d' as const,
      camera: { center: RESERVOIR_SITE_ORIGIN, zoom: 14.3, pitch: 56, bearing: 22 },
      basemap: 'online' as const,
      layers: [],
      style: { primaryColor: '#38bdf8', opacity: 0.85, extrusionHeight: 140, terrainExaggeration: 1 },
      effects: { atmosphere: true, clouds: true, cloudCoverage: 0.25, shadows: true, sunHour: 13.5 },
      activeTool: 'pan' as const,
      lastAnalysis: null,
      reservoir: {
        preset: 'flood-discharge',
        rainIntensityMmH: 45,
        gateOpenings: [0.8, 1.0, 1.0, 1.0, 0.8] as const,
        turbineEnabled: true,
        hydroTimeScale: 120,
      },
    };

    const codeZh = generateLiveWorkbenchCode(baseState, 'zh');
    expect(codeZh).toContain('DamReservoirLayer');
    expect(codeZh).toContain("initialPreset: 'flood-discharge'");
    expect(codeZh).toContain('setRainIntensity(45)');
    expect(codeZh).toContain('0.80, 1.00, 1.00, 1.00, 0.80');
    expect(codeZh).toContain('setTurbineEnabled(true)');

    const codeEn = generateLiveWorkbenchCode(baseState, 'en');
    expect(codeEn).toContain('DamReservoirLayer');
    expect(codeEn).toContain('addCustomLayer(damLayer)');
    expect(codeEn).toContain('setRainIntensity(45)');
    expect(cjk.test(codeEn), `Unexpected CJK in English reservoir code:\n${codeEn}`).toBe(false);
  });
});

describe('MapFull + DamReservoirLayer end-to-end scenario switching and view morph', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('switches presets, switches 3D -> 2.5D -> 2D, picks dam body, and cleans up without error', async () => {
    stubWebGPUGlobals();
    vi.stubGlobal('HTMLElement', StubCanvasElement);
    const device = createStubDevice();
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
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: vi.fn(),
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const container = new StubCanvasElement();
    const terrain = buildCanyonTerrainData(32);
    const map = new MapFull({
      container: container as unknown as HTMLElement,
      mode: '3d',
      center: [RESERVOIR_SITE_ORIGIN[0], RESERVOIR_SITE_ORIGIN[1]],
      zoom: 14.3,
      pitch: 56,
      bearing: 22,
    });
    const damLayer = new DamReservoirLayer({
      id: 'reservoir-dam-sim',
      terrain,
      quality: 'low',
      initialPreset: 'rain-impound',
      initialLevelM: 526.0,
      hydroTimeScale: 240,
    });

    map.addCustomLayer(damLayer);
    await map.ready();
    await damLayer.whenReady();

    let nowMs = 1000;
    // 固定推进虚拟时钟，确保 MapFull 帧循环按稳定 33.3 ms 步长驱动闸门机械启闭与降雨汇流
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const stepFrames = (count: number): void => {
      for (let i = 0; i < count; i++) {
        nowMs += 33.3;
        const next = rafQueue.shift();
        if (next) next(nowMs);
      }
    };

    // 1. 降雨蓄水：降雨驱动水位上涨
    const levelBeforeRain = damLayer.getTelemetry().reservoirLevelM;
    stepFrames(18);
    const afterRain = damLayer.getTelemetry();
    expect(afterRain.rainIntensityMmH).toBeGreaterThan(80);
    expect(afterRain.totalInflowM3s).toBeGreaterThan(0);
    expect(afterRain.reservoirLevelM).toBeGreaterThan(levelBeforeRain);

    // 2. 开闸泄洪：5 孔闸门开启并形成可观泄流量
    damLayer.setPreset('flood-discharge');
    stepFrames(18);
    const afterFlood = damLayer.getTelemetry();
    expect(afterFlood.spillwayOutflowM3s).toBeGreaterThan(100);
    expect(afterFlood.gateCurrentOpenings.every((g) => g > 0.05)).toBe(true);

    // 3. 晴天静蓄（重置后零降雨）：严格满足零降雨零蓄水守恒
    damLayer.resetSimulation('clear-calm');
    const calmLevel0 = damLayer.getTelemetry().reservoirLevelM;
    stepFrames(12);
    const calmAfter = damLayer.getTelemetry();
    expect(calmAfter.rainIntensityMmH).toBe(0);
    expect(calmAfter.totalInflowM3s).toBe(0);
    expect(calmAfter.reservoirLevelM).toBeCloseTo(calmLevel0, 6);

    // 4. 3D -> 2.5D -> 2D 同画布切换 + 子系统可见性开关
    damLayer.setSubLayerVisibility('rainfall', false);
    expect(damLayer.getSubLayerVisibility('rainfall')).toBe(false);
    map.setMode('25d', { duration: 0, pitch: 48 });
    stepFrames(2);
    map.setMode('2d', { duration: 0, pitch: 0, bearing: 0 });
    stepFrames(2);

    // 5. GPU Color-ID 异步拾取主坝主体
    const picked = await map.queryRenderedFeatures([480, 320], { layers: [damLayer.id] });
    expect(picked.length).toBe(1);
    expect(picked[0]?.id).toBe('jinsha-arch-dam');

    // 6. 干净卸载与资源释放
    map.remove();
    expect(damLayer.getTelemetry().reservoirLevelM).toBeGreaterThan(430);
  });
});
