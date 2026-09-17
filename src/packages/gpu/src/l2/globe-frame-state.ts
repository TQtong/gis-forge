/** Submission-owned CPU history shared by the camera ABI and every Globe EP5 consumer. */
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import type { CameraState, Viewport } from '../../../core/src/types/viewport.ts';
import type { GlobeEffectsFrameContext, GlobeEffectsFrameInput, GlobeHistoryInvalidation } from '../../../core/src/types/globe-effects-frame.ts';

/** Borrowed full-resolution attachments, refreshed only when a graph is rebuilt. */
export type GlobeEffectsAttachments = Pick<GlobeEffectsFrameContext,
  'color' | 'colorFormat' | 'depth' | 'depthFormat' | 'normal' | 'normalFormat' | 'velocity' | 'velocityFormat' | 'atmosphereLuts'>;
/** Internal writes never escape as a public mutable interface. */
type MutableFrame = { -readonly [K in keyof GlobeEffectsFrameContext]: GlobeEffectsFrameContext[K] };

/**
 * Keep staged camera state separate from successfully submitted state without hot-path allocation.
 * @stability internal
 * @example const state = new GlobeFrameState(); state.invalidate('camera-cut');
 */
export class GlobeFrameState {
  private readonly vp = new Float64Array(16);
  private readonly previousVP = new Float64Array(16);
  private readonly origin = new Float64Array(3);
  private readonly previousOrigin = new Float64Array(3);
  private readonly projection = new Float64Array(16);
  private readonly previousProjection = new Float64Array(16);
  private readonly inverseVP = new Float64Array(16);
  private readonly previousInverseVP = new Float64Array(16);
  private readonly jitter = new Float64Array(2);
  private readonly previousJitter = new Float64Array(2);
  private readonly high = new Float32Array(3);
  private readonly low = new Float32Array(3);
  private readonly delta = new Float64Array(3);
  private previousNear = 0;
  private previousFar = 0;
  private valid = false;
  private previousComplete = false;
  private motionPrepared = false;
  private contextPrepared = false;
  private cameraCut = false;
  private reason: GlobeHistoryInvalidation | null = 'first-frame';
  private contentVersion = -1;
  private sceneVersion = 0;
  private surfaceVersion = 0;
  private readonly dimensions = new Float64Array(5);
  private frame: MutableFrame | null = null;

  /** Invalidate staged and accumulated state. @param reason Cause. @returns No value. @example state.invalidate('failure'); */
  invalidate(reason: GlobeHistoryInvalidation = 'camera-cut'): void {
    this.valid = false; this.motionPrepared = false; this.contextPrepared = false;
    this.cameraCut ||= reason === 'camera-cut'; this.reason = reason;
  }

  /** Record an actual content/graph change. @returns No value. @example state.changeScene(); */
  changeScene(): void { this.sceneVersion++; this.invalidate('scene'); }

  /**
   * Capture complete inputs before motion uniform upload; validation precedes publication.
   * @param camera Shared public state.
   * @param viewport Current CSS/physical dimensions.
   * @param frameIndex Pending submission index.
   * @param input Evaluated CPU state.
   * @param attachments Current borrowed targets.
   * @returns No value.
   * @example state.prepare(camera, viewport, frameIndex, input, attachments);
   */
  prepare(camera: Readonly<CameraState>, viewport: Readonly<Viewport>, frameIndex: number,
    input: GlobeEffectsFrameInput, attachments: GlobeEffectsAttachments): void {
    this.motionPrepared = false; this.contextPrepared = false;
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || !Number.isFinite(input.deltaTimeSeconds) || input.deltaTimeSeconds < 0 ||
      !Number.isFinite(input.simulationTimeMs) || Math.abs(input.simulationTimeMs) > 8.64e15 ||
      !Number.isFinite(input.clockMultiplier) || input.clockMultiplier < 0 ||
      !Number.isSafeInteger(input.sceneVersion) || input.sceneVersion < 0 ||
      !Number.isFinite(input.nearPlane) || !Number.isFinite(input.farPlane) || input.nearPlane <= 0 || input.farPlane <= input.nearPlane ||
      input.celestial.simulationTimeMs !== input.simulationTimeMs) this.reject('Invalid Globe effects time, version or clip distances.');
    this.validateArray(input.projectionMatrix, 16); this.validateArray(input.inverseVPMatrix, 16); this.validateArray(input.jitter, 2);
    if (!Number.isFinite(viewport.width) || viewport.width <= 0 || !Number.isFinite(viewport.height) || viewport.height <= 0 ||
      !Number.isSafeInteger(viewport.physicalWidth) || viewport.physicalWidth <= 0 ||
      !Number.isSafeInteger(viewport.physicalHeight) || viewport.physicalHeight <= 0 ||
      !Number.isFinite(viewport.pixelRatio) || viewport.pixelRatio <= 0) this.reject('Invalid Globe effects viewport.');

