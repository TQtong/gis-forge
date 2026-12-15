/** Typed, generation-scoped rendering services supplied to scenes and their extensions. */
import { createBufferPool, createTextureManager, createGPUUploader, createGPUMemoryTracker, TemporalHistory,
  createPipelineCache, createShaderAssembler, createUniformLayoutBuilder,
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

/**
 * 为未提供共享渲染作用域的独立图层提供同一套着色器拼装及管线缓存。
 * @param device 图层借用的设备
 * @returns 调用方独占的拼装器和缓存，销毁时调用 pipelineCache.clear()
 * @example const pipelines = createLayerShaderServices(device)
 * @stability internal
 */
export function createLayerShaderServices(device: GPUDevice): Pick<RenderResourceServices, 'shaderAssembler' | 'pipelineCache'> {
  const shaderAssembler = createShaderAssembler(createUniformLayoutBuilder());
  return { shaderAssembler, pipelineCache: createPipelineCache(device, shaderAssembler) };
}

/** 只使用队列写入的独立图层资源，随图层销毁。 */
export interface LayerBufferResources {
  /** 独立池没有 staging 提交点，仅提供普通缓冲租借。 */
  readonly bufferPool: Pick<BufferPool, 'acquire' | 'release'>;
  /** 逐瓦片写入直接使用队列，禁止在独立图层启动 staging 上传。 */
  readonly uploader: Pick<GPUUploader, 'writeUniform'>;
  /** 回收自有池中包括空闲项在内的所有资源。 */
  dispose(): void;
}

/**
 * 为没有宿主资源服务的独立图层提供 L1 计量和缓冲分配。
 * @param device 宿主借给图层的设备。
 * @returns 图层独占的缓冲池和上传器，仅用于直接写入的缓冲区。
 * @example const local = createLayerBufferResources(device); local.dispose();
 * @stability internal
 */
export function createLayerBufferResources(device: GPUDevice): LayerBufferResources {
  // 独立图层没有提交 staging ring 的帧调度器，避免分配不会被使用的映射缓冲。
  const tracker = createGPUMemoryTracker();
  const bufferPool = createBufferPool(device, tracker, { stagingRingSlots: 0 });
  const textures = createTextureManager(device, tracker);
  const uploader = createGPUUploader(device, bufferPool, textures);
  let disposed = false;
  return {
    bufferPool, uploader,
    dispose(): void {
      if (disposed) { return; }
      disposed = true;
      try { textures.destroyAll(); } finally { bufferPool.destroyAll(); }
    },
  };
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
