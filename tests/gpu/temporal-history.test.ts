import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TemporalHistory } from '../../src/packages/gpu/src/l2/temporal-history.ts';
import type { TextureHandle, TextureManager } from '../../src/packages/gpu/src/l1/texture-manager.ts';
import type { TemporalHistoryController, TemporalHistoryTextureSpec } from '../../src/packages/core/src/types/temporal-history.ts';

/** Controlled GPU completion, independent of encoding and publication. */
function gate() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
/** L1 identities model ownership only; browser tests exercise native textures and sampling. */
function fixture(specs: readonly TemporalHistoryTextureSpec[] = [{ name: 'color', format: 'rgba16float' }]) {
  const live = new Set<TextureHandle>(), created: TextureHandle[] = [], released: TextureHandle[] = [];
  let failAt = -1, completion = Promise.resolve();
  const manager = {
    create(descriptor: GPUTextureDescriptor, label: string) {
      if (created.length === failAt) throw new Error('injected allocation');
      const size = descriptor.size as number[];
      const handle = { id: label + created.length, texture: {} as GPUTexture, view: {} as GPUTextureView,
        width: size[0]!, height: size[1]!, format: descriptor.format };
      created.push(handle); live.add(handle); return handle;
    },
    release(handle: TextureHandle) { expect(live.delete(handle)).toBe(true); released.push(handle); },
  } as unknown as TextureManager;
  const queue = { onSubmittedWorkDone: vi.fn(() => completion) } as unknown as GPUQueue;
  const device = { queue, limits: { maxTextureDimension2D: 8192 } } as unknown as GPUDevice;
  const history = new TemporalHistory(device, manager, specs);
  return { history, created, released, live, queue,
    failAt(value: number) { failAt = value; }, completion(value: Promise<void>) { completion = value; } };
}
/** Metadata is independent from the history implementation under test. */
function frame(frameIndex: number, patch: Partial<Parameters<TemporalHistoryController['begin']>[0]> = {}) {
  return { frameIndex, sceneVersion: 0, surfaceVersion: 1, historyValid: true, historyInvalidation: null, ...patch };
}

beforeEach(() => vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4, COPY_SRC: 1, COPY_DST: 2 }));
afterEach(() => vi.unstubAllGlobals());

