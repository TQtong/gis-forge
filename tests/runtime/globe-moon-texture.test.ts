import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlobeMoonTexture } from '../../src/packages/runtime/src/globe-moon-texture.ts';
import type { RenderResourceScope } from '../../src/packages/runtime/src/render-resources.ts';
import type { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';

/** Controllable asynchronous operation with no timer dependence. */
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
/** Flush scheduler/decode/compile/error-scope continuations. */
async function flush() { for (let i = 0; i < 24; i++) await Promise.resolve(); }
/** Real request scheduling with mocked platform GPU and decoder boundaries. */
function setup() {
  const bitmap = { width: 1024, height: 512, close: vi.fn() } as unknown as ImageBitmap;
  const fetcher = vi.fn(async () => new Response(new Blob(['image'], { type: 'image/webp' })));
  const decode = vi.fn(async () => bitmap); vi.stubGlobal('fetch', fetcher); vi.stubGlobal('createImageBitmap', decode);
  const retired = deferred<void>(), scopes: RenderResourceScope[] = [], disposals: ReturnType<typeof vi.fn>[] = [];
  const texture = { width: 1024, height: 512, view: {}, texture: { createView: vi.fn(() => ({})) } };
  const upload = vi.fn(() => texture), pop = vi.fn(async (): Promise<GPUError | null> => null);
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() };
  const device = { queue: { onSubmittedWorkDone: () => retired.promise, submit: vi.fn() }, pushErrorScope: vi.fn(), popErrorScope: pop,
    createBindGroup: vi.fn(() => ({})), createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: () => ({}) }) } as unknown as GPUDevice;
  const compile = vi.fn(async () => ({ getBindGroupLayout: () => ({}) }));
  const makeScope = () => { let alive = true;
    const dispose = vi.fn(() => { alive = false; }); disposals.push(dispose);
    const scope = { get gpuMemoryBytes() { return alive && upload.mock.calls.length > 0 ? 2796204 : 0; }, dispose,
      services: { uploader: { uploadTexture: upload }, pipelineCache: { getOrCreateAsync: compile } } } as unknown as RenderResourceScope;
    scopes.push(scope); return scope;
  };
  const changed = vi.fn(), errors: GeoForgeError[] = [], moon = new GlobeMoonTexture(device, makeScope, 'https://local.test/moon.webp', changed, error => errors.push(error));
  return { moon, bitmap, fetcher, decode, retired, scopes, disposals, upload, pop, compile, errors, changed, device };
}
afterEach(() => vi.unstubAllGlobals());

describe('lunar asset lifetime', () => {
  it('publishes only after decode and GPU validation, then retires behind the submitted queue', async () => {
    const h = setup(), gate = deferred<GPUError | null>(); h.pop.mockImplementationOnce(() => gate.promise);
    h.moon.setEnabled(true); await flush();
    expect(h.moon.status.status).toBe('initializing'); expect(h.moon.view).toBeNull();
    gate.resolve(null); await flush(); expect(h.moon.status.status).toBe('ready'); expect(h.moon.view).not.toBeNull();
    expect(h.bitmap.close).toHaveBeenCalledTimes(1); expect(h.device.popErrorScope).toHaveBeenCalledTimes(2);
    h.moon.setEnabled(false); expect(h.moon.view).toBeNull(); expect(h.moon.status.gpuMemoryBytes).toBe(2796204);
    h.retired.resolve(); await flush(); expect(h.moon.status.gpuMemoryBytes).toBe(0);
    h.moon.destroy(); expect(h.disposals[0]).toHaveBeenCalledTimes(1); expect(h.errors).toEqual([]);
  });
  it('cancels a late decoder without allocating or publishing', async () => {
    const h = setup(), gate = deferred<ImageBitmap>(); h.decode.mockImplementationOnce(() => gate.promise);
    h.moon.setEnabled(true); await flush(); h.moon.setEnabled(false); gate.resolve(h.bitmap); await flush();
    expect(h.scopes).toHaveLength(0); expect(h.bitmap.close).toHaveBeenCalledTimes(1); expect(h.errors).toEqual([]);
    expect(h.moon.status.status).toBe('disabled'); h.moon.destroy();
  });
  it('does not publish after destruction while compilation is pending', async () => {
    const h = setup(), gate = deferred<{ getBindGroupLayout: () => object }>(); h.compile.mockImplementationOnce(() => gate.promise);
    h.moon.setEnabled(true); await flush(); h.moon.destroy(); gate.resolve({ getBindGroupLayout: () => ({}) }); await flush();
    expect(h.upload).not.toHaveBeenCalled(); expect(h.disposals[0]).toHaveBeenCalledTimes(1);
    expect(h.bitmap.close).toHaveBeenCalledTimes(1); expect(h.errors).toEqual([]); expect(h.moon.view).toBeNull();
  });
  it.each(['content', 'dimensions', 'upload', 'validation', 'allocation'])('rolls back %s failure and retries only when explicitly requested', async kind => {
    const h = setup();
    if (kind === 'content') h.fetcher.mockResolvedValueOnce(new Response('not image'));
    if (kind === 'dimensions') h.decode.mockResolvedValueOnce({ width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap);
    if (kind === 'upload') h.upload.mockImplementationOnce(() => { throw new Error('copy failed'); });
    if (kind === 'validation') h.pop.mockResolvedValueOnce({ message: 'invalid GPU texture' } as GPUError);
    if (kind === 'allocation') h.pop.mockResolvedValueOnce(null).mockResolvedValueOnce({ message: 'out of memory' } as GPUError);
    h.moon.setEnabled(true); await flush();
    expect(h.moon.status).toMatchObject({ status: 'error', gpuMemoryBytes: 0 });
    expect(h.errors).toHaveLength(1); expect(h.errors[0].code).toBe('DATA_EFFECT_ASSET_LOAD');
    h.moon.setEnabled(true); await flush(); expect(h.fetcher).toHaveBeenCalledTimes(1);
    h.moon.retry(); await flush(); expect(h.moon.status.status).toBe('ready');
    h.moon.destroy(); expect(h.moon.status.gpuMemoryBytes).toBe(0);
  });
  it('keeps a new texture when an older retiring owner finishes', async () => {
    const h = setup(); h.moon.setEnabled(true); await flush(); h.moon.setEnabled(false);
    h.moon.setEnabled(true); await flush(); expect(h.moon.status.gpuMemoryBytes).toBe(2 * 2796204);
    h.retired.resolve(); await flush(); expect(h.moon.status).toMatchObject({ status: 'ready', gpuMemoryBytes: 2796204 });
    h.moon.destroy(); expect(h.disposals.every(dispose => dispose.mock.calls.length === 1)).toBe(true);
  });
});
