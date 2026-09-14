import type { GPUTimingStatus } from './render-stats.ts';

/** Runtime sampling budgets; measurements retain their original CPU/GPU meaning. @stability experimental */
export interface PerformanceBudget {
  /** Reference presentation rate, default 60 FPS. */ readonly targetFPS: number;
  /** CPU frame duration upper bound, default 1000/60 ms. */ readonly maxFrameTimeMs: number;
  /** Measured GPU interval upper bound, default 12 ms. */ readonly maxGPUTimeMs: number;
  /** Independently measured CPU work upper bound, default 4 ms. */ readonly maxJSTimeMs: number;
  /** Newly started tile requests per frame, default 6; checked only when supplied. */ readonly maxTileLoadsPerFrame: number;
  /** Triangle upper bound, default 2000000. */ readonly maxTrianglesPerFrame: number;
  /** Draw command upper bound, default 200. */ readonly maxDrawCallsPerFrame: number;
}
/** Existing runtime quality names; the manager preserves the requested selection. */
export type QualityLevel = 'ultra' | 'high' | 'medium' | 'low' | 'potato';
/** Independently measured data for one submitted frame. */
export interface PerformanceSample {
  /** CPU duration in ms; never GPU plus CPU or presentation FPS. */ frameDurationMs: number;
  /** Optional more complete CPU measurement in ms; otherwise uses frameDurationMs. */ cpuDurationMs?: number;
  /** Actual GPU duration in ms, absent when unavailable. */ gpuDurationMs?: number;
  /** Actual timing availability; pending/busy/incomplete/error cannot justify recovery. */ gpuTimingStatus?: GPUTimingStatus;
  /** Observed draw commands. */ drawCallCount: number;
  /** Known triangles; a lower bound if geometryCountsComplete is false. */ triangleCount: number;
  /** Whether the observed draw count is complete; defaults true for legacy callers. */ drawCallsComplete?: boolean;
  /** Whether triangle count is complete; defaults true for legacy callers. */ geometryCountsComplete?: boolean;
  /** Newly started tile loads, omitted when not measured. */ tileLoadCount?: number;
  /** Monotonic submitted frame identity; omitted legacy samples are evaluated individually. */ frameIndex?: number;
}
/** Host actions; scaling is absolute relative to the requested surface size. */
export type PerformanceAction =
  | { /** Action kind. */ readonly type: 'reduce-resolution'; /** Absolute scale in (0,1]. */ readonly scale: number }
  | { /** Action kind. */ readonly type: 'reduce-tile-quality'; /** Maximum tile level. */ readonly maxZoom: number }
  | { /** Action kind. */ readonly type: 'disable-postprocess'; /** Host-registered group or pass id. */ readonly passId: string }
  | { /** Action kind. */ readonly type: 'reduce-label-density'; /** Absolute density in [0,1]. */ readonly factor: number }
  | { /** Action kind. */ readonly type: 'disable-shadows' }
  | { /** Action kind. */ readonly type: 'disable-atmosphere' }
  | { /** Action kind. */ readonly type: 'increase-sse-threshold'; /** Positive SSE threshold. */ readonly value: number }
  | { /** Action kind. */ readonly type: 'reduce-msaa'; /** Single sample. */ readonly sampleCount: 1 }
  | { /** Undo the last successfully applied step. */ readonly type: 'restore' };
/** Actual host capability, registered in the documented degradation order. */
export interface PerformanceStep {
  /** Stable unique capability id. */ readonly id: string;
  /** Lower values run first; resolution stages must have separate ids. */ readonly order: number;
  /** Concrete action represented by this capability. */ readonly action: Exclude<PerformanceAction, { type: 'restore' }>;
  /** Whether this step can currently reduce real work. Must not mutate state. */ canApply(): boolean;
  /** Apply synchronously and atomically; throw on failure. */ apply(): void;
  /** Restore the preceding effective state without overwriting current user targets. */ restore(): void;
}
/** One successful active degradation, independent from mutable user configuration. */
export interface PerformanceDowngrade {
  /** Registered capability, or legacy action id. */ readonly id: string;
  /** Action kind. */ readonly type: string;
  /** Monotonic runtime timestamp in ms. */ readonly appliedAt: number;
  /** Observed cause; memory-bound is reserved for measured memory input. */ readonly reason: 'gpu-bound' | 'cpu-bound' | 'memory-bound';
}
