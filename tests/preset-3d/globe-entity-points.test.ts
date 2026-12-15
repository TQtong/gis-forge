import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { WGS84_A, WGS84_B } from '../../src/packages/core/src/geo/ellipsoid.ts';
import type { Viewport } from '../../src/packages/core/src/index.ts';
import { GlobeEntityPoints, globeToScreen, type GlobeCamera } from '../../src/packages/globe/src/index.ts';
import { createGPUUploader, type TextureManager } from '../../src/packages/gpu/src/index.ts';
import { Globe3D, type EntitySpec, type GlobePointStyle } from '../../src/packages/preset-3d/src/index.ts';
import { computeGlobeCamera, createGlobeFrameCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { createInternalBus } from '../../src/packages/core/src/infra/internal-bus.ts';
import { createLayerShaderServices, DeviceRecovery, type RenderResourceServices } from '../../src/packages/runtime/src/index.ts';

const viewport: Viewport = { width: 1280, height: 720, physicalWidth: 2560, physicalHeight: 1440, pixelRatio: 2 };
const orbit = 20_000_000;

/**
 * 按生产路径构造实际帧快照，与浏览器 GPU 边界隔离。
 * @param lon 相机经度。
 * @param lat 相机纬度。
 * @param alt 椭球高，米。
 * @returns 显示阶段借用的当前相机快照。
 * @example cameraAt(0, 0, 100)
 */
function cameraAt(lon = 0, lat = 0, alt = orbit): GlobeCamera {
  const camera = createCamera3D({ position: { lon, lat, alt }, pitch: -Math.PI / 2, bearing: 0, roll: 0 });
  try {
    return computeGlobeCamera(camera, camera.update(0, viewport), viewport, createGlobeFrameCamera(), [0.5, -0.25]);
  } finally {
    camera.destroy();
  }
}

/**
 * 隔离不依赖 DOM 的预设公开接口，使用与构造器相同的 L4 集合。
 * @param points 供模拟显示 Pass 使用的实体集合。
 * @returns 存活的 Globe3D 接口接收者。
 * @example createGlobe().addEntity({position:[0, 0, 0]})
 */
function createGlobe(points = new GlobeEntityPoints()): Globe3D {
  return Object.create(Globe3D.prototype, { _entityPoints: { value: points } });
}

describe('Globe3D point entities', () => {
  it('accepts a location, returns the chosen ID and releases it on removal', () => {
    const globe = createGlobe();
    const point: GlobePointStyle = { pixelSize: 16, color: '#1479ff', outlineColor: '#fff', outlineWidth: 2 };
    expect(globe.addEntity({ id: 'location', position: [116.39, 39.91, 0], point })).toBe('location');
    globe.removeEntity('location');
    expect(globe.addEntity({ id: 'location', position: [0, 0, 0] })).toBe('location');
  });

  it('keeps user IDs separate from generated IDs and protects an existing record', () => {
    const globe = createGlobe();
    const id = globe.addEntity({ position: [0, 0, 0] });
    const next = 'entity_' + (Number(id.split('_')[1]) + 1);
    globe.addEntity({ id: next, position: [10, 0, 0] });
    const generated = globe.addEntity({ position: [20, 0, 0] });
    expect([id, next]).not.toContain(generated);
    expect(() => globe.addEntity({ id, position: [0, 0, 0] })).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_ID' }));
    for (const invalid of ['', '   ', 2, null]) {
      expect(() => globe.addEntity({ id: invalid, position: [0, 0, 0] } as EntitySpec)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_ID' }));
      expect(() => globe.removeEntity(invalid as string)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_ID' }));
    }
    for (const key of [id, next, generated]) {
      globe.removeEntity(key);
      expect(() => globe.removeEntity(key)).toThrowError(expect.objectContaining({ code: 'CONFIG_NOT_FOUND' }));
    }
    Object.defineProperty(globe, '_destroyed', { value: true });
    expect(() => globe.addEntity({ position: [0, 0, 0] })).toThrowError(expect.objectContaining({ code: 'MAP_DESTROYED' }));
    expect(() => globe.removeEntity(id)).toThrowError(expect.objectContaining({ code: 'MAP_DESTROYED' }));
  });

  it.each(['model', 'billboard', 'label', 'polyline', 'polygon'])('rejects %s alone or combined with a point', field => {
    const globe = createGlobe();
    for (const other of [{}, { point: { pixelSize: 16 } }]) {
      const add = () => globe.addEntity({ id: 'mixed', position: [0, 0, 0], [field]: { text: 'A', url: 'a', image: 'a' }, ...other });
      expect(add).toThrowError(expect.objectContaining({ code: 'FEATURE_NOT_IMPLEMENTED', message: expect.stringContaining(field) }));
    }
    expect(globe.addEntity({ id: 'mixed', position: [0, 0, 0] })).toBe('mixed');
  });

  it('rejects malformed input atomically and preserves supported geographic boundaries', () => {
    const globe = createGlobe();
    const invalid = [null, {}, undefined, true, [], { position: [0, 0] }, { position: [NaN, 0, 1] },
      { position: [0, 90.1, 1] }, { position: [0, -91, 0] }, { position: [0, 0, -WGS84_B] },
      { position: [0, 0, Infinity] }, { position: [0, 0, 1e100] }, { position: ['0', 0, 0] }];
    for (const entity of invalid) {
      expect(() => globe.addEntity(entity as EntitySpec)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
    }
    for (const point of [null, 4, [], { radius: 1 }, { label: {} }, { pixelSize: 0 }, { pixelSize: -1 }, { pixelSize: NaN },
      { pixelSize: Number.MIN_VALUE }, { pixelSize: Infinity }, { pixelSize: 1e30 }, { pixelSize: null }, { outlineWidth: -1 },
      { outlineWidth: Infinity }, { outlineWidth: null }, { color: null }, { color: 'red' }, { color: '#abcdg' }, { outlineColor: '#12' }]) {
      const entity = { id: 'invalid', position: [0, 0, 0], point } as EntitySpec;
      expect(() => globe.addEntity(entity)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
    }
    expect(globe.addEntity({ id: 'invalid', position: [180, 90, 0] })).toBe('invalid');
    expect(globe.addEntity({ position: [-180, -90, -1], point: { pixelSize: 0.25, outlineWidth: 0 } })).toBeTruthy();
  });
});

/**
 * 真实着色器拼装器与异步管线缓存，只接管 WebGPU 设备和 L1 设备缓冲边界。
 * @returns 可检查原生描述、绑定和上传快照的单设备代。
 * @example const gpu = createDevice()
 */
function createDevice() {
  const source: string[] = [];
  const pipeline = { getBindGroupLayout: vi.fn(() => ({})) } as unknown as GPURenderPipeline;
  const compile = vi.fn(async (_descriptor: GPURenderPipelineDescriptor) => pipeline);
  const bind = vi.fn(() => ({}));
  const device = {
    createShaderModule: ({ code }: GPUShaderModuleDescriptor) => { source.push(code); return {}; },
    createPipelineLayout: vi.fn(() => ({})), createBindGroupLayout: vi.fn(() => ({})),
    createBindGroup: bind, createRenderPipelineAsync: compile,
  } as unknown as GPUDevice;
  const acquire = vi.fn((size: number) => ({ size, buffer: {} })), release = vi.fn();
  const uniforms: Float32Array[] = [], instances: Float32Array[] = [];
  const services = { ...createLayerShaderServices(device), bufferPool: { acquire, release }, uploader: {
    writeUniform: (_handle: unknown, data: Float32Array) => uniforms.push(data.slice()),
    updateBuffer: (_handle: unknown, data: Float32Array) => instances.push(data.slice()),
  } } as unknown as RenderResourceServices;
  const draw = vi.fn(), setPipeline = vi.fn();
  const pass = { setPipeline, setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), draw } as unknown as GPURenderPassEncoder;
  return { device, services, pass, source, pipeline, compile, bind, acquire, release, draw, setPipeline, uniforms, instances,
    start: (points: GlobeEntityPoints, signal = new AbortController().signal) => points.prepare(device, services, 'bgra8unorm', signal) };
}

beforeEach(() => {
  vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, UNIFORM: 64, COPY_DST: 8 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
});
afterEach(() => vi.unstubAllGlobals());

describe('GlobeEntityPoints display pass', () => {
  it('prewarms a depthless, alpha-blended pipeline and batches immutable point snapshots into one draw', async () => {
    const gpu = createDevice(), points = new GlobeEntityPoints(), globe = createGlobe(points);
    const camera = cameraAt();
    const marker: EntitySpec = { position: [0, 0, 0], point: { color: '#1479ff', outlineColor: '#fff', pixelSize: 16, outlineWidth: 2 } };
    const id = globe.addEntity(marker);
    marker.position[0] = 180;
    Object.assign(marker.point!, { pixelSize: 100, color: '#fff' });
    points.encode(gpu.pass, camera);
    expect(gpu.draw).not.toHaveBeenCalled();

    await gpu.start(points);
    expect(gpu.acquire).not.toHaveBeenCalled();
    const descriptor = gpu.compile.mock.calls[0][0];
    expect(descriptor.depthStencil).toBeUndefined();
    expect(descriptor.fragment?.targets).toMatchObject([{ format: 'bgra8unorm',
      blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }]);
    expect(descriptor.vertex.buffers).toMatchObject([{ stepMode: 'instance', arrayStride: 64 }]);
    const code = gpu.source.join('\n');
    expect(code).toContain('frame.vpMatrix * vec4');
    expect(code).toContain('input.lowWidth.xyz - frame.eyeLow.xyz');
    expect(code).toContain('smoothstep');
    expect(code).not.toContain('{{');
    for (const symbol of ['vs_main', 'fs_main', 'processVertex', 'computeColor', 'projectPosition']) {
      expect(code.split('fn ' + symbol + '(')).toHaveLength(2);
    }

    const second = globe.addEntity({ position: [0, 0, 10], point: { color: '#a0f8', outlineColor: '#10203040', outlineWidth: 0 } });
    points.encode(gpu.pass, camera);
    expect(gpu.draw).toHaveBeenCalledExactlyOnceWith(6, 2);
    expect(gpu.instances).toHaveLength(1);
    expect([...gpu.instances[0]]).toEqual([...new Float32Array([
      WGS84_A, 0, 0, 8, 0, 0, 0, 2, 20 / 255, 121 / 255, 1, 1, 1, 1, 1, 1,
      WGS84_A + 10, 0, 0, 6, 0, 0, 0, 0, 10 / 15, 0, 1, 8 / 15, 16 / 255, 32 / 255, 48 / 255, 64 / 255,
    ])]);
    expect(gpu.uniforms[0].slice(0, 16)).toEqual(new Float32Array(camera.vpMatrix));
    expect(gpu.uniforms[0][19]).toBeCloseTo(2 / viewport.width, 9);
    expect(gpu.uniforms[0][23]).toBeCloseTo(2 / viewport.height, 9);

    points.encode(gpu.pass, cameraAt(1));
    expect(gpu.instances).toHaveLength(1);
    expect(gpu.uniforms[1]).not.toEqual(gpu.uniforms[0]);
    expect(gpu.bind).toHaveBeenCalledTimes(1);
    globe.removeEntity(id);
    points.encode(gpu.pass, camera);
    expect(gpu.draw).toHaveBeenLastCalledWith(6, 1);
    expect(gpu.instances[1][0]).toBe(WGS84_A + 10);
    globe.removeEntity(second);
    points.encode(gpu.pass, camera);
    expect(gpu.draw).toHaveBeenCalledTimes(3);
    expect(gpu.release).toHaveBeenCalledTimes(2);
    points.destroy();
    expect(gpu.release).toHaveBeenCalledTimes(2);
  });

  it('culls the far side and off-screen points, allowing a tangent, a high limb point and negative near-side height', async () => {
    const gpu = createDevice(), points = new GlobeEntityPoints(), globe = createGlobe(points);
    await gpu.start(points);
    const horizon = Math.acos(WGS84_A / (WGS84_A + orbit)) * 180 / Math.PI;
    for (const [lon, alt] of [[180, 0], [180, -100], [90, 100_000], [horizon + 0.001, 0], [180, 400_000]]) {
      globe.addEntity({ position: [lon, 0, alt] });
    }
    points.encode(gpu.pass, cameraAt());
    expect(gpu.draw).not.toHaveBeenCalled();
    expect(gpu.acquire).not.toHaveBeenCalled();
    for (const [lon, alt] of [[0, -100], [horizon, 0], [90, 400_000]]) globe.addEntity({ position: [lon, 0, alt] });
    points.encode(gpu.pass, cameraAt());
    expect(gpu.draw).toHaveBeenCalledExactlyOnceWith(6, 3);
    expect(gpu.instances[0][0]).toBe(WGS84_A - 100);
    points.encode(gpu.pass, cameraAt(180));
    // 本初子午线的对侧可见三个经度 180° 的点和一个越过地平线的高空点。
    expect(gpu.draw).toHaveBeenLastCalledWith(6, 4);
    expect(gpu.instances[1][0]).toBe(-WGS84_A);
    points.encode(gpu.pass, cameraAt(0.01, 0, 100));
    expect(gpu.draw).toHaveBeenCalledTimes(2);
    points.destroy();
  });

  it('matches CPU projection near the surface, including sub-meter camera motion', async () => {
    const gpu = createDevice(), points = new GlobeEntityPoints();
    await gpu.start(points);
    points.add('near', [116.39, 39.91, 0]);
    for (const lon of [116.39, 116.390001, 116.3901]) {
      const camera = cameraAt(lon, 39.91, 100);
      const pixel = globeToScreen(116.39, 39.91, 0, camera)!;
      points.encode(gpu.pass, camera);
      const matrix = gpu.uniforms.at(-1)!, point = gpu.instances[0];
      const relative = [0, 1, 2].map(axis => Math.fround(Math.fround(point[axis] - matrix[16 + axis])
        + Math.fround(point[4 + axis] - matrix[20 + axis])));
      const clip = [0, 1, 2, 3].map(row => matrix[row] * relative[0] + matrix[row + 4] * relative[1]
        + matrix[row + 8] * relative[2] + matrix[row + 12]);
      expect((1 + clip[0] / clip[3]) * viewport.width / 2).toBeCloseTo(pixel[0], 3);
      expect((1 - clip[1] / clip[3]) * viewport.height / 2).toBeCloseTo(pixel[1], 3);
    }
    expect(gpu.instances).toHaveLength(1);
    points.destroy();
  });

  it('writes more than 64 KiB to the native queue before the instanced draw without a second submission', async () => {
    const gpu = createDevice(), points = new GlobeEntityPoints();
    const writeBuffer = vi.fn(), submit = vi.fn();
    Object.assign(gpu.device, { queue: { writeBuffer, submit } });
    const uploader = createGPUUploader(gpu.device, gpu.services.bufferPool, {} as TextureManager);
    await points.prepare(gpu.device, { ...gpu.services, uploader }, 'bgra8unorm', new AbortController().signal);
    const count = 1025;
    for (let i = 0; i < count; i++) points.add(String(i), [0, 0, i]);
    points.encode(gpu.pass, cameraAt());
    expect(gpu.draw).toHaveBeenCalledExactlyOnceWith(6, count);
    expect(writeBuffer).toHaveBeenCalledTimes(2);
    expect(writeBuffer.mock.calls[0][4]).toBeGreaterThan(64 * 1024);
    expect(writeBuffer.mock.calls[1][4]).toBe(96);
    expect(writeBuffer.mock.invocationCallOrder[1]).toBeLessThan(gpu.draw.mock.invocationCallOrder[0]);
    expect(submit).not.toHaveBeenCalled();
    points.destroy();
  });

  it('releases exactly the retired buffers, survives device replacement and rejects late preparation', async () => {
    const old = createDevice(), successor = createDevice(), late = createDevice(), points = new GlobeEntityPoints();
    const camera = cameraAt();
    points.add('a', [0, 0, 0]);
    await old.start(points);
    points.encode(old.pass, camera);
    points.add('b', [0, 0, 1]);
    points.encode(old.pass, camera);
    expect(old.acquire).toHaveBeenCalledTimes(3);
    expect(old.release).toHaveBeenCalledTimes(1);

    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    late.compile.mockImplementationOnce(async () => { await pending; return late.pipeline; });
    const delayed = late.start(points);
    expect(old.release).toHaveBeenCalledTimes(3);
    expect(new Set(old.release.mock.calls.map(([handle]) => handle)).size).toBe(3);
    await successor.start(points);
    finish();
    await delayed;
    points.encode(successor.pass, camera);
    expect(successor.setPipeline).toHaveBeenCalledWith(successor.pipeline);
    expect(successor.draw).toHaveBeenCalledWith(6, 2);
    expect(successor.instances).toHaveLength(1);
    expect(late.acquire).not.toHaveBeenCalled();
    points.releaseGPU();
    points.releaseGPU();
    expect(successor.release).toHaveBeenCalledTimes(2);
    expect(points.has('a')).toBe(true);
    points.destroy();
    expect(points.has('a')).toBe(false);
  });

  it('retires sibling resources and never publishes ready after a point compilation failure', async () => {
    const gpu = createDevice(), points = new GlobeEntityPoints();
    points.add('marker', [0, 0, 0]);
    const nativeError = new Error('entity point entry point unavailable');
    gpu.compile.mockRejectedValueOnce(nativeError);
    const release = vi.fn(), ready = vi.fn(), error = vi.fn();
    const recovery = new DeviceRecovery({
      build: async signal => {
        await Promise.all([Promise.resolve(gpu.pipeline), gpu.start(points, signal)]);
      },
      release: () => { points.releaseGPU(); gpu.services.pipelineCache.clear(); release(); },
      ready, error,
    }, createInternalBus(), { maxRetries: 0 });
    await expect(recovery.start()).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE', cause: nativeError });
    expect(ready).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ cause: nativeError }), true);
    expect(gpu.services.pipelineCache.stats.cacheSize).toBe(0);
    expect(gpu.services.pipelineCache.compilationQueue).toBe(0);
    expect(points.has('marker')).toBe(true);
    points.encode(gpu.pass, cameraAt());
    expect(gpu.draw).not.toHaveBeenCalled();
    recovery.destroy();
    expect(release).toHaveBeenCalledTimes(1);
    points.destroy();
  });

  it('never publishes a canceled or failed pipeline and permits recovery', async () => {
    const gpu = createDevice(), failed = createDevice(), points = new GlobeEntityPoints();
    const signal = new AbortController();
    points.add('marker', [0, 0, 0]);
    const init = gpu.start(points, signal.signal);
    signal.abort();
    await expect(init).rejects.toMatchObject({ name: 'AbortError' });
    await expect(gpu.start(points, signal.signal)).rejects.toMatchObject({ name: 'AbortError' });
    failed.compile.mockRejectedValueOnce(new Error('lost during compilation'));
    await expect(failed.start(points)).rejects.toThrow();
    points.encode(gpu.pass, cameraAt());
    expect(gpu.draw).not.toHaveBeenCalled();
    await gpu.start(points);
    points.encode(gpu.pass, cameraAt());
    expect(gpu.draw).toHaveBeenCalledWith(6, 1);
    points.destroy();
    expect(gpu.release).toHaveBeenCalledTimes(2);
  });
});
