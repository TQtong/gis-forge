/** L3 adaptive performance: independent CPU/GPU samples and host-owned reversible capabilities. */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { PerformanceBudget, PerformanceSample, PerformanceStep, PerformanceAction, PerformanceDowngrade, QualityLevel } from '../../core/src/types/performance.ts';
export type { PerformanceBudget, PerformanceSample, PerformanceStep, PerformanceAction, PerformanceDowngrade, QualityLevel } from '../../core/src/types/performance.ts';

/** Historical error names retain their values through the canonical L0 table. */
export const PerformanceManagerErrorCode = {
  CONFIG_INVALID_BUDGET: GeoForgeErrorCode.INVALID_PERFORMANCE_BUDGET,
  CONFIG_INVALID_QUALITY: GeoForgeErrorCode.INVALID_PERFORMANCE_QUALITY,
  CONFIG_INVALID_STATS: GeoForgeErrorCode.INVALID_PERFORMANCE_STATS,
} as const;
export type PerformanceManagerErrorCode = (typeof PerformanceManagerErrorCode)[keyof typeof PerformanceManagerErrorCode];
/** Compatibility class; all failures now also satisfy the canonical GeoForgeError contract. */
export class PerformanceManagerError extends GeoForgeError {
  /** @param code Canonical compatibility code. @param message Description. @param context Details. @param cause Original failure. @example new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_STATS,'Invalid sample'); */
  constructor(code: PerformanceManagerErrorCode, message: string, context: Record<string, unknown> = {}, cause?: unknown) {
    super(code, message, context, cause instanceof Error ? cause : undefined); this.name = 'PerformanceManagerError';
  }
}
/** A returned action list is immutable and reused when no state changes. */
const NONE: readonly PerformanceAction[] = Object.freeze([]);
const OVER_FRAMES = 30, UNDER_FRAMES = 60, EPSILON_MS = 1e-4;
const QUALITIES: readonly QualityLevel[] = ['ultra', 'high', 'medium', 'low', 'potato'];
/** Compatibility planning mode only; production hosts explicitly register actual capabilities. */
const LEGACY: readonly Exclude<PerformanceAction, {type:'restore'}>[] = Object.freeze([
  {type:'reduce-msaa',sampleCount:1}, {type:'disable-postprocess',passId:'postprocess'},
  {type:'reduce-resolution',scale:.75}, {type:'reduce-resolution',scale:.5},
  {type:'increase-sse-threshold',value:48}, {type:'reduce-label-density',factor:.5},
  {type:'disable-atmosphere'}, {type:'disable-shadows'},
]);
type Metric = 'cpu' | 'frame' | 'gpu' | 'draws' | 'triangles' | 'tiles';
interface Step {
  /** Stable capability identity. */ id: string;
  /** Deterministic priority. */ order: number;
  /** Frozen reported action. */ action: Exclude<PerformanceAction, {type:'restore'}>;
  /** Missing only in the historical action-planning mode. */ host: PerformanceStep | null;
}
interface Applied {
  /** Applied capability. */ step: Step;
  /** Immutable diagnostic. */ record: PerformanceDowngrade;
  /** Measurement needed before restoring this step. */ metric: Metric;
}
/** Adaptive controller. Only successfully applied registered actions enter its stack. @stability experimental */
export interface PerformanceManager {
  /** Immutable resolved limits. */ readonly budget: PerformanceBudget;
  /** User-requested quality, unaffected by temporary degradation. */ readonly currentQuality: QualityLevel;
  /** Whether measurements drive automatic changes. */ readonly isAdaptiveEnabled: boolean;
  /** Disable and restore current capabilities; enabling starts a fresh measurement streak. */ setAdaptiveEnabled(enabled: boolean): void;
  /** Sample a submitted frame once; return immutable applied actions. */ evaluate(stats: PerformanceSample): readonly PerformanceAction[];
  /** Restore applied capabilities and select a new requested quality. */ setQuality(level: QualityLevel): void;
  /** Independent diagnostics for successfully applied actions. */ readonly activeDowngrades: readonly PerformanceDowngrade[];
  /** Add a real capability; return a remover which restores that capability if active. */ registerStep(step: PerformanceStep): () => void;
  /** Restore in reverse order and forget measurement identity, e.g. at device replacement. */ reset(): void;
}

