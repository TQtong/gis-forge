/** L3 scheduled loading and device-generation ownership of the local star catalog. */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { GlobeEffectsAssetStats } from '../../core/src/types/globe-effects.ts';
import { GlobeStarRenderer, createGlobeStarDescriptor, type BufferHandle } from '../../gpu/src/index.ts';
import type { RenderResourceScope } from './render-resources.ts';
import { createRequestScheduler, type RequestScheduler } from './request-scheduler.ts';
import { createErrorRecovery } from './error-recovery.ts';

/** Fixed local schema: sixteen header bytes and 9,096 sixteen-byte GPU vertices. */
const CATALOG_BYTES = 16 + 9096 * 16;
/** Build output digest; changing the built-in source requires an explicit versioned update. */
const CATALOG_SHA256 = 'cdcc2a24cd7b68c1c2a0ecfddb12b25fabc653caf35a46f43c101351dfabd851';

/** Validate the complete local binary without per-star CPU decoding.
 * @param data Scheduled response bytes. @returns The same buffer's vertex view, after asynchronous integrity validation.
 * @stability internal @example const vertices = await validateGlobeStarCatalog(data);
 */
export async function validateGlobeStarCatalog(data: ArrayBuffer): Promise<Uint8Array> {
  if (data.byteLength !== CATALOG_BYTES) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Star catalog byte length is invalid.', {bytes:data.byteLength});
  const view = new DataView(data);
  if (view.getUint32(0,true) !== 0x43534647 || view.getUint32(4,true) !== 1 || view.getUint32(8,true) !== 9096 || view.getUint32(12,true) !== 16)
    throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Star catalog header is invalid.');
  // WebCrypto performs integrity work asynchronously; the GPU consumes the existing
  // little-endian float/unorm layout directly. No Worker or main-thread decode is needed.
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',data));
  const hex = Array.from(digest,b => b.toString(16).padStart(2,'0')).join('');
  if (hex !== CATALOG_SHA256) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Star catalog checksum does not match the built-in asset.', {sha256:hex});
  return new Uint8Array(data,16);
}

