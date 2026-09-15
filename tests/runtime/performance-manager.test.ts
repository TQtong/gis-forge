import { describe, expect, it } from 'vitest';
import { createPerformanceManager } from '../../src/packages/runtime/src/performance-manager.ts';
import { GlobePerformanceController } from '../../src/packages/runtime/src/globe-performance.ts';
import { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';
import type { PerformanceSample, PerformanceStep } from '../../src/packages/core/src/types/performance.ts';

const good: PerformanceSample = { frameDurationMs: 1, gpuDurationMs: 2, gpuTimingStatus: 'ready', drawCallCount: 1, triangleCount: 2 };
const slow: PerformanceSample = { ...good, gpuDurationMs: 15 };
/** Consume separate samples to exercise documented hysteresis. */
function feed(manager: { evaluate(s: PerformanceSample): unknown }, sample: PerformanceSample, count: number): void {
  for (let i = 0; i < count; i++) manager.evaluate(sample);
}
/** Real synchronous host state, not a mock action-array expectation. */
function host() {
  let enabled = true, failApply = false, failRestore = false;
  const step: PerformanceStep = { id: 'effect', order: 1, action: { type: 'disable-postprocess', passId: 'effect' },
    canApply: () => enabled, apply: () => { if (failApply) throw new Error('apply'); enabled = false; },
    restore: () => { if (failRestore) throw new Error('restore'); enabled = true; } };
  return { step, get enabled() { return enabled; }, failApply() { failApply = true; }, failRestore() { failRestore = true; } };
}

describe('actual adaptive capabilities', () => {
  it('accepts GPU durations longer than CPU work and restores only after sixty good samples', () => {
    const target = host(), manager = createPerformanceManager(undefined, [target.step]);
    manager.setQuality('medium'); feed(manager, slow, 29); expect(target.enabled).toBe(true);
    manager.evaluate(slow); expect(target.enabled).toBe(false); expect(manager.currentQuality).toBe('medium');
    expect(manager.activeDowngrades[0].reason).toBe('gpu-bound');
    feed(manager, good, 59); expect(target.enabled).toBe(false); manager.evaluate(good); expect(target.enabled).toBe(true);
  });
  it('applies the JS budget without timestamp support', () => {
    const target = host(), manager = createPerformanceManager(undefined, [target.step]);
    feed(manager, { ...good, frameDurationMs: 5, gpuDurationMs: undefined, gpuTimingStatus: 'unavailable' }, 30);
    expect(target.enabled).toBe(false); expect(manager.activeDowngrades[0].reason).toBe('cpu-bound');
  });
  it('does not consume duplicate, older or unsubmitted pending measurements', () => {
    const target = host(), manager = createPerformanceManager(undefined, [target.step]);
    feed(manager, { ...slow, frameIndex: 10 }, 100); expect(target.enabled).toBe(true);
    feed(manager, { ...slow, frameIndex: 9 }, 100);
    feed(manager, { ...slow, frameIndex: 11, gpuTimingStatus: 'pending', gpuDurationMs: undefined }, 100);
    for (let frameIndex = 11; frameIndex < 39; frameIndex++) manager.evaluate({ ...slow, frameIndex });
    expect(target.enabled).toBe(true); manager.evaluate({ ...slow, frameIndex: 39 }); expect(target.enabled).toBe(false);
  });
  it('cannot restore a GPU-triggered step using missing or failed GPU measurements', () => {
    const target = host(), manager = createPerformanceManager(undefined, [target.step]); feed(manager, slow, 30);
    feed(manager, { ...good, gpuDurationMs: undefined, gpuTimingStatus: 'unavailable' }, 100);
    feed(manager, { ...good, gpuDurationMs: undefined, gpuTimingStatus: 'error' }, 100); expect(target.enabled).toBe(false);
    feed(manager, good, 60); expect(target.enabled).toBe(true);
  });
  it('treats partial command totals as lower bounds and requires complete recovery evidence', () => {
    const target = host(), manager = createPerformanceManager({ maxDrawCallsPerFrame: 3 }, [target.step]);
    feed(manager, { ...good, drawCallCount: 4, drawCallsComplete: false }, 30); expect(target.enabled).toBe(false);
    feed(manager, { ...good, drawCallsComplete: false }, 100); expect(target.enabled).toBe(false);
    feed(manager, good, 60); expect(target.enabled).toBe(true);
  });
  it('does not record unavailable capabilities or failed applications', () => {
    const empty = createPerformanceManager(undefined, []); feed(empty, slow, 100); expect(empty.activeDowngrades).toEqual([]);
    const target = host(), manager = createPerformanceManager(undefined, [target.step]); target.failApply(); feed(manager, slow, 29);
    expect(() => manager.evaluate(slow)).toThrow(GeoForgeError); expect(target.enabled).toBe(true); expect(manager.activeDowngrades).toEqual([]);
  });
  it('preserves a failed restoration record and enabled policy for a retry', () => {
    const target = host(), manager = createPerformanceManager(undefined, [target.step]); feed(manager, slow, 30); target.failRestore();
    expect(() => manager.setAdaptiveEnabled(false)).toThrow(GeoForgeError);
    expect(manager.activeDowngrades).toHaveLength(1); expect(manager.isAdaptiveEnabled).toBe(true); expect(target.enabled).toBe(false);
  });
  it('unwinds dependent later steps when an earlier capability is removed', () => {
    let scale = 1;
    const manager = createPerformanceManager(undefined, []);
    const remove = manager.registerStep({ id: 'first', order: 1, action: { type: 'reduce-resolution', scale: .75 },
      canApply: () => scale === 1, apply: () => { scale = .75; }, restore: () => { scale = 1; } });
    manager.registerStep({ id: 'second', order: 2, action: { type: 'reduce-resolution', scale: .5 },
      canApply: () => scale === .75, apply: () => { scale = .5; }, restore: () => { scale = .75; } });
    feed(manager, slow, 60); expect(scale).toBe(.5); remove(); remove(); expect(scale).toBe(1); expect(manager.activeDowngrades).toEqual([]);
  });
  it('restores the actual Globe capability order without overwriting a changed user target', () => {
    let requested = true, permitted = true;
    const control = new GlobePerformanceController({ canDisablePostprocess: () => requested,
      setPostprocessBudgetEnabled: enabled => { permitted = enabled; } });
    feed(control, slow, 90); expect(permitted).toBe(false); expect(control.renderScale).toBe(.5);
    requested = false; feed(control, good, 60); expect(control.renderScale).toBe(.75);
    feed(control, good, 60); expect(control.renderScale).toBe(1);
    feed(control, good, 60); expect(permitted).toBe(true); expect(requested).toBe(false);
  });
  it('rejects invalid values atomically and keeps immutable diagnostics', () => {
    for (const value of [0, -1, NaN, Infinity]) expect(() => createPerformanceManager({ maxJSTimeMs: value })).toThrow(GeoForgeError);
    expect(() => createPerformanceManager({ targetFPS: Number.MIN_VALUE })).toThrow(GeoForgeError);
    const target = host(), manager = createPerformanceManager(undefined, [target.step]); feed(manager, slow, 30);
    expect(() => manager.evaluate({ ...good, gpuTimingStatus: 'error' })).toThrow(GeoForgeError);
    const snapshot = manager.activeDowngrades; expect(Object.isFrozen(snapshot[0])).toBe(true);
    manager.setAdaptiveEnabled(false); expect(snapshot).toHaveLength(1); expect(manager.activeDowngrades).toHaveLength(0);
  });
  it('suspends physical atmosphere after resolution and restores it before output resolution', () => {
    let atmosphereRequested = true, atmospherePermitted = true, postprocessPermitted = true;
    const control = new GlobePerformanceController({
      canDisablePostprocess: () => postprocessPermitted,
      setPostprocessBudgetEnabled: enabled => { postprocessPermitted = enabled; },
      canDisableAtmosphere: () => atmosphereRequested && atmospherePermitted,
      setAtmosphereBudgetEnabled: enabled => { atmospherePermitted = enabled; },
    });
    feed(control, slow, 90);
    expect(postprocessPermitted).toBe(false); expect(control.renderScale).toBe(.5);
    expect(atmospherePermitted).toBe(true);
    feed(control, slow, 30); expect(atmospherePermitted).toBe(false);
    expect(control.activeDowngrades.at(-1)?.type).toBe('disable-atmosphere');
    // Restoration gives permission back while respecting a user who disabled the target meanwhile.
    atmosphereRequested = false; feed(control, good, 60);
    expect(atmospherePermitted).toBe(true); expect(atmosphereRequested).toBe(false);
    expect(control.renderScale).toBe(.5);
    control.setAdaptiveEnabled(false);
    expect(control.renderScale).toBe(1); expect(postprocessPermitted).toBe(true);
    expect(control.activeDowngrades).toHaveLength(0);
  });
  it('requires newly started requests before evaluating their budget', () => {
    const target = host(), manager = createPerformanceManager(undefined, [target.step]);
    feed(manager, { ...good, tileLoadCount: 7 }, 30); expect(target.enabled).toBe(false);
    feed(manager, good, 60); expect(target.enabled).toBe(false);
    feed(manager, { ...good, tileLoadCount: 0 }, 60); expect(target.enabled).toBe(true);
  });
});