describe('independent submission-owned temporal histories', () => {
  it('rejects scaled dimensions beyond the native device limit before creating invalid textures', () => {
    const f = fixture([{ name: 'color', format: 'rgba16float', scale: 2 }]);
    expect(() => f.history.resize(4097, 8)).toThrow('device texture limit');
    expect(f.created).toHaveLength(0); expect(f.live.size).toBe(0);
    f.history.resize(8, 8); const previous = f.history.access.previous('color');
    expect(() => f.history.resize(8, 4097)).toThrow('device texture limit');
    expect(f.history.access.previous('color')).toBe(previous); expect(f.live.size).toBe(2); f.history.dispose();
  });
  it('allocates complete scaled pairs lazily and never aliases previous/current channels', () => {
    const f = fixture([{ name: 'color', format: 'rgba16float', scale: .5 }, { name: 'depth', format: 'r32float', scale: .5 }]);
    expect(f.created).toHaveLength(0); expect(f.history.access.valid).toBe(false);
    f.history.resize(257, 191); expect(f.created).toHaveLength(4);
    for (const handle of f.created) expect([handle.width, handle.height]).toEqual([129, 96]);
    expect(f.history.access.previous('color')).not.toBe(f.history.access.current('color'));
    expect(f.history.access.previous('color')).not.toBe(f.history.access.previous('depth'));
    f.history.resize(257, 191); expect(f.created).toHaveLength(4);
    f.history.dispose(); f.history.dispose(); expect(f.live.size).toBe(0); expect(f.released).toHaveLength(4);
  });

  it('publishes only after submission and reuses the same views without allocating on ordinary frames', async () => {
    const f = fixture(); f.history.resize(8, 8);
    const first = f.history.access.current('color'), previous = f.history.access.previous('color');
    f.history.begin(frame(0)); const token = f.history.seal();
    expect(f.history.access.previous('color')).toBe(previous); expect(f.history.access.valid).toBe(false);
    const done = token.submitted(); expect(token.submitted()).toBe(done);
    expect(f.history.access.previous('color')).toBe(first); expect(f.history.access.previousFrameIndex).toBe(0);
    token.discard(); expect(f.history.access.valid).toBe(true); await done;
    for (let i = 1; i <= 100; i++) {
      f.history.begin(frame(i)); expect(f.history.access.valid).toBe(true);
      await f.history.seal().submitted();
    }
    expect(f.created).toHaveLength(2); expect(f.history.access.previous('color')).toBe(first);
    f.history.dispose();
  });

  it('discards failed encoding and sealed work without advancing the last successful bank', async () => {
    const f = fixture(); f.history.resize(8, 8); f.history.begin(frame(0)); await f.history.seal().submitted();
    const previous = f.history.access.previous('color');
    f.history.begin(frame(1)); const token = f.history.seal(); token.discard(); token.discard();
    await token.submitted(); expect(f.history.access.previous('color')).toBe(previous);
    expect(f.history.access.previousFrameIndex).toBe(0); expect(f.history.access.invalidation).toBe('failure');
    f.history.begin(frame(1)); expect(f.history.access.valid).toBe(false); f.history.discard(); f.history.discard();
    f.history.dispose(); expect(f.live.size).toBe(0);
  });

  it('keeps local invalidations independent and forbids publication after invalidation of a sealed frame', async () => {
    const a = fixture(), b = fixture();
    for (const f of [a, b]) { f.history.resize(8, 8); f.history.begin(frame(0)); await f.history.seal().submitted(); }
    a.history.access.invalidate(); expect(a.history.access.valid).toBe(false); expect(b.history.access.valid).toBe(true);
    a.history.begin(frame(1)); await a.history.seal().submitted(); expect(a.history.access.valid).toBe(true);
    a.history.begin(frame(2)); const token = a.history.seal(), previous = a.history.access.previous('color');
    a.history.access.invalidate('camera-cut'); await token.submitted();
    expect(a.history.access.previous('color')).toBe(previous); expect(a.history.access.previousFrameIndex).toBe(1);
    expect(a.history.access.invalidation).toBe('camera-cut'); expect(b.history.access.valid).toBe(true);
    a.history.dispose(); b.history.dispose();
  });

  it.each(['camera-cut', 'time-jump', 'hidden', 'failure'] as const)('rejects globally invalid %s history', async reason => {
    const f = fixture(); f.history.resize(8, 8); f.history.begin(frame(0)); await f.history.seal().submitted();
    f.history.begin(frame(1, { historyValid: false, historyInvalidation: reason }));
    expect(f.history.access.valid).toBe(false); expect(f.history.access.invalidation).toBe(reason);
    await f.history.seal().submitted(); expect(f.history.access.valid).toBe(true); f.history.dispose();
  });

  it.each([{ patch: { sceneVersion: 2 }, reason: 'scene' }, { patch: { surfaceVersion: 2 }, reason: 'surface' },
    { patch: { frameIndex: 3 }, reason: 'first-frame' }])('detects discontinuity $reason even if the shared frame is valid', async ({ patch, reason }) => {
    const f = fixture(); f.history.resize(8, 8); f.history.begin(frame(0)); await f.history.seal().submitted();
    f.history.begin(frame(1, patch)); expect(f.history.access.invalidation).toBe(reason); f.history.discard(); f.history.dispose();
  });

  it('rolls back partial allocation and preserves an existing usable pair', async () => {
    const f = fixture(); f.history.resize(8, 8); f.history.begin(frame(0)); await f.history.seal().submitted();
    const previous = f.history.access.previous('color'); f.failAt(3);
    expect(() => f.history.resize(16, 16)).toThrow('injected allocation');
    expect(f.live.size).toBe(2); expect(f.released).toHaveLength(1);
    expect(f.history.access.previous('color')).toBe(previous); expect(f.history.access.valid).toBe(true);
    f.failAt(-1); f.history.resize(16, 16); await Promise.resolve();
    expect(f.live.size).toBe(2); expect(f.history.access.invalidation).toBe('surface'); f.history.dispose();
  });

  it('retires resize and disabled banks only after their last submitted use', async () => {
    const f = fixture(), first = gate(), second = gate(); f.completion(first.promise); f.history.resize(8, 8);
    f.history.begin(frame(0)); const old = f.history.seal().submitted();
    f.history.resize(16, 16); expect(f.live.size).toBe(4);
    f.completion(second.promise); f.history.begin(frame(1)); const last = f.history.seal().submitted();
    f.history.release(); f.history.release(); expect(f.live.size).toBe(4);
    first.resolve(); await old; await Promise.resolve(); expect(f.live.size).toBe(2);
    second.resolve(); await last; await Promise.resolve(); expect(f.live.size).toBe(0);
    f.history.resize(8, 8); expect(f.history.access.valid).toBe(false); expect(f.history.access.previousFrameIndex).toBe(-1);
    f.history.resize(0, 8); expect(f.live.size).toBe(0); f.history.dispose();
  });

  it('uses the latest ordered queue completion for multiple in-flight frames', async () => {
    const f = fixture(), first = gate(), last = gate(); f.history.resize(8, 8); f.completion(first.promise);
    f.history.begin(frame(0)); const a = f.history.seal().submitted(); f.completion(last.promise);
    f.history.begin(frame(1)); expect(f.history.access.valid).toBe(true); const b = f.history.seal().submitted();
    f.history.release(); first.resolve(); await a; expect(f.live.size).toBe(2);
    last.resolve(); await b; await Promise.resolve(); expect(f.live.size).toBe(0); f.history.dispose();
  });

  it('propagates current completion failure without letting old epochs invalidate replacements', async () => {
    const f = fixture(), old = gate(); f.completion(old.promise); f.history.resize(8, 8);
    f.history.begin(frame(0)); const a = f.history.seal().submitted();
    f.history.resize(16, 16); f.completion(Promise.resolve()); f.history.begin(frame(1)); await f.history.seal().submitted();
    old.reject(new Error('old device')); await expect(a).rejects.toThrow('old device'); expect(f.history.access.valid).toBe(true);
    const current = gate(); f.completion(current.promise); f.history.begin(frame(2)); const b = f.history.seal().submitted();
    current.reject(new Error('current failure')); await expect(b).rejects.toThrow('current failure');
    expect(f.history.access.invalidation).toBe('failure'); f.history.dispose(); expect(f.live.size).toBe(0);
  });

  it('cancels encoding and fences views after teardown, including late completion', async () => {
    const f = fixture(), pending = gate(); f.completion(pending.promise); f.history.resize(8, 8);
    f.history.begin(frame(0)); const a = f.history.seal().submitted();
    f.history.begin(frame(1)); const b = f.history.seal(); f.history.dispose(); b.discard();
    expect(f.live.size).toBe(0); pending.resolve(); await a;
    expect(() => f.history.access.current('color')).toThrow('disposed');
    expect(() => f.history.access.invalidate()).toThrow('disposed'); expect(() => f.history.resize(8, 8)).toThrow('disposed');
  });

  it('rejects invalid declarations, dimensions and overlapping encodings before allocating', () => {
    for (const specs of [null, [], [{}], [{ name: '', format: 'rgba16float' }], [{ name: 'c', format: 'unknown' }],
      [{ name: 'c', format: 'rgba16float', scale: null }], [{ name: 'c', format: 'rgba16float', scale: NaN }],
      [{ name: 'c', format: 'rgba16float', scale: 0 }], [{ name: 'c', format: 'r32float' }, { name: 'c', format: 'r32float' }]])
      expect(() => fixture(specs as unknown as TemporalHistoryTextureSpec[])).toThrow();
    const f = fixture();
    for (const width of [NaN, Infinity, -1, .5]) expect(() => f.history.resize(width, 8)).toThrow('viewport');
    expect(() => f.history.begin(frame(0))).toThrow('unprepared'); expect(() => f.history.seal()).toThrow('open encoding');
    f.history.resize(8, 8); expect(() => f.history.access.current('unknown')).toThrow('unavailable');
    expect(() => f.history.begin(frame(NaN))).toThrow('metadata'); f.history.begin(frame(0));
    expect(() => f.history.resize(16, 16)).toThrow('encoding'); expect(() => f.history.begin(frame(1))).toThrow('encoding');
    f.history.dispose(); expect(f.live.size).toBe(0);
  });
});