    // Include late image uploads and graph membership, independent of ordinary camera movement.
    if (input.sceneVersion !== this.contentVersion) { this.changeScene(); this.contentVersion = input.sceneVersion; }
    if (this.dimensions[0] !== viewport.width || this.dimensions[1] !== viewport.height ||
      this.dimensions[2] !== viewport.physicalWidth || this.dimensions[3] !== viewport.physicalHeight || this.dimensions[4] !== viewport.pixelRatio) {
      this.surfaceVersion++; this.invalidate('surface');
      this.dimensions[0] = viewport.width; this.dimensions[1] = viewport.height;
      this.dimensions[2] = viewport.physicalWidth; this.dimensions[3] = viewport.physicalHeight; this.dimensions[4] = viewport.pixelRatio;
    }
    if (!this.previousComplete) { this.valid = false; this.reason ??= 'first-frame'; }
    this.projection.set(input.projectionMatrix); this.inverseVP.set(input.inverseVPMatrix);
    this.jitter[0] = input.jitter[0]!; this.jitter[1] = input.jitter[1]!;
    // Allocate the envelope once. Matrices, origins and precision buffers belong to this owner.
    if (!this.frame) this.frame = {
      ...input, ...attachments, frameIndex, camera, viewport, jitter: this.jitter, previousJitter: this.previousJitter,
      vpMatrix: this.vp, previousVPMatrix: this.previousVP, projectionMatrix: this.projection, inverseVPMatrix: this.inverseVP,
      previousProjectionMatrix: this.previousProjection, previousInverseVPMatrix: this.previousInverseVP,
      previousNearPlane: input.nearPlane, previousFarPlane: input.farPlane,
      cameraOriginECEF: this.origin, previousCameraOriginECEF: this.previousOrigin,
      cameraOriginHigh: this.high, cameraOriginLow: this.low, originDelta: this.delta,
      width: viewport.physicalWidth, height: viewport.physicalHeight, historyValid: false, cameraCut: false,
      historyInvalidation: this.reason, sceneVersion: this.sceneVersion, surfaceVersion: this.surfaceVersion,
    };
    const frame = this.frame;
    frame.frameIndex = frameIndex; frame.camera = camera; frame.viewport = viewport;
    frame.deltaTimeSeconds = input.deltaTimeSeconds; frame.simulationTimeMs = input.simulationTimeMs;
    frame.clockMultiplier = input.clockMultiplier; frame.celestial = input.celestial;
    frame.nearPlane = input.nearPlane; frame.farPlane = input.farPlane;
    frame.previousNearPlane = this.valid ? this.previousNear : input.nearPlane;
    frame.previousFarPlane = this.valid ? this.previousFar : input.farPlane;
    frame.previousVPMatrix = this.valid ? this.previousVP : this.vp;
    frame.previousInverseVPMatrix = this.valid ? this.previousInverseVP : this.inverseVP;
    frame.previousProjectionMatrix = this.valid ? this.previousProjection : this.projection;
    frame.previousCameraOriginECEF = this.valid ? this.previousOrigin : this.origin;
    frame.previousJitter = this.valid ? this.previousJitter : this.jitter;
    Object.assign(frame, attachments);
    frame.width = viewport.physicalWidth; frame.height = viewport.physicalHeight;
    frame.historyValid = this.valid; frame.cameraCut = this.cameraCut; frame.historyInvalidation = this.valid ? null : this.reason;
    frame.sceneVersion = this.sceneVersion; frame.surfaceVersion = this.surfaceVersion;
    this.contextPrepared = true;
  }

  /**
   * Write the existing 192-byte camera ABI from the very same staged history used by EP5.
   * @param out At least 48 floats; first 24 are preserved.
   * @param vp Current unjittered RTE VP.
   * @param origin Current Float64 ECEF origin, metres.
   * @param width Physical attachment width.
   * @param height Physical attachment height.
   * @returns No value.
   * @example state.writeMotion(out, vp, origin, width, height);
   */
  writeMotion(out: Float32Array, vp: ArrayLike<number>, origin: ArrayLike<number>, width: number, height: number): void {
    if (out.length < 48) this.reject('Incomplete Globe camera uniform.');
    this.validateArray(vp, 16); this.validateArray(origin, 3);
    for (let i = 0; i < 16; i++) if (!Number.isFinite(Math.fround(vp[i]!))) this.reject('Globe VP exceeds GPU precision.');
    if (this.contextPrepared && this.frame) {
      for (let i = 0; i < 3; i++) if (origin[i] !== this.frame.celestial.observerECEF[i]) this.reject('Celestial observer differs from the submitted camera.');
    }
    for (let i = 0; i < 16; i++) { this.vp[i] = vp[i]!; out[24 + i] = this.valid ? this.previousVP[i]! : vp[i]!; }
    for (let i = 0; i < 3; i++) {
      const value = origin[i]!;
      this.origin[i] = value; this.high[i] = value; this.low[i] = value - this.high[i]!;
      this.delta[i] = this.valid ? value - this.previousOrigin[i]! : 0; out[40 + i] = this.delta[i]!;
    }
    out[43] = this.valid ? 1 : 0; out[44] = width; out[45] = height;
    // Perspective division reverses the projection-matrix translation; expose the
    // actual raster NDC displacement consumed by the velocity vertex stage.
    out[46] = -2 * this.jitter[0]! / Math.max(width, 1); out[47] = 2 * this.jitter[1]! / Math.max(height, 1);
    this.motionPrepared = true;
  }

  /**
   * Reject invalidated frames or an execute call using different staged metadata.
   * @param camera Optional camera identity at submission.
   * @param viewport Optional current output dimensions.
   * @param frameIndex Optional pending submission index.
   * @returns No value.
   * @example state.assertPrepared(camera, viewport, frameIndex);
   */
  assertPrepared(camera?: Readonly<CameraState>, viewport?: Readonly<Viewport>, frameIndex?: number): void {
    if (!this.motionPrepared) this.reject('Globe frame changed or was not prepared before submission.');
    if (this.contextPrepared && this.frame &&
      ((camera !== undefined && camera !== this.frame.camera) || (frameIndex !== undefined && frameIndex !== this.frame.frameIndex) ||
        (viewport !== undefined && (viewport.width !== this.dimensions[0] || viewport.height !== this.dimensions[1] ||
          viewport.physicalWidth !== this.dimensions[2] || viewport.physicalHeight !== this.dimensions[3] || viewport.pixelRatio !== this.dimensions[4]))))
      this.reject('Globe submission metadata differs from its prepared effects frame.');
  }

  /** Borrow current per-pass input. @param color Actual A/B input. @returns Context or undefined for a legacy host. @example const frame = state.borrow(color); */
  borrow(color: GPUTextureView): GlobeEffectsFrameContext | undefined {
    this.assertPrepared();
    if (!this.contextPrepared || !this.frame) return undefined;
    this.frame.color = color;
    return this.frame;
  }

  /** Advance only after the graph's synchronous queue.submit succeeds. @returns No value. @example state.commit(); */
  commit(): void {
    this.assertPrepared(); this.previousVP.set(this.vp); this.previousOrigin.set(this.origin);
    if (this.contextPrepared && this.frame) {
      this.previousProjection.set(this.projection); this.previousInverseVP.set(this.inverseVP); this.previousJitter.set(this.jitter);
      this.previousNear = this.frame.nearPlane; this.previousFar = this.frame.farPlane;
    }
    this.previousComplete = this.contextPrepared; this.valid = true; this.contextPrepared = false;
    this.motionPrepared = false; this.cameraCut = false; this.reason = null;
  }

  /** Validate borrowed numeric storage without allocating. @param input Numeric input. @param length Required size. @returns No value. @example this.validateArray(vp, 16); */
  private validateArray(input: ArrayLike<number>, length: number): void {
    if (!input || input.length !== length) this.reject('Incomplete Globe frame numeric data.');
    for (let i = 0; i < length; i++) if (!Number.isFinite(input[i])) this.reject('Non-finite Globe frame numeric data.');
  }
  /** Fail without allowing partially prepared data to submit. @param message Failure description. @returns Never. @example this.reject('Invalid frame.'); */
  private reject(message: string): never {
    this.invalidate('failure'); throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, message);
  }
}
