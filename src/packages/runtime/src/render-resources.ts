/** Typed, generation-scoped rendering services supplied to scenes and their extensions. */
import { createBufferPool, createTextureManager, createGPUUploader, TemporalHistory,
  type BufferPool, type TextureManager, type GPUUploader, type ShaderAssembler,
  type PipelineCache, type GPUMemoryTracker } from '../../gpu/src/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { TemporalHistoryController, TemporalHistoryTextureSpec } from '../../core/src/types/temporal-history.ts';

/** Public render services; allocation remains owned by L1. */
export interface RenderResourceServices {
  /** Scope-owned buffer allocation and release. */ readonly bufferPool: BufferPool;
  /** Scope-owned texture allocation and release. */ readonly textureManager: TextureManager;
  /** Uploads using the same buffer and texture owners. */ readonly uploader: GPUUploader;
  /** Device-generation module assembler; module ids must be unique. */ readonly shaderAssembler: ShaderAssembler;
  /** Shared asynchronous native pipeline cache. */ readonly pipelineCache: PipelineCache;
}
/** Resource scope prevents late asynchronous callbacks from reviving removed scene content. */
export interface RenderResourceScope {
  /** Live L1 bytes owned by this scope, including pooled and retiring resources; excludes borrowed services. */ readonly gpuMemoryBytes: number;
  /** Borrowed services valid until dispose. */ readonly services: RenderResourceServices;
  /** Host-owned history; extensions receive its access view, never submission authority. */
  createTemporalHistory(specs: readonly TemporalHistoryTextureSpec[]): TemporalHistoryController;
  /** Release this scope only; safe to repeat. */ dispose(): void;
}

/**
 * Fence service methods after disposal without copying or weakening their public types.
 * @param service Canonical service instance.
 * @param alive Scope lifetime predicate.
 * @returns Typed service with stable bound methods and idempotent release access.
 * @example const owned = guardService(pool, () => alive);
 */
function guardService<T extends object>(service: T, alive: () => boolean): T {
  const bound = new Map<PropertyKey, unknown>();
  return new Proxy(service, { get(target, key) {
    const value: unknown = Reflect.get(target, key);
    if (typeof value !== 'function') return value;
    if (!bound.has(key)) bound.set(key, (...args: unknown[]) => {
      // Disposal already released every owned handle. Late finally blocks must not call a destroyed pool.
      if (!alive()) {
        if (key === 'release' || key === 'destroy' || key === 'destroyAll') return;
        throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
          'Render resource scope is disposed.', { method: String(key) });
      }
      return Reflect.apply(value, target, args);
    });
    return bound.get(key);
  } });
}

/**
 * Create isolated L1 allocation owners with shared accounting and shader compilation.
 * @param device Borrowed device.
 * @param tracker Shared memory accounting.
 * @param shaderAssembler Borrowed assembler.
 * @param pipelineCache Borrowed cache.
 * @returns Disposable services; no GPU allocation is performed until requested.
 * @stability experimental
 * @example const scope = createRenderResourceScope(device, tracker, assembler, cache);
 */
export function createRenderResourceScope(device: GPUDevice, tracker: GPUMemoryTracker,
  shaderAssembler: ShaderAssembler, pipelineCache: PipelineCache): RenderResourceScope {
  const ownedIds = new Set<string>();
  // Track ownership at allocation, but read sizes from the authoritative shared tracker.
  // In particular, TextureManager.stats.totalBytes includes other scopes and cannot be used here.
  const track: GPUMemoryTracker['track'] = entry => { tracker.track(entry); ownedIds.add(entry.id); };
  const untrack: GPUMemoryTracker['untrack'] = id => { tracker.untrack(id); ownedIds.delete(id); };
  const scopedTracker = new Proxy(tracker, { get(target, key) {
    if (key === 'track') return track;
    if (key === 'untrack') return untrack;
    return Reflect.get(target, key, target);
  } });
  const buffers = createBufferPool(device, scopedTracker);
  const textures = createTextureManager(device, scopedTracker);
  const uploader = createGPUUploader(device, buffers, textures);
  const histories = new Set<TemporalHistoryController>();
  let alive = true;
  const isAlive = (): boolean => alive;
  return { get gpuMemoryBytes(): number {
      let bytes = 0; for (const id of ownedIds) bytes += tracker.entries.get(id)?.size ?? 0; return bytes;
    }, services: Object.freeze({ bufferPool: guardService(buffers, isAlive),
    textureManager: guardService(textures, isAlive), uploader: guardService(uploader, isAlive),
    shaderAssembler: guardService(shaderAssembler, isAlive), pipelineCache: guardService(pipelineCache, isAlive) }),
    /** Create a lazy host owner. @param specs Complete channel group. @returns Scope-owned controller. @example scope.createTemporalHistory(specs); */
    createTemporalHistory(specs): TemporalHistoryController {
      if (!alive) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Render resource scope is disposed.');
      const history = new TemporalHistory(device, textures, specs);
      histories.add(history); return history;
    },
    dispose(): void {
      if (!alive) return;
      alive = false;
      try { for (const history of histories) history.dispose(); }
      finally { histories.clear(); try { textures.destroyAll(); } finally { buffers.destroyAll(); } }
    } };
}