/** @param partial Requested limits. @returns Validated immutable budget. @example resolveBudget({maxJSTimeMs:4}); */
function resolveBudget(partial?: Partial<PerformanceBudget>): PerformanceBudget {
  if (partial !== undefined && (partial === null || typeof partial !== 'object' || Array.isArray(partial)))
    throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET, 'Budget must be an object.');
  const budget = { targetFPS: 60, maxFrameTimeMs: 1000 / 60, maxGPUTimeMs: 12, maxJSTimeMs: 4,
    maxTileLoadsPerFrame: 6, maxTrianglesPerFrame: 2000000, maxDrawCallsPerFrame: 200 };
  for (const key of Object.keys(partial ?? {})) {
    if (!Object.hasOwn(budget, key)) throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET, 'Unknown budget field.', {key});
    const name = key as keyof PerformanceBudget, value = partial![name];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET, 'Budget limits must be finite and positive.', {key,value});
    budget[name] = value;
  }
  if (partial?.targetFPS !== undefined && partial.maxFrameTimeMs === undefined) budget.maxFrameTimeMs = 1000 / budget.targetFPS;
  if (!Number.isFinite(budget.maxFrameTimeMs)) throw new PerformanceManagerError(
    PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET, 'Derived frame budget is not finite.');
  return Object.freeze(budget);
}
/** @param stats One actual sample. @returns No value. @example validateSample(sample); */
function validateSample(stats: PerformanceSample): void {
  if (!stats || typeof stats !== 'object') throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_STATS, 'Missing performance sample.');
  if (!finite(stats.frameDurationMs) || (stats.cpuDurationMs !== undefined && !finite(stats.cpuDurationMs)) ||
    (stats.gpuDurationMs !== undefined && !finite(stats.gpuDurationMs)) ||
    !Number.isSafeInteger(stats.drawCallCount) || stats.drawCallCount < 0 || !Number.isSafeInteger(stats.triangleCount) || stats.triangleCount < 0 ||
    (stats.frameIndex !== undefined && (!Number.isSafeInteger(stats.frameIndex) || stats.frameIndex < 0)) ||
    (stats.tileLoadCount !== undefined && (!Number.isSafeInteger(stats.tileLoadCount) || stats.tileLoadCount < 0)) ||
    (stats.drawCallsComplete !== undefined && typeof stats.drawCallsComplete !== 'boolean') ||
    (stats.geometryCountsComplete !== undefined && typeof stats.geometryCountsComplete !== 'boolean') ||
    (stats.gpuTimingStatus !== undefined && stats.gpuTimingStatus !== 'unavailable' && stats.gpuTimingStatus !== 'pending' &&
      stats.gpuTimingStatus !== 'ready' && stats.gpuTimingStatus !== 'busy' && stats.gpuTimingStatus !== 'incomplete' && stats.gpuTimingStatus !== 'error') ||
    (stats.gpuTimingStatus === 'ready' && stats.gpuDurationMs === undefined) ||
    (stats.gpuDurationMs !== undefined && stats.gpuTimingStatus !== undefined && stats.gpuTimingStatus !== 'ready'))
    throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_STATS, 'Invalid performance measurement.');
}
/** Validate a duration without allocating a callback per frame. @param value Duration. @returns Whether finite and nonnegative. @example finite(2); */
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }
/** @param budget Limits. @param s Actual measurements. @returns First exceeded limit. @example exceeded(budget,sample); */
function exceeded(budget: PerformanceBudget, s: PerformanceSample): Metric | null {
  if (s.gpuDurationMs !== undefined && s.gpuDurationMs > budget.maxGPUTimeMs + EPSILON_MS) return 'gpu';
  if ((s.cpuDurationMs ?? s.frameDurationMs) > budget.maxJSTimeMs + EPSILON_MS) return 'cpu';
  if (s.frameDurationMs > budget.maxFrameTimeMs + EPSILON_MS) return 'frame';
  if (s.drawCallCount > budget.maxDrawCallsPerFrame) return 'draws';
  if (s.triangleCount > budget.maxTrianglesPerFrame) return 'triangles';
  if (s.tileLoadCount !== undefined && s.tileLoadCount > budget.maxTileLoadsPerFrame) return 'tiles';
  return null;
}
/** @param s Current sample. @param metric Previous limiting measurement. @returns Whether recovery has evidence. @example canRecover(sample,'gpu'); */
function canRecover(s: PerformanceSample, metric: Metric): boolean {
  if (s.gpuTimingStatus && s.gpuTimingStatus !== 'ready' && s.gpuTimingStatus !== 'unavailable') return false;
  if (metric === 'gpu') return s.gpuDurationMs !== undefined;
  if (metric === 'draws') return s.drawCallsComplete !== false;
  if (metric === 'triangles') return s.geometryCountsComplete !== false;
  if (metric === 'tiles') return s.tileLoadCount !== undefined;
  return true;
}
/** Validate concrete action values before retaining a registered capability. @param action Host action. @returns No value. @example validateAction(step.action); */
function validateAction(action: PerformanceStep['action']): void {
  let valid = false;
  if (action && typeof action === 'object') switch (action.type) {
    case 'reduce-resolution': valid = Number.isFinite(action.scale) && action.scale > 0 && action.scale <= 1; break;
    case 'reduce-label-density': valid = Number.isFinite(action.factor) && action.factor >= 0 && action.factor <= 1; break;
    case 'reduce-tile-quality': valid = Number.isSafeInteger(action.maxZoom) && action.maxZoom >= 0; break;
    case 'increase-sse-threshold': valid = Number.isFinite(action.value) && action.value > 0; break;
    case 'reduce-msaa': valid = action.sampleCount === 1; break;
    case 'disable-postprocess': valid = typeof action.passId === 'string' && !!action.passId.trim(); break;
    case 'disable-atmosphere': case 'disable-shadows': valid = true; break;
  }
  if (!valid) throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET, 'Invalid performance action.');
}
/**
 * Create adaptive control; supplying steps (including an empty array) enables actual host application.
 * @param budget Optional budget overrides.
 * @param capabilities Real supported actions; omitted preserves the historical action-planning API.
 * @returns Controller with 30-sample downgrade and 60-sample reverse recovery hysteresis.
 * @stability experimental
 * @example const manager = createPerformanceManager(undefined, [postprocessStep]);
 */
