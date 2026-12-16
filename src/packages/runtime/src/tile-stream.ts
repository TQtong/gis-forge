import type { Feature } from '../../core/src/types/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { createErrorRecovery } from './error-recovery.ts';
import { createRequestScheduler } from './request-scheduler.ts';
import { createWorkerPool } from './worker-pool.ts';
import type { TiledPayload } from './tiled-geometry.ts';

/** Keep at most this many inactive tile bodies per source, independent of the active working set. */
const HISTORY_LIMIT = 96;
/** Bounded pipeline covering concurrent downloads and decoding backlog. */
const IN_FLIGHT_LIMIT = 8;
/** Network scheduler already retried with jitter. Delay exhausting another series. */
const RETRY_AFTER_MS = 30_000;
/** Each active source owns up to two lazy workers. */
const POOL_OPTIONS = {workerCount:2, maxQueueSize:IN_FLIGHT_LIMIT, taskTimeout:30_000} as const;

/** Selection parameters accepted by both tile adapters. */
export interface UnifiedTileOptions {
  /** Absolute or document-relative URI, containing XYZ placeholders for vector tiles. */
  url: string;
  /** Maximum screen-space error for 3D refinement, in CSS pixels. */
  maximumScreenSpaceError?: number;
  /** Finest source LOD, 0–30. */
  maxzoom?: number;
  /** Minimum visible LOD, 0–30. */
  minzoom?: number;
  /** MVT logical layer selector. */
  sourceLayer?: string;
}

/** Bodies are immutable until evicted, so reference equality detects changes in the draw list. */
interface RecordValue<T> {
  /** Decoded geometry. */
  features?: Feature[];
  /** Parsed nested tileset. */
  document?: T;
}

/** Source-local download, decode and cache lifetime. Each selection pins its entire working set. */
export class TileStream<T = never> {
  private readonly requests = createRequestScheduler({maxConcurrent:6, maxPerHost:6}, createErrorRecovery());
  private readonly pool = createWorkerPool();
  private readonly pending = new Map<string, AbortController>();
  private readonly retained = new Map<string, RecordValue<T>>();
  private readonly wanted = new Set<string>();
  private readonly delayed = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly reselect: () => void;
  private readonly changed: (features:Feature[]) => void;
  private readonly fail: (reason:unknown) => void;
  private visible: Feature[][] = [];
  private sequence = 0;
  private disposed = false;
  private queued = false;

  /** Bind the selection and reporting callbacks for one source.
   * @param reselect Revisit current view after a successful load or retry delay.
   * @param changed Deliver newly visible source features.
   * @param fail Report download and decode failures.
   * @example new TileStream(refresh, changed, fail)
   * @stability internal
   */
  constructor(reselect: () => void, changed: (features:Feature[]) => void, fail: (reason:unknown) => void) {
    this.reselect = reselect;
    this.changed = changed;
    this.fail = fail;
  }

