import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';
import { create, invert, perspectiveReversedZ } from '../../src/packages/core/src/math/mat4d.ts';
import type { BufferHandle } from '../../src/packages/gpu/src/l1/buffer-pool.ts';
import type { TextureHandle } from '../../src/packages/gpu/src/l1/texture-manager.ts';
import { createGlobeFramePipelineDescriptor, registerGlobeDeferredShaders } from '../../src/packages/gpu/src/l2/globe-deferred-shaders.ts';
import { createPipelineCache } from '../../src/packages/gpu/src/l2/pipeline-cache.ts';
import { createShaderAssembler } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';
import { UnifiedGBuffer } from '../../src/packages/gpu/src/l2/unified-gbuffer.ts';

/**
 * Give every source generation distinct borrowed view identities.
 * @param format UnifiedFrame attachment format.
 * @param width Physical width in pixels.
 * @param height Physical height in pixels.
 * @returns A handle with the native metadata used during binding.
 * @example source('depth32float')
 */
function source(format: GPUTextureFormat, width = 800, height = 600): TextureHandle {
  const texture = { width, height, format, dimension: '2d', sampleCount: 1, depthOrArrayLayers: 1,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT, destroy: vi.fn() } as unknown as GPUTexture;
  return { id: format, texture, view: {} as GPUTextureView, format, width, height };
}

/**
 * Exercise the real assembler and pipeline cache up to the WebGPU API boundary.
 * @returns An independent device generation, borrowed sources and observable native calls.
 * @example const scene = fixture()
 */
function fixture() {
  const shaderAssembler = createShaderAssembler(createUniformLayoutBuilder());
  registerGlobeDeferredShaders(shaderAssembler);
  const createShaderModule = vi.fn((d: GPUShaderModuleDescriptor) => d);
  const createBindGroup = vi.fn((d: GPUBindGroupDescriptor) => d as unknown as GPUBindGroup);
  const pipeline = { getBindGroupLayout: vi.fn((index: number) => ({ index })) } as unknown as GPURenderPipeline;
  const compile = vi.fn(async (_descriptor: GPURenderPipelineDescriptor) => pipeline);
  const device = { createShaderModule, createBindGroup, createBindGroupLayout: vi.fn(d => d),
    createPipelineLayout: vi.fn(d => d), createRenderPipelineAsync: compile } as unknown as GPUDevice;
  const cache = createPipelineCache(device, shaderAssembler), cameraGroup = {} as GPUBindGroup;
  const acquire = vi.fn((size: number, usage: number): BufferHandle => ({ id: 'inverse', size, usage, buffer: {} as GPUBuffer }));
  const release = vi.fn(), writeUniform = vi.fn((_handle: BufferHandle, _data: ArrayBufferView) => undefined);
  const services = { bufferPool: { acquire, release }, uploader: { writeUniform }, shaderAssembler };
  const gbuffer = new UnifiedGBuffer(device, services, cache, cameraGroup);
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn() } as unknown as GPURenderPassEncoder;
  const projection = create(), inverse = create();
  perspectiveReversedZ(projection, Math.PI / 3, 4 / 3, 0.1, 20_000_000);
  invert(inverse, projection);
  return { gbuffer, acquire, release, writeUniform, createShaderModule, createBindGroup, compile, pipeline, cameraGroup,
    pass, projection, inverse, color: source('rgba8unorm'), depth: source('depth32float') };
}

