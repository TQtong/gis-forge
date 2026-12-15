/**
 * @module preset-3d/globe-tiles
 * @description
 * 影像瓦片 **异步加载**（`fetch` → `ImageBitmap` → `GPUTexture`）、**LRU 淘汰**、以及 **曲面网格缓存**（`tessellateGlobeTile` + 索引缓冲）。
 * 不负责调度可见集（由 `coveringTilesGlobe` 在 `globe-3d` 侧调用）。
 *
 * @stability experimental
 */

import {
    getSegments,
    tessellateGlobeTile,
} from '../../globe/src/index.ts';
import type { BufferHandle, TextureHandle } from '../../gpu/src/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/index.ts';
import { tileUrl, type TilingScheme } from '../../core/src/geo/index.ts';
import {
    MAX_CONCURRENT_TILE_FETCHES,
    MAX_MESH_CACHE_SIZE,
    MAX_TILE_CACHE_SIZE,
    TILE_PARAMS_SIZE,
} from './globe-constants.ts';
import type { CachedMesh, CachedTile, GlobeGPURefs, TileManagerState } from './globe-types.ts';
import { devWarn } from './globe-utils.ts';

/** 当前进行中的瓦片 fetch 数（含 decode） */
let _tileFetchInFlight = 0;

/** 等待槽位的加载任务（与 {@link MAX_CONCURRENT_TILE_FETCHES} 配合） */
const _tileFetchWaitQueue: Array<() => void> = [];

/** 单瓦片最大重试次数（不含首次尝试）。3 次足以覆盖瞬时网络抖动而不淹没失败站点 */
const MAX_TILE_RETRIES = 3;
/** 重试基础延迟（毫秒）。第 n 次重试延迟 = base × 2^n（指数退避），上限 30s */
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 30_000;

/** 与 L3 RequestScheduler 的请求超时默认值保持一致，排队时间不计入。 */
const TILE_REQUEST_TIMEOUT_MS = 30_000;

/** 在基准退避时间上增加最多 20% 抖动，错开同帧失败的祖先和原生请求。 */
const RETRY_JITTER_RATIO = 0.2;

/**
 * 计算下一次请求前的退避时间。
 * @param retryCount 已完成的重试次数，首次失败为 0。
 * @returns 毫秒数，最多 30 秒。
 * @example _computeBackoff(0)
 */
function _computeBackoff(retryCount: number): number {
    const delay = RETRY_BASE_DELAY_MS * Math.pow(2, retryCount);
    return Math.min(delay * (1 + Math.random() * RETRY_JITTER_RATIO), RETRY_MAX_DELAY_MS);
}

/**
 * 有可用槽位时从队首启动任务，直至达到并发上限（单任务结束时也应调用以填补空位）。
 */
function pumpTileFetchQueue(): void {
    while (
        _tileFetchInFlight < MAX_CONCURRENT_TILE_FETCHES
        && _tileFetchWaitQueue.length > 0
    ) {
        const next = _tileFetchWaitQueue.shift();
        if (next) { next(); }
    }
}

/**
 * 在全局并发上限内执行异步任务；完成后释放槽位并泵队列。
 *
 * @param run - 返回 Promise 的加载过程（fetch + GPU 上传）；用 `Promise.resolve` 包裹，避免未返回 Promise 时槽位泄漏。
 * @param isRoot - 是否覆盖一个完整可见分支，优先分配下一空闲槽位。
 * @param signal - 取消排队和实际请求共用的信号。
 * @returns 任务由调度队列执行，无返回值。
 * @example scheduleTileFetch(run, true, signal)
 */