  /** Coalesce completions; never publish directly from a stale request.
   * @returns Nothing.
   * @example this.refresh()
   */
  private refresh(): void {
    if (this.queued || this.disposed) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.disposed) return;
      try { this.reselect(); }
      catch (cause) { this.fail(cause); }
    });
  }

  /** Check the view. Empty viewports and destroyed instances do not schedule work.
   * @param lon Longitude in degrees.
   * @param lat Latitude in degrees.
   * @param zoom Continuous CSS map zoom.
   * @param width CSS width.
   * @param height CSS height.
   * @returns Whether the caller may request tiles.
   * @example stream.accepts(0,0,3,512,512)
   * @stability internal
   */
  accepts(lon:number,lat:number,zoom:number,width:number,height:number): boolean {
    if (this.disposed) return false;
    if (![lon,lat,zoom,width,height].every(Number.isFinite) || Math.abs(lat) > 90 ||
      Math.abs(lon) > 540 || Math.abs(zoom) > 40 || width < 0 || height < 0) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid tile viewport.', {lon,lat,zoom,width,height});
    }
    if (width === 0 || height === 0) { this.begin(); this.finish([]); return false; }
    return true;
  }

  /** Start a fresh selection, including reselection after asynchronous loads.
   * @returns False after disposal.
   * @example stream.begin()
   * @stability internal
   */
  begin(): boolean {
    this.wanted.clear();
    return !this.disposed;
  }

  /** Acquire a manifest, a vector tile or a georeferenced model.
   * @param key Includes placement identity for instanced tiles.
   * @param url Request URL.
   * @param job JSON parser or binary WorkerPool task.
   * @param payload Optional placement metadata.
   * @param cachedOnly Skip downloads when testing parent availability.
   * @returns An existing decoded body, or undefined while pending.
   * @example stream.get(key,url,'mvt-decode',{coord})
   * @stability internal
   */
  get(key:string,url:string,job:'mvt-decode'|'tiles3d-bvh'|((json:unknown) => T),
    payload:TiledPayload = {},cachedOnly=false): RecordValue<T> | undefined {
    if (this.disposed) return;
    const body = this.retained.get(key);
    if (!body && cachedOnly) return;
    this.wanted.add(key);
    if (body) {
      this.retained.delete(key);
      this.retained.set(key, body);
      return body;
    }
    // Limit total binary buffers in flight even if traversal selects a large subtree.
    if (this.pending.has(key) || this.delayed.has(key) || this.pending.size >= IN_FLIGHT_LIMIT) return;
    const abortController = new AbortController();
    const abortSignal = abortController.signal;
    const id = 'content-' + (++this.sequence);
    this.pending.set(key,abortController);
    const manifest = typeof job === 'function';
    void this.requests.schedule<unknown>({id,url, abortController, priority:manifest?'high':'normal',
      responseType:manifest?'json':'arrayBuffer'}).then(async (value):Promise<RecordValue<T>> => {
      abortSignal.throwIfAborted();
      if (typeof job === 'function') return {document:job(value)};
      if (!(value instanceof ArrayBuffer)) {
        throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED,'Expected binary tile content.',{key});
      }
      if (!this.pool.isInitialized) await this.pool.initialize(POOL_OPTIONS);
      const decoded = await this.pool.submit<unknown, Feature[]>({id,type:job, priority:1,
        input:{...payload,buffer:value}, transferables:[value], abortSignal});
      return {features:decoded.output};
    }).then(record => {
      if (this.pending.get(key) === abortController && !abortSignal.aborted) this.retained.set(key, record);
    }).catch(cause => {
      // Superseded requests must not poison a replacement under the same key.
      if (abortSignal.aborted || this.pending.get(key) !== abortController) return;
      this.delayed.set(key,setTimeout(() => { this.delayed.delete(key); this.refresh(); }, RETRY_AFTER_MS));
      this.fail(cause instanceof GeoForgeError ? cause : new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED,
        'Tile content request failed.', {key}, cause instanceof Error ? cause : undefined));
    }).finally(() => {
      if (this.pending.get(key) === abortController) this.pending.delete(key);
      this.refresh();
    });
  }

  /** Retire unneeded work and publish each changed draw list only once.
   * @param selected Stable references in deterministic rendering order.
   * @returns Nothing.
   * @example stream.finish([items])
   * @stability internal
   */
  finish(selected:Feature[][]): void {
    if (this.disposed) return;
    for (const [key,controller] of this.pending) {
      if (this.wanted.has(key)) continue;
      this.pending.delete(key);
      controller.abort();
    }
    for (const [key,timer] of this.delayed) {
      if (!this.wanted.has(key)) { clearTimeout(timer); this.delayed.delete(key); }
    }
    // Active tiles stay resident. The insertion-ordered map evicts old unpinned tiles first.
    for (const key of this.retained.keys()) {
      if (this.retained.size <= HISTORY_LIMIT) break;
      if (!this.wanted.has(key)) this.retained.delete(key);
    }
    if (this.visible.length === selected.length && selected.every((body,i) => body === this.visible[i])) return;
    this.visible = selected;
    this.changed(selected.flat());
  }

  /** Cancel pending work and drop all cache references.
   * @returns Nothing.
   * @example stream.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const request of this.pending.values()) request.abort();
    for (const timer of this.delayed.values()) clearTimeout(timer);
    this.requests.cancelAll();
    this.pool.terminate();
    this.wanted.clear();
    this.pending.clear();
    this.delayed.clear();
    this.retained.clear();
    this.visible.length = 0;
  }
}
