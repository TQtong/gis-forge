/** L4 presentation of actual owner state and submitted measurements; called only on API queries. */
import type { GlobeEffectsPassState, GlobeEffectsPassStats, GlobeEffectsStats, GlobeEffectsQuality,
  GlobeEffectsStatus, GlobeEffectsAssetStats } from '../../core/src/types/globe-effects.ts';
import type { DeviceRecoveryStatus } from '../../core/src/types/device-recovery.ts';
import type { FrameStats, RenderPassStats } from '../../core/src/types/render-stats.ts';

/** Actual inputs supplied by the composition root; no GPU ownership crosses this boundary. */
export interface GlobeEffectsStatsInput {
  /** Built-in asset owners; these do not invent additional draw/pass measurements. */ readonly assets?: readonly GlobeEffectsAssetStats[];
  /** Current base-device generation state. */ readonly device: DeviceRecoveryStatus;
  /** User's requested effect sampling quality. */ readonly requestedQuality: GlobeEffectsQuality;
  /** Actual quality of active built-in sampling algorithms; null until such an algorithm is active. */ readonly effectiveQuality: GlobeEffectsQuality | null;
  /** Actual surface resolution scale. */ readonly renderScale: number;
  /** Current effect-owner states, including pending and suspended entries. */ readonly states: readonly GlobeEffectsPassState[];
  /** Latest submitted measurements, absent before initialization. */ readonly frame: FrameStats | undefined;
  /** Live additional HDR targets owned by the graph. */ readonly graphMemoryBytes: number;
}

/** Combine current state with immutable last-submitted measurements. @param state Resource-owner state. @param measured Optional actual node. @returns Frozen pass snapshot. @example passSnapshot(owner, node); */
function passSnapshot(state: GlobeEffectsPassState, measured?: RenderPassStats): GlobeEffectsPassStats {
  return Object.freeze({ id: state.nodeId, status: state.state, disabledByBudget: state.disabledByBudget,
    reason: state.reason, gpuMemoryBytes: state.gpuMemoryBytes,
    cpuDurationMs: measured?.cpuDurationMs ?? 0, gpuDurationMs: measured?.gpuDurationMs ?? null,
    drawCallCount: measured?.drawCallCount ?? 0, indirectDrawCallCount: measured?.indirectDrawCallCount ?? 0,
    dispatchCount: measured?.dispatchCount ?? 0, renderPassCount: measured?.renderPassCount ?? 0,
    computePassCount: measured?.computePassCount ?? 0, untrackedBundleCount: measured?.untrackedBundleCount ?? 0,
    gpuTimingStatus: measured?.gpuTimingStatus ?? 'unavailable' });
}

/**
 * Report current resource readiness separately from the last successfully submitted work.
 * Removed entries remain visible for that frame's measured draw total; their live bytes are zero.
 * @param input Current owners and latest successful frame.
 * @returns Independent immutable actual-state snapshot.
 * @stability experimental
 * @example const snapshot = collectGlobeEffectsStats(input);
 */
export function collectGlobeEffectsStats(input: GlobeEffectsStatsInput): GlobeEffectsStats {
  const nodes = new Map(input.frame?.passes.map(pass => [pass.id, pass]));
  const passes: GlobeEffectsPassStats[] = [];
  let memory = input.graphMemoryBytes, ready = false, initializing = false, failed = false, disabledByBudget = false;
  const assets = Object.freeze((input.assets ?? []).map(asset => Object.freeze({ ...asset })));
  for (const asset of assets) {
    memory += asset.gpuMemoryBytes; ready ||= asset.status === 'ready'; initializing ||= asset.status === 'initializing'; failed ||= asset.status === 'error';
  }
  for (const state of input.states) {
    passes.push(passSnapshot(state, nodes.get(state.nodeId))); nodes.delete(state.nodeId);
    memory += state.gpuMemoryBytes; ready ||= state.state === 'ready'; initializing ||= state.state === 'initializing';
    failed ||= state.state === 'error'; disabledByBudget ||= state.disabledByBudget;
  }
  for (const node of nodes.values()) if (node.id.startsWith('globe-postprocess:')) {
    passes.push(passSnapshot({ id: node.id, nodeId: node.id, state: 'disabled', disabledByBudget: false,
      reason: 'Removed since the last submitted frame.', gpuMemoryBytes: 0 }, node));
  }
  let status: GlobeEffectsStatus = failed ? 'error' : initializing ? 'initializing' : ready ? 'ready' : 'disabled';
  let reason = assets.find(asset => asset.status === status && asset.reason)?.reason ?? passes.find(pass => pass.status === status && pass.reason)?.reason ??
    (status === 'disabled' ? 'No active registered effect pass.' : null);
  if (input.device.state !== 'ready') {
    status = input.device.state === 'error' ? 'error' : input.device.state === 'destroyed' ? 'disabled' : 'initializing';
    reason = input.device.reason ?? 'Preparing the GPU device.';
  }
  const frame = input.frame;
  return Object.freeze({ status, assets, requestedQuality: input.requestedQuality,
    effectiveQuality: input.device.state === 'ready' && ready ? input.effectiveQuality : null,
    renderScale: input.renderScale, disabledByBudget,
    cpuFrameTimeMs: frame?.frameDurationMs ?? 0,
    gpuFrameTimeMs: frame?.gpuTimingStatus === 'ready' ? frame.gpuDurationMs ?? null : null,
    gpuTimingStatus: frame?.gpuTimingStatus ?? 'unavailable', gpuTimingError: frame?.gpuTimingError ?? null,
    effectsGpuMemoryBytes: memory, effectDrawCalls: passes.reduce((count, pass) => count + pass.drawCallCount, 0),
    frameIndex: frame?.frameIndex ?? -1, reason, passes: Object.freeze(passes) });
}
