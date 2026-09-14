import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceRecovery, type DeviceRecoveryHooks } from '../../src/packages/runtime/src/device-recovery.ts';
import { createInternalBus } from '../../src/packages/core/src/infra/internal-bus.ts';

/** Control asynchronous driver completion independently of cancellation. */
function deferred() { let resolve!: () => void, reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
/** Drain queued promise continuations without advancing a retry timer. */
async function drain() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
/** Production policy with short deterministic timers for scheduling assertions. */
function fixture(build: DeviceRecoveryHooks['build'] = async () => undefined) {
  const bus = createInternalBus(), order: string[] = [];
  const hooks = { build: vi.fn(build), release: vi.fn(() => { order.push('release'); }),
    ready: vi.fn(() => { order.push('ready'); }), error: vi.fn() };
  bus.on('device:lost', () => order.push('lost')); bus.on('device:restored', () => order.push('restored'));
  return { hooks, bus, order, recovery: new DeviceRecovery(hooks, bus, { baseDelay: 10, maxDelay: 30, jitter: false }) };
}
afterEach(() => { vi.useRealTimers(); });
describe('device generation recovery', () => {
  it('deduplicates startup and publishes immutable actual readiness', async () => {
    const pending = deferred(), { recovery, hooks } = fixture(() => pending.promise);
    expect(recovery.status.state).toBe('idle'); const first = recovery.start(); expect(recovery.start()).toBe(first);
    const before = recovery.status; expect(before.state).toBe('initializing'); expect(Object.isFrozen(before)).toBe(true);
    pending.resolve(); await first; expect(recovery.isReady).toBe(true); expect(before.state).toBe('initializing');
    expect(hooks.build).toHaveBeenCalledTimes(1); expect(recovery.start()).toBe(first);
    recovery.destroy(); recovery.destroy(); expect(hooks.release).toHaveBeenCalledTimes(1);
    await expect(recovery.start()).rejects.toMatchObject({ code: 'GPU_RESOURCE_DESTROYED' });
  });
  it('releases before loss notification and rebuilds before restoration', async () => {
    const { recovery, hooks, order } = fixture(); await recovery.start(); const first = hooks.build.mock.calls[0]![0];
    recovery.lost('driver reset'); expect(first.aborted).toBe(true); expect(order).toEqual(['ready', 'release', 'lost']);
    const rebuilding = recovery.start(); await rebuilding;
    expect(order).toEqual(['ready', 'release', 'lost', 'ready', 'restored']);
    expect(recovery.status).toMatchObject({ state: 'ready', generation: 2, attempt: 1, reason: null });
    recovery.destroy(); expect(hooks.release).toHaveBeenCalledTimes(2);
  });
  it('uses bounded backoff and permits explicit retry after exhaustion', async () => {
    vi.useFakeTimers(); const { recovery, hooks } = fixture(async () => { throw new Error('adapter unavailable'); });
    const first = recovery.start(); const rejected = expect(first).rejects.toMatchObject({ code: 'GPU_DEVICE_LOST' });
    await drain(); expect(hooks.build).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9); expect(hooks.build).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(hooks.build).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20); expect(hooks.build).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30); await rejected;
    expect(recovery.status).toMatchObject({ state: 'error', attempt: 4, generation: 4 });
    expect(hooks.release).toHaveBeenCalledTimes(4); expect(hooks.error.mock.calls.map(call => call[1])).toEqual([false, false, false, true]);
    hooks.build.mockResolvedValue(); await recovery.start(); expect(recovery.isReady).toBe(true); recovery.destroy();
  });
  it('cancels actual retry timers on removal', async () => {
    vi.useFakeTimers(); const { recovery, hooks } = fixture(async () => { throw new Error('device'); });
    const wait = recovery.start(); const rejected = expect(wait).rejects.toMatchObject({ code: 'GPU_RESOURCE_DESTROYED' });
    await drain(); expect(vi.getTimerCount()).toBe(1); recovery.destroy(); await rejected;
    expect(vi.getTimerCount()).toBe(0); await vi.runAllTimersAsync(); expect(hooks.build).toHaveBeenCalledTimes(1);
  });
  it('does not wait for a non-cancellable old build or publish its late rejection', async () => {
    vi.useFakeTimers(); const old = deferred(); let builds = 0;
    const { recovery, hooks } = fixture(() => ++builds === 1 ? old.promise : Promise.resolve());
    const ready = recovery.start(); recovery.lost('lost during compilation');
    await vi.advanceTimersByTimeAsync(10); await ready; expect(recovery.status.generation).toBe(2);
    const errors = hooks.error.mock.calls.length; old.reject(new Error('late old compiler')); await drain();
    expect(hooks.error).toHaveBeenCalledTimes(errors); expect(recovery.isReady).toBe(true); recovery.destroy();
  });
  it('rejects removal during pending initialization without waiting for the driver', async () => {
    const pending = deferred(), { recovery, hooks } = fixture(() => pending.promise);
    const wait = recovery.start(); const rejected = expect(wait).rejects.toMatchObject({ code: 'GPU_RESOURCE_DESTROYED' });
    recovery.destroy(); await rejected; pending.resolve(); await drain(); expect(hooks.ready).not.toHaveBeenCalled();
    expect(recovery.status.state).toBe('destroyed'); expect(hooks.release).toHaveBeenCalledTimes(1);
  });
  it('supports removal from a loss listener without restarting', async () => {
    const { recovery, hooks, bus } = fixture(); await recovery.start(); bus.on('device:lost', () => recovery.destroy());
    recovery.lost('removed by application'); await drain(); expect(recovery.status.state).toBe('destroyed');
    expect(hooks.build).toHaveBeenCalledTimes(1); expect(hooks.release).toHaveBeenCalledTimes(1);
  });
  it('survives loss inside the ready hook without resolving stale readiness', async () => {
    vi.useFakeTimers(); const { recovery, hooks } = fixture(); hooks.ready.mockImplementationOnce(() => recovery.lost('immediate loss'));
    let ready = false; const wait = recovery.start().then(() => { ready = true; }); await drain(); expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(10); await wait; expect(recovery.isReady).toBe(true);
    expect(recovery.status.generation).toBe(2); recovery.destroy();
  });
  it('reports cleanup failure as terminal instead of rebuilding with incomplete teardown', async () => {
    const { recovery, hooks } = fixture(); await recovery.start(); hooks.release.mockImplementationOnce(() => { throw new Error('cleanup'); });
    recovery.lost('device'); expect(recovery.status.state).toBe('error'); expect(hooks.build).toHaveBeenCalledTimes(1);
    expect(hooks.error).toHaveBeenCalledTimes(1); expect(hooks.error.mock.calls[0]![1]).toBe(true);
    await recovery.start(); expect(recovery.isReady).toBe(true); recovery.destroy();
  });
  it('does not claim ready while retrying a failed rendering-resume callback', async () => {
    vi.useFakeTimers(); const { recovery, hooks } = fixture(); hooks.ready.mockImplementationOnce(() => { throw new Error('resume'); });
    const wait = recovery.start(); await drain(); expect(recovery.isReady).toBe(false);
    expect(recovery.status.state).toBe('initializing'); expect(hooks.release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10); await wait; expect(recovery.isReady).toBe(true); recovery.destroy();
  });
  it('allows synchronous manual retry from a terminal error notification', async () => {
    vi.useFakeTimers(); const { recovery, hooks } = fixture(async () => { throw new Error('request'); });
    let retry: Promise<void> | undefined;
    hooks.error.mockImplementation((_error, fatal) => { if (fatal) {
      expect(recovery.status.state).toBe('error'); hooks.build.mockResolvedValue(); retry = recovery.start();
    } });
    const initial = recovery.start(); const rejected = expect(initial).rejects.toMatchObject({ code: 'GPU_DEVICE_LOST' });
    await vi.runAllTimersAsync(); await rejected; await retry; expect(recovery.isReady).toBe(true); recovery.destroy();
  });
});