function scheduleTileFetch(run: () => Promise<void>, isRoot: boolean, signal: AbortSignal): void {
    // 源切换或条目被淘汰时移除尚未启动的任务，避免队列长时间持有已销毁场景的资源。
    const cancelQueued = (): void => {
        const index = _tileFetchWaitQueue.indexOf(start);
        if (index >= 0) _tileFetchWaitQueue.splice(index, 1);
    };
    const start = (): void => {
        signal.removeEventListener('abort', cancelQueued);
        _tileFetchInFlight++;
        void Promise.resolve(run()).finally(() => {
            _tileFetchInFlight--;
            pumpTileFetchQueue();
        });
    };
    if (_tileFetchInFlight < MAX_CONCURRENT_TILE_FETCHES) {
        start();
    } else {
        signal.addEventListener('abort', cancelQueued, { once: true });
        // 跨越两棵 Geographic 根树时，后一分支无需等待前一分支的所有细节。
        if (isRoot) _tileFetchWaitQueue.unshift(start);
        else _tileFetchWaitQueue.push(start);
    }
}

/**
 * 给已获得并发槽的任务计时。即使底层读取或解码无法响应中止，也要结束本次调度。
 * @param url 已解析的瓦片地址。
 * @param lifetime 缓存淘汰、切源与销毁时由上层中止。
 * @param quadkey 是否允许四叉树影像服务返回无覆盖标记。
 * @returns 位图或无覆盖时的 null，超时或取消时拒绝，迟到的位图由本函数关闭。
 * @example const bitmap = await fetchScheduledTile(url, request.signal, true);
 */
function fetchScheduledTile(url: string, lifetime: AbortSignal, quadkey: boolean): Promise<ImageBitmap | null> {
    // 下载信号独立于条目的业务生命周期，超时后当前条目仍须记录失败并进入退避。
    const transfer = new AbortController();
    return new Promise<ImageBitmap | null>((resolve, reject) => {
        const cleanup = (): void => {
            clearTimeout(timer);
            lifetime.removeEventListener('abort', cancel);
        };
        const stop = (reason: unknown): void => {
            cleanup();
            transfer.abort(reason);
            reject(reason);
        };
        const cancel = (): void => stop(lifetime.reason);
        const timer = setTimeout(() => {
            stop(new DOMException('Globe imagery request timed out.', 'TimeoutError'));
        }, TILE_REQUEST_TIMEOUT_MS);
        lifetime.addEventListener('abort', cancel, { once: true });

        // fetch、读取响应体和 createImageBitmap 共用一段时限。迟到结果不能进入已被复用的缓存。
        void fetchTileImage(url, transfer.signal, quadkey).then(bitmap => {
            if (transfer.signal.aborted) {
                bitmap?.close();
                return;
            }
            cleanup();
            resolve(bitmap);
        }, (cause: unknown) => {
            if (transfer.signal.aborted) return;
            cleanup();
            reject(cause);
        });
    });
}

/**
 * 将确定无覆盖的四叉树瓦片移出纹理 LRU，避免长时间停在空区时逐帧重试。
 * @param state 当前源代次的缓存。
 * @param key 无内容的北向 XYZ 键。
 * @param levelCount 源的原生层级数量，用于限制缺图记录总数。
 * @example rememberMissingTile(state, '21/1726995/794193', 21)
 */
function rememberMissingTile(state: TileManagerState, key: string, levelCount: number): void {
    state.tileCache.delete(key);
    const index = state.tileLRU.indexOf(key);
    if (index >= 0) state.tileLRU.splice(index, 1);

    // 最多为每个纹理槽保留一条完整祖先链。先淘汰最早的记录，切换源时整体失效。
    const missing = state.missingQuadkeys ??= new Set<string>();
    if (missing.size >= MAX_TILE_CACHE_SIZE * levelCount) {
        const oldest = missing.values().next();
        if (!oldest.done) missing.delete(oldest.value);
    }
    missing.add(key);
}

/**
 * 为键 `z/x/y` 发起异步影像加载；若不存在缓存项则先插入占位 `CachedTile`。
 *
 * @param key - 与调度器一致的 `"z/x/y"`
 * @param z,x,y - 瓦片坐标
 * @param device - 创建纹理与 bind group
 * @param refs - 需含 `tileBindGroupLayout`、`sampler`
 * @param tileState - 写入 `tileCache` / `tileLRU` 并可能触发 {@link evictTileCache}
 * @param isDestroyed - 完成回调中若 `true` 则关闭 bitmap 并放弃写入
 */
