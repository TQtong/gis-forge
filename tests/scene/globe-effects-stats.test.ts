import { describe, expect, it } from 'vitest';
import { collectGlobeEffectsStats, type GlobeEffectsStatsInput } from '../../src/packages/scene/src/globe-effects-stats.ts';
import type { FrameStats, RenderPassStats } from '../../src/packages/core/src/types/render-stats.ts';

const node: RenderPassStats = { id: 'globe-postprocess:color', cpuDurationMs: 2, gpuDurationMs: 4, drawCallCount: 3,
  indirectDrawCallCount: 0, dispatchCount: 1, renderPassCount: 2, computePassCount: 1, untrackedBundleCount: 0, gpuTimingStatus: 'ready' };
const frame: FrameStats = { frameIndex: 9, frameDurationMs: 3, gpuDurationMs: 8, gpuTimingStatus: 'ready', gpuTimingError: null,
  drawCallCount: 8, drawCallsComplete: true, triangleCount: 0, instanceCount: 0, geometryCountsComplete: false, passCount: 6,
  textureUploadBytes: 0, bufferUploadBytes: 0, tileLoadsInFlight: 0, visibleTileCount: 0, visibleLabelCount: 0, visibleFeatureCount: 0, passes: [node] };
/** Inputs represent measured commands and independently updated owner state. */
function input(): GlobeEffectsStatsInput { return { device: { state: 'ready', generation: 1, attempt: 1, reason: null },
  requestedQuality: 'medium', effectiveQuality: null, renderScale: 1, graphMemoryBytes: 128, frame,
  states: [{ id: 'color', nodeId: node.id, state: 'ready', disabledByBudget: false, gpuMemoryBytes: 64, reason: null }] }; }

describe('effect state snapshots', () => {
  it('reports asset ownership without inventing a pass, draw, timing or sampling quality', () => {
    const source = input(), asset = { id: 'moon-color', status: 'ready' as const, reason: null, gpuMemoryBytes: 2796204 };
    const result = collectGlobeEffectsStats({ ...source, states: [], frame: undefined, graphMemoryBytes: 0, assets: [asset] });
    expect(result).toMatchObject({ status: 'ready', effectsGpuMemoryBytes: 2796204, effectDrawCalls: 0, passes: [], effectiveQuality: null });
    asset.gpuMemoryBytes = 0;
    expect(result.assets[0].gpuMemoryBytes).toBe(2796204);
    expect(Object.isFrozen(result.assets[0]) && Object.isFrozen(result.assets)).toBe(true);
    const failed = collectGlobeEffectsStats({ ...source, assets: [{ ...asset, status: 'error', reason: 'decode failed' }] });
    expect(failed.status).toBe('error'); expect(failed.reason).toBe('decode failed');
    expect(failed.effectDrawCalls).toBe(3);
  });
  it('reports actual owner memory and commands without claiming a sampling quality for arbitrary EP5', () => {
    const result = collectGlobeEffectsStats(input());
    expect(result).toMatchObject({ status: 'ready', requestedQuality: 'medium', effectiveQuality: null,
      effectsGpuMemoryBytes: 192, effectDrawCalls: 3, cpuFrameTimeMs: 3, gpuFrameTimeMs: 8 });
    expect(result.passes[0].gpuMemoryBytes).toBe(64);
    expect(Object.isFrozen(result.passes[0])).toBe(true); expect(Object.isFrozen(result.passes)).toBe(true);
  });
  it('keeps last submitted counts while a pass is now disabled or removed', () => {
    const source = input(), disabled = { ...source.states[0], state: 'disabled' as const, disabledByBudget: true, reason: 'budget' };
    const result = collectGlobeEffectsStats({ ...source, states: [disabled], renderScale: .75 });
    expect(result).toMatchObject({ status: 'disabled', disabledByBudget: true, effectDrawCalls: 3, renderScale: .75 });
    const removed = collectGlobeEffectsStats({ ...source, states: [], graphMemoryBytes: 0 });
    expect(removed.effectDrawCalls).toBe(3); expect(removed.effectsGpuMemoryBytes).toBe(0);
    expect(removed.passes[0].reason).toContain('Removed');
  });
  it('shows pending resources and unavailable measurements independently', () => {
    const source = input(), result = collectGlobeEffectsStats({ ...source, frame: undefined,
      states: [{ ...source.states[0], state: 'initializing', reason: 'LUT loading' }] });
    expect(result).toMatchObject({ status: 'initializing', frameIndex: -1, gpuFrameTimeMs: null, cpuFrameTimeMs: 0, effectDrawCalls: 0 });
    expect(result.passes[0].gpuTimingStatus).toBe('unavailable'); expect(result.reason).toBe('LUT loading');
  });
  it('makes device failure dominate pass readiness and never publishes a partial GPU total', () => {
    const source = input(), result = collectGlobeEffectsStats({ ...source,
      device: { ...source.device, state: 'error', reason: 'lost' }, frame: { ...frame, gpuTimingStatus: 'incomplete' } });
    expect(result).toMatchObject({ status: 'error', reason: 'lost', gpuFrameTimeMs: null });
  });
});