/** Version-fenced star asset owner. @stability experimental @example new GlobeStarCatalog(device,makeScope,url,sky,changed,failed); */
export class GlobeStarCatalog {
  /** Borrowed device generation. */ private readonly device: GPUDevice;
  /** Independent allocation owner factory. */ private readonly makeScope: () => RenderResourceScope;
  /** Resolved local asset location. */ private readonly url: string;
  /** Borrowed sky block. */ private readonly sky: BufferHandle;
  /** Scene revision notification. */ private readonly changed: () => void;
  /** Structured error delivery. */ private readonly failed: (error: GeoForgeError) => void;
  /** Live and queue-retiring scopes. */ private readonly scopes = new Set<RenderResourceScope>();
  /** Bounded asynchronous requests. */ private readonly requests: RequestScheduler;
  /** Current published renderer. */ private published: GlobeStarRenderer | null = null;
  /** Published buffer owner. */ private owner: RenderResourceScope | null = null;
  /** Current cancellation. */ private request: AbortController | null = null;
  /** Current attempt generation. */ private version = 0;
  /** Requested visibility. */ private enabled = false;
  /** Terminal lifetime guard. */ private alive = true;
  /** Queryable actual preparation state. */ private state: GlobeEffectsAssetStats['status'] = 'disabled';
  /** Failure/preparation explanation. */ private reason: string | null = null;
  /** @param device Borrowed generation. @param makeScope Rollback owner factory. @param url Local asset URL. @param sky Shared sky uniform. @param changed Scene revision notification. @param failed Structured errors. @example new GlobeStarCatalog(device,makeScope,url,sky,changed,failed); */
  constructor(device: GPUDevice, makeScope: () => RenderResourceScope,
    url: string, sky: BufferHandle, changed: () => void, failed: (error: GeoForgeError) => void) {
    this.device = device; this.makeScope = makeScope; this.url = url; this.sky = sky; this.changed = changed; this.failed = failed;
    this.requests = createRequestScheduler({maxConcurrent:1,maxPerHost:1,retryCount:0,timeout:15000},createErrorRecovery());
  }
  /** Borrowed ready renderer, null when pending/disabled/failed. @stability internal */
  get renderer(): GlobeStarRenderer | null { return this.published; }
  /** Independent lifecycle snapshot. @stability experimental */
  get status(): GlobeEffectsAssetStats {
    let bytes = 0; for (const scope of this.scopes) bytes += scope.gpuMemoryBytes;
    return Object.freeze({id:'star-catalog',status:this.state,reason:this.reason,gpuMemoryBytes:bytes});
  }
  /** Apply visibility without unchanged-frame work. @param enabled Requested state. @returns No value. @stability experimental @example stars.setEnabled(true); */
  setEnabled(enabled: boolean): void {
    if (!this.alive || enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled) this.start();
    else {
      this.version++; this.request?.abort(); this.request = null;
      const old = this.owner; this.owner = null; this.published = null;
      this.state = 'disabled'; this.reason = null; this.changed();
      if (old) void this.device.queue.onSubmittedWorkDone().then(() => this.release(old),() => this.release(old));
    }
  }
  /** Explicit bounded retry of a failed asset. @returns No value. @stability experimental @example stars.retry(); */
  retry(): void { if (this.alive && this.enabled && this.state === 'error') this.start(); }
  /** Cancel all work and dispose this device generation. @returns No value. @stability experimental @example stars.destroy(); */
  destroy(): void {
    if (!this.alive) return;
    this.alive = false; this.version++; this.request?.abort(); this.requests.cancelAll(); this.request = null;
    for (const scope of this.scopes) scope.dispose(); this.scopes.clear(); this.owner = null; this.published = null;
    this.state = 'disabled'; this.reason = null;
  }
  /** Begin an internally observed attempt. @returns No value. @example this.start(); */
  private start(): void {
    const controller = new AbortController(), version = ++this.version; this.request = controller;
    this.state = 'initializing'; this.reason = 'Loading the star catalog.'; this.changed(); void this.load(version,controller);
  }
  /** Release an owned scope once. @param scope Retired allocation set. @returns No value. @example this.release(old); */
  private release(scope: RenderResourceScope): void { if (this.scopes.delete(scope)) scope.dispose(); }
  /** Schedule, validate, compile and atomically publish. @param version Attempt version. @param controller Cancellation. @returns Settled attempt. @example await this.load(version,controller); */
  private async load(version: number, controller: AbortController): Promise<void> {
    let scope: RenderResourceScope | null = null;
    try {
      const data = await this.requests.schedule<ArrayBuffer>({id:`stars:${version}`,url:this.url,priority:'normal',responseType:'arrayBuffer',abortController:controller});
      controller.signal.throwIfAborted();
      const vertices = await validateGlobeStarCatalog(data); controller.signal.throwIfAborted();
      if (!this.alive || version !== this.version) return;
      scope = this.makeScope(); this.scopes.add(scope);
      const pipeline = await scope.services.pipelineCache.getOrCreateAsync(createGlobeStarDescriptor());
      controller.signal.throwIfAborted(); if (!this.alive || version !== this.version) return;
      let renderer: GlobeStarRenderer;
      this.device.pushErrorScope('out-of-memory'); this.device.pushErrorScope('validation');
      try { renderer = new GlobeStarRenderer(this.device,pipeline,scope.services.uploader,vertices,this.sky); }
      finally {
        // Pop synchronously before waiting so concurrent celestial preparation cannot inherit scopes.
        const validation = this.device.popErrorScope(), allocation = this.device.popErrorScope();
        const error = (await Promise.all([validation,allocation])).find(value => value !== null);
        if (error) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,error.message,{url:this.url});
      }
      controller.signal.throwIfAborted(); if (!this.alive || version !== this.version) return;
      this.owner = scope; this.published = renderer; scope = null;
      this.state = 'ready'; this.reason = null; this.request = null; this.changed();
    } catch (cause) {
      if (this.alive && version === this.version && !controller.signal.aborted) {
        const error = new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
          `Unable to prepare the star catalog: ${cause instanceof Error ? cause.message : String(cause)}`,
          {url:this.url},cause instanceof Error ? cause : undefined);
        this.state = 'error'; this.reason = error.message; this.request = null; this.changed(); this.failed(error);
      }
    } finally { if (scope) this.release(scope); }
  }
}