export function loadTileTexture(
    key: string,
    z: number,
    x: number,
    y: number,
    device: GPUDevice,
    refs: GlobeGPURefs,
    tileState: TileManagerState,
    isDestroyed: () => boolean,
): void {
    // ⚠ imageryEnabled === false 时直接 return：避免 CORS 失败、网络洪水、CPU 占用
    const resources = refs.resources;
    if (isDestroyed() || !resources || !tileState.imageryEnabled || !tileState.tileSource?.urlTemplate) {
        return;
    }

    // 仅允许原生层级进入等待队列，避免过期覆盖集的空根污染新源缓存。
    const source = tileState.tileSource;
    if (z < source.minZoom || z > source.maxZoom || tileState.missingQuadkeys?.has(key)) return;
    const existing = tileState.tileCache.get(key);

    // 已就绪 / 加载中 → 不动
    if (existing && (existing.textureReady || existing.loading)) {
        return;
    }

    // 失败但还能重试 → 检查 backoff
    if (existing && existing.loadError) {
        if (existing.retryCount >= MAX_TILE_RETRIES) {
            return; // 永久失败，不再重试
        }
        const now = performance.now();
        if (now < existing.retryAfter) {
            return; // 还在 backoff 窗口里
        }
    }

    // 缓存及几何保留北向 XYZ。先验证实际 URL 坐标，异常时不留下无法完成的 loading 条目。
    const url = tileUrl(source, z, x, y);
    const quadkey = source.urlTemplate.includes('{quadkey}');
    if (existing?.loadError) {
        // 进入下一次重试
        existing.loading = true;
        existing.loadError = false;
        existing.retryCount += 1;
    } else if (!existing) {
        // 全新条目
        tileState.tileCache.set(key, {
            textureHandle: null,
            bindGroup: null,
            loading: true,
            loadError: false,
            textureReady: false,
            retryCount: 0,
            retryAfter: 0,
        });
        tileState.tileLRU.push(key);
        evictTileCache(tileState);
    }

    const requestGeneration = tileState.requestGeneration;
    const sourceId = tileState.layerId ?? '';
    const entry = tileState.tileCache.get(key)!;
    const request = new AbortController();
    entry.request = request;
    // 同 key 在同一源代次内也可能淘汰后重建；旧请求不能写进新的条目。
    const isCurrent = (): boolean => !request.signal.aborted && !isDestroyed() && refs.resources === resources
        && requestGeneration === tileState.requestGeneration && tileState.tileCache.get(key) === entry;

    scheduleTileFetch(() => {
        if (!isCurrent()) {
            return Promise.resolve();
        }
        return fetchScheduledTile(url, request.signal, quadkey)
            .then((bitmap) => {
                // 无覆盖和网络失败含义不同。保留已有父图，不重试空图，也不发布任何加载结果事件。
                if (bitmap === null) {
                    if (isCurrent()) {
                        delete entry.request;
                        rememberMissingTile(tileState, key, source.maxZoom - source.minZoom + 1);
                    }
                    return;
                }
                let handle: TextureHandle | null = null;
                try {
                    if (!isCurrent()) return;
                    // 成功创建纹理、上传并绑定之后才转交缓存；此前由本次请求负责回滚。
                    handle = resources.textureManager.create({
                        size: { width: bitmap.width, height: bitmap.height },
                        format: 'rgba8unorm-srgb',
                        usage: GPUTextureUsage.TEXTURE_BINDING
                            | GPUTextureUsage.COPY_DST
                            | GPUTextureUsage.RENDER_ATTACHMENT,
                    }, `Globe3D:tileTex:${key}`);

                    device.queue.copyExternalImageToTexture(
                        { source: bitmap },
                        { texture: handle.texture },
                        { width: bitmap.width, height: bitmap.height },
                    );

                    const bindGroup = device.createBindGroup({
                        layout: refs.tileBindGroupLayout!,
                        entries: [
                            { binding: 0, resource: refs.sampler! },
                            { binding: 1, resource: handle.view },
                        ],
                        label: `Globe3D:tileBG:${key}`,
                    });

                    entry.textureHandle = handle;
                    entry.bindGroup = bindGroup;
                    entry.loading = false;
                    entry.loadError = false;
                    entry.retryCount = 0;
                    entry.retryAfter = 0;
                    entry.textureReady = true;
                    refs.sceneVersion++; // Only successfully uploaded replacement imagery invalidates history.
                    handle = null;

                    // 先将资源所有权交给缓存，再发布事件。监听器可同步切换源并释放刚上传的纹理。
                    delete entry.request;
                    tileState.bus?.emit('tile:loaded', { sourceId, coord: { z, x, y }, data: entry.textureHandle });
                } finally {
                    if (handle) resources.textureManager.release(handle);
                    bitmap.close();
                }
            })
            .catch((cause: unknown) => {
                if (!isCurrent()) {
                    return;
                }
                const timeout = cause instanceof DOMException && cause.name === 'TimeoutError';
                const err = new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED,
                    timeout ? 'Globe imagery request timed out.' : 'Globe imagery tile could not be loaded.',
                    { key, retryCount: entry.retryCount, ...(timeout ? { timeoutMs: TILE_REQUEST_TIMEOUT_MS } : {}) },
                    cause instanceof Error ? cause : undefined);
                devWarn(`[Globe3D] Failed to load tile ${key} (retry ${entry.retryCount}/${MAX_TILE_RETRIES}):`, err);
                entry.loading = false;
                entry.loadError = true;
                entry.retryAfter = performance.now() + _computeBackoff(entry.retryCount);
                delete entry.request;
                tileState.bus?.emit('tile:error', { sourceId, coord: { z, x, y }, error: err });
            });
    }, z === tileState.tileSource.minZoom, request.signal);
}

