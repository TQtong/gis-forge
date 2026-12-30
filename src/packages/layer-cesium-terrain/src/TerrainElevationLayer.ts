import type { Layer } from '../../scene/src/scene-graph.ts';
import type { LayerContext } from '../../scene/src/layer-manager.ts';
import type { TerrainSurfaceSource } from '../../scene/src/terrain-surface.ts';
import { MAX_CONCURRENT_REQUESTS, type CesiumTerrainLayerOptions } from './types.ts';
import { CesiumTerrainProvider } from './cesium-terrain-provider.ts';
import { computeGeographicCoveringTiles, type AvailabilityChecker, type GeographicScheduleOptions } from './geographic-tile-scheduler.ts';
import { computeUnifiedTerrainCover } from './unified-terrain-cover.ts';
import type { UnifiedView } from '../../view-morph/src/index.ts';
import { QuantizedMeshSampler } from './quantized-mesh-sampler.ts';
import { TerrainCoverageChanges, TERRAIN_CACHE_LIMIT } from './terrain-coverage-changes.ts';
import { DEFAULT_TERRAIN_ELEVATION_RANGE } from '../../core/src/geo/terrain-elevation-range.ts';
import { EARTH_CIRCUMFERENCE } from '../../core/src/geo/mercator.ts';
import { computePerspectiveTileCover, wrapTileColumn } from '../../core/src/geo/perspective-tile-cover.ts';
import type { TileCoord } from '../../core/src/types/tile.ts';
import type { CameraState } from '../../core/src/types/viewport.ts';

export type TerrainElevationLayer = Layer & TerrainSurfaceSource & {
  /** 量化网格提供者，地理瓦片使用 TMS 行号。 */
  readonly provider: CesiumTerrainProvider;
  /** 地形元数据是否已就绪，供 MapFull 统一判断不同协议地形源的激活时机。 */
  readonly isMetadataReady: boolean;
};

/** 细节到达前保留原有两级祖先，单块最多覆盖 4 × 4 个同级叶块。 */
const PREVIEW_LEVELS = 2;
/** 网络失败从一秒开始指数退避，最多等三十秒。 */
const RETRY_BASE_MS = 1000, RETRY_CAP_MS = 30000;
/** 为同批瓦片错开至多 20% 的退避时间，避免六个请求同时重试。 */
const RETRY_JITTER = 0.2;
/** 元数据失败后的首次重试间隔，毫秒。 */
const METADATA_RETRY_MS = 3000;
/** 仅在细级地理块外侧八分之一接入粗级，相当于标准网格的八个间隔。 */
const DEM_BLEND_SPAN = 1 / 8;
/** 数字键 `y * (2^(z+1)) + x` 保持精确安全整数的最大地理层级（2^25 * 2^26 < 2^53）。 */
const MAX_NUMERIC_TILE_ZOOM = 25;

/** 按层级分桶的数字键瓦片采样索引，保证高频采样热路径零字符串分配并跳过空层级。 */
interface TerrainTileIndex {
  /** 字符串键缓存引用，用于 z > 25 的极端层级回退。 */
  readonly byKey: ReadonlyMap<string, QuantizedMeshSampler>;
  /** 按层级分桶的数字键索引（key = y * (2^(z+1)) + x）。 */
  readonly byZoom: ReadonlyMap<number, ReadonlyMap<number, QuantizedMeshSampler>>;
  /** 当前已缓存的最细层级，空缓存为 -1。 */
  readonly maxLoadedZoom: number;
  /** 当前已缓存的最粗层级，空缓存为 Infinity。 */
  readonly minLoadedZoom: number;
}

/**
 * 零字符串分配按 (z, x, y) 查询已加载的量化网格采样器。
 * @param index 层级分桶索引。
 * @param z 地理 TMS 层级。
 * @param x 规范化列号。
 * @param y TMS 行号。
 * @returns 命中的采样器，缺失时返回 undefined。
 * @example getIndexedSampler(index, 12, 6746, 2942)
 */
function getIndexedSampler(index: TerrainTileIndex, z: number, x: number, y: number): QuantizedMeshSampler | undefined {
  if (z <= MAX_NUMERIC_TILE_ZOOM) {
    const level = index.byZoom.get(z);
    if (!level || level.size === 0) { return undefined; }
    return level.get(y * (2 ** (z + 1)) + x);
  }
  return index.byKey.get(`${z}/${x}/${y}`);
}

/**
 * 判断一次地形请求是否因为视口变化而被主动取消。
 * @param error 异步请求捕获到的异常值。
 * @returns 主动取消时返回 true，网络或解码失败时返回 false。
 * @example isTerrainTileAbortError(new Error('[TERRAIN_TILE_ABORTED]'))
 * @stability internal
 */
