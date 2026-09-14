/** L3 cancellation and resource ownership for the built-in lunar color map. */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { GlobeEffectsAssetStats } from '../../core/src/types/globe-effects.ts';
import { createGlobeLunarMipDescriptor, encodeGlobeLunarMipmaps, GLOBE_LUNAR_MIP_LEVELS,
  type TextureHandle } from '../../gpu/src/index.ts';
import type { RenderResourceScope } from './render-resources.ts';
import { createRequestScheduler, type RequestScheduler } from './request-scheduler.ts';
import { createErrorRecovery } from './error-recovery.ts';

/** Validated local dimensions; resizing the canvas never changes this resource. */
const MOON_WIDTH = 1024, MOON_HEIGHT = 512;

/**
 * Load the lunar map independently of base Globe readiness and fence asynchronous publication.
 * @stability experimental
 * @example const moon = new GlobeMoonTexture(device, makeScope, url, changed, failed);
 */
export class GlobeMoonTexture {
  /** Live and retiring allocation owners. */ private readonly scopes = new Set<RenderResourceScope>();
  /** Borrowed device generation. */ private readonly device: GPUDevice;
  /** Per-attempt allocator for complete rollback. */ private readonly makeScope: () => RenderResourceScope;
  /** Resolved local asset URL. */ private readonly url: string;
  /** Scene revision notification. */ private readonly changed: () => void;
  /** Structured errors, excluding cancelled obsolete attempts. */ private readonly failed: (error: GeoForgeError) => void;
  /** Bounded engine request scheduling. */ private readonly requests: RequestScheduler;
  /** Published texture, null until complete. */ private texture: TextureHandle | null = null;
  /** Published resource owner. */ private owner: RenderResourceScope | null = null;
  /** Current load cancellation. */ private request: AbortController | null = null;
  /** Attempt version for late decode cancellation. */ private version = 0;
  /** User visibility target. */ private enabled = false;
  /** Terminal owner lifetime. */ private alive = true;
  /** Actual lifecycle state. */ private state: GlobeEffectsAssetStats['status'] = 'disabled';
  /** Current failure or preparation explanation. */ private reason: string | null = null;

