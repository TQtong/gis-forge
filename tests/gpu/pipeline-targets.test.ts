import { describe, expect, it, vi } from 'vitest';
import { createPipelineCache, type PipelineDescriptor } from '../../src/packages/gpu/src/l2/pipeline-cache.ts';
import { createShaderAssembler } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';

const base: PipelineDescriptor = { shaderVariant: { projection: 'mercator', geometry: 'polygon', style: 'fill_solid', features: [] },
  topology: 'triangle-list', cullMode: 'none', depthCompare: 'greater', depthWriteEnabled: true,
  colorFormat: 'rgba8unorm', depthFormat: 'depth32float', sampleCount: 1 };

/** Observe the native boundary in both creation paths; actual attachment contents have separate GPU coverage. */
function make() {
  const create = vi.fn((_value: GPURenderPipelineDescriptor) => ({} as GPURenderPipeline));
  const device = { createShaderModule: vi.fn(() => ({})), createBindGroupLayout: vi.fn(() => ({})), createPipelineLayout: vi.fn(() => ({})),
    createRenderPipeline: create, createRenderPipelineAsync: vi.fn(async value => create(value)) } as unknown as GPUDevice;
  return { cache: createPipelineCache(device, createShaderAssembler(createUniformLayoutBuilder())), create };
}

describe('pipeline color/depth attachments', () => {
  it.each(['sync', 'async'] as const)('%s creation preserves legacy, MRT, null locations and depth-only targets', async mode => {
    const h = make(), request = (descriptor: PipelineDescriptor) => mode === 'sync' ? h.cache.getOrCreate(descriptor) : h.cache.getOrCreateAsync(descriptor);
    await request(base);
    const targets: (GPUColorTargetState | null)[] = [{ format: 'rgba16float' }, null, { format: 'rg16float', writeMask: 3 }];
    await request({ ...base, colorTargets: targets });
    await request({ ...base, colorTargets: [] });
    await request({ ...base, depthFormat: null, depthWriteEnabled: false });
    const native = h.create.mock.calls.map(([value]) => value);
    expect(native[0]!.fragment!.targets).toEqual([{ format: 'rgba8unorm', blend: undefined }]);
    expect(native[1]!.fragment!.targets).toEqual(targets);
    expect(native[2]!.fragment!.targets).toEqual([]);
    expect(native[3]!.depthStencil).toBeUndefined();
    expect(native[0]!.depthStencil).toMatchObject({ format: 'depth32float', depthCompare: 'greater', depthWriteEnabled: true });
    const keys = Object.keys(h.cache.sessionStats).map(value => JSON.parse(value));
    expect(keys[0]).not.toHaveProperty('colorTargets');
    expect(keys[1].colorTargets[1]).toBeNull(); expect(keys[2].colorTargets).toEqual([]); expect(keys[3].depthFormat).toBeNull();
  });

  it('snapshots independent blending and masks, while retaining attachment order in identity', async () => {
    const h = make();
    const targets: GPUColorTargetState[] = [{ format: 'rgba16float', writeMask: 9,
      blend: { color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' }, alpha: {} } }, { format: 'rg16float' }];
    const input = { ...base, colorTargets: targets }, first = h.cache.getOrCreateAsync(input);
    targets[0]!.writeMask = 3; targets[0]!.blend!.color.dstFactor = 'zero'; targets.push({ format: 'rgba8unorm' });
    const pipeline = await first, original = Array.from(h.create.mock.calls[0]![0].fragment!.targets);
    expect(original).toHaveLength(2); expect(original[0]).toMatchObject({ writeMask: 9, blend: { color: { dstFactor: 'one' } } });
    const reorderedFields: PipelineDescriptor = { ...base, colorTargets: [{ writeMask: 9,
      blend: { alpha: {}, color: { dstFactor: 'one', srcFactor: 'one', operation: 'add' } }, format: 'rgba16float' }, { format: 'rg16float' }] };
    expect(await h.cache.getOrCreateAsync(reorderedFields)).toBe(pipeline);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(await h.cache.getOrCreateAsync({ ...reorderedFields, colorTargets: [...reorderedFields.colorTargets!].reverse() })).not.toBe(pipeline);
    await h.cache.getOrCreateAsync(input); expect(h.create).toHaveBeenCalledTimes(3);
  });

  it('rejects malformed targets and contradictory depth state before either native path', async () => {
    const h = make(), invalid: unknown[] = [null, {}, [undefined], new Array(1), [new Date()], [{ format: '' }],
      [{ format: 'rgba8unorm', writeMask: NaN }], [{ format: 'rgba8unorm', writeMask: 16 }],
      [{ format: 'rgba8unorm', writeMask: -1 }], [{ format: 'rgba8unorm', writeMask: 0.5 }],
      [{ format: 'rgba8unorm', blend: null }], [{ format: 'rgba8unorm', blend: {} }],
      [{ format: 'rgba8unorm', blend: { color: [], alpha: {} } }],
      [{ format: 'rgba8unorm', blend: { color: { operation: Infinity }, alpha: {} } }]];
    for (const colorTargets of invalid) {
      const input = { ...base, colorTargets } as PipelineDescriptor;
      expect(() => h.cache.getOrCreate(input)).toThrow(expect.objectContaining({ code: 'GPU_SHADER_COMPILE' }));
      await expect(h.cache.getOrCreateAsync(input)).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE' });
      expect(h.cache.has(input)).toBe(false);
    }
    await expect(h.cache.getOrCreateAsync({ ...base, depthFormat: null })).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE' });
    expect(h.create).not.toHaveBeenCalled(); expect(h.cache.stats.cacheMisses).toBe(0);
  });
});
