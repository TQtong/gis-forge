import { describe, expect, it, vi } from 'vitest';
import { createPipelineCache, type PipelineCache, type PipelineDescriptor, type CompileProgressEvent } from '../../src/packages/gpu/src/l2/pipeline-cache.ts';
import { createShaderAssembler } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';

const descriptor: PipelineDescriptor = { shaderVariant: { projection: 'mercator', geometry: 'polygon', style: 'fill_solid', features: [] },
  topology: 'triangle-list', cullMode: 'back', depthCompare: 'greater', depthWriteEnabled: true,
  colorFormat: 'rgba8unorm', depthFormat: 'depth32float', sampleCount: 1 };
const compute = '@compute @workgroup_size(1) fn cs_main() {}';
type Pipeline = GPURenderPipeline & GPUComputePipeline & { destroy: ReturnType<typeof vi.fn> };

/** A deterministic native-result gate; rendering itself is verified separately on real WebGPU. */
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
function pipeline(): Pipeline { return { destroy: vi.fn() } as unknown as Pipeline; }

/** Use the actual assembler/cache with controllable GPU compilation completion. */
function harness(kind: 'render' | 'compute', onProgress?: (event: CompileProgressEvent, cache: PipelineCache) => void) {
  const jobs: ReturnType<typeof deferred<Pipeline>>[] = [], events: CompileProgressEvent[] = [];
  const start = vi.fn(() => { const job = deferred<Pipeline>(); jobs.push(job); return job.promise; });
  const synchronous = vi.fn(pipeline);
  const device = { createShaderModule: vi.fn(() => ({})), createBindGroupLayout: vi.fn(() => ({})), createPipelineLayout: vi.fn(() => ({})),
    createRenderPipelineAsync: start, createComputePipelineAsync: start,
    createRenderPipeline: synchronous, createComputePipeline: synchronous } as unknown as GPUDevice;
  const cache = createPipelineCache(device, createShaderAssembler(createUniformLayoutBuilder()), {
    onCompileProgress: event => { events.push(event); onProgress?.(event, cache); },
  });
  const request = () => kind === 'render' ? cache.getOrCreateAsync(descriptor) : cache.getOrCreateComputeAsync(compute);
  const sync = () => kind === 'render' ? cache.getOrCreate(descriptor) : cache.getOrCreateCompute(compute);
  return { cache, jobs, events, start, request, sync };
}

/** Drain reactions after explicitly settling a known controlled native Promise. */
async function settle() { for (let i = 0; i < 8; i++) await Promise.resolve(); }

