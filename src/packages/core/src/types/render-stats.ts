/** Availability of an actual timestamp measurement; unavailable is never a zero-duration sample. */
export type GPUTimingStatus =
  /** Optional feature is absent, or no GPU interval was encoded. */ 'unavailable' |
  /** Native queries were encoded and their asynchronous readback is pending. */ 'pending' |
  /** Every requested interval has a measured result. */ 'ready' |
  /** All bounded readback slots were already in use; rendering continues without this sample. */ 'busy' |
  /** Query capacity or externally owned timestamp writes prevent a complete sample. */ 'incomplete' |
  /** Resource allocation or readback failed; the snapshot contains the reason. */ 'error';

/** Immutable statistics for one logical graph node, which may encode several native passes. */
export interface RenderPassStats {
  /** Logical graph node or legacy timer label. */ readonly id: string;
  /** Synchronous callback encoding duration in milliseconds. */ readonly cpuDurationMs: number;
  /** Sum of this node's measured native pass durations; null unless all are available. */ readonly gpuDurationMs: number | null;
  /** Direct, indirect and observed bundle draw commands; excludes dispatches. */ readonly drawCallCount: number;
  /** Draw commands whose geometry counts reside in GPU buffers. */ readonly indirectDrawCallCount: number;
  /** Compute dispatch commands, including indirect dispatches. */ readonly dispatchCount: number;
  /** Native render passes opened by this node. */ readonly renderPassCount: number;
  /** Native compute passes opened by this node. */ readonly computePassCount: number;
  /** Executions of opaque bundles created outside the observed device. */ readonly untrackedBundleCount: number;
  /** Whether this node has a complete GPU duration. */ readonly gpuTimingStatus: GPUTimingStatus;
}

/** Independent frozen frame snapshot; later GPU completion changes only future snapshots. */
export interface FrameStats {
  /** Caller-supplied frame index; discarded attempts do not replace the latest successful frame. */ readonly frameIndex: number;
  /** CPU time between beginFrame and endFrame, in milliseconds. */ readonly frameDurationMs: number;
  /** Sum of measured non-overlapping native pass intervals; excludes copies and query resolve. */ readonly gpuDurationMs?: number;
  /** Availability of GPU timing for the complete frame. */ readonly gpuTimingStatus: GPUTimingStatus;
  /** Failure details or the reason a full measurement is unavailable. */ readonly gpuTimingError: string | null;
  /** Known draw commands, including draws executed from observed bundles. */ readonly drawCallCount: number;
  /** False when an opaque external bundle prevents an exact total. */ readonly drawCallsComplete: boolean;
  /** Triangles explicitly reported with recordDrawCall; not inferred from opaque pipelines. */ readonly triangleCount: number;
  /** Instances explicitly reported with recordDrawCall. */ readonly instanceCount: number;
  /** False when automatically observed draws lack explicit geometry annotations. */ readonly geometryCountsComplete: boolean;
  /** Actual native render/compute passes, or manually reported passes. */ readonly passCount: number;
  /** Explicitly reported texture upload bytes. */ readonly textureUploadBytes: number;
  /** Explicitly reported buffer upload bytes. */ readonly bufferUploadBytes: number;
  /** Tile requests reported by the scene. */ readonly tileLoadsInFlight: number;
  /** Visible tiles reported by the scene. */ readonly visibleTileCount: number;
  /** Visible labels reported by the scene. */ readonly visibleLabelCount: number;
  /** Visible features reported by the scene. */ readonly visibleFeatureCount: number;
  /** Logical graph node statistics in execution order. */ readonly passes: readonly RenderPassStats[];
}