/**
 * CORS 拉取瓦片并解码。四叉树服务的 HTTP 200 零字节正文表示当前位置无影像。
 *
 * @param url - 完整 HTTP(S) URL
 * @param signal - 源切换、缓存淘汰和场景销毁时取消下载。
 * @param quadkey 仅对该类型允许明确的空响应，默认 false。
 * @returns 由调用方负责关闭的解码位图，或四叉树服务无覆盖时的 null。
 * @throws GeoForgeError 网络非 2xx、MIME 非图片、或非预期的空响应。
 * @example const bitmap = await fetchTileImage(url, controller.signal);
 * @stability internal
 */
export function fetchTileImage(url: string, signal?: AbortSignal): Promise<ImageBitmap>;
export function fetchTileImage(url: string, signal: AbortSignal, quadkey: boolean): Promise<ImageBitmap | null>;
export async function fetchTileImage(url: string, signal?: AbortSignal, quadkey = false): Promise<ImageBitmap | null> {
    const response = await fetch(url, {
        signal,
        mode: 'cors',
        credentials: 'omit',
        headers: {
            'Accept': 'image/png,image/jpeg,image/webp,image/*,*/*;q=0.8',
        },
    });

    if (!response.ok) {
        throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED,
            'Globe imagery server rejected the request.', { status: response.status });
    }

    // n=z 的空图可能带 text/plain。只相信实际读取到的字节数，非空文本仍按原有 MIME 规则报错。
    const coverageBody = quadkey && response.status === 200 ? await response.blob() : undefined;
    if (coverageBody?.size === 0) return null;
    const contentType = response.headers.get('Content-Type') ?? '';
    if (contentType && !contentType.startsWith('image/') && !contentType.startsWith('application/octet-stream')) {
        throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED,
            'Globe imagery response has an unsupported content type.', { contentType });
    }

    const blob = coverageBody ?? await response.blob();

    if (blob.size === 0) {
        throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED,
            'Globe imagery response was empty.');
    }

    return createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
    });
}