function isTerrainTileAbortError(error: unknown): boolean {
  if (error === null || error === undefined) { return false; }
  const candidate = error as { name?: unknown; message?: unknown };
  return candidate.name === 'AbortError'
    || (typeof candidate.message === 'string' && candidate.message.includes('[TERRAIN_TILE_ABORTED]'));
}

/**
 * 邻块尚无同级数据时，沿其可用祖先的真实边界采样。
 * @param index 已加载的地理三角网数字键索引。
 * @param z 细块级别。
 * @param x 相邻地理块的连续列。
 * @param y 相邻地理块的 TMS 行。
 * @param u 投影到共边后的相邻块横坐标，范围 [0, 1]。
 * @param v 投影到共边后的相邻块纵坐标，范围 [0, 1]。
 * @param minZoom 提供者最低有效级别。
 * @returns 相邻粗级在共边处的高度；同级已到达或无粗数据则无需混合。
 * @example neighbourHeight(index, 10, 401, 210, 0, 0.5, 0)
 */
function neighbourHeight(index: TerrainTileIndex, z: number,
  x: number, y: number, u: number, v: number, minZoom: number): number | null {
  const n = 2 ** z;
  if (y < 0 || y >= n) { return null; }
  x = wrapTileColumn(x, n * 2);
  if (getIndexedSampler(index, z, x, y) !== undefined) { return null; }
  // 保留边界属于哪一个半块的信息。直接 floor 共边坐标可能会查回细块自己。
  while (z > minZoom) {
    u = ((x % 2) + u) * 0.5;
    v = ((y % 2) + v) * 0.5;
    x = Math.floor(x / 2); y = Math.floor(y / 2); z--;
    const sample = getIndexedSampler(index, z, x, y)?.sample(u, v);
    if (sample != null) { return sample; }
  }
  return null;
}

/**
 * 仅对相邻 DEM 的精度发生变化的边缘使用平滑过渡。
 * @param distance 瓦片归一化距离。
 * @returns 距离为零时完全跟随粗边，超出带宽时保持原细节。
 * @example edgeWeight(0)
 */
function edgeWeight(distance: number): number {
  const t = Math.max(0, 1 - distance / DEM_BLEND_SPAN);
  return t * t * (3 - 2 * t);
}

/**
 * 细块内点向不同精度的邻边过渡，保留同级相接处的原始起伏。
 * @param index 已就绪的量化网格数字键索引。
 * @param z 当前采样层级。
 * @param x 当前规范化列。
 * @param y 当前 TMS 行。
 * @param u 块内水平位置。
 * @param v 块内垂直位置。
 * @param minZoom 最低可采样级别。
 * @param height 当前最细原始高度，米。
 * @returns 仅用于显示的米制高度。
 * @example surfaceHeight(index, 10, 400, 210, 0.96, 0.4, 0, 600)
 */
function surfaceHeight(index: TerrainTileIndex, z: number, x: number, y: number,
  u: number, v: number, minZoom: number, height: number): number {
  const dx = Math.min(u, 1 - u), dy = Math.min(v, 1 - v);
  if (z <= minZoom || Math.min(dx, dy) >= DEM_BLEND_SPAN) { return height; }
  const horizontal = dx < DEM_BLEND_SPAN
    ? neighbourHeight(index, z, x + (u < 0.5 ? -1 : 1), y, u < 0.5 ? 1 : 0, v, minZoom) : null;
  const vertical = dy < DEM_BLEND_SPAN
    ? neighbourHeight(index, z, x, y + (v < 0.5 ? -1 : 1), u, v < 0.5 ? 1 : 0, minZoom) : null;
  if (horizontal === null && vertical === null) { return height; }
  // 两条边均为粗级时，归一化角区权重，确保叠加后不会超出三者的高度范围。
  const a = horizontal === null ? 0 : edgeWeight(dx);
  const b = vertical === null ? 0 : edgeWeight(dy);
  const wa = a * (1 - b), wb = b * (1 - a), local = (1 - a) * (1 - b);
  const total = wa + wb + local;
  if (total === 0) { return ((horizontal ?? height) + (vertical ?? height)) / 2; }
  return (height * local + (horizontal ?? height) * wa + (vertical ?? height) * wb) / total;
}

/**
 * 求连续显示瓦片在指定级别的主世界数据坐标。地理根层有两列。
 * @param tile 当前瓦片，允许负显示列
 * @param z 祖先级别，默认保留原级别
 * @returns 规范化 TMS 数据坐标
 * @example sourceTile({ z: 4, x: -1, y: 6 }, 3)
 */
function sourceTile(tile: TileCoord, z = tile.z): TileCoord {
  const scale = 2 ** (tile.z - z);
  return { z, x: wrapTileColumn(Math.floor(tile.x / scale), 2 ** (z + 1)), y: Math.floor(tile.y / scale) };
}

/**
 * 统一请求、LRU 及取消所用的源瓦片键。
 * @param tile 已规范化的地理坐标
 * @returns 与提供者相同的 z/x/y 键
 * @example tileKey({ z: 4, x: 26, y: 11 })
 */