export function createPerformanceManager(budget?: Partial<PerformanceBudget>, capabilities?: readonly PerformanceStep[]): PerformanceManager {
  const resolved = resolveBudget(budget), steps: Step[] = [], applied: Applied[] = [];
  let adaptive = true, quality: QualityLevel = 'high', over = 0, under = 0, lastFrame = -1, invoking = false;
  if (capabilities === undefined) for (let i = 0; i < LEGACY.length; i++) steps.push({id:'legacy-'+i,order:i,action:Object.freeze({...LEGACY[i]!}),host:null});
  /** @param step Capability. @param operation Callback to execute. @returns Its value. @example invoke(step,()=>step.host!.apply()); */
  function invoke<T>(step: Step, operation: () => T): T {
    if (invoking) throw new GeoForgeError(GeoForgeErrorCode.PERFORMANCE_ACTION_FAILED, 'Reentrant performance action.', {id:step.id});
    invoking = true;
    try { return operation(); }
    catch (cause) { throw new GeoForgeError(GeoForgeErrorCode.PERFORMANCE_ACTION_FAILED, 'Performance capability failed.', {id:step.id}, cause instanceof Error ? cause : undefined); }
    finally { invoking = false; }
  }
  /** @param index Applied stack entry. @returns No value; failures preserve its record. @example restoreAt(applied.length-1); */
  function restoreAt(index: number): void {
    const item = applied[index]!;
    if (item.step.host) invoke(item.step, () => item.step.host!.restore());
    applied.splice(index,1);
  }
  /** @returns No value. @example assertIdle(); */
  function assertIdle(): void { if (invoking) throw new GeoForgeError(GeoForgeErrorCode.PERFORMANCE_ACTION_FAILED, 'Cannot mutate performance control during a callback.'); }
  const manager: PerformanceManager = {
    get budget() { return resolved; }, get currentQuality() { return quality; }, get isAdaptiveEnabled() { return adaptive; },
    get activeDowngrades() { return Object.freeze(applied.map(item=>item.record)); },
    reset() { assertIdle(); for (let i=applied.length-1;i>=0;i--) restoreAt(i); over=0;under=0;lastFrame=-1; },
    setAdaptiveEnabled(enabled) {
      assertIdle(); if (typeof enabled !== 'boolean') throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET,'Adaptive flag must be boolean.');
      if (!enabled) manager.reset(); adaptive=enabled;over=0;under=0;
    },
    setQuality(level) { assertIdle(); if (!QUALITIES.includes(level)) throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_QUALITY,'Unknown requested quality.'); manager.reset(); quality=level; },
    registerStep(capability) {
      assertIdle();
      if (!capability || typeof capability.id !== 'string' || !capability.id.trim() || !Number.isFinite(capability.order) ||
        typeof capability.canApply !== 'function' || typeof capability.apply !== 'function' || typeof capability.restore !== 'function' || steps.some(s=>s.id===capability.id))
        throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET,'Invalid or duplicate performance capability.');
      validateAction(capability.action);
      const host=Object.freeze({...capability}), step:Step={id:host.id,order:host.order,action:Object.freeze({...host.action}),host};
      steps.push(step);steps.sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id));let removed=false;
      return ()=>{
        assertIdle(); if(removed)return;
        const active=applied.findIndex(item=>item.step===step);
        // Later steps may depend on this step's effective state, so unwind the complete suffix.
        if(active>=0)for(let i=applied.length-1;i>=active;i--)restoreAt(i);
        steps.splice(steps.indexOf(step),1);removed=true;over=0;under=0;
      };
    },
    evaluate(stats) {
      assertIdle(); validateSample(stats);
      if (!adaptive || stats.gpuTimingStatus==='pending') return NONE;
      if (stats.frameIndex!==undefined) {if(stats.frameIndex<=lastFrame)return NONE;lastFrame=stats.frameIndex;}
      const metric=exceeded(resolved,stats);
      if(metric){under=0;if(++over<OVER_FRAMES)return NONE;over=0;
        for(const step of steps){if(applied.some(item=>item.step===step))continue;
          if(step.host&&!invoke(step,()=>step.host!.canApply()))continue;
          if(step.host)invoke(step,()=>step.host!.apply());
          applied.push({step,metric,record:Object.freeze({id:step.id,type:step.action.type,appliedAt:performance.now(),
            reason:metric==='gpu'||metric==='draws'||metric==='triangles'?'gpu-bound':'cpu-bound'})});
          return Object.freeze([step.action]);
        }
        return NONE;
      }
      over=0;const top=applied[applied.length-1];
      if(!top||!canRecover(stats,top.metric)){under=0;return NONE;}
      if(++under<UNDER_FRAMES)return NONE;under=0;restoreAt(applied.length-1);
      return Object.freeze([{type:'restore'}]);
    },
  };
  if(capabilities!==undefined){if(!Array.isArray(capabilities))throw new PerformanceManagerError(PerformanceManagerErrorCode.CONFIG_INVALID_BUDGET,'Capabilities must be an array.');for(const step of capabilities)manager.registerStep(step);}
  return manager;
}