/**
 * 获取曲面网格，通过 L1 装配资源，全部成功后才发布到缓存。
 * @param device - 当前设备，仅用于装配绑定组
 * @param z - 瓦片层级
 * @param x - 瓦片列号
 * @param y - 瓦片行号
 * @param meshCache - 本设备代次的网格缓存
 * @param scheme - 生成网格的 L0 瓦片方案
 * @param tileParamsBindGroupLayout - 每 draw 的 UV/覆盖参数布局
 * @param resources - 本设备代次的 L1 服务
 * @param pendingDestroyBuffers - 淘汰资源，必须在本帧提交之后释放
 * @returns 完整装配的缓存条目
 * @stability internal
 * @example const mesh = getOrCreateTileMesh(device, z, x, y, cache, scheme, layout, resources, pending);
 */
export function getOrCreateTileMesh(
    device: GPUDevice,
    z: number,
    x: number,
    y: number,
    meshCache: Map<string, CachedMesh>,
    scheme: TilingScheme,
    tileParamsBindGroupLayout: GPUBindGroupLayout,
    resources: NonNullable<GlobeGPURefs['resources']>,
    pendingDestroyBuffers: BufferHandle[],
): CachedMesh {
    const key = `${scheme.id}:${z}/${x}/${y}`;

    const existing = meshCache.get(key);
    if (existing) { return existing; }

    const segments = getSegments(z);
    const mesh = tessellateGlobeTile(z, x, y, segments, undefined, scheme);
    const pool = resources.bufferPool;
    let indexHandle: BufferHandle | null = null;
    let vertexHandle: BufferHandle | null = null;
    let tileParamsHandle: BufferHandle | null = null;
    try {
        // 先保存句柄再上传，writeBuffer 或下一项分配失败时也能回滚。
        indexHandle = pool.acquire(mesh.indices.byteLength,
            GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, `Globe3D:indexBuf:${key}`);
        resources.uploader.updateBuffer(indexHandle, mesh.indices);
        vertexHandle = pool.acquire(mesh.vertexCount * 8 * 4,
            GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, `Globe3D:vertBuf:${key}`);
        tileParamsHandle = pool.acquire(TILE_PARAMS_SIZE,
            GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, `Globe3D:tileParams:${key}`);
        const tileParamsBindGroup = device.createBindGroup({
            layout: tileParamsBindGroupLayout,
            entries: [{ binding: 0, resource: { buffer: tileParamsHandle.buffer } }],
            label: `Globe3D:tileParamsBG:${key}`,
        });
        const entry: CachedMesh = { mesh, indexHandle, vertexHandle, tileParamsHandle, tileParamsBindGroup };
        // 新资源完整就绪才淘汰旧缓存；旧资源可能已进入本帧命令，延迟到提交之后销毁。
        while (meshCache.size >= MAX_MESH_CACHE_SIZE) {
            const oldestKey = meshCache.keys().next().value;
            if (oldestKey === undefined) break;
            const old = meshCache.get(oldestKey)!;
            pendingDestroyBuffers.push(old.indexHandle, old.vertexHandle, old.tileParamsHandle);
            meshCache.delete(oldestKey);
        }
        meshCache.set(key, entry);
        return entry;
    } catch (cause) {
        if (indexHandle) pool.destroy(indexHandle);
        if (vertexHandle) pool.destroy(vertexHandle);
        if (tileParamsHandle) pool.destroy(tileParamsHandle);
        throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED,
            'Globe tile mesh resources could not be created.', { key },
            cause instanceof Error ? cause : undefined);
    }
}

/**
 * 将 `key` 移到 `tileLRU` 末尾，表示最近使用。
 *
 * @param tileState - 含 `tileLRU`
 * @param key - 瓦片键
 */
export function touchTileLRU(tileState: TileManagerState, key: string): void {
    const idx = tileState.tileLRU.indexOf(key);
    if (idx >= 0) {
        tileState.tileLRU.splice(idx, 1);
        tileState.tileLRU.push(key);
    }
}