function tileKey(tile: TileCoord): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

/**
 * 让首批请求覆盖整个视锥，再按原始 SSE 调度近景预览及细节。
 * @param camera 当前视锥与地形裁剪参数
 * @param provider 已初始化的高程源
 * @param options 主细分的视口、层级和滞回条件
 * @param cache 仍可采样的量化三角网
 * @param view 可选的 ENU 统一视图，与传入相机快照同步
 * @returns 保留显示列的叶块及按数据键去重的优先请求
 * @example const { tiles, jobs } = scheduleElevations(camera, provider, options, cache);
 */
function scheduleElevations(camera: CameraState, provider: CesiumTerrainProvider,
  options: GeographicScheduleOptions, cache: ReadonlyMap<string, QuantizedMeshSampler>, view?: UnifiedView) {
  const sparseParents = new Map<string, TileCoord>();
  const sparse = provider.metadata!.available.length > 0;
  const availability: AvailabilityChecker = {
    isTileAvailable(z, x, y) {
      const available = provider.isTileAvailable(z, x, y);
      // 子块不可用时，其他子块仍能取代父块。保留这条缺失分支的最近可用父级。
      if (!available && sparse && z > options.minZoom) {
        const parent = sourceTile({ z, x, y }, z - 1);
        sparseParents.set(tileKey(parent), parent);
      }
      return available;
    },
  };
  // ENU 视图的矩阵输入为米，旧透视相机的输入为墨卡托像素；两条路径共用请求和采样。
  const tiles = view ? computeUnifiedTerrainCover(camera, view, options, availability)
    : computeGeographicCoveringTiles(camera, availability, options);

  const previews = new Map<string, TileCoord>();
  const details = new Map<string, TileCoord>();
  let needsCoverage = false;
  for (const tile of tiles) {
    const leaf = sourceTile(tile);
    details.set(tileKey(leaf), leaf);
    // 平移或变焦时优先固定缓存中最细的祖先，避免等待新网格时被 LRU 淘汰。
    let cachedZoom = -1;
    for (let z = leaf.z; cache.size && z >= options.minZoom; z--) {
      const ancestor = sourceTile(leaf, z);
      const key = tileKey(ancestor);
      if (cache.has(key)) {
        previews.set(key, ancestor);
        cachedZoom = z;
        break;
      }
    }
    needsCoverage ||= cachedZoom < 0;
    const z = Math.max(options.minZoom, leaf.z - PREVIEW_LEVELS);
    if (cachedZoom >= z) { continue; }
    const preview = sourceTile(leaf, z);
    if (provider.isTileAvailable(z, preview.x, preview.y)) { previews.set(tileKey(preview), preview); }
  }

  const jobs = new Map<string, TileCoord>();
  let foregroundLevel = -1;
  if (view && view.surfaceCurvature === 0 && view.distance > 0 && tiles.length) {
    // A horizon can extend over the whole world. Reserve up to four local
    // TMS tiles around the focus and two slots for the world hemispheres.
    // At this level half a tile spans at least one camera-to-target distance.
    const level = Math.min(options.maxZoom,
      Math.floor(Math.log2(EARTH_CIRCUMFERENCE * view.scale / (4 * view.distance))));
    if (level > options.minZoom) {
      const n = 2 ** level;
      const fx = (camera.center[0] + 180) / 180 * n, fy = (camera.center[1] + 90) / 180 * n;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      // The centre request leads its three closest neighbours.
      for (const y of [y0, y0 + (fy - y0 < 0.5 ? -1 : 1)]) for (const x of [x0, x0 + (fx - x0 < 0.5 ? -1 : 1)]) {
        if (y < 0 || y >= n) continue;
        const local = sourceTile({ x, y, z: level });
        if (!provider.isTileAvailable(level, local.x, y)) continue;
        const key = tileKey(local);
        foregroundLevel = level;
        jobs.set(key, local);
      }
    }
  }
  if (needsCoverage) {
    // 首批用同一个透视视锥和并发上限粗分，避免最近的六个细节祖先占满带宽。
    // 粗分先不裁掉缺失子块，避免未覆盖区域在调度阶段消失。
    const coarse = view ? computeUnifiedTerrainCover(camera, view, options, undefined, MAX_CONCURRENT_REQUESTS - jobs.size)
      : computePerspectiveTileCover(camera, {
        scheme: 'geographic', wrapX: true, minZoom: options.minZoom, maxZoom: options.maxZoom,
        viewportHeight: options.viewportHeight, maxTiles: MAX_CONCURRENT_REQUESTS,
        minElevation: options.minElevation, maxElevation: options.maxElevation,
      });
    for (const tile of coarse) {
      for (let z = tile.z; z >= options.minZoom; z--) {
        const candidate = sourceTile(tile, z);
        if (!provider.isTileAvailable(z, candidate.x, candidate.y)) { continue; }
        jobs.set(tileKey(candidate), candidate);
        break;
      }
    }
  }
  // Map 重复写入保留原有顺序，日期线副本、稀疏分支和预览共用同一个请求。
  for (const group of [sparseParents, previews, details]) {
    for (const [key, tile] of group) { jobs.set(key, tile); }
  }
  // 稀疏分支在最终覆盖中仍须保留父块，普通粗预览只用于等待期间。
  const required = new Set(details.keys());
  for (const key of sparseParents.keys()) { required.add(key); }
  return { tiles, jobs, required, foregroundLevel };
}