beforeEach(() => {
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
  vi.stubGlobal('GPUShaderStage', { FRAGMENT: 2 });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('unified scene to Globe G-buffer', () => {
  it('assembles a single fullscreen pipeline with the production MRT, camera and Reversed-Z layouts', async () => {
    const f = fixture(), base = createGlobeFramePipelineDescriptor('gbuffer', 'bgra8unorm');
    await Promise.all([f.gbuffer.warmup(), f.gbuffer.warmup()]);
    expect(f.compile).toHaveBeenCalledOnce();
    expect(f.acquire).toHaveBeenCalledOnce();
    const descriptor = f.compile.mock.calls[0]![0];
    expect(descriptor.vertex.buffers).toEqual([]);
    expect(descriptor.fragment!.targets).toEqual(base.colorTargets);
    expect(descriptor.depthStencil).toMatchObject({ format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' });
    const layout = descriptor.layout as unknown as { bindGroupLayouts: GPUBindGroupLayoutDescriptor[] };
    expect(layout.bindGroupLayouts[0]).toEqual(base.bindGroupLayouts![0]);
    expect(layout.bindGroupLayouts[3]!.entries).toMatchObject([
      { binding: 0, texture: { sampleType: 'float' } }, { binding: 1, texture: { sampleType: 'depth' } },
    ]);
    const [vertex, fragment] = f.createShaderModule.mock.calls.map(([m]) => m.code);
    expect(vertex).toContain('@builtin(vertex_index)');
    expect(vertex + fragment).not.toContain('{{');
    expect(fragment).toContain('@builtin(frag_depth)');
    expect(fragment).toContain('globeSRGBToLinear');
    expect(fragment).toContain('camera.previousVP');
    expect(fragment).toContain('camera.originDelta');
    expect(fragment).toContain('camera.jitterNDC');
    f.gbuffer.destroy();
  });

  it('uploads an unjittered finite inverse and only rebinds changed source views', async () => {
    const f = fixture();
    await f.gbuffer.warmup();
    f.gbuffer.prepare(f.color, f.depth, f.inverse);
    f.gbuffer.encode(f.pass);
    expect(f.pass.setPipeline).toHaveBeenCalledWith(f.pipeline);
    expect(f.pass.setBindGroup).toHaveBeenCalledWith(0, f.cameraGroup);
    expect(f.pass.draw).toHaveBeenCalledWith(3);
    const inverse = f.writeUniform.mock.calls[0]![1] as Float32Array;
    // For a centered finite perspective ray the inverse homogeneous W is 1 / distance.
    expect(inverse.byteLength).toBe(64);
    expect(1 / (inverse[11]! + inverse[15]!)).toBeCloseTo(0.1, 7);
    expect(Math.abs(1 / inverse[15]! - 20_000_000)).toBeLessThan(2);
    const count = f.createBindGroup.mock.calls.length;
    f.gbuffer.prepare(f.color, f.depth, f.inverse);
    f.gbuffer.encode(f.pass);
    expect(f.createBindGroup).toHaveBeenCalledTimes(count);
    expect(f.writeUniform.mock.calls[1]![1]).toBe(inverse);
    // A same-size graph replacement must also invalidate bindings.
    const color = source('rgba8unorm'), depth = source('depth32float');
    f.gbuffer.prepare(color, depth, f.inverse);
    f.gbuffer.encode(f.pass);
    expect(f.createBindGroup).toHaveBeenCalledTimes(count + 1);
    const entries = Array.from(f.createBindGroup.mock.calls.at(-1)![0].entries);
    expect(entries[0]!.resource).toBe(color.view);
    expect(entries[1]!.resource).toBe(depth.view);
    f.gbuffer.destroy();
    f.gbuffer.destroy();
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.release).toHaveBeenCalledWith(f.acquire.mock.results[0]!.value);
    for (const handle of [f.color, f.depth, color, depth]) expect(handle.texture.destroy).not.toHaveBeenCalled();
    expect(() => f.gbuffer.encode(f.pass)).toThrow(expect.objectContaining({ code: GeoForgeErrorCode.RESOURCE_DESTROYED }));
  });

  it('rejects multisampled, unbound, array and mismatched native textures before creating a binding', async () => {
    const f = fixture();
    await f.gbuffer.warmup();
    const before = f.createBindGroup.mock.calls.length;
    for (const changed of [{ sampleCount: 4 }, { usage: GPUTextureUsage.RENDER_ATTACHMENT },
      { depthOrArrayLayers: 2 }, { width: 801 }, { format: 'depth24plus' }]) {
      const texture = { ...f.depth.texture, ...changed } as GPUTexture;
      expect(() => f.gbuffer.prepare(f.color, { ...f.depth, texture }, f.inverse))
        .toThrow(expect.objectContaining({ code: GeoForgeErrorCode.INVALID_RENDER_GRAPH }));
    }
    expect(f.createBindGroup).toHaveBeenCalledTimes(before);
    expect(f.writeUniform).not.toHaveBeenCalled();
    f.gbuffer.destroy();
  });

  it('prevents stale draws after invalid preparation, upload failure, or a consumed frame', async () => {
    const f = fixture();
    expect(() => f.gbuffer.prepare(f.color, f.depth, f.inverse)).toThrow();
    await f.gbuffer.warmup();
    for (const bad of [source('rgba8unorm'), source('depth32float', 1), source('depth32float', 0)]) {
      f.gbuffer.prepare(f.color, f.depth, f.inverse);
      expect(() => f.gbuffer.prepare(f.color, bad, f.inverse)).toThrow(expect.objectContaining({ code: GeoForgeErrorCode.INVALID_RENDER_GRAPH }));
      expect(() => f.gbuffer.encode(f.pass)).toThrow();
    }
    const invalid: ArrayLike<number>[] = [new Float64Array(16), f.inverse.slice(1), f.inverse.slice().fill(NaN, 1, 2),
      f.inverse.slice().fill(Number.MAX_VALUE, 0, 1), f.inverse.slice().fill(0, 15),
      f.inverse.slice().fill(1, 3, 4), f.inverse.slice().fill(-10, 11, 12),
      Object.assign(Array.from(f.inverse), { 1: null })];
    for (const matrix of invalid) {
      expect(() => f.gbuffer.prepare(f.color, f.depth, matrix)).toThrow(expect.objectContaining({ code: GeoForgeErrorCode.INVALID_PROJECTION }));
    }
    f.writeUniform.mockImplementationOnce(() => { throw new DOMException('Device unavailable'); });
    expect(() => f.gbuffer.prepare(f.color, f.depth, f.inverse)).toThrow(expect.objectContaining({ code: GeoForgeErrorCode.RESOURCE_CREATE_FAILED }));
    expect(() => f.gbuffer.encode(f.pass)).toThrow();
    expect(f.pass.draw).not.toHaveBeenCalled();
    f.gbuffer.prepare(source('rgba8unorm', 1, 1), source('depth32float', 1, 1), f.inverse);
    f.gbuffer.encode(f.pass);
    expect(() => f.gbuffer.encode(f.pass)).toThrow();
    expect(f.pass.draw).toHaveBeenCalledOnce();
    f.gbuffer.destroy();
  });

  it('rejects a native encode failure without reusing the partial draw on a later call', async () => {
    const f = fixture();
    await f.gbuffer.warmup();
    f.gbuffer.prepare(f.color, f.depth, f.inverse);
    const failure = new DOMException('Pass already ended');
    vi.mocked(f.pass.draw).mockImplementationOnce(() => { throw failure; });
    expect(() => f.gbuffer.encode(f.pass)).toThrow(expect.objectContaining({
      code: GeoForgeErrorCode.SUBMISSION_FAILED, cause: failure,
    }));
    expect(() => f.gbuffer.encode(f.pass)).toThrow(expect.objectContaining({ code: GeoForgeErrorCode.INVALID_RENDER_GRAPH }));
    expect(f.pass.draw).toHaveBeenCalledOnce();
    f.gbuffer.destroy();
  });

  it('does not allocate before native shader compilation succeeds and can retry after rejection', async () => {
    const f = fixture();
    f.compile.mockRejectedValueOnce(new DOMException('Invalid shader'));
    await expect(f.gbuffer.warmup()).rejects.toMatchObject({ code: GeoForgeErrorCode.SHADER_COMPILE_FAILED });
    expect(f.acquire).not.toHaveBeenCalled();
    await f.gbuffer.warmup();
    expect(f.compile).toHaveBeenCalledTimes(2);
    expect(f.acquire).toHaveBeenCalledOnce();
    f.gbuffer.destroy();
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('rolls back partial warmup allocation and can retry the same cached pipeline', async () => {
    const f = fixture();
    f.createBindGroup.mockImplementationOnce(() => { throw new DOMException('Invalid binding'); });
    await expect(f.gbuffer.warmup()).rejects.toMatchObject({ code: GeoForgeErrorCode.RESOURCE_CREATE_FAILED });
    expect(f.release).toHaveBeenCalledOnce();
    expect(() => f.gbuffer.prepare(f.color, f.depth, f.inverse)).toThrow();
    await f.gbuffer.warmup();
    f.gbuffer.prepare(f.color, f.depth, f.inverse);
    f.gbuffer.encode(f.pass);
    expect(f.compile).toHaveBeenCalledOnce();
    f.gbuffer.destroy();
    expect(f.release).toHaveBeenCalledTimes(2);
  });

  it('cannot resurrect a removed generation when asynchronous compilation completes', async () => {
    const f = fixture();
    const warmup = f.gbuffer.warmup();
    f.gbuffer.destroy();
    await expect(warmup).rejects.toMatchObject({ code: GeoForgeErrorCode.RESOURCE_DESTROYED });
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.createBindGroup).not.toHaveBeenCalled();
    await expect(f.gbuffer.warmup()).rejects.toMatchObject({ code: GeoForgeErrorCode.RESOURCE_DESTROYED });
  });
});
