import { describe, expect, it, vi } from 'vitest';
import { createPipelineCache, type PipelineDescriptor } from '../../src/packages/gpu/src/l2/pipeline-cache.ts';
import { createShaderAssembler } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';
import { registerGlobeSurfaceShaders } from '../../src/packages/gpu/src/l2/globe-surface-shaders.ts';
import { registerGlobeEnvironmentShaders } from '../../src/packages/gpu/src/l2/globe-environment-shaders.ts';
import { createGlobePipelineDescriptor } from '../../src/packages/gpu/src/l2/globe-pipeline-descriptors.ts';
import { snapshotPipelineInputLayouts, type PipelineInputLayouts } from '../../src/packages/gpu/src/l2/pipeline-layouts.ts';

/** Observe descriptors passed to the native boundary; browser tests independently verify their pixels. */
function make() {
  const native = vi.fn(async (_descriptor: GPURenderPipelineDescriptor) => ({} as GPURenderPipeline));
  const layout = vi.fn((descriptor: GPUPipelineLayoutDescriptor) => descriptor as unknown as GPUPipelineLayout);
  const device = { createShaderModule: vi.fn(() => ({})), createBindGroupLayout: vi.fn(value => value),
    createPipelineLayout: layout, createRenderPipelineAsync: native } as unknown as GPUDevice;
  const assembler = createShaderAssembler(createUniformLayoutBuilder());
  registerGlobeSurfaceShaders(assembler); registerGlobeEnvironmentShaders(assembler);
  return { cache: createPipelineCache(device, assembler), native, layout };
}

describe('explicit pipeline input layouts', () => {
  it('distinguishes legacy, RTC and fullscreen inputs and uses explicit group indices', async () => {
    const h = make(), surface = createGlobePipelineDescriptor('surface', 'rgba8unorm');
    const { vertexBuffers: _v, bindGroupLayouts: _b, ...legacy } = surface;
    await h.cache.getOrCreateAsync(legacy); await h.cache.getOrCreateAsync(surface);
    await h.cache.getOrCreateAsync(createGlobePipelineDescriptor('sky', 'rgba8unorm'));
    expect(h.native.mock.calls.map(([value]) => Array.from(value.vertex.buffers ?? []).map(buffer => buffer?.arrayStride))).toEqual([[48], [32], []]);
    expect(h.layout.mock.calls.map(([value]) => Array.from(value.bindGroupLayouts).length)).toEqual([4, 1]);
    const keys = Object.keys(h.cache.sessionStats).map(key => JSON.parse(key));
    expect(keys[0]).not.toHaveProperty('vertexBuffers');
    expect(keys[1].bindGroupLayouts[1].entries).toEqual([]);
    expect(keys[1].bindGroupLayouts[3].entries[1]).toMatchObject({ binding: 1, texture: { sampleType: 'float' } });
    expect(keys[2].vertexBuffers).toEqual([]);
    const count = h.layout.mock.calls.length;
    await h.cache.getOrCreateAsync({ ...surface, bindGroupLayouts: [] });
    expect(h.layout.mock.calls).toHaveLength(count + 1);
    expect(h.layout.mock.calls.at(-1)![0].bindGroupLayouts).toEqual([]);
  });

  it('snapshots nested dictionaries and canonicalizes their property order', async () => {
    const h = make(), original = createGlobePipelineDescriptor('surface', 'rgba8unorm');
    const mutable = structuredClone(original) as { vertexBuffers: { arrayStride: number; attributes: object[] }[];
      bindGroupLayouts: { entries: { visibility: number }[] }[] } & PipelineDescriptor;
    const first = h.cache.getOrCreateAsync(mutable);
    mutable.vertexBuffers[0]!.arrayStride = 48; mutable.bindGroupLayouts[0]!.entries[0]!.visibility = 7;
    const pipeline = await first, native = h.native.mock.calls[0]![0];
    expect(Array.from(native.vertex.buffers!)[0]!.arrayStride).toBe(32);
    expect(Object.keys(h.cache.sessionStats).map(key => JSON.parse(key))[0].bindGroupLayouts[0].entries[0].visibility).toBe(3);
    const reordered = { ...original, vertexBuffers: original.vertexBuffers!.map(buffer => ({ ...buffer,
      attributes: buffer.attributes.map(attribute => ({ format: attribute.format, offset: attribute.offset, shaderLocation: attribute.shaderLocation })) })) };
    expect(await h.cache.getOrCreateAsync(reordered)).toBe(pipeline);
    expect(h.native).toHaveBeenCalledTimes(1);
    await h.cache.getOrCreateAsync(mutable); expect(h.native).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed or nonserializable layouts before native compilation', async () => {
    const h = make(), base = createGlobePipelineDescriptor('surface', 'rgba8unorm');
    const attribute = { shaderLocation: 0, offset: 0, format: 'float32x3' };
    const binding = { binding: 0, visibility: 3, buffer: { type: 'uniform' } };
    const cycle: Record<string, unknown> = {}; cycle['cycle'] = cycle;
    const cases: unknown[] = [
      { vertexBuffers: null }, { vertexBuffers: [{ arrayStride: NaN, attributes: [] }] },
      { vertexBuffers: [{ arrayStride: 2, attributes: [] }] }, { vertexBuffers: [{ arrayStride: 32, attributes: [attribute, attribute] }] },
      { vertexBuffers: [{ arrayStride: 32, attributes: [{ ...attribute, offset: -1 }] }] },
      { vertexBuffers: [{ arrayStride: 32, attributes: [], stepMode: 'invalid' }] },
      { bindGroupLayouts: null }, { bindGroupLayouts: [{ entries: [binding, binding] }] },
      { bindGroupLayouts: [{ entries: [{ ...binding, visibility: 8 }] }] },
      { bindGroupLayouts: [{ entries: [{ ...binding, sampler: {} }] }] },
      { bindGroupLayouts: [{ entries: [{ binding: 0, visibility: 3 }] }] },
      { bindGroupLayouts: [{ entries: [{ ...binding, buffer: { minBindingSize: Infinity } }] }] },
      { bindGroupLayouts: [new Date()] }, { bindGroupLayouts: [cycle] },
    ];
    for (const value of cases) {
      expect(() => snapshotPipelineInputLayouts(value as PipelineInputLayouts)).toThrow();
      await expect(h.cache.getOrCreateAsync({ ...base, ...value as PipelineInputLayouts })).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE' });
    }
    expect(h.native).not.toHaveBeenCalled(); expect(h.cache.stats.cacheMisses).toBe(0);
  });
});
