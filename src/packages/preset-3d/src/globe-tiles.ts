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
import type { TilingScheme } from '../../core/src/geo/tiling-scheme.ts';
import { tileUrl } from '../../core/src/geo/index.ts';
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

function _computeBackoff(retryCount: number): number {
    const delay = RETRY_BASE_DELAY_MS * Math.pow(2, retryCount);
    return Math.min(delay, RETRY_MAX_DELAY_MS);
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
 */
function scheduleTileFetch(run: () => Promise<void>): void {
    const start = (): void => {
        _tileFetchInFlight++;
        void Promise.resolve(run()).finally(() => {
            _tileFetchInFlight--;
            pumpTileFetchQueue();
        });
    };
    if (_tileFetchInFlight < MAX_CONCURRENT_TILE_FETCHES) {
        start();
    } else {
        _tileFetchWaitQueue.push(start);
    }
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
    if (!tileState.imageryEnabled || !tileState.tileSource?.urlTemplate) {
        return;
    }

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
        // 进入下一次重试
        existing.loading = true;
        existing.loadError = false;
        existing.retryCount += 1;
    } else if (!existing) {
        // 全新条目
        tileState.tileCache.set(key, {
            texture: null,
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

    // 缓存及几何仍使用北向起算的内部坐标；仅在请求边界按数据源转换 TMS 行号。
    const url = tileUrl(tileState.tileSource, z, x, y);
    const requestGeneration = tileState.requestGeneration;

    scheduleTileFetch(() => {
        if (isDestroyed() || requestGeneration !== tileState.requestGeneration) {
            return Promise.resolve();
        }
        return fetchTileImage(url)
            .then((bitmap) => {
                if (
                    isDestroyed()
                    || requestGeneration !== tileState.requestGeneration
                    || !tileState.tileCache.has(key)
                ) {
                    bitmap.close();
                    return;
                }

                const texture = device.createTexture({
                    size: { width: bitmap.width, height: bitmap.height },
                    format: 'rgba8unorm',
                    usage: GPUTextureUsage.TEXTURE_BINDING
                        | GPUTextureUsage.COPY_DST
                        | GPUTextureUsage.RENDER_ATTACHMENT,
                    label: `Globe3D:tileTex:${key}`,
                });

                device.queue.copyExternalImageToTexture(
                    { source: bitmap },
                    { texture },
                    { width: bitmap.width, height: bitmap.height },
                );

                bitmap.close();

                const bindGroup = device.createBindGroup({
                    layout: refs.tileBindGroupLayout!,
                    entries: [
                        { binding: 0, resource: refs.sampler! },
                        { binding: 1, resource: texture.createView() },
                    ],
                    label: `Globe3D:tileBG:${key}`,
                });

                const cached = tileState.tileCache.get(key);
                if (cached) {
                    cached.texture = texture;
                    cached.bindGroup = bindGroup;
                    cached.loading = false;
                    cached.loadError = false;
                    cached.retryCount = 0;
                    cached.retryAfter = 0;
                    cached.textureReady = true;
                }
            })
            .catch((err) => {
                if (isDestroyed() || requestGeneration !== tileState.requestGeneration) {
                    return;
                }
                devWarn(`[Globe3D] Failed to load tile ${key} (retry ${
                    tileState.tileCache.get(key)?.retryCount ?? 0
                }/${MAX_TILE_RETRIES}):`, err);
                const cached = tileState.tileCache.get(key);
                if (cached) {
                    cached.loading = false;
                    cached.loadError = true;
                    // 安排下一次重试时间（指数退避）
                    cached.retryAfter = performance.now() + _computeBackoff(cached.retryCount);
                }
            });
    });
}

/**
 * CORS 拉取瓦片并解码为 `ImageBitmap`；非图片 Content-Type 与空 body 会抛错。
 *
 * @param url - 完整 HTTP(S) URL
 * @throws Error 网络非 2xx、MIME 非图片、或 body 为空
 */
export async function fetchTileImage(url: string): Promise<ImageBitmap> {
    const response = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
        headers: {
            'Accept': 'image/png,image/jpeg,image/webp,image/*,*/*;q=0.8',
        },
    });

    if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${url}`);
    }

    const contentType = response.headers.get('Content-Type') ?? '';
    if (contentType && !contentType.startsWith('image/') && !contentType.startsWith('application/octet-stream')) {
        throw new Error(`Non-image Content-Type "${contentType}" for ${url}`);
    }

    const blob = await response.blob();

    if (blob.size === 0) {
        throw new Error(`Empty response body for ${url}`);
    }

    return createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
    });
}

/**
 * 按 `z/x/y` 键缓存 `GlobeTileMesh` 与对应索引/顶点 `GPUBuffer`（常驻显存，顶点缓冲每帧 CPU 写回 RTE）。
 *
 * @param meshCache - `Globe3D` 的 `_tileState.meshCache`
 * @returns 新建或已存在的 {@link CachedMesh}
 */
export function getOrCreateTileMesh(
    device: GPUDevice,
    z: number,
    x: number,
    y: number,
    meshCache: Map<string, CachedMesh>,
    scheme: TilingScheme,
    tileParamsBindGroupLayout: GPUBindGroupLayout,
    pendingDestroyBuffers?: GPUBuffer[],
): CachedMesh | null {
    const key = `${scheme.id}:${z}/${x}/${y}`;

    const existing = meshCache.get(key);
    if (existing) { return existing; }

    // 条目数有上限：缩放会遍历大量不同 `z/x/y`，FIFO 淘汰最旧项。
    // ⚠ **两阶段淘汰**：本帧只移出 Map 并把缓冲推到 pendingDestroyBuffers，
    //   实际 .destroy() 由调用方在 device.queue.submit() 之后执行。
    //   原因：被淘汰的缓冲可能已经在本帧的 command encoder 里被引用，
    //   立即销毁会导致 "used in submit while destroyed" → 整帧丢弃 → 黑屏。
    while (meshCache.size >= MAX_MESH_CACHE_SIZE) {
        const oldestKey = meshCache.keys().next().value as string | undefined;
        if (oldestKey === undefined) { break; }
        const evicted = meshCache.get(oldestKey);
        if (evicted) {
            if (pendingDestroyBuffers) {
                pendingDestroyBuffers.push(evicted.indexBuffer);
                pendingDestroyBuffers.push(evicted.vertexBuffer);
                pendingDestroyBuffers.push(evicted.tileParamsBuffer);
            } else {
                // 后向兼容：destroy 立即生效（仅用于 clearMeshCache 等非渲染路径）
                evicted.indexBuffer.destroy();
                evicted.vertexBuffer.destroy();
                evicted.tileParamsBuffer.destroy();
            }
        }
        meshCache.delete(oldestKey);
    }

    const segments = getSegments(z);
    const mesh = tessellateGlobeTile(z, x, y, segments, undefined, scheme);

    const indexBuffer = device.createBuffer({
        size: mesh.indices.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        label: `Globe3D:indexBuf:${key}`,
    });
    device.queue.writeBuffer(indexBuffer, 0, mesh.indices.buffer as ArrayBuffer, mesh.indices.byteOffset, mesh.indices.byteLength);

    const vertexByteLength = mesh.vertexCount * 8 * 4;
    const vertexBuffer = device.createBuffer({
        size: vertexByteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        label: `Globe3D:vertBuf:${key}`,
    });

    const tileParamsBuffer = device.createBuffer({
        size: TILE_PARAMS_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        label: `Globe3D:tileParams:${key}`,
    });
    const tileParamsBindGroup = device.createBindGroup({
        layout: tileParamsBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer: tileParamsBuffer } }],
        label: `Globe3D:tileParamsBG:${key}`,
    });

    const entry: CachedMesh = {
        mesh,
        indexBuffer,
        vertexBuffer,
        tileParamsBuffer,
        tileParamsBindGroup,
    };
    meshCache.set(key, entry);

    return entry;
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
            if (cached.texture) {
                tileState.pendingDestroyTextures.push(cached.texture);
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
 */
export function flushPendingDestroys(tileState: TileManagerState): void {
    const tx = tileState.pendingDestroyTextures;
    for (let i = 0; i < tx.length; i++) {
        try { tx[i].destroy(); } catch { /* 已被回收等 */ }
    }
    tx.length = 0;

    const buf = tileState.pendingDestroyBuffers;
    for (let i = 0; i < buf.length; i++) {
        try { buf[i].destroy(); } catch { /* */ }
    }
    buf.length = 0;
}

/**
 * 销毁所有瓦片纹理并清空 `tileCache` / `tileLRU`（切换影像图层时调用）。
 *
 * @param tileState - 目标状态
 */
export function clearTileCache(tileState: TileManagerState): void {
    tileState.requestGeneration++;
    // 先 flush 上一帧 pending（避免泄漏），再销毁 cache 自身的纹理
    flushPendingDestroys(tileState);
    for (const cached of tileState.tileCache.values()) {
        if (cached.texture) {
            cached.texture.destroy();
        }
    }
    tileState.tileCache.clear();
    tileState.tileLRU.length = 0;
}

/**
 * 销毁 `meshCache` 中全部索引缓冲并 `clear` Map（Globe 销毁流程的一部分）。
 *
 * @param meshCache - `z/x/y` → {@link CachedMesh}
 */
export function clearMeshCache(meshCache: Map<string, CachedMesh>): void {
    for (const entry of meshCache.values()) {
        entry.indexBuffer.destroy();
        entry.vertexBuffer.destroy();
        entry.tileParamsBuffer.destroy();
    }
    meshCache.clear();
}