describe.each(['render', 'compute'] as const)('%s asynchronous pipeline ownership', kind => {
  it('deduplicates concurrent requests and retains a reusable completed pipeline', async () => {
    const h = harness(kind), a = h.request(), b = h.request(), value = pipeline();
    expect(h.jobs).toHaveLength(1); expect(h.cache.stats).toMatchObject({ cacheHits: 1, cacheMisses: 1, compilationQueue: 1 });
    h.jobs[0]!.resolve(value); expect(await a).toBe(value); expect(await b).toBe(value);
    expect(await h.request()).toBe(value); expect(h.cache.stats).toMatchObject({ cacheSize: 1, compilationQueue: 0 });
    h.cache.clear(); expect(value.destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects old waiters immediately and isolates a new pending request with the same key', async () => {
    const h = harness(kind), old = Promise.allSettled([h.request(), h.request()]);
    h.cache.clear();
    for (const result of await old) expect(result).toMatchObject({ status: 'rejected', reason: { code: 'GPU_RESOURCE_DESTROYED' } });
    const current = h.request(), obsolete = pipeline();
    h.jobs[0]!.resolve(obsolete); await settle();
    expect(obsolete.destroy).toHaveBeenCalledTimes(1);
    expect(h.cache.stats).toMatchObject({ cacheSize: 0, compilationQueue: 1, compilationTimeMs: 0 });
    const follower = h.request(); expect(h.jobs).toHaveLength(2);
    const value = pipeline(); h.jobs[1]!.resolve(value);
    expect(await current).toBe(value); expect(await follower).toBe(value);
    expect(h.cache.stats).toMatchObject({ cacheSize: 1, compilationQueue: 0, cacheMisses: 1, cacheHits: 1 });
    expect(h.events.filter(event => event.type === 'done')).toHaveLength(1);
    h.cache.clear();
  });

  it('handles a late failure after clear without corrupting stats or rejecting a new request', async () => {
    const h = harness(kind), old = h.request().catch(error => error); h.cache.clear();
    expect(await old).toMatchObject({ code: 'GPU_RESOURCE_DESTROYED' });
    const current = h.request(); h.jobs[0]!.reject(new Error('obsolete failure')); await settle();
    expect(h.cache.compilationQueue).toBe(1); expect(h.events.filter(event => event.type === 'error')).toHaveLength(0);
    const value = pipeline(); h.jobs[1]!.resolve(value); expect(await current).toBe(value); h.cache.clear();
  });

  it('preserves the native failure cause, clears pending ownership and retries', async () => {
    const h = harness(kind), failure = new Error('native compile failed'), result = h.request().catch(error => error);
    h.jobs[0]!.reject(failure); expect(await result).toMatchObject({ code: 'GPU_SHADER_COMPILE', cause: failure });
    expect(h.cache.stats).toMatchObject({ cacheSize: 0, compilationQueue: 0 });
    const retry = h.request(), value = pipeline(); expect(h.jobs).toHaveLength(2);
    h.jobs[1]!.resolve(value); expect(await retry).toBe(value); h.cache.clear();
  });

  it('retains a synchronously published result when earlier async work finishes', async () => {
    const h = harness(kind), request = h.request(), published = h.sync(), redundant = pipeline();
    h.jobs[0]!.resolve(redundant); expect(await request).toBe(published);
    expect(redundant.destroy).toHaveBeenCalledTimes(1); expect(await h.request()).toBe(published);
    expect(h.cache.stats).toMatchObject({ cacheSize: 1, compilationQueue: 0 }); h.cache.clear();
  });

  it('survives clear from the start-progress callback without starting obsolete native work', async () => {
    const h = harness(kind, (event, cache) => { if (event.type === 'start') cache.clear(); });
    await expect(h.request()).rejects.toMatchObject({ code: 'GPU_RESOURCE_DESTROYED' });
    expect(h.start).not.toHaveBeenCalled(); expect(h.cache.stats).toMatchObject({ cacheSize: 0, compilationQueue: 0, compilationTimeMs: 0 });
  });
});

describe('pipeline warmup cancellation', () => {
  it('rejects malformed async inputs before changing cache statistics or starting GPU work', async () => {
    const h = harness('render');
    await expect(h.cache.getOrCreateAsync(null as unknown as PipelineDescriptor)).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE' });
    await expect(h.cache.getOrCreateComputeAsync(null as unknown as string)).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE' });
    expect(h.jobs).toHaveLength(0); expect(h.cache.stats).toMatchObject({ cacheSize: 0, compilationQueue: 0, cacheMisses: 0 });
  });

  it('cancels automatic warmup when its progress callback clears the owner', async () => {
    const h = harness('render');
    const task = h.cache.autoWarmup({ onWarmupProgress: () => h.cache.clear() }).catch(error => error);
    h.jobs[0]!.resolve(pipeline()); expect(await task).toMatchObject({ code: 'GPU_RESOURCE_DESTROYED' });
    expect(h.jobs).toHaveLength(1); expect(h.cache.stats).toMatchObject({ cacheSize: 0, compilationQueue: 0 });
  });

  it.each(['warmup', 'autoWarmup'] as const)('stops %s before it starts another descriptor after clear', async method => {
    const h = harness('render');
    const task = (method === 'warmup' ? h.cache.warmup([descriptor, { ...descriptor, cullMode: 'none' }]) : h.cache.autoWarmup()).catch(error => error);
    expect(h.jobs).toHaveLength(1); h.cache.clear();
    expect(await task).toMatchObject({ code: 'GPU_RESOURCE_DESTROYED' });
    h.jobs[0]!.resolve(pipeline()); await settle();
    expect(h.jobs).toHaveLength(1); expect(h.cache.stats).toMatchObject({ cacheSize: 0, compilationQueue: 0, compilationTimeMs: 0 });
  });
});