/**
 * 当 `tileLRU.length > MAX_TILE_CACHE_SIZE` 时从头部弹出。
 *
 * **两阶段淘汰**：纹理推到 `tileState.pendingDestroyTextures`，
 * 实际 `.destroy()` 由 {@link flushPendingDestroys} 在 submit 之后执行。
 * 原因详见 {@link getOrCreateTileMesh} 注释。
 *
 * @param tileState - 可变状态
 */
export function evictTileCache(tileState: TileManagerState): void {
    while (tileState.tileLRU.length > MAX_TILE_CACHE_SIZE) {
        const oldKey = tileState.tileLRU.shift()!;
        const cached = tileState.tileCache.get(oldKey);

        if (cached) {
            cached.request?.abort();
            if (cached.textureHandle) {
                tileState.pendingDestroyTextures.push(cached.textureHandle);
            }
            tileState.tileCache.delete(oldKey);
        }
    }
}

/**
 * 在 `device.queue.submit()` 之后调用：真正销毁本帧推入的待销毁资源。
 *
 * 此时 GPU 已经接受 command buffer，引用已被驱动层固化，
 * 销毁底层资源不再产生 "used in submit while destroyed" 错误。
 *
 * @param tileState - 可变状态
 * @param resources - 本设备代次 L1 服务，初始化前或设备整体销毁后为 null
 * @returns 无返回值
 * @stability internal
 * @example flushPendingDestroys(state, refs.resources);
 */
export function flushPendingDestroys(tileState: TileManagerState, resources: GlobeGPURefs['resources']): void {
    const tx = tileState.pendingDestroyTextures;
    for (let i = 0; i < tx.length; i++) {
        resources?.textureManager.release(tx[i]);
    }
    tx.length = 0;

    const buf = tileState.pendingDestroyBuffers;
    for (let i = 0; i < buf.length; i++) {
        // 真正销毁以遵守缓存预算，不把仍在途的资源放回可复用空闲池。
        resources?.bufferPool.destroy(buf[i]);
    }
    buf.length = 0;
}

/**
 * 销毁所有瓦片纹理并清空 `tileCache` / `tileLRU`（切换影像图层时调用）。
 *
 * @param tileState - 目标状态
 * @param resources - 本设备代次 L1 服务，初始化前或设备整体销毁后为 null
 * @returns 无返回值
 * @stability internal
 * @example clearTileCache(state, refs.resources);
 */
export function clearTileCache(tileState: TileManagerState, resources: GlobeGPURefs['resources']): void {
    tileState.requestGeneration++;
    tileState.missingQuadkeys?.clear();
    tileState.hasVisibleImagery = false;
    // 先 flush 上一帧 pending（避免泄漏），再销毁 cache 自身的纹理
    flushPendingDestroys(tileState, resources);
    for (const cached of tileState.tileCache.values()) {
        cached.request?.abort();
        if (cached.textureHandle) {
            resources?.textureManager.release(cached.textureHandle);
        }
    }
    tileState.tileCache.clear();
    tileState.tileLRU.length = 0;
}

/**
 * 销毁 `meshCache` 中全部索引缓冲并 `clear` Map（Globe 销毁流程的一部分）。
 *
 * @param meshCache - `z/x/y` → {@link CachedMesh}
 * @param resources - 本设备代次 L1 服务，初始化前或设备整体销毁后为 null
 * @returns 无返回值
 * @stability internal
 * @example clearMeshCache(state.meshCache, refs.resources);
 */
export function clearMeshCache(meshCache: Map<string, CachedMesh>, resources: GlobeGPURefs['resources']): void {
    for (const entry of meshCache.values()) {
        resources?.bufferPool.destroy(entry.indexHandle);
        resources?.bufferPool.destroy(entry.vertexHandle);
        resources?.bufferPool.destroy(entry.tileParamsHandle);
    }
    meshCache.clear();
}
