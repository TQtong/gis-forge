import type { GlobeEffectsFrameContext, GlobeHistoryInvalidation } from './globe-effects-frame.ts';
import type { PostEffectSubmission } from './render-submission.ts';

/** Supported uncompressed, sampleable history attachments; depth remains finite Reversed-Z. */
export type TemporalHistoryFormat = 'rgba16float' | 'rg16float' | 'r16float' | 'r32float' | 'rg32float' | 'rgba32float' | 'r8unorm' | 'depth32float';
/** One independently owned history channel, with two equally sized banks. */
export interface TemporalHistoryTextureSpec {
  /** Nonempty name, unique within this effect. */ readonly name: string;
  /** Numeric storage format; color radiance is linear HDR. */ readonly format: TemporalHistoryFormat;
  /** Positive fraction/multiple of the physical viewport; default one, rounded up, minimum one pixel. */ readonly scale?: number;
}
/** Local effect changes do not invalidate another effect's accumulation. */
export type TemporalHistoryInvalidation = GlobeHistoryInvalidation | 'effect' | 'disabled';
/** Borrowed views for a single effect. Never retain them across resize, disable or device replacement. */
export interface TemporalHistoryAccess {
  /** True only when a compatible preceding submission populated this effect's history. */ readonly valid: boolean;
  /** Last submitted history frame, or -1 before the first successful publication. */ readonly previousFrameIndex: number;
  /** Why accumulation is unavailable, null for continuous history. */ readonly invalidation: TemporalHistoryInvalidation | null;
  /** Previous bank; bindable even when invalid, but the shader must then reject its contents. */
  previous(name: string): GPUTextureView;
  /** Bank the effect must completely populate during this encoding. Never aliases previous. */
  current(name: string): GPUTextureView;
  /** Invalidate this effect only; the next successfully submitted output may start new history. */
  invalidate(reason?: TemporalHistoryInvalidation): void;
}
/** Host-only ownership; extensions receive just access, never submission authority. */
export interface TemporalHistoryController {
  /** Read/write views and validity supplied to the extension context. */ readonly access: TemporalHistoryAccess;
  /** Allocate a complete pair atomically; zero dimensions release history. */ resize(width: number, height: number): void;
  /** Stage one frame; no bank advances until the graph acknowledges its submit. */
  begin(frame: Pick<GlobeEffectsFrameContext, 'frameIndex' | 'sceneVersion' | 'surfaceVersion' | 'historyValid' | 'historyInvalidation'>): void;
  /** Close successful encoding and lend a submission token to this graph execution only. */ seal(): PostEffectSubmission;
  /** Cancel an encoding which threw before its token reached the graph. */ discard(): void;
  /** Stop using history and retire its buffers after their last queued use; reusable afterwards. */ release(): void;
  /** Permanently cancel and release this owner's resources; repeatable. */ dispose(): void;
}
