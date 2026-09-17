/** Shared, borrowed Globe frame data. GPU resources remain owned by the rendering host. */
import type { CameraState, Viewport } from './viewport.ts';
import type { GlobeCelestialState } from '../geo/celestial.ts';
import type { GlobeAtmosphereLUTDebugName } from './globe-effects.ts';

/** Why the preceding submission cannot be accumulated. @stability experimental */
export type GlobeHistoryInvalidation = 'first-frame' | 'camera-cut' | 'time-jump' | 'surface' | 'scene' | 'hidden' | 'failure';
/** Borrowed physical atmosphere LUTs for debug visualization; null means the resource is not ready or disabled. @stability experimental */
export interface GlobeAtmosphereLUTDebugViews {
  /** Filtering sampler owned by the published physical atmosphere generation. */ readonly sampler: GPUSampler;
  /** Texture views keyed by the public debug texture names. */ readonly textures: Readonly<Record<GlobeAtmosphereLUTDebugName, GPUTextureView>>;
}

/** CPU inputs supplied by the composition root before camera uniform upload. @stability internal */
export interface GlobeEffectsFrameInput {
  /** Wall-clock frame interval, seconds, finite and nonnegative. */ readonly deltaTimeSeconds: number;
  /** UTC simulation timestamp in milliseconds; exactly the celestial epoch. */ readonly simulationTimeMs: number;
  /** Finite, nonnegative simulation rate; zero pauses. */ readonly clockMultiplier: number;
  /** Revision of successfully published scene content, including asynchronous imagery. */ readonly sceneVersion: number;
  /** Actual unjittered finite reversed projection, column-major Float64[16]. */ readonly projectionMatrix: Float64Array;
  /** Actual inverse unjittered relative-to-eye VP, column-major Float64[16]. */ readonly inverseVPMatrix: Float64Array;
  /** Finite positive near distance in metres. */ readonly nearPlane: number;
  /** Finite far distance in metres, greater than near. */ readonly farPlane: number;
  /** Projection offset in physical pixels, x right/y down; [0,0] without TAA. */ readonly jitter: ArrayLike<number>;
  /** Evaluated celestial solution at this frame's epoch and camera origin. */ readonly celestial: Readonly<GlobeCelestialState>;
}

/**
 * Data borrowed only during this frame's synchronous update/execute callbacks.
 * Do not mutate arrays or retain GPU views across frames; asynchronous readback copies CPU inputs.
 * Previous values refer to the last successful submission; invalid history substitutes current values.
 * @stability experimental
 */
export interface GlobeEffectsFrameContext extends Omit<GlobeEffectsFrameInput, 'sceneVersion' | 'jitter'> {
  /** Index of the submission being encoded; a discarded frame does not advance it. */ readonly frameIndex: number;
  /** Shared public camera state; use the explicit Float64 RTE matrices below for reconstruction. */ readonly camera: Readonly<CameraState>;
  /** CSS/physical size and pixel ratio for this submission. */ readonly viewport: Readonly<Viewport>;
  /** Current unjittered RTE VP, column-major Float64[16]. */ readonly vpMatrix: Float64Array;
  /** Previous unjittered RTE VP, column-major Float64[16]. */ readonly previousVPMatrix: Float64Array;
  /** Previous inverse unjittered RTE VP, column-major Float64[16]. */ readonly previousInverseVPMatrix: Float64Array;
  /** Previous finite reversed projection, column-major Float64[16]. */ readonly previousProjectionMatrix: Float64Array;
  /** Previous finite near distance in metres. */ readonly previousNearPlane: number;
  /** Previous finite far distance in metres. */ readonly previousFarPlane: number;
  /** Actual current projection offset, physical pixels right/down. */ readonly jitter: Float64Array;
  /** Previous submitted projection offset, same units and axes. */ readonly previousJitter: Float64Array;
  /** Current absolute camera ECEF origin, Float64[3], metres. */ readonly cameraOriginECEF: Float64Array;
  /** Previous absolute camera ECEF origin, Float64[3], metres. */ readonly previousCameraOriginECEF: Float64Array;
  /** Float32 high component of the current ECEF origin. */ readonly cameraOriginHigh: Float32Array;
  /** Float32 residual of the current ECEF origin minus its high component. */ readonly cameraOriginLow: Float32Array;
  /** Current minus previous origin, computed in Float64, metres. */ readonly originDelta: Float64Array;
  /** Actual input HDR view for this pass; follows HDR A/B routing. */ readonly color: GPUTextureView;
  /** Linear HDR color format. */ readonly colorFormat: GPUTextureFormat;
  /** Borrowed geometry depth view; finite reversed Z, clear zero. */ readonly depth: GPUTextureView;
  /** Geometry depth format. */ readonly depthFormat: GPUTextureFormat;
  /** ECEF normal RGB, previous-projection validity A. */ readonly normal: GPUTextureView;
  /** Geometry normal format. */ readonly normalFormat: GPUTextureFormat;
  /** Previous unjittered UV minus current unjittered UV. */ readonly velocity: GPUTextureView;
  /** Motion-vector format. */ readonly velocityFormat: GPUTextureFormat;
  /** Ready physical-atmosphere LUT views for debug display, or null when disabled/unavailable. */ readonly atmosphereLuts: GlobeAtmosphereLUTDebugViews | null;
  /** Full-resolution attachment width in physical pixels. */ readonly width: number;
  /** Full-resolution attachment height in physical pixels. */ readonly height: number;
  /** Whether temporal consumers may use the preceding submission. */ readonly historyValid: boolean;
  /** Explicit discontinuous camera move; other invalidations use the reason below. */ readonly cameraCut: boolean;
  /** Last invalidation reason, null while history is continuous. */ readonly historyInvalidation: GlobeHistoryInvalidation | null;
  /** Host revision incorporating scene content and active graph membership. */ readonly sceneVersion: number;
  /** Revision of CSS/physical dimensions or pixel ratio, beginning at one. */ readonly surfaceVersion: number;
}