/**
 * 创建仅提供三角网高程的图层，实际绘制由统一影像地表负责。
 * @param opts 数据源、层级及地形显示参数
 * @param view 统一视图；省略时沿用 2.5D 墨卡托像素调度
 * @returns 可按经纬度同步采样的图层
 * @example createTerrainElevationLayer({ id: 'dem', source: 'dem', url: '/terrain/' })
 * @stability internal
 */
export function createTerrainElevationLayer(opts: CesiumTerrainLayerOptions, view?: UnifiedView): TerrainElevationLayer {
  const maxConcurrent =
    typeof opts.maxConcurrentRequests === 'number' &&
    Number.isFinite(opts.maxConcurrentRequests) &&
    opts.maxConcurrentRequests >= 1
      ? Math.floor(opts.maxConcurrentRequests)
      : MAX_CONCURRENT_REQUESTS;
  const provider = new CesiumTerrainProvider(opts.url, {
    maxConcurrentRequests: maxConcurrent,
    workers: opts.workers,
  });
  const cache = new Map<string, QuantizedMeshSampler>();
  /** 按层级分桶的数字键索引，与 LRU `cache` 同步增删，消除采样热路径字符串分配。 */
  const byZoom = new Map<number, Map<number, QuantizedMeshSampler>>();
  let maxLoadedZoom = -1;
  let minLoadedZoom = Infinity;
  const liveIndex: TerrainTileIndex = {
    byKey: cache,
    byZoom,
    get maxLoadedZoom() { return maxLoadedZoom; },
    get minLoadedZoom() { return minLoadedZoom; },
  };
  const requests = new Map<string, object>();
  const failures = new Map<string, { count: number; retryAt: number }>();
  let wanted = new Set<string>();
  let pending = new Map<string, TileCoord>();
  let required = new Set<string>();
  let foregroundLevel = -1;
  let missing = 0;
  let previousTiles: readonly TileCoord[] = [];
  // 帧快照会复用矩阵对象。保存实际矩阵值，避免原地变化时命中旧覆盖。
  const previousView = new Float64Array(16), previousVP = new Float64Array(16);
  let coverageKey = '';
  /** 全量变更历史（含夸张/光照），供 CPU 烘焙网格路径判断失效。 */
  const changes = new TerrainCoverageChanges();
  /** 纯原始高程覆盖变更历史（忽略夸张/光照），供 GPU 实时位移管线判断高度缓冲失效。 */
  const geometryChanges = new TerrainCoverageChanges();
  let mounted = false, generation = 0, bytes = 0;
  let elevationRange: readonly [number, number] = DEFAULT_TERRAIN_ELEVATION_RANGE;
  let context: LayerContext | null = null;
  let initPending = false, initRetryAt = 0;
  let repaintPending = false;
  let wakeup: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  const paint = new Map(Object.entries(opts.paint ?? {}));
  const layout = new Map(Object.entries(opts.layout ?? {}));
  let exaggeration = opts.exaggeration ?? 1.5;
  let hillshade = opts.ambient ?? 0.15;
  let lightDirection = opts.lightDirection ?? [-0.5, -0.7, 1] as const;
  let sse = opts.maxScreenSpaceError ?? 4;
  let visible = opts.layout?.visibility !== 'none', opacity = opts.opacity ?? 1;
  let flat = false;
  let suspended = !!view && (!visible || !(opacity > 0));

  /**
   * 同一批异步结果合并为一次刷新，卸载后不再访问原宿主。
   * @returns 无返回值
   * @example requestRender();
   */
  const requestRender = (): void => {
    if (!mounted || suspended || repaintPending) { return; }
    repaintPending = true;
    queueMicrotask(() => {
      repaintPending = false;
      const render = context?.services?.requestRender;
      if (mounted && !suspended && typeof render === 'function') { render(); }
    });
  };

  /**
   * 按需渲染模式下保证退避结束时有一帧推进队列，所有请求共用最早的唤醒点。
   * @param time 计划重试的单调时刻，毫秒。
   * @returns 无返回值。定时器只请求更新，不直接发起网络请求。
   * @example wakeAt(performance.now() + RETRY_BASE_MS)
   */
  const wakeAt = (time: number): void => {
    if (!mounted || time >= due) { return; }
    clearTimeout(wakeup);
    due = time;
    wakeup = setTimeout(() => {
      due = Infinity;
      wakeup = undefined;
      requestRender();
    }, Math.ceil(Math.max(0, time - performance.now())));
  };

  /**
   * 最后一块必需数据到达后取消剩余粗预览，避免无效重试阻塞静止地图的就绪事件。
   * @returns 已缓存的预览仍可采样，直到由正常 LRU 淘汰。
   * @example retirePreviews()
   */
  const retirePreviews = (): void => {
    if (missing !== 0 || pending.size === 0) { return; }
    for (const key of pending.keys()) {
      wanted.delete(key);
      failures.delete(key);
    }
    pending.clear();
    for (const key of provider.retainRequests(wanted)) { requests.delete(key); }
    clearTimeout(wakeup); wakeup = undefined; due = Infinity;
  };

  /**
   * 请求元数据，失败后沿用三秒退避，由后续帧重试。
   * @returns 无返回值
   * @example initialize();
   */
  const initialize = () => {
    if (suspended || provider.ready || initPending) { return; }
    if (performance.now() < initRetryAt) { wakeAt(initRetryAt); return; }
    initPending = true;
    const mount = generation;
    void provider.initialize().then(() => {
      if (!view || generation === mount) requestRender();
    }).catch(() => {
      if (view && generation !== mount) return;
      initRetryAt = performance.now() + METADATA_RETRY_MS;
      wakeAt(initRetryAt);
    }).finally(() => { if (!view || generation === mount) initPending = false; });
  };

  /**
   * 同步向 LRU 缓存与层级数字键索引写入一块采样器，维护已加载层级上下界。
   * @param key 规范化 z/x/y 键。
   * @param z 地理 TMS 层级。
   * @param x 列号。
   * @param y TMS 行号。
   * @param sampler 不可变量化网格采样器。
   * @example putCachedTile('12/6746/2942', 12, 6746, 2942, sampler)
   */
  const putCachedTile = (key: string, z: number, x: number, y: number, sampler: QuantizedMeshSampler): void => {
    const previous = cache.get(key);
    if (previous) { bytes -= previous.byteSize; }
    cache.set(key, sampler);
    bytes += sampler.byteSize;
    if (z <= MAX_NUMERIC_TILE_ZOOM) {
      let level = byZoom.get(z);
      if (!level) { level = new Map(); byZoom.set(z, level); }
      level.set(y * (2 ** (z + 1)) + x, sampler);
    }
    if (z > maxLoadedZoom) { maxLoadedZoom = z; }
    if (z < minLoadedZoom) { minLoadedZoom = z; }
  };

  /**
   * 同步从 LRU 缓存与层级数字键索引移除一块淘汰的采样器，必要时刷新层级上下界。
   * @param key 规范化 z/x/y 键。
   * @param z 地理 TMS 层级。
   * @param x 列号。
   * @param y TMS 行号。
   * @param old 被淘汰的采样器。
   * @example deleteCachedTile('12/6746/2942', 12, 6746, 2942, old)
   */
  const deleteCachedTile = (key: string, z: number, x: number, y: number, old: QuantizedMeshSampler): void => {
    cache.delete(key);
    bytes -= old.byteSize;
    if (z <= MAX_NUMERIC_TILE_ZOOM) {
      const level = byZoom.get(z);
      if (level) {
        level.delete(y * (2 ** (z + 1)) + x);
        if (level.size === 0) { byZoom.delete(z); }
      }
    }
    if (z === maxLoadedZoom || z === minLoadedZoom) {
      let nextMax = -1;
      let nextMin = Infinity;
      for (const loadedZoom of byZoom.keys()) {
        if (loadedZoom > nextMax) { nextMax = loadedZoom; }
        if (loadedZoom < nextMin) { nextMin = loadedZoom; }
      }
      if (cache.size > 0 && nextMax < 0) {
        for (const cachedKey of cache.keys()) {
          const parsedZoom = Number(cachedKey.slice(0, cachedKey.indexOf('/')));
          if (parsedZoom > nextMax) { nextMax = parsedZoom; }
          if (parsedZoom < nextMin) { nextMin = parsedZoom; }
        }
      }
      maxLoadedZoom = nextMax;
      minLoadedZoom = nextMin;
    }
  };

  /**
   * 隐藏时立即取消元数据和瓦片，保留已解码的高程供重新显示时复用。
   * @returns 无返回值。原 2.5D 独立图层仍由其宿主决定何时更新。
   * @example syncVisibility()
   */
  const syncVisibility = (): void => {
    const inactive = flat || !visible || !(opacity > 0);
    if (!view || suspended === inactive) return;
    suspended = inactive;
    changes.invalidateAll();
    geometryChanges.invalidateAll();
    if (!mounted) return;
    if (!suspended) { initialize(); requestRender(); return; }
    // 代次先于 abort 更新，旧请求的拒绝或迟到结果不能加入新队列。
    generation++; provider.abortAll(true); requests.clear();
    initPending = false; initRetryAt = 0;
    clearTimeout(wakeup); wakeup = undefined; due = Infinity;
    wanted.clear(); pending.clear(); required.clear(); foregroundLevel = -1; failures.clear();
    missing = 0; previousTiles = []; coverageKey = '';
  };
  /**
   * Use the same quantized triangle and neighbour sampling for live and captured grids.
   * @param index Immutable numeric-key samplers grouped by geographic TMS zoom.
   * @param lng Longitude in degrees, possibly wrapped.
   * @param lat Latitude in degrees.
   * @param mode Apply common-edge blending on display meshes.
   * @returns Metres before exaggeration, or null outside the loaded region.
   * @example sample(liveIndex, 110, 34, 'surface')
   */
  function sample(index: TerrainTileIndex, lng: number, lat: number,
    mode?: 'surface'): number | null {
    if (!mounted || !layer.visible || layer.opacity <= 0 || !provider.metadata ||
        index.maxLoadedZoom < 0 || !Number.isFinite(lng) || !Number.isFinite(lat)) { return null; }
    // 统一相机、网格边界和鼠标反投影传入的等价经度，避免把下一世界误判为越界。
    if (lng < -180 || lng >= 180) { lng -= 360 * Math.floor((lng + 180) / 360); }
    const bounds = provider.metadata.bounds;
    if (lng < bounds[0] || lng > bounds[2] || lat < bounds[1] || lat > bounds[3]) { return null; }
    const topZoom = Math.min(opts.maxZoom ?? 14, provider.metadata.maxZoom, index.maxLoadedZoom);
    const bottomZoom = Math.max(provider.metadata.minZoom, index.minLoadedZoom);
    // 仅扫描实际存在已加载瓦片的层级，跳过未加载的高层并避免构造字符串键。
    for (let z = topZoom; z >= bottomZoom; z--) {
      const level = z <= MAX_NUMERIC_TILE_ZOOM ? index.byZoom.get(z) : undefined;
      if (z <= MAX_NUMERIC_TILE_ZOOM && (!level || level.size === 0)) { continue; }
      const n = 2 ** z, cols = n * 2;
      const fx = ((lng + 180) / 360) * cols, fy = ((lat + 90) / 180) * n;
      const x = Math.max(0, Math.min(cols - 1, Math.floor(fx)));
      const y = Math.max(0, Math.min(n - 1, Math.floor(fy)));
      const cached = level ? level.get(y * cols + x) : index.byKey.get(`${z}/${x}/${y}`);
      if (cached) {
        const value = cached.sample(fx - x, fy - y);
        if (value !== null) {
          return mode === 'surface'
            ? surfaceHeight(index, z, x, y, fx - x, fy - y, bottomZoom, value)
            : value;
        }
      }
    }
    return null;
  }

  const layer: TerrainElevationLayer = {
    id: opts.id, type: 'cesium-terrain', source: opts.source, projection: 'mercator',
    /** 当前图层是否显示。@returns 可见性。@example layer.visible @stability internal */
    get visible() { return visible; },
    /** 即时取消隐藏图层的请求。@param value 可见性。@example layer.visible = false @stability internal */
    set visible(value) { visible = value; syncVisibility(); },
    /** 读取地形不透明度。@returns [0,1] 的显示权重。@example layer.opacity @stability internal */
    get opacity() { return opacity; },
    /** 权重为零时停用统一地形源。@param value 显示权重。@example layer.opacity = 0 @stability internal */
    set opacity(value) { opacity = value; syncVisibility(); },
    zIndex: 0,
    isTransparent: false, renderOrder: 0, provider,
    get isMetadataReady() { return provider.ready; },
    get isLoaded() { return suspended || (provider.ready && requests.size === 0 && pending.size === 0); },
    get revision() { return changes.revision; },
    get geometryRevision() { return geometryChanges.revision; },
    affectsTileSince(tile, revision) { return changes.affects(tile, revision); },
    affectsGeometrySince(tile, geometryRevision) { return geometryChanges.affects(tile, geometryRevision); },
    get elevationRange() { return elevationRange; },
    get exaggeration() { return exaggeration; },
    get hillshade() { return hillshade; },
    get lightDirection() { return lightDirection; },
    onAdd(ctx) { context = ctx; mounted = true; initialize(); },
    onRemove() {
      mounted = false; generation++; context = null; provider.abortAll(!!view); requests.clear();
      if (view) { initPending = false; initRetryAt = 0; }
      clearTimeout(wakeup); wakeup = undefined; due = Infinity;
      cache.clear(); byZoom.clear(); maxLoadedZoom = -1; minLoadedZoom = Infinity;
      failures.clear(); wanted.clear(); pending.clear();
      required.clear(); foregroundLevel = -1; missing = 0;
      previousTiles = []; coverageKey = ''; bytes = 0;
      changes.invalidateAll(); geometryChanges.invalidateAll();
    },
    onUpdate(_dt, camera) {
      // A fully orthographic frame needs no new heights. Keep cached samples
      // for the next button transition, while releasing pending downloads.
      if (view && flat !== (camera.projectionMatrix[11] === 0)) {
        flat = !flat;
        syncVisibility();
      }
      if (!mounted || suspended) { return; }
      initialize();
      if (!provider.ready) { return; }
      const minZoom = Math.max(opts.minZoom ?? 0, provider.metadata!.minZoom);
      const maxZoom = Math.min(opts.maxZoom ?? 14, provider.metadata!.maxZoom);
      const size = context?.canvasSize;
      const width = size?.[0] ?? 1024, height = size?.[1] ?? 768;
      const minElevation = camera.terrainElevationRange?.[0] ?? elevationRange[0] * exaggeration;
      const maxElevation = camera.terrainElevationRange?.[1] ?? elevationRange[1] * exaggeration;

      // 静止时复用覆盖与队列，仅在相机、裁剪条件或 SSE 变化时重新细分。
      const viewKey = `${camera.center}/${camera.zoom}/${camera.fov}/${camera.targetElevation ?? 0}/${width}/${height}/${minElevation}/${maxElevation}/${minZoom}/${maxZoom}/${sse}/${view?.surfaceCurvature ?? 0}`;
      let changed = coverageKey !== viewKey;
      for (let i = 0; !changed && i < previousView.length; i++) {
        changed = previousView[i] !== camera.viewMatrix[i] || previousVP[i] !== camera.vpMatrix[i];
      }
      if (changed) {
        const { tiles, jobs, required: finalCoverage, foregroundLevel: preview } = scheduleElevations(camera, provider, {
          viewportWidth: width, viewportHeight: height, minZoom, maxZoom, maxScreenSpaceError: sse,
          minElevation, maxElevation, previousTiles, wrapX: true,
        }, cache, view);
        previousTiles = tiles; coverageKey = viewKey;
        previousView.set(camera.viewMatrix); previousVP.set(camera.vpMatrix);
        // 引用保护包含已缓存祖先，实际待请求队列仅保留尚未到达的块。
        wanted = new Set(jobs.keys());
        for (const key of provider.retainRequests(wanted)) { requests.delete(key); }
        pending = jobs;
        required = finalCoverage;
        foregroundLevel = preview;
        missing = 0;
        for (const key of wanted) {
          const cached = cache.get(key);
          if (cached) { cache.delete(key); cache.set(key, cached); pending.delete(key); }
          else if (required.has(key)) { missing++; }
        }
        retirePreviews();
      }
      for (const [key, tile] of pending) {
        if (requests.size >= maxConcurrent) { break; }
        if (requests.has(key)) { continue; }
        const failure = failures.get(key);
        if (failure && failure.retryAt > performance.now()) { wakeAt(failure.retryAt); continue; }
        // 同一实例卸载后可能立即重挂，旧请求的成功或取消都不能污染新一代同名任务。
        const mount = generation;
        const requestToken = {};
        requests.set(key, requestToken);
        void provider.loadTile(tile.z, tile.x, tile.y).then(raw => {
          if (mount !== generation || !wanted.has(key)) { return; }
          const sampler = new QuantizedMeshSampler(raw);
          elevationRange = [Math.min(elevationRange[0], raw.header.minimumHeight), Math.max(elevationRange[1], raw.header.maximumHeight)];
          putCachedTile(key, tile.z, tile.x, tile.y, sampler);
          changes.record(tile.z, tile.x, tile.y, DEM_BLEND_SPAN);
          geometryChanges.record(tile.z, tile.x, tile.y, DEM_BLEND_SPAN);
          failures.delete(key); pending.delete(key);
          if (required.has(key)) { missing--; }
          retirePreviews();
          for (const [oldKey, old] of cache) {
            if (bytes <= 128 * 1024 * 1024 && cache.size <= TERRAIN_CACHE_LIMIT) { break; }
            if (wanted.has(oldKey)) { continue; }
            // 退回祖先也会改变采样结果，离屏网格再次进入视口时必须能发现这次淘汰。
            const [z, x, y] = oldKey.split('/').map(Number);
            deleteCachedTile(oldKey, z, x, y, old);
            changes.record(z, x, y, DEM_BLEND_SPAN);
            geometryChanges.record(z, x, y, DEM_BLEND_SPAN);
          }
        }).catch(error => {
          // 视口切换产生的取消不属于网络故障，不能写入指数退避。
          // 否则 A→B→A 往返时，旧 Promise 会把 A 标成失败，新的 A 请求要等一秒才重入队。
          if (isTerrainTileAbortError(error)) {
            failures.delete(key);
            return;
          }
          if (mount === generation && wanted.has(key)) {
            const count = (failures.get(key)?.count ?? 0) + 1;
            const backoff = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (count - 1));
            const retryAt = performance.now() + backoff * (1 - Math.random() * RETRY_JITTER);
            failures.set(key, { count, retryAt });
            wakeAt(retryAt);
          }
        }).finally(() => {
          if (requests.get(key) === requestToken) { requests.delete(key); }
          // 已取消的旧请求也会释放并发名额，新视口的队列需要继续前进。
          if (wanted.has(key) || pending.size > 0) { requestRender(); }
        });
      }
    },
    encode() { /* Elevations only: the raster surface owns every ground draw call. */ },
    sampleElevation(lng, lat, mode) { return sample(liveIndex, lng, lat, mode); },
    pendingAt(lon, lat) {
      if (!mounted || suspended || !Number.isFinite(lon + lat)) return false;
      const meta = provider.metadata;
      if (!meta) return true;
      lon -= 360 * Math.floor((lon + 180) / 360);
      const [west, south, east, north] = meta.bounds;
      if (lon < west || lon > east || lat < south || lat > north) return false;
      // A world-level ancestor can be effectively level over a close-up.
      // Only wait for the focus itself. A cached child supersedes that preview.
      let outstanding = false;
      // Pending also contains requests in flight. A missing branch with no
      // pending ancestor is a real coverage gap, even if other tiles are busy.
      for (let z = Math.min(opts.maxZoom ?? 14, meta.maxZoom); z >= meta.minZoom; z--) {
        const n = 2 ** z, fx = (lon + 180) / 180 * n, fy = (lat + 90) / 180 * n;
        const x = Math.floor(fx), y = Math.min(n - 1, Math.floor(fy));
        if (getIndexedSampler(liveIndex, z, x, y)?.sample(fx - x, fy - y) != null) return false;
        if (pending.size === 0) continue;
        const key = `${z}/${x}/${y}`;
        if (!pending.has(key)) continue;
        if (z === foregroundLevel && !failures.has(key)) return true;
        outstanding = true;
      }
      return outstanding;
    },
    captureSurface() {
      // QuantizedMeshSampler is immutable. Copy only the bounded per-zoom maps,
      // retaining the original typed arrays until this generation finishes.
      const snapshotByZoom = new Map<number, Map<number, QuantizedMeshSampler>>();
      for (const [z, level] of byZoom) {
        if (level.size > 0) { snapshotByZoom.set(z, new Map(level)); }
      }
      const snapshotIndex: TerrainTileIndex = {
        byKey: new Map(cache),
        byZoom: snapshotByZoom,
        maxLoadedZoom,
        minLoadedZoom,
      };
      const mount = generation;
      return {
        revision: changes.revision,
        geometryRevision: geometryChanges.revision,
        elevationRange, exaggeration, hillshade, lightDirection,
        sampleElevation(lng, lat, mode) {
          return mount === generation ? sample(snapshotIndex, lng, lat, mode) : null;
        },
      };
    },
    setPaintProperty(name, value) {
      paint.set(name, value);
      let changed = false;
      if (typeof value === 'number' && Number.isFinite(value)) {
        if (name === 'terrain-exaggeration' && value >= 0 && value !== exaggeration) {
          exaggeration = value; changes.invalidateAll(); changed = true;
        }
        if (name === 'terrain-ambient') {
          hillshade = Math.max(0, Math.min(1, value));
          changes.invalidateAll(); changed = true;
        }
        if (name === 'terrain-opacity') {
          const opacity = Math.max(0, Math.min(1, value));
          if (!view && (layer.opacity > 0) !== (opacity > 0)) {
            changes.invalidateAll();
            geometryChanges.invalidateAll();
          }
          layer.opacity = opacity; changed = true;
        }
      }
      if (name === 'terrain-light-direction' && Array.isArray(value) && value.length === 3 &&
          value.every(Number.isFinite) && Math.hypot(...value) > 0) {
        lightDirection = [value[0], value[1], value[2]];
        changes.invalidateAll(); changed = true;
      }
      if (changed) { requestRender(); }
    },
    getPaintProperty(name) { return paint.get(name); },
    setLayoutProperty(name, value) {
      layout.set(name, value);
      if (name === 'visibility' && layer.visible !== (value === 'visible')) {
        layer.visible = value === 'visible';
        if (!view) {
          changes.invalidateAll();
          geometryChanges.invalidateAll();
        }
      }
      if (name === 'terrain-max-screen-space-error' && typeof value === 'number' && value > 0 && Number.isFinite(value)) { sse = value; }
    },
    getLayoutProperty(name) { return layout.get(name); },
    setData() {}, getData() { return { cachedTiles: cache.size, cacheBytes: bytes, loadingCount: requests.size, scheduledTiles: wanted.size, providerReady: provider.ready, surfaceOnly: true }; },
    setFeatureState() {}, getFeatureState() { return undefined; },
  };
  return layer;
}