  /** @param device Borrowed device. @param makeScope Allocation factory. @param url Asset URL. @param changed Scene revision notification. @param failed Error notification. @example new GlobeMoonTexture(device, scope, url, changed, failed); */
  constructor(device: GPUDevice, makeScope: () => RenderResourceScope, url: string, changed: () => void, failed: (error: GeoForgeError) => void) {
    this.device = device; this.makeScope = makeScope; this.url = url; this.changed = changed; this.failed = failed;
    this.requests = createRequestScheduler({ maxConcurrent: 1, maxPerHost: 1, retryCount: 0, timeout: 15000 }, createErrorRecovery());
  }
  /** Current borrowed view; pending and disabled assets expose no texture. @stability internal */
  get view(): GPUTextureView | null { return this.texture?.view ?? null; }
  /** Independent query snapshot; frame updates do not allocate snapshots. @stability experimental */
  get status(): GlobeEffectsAssetStats {
    let bytes = 0; for (const scope of this.scopes) bytes += scope.gpuMemoryBytes;
    return Object.freeze({ id: 'moon-color', status: this.state, reason: this.reason, gpuMemoryBytes: bytes });
  }
  /** Apply visibility once; unchanged targets do no work. @param enabled Requested visibility. @returns No value. @stability experimental @example moon.setEnabled(true); */
  setEnabled(enabled: boolean): void {
    if (!this.alive || enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled) this.start();
    else {
      this.version++; this.request?.abort(); this.request = null;
      const old = this.owner; this.owner = null; this.texture = null;
      this.state = 'disabled'; this.reason = null; this.changed();
      if (old) void this.device.queue.onSubmittedWorkDone().then(() => this.release(old), () => this.release(old));
    }
  }
  /** Retry an explicitly requested failed asset, never an unbounded frame retry. @returns No value. @stability experimental @example moon.retry(); */
  retry(): void { if (this.alive && this.enabled && this.state === 'error') this.start(); }
  /** Cancel fetch/decode and release all owners. @returns No value. @stability experimental @example moon.destroy(); */
  destroy(): void {
    if (!this.alive) return;
    this.alive = false; this.version++; this.request?.abort(); this.requests.cancelAll(); this.request = null;
    for (const scope of this.scopes) scope.dispose(); this.scopes.clear(); this.owner = null; this.texture = null;
    this.state = 'disabled'; this.reason = null;
  }
  /** Start a versioned attempt whose rejection is internally observed. @returns No value. @example this.start(); */
  private start(): void {
    const version = ++this.version, controller = new AbortController(); this.request = controller;
    this.state = 'initializing'; this.reason = 'Loading the lunar color map.'; this.changed();
    void this.load(version, controller);
  }
  /** Release a retired owner once. @param scope Owned allocation set. @returns No value. @example this.release(old); */
  private release(scope: RenderResourceScope): void { if (this.scopes.delete(scope)) scope.dispose(); }
  /** Decode and publish, rolling back unsuccessful allocations. @param version Attempt version. @param controller Cancellation. @returns Promise settling after publication/rollback. @example await this.load(version, controller); */
  private async load(version: number, controller: AbortController): Promise<void> {
    let bitmap: ImageBitmap | null = null, scope: RenderResourceScope | null = null;
    try {
      const blob = await this.requests.schedule<Blob>({ id: `moon:${version}`, url: this.url, priority: 'normal', responseType: 'blob', abortController: controller });
      controller.signal.throwIfAborted();
      if (!blob.type.startsWith('image/') || blob.size === 0 || blob.size > 2 * 1024 * 1024) throw new GeoForgeError(
        GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'The lunar asset is not a supported nonempty image.', { type: blob.type, bytes: blob.size });
      bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none', imageOrientation: 'none' });
      controller.signal.throwIfAborted();
      if (!this.alive || version !== this.version) return;
      if (bitmap.width !== MOON_WIDTH || bitmap.height !== MOON_HEIGHT) throw new GeoForgeError(
        GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'The lunar color map must be 1024 × 512.', { width: bitmap.width, height: bitmap.height });
      scope = this.makeScope(); this.scopes.add(scope);
      const pipeline = await scope.services.pipelineCache.getOrCreateAsync(createGlobeLunarMipDescriptor());
      controller.signal.throwIfAborted();
      if (!this.alive || version !== this.version) return;
      let texture: TextureHandle;
      this.device.pushErrorScope('out-of-memory'); this.device.pushErrorScope('validation');
      try {
        texture = scope.services.uploader.uploadTexture(bitmap, { format: 'rgba8unorm-srgb',
          mipLevelCount: GLOBE_LUNAR_MIP_LEVELS, label: 'Globe3D:moon-color' });
        this.device.queue.submit([encodeGlobeLunarMipmaps(this.device, pipeline, texture)]);
      } finally {
        // Pop both scopes synchronously before awaiting; other async compiles must
        // never inherit this owner's error scopes. Exceptions still roll back.
        const validation = this.device.popErrorScope(), allocation = this.device.popErrorScope();
        const errors = await Promise.all([validation, allocation]);
        const error = errors.find(value => value !== null);
        if (error) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, error.message, { url: this.url });
      }
      controller.signal.throwIfAborted();
      if (!this.alive || version !== this.version) return;
      // The upload and full mip chain precede every scene submission using them.
      this.owner = scope; this.texture = texture; scope = null;
      this.state = 'ready'; this.reason = null; this.request = null; this.changed();
    } catch (cause) {
      if (this.alive && version === this.version && !controller.signal.aborted) {
        const error = new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
          `Unable to prepare the lunar color map: ${cause instanceof Error ? cause.message : String(cause)}`,
          { url: this.url }, cause instanceof Error ? cause : undefined);
        this.state = 'error'; this.reason = error.message; this.request = null; this.changed(); this.failed(error);
      }
    } finally { bitmap?.close(); if (scope) this.release(scope); }
  }
}
