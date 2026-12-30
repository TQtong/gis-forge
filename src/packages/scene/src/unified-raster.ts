import { Geographic } from '../../core/src/geo/geographic-tiling-scheme.ts';
import { EARTH_CIRCUMFERENCE, MAX_LATITUDE } from '../../core/src/geo/mercator.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';
import { createTileSource, tileUrl, type TileSource } from '../../core/src/geo/tile-source.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { buildDualGrid, type DualGridOptions } from '../../core/src/algorithm/dual-grid.ts';
import { UNIFIED_VERTEX_FLOATS } from '../../core/src/algorithm/unified-geometry.ts';
import type { TileCoord } from '../../core/src/types/index.ts';
import { createErrorRecovery, createRequestScheduler, type RenderResourceServices, type WorkerPool } from '../../runtime/src/index.ts';
import { UnifiedDraw, type UnifiedStyle } from './unified-draw.ts';
import { UnifiedTerrain, type SurfacePatch } from './unified-terrain.ts';
import { UnifiedTerrainRenderer } from './unified-terrain-gpu.ts';
import { unifiedCover } from './unified-planar-cover.ts';
import {
  NORTH_HARMONIC_OFFSET,
  POLAR_HARMONICS_FLOATS,
  SOUTH_HARMONIC_OFFSET,
  fitPolarHarmonics,
  resolvePolarStripRect,
  type PolarBoundaryStrip,
} from './polar-cap-harmonics.ts';

/** Dependencies borrowed from a single map. The layer owns its requests, textures and meshes. */
export interface UnifiedRasterOptions {
  /** Owning map layer, attached only to recoverable imagery failures. */ layerId?: string;
  /** Device bound to the map surface. */ device: GPUDevice;
  /** L1 allocation and transfer services. */ services: RenderResourceServices;
  /** Already initialized shared pool. */ workers: WorkerPool;
  /** Shared geodetic pipeline, or an in-flight compilation promise to overlap with root loading. */
  pipeline: GPURenderPipeline | Promise<GPURenderPipeline>;
  /**
   * Optional WebGPU vertex-displacement terrain pipeline (or lazy compiler factory);
   * when passed as a factory, compilation is deferred until `style.terrain` actually activates.
   */
  terrainPipeline?: GPURenderPipeline | (() => Promise<GPURenderPipeline>);
  /** XYZ, TMS or quadkey template. */ url: string;
  /** Use the two-column geographic root with real poles. */ geographic: boolean;
  /** Flip the URL row only. */ tms: boolean;
  /** Last available source level, 0–29. */ maxzoom: number;
  /**
   * Optional explicit world root level in `[0, maxzoom]` for fast progressive startup.
   * Defaults to `maxzoom <= 2 ? maxzoom : 1` when omitted.
   */
  rootLevel?: number;
  /** Report failed detail requests while retaining coverage. */ report: (cause: unknown) => void;
  /** Request another frame after content changes. */ dirty: () => void;
  /** Current ellipsoid height, in metres, or null outside DEM coverage. */ sample?: (lon: number, lat: number) => number | null;
}

interface Tile extends TileCoord {
  /** XYZ address, before URL-specific TMS conversion. */ key: string;
}

interface Resident {
  /** GPU-owned resources. */ draw: UnifiedDraw;
  /** Retained encoded imagery permits a terrain change without another fetch. */ blob: Blob;
  /** Vertex, texture and compressed byte estimates for LRU. */ bytes: number;
}

/** Limit total concurrent network + decode work across sharded imagery hosts. */
const CONCURRENCY = 16;
/** HTTP/2-friendly per-host concurrency ceiling for imagery servers (Bing, Mapbox, ArcGIS, localhost). */
const MAX_PER_HOST = 12;
/** Polite per-host ceiling for OpenStreetMap public tile servers per OSM tile usage policy. */
const OSM_MAX_PER_HOST = 6;
/** 32 base tiles + at most 64 visible detail draws, leaving room for overlays. */
const DETAIL_LIMIT = 64;
/** Unpinned tile memory must fit this share of the 512 MiB map budget. */
const CACHE_BYTES = 96 * 1024 * 1024;
/** Retry a failed detail group after RequestScheduler's own jittered backoff. */
const RETRY_MS = 30_000;
/** Bounded LRU of permanently unavailable detail tile keys (e.g. Bing `&n=z` HTTP 404 / empty tiles). */
const MISSING_TILE_LIMIT = 4096;
/** Bounded LRU of lightweight flat dual-grid fallback patches for non-overlapping 2.5D/3D progressive rendering. */
const FALLBACK_PATCH_LIMIT = 96;
/** Maximum grid subdivisions for a flat progressive fallback patch (z >= 6 uses 4×4 = 7.6 KiB, < 1 mm chord error). */
const FALLBACK_MAX_SEGMENTS = 16;
/** Minimum zoom gap between desired leaf and nearest cached ancestor classified as a severe resolution deficit. */
const SEVERE_DEFICIT_GAP = 3;
/** Minimum zoom gap triggering an immediate midpoint stepping-stone even when only 1–2 holes exist. */
const EXTREME_DEFICIT_GAP = 5;
/** Minimum count of severe-deficit leaves before preloading shared regional stepping-stone ancestors. */
const STEPPING_STONE_MIN_HOLES = 3;
/** Maximum stepping-stone ancestors queued per pump so focal detail downloads are never starved. */
const STEPPING_STONE_LIMIT = 3;
/** Maximum child depth reused on zoom-out in non-terrain perspective mode (partial & full quadrant preservation). */
const DESCENDANT_REUSE_DEPTH = 3;
/** Maximum child depth reused on 2D zoom-out while an uncached coarser parent downloads. */
const PLANAR_DESCENDANT_REUSE_DEPTH = 2;
/** Upper bound on expanded disjoint leaves in perspective progressive rendering to cap per-frame draw calls. */
const PERSPECTIVE_LEAF_CAP = 128;
/** Maximum child depth held as relief meshes on zoom-out while an uncached coarser parent downloads. */
const RELIEF_CHILD_HOLD_DEPTH = 2;
/** Minimum ancestor zoom gap before holding cached child relief meshes on zoom-out (Cesium canRenderWithoutLosingDetail). */
const RELIEF_HOLD_MIN_GAP = 1;
/** Upper bound on total relief meshes while temporarily holding cached child tiles on zoom-out. */
const RELIEF_HOLD_LEAF_CAP = 120;
/**
 * Upper bound on disjoint flat complement tiles drawn around stale relief patches during a rapid
 * zoom-out, tilt, or fast pan. When stale patches still cover the active focus, excess distant
 * complement leaves are capped without discarding live 3D relief; when the focus leaves the stale
 * footprint (e.g. distant teleport) or zoom diverges beyond `TERRAIN_COMPLEMENT_MAX_ZOOM_GAP`,
 * rendering falls back to full-viewport progressive imagery until the next terrain generation publishes.
 */
const TERRAIN_COMPLEMENT_LIMIT = 48;
/** Maximum finest-level zoom divergence between stale relief patches and current cover before using full-viewport fallback. */
const TERRAIN_COMPLEMENT_MAX_ZOOM_GAP = 3;
/** Cap extra retained in-flight ancestor/child tiles during rapid zoom or tilt oscillation so fresh requests still run. */
const RETAINED_INFLIGHT_LIMIT = 6;
/** Regional base pyramid levels above root protected during Pass 1 LRU eviction so zoom-out never drops to z=1. */
const PYRAMID_PROTECT_SPAN = 4;
/** Shared empty height array marking flat progressive fallback patches so UnifiedDraw keeps them at elevation 0. */
const EMPTY_HEIGHTS = new Float32Array(0);
/** Fallback WebGPU VERTEX buffer usage flag (`GPUBufferUsage.VERTEX === 0x20`) when running under minimal unit stubs. */
const FALLBACK_VERTEX_USAGE = 0x20;
/** D3D 光栅边界用 8 位亚像素。边界落在样本中心时，采样点属于右侧或下侧。 */
const SUBPIXEL_SCALE = 256;
/** 桥接可见性采样网格划分段数（5×5 覆盖中心、四角、四边与象限）。 */
const BRIDGE_GRID_STEPS = 4;
/** 命中天空或地球边缘外侧时沿中心射线二分的迭代次数（约 1/256 视口精度）。 */
const BRIDGE_BISECT_STEPS = 8;
/** 墨卡托极区边界内缩量（度），确保 ±85.051° 极缘落入合法首尾行而非越界。 */
const MERCATOR_POLE_EPSILON = 1e-6;
/** 无地形平坦影像单瓦片最大网格分段数：将 z=0/z=1 根瓦片顶点数限制在 64²（WGS84 弦高 < 0.1 px），大幅降低冷启动上传耗时与显存占用。 */
const MAX_FLAT_SEGMENTS = 64;
/** Worker task IDs must remain unique even across layers sharing a pool. */
let nextJob = 0;

/**
 * Make a cache key from an XYZ address.
 * @param z Source zoom.
 * @param x Wrapped column.
 * @param y North-origin row.
 * @returns Source-local tile.
 * @example tile(2, 4, 1)
 */
function tile(z: number, x: number, y: number): Tile {
  return { z, x, y, key: z + '/' + x + '/' + y };
}

/**
 * 按光栅化的亚像素精度应用左上填充规则，避免小数 DPR 时裁剪与相邻三角形差一个像素。
 * @param edge 连续物理像素边界。
 * @returns 第一个被右侧或下侧矩形覆盖的像素索引。
 * @example rasterEdge(749.5003) // 749
 */
function rasterEdge(edge: number): number {
  return Math.ceil(Math.round(edge * SUBPIXEL_SCALE) / SUBPIXEL_SCALE - 0.5);
}

/**
 * 判断细节瓦片失败是否代表数据源在该级别无瓦片（如 Bing `&n=z` 返回 HTTP 404/204/410 或 0 字节空响应）。
 * @param cause 下载或解码阶段捕获的异常。
 * @returns 确认为确定性缺失瓦片时返回 `true`。
 * @example isMissingTileError(err)
 */
function isMissingTileError(cause: unknown): boolean {
  if (!(cause instanceof GeoForgeError)) return false;
  if (cause.context?.missing === true) return true;
  const status = cause.context?.status;
  if (status === 404 || status === 410 || status === 204) return true;
  if (cause.cause instanceof GeoForgeError) {
    const inner = cause.cause.context?.status;
    if (inner === 404 || inner === 410 || inner === 204) return true;
  }
  return false;
}

/**
 * 判断在途下载瓦片 `candidate` 是否是目标叶瓦片 `target` 的祖先或直接 1 级子节点。
 * 中键上下微调倾角时保留此类在途请求，可彻底避免同一 quadkey 被反复中止重发。
 * @param candidate 正在下载中的瓦片。
 * @param target 新一帧期望渲染的叶瓦片。
 * @returns 属于祖先或 1 级子块关系时返回 `true`。
 * @example isAncestorOrNearChild(tile(15, 100, 50), tile(16, 201, 100)) // true
 */
function isAncestorOrNearChild(candidate: Tile, target: Tile): boolean {
  if (candidate.z < target.z) {
    const span = 2 ** (target.z - candidate.z);
    return Math.floor(target.x / span) === candidate.x && Math.floor(target.y / span) === candidate.y;
  }
  if (candidate.z === target.z + 1) {
    return Math.floor(candidate.x / 2) === target.x && Math.floor(candidate.y / 2) === target.y;
  }
  return false;
}

/**
 * 从规范缓存键 `z/x/y` 快速解析缩放级别，用于分级 LRU 淘汰优先释放深层叶瓦片。
 * @param key 规范瓦片键（`z/x/y`）。
 * @returns 缩放级别整数；无法解析时返回 `Infinity` 以便安全淘汰。
 * @example parseTileZoom('5/25/12') // 5
 */
function parseTileZoom(key: string): number {
  const slash = key.indexOf('/');
  if (slash <= 0) return Infinity;
  const z = Number(key.slice(0, slash));
  return Number.isFinite(z) ? z : Infinity;
}

/**
 * 根据影像 URL 模板解析合理的网络并发与每主机并发上限：
 * - OpenStreetMap 公共瓦片服务遵循社区礼貌上限（6）；
 * - 常规 HTTP/2 影像主机（如 Bing Aerial、Cesium ion、自建/本地服务）放宽至 12，消除单主机串行波次；
 * - 单主机模板将 `maxActive` 与 `maxPerHost` 对齐，避免 Worker 网格任务先于限流网络请求空转与冷拉线程。
 * @param url 影像 URL 模板。
 * @returns 调度器并发配置及活动槽上限。
 * @example resolveSourceConcurrency('https://ecn.t0.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&n=z')
 */
function resolveSourceConcurrency(url: string): {
  readonly maxConcurrent: number;
  readonly maxPerHost: number;
  readonly maxActive: number;
} {
  const sharded = url.includes('{s}');
  let host = '';
  try {
    host = new URL(url.replace(/\{[^}]+\}/g, '0'), 'http://localhost').hostname.toLowerCase();
  } catch {
    host = '';
  }
  const isOsm = host === 'tile.openstreetmap.org' || host.endsWith('.tile.openstreetmap.org');
  const maxPerHost = isOsm ? OSM_MAX_PER_HOST : MAX_PER_HOST;
  const maxConcurrent = sharded ? CONCURRENCY : maxPerHost;
  return { maxConcurrent, maxPerHost, maxActive: maxConcurrent };
}

/** Single disjoint draw item resolved by the perspective quadtree progressive planner. */
type PerspectiveDrawItem =
  | { readonly kind: 'resident'; readonly tile: Tile }
  | { readonly kind: 'fallback'; readonly tile: Tile; readonly ancestor: Tile };

/**
 * Whole-world fallback plus viewport-resolution imagery. Geometry is cached independently
 * of the current projection, so an animated bend never reuploads a loaded mesh.
 */
export class UnifiedRaster {
  private readonly options: UnifiedRasterOptions;
  private readonly source: TileSource;
  private readonly requests: ReturnType<typeof createRequestScheduler>;
  /** Effective upper bound on simultaneous `load()` jobs aligned with per-host network capacity. */
  private readonly maxActive: number;
  private readonly roots: Tile[] = [];
  private readonly cache = new Map<string, Resident>();
  private readonly active = new Map<string, AbortController>();
  /** Tile coordinates mirroring `active` so tilt oscillation and rapid zoom can retain in-flight ancestors/children. */
  private readonly activeTiles = new Map<string, Tile>();
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
  /** Bounded LRU of permanently unavailable detail tile keys so 404/&n=z leaves fall back to parents immediately. */
  private readonly missing = new Set<string>();
  /** Cached lightweight flat dual-grid patches for non-overlapping perspective fallback leaves. */
  private readonly fallbackPatches = new Map<string, SurfacePatch>();
  /** Cached tile keys referenced by the latest progressive 2D or 2.5D/3D draw, protected from LRU eviction. */
  private readonly frameResident = new Set<string>();
  /** Exact canonical keys of tiles intersecting the active 2D planar viewport (excluding offscreen prefetch border). */
  private readonly planarVisibleKeys = new Set<string>();
  /** Promoted fallback ancestor keys currently needed by missing visible 2D leaves so completion wakes rendering. */
  private readonly visiblePromotedKeys = new Set<string>();
  private readonly pinned = new Set<string>();
  private readonly previous = new Float64Array(12).fill(NaN);
  /** Whether the latest view update is a perspective (2.5D/3D) frame using progressive quadtree rendering. */
  private perspectiveMode = false;
  private bytes = 0;
  private generation?: AbortController;
  private startup?: Promise<void>;
  private ready = false;
  private caps = false;
  private drawn = 0;
  private disposed = false;
  private desired: Tile[] = [];
  /** Visible-first, center-out download order derived from `desired` without disturbing canonical draw order. */
  private downloadOrder: Tile[] = [];
  private visible: Tile[] = [];
  /** 曾展示过平面或有效地形地表时允许在首代地形就绪前用双网格底图无缝桥接，冷启动仍保持原子等待。 */
  private flatBridge = false;
  /** 最近一次完整无缺口的精细 2D 瓦片快照，用于 2D→2.5D/3D 初期保真过渡，不与祖先混画。 */
  private bridgeTiles: Tile[] = [];
  private relief?: UnifiedTerrain;
  private terrainRenderer?: UnifiedTerrainRenderer;
  /** Resolved GPU terrain displacement pipeline (eagerly supplied or lazily compiled on first terrain activation). */
  private resolvedTerrainPipeline?: GPURenderPipeline;
  /** In-flight lazy terrain shader compilation guard so concurrent frames trigger compilation at most once. */
  private terrainPipelinePending?: Promise<void>;
  /** Set when lazy terrain pipeline compilation fails so subsequent frames fall back cleanly to CPU relief. */
  private terrainPipelineFailed = false;
  private meshTiles: Tile[] = [];
  /** Memoized inputs & output for `resolveReliefComplement` so steady frames pay O(1) cost. */
  private complementPatchesRef?: readonly SurfacePatch[];
  private complementMeshRef?: readonly Tile[];
  private complementFocusKey?: string;
  private complementCache: Tile[] | null = [];
  /** Coarser relief parents currently held as cached child meshes until their own imagery arrives. */
  private readonly heldReliefParents = new Set<string>();
  private readonly draped = new Set<string>();
  private bound?: readonly SurfacePatch[];
  /** Highest bound photograph and requested level in the current mesh generation. */
  private bestPhoto = -1;
  private bestTarget = -1;
  /** Current focal mesh, independent of the last complete coverage. */
  private focus?: Tile;
  /** Scratch longitude and latitude for checking the ground immediately in front of the camera. */
  private readonly nearPoint: [number, number] = [0, 0];
  /** Packed degree-2 North & South polar harmonic coefficients fitted once from Web Mercator root tiles. */
  private readonly polarHarmonics = new Float32Array(POLAR_HARMONICS_FLOATS);
  /** Abort controller cancelling any in-flight GPU polar strip readback on rebuild or destroy. */
  private polarReadback?: AbortController;

  /**
   * Choose a small complete world matrix. Bounded sources such as Natural Earth
   * can stay entirely resident, even while looking straight at a pole.
   * @param options Map resource owners and source description.
   * @example new UnifiedRaster(options)
   * @stability internal
   */
  constructor(options: UnifiedRasterOptions) {
    if (!options || !Number.isInteger(options.maxzoom) || options.maxzoom < 0 || options.maxzoom > 29 ||
      (options.rootLevel !== undefined &&
        (!Number.isInteger(options.rootLevel) || options.rootLevel < 0 || options.rootLevel > options.maxzoom)) ||
      !options.url?.trim() || (!options.url.includes('{quadkey}') &&
        !(options.url.includes('{z}') && options.url.includes('{x}') && /\{-?y\}/.test(options.url)))) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid unified raster source.');
    }
    this.options = options;
    const concurrency = resolveSourceConcurrency(options.url);
    this.maxActive = concurrency.maxActive;
    this.requests = createRequestScheduler(
      { maxConcurrent: concurrency.maxConcurrent, maxPerHost: concurrency.maxPerHost },
      createErrorRecovery(),
    );
    if (options.terrainPipeline && typeof options.terrainPipeline !== 'function') {
      this.resolvedTerrainPipeline = options.terrainPipeline;
    }
    const scheme = options.geographic ? Geographic : WebMercator;
    this.source = createTileSource({ scheme, urlTemplate: options.url, tmsFlipY: options.tms, maxZoom: options.maxzoom });
    const level = options.rootLevel ?? (options.maxzoom <= 2 ? options.maxzoom : 1);
    for (let y = 0; y < scheme.numY(level); y++) {
      for (let x = 0; x < scheme.numX(level); x++) this.roots.push(tile(level, x, y));
    }
  }

  /**
   * Restrict the fallback to the portion absent from Web Mercator. The
   * complete matrix stays resident for a same-frame return to local imagery.
   * @param enabled Use just the geographic caps.
   * @example raster.setPolarOnly(true)
   * @stability internal
   */
  setPolarOnly(enabled: boolean): void {
    if (enabled && !this.options.geographic) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Polar coverage requires geographic imagery.');
    }
    if (this.caps === enabled || this.disposed) return;
    this.caps = enabled;
    this.options.dirty();
  }

  /** Number of actually encoded tiles in the most recent draw.
   * @returns Draw count. @example raster.visibleTiles @stability internal
   */
  get visibleTiles(): number { return this.drawn; }

  /** CPU image and mesh/texture payload in the imagery cache.
   * @returns Estimated bytes. @example raster.cacheBytes @stability internal
   */
  get cacheBytes(): number { return this.bytes; }

  /** Inspect outstanding requests, including detail retries.
   * @returns Outstanding tile count. @example raster.pendingTiles @stability internal
   */
  get pendingTiles(): number { return this.active.size + this.retries.size; }

  /** Check progress of the current detail group.
   * @returns Number of requested tiles awaiting retry.
   * @example raster.failedTiles @stability internal
   */
  get failedTiles(): number { return this.retries.size; }

  /** Level of the active imagery grid, including progressive 2D/3D loads and locally filled gaps.
   * @returns XYZ level, or null if the layer has not loaded yet.
   * @example raster.imageryLevel @stability internal
   */
  get imageryLevel(): number | null {
    if (this.desired.length) {
      let best = -1;
      for (const coord of this.desired) {
        if (!this.perspectiveMode && this.planarVisibleKeys.size > 0 && !this.planarVisibleKeys.has(coord.key)) {
          continue;
        }
        const z = this.nearestCachedLevel(coord);
        if (z > best) best = z;
      }
      if (best >= 0) return best;
    }
    return this.visible[0]?.z ?? null;
  }

  /**
   * Await complete fallback imagery before allowing a map load event.
   * @returns Same promise for simultaneous callers. Failures leave the source retryable.
   * @example await raster.initialize()
   * @stability internal
   */
  initialize(): Promise<void> {
    if (this.disposed) return Promise.reject(new DOMException('Raster removed.', 'AbortError'));
    return this.startup ??= this.rebuild().catch(cause => { this.startup = undefined; throw cause; });
  }

  /**
   * Refresh a changed elevation sampler after initialization. Supersession aborts
   * the previous generation and keeps the most recent complete generation visible.
   * @returns Resolves when all visible and fallback resources have been swapped.
   * @example await raster.invalidateTerrain()
   * @stability internal
   */
  async invalidateTerrain(): Promise<void> {
    await this.initialize();
    if (this.options.sample) await this.rebuild();
  }

  /**
   * Sample WGS84 coordinates at the exact grid nodes consumed by the worker.
   * @param coord Source tile, in XYZ order.
   * @returns Grid job with optional transferable elevations.
   * @example this.grid(tile(2, 5, 1))
   */
  private grid(coord: Tile): DualGridOptions {
    const { z, x, y } = coord;
    const { sample, geographic } = this.options;
    const extendPoles = !geographic;
    // Hold angular error constant over detail levels while capping flat z=0/z=1 roots
    // at 64 segments so cold startup transfers ~3.9 MiB instead of 15+ MiB of vertices.
    const rawSegments = (geographic ? 128 : 192) / 2 ** z;
    const segments = Math.max(sample ? 16 : 4, sample ? rawSegments : Math.min(MAX_FLAT_SEGMENTS, rawSegments));
    const options: DualGridOptions = { x, y, z, geographic, segments, extendPoles };
    if (!sample) return options;
    const heights = new Float32Array((segments + 1) ** 2);
    const scheme = this.source.scheme;
    for (let row = 0; row <= segments; row++) {
      const lat = scheme.yLat(y + row / segments, z);
      for (let col = 0; col <= segments; col++) {
        const lon = scheme.xLng(x + col / segments, z);
        // Both polar fans and the antimeridian must sample a single height per shared vertex.
        const canonical = Math.abs(lat) === 90 ? 0 : lon === 180 ? -180 : lon;
        heights[row * (segments + 1) + col] = sample(canonical, lat) ?? 0;
      }
    }
    const northPoleHeight = extendPoles && y === 0 ? (sample(0, 90) ?? 0) : undefined;
    const southPoleHeight = extendPoles && y === scheme.numY(z) - 1 ? (sample(0, -90) ?? 0) : undefined;
    return { ...options, heights, northPoleHeight, southPoleHeight };
  }

  /**
   * Load one bitmap and worker grid in parallel (also overlapping with any pending surface
   * pipeline compilation). Ownership passes to the receiving cache only if the caller is
   * still current; ImageBitmap is guaranteed to be closed in all exit paths.
   * @param coord Canonical tile address.
   * @param controller Cancel requests, queued work and stale uploads.
   * @param cached Existing image bytes when refreshing only elevations.
   * @param priority Request scheduler priority tier (`high` for visible/root tiles, `prefetch` for offscreen border).
   * @returns New resident tile.
   * @example await this.load(coord, controller)
   */
  private async load(
    coord: Tile,
    controller: AbortController,
    cached?: Blob,
    priority?: 'high' | 'normal' | 'prefetch',
  ): Promise<Resident> {
    const { device, workers, pipeline, services } = this.options;
    const id = 'unified-raster-' + ++nextJob;
    const { signal } = controller;
    signal.throwIfAborted();
    const requestPriority = priority ?? (this.ready ? 'normal' : 'high');
    const workerPriority = requestPriority === 'prefetch' ? 0 : this.ready ? 2 : 5;

    // 为网络解码与 Worker 网格分支建立独立子 AbortController，任一分支失败时立即取消对侧任务。
    // 使用独占哨兵区分“同瓦片对侧分支触发的连带取消”与外部取消，避免把真正的 Worker/管线异常误报成 TILE_LOAD_FAILED。
    const imageController = new AbortController();
    const gridController = new AbortController();
    const siblingAbort = new DOMException('Aborted by sibling tile stage failure.', 'AbortError');
    const forwardAbort = (): void => {
      imageController.abort(signal.reason);
      gridController.abort(signal.reason);
    };
    signal.addEventListener('abort', forwardAbort, { once: true });

    const options = this.grid(coord);
    let decodedBitmap: ImageBitmap | undefined;

    // 分支 1：下载影像（或复用缓存 Blob）并解码为 ImageBitmap；失败时立即中止同瓦片网格任务。
    const imagePromise = (async (): Promise<{ blob: Blob; bitmap: ImageBitmap }> => {
      const blob = cached ?? await this.requests.schedule<Blob>({
        id, priority: requestPriority, url: tileUrl(this.source, coord.z, coord.x, coord.y),
        responseType: 'blob', abortController: imageController,
      }).catch((cause: unknown) => {
        signal.throwIfAborted();
        // 若是 Worker 或管线分支先行失败触发的连带中止，直接抛出哨兵，严禁包装成 TILE_LOAD_FAILED 掩盖根因。
        if (imageController.signal.aborted) {
          throw siblingAbort;
        }
        gridController.abort(siblingAbort);
        const status = cause instanceof GeoForgeError && typeof cause.context?.status === 'number'
          ? cause.context.status
          : undefined;
        const missing = coord.z > this.roots[0].z && (status === 404 || status === 410 || status === 204);
        throw new GeoForgeError(
          GeoForgeErrorCode.TILE_LOAD_FAILED,
          missing ? 'Raster tile not available at this zoom level.' : 'Raster image request failed.',
          {
            layerId: this.options.layerId,
            key: coord.key,
            ...(status !== undefined ? { status } : {}),
            ...(missing ? { missing: true } : {}),
          },
          cause instanceof Error ? cause : undefined,
        );
      });
      signal.throwIfAborted();
      if (imageController.signal.aborted) {
        throw siblingAbort;
      }
      // Bing `&n=z` or sparse pyramids may reply HTTP 200/204 with a 0-byte body when a high-zoom tile does not exist.
      // Classify empty non-root detail blobs as missing so the scheduler immediately falls back to the parent zoom.
      if (!cached && coord.z > this.roots[0].z && blob.size === 0) {
        gridController.abort(siblingAbort);
        throw new GeoForgeError(
          GeoForgeErrorCode.TILE_LOAD_FAILED,
          'Raster tile returned an empty payload at this zoom level.',
          { layerId: this.options.layerId, key: coord.key, missing: true },
        );
      }
      // Keep decoding errors separate from worker and GPU failures. Only the
      // network and image decoder can be recovered by changing the basemap.
      const bitmap = await createImageBitmap(blob).catch((cause: unknown) => {
        signal.throwIfAborted();
        if (imageController.signal.aborted) {
          throw siblingAbort;
        }
        gridController.abort(siblingAbort);
        throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED, 'Raster image decoding failed.',
          { layerId: this.options.layerId, key: coord.key, stage: 'decode' }, cause instanceof Error ? cause : undefined);
      });
      decodedBitmap = bitmap;
      return { blob, bitmap };
    })();

    // 分支 2：并行在 Worker 中生成双投影网格顶点（无需等待影像字节到达）。
    const gridPromise = workers.submit<{ operation: 'dual-grid'; options: DualGridOptions }, Float32Array>({
      id, type: 'custom', priority: workerPriority, input: { operation: 'dual-grid', options },
      abortSignal: gridController.signal, transferables: options.heights ? [options.heights.buffer] : undefined,
    }).catch((cause: unknown) => {
      signal.throwIfAborted();
      if (gridController.signal.aborted) {
        throw siblingAbort;
      }
      imageController.abort(siblingAbort);
      throw cause;
    });

    // 分支 3：若上层传入尚未编译完成的渲染管线 Promise，与瓦片网络和网格构建完全重叠等待；
    // 管线编译失败时立即中止影像与网格任务，避免故障上报被 30s 网络超时拖延。
    const pipelinePromise = Promise.resolve(pipeline).catch((cause: unknown) => {
      if (!signal.aborted) {
        imageController.abort(siblingAbort);
        gridController.abort(siblingAbort);
      }
      throw cause;
    });

    const [imageOutcome, gridOutcome, pipelineOutcome] = await Promise.allSettled([
      imagePromise,
      gridPromise,
      pipelinePromise,
    ]);
    try {
      signal.throwIfAborted();
      const rejections = [pipelineOutcome, gridOutcome, imageOutcome]
        .filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
        .map((outcome) => outcome.reason);
      if (rejections.length > 0) {
        // 优先抛出真正触发失败的根因异常，剔除连带产生的 siblingAbort。
        const rootCause = rejections.find((reason) => reason !== siblingAbort) ?? rejections[0];
        throw rootCause;
      }
      const { blob, bitmap } = (imageOutcome as PromiseFulfilledResult<{ blob: Blob; bitmap: ImageBitmap }>).value;
      const result = (gridOutcome as PromiseFulfilledResult<{ output: Float32Array }>).value;
      const resolvedPipeline = (pipelineOutcome as PromiseFulfilledResult<GPURenderPipeline>).value;
      const bytes = result.output.byteLength + bitmap.width * bitmap.height * 4 + blob.size;
      const columns = this.source.scheme.numX(coord.z);
      const draw = new UnifiedDraw(device, services, result.output, [resolvedPipeline], bitmap, 0, coord.x, columns);
      return { draw, bytes, blob };
    } finally {
      signal.removeEventListener('abort', forwardAbort);
      decodedBitmap?.close();
    }
  }

  /**
   * Stage all base meshes and the active high-resolution set, never mixing DEM generations.
   * @returns Completion of the atomic cache change.
   * @example await this.rebuild()
   */
  private async rebuild(): Promise<void> {
    if (this.disposed) throw new DOMException('Raster removed.', 'AbortError');
    this.generation?.abort();
    this.cancelDetails();
    const controller = new AbortController();
    this.generation = controller;
    const visible = this.visible.length ? this.visible : this.roots;
    const work = visible === this.roots ? this.roots : this.roots.concat(visible);
    const staged = new Map<string, Resident>();
    let index = 0;
    const laneControllers: AbortController[] = [];
    const forwardRebuildAbort = (): void => {
      for (const laneController of laneControllers) laneController.abort(controller.signal.reason);
    };
    // 单一监听扇出到各并发槽，避免多并发槽共享同一 AbortSignal 时触发 EventTarget 监听上限告警。
    controller.signal.addEventListener('abort', forwardRebuildAbort, { once: true });
    const lane = async (): Promise<void> => {
      const laneController = new AbortController();
      laneControllers.push(laneController);
      if (controller.signal.aborted) laneController.abort(controller.signal.reason);
      while (index < work.length) {
        const coord = work[index++];
        const result = await this.load(coord, laneController, this.cache.get(coord.key)?.blob);
        if (controller.signal.aborted) { result.draw.destroy(); controller.signal.throwIfAborted(); }
        staged.set(coord.key, result);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.maxActive, work.length) }, lane));
      controller.signal.throwIfAborted();
      for (const entry of this.cache.values()) entry.draw.destroy();
      this.cache.clear();
      this.clearFallbackPatches();
      this.missing.clear();
      this.frameResident.clear();
      this.planarVisibleKeys.clear();
      this.visiblePromotedKeys.clear();
      this.heldReliefParents.clear();
      this.complementPatchesRef = undefined;
      this.complementMeshRef = undefined;
      this.complementFocusKey = undefined;
      this.complementCache = [];
      this.draped.clear();
      this.bound = undefined;
      this.bytes = 0;
      for (const [key, entry] of staged) {
        this.cache.set(key, entry);
        this.bytes += entry.bytes;
      }
      staged.clear();
      this.flatBridge = false;
      this.bridgeTiles = [];
      this.visible = visible;
      this.desired = visible;
      this.downloadOrder = visible;
      this.ready = true;
      if (!this.options.geographic) this.refreshPolarHarmonics();
    } catch (cause) {
      controller.abort();
      for (const entry of staged.values()) entry.draw.destroy();
      throw cause;
    } finally {
      controller.signal.removeEventListener('abort', forwardRebuildAbort);
      if (this.generation === controller) {
        this.generation = undefined;
        this.previous.fill(NaN);
        if (this.ready && !this.disposed) this.options.dirty();
      }
    }
  }

  /**
   * Read back a 4-row interior RGBA8 boundary strip from each Web Mercator root tile along
   * `±85.0511°` via `GPUUploader.readbackTexture` and fit smooth degree-2 harmonic fields
   * for the North and South polar caps. Runs asynchronously once per root rebuild without
   * blocking startup or touching Canvas 2D; failures degrade gracefully to direct edge fill.
   * @example this.refreshPolarHarmonics()
   */
  private refreshPolarHarmonics(): void {
    this.polarReadback?.abort();
    const readback = this.options.services?.uploader?.readbackTexture;
    if (typeof readback !== 'function' || !this.roots.length) return;
    const controller = new AbortController();
    this.polarReadback = controller;
    const { signal } = controller;
    const level = this.roots[0].z;
    const columns = this.source.scheme.numX(level);
    const maxY = this.source.scheme.numY(level) - 1;

    const collectPole = async (pole: 'north' | 'south'): Promise<PolarBoundaryStrip[]> => {
      const targetY = pole === 'north' ? 0 : maxY;
      const strips: PolarBoundaryStrip[] = [];
      for (const coord of this.roots) {
        if (coord.y !== targetY) continue;
        const texture = this.cache.get(coord.key)?.draw.imageryTexture;
        if (!texture || texture.width < 1 || texture.height < 1) continue;
        const rect = resolvePolarStripRect(texture.height, pole);
        const buffer = await readback(texture, 0, rect.y, texture.width, rect.height, signal);
        if (signal.aborted || this.disposed) return [];
        strips.push({
          tileX: coord.x,
          columns,
          width: texture.width,
          height: rect.height,
          rgba: new Uint8Array(buffer),
        });
      }
      return strips;
    };

    void (async () => {
      try {
        const [northStrips, southStrips] = await Promise.all([
          collectPole('north'),
          collectPole('south'),
        ]);
        if (signal.aborted || this.disposed || this.polarReadback !== controller) return;
        const hasNorth = fitPolarHarmonics(this.polarHarmonics, NORTH_HARMONIC_OFFSET, northStrips);
        const hasSouth = fitPolarHarmonics(this.polarHarmonics, SOUTH_HARMONIC_OFFSET, southStrips);
        if (hasNorth || hasSouth) this.options.dirty();
      } catch {
        // Fallback cleanly to edge-clamped polar caps when readback is unavailable or cancelled.
      } finally {
        if (this.polarReadback === controller) this.polarReadback = undefined;
      }
    })();
  }

  /**
   * Select a uniform-resolution patch with a whole-tile border. At a silhouette or
   * during a wide-angle bend the fallback is a complete matrix, not a clipped box.
   * @param lon Map anchor, degrees.
   * @param lat Map anchor, degrees.
   * @param zoom Continuous map zoom.
   * @param style Per-frame metric camera.
   * @param limit Highest level to consider. DEM geometry can exceed the source imagery level.
   * @param planarVisibleOut Optional set populated with exact on-screen 2D tile keys (excluding offscreen prefetch border).
   * @returns Wrapped, non-overlapping target tiles.
   * @example this.cover(179.8, 52, 8, style)
   */
  private cover(
    lon: number,
    lat: number,
    zoom: number,
    style: UnifiedStyle,
    limit = this.source.maxZoom,
    planarVisibleOut?: Set<string>,
  ): Tile[] {
    const { scheme } = this.source;
    const base = this.roots[0].z;
    let z = Math.min(limit, Math.floor(zoom) + (this.options.geographic ? 0 : 1));
    if (z <= base) return this.roots;
    const ideal = z;
    // All perspective terrain views (both 2.5D planar and 3D curved/morph) — as well as
    // close-up curved views over either pole — need elevation-aware 3D frustum AABBs and
    // a consistent offscreen pan margin; falling through to height-blind uniform grids in
    // 2.5D clips ridges and triggers uniform↔adaptive cliff flashes during pitch drags.
    if (style.perspective > 0 &&
        (style.terrain || (style.curvature > 0 && !this.options.geographic && Math.abs(lat) >= MAX_LATITUDE - 1))) {
      const leaves = unifiedCover(style, scheme, base, ideal, DETAIL_LIMIT);
      if (leaves.length) return leaves.map(t => tile(t.z, t.x, t.y));
    }
    let west = lon, east = lon, south = lat, north = lat;
    const planar = style.view.planarBounds();
    if (planar) ({ west, east, south, north } = planar);
    let globe = style.curvature > 0 && style.curvature < 1 && zoom < 6;
    // The centre meridian defines the unwrapped interval. Opposite sides of
    // ±180° thus remain neighbouring columns, including while flying across it.
    for (let i = 0; !planar && i < 9 && !globe; i++) {
      const point = style.view.unproject((i % 3) * style.width / 2, Math.floor(i / 3) * style.height / 2);
      if (!point) { globe = true; break; }
      const x = point[0] + Math.round((lon - point[0]) / 360) * 360;
      west = Math.min(west, x); east = Math.max(east, x);
      south = Math.min(south, point[1]); north = Math.max(north, point[1]);
    }
    if (style.perspective > 0 && style.curvature > 0 && !this.options.geographic &&
        (north >= MAX_LATITUDE || south <= -MAX_LATITUDE)) {
      const leaves = unifiedCover(style, scheme, base, ideal, DETAIL_LIMIT);
      if (leaves.length) return leaves.map(t => tile(t.z, t.x, t.y));
    }
    // If the far edge covers too many tiles, back off one level at a time.
    for (; z > base; z--) {
      // A single far corner may see sky or kilometres of horizon in any perspective
      // view (both 3D globe and flat/terrain 2.5D). Once a uniform grid costs more
      // than one level of detail, refine locally instead of collapsing to z=3 roots.
      if (style.perspective > 0 && (globe || z < ideal - 1)) {
        const leaves = unifiedCover(style, scheme, base, ideal, DETAIL_LIMIT);
        if (leaves.length) return leaves.map(t => tile(t.z, t.x, t.y));
      }
      const nx = scheme.numX(z), ny = scheme.numY(z);
      const fullWidth = globe || east - west >= 360;
      let x0 = fullWidth ? 0 : Math.floor(scheme.lngX(west, z)) - 1;
      let x1 = fullWidth ? nx - 1 : Math.min(x0 + nx - 1, Math.floor(scheme.lngX(east, z)) + 1);
      let y0 = globe ? 0 : Math.max(0, Math.floor(scheme.latY(north, z)) - 1);
      let y1 = globe ? ny - 1 : Math.min(ny - 1, Math.floor(scheme.latY(south, z)) + 1);
      if (planar) {
        // 固定缩放下横拖最多多露一列。按最宽情形预留可见列，避免跨过一条
        // 瓦片边界时仅因预取超预算就反复改变整幅图的级别。
        const columns = Math.min(nx, Math.ceil(style.view.planarWorldSpan * nx) + 1);
        if (columns * (y1 - y0 + 1) > DETAIL_LIMIT) {
          y0 = Math.max(0, Math.floor(scheme.latY(north, z)));
          y1 = Math.min(ny - 1, Math.ceil(scheme.latY(south, z)) - 1);
        }
        if (columns * (y1 - y0 + 1) > DETAIL_LIMIT) continue;
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > DETAIL_LIMIT) {
          x0 = Math.floor(scheme.lngX(west, z));
          x1 = Math.min(x0 + nx - 1, Math.ceil(scheme.lngX(east, z)) - 1);
        }
      }
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > DETAIL_LIMIT) continue;
      if (planar && planarVisibleOut) {
        // 精确记录与当前 2D 正交视口相交的屏内瓦片集合，使屏外 1 圈预取边框不阻塞或抢占屏内下载。
        const vx0 = fullWidth ? 0 : Math.max(x0, Math.floor(scheme.lngX(west, z)));
        const vx1 = fullWidth
          ? nx - 1
          : Math.min(x1, Math.max(vx0, Math.min(vx0 + nx - 1, Math.ceil(scheme.lngX(east, z)) - 1)));
        const vy0 = Math.max(y0, Math.floor(scheme.latY(north, z)));
        const vy1 = Math.min(y1, Math.max(vy0, Math.ceil(scheme.latY(south, z)) - 1));
        for (let y = vy0; y <= vy1; y++) {
          for (let x = vx0; x <= vx1; x++) {
            planarVisibleOut.add(z + '/' + (((x % nx) + nx) % nx) + '/' + y);
          }
        }
      }
      const tiles: Tile[] = [];
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) tiles.push(tile(z, ((x % nx) + nx) % nx, y));
      }
      return tiles.length ? tiles : this.roots;
    }
    return this.roots;
  }

  /**
   * Keep image and terrain detail independent. A local Natural Earth or
   * cached ancestor texture can supply dozens of fine relief meshes.
   * @param lon Current longitude, degrees.
   * @param lat Current latitude, degrees.
   * @param zoom Current zoom.
   * @param style Projection and DEM service.
   * @example raster.updateTerrain(121, 31, 13, style)
   * @stability internal
   */
  updateTerrain(lon: number, lat: number, zoom: number, style: UnifiedStyle): void {
    if (this.disposed || !this.ready || !this.visible.length) return;
    const terrain = style.terrain;
    if (!terrain || style.perspective === 0 || this.caps) {
      // 从已出图的 2.5D/3D 切回 2D 时立即标记允许桥接，保证同帧或零时长折返 2.5D/3D 也不黑屏。
      if (!this.caps && this.relief?.patches.length) this.flatBridge = true;
      this.relief?.destroy();
      this.relief = undefined;
      this.heldReliefParents.clear();
      this.complementPatchesRef = undefined;
      this.complementMeshRef = undefined;
      this.complementFocusKey = undefined;
      this.complementCache = [];
      this.draped.clear();
      this.bound = undefined;
      return;
    }
    const { device, services, workers, geographic, dirty, report, terrainPipeline } = this.options;
    // 若地形着色器以懒编译工厂传入，仅在首次启用地形时异步编译一次，不阻塞常规无地形冷启动。
    if (!this.resolvedTerrainPipeline && typeof terrainPipeline === 'function' && !this.terrainPipelineFailed) {
      if (!this.terrainPipelinePending) {
        this.terrainPipelinePending = terrainPipeline().then(
          (compiled) => {
            this.terrainPipelinePending = undefined;
            if (this.disposed) return;
            this.resolvedTerrainPipeline = compiled;
            dirty();
          },
          (cause: unknown) => {
            this.terrainPipelinePending = undefined;
            this.terrainPipelineFailed = true;
            if (!this.disposed) {
              report(cause);
              dirty();
            }
          },
        );
      }
      // 编译期间仍继续调度视口影像，待管线就绪后下一帧立即实例化 GPU 地形渲染器。
      this.update(lon, lat, zoom, style);
      return;
    }
    this.relief ??= new UnifiedTerrain(
      services,
      workers,
      geographic,
      dirty,
      report,
      this.resolvedTerrainPipeline ? { device, pipeline: this.resolvedTerrainPipeline } : undefined,
    );
    // Derive the geometry and the requested image addresses from one traversal,
    // even for a fully resident local matrix or a source with limited zoom.
    this.update(lon, lat, zoom, style);
    // An empty cache during metadata/DEM loading is different from a real
    // zero elevation. Hold the previous surface in both 2.5D and 3D until
    // the target and projected near edge have usable elevation data.
    const planar = style.curvature === 0;
    let waiting = terrain.pendingAt?.(lon, lat) ??
      (terrain.sampleElevation(lon, lat, 'surface') == null && terrain.isLoaded !== true);
    if (terrain.pendingAt && !waiting) {
      // At grazing angles the foreground can be a different DEM row. A
      // missing row sampled as sea level creates a vertical wall of imagery.
      // Check only the projected near edge, not every queued neighbour.
      for (let i = 0; i <= 2; i++) {
        const point = style.view.unproject(i * style.width / 2, style.height, this.nearPoint);
        if (point && terrain.pendingAt(point[0], point[1])) {
          waiting = true;
          break;
        }
      }
    }
    const center = lon - 360 * Math.floor((lon + 180) / 360);
    const { scheme } = this.source;
    const focus = this.meshTiles.find(t => {
      const ny = scheme.numY(t.z);
      const row = Math.max(0, Math.min(ny - 1, Math.floor(scheme.latY(lat, t.z))));
      return t.x === Math.floor(scheme.lngX(center, t.z)) && t.y === row;
    });
    this.focus = focus ?? this.meshTiles[0];
    this.relief.update(terrain, this.meshTiles, !waiting && (!planar || this.focusReady(lon, lat)), this.focus);
  }

  /**
   * Avoid stretching the world overview across the target while its first
   * photograph is on the way. A failed tile can still use the resident fallback.
   * @param lon Centre longitude in degrees.
   * @param lat Centre latitude in degrees.
   * @returns True for local imagery, a nearby ancestor, or a settled request.
   * @example this.focusReady(116, 40)
   */
  private focusReady(lon: number, lat: number): boolean {
    if (!this.active.size) return true;
    const { scheme } = this.source;
    lon -= 360 * Math.floor((lon + 180) / 360);
    for (const t of this.desired) {
      const ny = scheme.numY(t.z);
      const row = Math.max(0, Math.min(ny - 1, Math.floor(scheme.latY(lat, t.z))));
      if (t.x !== Math.floor(scheme.lngX(lon, t.z)) || t.y !== row) continue;
      if (this.retries.has(t.key) || this.cache.has(t.key)) return true;
      if (this.missing.has(t.key)) {
        // 焦点高清瓦片命中服务端 404/空体时，只要其降级后的真实祖先已驻留或进入退避，立即放行地形切换。
        const fallback = this.resolveNonMissingAncestor(t);
        if (this.cache.has(fallback.key) || this.retries.has(fallback.key)) return true;
      }
      // Up to 4x magnification preserves a useful preview while zooming.
      for (let span = 2; span <= 4; span *= 2) {
        if (this.cache.has((t.z - Math.log2(span)) + '/' + Math.floor(t.x / span) + '/' + Math.floor(t.y / span)))
          return true;
      }
      return false;
    }
    return true;
  }

  /**
   * 刷新指定键在 `this.cache` 中的 LRU 最近使用顺序，避免活跃祖先纹理在快速缩放时被提前淘汰。
   * @param key 规范瓦片键（`z/x/y`）。
   * @returns 命中的驻留项，不存在时返回 `undefined`。
   * @example this.touchCache('4/12/6')
   */
  private touchCache(key: string): Resident | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry;
  }

  /**
   * Bind the closest resident image per mesh, preserving each sibling's UV rectangle.
   * @param patches Complete live geometry, possibly retained from the preceding view.
   * @returns False if even the resident base matrix is unavailable.
   * @example this.bindImagery(relief.patches)
   */
  private bindImagery(patches: readonly SurfacePatch[]): boolean {
    if (this.bound === patches) return true;
    this.draped.clear();
    this.bestPhoto = this.bestTarget = -1;
    for (const patch of patches) {
      const { z, x, y } = patch.tile;
      let level = Math.min(z, this.source.maxZoom);
      this.bestTarget = Math.max(this.bestTarget, level);
      for (; level >= this.roots[0].z; level--) {
        const span = 2 ** (z - level);
        const key = level + '/' + Math.floor(x / span) + '/' + Math.floor(y / span);
        if (!this.touchCache(key)) continue;
        // XYZ rows run north to south even when the network URL uses flipped TMS rows.
        patch.texture = key;
        patch.uv[0] = 1 / span;
        patch.uv[1] = (x % span) / span;
        patch.uv[2] = (y % span) / span;
        this.draped.add(key);
        this.bestPhoto = Math.max(this.bestPhoto, level);
        break;
      }
      if (level < this.roots[0].z) return false;
    }
    this.bound = patches;
    return true;
  }

  /**
   * Inspect live geometry without exposing its GPU buffers.
   * @returns Number of current DEM drape draws.
   * @example raster.terrainTileCount
   * @stability internal
   */
  get terrainTileCount(): number { return this.relief?.patches.length ?? 0; }

  /**
   * Sample the exaggerated height of the relief mesh currently drawn by this raster.
   * @param lon Geodetic longitude in degrees.
   * @param lat Geodetic latitude in degrees.
   * @returns Rendered elevation in metres, or null when no relief mesh covers the point.
   * @example raster.querySurfaceElevation(110.08, 34.485)
   * @stability internal
   */
  querySurfaceElevation(lon: number, lat: number): number | null {
    if (this.disposed || this.caps || !this.relief) return null;
    return this.relief.sampleElevation(lon, lat);
  }

  /**
   * Distinguish a usable terrain photograph from a world root stretched into a close-up.
   * @returns True for the requested level or a preview magnified by at most four.
   * @example raster.hasTerrainImagery
   * @stability internal
   */
  get hasTerrainImagery(): boolean {
    return !!this.relief?.patches.length && this.bound === this.relief.patches &&
      this.bestPhoto >= 0 && this.bestPhoto >= this.bestTarget - 2;
  }

  /**
   * Verify the current focal mesh and its actual bound photograph before a source handoff.
   * @returns False for retained tiles in a previously visited region.
   * @example raster.focalTerrainReady
   * @stability internal
   */
  get focalTerrainReady(): boolean {
    const focus = this.focus;
    if (!focus || !this.hasTerrainImagery) return false;
    const patch = this.bound?.find(({ tile }) => tile.z === focus.z && tile.x === focus.x && tile.y === focus.y);
    // UV scale is the reciprocal parent span. Allow a two-level preview
    // relative to the source limit, even for overzoomed geometric meshes.
    return !!patch && patch.uv[0] >= 2 ** (Math.min(focus.z, this.source.maxZoom) - focus.z - 2);
  }

  /**
   * Reuse the nearest complete cached ancestor patch when zooming in or morphing. No parent
   * may be combined with a child in the same draw, even if the child is ready.
   * @param target Wrapped XYZ detail matrix, uniform or mixed-zoom quadtree leaves.
   * @returns One complete cached uniform resolution or the pinned world.
   * @example this.ancestors(target)
   */
  private ancestors(target: Tile[]): Tile[] {
    if (!target.length) return this.roots;
    let minZ = target[0].z;
    let uniform = true;
    for (let i = 1; i < target.length; i++) {
      const z = target[i].z;
      if (z !== minZ) {
        uniform = false;
        if (z < minZ) minZ = z;
      }
    }
    // 混合层级覆盖（如 2.5D/3D 远近分级四叉树）不能直接混画父子块，
    // 但可统一映射到不高于 minZ 的某一完整已缓存祖先层，避免每次直接退回 z=1 世界底图。
    const start = uniform ? minZ - 1 : minZ;
    const base = this.roots[0].z;
    for (let z = start; z > base; z--) {
      const parents = new Map<string, Tile>();
      for (const child of target) {
        const factor = 2 ** (child.z - z);
        const parent = tile(z, Math.floor(child.x / factor), Math.floor(child.y / factor));
        if (!this.cache.has(parent.key)) { parents.clear(); break; }
        parents.set(parent.key, parent);
      }
      if (parents.size) return [...parents.values()];
    }
    return this.roots;
  }

  /**
   * 对均匀层级矩形覆盖（2D 正交或 2.5D/3D 非自适应覆盖）生成下载优先队列：
   * 1. 若提供了 2D 屏内可见集合 `visibleKeys`，全部屏内瓦片严格排在屏外预取边框之前；
   * 2. 同组内按距视口中心 `(lon, lat)` 的球面环绕平方距离升序（中心向外），
   *    避免按北到南扫描时先将屏外顶部边框塞满并发槽而拖慢中心区域清晰化。
   * 注意：本方法返回新数组供 `pump()` 消费，不改变 `this.desired` 的规范绘制顺序。
   * @param tiles 候选目标瓦片集合。
   * @param lon 当前视角中心经度（度）。
   * @param lat 当前视角中心纬度（度）。
   * @param visibleKeys 可选的 2D 屏内可见瓦片键集合。
   * @returns 按可见性与距中心距离升序的新数组；混合层级或空集原样返回。
   * @example this.sortTargetForDownload(target, 108, 34, this.planarVisibleKeys)
   */
  private sortTargetForDownload(
    tiles: Tile[],
    lon: number,
    lat: number,
    visibleKeys?: ReadonlySet<string>,
  ): Tile[] {
    if (tiles.length <= 1) return tiles;
    const z = tiles[0].z;
    for (let i = 1; i < tiles.length; i++) {
      if (tiles[i].z !== z) return tiles;
    }
    const { scheme } = this.source;
    const nx = scheme.numX(z);
    const center = lon - 360 * Math.floor((lon + 180) / 360);
    const fx = scheme.lngX(center, z);
    const fy = scheme.latY(lat, z);
    const splitVisible = Boolean(visibleKeys && visibleKeys.size > 0);
    return tiles.slice().sort((a, b) => {
      if (splitVisible) {
        const aVis = visibleKeys!.has(a.key) ? 0 : 1;
        const bVis = visibleKeys!.has(b.key) ? 0 : 1;
        if (aVis !== bVis) return aVis - bVis;
      }
      let dax = Math.abs(a.x + 0.5 - fx);
      if (dax > nx * 0.5) dax = nx - dax;
      let dbx = Math.abs(b.x + 0.5 - fx);
      if (dbx > nx * 0.5) dbx = nx - dbx;
      const day = a.y + 0.5 - fy;
      const dby = b.y + 0.5 - fy;
      return (dax * dax + day * day) - (dbx * dbx + dby * dby) || a.y - b.y || a.x - b.x;
    });
  }

  /**
   * 递归展开未缓存较粗地形叶瓦片的已驻留子块（支持局部象限保真）：
   * - 深度 1（直接子块 `z+1`）：只要至少 1 个子象限存在已缓存子孙即保留全部 4 象限，
   *   避免 3 个清晰象限因 1 个新暴露边缘象限未缓存而整块退回低清祖先。
   * - 深度 2（孙块 `z+2`）：要求至少 2 个分支有缓存子孙，防止为单块孤立孙瓦片过度消耗网格配额。
   * @param coord 待展开的地形叶瓦片。
   * @param depthLeft 允许向下展开的最大深度。
   * @param out 收集不重叠地形网格叶节点的输出数组。
   * @param slotsLeft 剩余可用额外网格配额（每次 1→4 展开消耗 3）。
   * @returns 消耗后剩余的网格配额。
   * @example this.expandReliefChildren(leaf, 2, out, 48)
   */
  private expandReliefChildren(coord: Tile, depthLeft: number, out: Tile[], slotsLeft: number): number {
    if (this.cache.has(coord.key) || depthLeft <= 0 || coord.z >= this.source.maxZoom || slotsLeft < 3) {
      out.push(coord);
      return slotsLeft;
    }
    const childZ = coord.z + 1;
    const baseX = coord.x * 2;
    const baseY = coord.y * 2;
    let cachedBranches = 0;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        if (this.hasCachedDescendantWithin(tile(childZ, baseX + dx, baseY + dy), depthLeft - 1)) {
          cachedBranches++;
        }
      }
    }
    const minBranches = depthLeft === RELIEF_CHILD_HOLD_DEPTH ? 1 : 2;
    if (cachedBranches < minBranches) {
      out.push(coord);
      return slotsLeft;
    }
    let remaining = slotsLeft - 3;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        remaining = this.expandReliefChildren(
          tile(childZ, baseX + dx, baseY + dy),
          depthLeft - 1,
          out,
          remaining,
        );
      }
    }
    return remaining;
  }

  /**
   * 地形拉远防闪动（对标 Cesium `canRenderWithoutLosingDetail`）：当新覆盖中的较粗叶瓦片尚未缓存
   * 且缓存中存在其清晰子瓦片时，在独立网格上限 `RELIEF_HOLD_LEAF_CAP` 内暂时保留已驻留子网格
   * （复用 `UnifiedTerrain` 缓存补丁，零额外 Worker 开销），待父瓦片影像到达后再无缝折叠为父网格。
   * @param cover `cover()` 产出的无重叠基础地形覆盖。
   * @returns 保持清晰子块后的无重叠地形网格覆盖（数量 <= RELIEF_HOLD_LEAF_CAP）。
   * @example this.holdCachedReliefChildren(cover)
   */
  private holdCachedReliefChildren(cover: Tile[]): Tile[] {
    this.heldReliefParents.clear();
    if (!cover.length || this.source.maxZoom <= this.roots[0].z) return cover;
    let slotsLeft = Math.max(0, RELIEF_HOLD_LEAF_CAP - cover.length);
    if (slotsLeft < 3) return cover;
    let expanded = false;
    const out: Tile[] = [];
    for (const leaf of cover) {
      if (
        slotsLeft >= 3 &&
        leaf.z <= this.source.maxZoom &&
        !this.cache.has(leaf.key) &&
        !this.missing.has(leaf.key)
      ) {
        const ancZ = this.nearestCachedLevel(leaf);
        if (ancZ < 0 || leaf.z - ancZ >= RELIEF_HOLD_MIN_GAP) {
          const beforeLen = out.length;
          const nextSlots = this.expandReliefChildren(leaf, RELIEF_CHILD_HOLD_DEPTH, out, slotsLeft);
          if (out.length > beforeLen + 1) {
            slotsLeft = nextSlots;
            this.heldReliefParents.add(leaf.key);
            expanded = true;
            continue;
          }
          out.length = beforeLen;
        }
      }
      out.push(leaf);
    }
    return expanded ? out : cover;
  }

  /**
   * Select new content only after an actual view change. Previously loaded
   * meshes are reused when switching between projection modes.
   * @param lon Longitude in degrees.
   * @param lat Latitude in degrees.
   * @param zoom Scalar map zoom.
   * @param style Current frame projection.
   * @example raster.update(121, 31, 12, style)
   * @stability internal
   */
  update(lon: number, lat: number, zoom: number, style: UnifiedStyle): void {
    if (this.disposed || !this.ready || this.generation) return;
    const p = this.previous, matrix = style.view.vp;
    if (style.width <= 0 || style.height <= 0) return;
    if (!Number.isFinite(lon + lat + zoom + style.width + style.height) || Math.abs(lat) > 90 || Math.abs(lon) > 540) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Invalid raster view.', { lon, lat, zoom });
    }
    if (p[0] === lon && p[1] === lat && p[2] === zoom && p[3] === style.width && p[4] === style.height &&
      p[5] === style.curvature && p[6] === style.perspective && p[7] === matrix[0] && p[8] === matrix[4] &&
      p[9] === matrix[9] && p[10] === matrix[5] && p[11] === Number(!!style.terrain)) return;
    const wasPerspective = this.perspectiveMode;
    this.perspectiveMode = style.perspective > 0;
    p[0] = lon; p[1] = lat; p[2] = zoom; p[3] = style.width; p[4] = style.height;
    p[5] = style.curvature; p[6] = style.perspective;
    p[7] = matrix[0]; p[8] = matrix[4]; p[9] = matrix[9]; p[10] = matrix[5];
    p[11] = Number(!!style.terrain);

    // Even when imagery stops at z2, a pitched view still needs fine terrain.
    // Cap the requested images only after deciding the non-overlapping mesh set.
    const relief = Boolean(style.terrain && style.perspective > 0);
    const hadHeldRelief = this.heldReliefParents.size > 0;
    const nextPlanarVisible = !this.perspectiveMode ? new Set<string>() : undefined;
    const cover = this.cover(lon, lat, zoom, style, relief ? 24 : this.source.maxZoom, nextPlanarVisible);
    this.meshTiles = relief ? this.holdCachedReliefChildren(cover) : (this.heldReliefParents.clear(), cover);
    if (this.source.maxZoom === this.roots[0].z) return;
    let target = cover;
    if (cover.some(t => t.z > this.source.maxZoom)) {
      const images = new Map<string, Tile>();
      for (const t of cover) {
        const level = Math.min(t.z, this.source.maxZoom), span = 2 ** (t.z - level);
        const image = tile(level, Math.floor(t.x / span), Math.floor(t.y / span));
        images.set(image.key, image);
      }
      target = [...images.values()];
    }
    const nextVisibleSize = nextPlanarVisible?.size ?? 0;
    let visibleSetChanged = wasPerspective !== this.perspectiveMode || nextVisibleSize !== this.planarVisibleKeys.size;
    if (!visibleSetChanged && nextPlanarVisible) {
      for (const key of nextPlanarVisible) {
        if (!this.planarVisibleKeys.has(key)) { visibleSetChanged = true; break; }
      }
    }
    const sameDesired =
      !hadHeldRelief &&
      this.heldReliefParents.size === 0 &&
      target.length === this.desired.length &&
      target.every((t, i) => this.desired[i].key === t.key);
    if (sameDesired && !visibleSetChanged) return;

    this.planarVisibleKeys.clear();
    if (nextPlanarVisible) {
      for (const key of nextPlanarVisible) this.planarVisibleKeys.add(key);
    }
    const nextOrder = target !== this.roots
      ? this.sortTargetForDownload(target, lon, lat, this.planarVisibleKeys)
      : target;

    if (sameDesired) {
      // 目标矩阵不变但平移使屏外边框瓦片进入视口：立即刷新可见集合与下载优先级，不中断在途请求。
      this.downloadOrder = nextOrder;
      this.pump();
      return;
    }

    this.desired = target;
    this.downloadOrder = nextOrder;
    this.pinned.clear();
    for (const coord of this.roots) this.pinned.add(coord.key);
    // 钉住地形拉远期间暂留的清晰子块，防止下载父块时把子块淘汰出 LRU。
    if (this.heldReliefParents.size > 0) {
      for (const coord of this.meshTiles) this.pinned.add(coord.key);
    }
    // 2D→2.5D/3D 首代地形尚未发布期间钉住上次完整 2D 瓦片，防止在加载新视角瓦片时被 LRU 淘汰。
    if (this.flatBridge && this.bridgeTiles.length && (relief || (this.relief && !this.relief.patches.length))) {
      for (const coord of this.bridgeTiles) this.pinned.add(coord.key);
    }
    for (const coord of target) {
      this.pinned.add(coord.key);
      const cached = this.touchCache(coord.key);
      if (!cached && !this.perspectiveMode && (this.planarVisibleKeys.size === 0 || this.planarVisibleKeys.has(coord.key))) {
        // 保护 2D 渐进渲染所需最近已缓存祖先，防止下载新瓦片时把当前屏内回退底图淘汰出 LRU。
        for (let z = coord.z - 1; z >= this.roots[0].z; z--) {
          const factor = 2 ** (coord.z - z);
          const key = z + '/' + Math.floor(coord.x / factor) + '/' + Math.floor(coord.y / factor);
          if (!this.cache.has(key)) continue;
          this.pinned.add(key);
          break;
        }
      }
    }
    // 连续缩放或中键变倾角会微调目标集合；保留少量真正能提升新目标的在途祖先（比现有缓存祖先更细）
    // 或未就绪可见目标的直接子块，减少 2D/2.5D/3D 快速缩放时的重复中止并自然预热中间层金字塔。
    let retain = this.pinned;
    if (this.activeTiles.size > 0) {
      const relevantTargets = !this.perspectiveMode && this.planarVisibleKeys.size > 0
        ? target.filter((leaf) => this.planarVisibleKeys.has(leaf.key))
        : target;
      let retainedExtra = 0;
      for (const [key, activeTile] of this.activeTiles) {
        if (this.pinned.has(key)) continue;
        if (retainedExtra >= RETAINED_INFLIGHT_LIMIT) break;
        const useful = relevantTargets.some((leaf) => {
          if (!isAncestorOrNearChild(activeTile, leaf)) return false;
          if (activeTile.z < leaf.z) return activeTile.z > this.nearestCachedLevel(leaf);
          return !this.cache.has(leaf.key);
        });
        if (useful) {
          if (retain === this.pinned) retain = new Set(this.pinned);
          retain.add(key);
          retainedExtra++;
        }
      }
    }
    this.cancelDetails(retain);
    // Never draw the parent underneath a depressed terrain patch; the parent
    // could win Reversed-Z and cover otherwise valid pixels in a valley.
    this.visible = this.ancestors(target);
    for (const coord of this.visible) this.pinned.add(coord.key);
    this.pump();
  }

  /**
   * Record a permanently unavailable detail tile (`404`/`410`/`204`/empty blob) in a bounded LRU
   * so the scheduler stops retrying nonexistent high-zoom URLs and promotes its parent level.
   * @param key Canonical `z/x/y` tile key.
   * @example this.markMissing('17/104850/52420')
   */
  private markMissing(key: string): void {
    if (this.missing.has(key)) {
      this.missing.delete(key);
    } else if (this.missing.size >= MISSING_TILE_LIMIT) {
      const oldest = this.missing.values().next().value;
      if (oldest !== undefined) this.missing.delete(oldest);
    }
    this.missing.add(key);
  }

  /**
   * Find the highest zoom level currently cached for a target tile or any of its ancestors.
   * @param coord Target tile coordinate.
   * @returns Nearest cached zoom level, or `-1` if no ancestor is resident yet.
   * @example this.nearestCachedLevel(tile(16, 52806, 26058))
   */
  private nearestCachedLevel(coord: Tile): number {
    const base = this.roots[0].z;
    for (let z = coord.z; z >= base; z--) {
      const span = 2 ** (coord.z - z);
      const key = z + '/' + Math.floor(coord.x / span) + '/' + Math.floor(coord.y / span);
      if (this.cache.has(key)) return z;
    }
    return -1;
  }

  /**
   * Walk upward from a permanently missing detail tile to the nearest ancestor not known to be missing.
   * @param coord Missing leaf tile coordinate.
   * @returns Nearest available or downloadable ancestor tile (at least `this.roots[0].z`).
   * @example this.resolveNonMissingAncestor(tile(17, 104850, 52420))
   */
  private resolveNonMissingAncestor(coord: Tile): Tile {
    const base = this.roots[0].z;
    for (let z = coord.z - 1; z > base; z--) {
      const span = 2 ** (coord.z - z);
      const candidate = tile(z, Math.floor(coord.x / span), Math.floor(coord.y / span));
      if (!this.missing.has(candidate.key)) return candidate;
    }
    const rootSpan = 2 ** (coord.z - base);
    return tile(base, Math.floor(coord.x / rootSpan), Math.floor(coord.y / rootSpan));
  }

  /**
   * Start the next group of downloads. Missing `&n=z`/404 detail tiles promote their parent level
   * immediately instead of blocking for 30s; in 2D, on-screen center-out tiles finish with 100%
   * priority before offscreen prefetch border tiles consume any slots; in 2.5D/3D, severe
   * resolution-deficit holes jump ahead and preload midpoint stepping-stone ancestors; and LRU
   * eviction preserves low-zoom regional pyramid ancestors before dropping deep stale leaves.
   * @example this.pump()
   */
  private pump(): void {
    if (this.disposed || this.generation) return;
    let complete = true;
    let visibleNeedsWork = false;
    const promotedVisible: Tile[] = [];
    const promotedPrefetch: Tile[] = [];
    const severeDeficit: Tile[] = [];
    const visibleDownloads: Tile[] = [];
    const prefetchDownloads: Tile[] = [];
    const seenQueue = new Set<string>();
    const hasPlanarSplit = !this.perspectiveMode && this.planarVisibleKeys.size > 0;
    this.visiblePromotedKeys.clear();
    let maxDeficit = 0;

    const ordered = this.downloadOrder.length === this.desired.length ? this.downloadOrder : this.desired;
    for (const coord of ordered) {
      const key = coord.key;
      if (this.cache.has(key)) continue;
      const isVisible = !hasPlanarSplit || this.planarVisibleKeys.has(key);
      if (this.missing.has(key)) {
        // 缺失的高缩放叶节点直接回退至最近未标记缺失的祖先，立即下载真实可用的次高层影像。
        const fallback = this.resolveNonMissingAncestor(coord);
        if (this.cache.has(fallback.key)) {
          this.pinned.add(fallback.key);
          continue;
        }
        complete = false;
        this.pinned.add(fallback.key);
        if (isVisible) {
          this.visiblePromotedKeys.add(fallback.key);
          if (!this.retries.has(fallback.key)) visibleNeedsWork = true;
        }
        if (!seenQueue.has(fallback.key)) {
          seenQueue.add(fallback.key);
          if (isVisible) promotedVisible.push(fallback);
          else promotedPrefetch.push(fallback);
        }
        continue;
      }
      complete = false;
      if (isVisible && !this.retries.has(key)) {
        visibleNeedsWork = true;
      }
      if (!seenQueue.has(key)) {
        seenQueue.add(key);
        if (this.perspectiveMode) {
          const ancZ = this.nearestCachedLevel(coord);
          const deficit = ancZ >= 0 ? coord.z - ancZ : 0;
          if (deficit > maxDeficit) maxDeficit = deficit;
          if (deficit >= SEVERE_DEFICIT_GAP) {
            // 优先修补落差 >= 3 级的显眼低清/纯色空洞，再处理仅差 1~2 级的细微提锐。
            severeDeficit.push(coord);
            continue;
          }
        }
        if (isVisible) visibleDownloads.push(coord);
        else prefetchDownloads.push(coord);
      }
    }

    // 2.5D/3D 任意显著落差空洞群（>= 3 块落差 >= 3 级，或存在 >= 5 级极端跨度空洞）均按几何中点
    // 插入最多 3 块区域垫脚石祖先，不受 50% 兄弟缓存阈值限制，彻底消灭 z=1 纯色/马赛克闪块。
    const steppingStones: Tile[] = [];
    if (
      this.perspectiveMode &&
      (severeDeficit.length >= STEPPING_STONE_MIN_HOLES || maxDeficit >= EXTREME_DEFICIT_GAP)
    ) {
      const base = this.roots[0].z;
      for (const coord of severeDeficit) {
        if (steppingStones.length >= STEPPING_STONE_LIMIT) break;
        const ancZ = this.nearestCachedLevel(coord);
        if (ancZ < 0 || coord.z - ancZ < SEVERE_DEFICIT_GAP) continue;
        const stepZ = Math.max(
          base + 1,
          Math.min(coord.z - 2, Math.floor((coord.z + ancZ) / 2)),
        );
        if (stepZ <= ancZ || stepZ >= coord.z) continue;
        const span = 2 ** (coord.z - stepZ);
        const stone = tile(stepZ, Math.floor(coord.x / span), Math.floor(coord.y / span));
        if (this.cache.has(stone.key) || this.missing.has(stone.key) || seenQueue.has(stone.key)) continue;
        seenQueue.add(stone.key);
        steppingStones.push(stone);
      }
    }

    // 2D 屏内可见瓦片全部进入缓存之前，暂缓派发屏外 1 圈预取边框，把 100% 并发流和 Worker
    // 带宽留给当前视口；一旦全部非退避可见瓦片就绪，立即利用后台带宽预热屏外边框以支撑丝滑平移。
    const allowPrefetch = !hasPlanarSplit || !visibleNeedsWork;
    const workQueue: Array<{ readonly coord: Tile; readonly priority: 'high' | 'normal' | 'prefetch' }> = [];
    for (const coord of promotedVisible) workQueue.push({ coord, priority: 'high' });
    for (const coord of steppingStones) workQueue.push({ coord, priority: 'high' });
    for (const coord of severeDeficit) workQueue.push({ coord, priority: 'high' });
    for (const coord of visibleDownloads) {
      workQueue.push({ coord, priority: hasPlanarSplit ? 'high' : 'normal' });
    }
    if (allowPrefetch) {
      for (const coord of promotedPrefetch) workQueue.push({ coord, priority: 'prefetch' });
      for (const coord of prefetchDownloads) workQueue.push({ coord, priority: 'prefetch' });
    }

    for (const item of workQueue) {
      const { coord, priority } = item;
      const key = coord.key;
      if (this.cache.has(key)) continue;
      if (this.active.size >= this.maxActive) break;
      if (this.active.has(key) || this.retries.has(key)) continue;
      const controller = new AbortController();
      this.active.set(key, controller);
      this.activeTiles.set(key, coord);
      void this.load(coord, controller, undefined, priority).then(entry => {
        if (this.active.get(key) !== controller) { entry.draw.destroy(); return; }
        this.cache.set(key, entry);
        this.bytes += entry.bytes;
        if (this.heldReliefParents.has(key)) {
          // 暂留子块所等待的较粗父影像已到达：清空视角缓存，下一帧无缝切换为父网格。
          this.previous.fill(NaN);
        }
        const desiredZ = this.desired[0]?.z;
        const affectsVisible =
          this.perspectiveMode ||
          this.relief !== undefined ||
          this.planarVisibleKeys.size === 0 ||
          this.planarVisibleKeys.has(key) ||
          this.visiblePromotedKeys.has(key) ||
          (desiredZ !== undefined && coord.z !== desiredZ);
        if (affectsVisible) {
          // A single completed visible bitmap improves its own patch immediately in 2D, 2.5D, and 3D modes;
          // pure offscreen prefetch completions stay quiet to avoid wasted WebGPU frame submissions.
          this.bound = undefined;
          this.options.dirty();
        }
      }).catch(cause => {
        if (this.active.get(key) !== controller || controller.signal.aborted) return;
        if (coord.z > this.roots[0].z && isMissingTileError(cause)) {
          // Permanent `&n=z`/404/empty leaf: mark missing without 30s retry lock so finally->pump() fetches parent immediately.
          this.markMissing(key);
          if (this.heldReliefParents.has(key)) this.previous.fill(NaN);
          this.bound = undefined;
          this.options.dirty();
          return;
        }
        this.retries.set(key, setTimeout(() => {
          this.retries.delete(key);
          this.pump();
        }, RETRY_MS));
        if (this.relief || this.perspectiveMode || this.planarVisibleKeys.has(key)) this.options.dirty();
        this.options.report(cause instanceof GeoForgeError ? cause : new GeoForgeError(
          GeoForgeErrorCode.TILE_LOAD_FAILED, 'Raster detail failed.', { key }, cause instanceof Error ? cause : undefined));
      }).finally(() => {
        if (this.active.get(key) !== controller) return;
        this.active.delete(key);
        this.activeTiles.delete(key);
        this.pump();
      });
    }
    if (this.bytes > CACHE_BYTES) {
      this.evictCache();
    }
    if (complete && this.visible !== this.desired) {
      this.visible = this.desired;
      this.options.dirty();
    }
  }

  /**
   * 两阶段分级 LRU 淘汰：保护当前在用纹理（`pinned` / `draped` / `frameResident` / 活跃地形补丁），
   * 第一轮优先释放深层陈旧叶瓦片（保留 `roots.z + PYRAMID_PROTECT_SPAN` 以内的区域金字塔祖先），
   * 仅在仍超限时才执行第二轮全量 LRU 淘汰，确保严格遵守 96 MiB 上限同时防止快速拉远闪回 z=1。
   * @example this.evictCache()
   */
  private evictCache(): void {
    const liveReliefTextures = new Set<string>();
    const patches = this.relief?.patches;
    if (patches) {
      for (let i = 0; i < patches.length; i++) {
        if (patches[i].texture) liveReliefTextures.add(patches[i].texture);
      }
    }
    const isProtected = (key: string): boolean =>
      this.pinned.has(key) ||
      this.draped.has(key) ||
      this.frameResident.has(key) ||
      liveReliefTextures.has(key);

    const pyramidMaxZ = Math.min(this.source.maxZoom, this.roots[0].z + PYRAMID_PROTECT_SPAN);
    // 第一轮：优先回收深层细节瓦片，保活区域基础金字塔（如 z=2..5）。
    for (const [key, resident] of this.cache) {
      if (this.bytes <= CACHE_BYTES) return;
      if (isProtected(key) || parseTileZoom(key) <= pyramidMaxZ) continue;
      this.cache.delete(key);
      this.bytes -= resident.bytes;
      resident.draw.destroy();
    }
    // 第二轮：若仍超预算，严格按 LRU 回收非保护项，保证显存严格有界。
    for (const [key, resident] of this.cache) {
      if (this.bytes <= CACHE_BYTES) return;
      if (isProtected(key)) continue;
      this.cache.delete(key);
      this.bytes -= resident.bytes;
      resident.draw.destroy();
    }
  }

  /**
   * Draw exactly one resolution for every visible patch.
   * @param pass Shared geometry pass.
   * @param style Current frame projection.
   * @param opacity Whole-layer opacity.
   * @param preload Prepare the terrain texture bindings without submitting a second ground surface.
   * @example raster.encode(pass, style, 1)
   * @stability internal
   */
  encode(pass: GPURenderPassEncoder, style: UnifiedStyle, opacity: number, preload = false): void {
    this.drawn = 0;
    if (this.disposed || opacity <= 0) return;
    if (this.caps) {
      // Mercator has no polar area. Do not submit any background tile in
      // orthographic or pitched planar views, even if terrain is enabled.
      if (style.curvature === 0 || preload) return;
      for (const coord of this.roots) {
        const { y, z } = coord;
        const scheme = this.source.scheme;
        if (scheme.yLat(y, z) < 85 && scheme.yLat(y + 1, z) > -85) continue;
        const entry = this.cache.get(coord.key);
        if (!entry) continue;
        entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, true);
        this.drawn++;
      }
      return;
    }
    const relief = this.relief;
    const patches = relief?.patches;
    const harmonics = !this.options.geographic ? this.polarHarmonics : undefined;
    if (relief) {
      // 保留 preload 路径对 bindImagery 的预热，确保图层切换门控在未绘制前即可判定影像就绪。
      const hasPatches = !!patches?.length && this.bindImagery(patches);
      if (preload) return;
      if (hasPatches) {
        // 首代地形网格就绪后原子切换至真实起伏地表，并解除旧 2D 桥接快照。
        this.flatBridge = false;
        this.bridgeTiles = [];
        // 快速拉远或大跨度平移期间，上一代地形补丁可能无法覆盖新视口外缘；
        // 计算与 live patches 严格不重叠的补集：少量缺口用补集无缝填补（零黑洞、零 Z-fighting），
        // 极端跨级拉远（补集溢出）则临时切由全屏渐进/桥接底图兜底，直至新地形代发布。
        const complement = this.resolveReliefComplement(patches);
        if (complement === null) {
          if (this.desired.length > 0 && this.source.maxZoom > this.roots[0].z) {
            this.encodePerspective(pass, style, opacity, harmonics);
          } else {
            this.encodeBridge(pass, style, opacity);
          }
          return;
        }
        const terrainPipeline = this.resolvedTerrainPipeline;
        if (terrainPipeline && patches[0]?.gpu) {
          this.terrainRenderer ??= new UnifiedTerrainRenderer(
            this.options.device,
            this.options.services,
            terrainPipeline,
          );
          this.drawn = this.terrainRenderer.encode(
            pass,
            style,
            opacity,
            patches,
            (textureKey) => this.cache.get(textureKey)?.draw.textureGroup,
            harmonics,
          );
        } else {
          this.drawn = patches.length;
          for (const patch of patches) {
            this.cache.get(patch.texture)!.draw.encode(
              pass, style, 0, opacity, false, false, false, patch, false, harmonics,
            );
          }
        }
        if (complement.length > 0) {
          this.encodeReliefComplement(pass, style, opacity, complement, harmonics);
        }
        return;
      }
      // 曾绘制过平面地表（或从已出图 2.5D/3D 折返）时，用同坐标系双网格瓦片无缝桥接，
      // 消除 2D→2.5D/3D 期间的黑屏；冷启动直入 2.5D/3D 仍等待首代地形原子发布。
      if (this.flatBridge) this.encodeBridge(pass, style, opacity);
      return;
    }
    // 地形懒编译管线尚在编译中时保持与 relief 阶段一致的门控，防止冷启动闪现平坦底图。
    if (this.terrainPipelinePending && style.terrain && style.perspective > 0) {
      if (!preload && this.flatBridge) this.encodeBridge(pass, style, opacity);
      return;
    }
    if (preload) return;
    // 透视 2.5D/3D 非地形路径：使用四叉树渐进不重叠绘制（对标 Cesium QuadtreePrimitive）；
    // 2D 正交路径：使用同级渐进 + 拉远子块保真 + 亚像素裁剪祖先补齐，消除整批阻塞与 404 黑洞。
    if (style.perspective > 0 && this.desired.length > 0 && this.source.maxZoom > this.roots[0].z) {
      this.encodePerspective(pass, style, opacity, harmonics);
    } else {
      this.encodePlanar(pass, style, opacity, harmonics);
    }
    if (this.drawn > 0) {
      this.flatBridge = true;
      // 仅记录完整无缺口且全部驻留的精细 2D 覆盖，避免部分加载、404 缺失或世界根层覆盖清晰快照。
      if (
        this.visible !== this.roots &&
        this.visible.length > 0 &&
        this.visible === this.desired &&
        this.visible.every((t) => this.cache.has(t.key))
      ) {
        this.bridgeTiles = this.visible;
      }
    }
  }

  /**
   * 获取或构建单个叶瓦片的轻量平坦双网格回退补丁（无高程，`heights` 为空），
   * 通过 `uv` 子矩形精确借用最近已缓存祖先纹理，受 `FALLBACK_PATCH_LIMIT` LRU 约束。
   * @param leaf 尚未到达的目标叶瓦片。
   * @param ancestor 缓存中最近的祖先瓦片。
   * @returns 可直接传入 `UnifiedDraw.encode()` 的 `SurfacePatch`。
   * @example this.acquireFallbackPatch(leaf, ancestor)
   */
  private acquireFallbackPatch(leaf: Tile, ancestor: Tile): SurfacePatch {
    let patch = this.fallbackPatches.get(leaf.key);
    if (patch) {
      // 刷新 LRU 顺序，热点回退叶不被提前淘汰。
      this.fallbackPatches.delete(leaf.key);
      this.fallbackPatches.set(leaf.key, patch);
    } else {
      const rawSegments = (this.options.geographic ? 128 : 192) / 2 ** leaf.z;
      const segments = Math.max(4, Math.min(FALLBACK_MAX_SEGMENTS, Math.round(rawSegments)));
      const mesh = buildDualGrid({
        x: leaf.x,
        y: leaf.y,
        z: leaf.z,
        geographic: this.options.geographic,
        segments,
        extendPoles: !this.options.geographic,
      });
      const vertexUsage = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : FALLBACK_VERTEX_USAGE;
      const vertices = this.options.services.uploader.uploadFromTransferable(
        mesh.buffer as ArrayBuffer,
        vertexUsage,
        'world-fallback-patch',
      );
      patch = {
        tile: leaf,
        segments,
        heights: EMPTY_HEIGHTS,
        vertices,
        count: mesh.length / UNIFIED_VERTEX_FLOATS,
        texture: ancestor.key,
        uv: new Float32Array(3),
      };
      this.fallbackPatches.set(leaf.key, patch);
    }
    const span = 2 ** (leaf.z - ancestor.z);
    patch.texture = ancestor.key;
    patch.uv[0] = 1 / span;
    patch.uv[1] = (leaf.x % span) / span;
    patch.uv[2] = (leaf.y % span) / span;
    return patch;
  }

  /**
   * 计算当前视口地形覆盖 `this.meshTiles` 相对正在绘制的 `patches` 的严格不重叠补集（`meshTiles \ patches`）。
   * 稳态帧因 `patches`、`meshTiles` 与 `focus` 未变走 O(1) 缓存；快速拉远/倾斜/大跨度平移时精准补齐外缘缺失块，
   * 杜绝出现暗蓝/黑色空洞，且与已发布 3D 地形补丁数学上零重叠、零深度冲突。
   * 当旧地形仍覆盖当前光学焦点且缩放差在容限内时，即使远景粗块拆分触发数量上限也只截断多余远景补集，
   * 绝不丢弃前景实时 3D 山体退回平坦底图；仅在跨级拉远超限或焦点脱离旧地形溢出时返回 `null` 走全屏兜底。
   * @param patches 当前已发布的实时地形网格集合。
   * @returns 空数组表示已 100% 覆盖；非空数组为待绘制的不重叠补集；`null` 表示缩放差距过大或跨区瞬移需改走全屏渐进兜底。
   * @example this.resolveReliefComplement(patches)
   */
  private resolveReliefComplement(patches: readonly SurfacePatch[]): Tile[] | null {
    if (!this.meshTiles.length) return [];
    const focusKey = this.focus?.key;
    if (
      this.complementPatchesRef === patches &&
      this.complementMeshRef === this.meshTiles &&
      this.complementFocusKey === focusKey
    ) {
      return this.complementCache;
    }
    const rootZ = this.roots[0].z;
    let maxPatchZ = rootZ;
    let maxMeshZ = rootZ;
    for (let i = 0; i < patches.length; i++) {
      if (patches[i].tile.z > maxPatchZ) maxPatchZ = patches[i].tile.z;
    }
    for (let i = 0; i < this.meshTiles.length; i++) {
      if (this.meshTiles[i].z > maxMeshZ) maxMeshZ = this.meshTiles[i].z;
    }
    if (maxPatchZ - maxMeshZ > TERRAIN_COMPLEMENT_MAX_ZOOM_GAP) {
      this.complementPatchesRef = patches;
      this.complementMeshRef = this.meshTiles;
      this.complementFocusKey = focusKey;
      this.complementCache = null;
      return null;
    }
    const patchSet = new Set<string>();
    const hasPatchBelow = new Set<string>();
    for (let i = 0; i < patches.length; i++) {
      const t = patches[i].tile;
      patchSet.add(`${t.z}/${t.x}/${t.y}`);
      let z = t.z - 1;
      let x = Math.floor(t.x / 2);
      let y = Math.floor(t.y / 2);
      while (z >= rootZ) {
        const key = `${z}/${x}/${y}`;
        if (hasPatchBelow.has(key)) break;
        hasPatchBelow.add(key);
        z--;
        x = Math.floor(x / 2);
        y = Math.floor(y / 2);
      }
    }

    const isCoveredByPatchOrAncestor = (node: Tile): boolean => {
      if (patchSet.has(node.key)) return true;
      let z = node.z - 1;
      let x = Math.floor(node.x / 2);
      let y = Math.floor(node.y / 2);
      while (z >= rootZ) {
        if (patchSet.has(`${z}/${x}/${y}`)) return true;
        z--;
        x = Math.floor(x / 2);
        y = Math.floor(y / 2);
      }
      return false;
    };

    // 确认实时 3D 补丁是否仍承载当前光学焦点：若仍覆盖焦点，则始终保活 3D 地形，防止远景粗块拆分溢出导致整屏压平闪动。
    const focus = this.focus;
    const focusCovered = focus
      ? isCoveredByPatchOrAncestor(focus) || hasPatchBelow.has(focus.key)
      : this.meshTiles.some((t) => isCoveredByPatchOrAncestor(t) || hasPatchBelow.has(t.key));

    const complement: Tile[] = [];
    const seenComplement = new Set<string>();
    let limitReached = false;

    const collectUncovered = (node: Tile): void => {
      if (limitReached || isCoveredByPatchOrAncestor(node)) return;
      if (!hasPatchBelow.has(node.key)) {
        if (!seenComplement.has(node.key)) {
          if (complement.length >= TERRAIN_COMPLEMENT_LIMIT) {
            limitReached = true;
            return;
          }
          seenComplement.add(node.key);
          complement.push(node);
        }
        return;
      }
      const childZ = node.z + 1;
      const baseX = node.x * 2;
      const baseY = node.y * 2;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          collectUncovered(tile(childZ, baseX + dx, baseY + dy));
          if (limitReached) return;
        }
      }
    };

    // meshTiles 已由 unifiedCover 按屏内可见与距焦点由近及远排序，优先填补前景外缘缺口。
    for (let i = 0; i < this.meshTiles.length && !limitReached; i++) {
      collectUncovered(this.meshTiles[i]);
    }

    const result = limitReached && !focusCovered ? null : complement;
    this.complementPatchesRef = patches;
    this.complementMeshRef = this.meshTiles;
    this.complementFocusKey = focusKey;
    this.complementCache = result;
    return result;
  }

  /**
   * 编码与实时 3D 地形补丁严格不重叠的外缘补集瓦片，借用缓存中最近的影像纹理填补快速拉远过渡帧的空白边角。
   * @param pass 共享的场景几何通道。
   * @param style 当前帧投影与相机。
   * @param opacity 图层不透明度。
   * @param complement `resolveReliefComplement` 返回的不重叠缺失叶瓦片列表。
   * @param harmonics 墨卡托极区二阶谐波系数（可选）。
   * @example this.encodeReliefComplement(pass, style, 1, complement, harmonics)
   */
  private encodeReliefComplement(
    pass: GPURenderPassEncoder,
    style: UnifiedStyle,
    opacity: number,
    complement: readonly Tile[],
    harmonics?: Float32Array,
  ): void {
    const rootZ = this.roots[0].z;
    const usedFallbacks = new Set<string>();
    for (let i = 0; i < complement.length; i++) {
      const leaf = complement[i];
      let level = Math.min(leaf.z, this.source.maxZoom);
      let matched: Tile | undefined;
      let entry: Resident | undefined;
      for (; level >= rootZ; level--) {
        const span = 2 ** (leaf.z - level);
        const ax = Math.floor(leaf.x / span);
        const ay = Math.floor(leaf.y / span);
        const key = `${level}/${ax}/${ay}`;
        const hit = this.touchCache(key);
        if (hit) {
          matched = tile(level, ax, ay);
          entry = hit;
          break;
        }
      }
      if (!matched || !entry) continue;
      if (matched.z === leaf.z && matched.x === leaf.x && matched.y === leaf.y) {
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      } else {
        usedFallbacks.add(leaf.key);
        const patch = this.acquireFallbackPatch(leaf, matched);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, patch, false, harmonics)) {
          this.drawn++;
        }
      }
    }
    if (this.fallbackPatches.size > FALLBACK_PATCH_LIMIT) {
      for (const [key, patch] of this.fallbackPatches) {
        if (this.fallbackPatches.size <= FALLBACK_PATCH_LIMIT) break;
        if (usedFallbacks.has(key)) continue;
        this.fallbackPatches.delete(key);
        this.releaseFallbackPatch(patch);
      }
    }
  }

  /**
   * 释放单个平坦回退补丁持有的 L1 顶点缓冲与独立帧 Uniform 缓冲。
   * @param patch 待释放的回退补丁。
   * @example this.releaseFallbackPatch(patch)
   */
  private releaseFallbackPatch(patch: SurfacePatch): void {
    if (patch.vertices) {
      this.options.services.bufferPool.release(patch.vertices);
      patch.vertices = undefined;
    }
    if (patch.frame) {
      this.options.services.bufferPool.release(patch.frame.uniform);
      patch.frame = undefined;
    }
  }

  /**
   * 释放全部缓存的平坦回退补丁，确保重建、挂起与销毁时零显存泄漏。
   * @example this.clearFallbackPatches()
   */
  private clearFallbackPatches(): void {
    for (const patch of this.fallbackPatches.values()) {
      this.releaseFallbackPatch(patch);
    }
    this.fallbackPatches.clear();
  }

  /**
   * 快速检测某未缓存叶瓦片下方 `depthLeft` 层内是否存在任意已缓存的更细子孙瓦片。
   * @param coord 候选父瓦片。
   * @param depthLeft 允许向下探测的最大层数。
   * @returns 存在至少一块已缓存子孙时返回 `true`。
   * @example this.hasCachedDescendantWithin(leaf, 3)
   */
  private hasCachedDescendantWithin(coord: Tile, depthLeft: number): boolean {
    if (this.cache.has(coord.key)) return true;
    if (depthLeft <= 0 || coord.z >= this.source.maxZoom) return false;
    const childZ = coord.z + 1;
    const baseX = coord.x * 2;
    const baseY = coord.y * 2;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        if (this.hasCachedDescendantWithin(tile(childZ, baseX + dx, baseY + dy), depthLeft - 1)) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * 渐进保留部分或全部已缓存子孙瓦片：仅展开下方确有缓存子孙的象限，其余象限以单块回退叶兜底，
   * 保证数学上严格不重叠，同时彻底杜绝拉远时因 4 个象限缺 1 块就丢弃其余 3 块清晰影像。
   * @param coord 待展开的目标叶瓦片。
   * @param depthLeft 允许继续向下展开的最大深度。
   * @param out 收集不重叠有效叶节点的输出列表。
   * @param extraBudget 剩余可用的额外展开叶预算（每次 1→4 展开消耗 3）。
   * @returns 消耗后剩余的额外展开叶预算。
   * @example this.expandCachedDescendants(leaf, 3, out, 64)
   */
  private expandCachedDescendants(coord: Tile, depthLeft: number, out: Tile[], extraBudget: number): number {
    if (this.cache.has(coord.key) || depthLeft <= 0 || coord.z >= this.source.maxZoom || extraBudget < 3) {
      out.push(coord);
      return extraBudget;
    }
    if (!this.hasCachedDescendantWithin(coord, depthLeft)) {
      out.push(coord);
      return extraBudget;
    }
    let remaining = extraBudget - 3;
    const childZ = coord.z + 1;
    const baseX = coord.x * 2;
    const baseY = coord.y * 2;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        remaining = this.expandCachedDescendants(
          tile(childZ, baseX + dx, baseY + dy),
          depthLeft - 1,
          out,
          remaining,
        );
      }
    }
    return remaining;
  }

  /**
   * 解析并编码 2.5D/3D 透视视图的不重叠四叉树渐进绘制集合：
   * - 若某已缓存内部祖先下没有任何更细的已缓存子孙，直接原生绘制该祖先一次（零额外几何、零重复纹理调用）。
   * - 若某分支已有更细的清晰瓦片驻留，则仅对同分支下尚未到达的叶节点以轻量回退补丁借用祖先 UV 子矩形，
   *   实现数学上严格的零重叠、零 Z-fighting、单块到达即提锐与拉远局部清晰象限零丢失。
   * @param pass 共享的场景几何通道。
   * @param style 当前帧投影与相机。
   * @param opacity 图层不透明度。
   * @param harmonics 墨卡托极区二阶谐波系数（可选）。
   * @example this.encodePerspective(pass, style, 1, harmonics)
   */
  private encodePerspective(
    pass: GPURenderPassEncoder,
    style: UnifiedStyle,
    opacity: number,
    harmonics?: Float32Array,
  ): void {
    const rootZ = this.roots[0].z;
    const effectiveLeaves: Tile[] = [];
    let extraBudget = Math.max(0, PERSPECTIVE_LEAF_CAP - this.desired.length);
    for (const leaf of this.desired) {
      if (this.cache.has(leaf.key)) {
        effectiveLeaves.push(leaf);
      } else {
        extraBudget = this.expandCachedDescendants(leaf, DESCENDANT_REUSE_DEPTH, effectiveLeaves, extraBudget);
      }
    }

    // 构造从世界根层到有效叶节点的最小前缀四叉树，并标记拥有更细缓存子孙的内部祖先。
    const childrenByNode = new Map<string, Tile[]>();
    const childKeysByNode = new Map<string, Set<string>>();
    const hasCachedDescendant = new Set<string>();
    const touchedRoots = new Set<string>();
    let anyCachedBelowRoots = false;

    for (const leaf of effectiveLeaves) {
      let cur = leaf;
      let seenCachedBelow = this.cache.has(leaf.key);
      if (seenCachedBelow && leaf.z > rootZ) anyCachedBelowRoots = true;
      while (cur.z > rootZ) {
        const parent = tile(cur.z - 1, Math.floor(cur.x / 2), Math.floor(cur.y / 2));
        let kids = childrenByNode.get(parent.key);
        let kidKeys = childKeysByNode.get(parent.key);
        if (!kids || !kidKeys) {
          kids = [];
          kidKeys = new Set<string>();
          childrenByNode.set(parent.key, kids);
          childKeysByNode.set(parent.key, kidKeys);
        }
        if (!kidKeys.has(cur.key)) {
          kidKeys.add(cur.key);
          kids.push(cur);
        }
        if (seenCachedBelow) {
          hasCachedDescendant.add(parent.key);
        }
        if (this.cache.has(parent.key)) {
          seenCachedBelow = true;
          if (parent.z > rootZ) anyCachedBelowRoots = true;
        }
        cur = parent;
      }
      touchedRoots.add(cur.key);
    }

    this.frameResident.clear();
    // 冷启动或缓存中仅有根层时直接提交完整世界根矩阵，保持零额外几何与全球完整兜底。
    if (!anyCachedBelowRoots) {
      for (const root of this.roots) {
        const entry = this.cache.get(root.key);
        if (!entry) continue;
        this.frameResident.add(root.key);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      }
      return;
    }

    const plan: PerspectiveDrawItem[] = [];
    const emit = (node: Tile, nearestCached: Tile): void => {
      const isCached = this.cache.has(node.key);
      const anc = isCached ? node : nearestCached;
      const kids = childrenByNode.get(node.key);
      if (!kids || kids.length === 0) {
        if (isCached) {
          plan.push({ kind: 'resident', tile: node });
        } else {
          plan.push({ kind: 'fallback', tile: node, ancestor: anc });
        }
        return;
      }
      if (isCached && !hasCachedDescendant.has(node.key)) {
        // 本子树内无任何更细缓存块，直接绘制本已缓存祖先一次即可完整覆盖且零重叠。
        plan.push({ kind: 'resident', tile: node });
        return;
      }
      for (const child of kids) {
        emit(child, anc);
      }
    };

    for (const root of this.roots) {
      if (!touchedRoots.has(root.key)) continue;
      emit(root, root);
    }

    const usedFallbacks = new Set<string>();
    for (const item of plan) {
      if (item.kind === 'resident') {
        const entry = this.touchCache(item.tile.key);
        if (!entry) continue;
        this.frameResident.add(item.tile.key);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      } else {
        const entry = this.touchCache(item.ancestor.key);
        if (!entry) continue;
        this.frameResident.add(item.ancestor.key);
        usedFallbacks.add(item.tile.key);
        const patch = this.acquireFallbackPatch(item.tile, item.ancestor);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, patch, false, harmonics)) {
          this.drawn++;
        }
      }
    }

    // 超出 LRU 上限时淘汰本帧未使用的最旧平坦回退补丁，控制显存有界。
    if (this.fallbackPatches.size > FALLBACK_PATCH_LIMIT) {
      for (const [key, patch] of this.fallbackPatches) {
        if (this.fallbackPatches.size <= FALLBACK_PATCH_LIMIT) break;
        if (usedFallbacks.has(key)) continue;
        this.fallbackPatches.delete(key);
        this.releaseFallbackPatch(patch);
      }
    }
    // 本帧已将 frameResident 刷新为精确在用集合；若总缓存超限，立即回收上一视角的陈旧纹理。
    if (this.bytes > CACHE_BYTES) {
      this.evictCache();
    }
  }

  /**
   * 递归绘制 2D 缺失屏内瓦片：拉远时优先复用下方已缓存的清晰子象限（深度不超过 `depthLeft`），
   * 对真正无子孙缓存的矩形区域查找最近已缓存祖先并按精确亚像素边界裁剪绘制，实现零重叠、零接缝、零黑洞。
   * @param pass 共享的场景几何通道。
   * @param style 当前正交视口及相机。
   * @param opacity 图层不透明度。
   * @param coord 尚未驻留的规范目标或子象限瓦片。
   * @param depthLeft 允许向下复用缓存子孙的最大深度。
   * @param harmonics 墨卡托极区二阶谐波系数（可选）。
   * @example this.drawPlanarMissing(pass, style, 1, coord, 2, harmonics)
   */
  private drawPlanarMissing(
    pass: GPURenderPassEncoder,
    style: UnifiedStyle,
    opacity: number,
    coord: Tile,
    depthLeft: number,
    harmonics?: Float32Array,
  ): void {
    if (depthLeft > 0 && coord.z < this.source.maxZoom && this.hasCachedDescendantWithin(coord, depthLeft)) {
      const childZ = coord.z + 1;
      const baseX = coord.x * 2;
      const baseY = coord.y * 2;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const child = tile(childZ, baseX + dx, baseY + dy);
          const hit = this.touchCache(child.key);
          if (hit) {
            this.frameResident.add(child.key);
            if (hit.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
              this.drawn++;
            }
          } else {
            this.drawPlanarMissing(pass, style, opacity, child, depthLeft - 1, harmonics);
          }
        }
      }
      return;
    }
    for (let z = coord.z - 1; z >= this.roots[0].z; z--) {
      const factor = 2 ** (coord.z - z);
      const ancKey = z + '/' + Math.floor(coord.x / factor) + '/' + Math.floor(coord.y / factor);
      const parent = this.touchCache(ancKey);
      if (!parent) continue;
      this.frameResident.add(ancKey);
      this.drawGap(pass, style, opacity, coord, parent);
      return;
    }
  }

  /**
   * 编码 2D 正交视图的无重叠渐进瓦片集合：
   * - 稳态全部就绪：直接按规范顺序提交，零裁剪与额外遍历开销；
   * - 0 块屏内细节就绪（缩放首帧或大幅平移离开缓存）：直接提交完整统一祖先矩阵，零 scissor 开销；
   * - 部分就绪 / 局部缺失（缩放加载中、平移缺口、解码失败或 404/`&n=z` 缺块）：已就绪块立即清晰上屏，
   *   屏外未就绪预取块直接跳过，屏内缺口优先复用拉远清晰子块否则用精确亚像素 `drawGap()` 补齐。
   * @param pass 共享的场景几何通道。
   * @param style 当前帧正交投影与相机。
   * @param opacity 图层不透明度。
   * @param harmonics 墨卡托极区二阶谐波系数（可选）。
   * @example this.encodePlanar(pass, style, 1, harmonics)
   */
  private encodePlanar(
    pass: GPURenderPassEncoder,
    style: UnifiedStyle,
    opacity: number,
    harmonics?: Float32Array,
  ): void {
    this.frameResident.clear();
    if (!this.desired.length || this.desired === this.roots || this.source.maxZoom === this.roots[0].z) {
      const set = this.visible.length ? this.visible : this.roots;
      for (const coord of set) {
        const entry = this.touchCache(coord.key);
        if (!entry) continue;
        this.frameResident.add(coord.key);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      }
      return;
    }

    const fallback = this.visible.length && this.visible !== this.desired ? this.visible : this.roots;
    const fallbackValid = fallback.length > 0 && fallback.every((t) => this.cache.has(t.key));
    const fallbackZ = fallbackValid ? fallback[0].z : -1;

    let allResident = true;
    let hasVisibleDetail = !fallbackValid;
    const hasSplit = this.planarVisibleKeys.size > 0;
    for (const coord of this.desired) {
      const inCache = this.cache.has(coord.key);
      if (!inCache) {
        allResident = false;
      }
      if (!hasVisibleDetail && (!hasSplit || this.planarVisibleKeys.has(coord.key))) {
        if (
          inCache ||
          this.hasCachedDescendantWithin(coord, PLANAR_DESCENDANT_REUSE_DEPTH) ||
          this.nearestCachedLevel(coord) > fallbackZ
        ) {
          hasVisibleDetail = true;
        }
      }
    }

    if (allResident) {
      for (const coord of this.desired) {
        const entry = this.touchCache(coord.key);
        if (!entry) continue;
        this.frameResident.add(coord.key);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      }
      return;
    }

    if (!hasVisibleDetail) {
      for (const coord of fallback) {
        const entry = this.touchCache(coord.key);
        if (!entry) continue;
        this.frameResident.add(coord.key);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      }
      return;
    }

    for (const coord of this.desired) {
      const entry = this.touchCache(coord.key);
      if (entry) {
        this.frameResident.add(coord.key);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      } else if (!hasSplit || this.planarVisibleKeys.has(coord.key)) {
        this.drawPlanarMissing(pass, style, opacity, coord, PLANAR_DESCENDANT_REUSE_DEPTH, harmonics);
      }
    }

    if (this.bytes > CACHE_BYTES) {
      this.evictCache();
    }
  }

  /**
   * 判定一组驻留瓦片是否完整覆盖当前 2.5D/3D 视口内全部可见地面，含天空地平线与球体边缘。
   * @param tiles 候选无重叠驻留瓦片集合。
   * @param style 当前帧相机与投影参数。
   * @returns 全部可见采样点均被命中且至少命中一处地面时返回 true。
   * @example this.coversViewport(this.bridgeTiles, style)
   */
  private coversViewport(tiles: readonly Tile[], style: UnifiedStyle): boolean {
    if (!tiles.length) return false;
    for (const coord of tiles) {
      if (!this.cache.has(coord.key)) return false;
    }
    const { scheme } = this.source;
    const width = style.width, height = style.height;
    const cx = width / 2, cy = height / 2;
    const baseZ = tiles[0].z;
    let uniform = true;
    for (let i = 1; i < tiles.length; i++) {
      if (tiles[i].z !== baseZ) { uniform = false; break; }
    }
    const nxBase = uniform ? scheme.numX(baseZ) : 0;
    const nyBase = uniform ? scheme.numY(baseZ) : 0;
    let hits = 0;

    for (let gy = 0; gy <= BRIDGE_GRID_STEPS; gy++) {
      const sy = (gy / BRIDGE_GRID_STEPS) * height;
      for (let gx = 0; gx <= BRIDGE_GRID_STEPS; gx++) {
        const sx = (gx / BRIDGE_GRID_STEPS) * width;
        let hitLon = 0, hitLat = 0, hasHit = false;
        const direct = style.view.unproject(sx, sy, this.nearPoint);
        if (direct) {
          hitLon = direct[0];
          hitLat = direct[1];
          hasHit = true;
        } else {
          // 射线落入天空或球体边缘外侧时，从视口中心向外二分定位最远可见地平线/球缘。
          let inner = 0, outer = 1;
          for (let step = 0; step < BRIDGE_BISECT_STEPS; step++) {
            const mid = (inner + outer) / 2;
            const probe = style.view.unproject(cx + (sx - cx) * mid, cy + (sy - cy) * mid, this.nearPoint);
            if (probe) {
              inner = mid;
              hitLon = probe[0];
              hitLat = probe[1];
              hasHit = true;
            } else {
              outer = mid;
            }
          }
        }
        if (!hasHit || !Number.isFinite(hitLon) || !Number.isFinite(hitLat)) continue;
        // 墨卡托影像止于 ±85.051°，极冠由地理底图负责；若射线越过极缘则要求极缘所在行已覆盖。
        const checkLat = !this.options.geographic && Math.abs(hitLat) > MAX_LATITUDE
          ? Math.sign(hitLat) * (MAX_LATITUDE - MERCATOR_POLE_EPSILON)
          : hitLat;
        const lon = hitLon - 360 * Math.floor((hitLon + 180) / 360);
        hits++;
        let covered = false;
        if (uniform) {
          const tx = ((Math.floor(scheme.lngX(lon, baseZ)) % nxBase) + nxBase) % nxBase;
          const ty = Math.min(nyBase - 1, Math.max(0, Math.floor(scheme.latY(checkLat, baseZ))));
          for (let i = 0; i < tiles.length; i++) {
            if (tiles[i].x === tx && tiles[i].y === ty) { covered = true; break; }
          }
        } else {
          for (let i = 0; i < tiles.length; i++) {
            const t = tiles[i];
            const nx = scheme.numX(t.z), ny = scheme.numY(t.z);
            const tx = ((Math.floor(scheme.lngX(lon, t.z)) % nx) + nx) % nx;
            const ty = Math.min(ny - 1, Math.max(0, Math.floor(scheme.latY(checkLat, t.z))));
            if (t.x === tx && t.y === ty) { covered = true; break; }
          }
        }
        if (!covered) return false;
      }
    }
    return hits > 0;
  }

  /**
   * 在首代地形网格构建完成前，选取一组完整且无重叠的双网格驻留瓦片进行无缝桥接绘制。
   * 优先顺序：当前已全部驻留的新视角目标 > 仍完整覆盖视口的精细 2D 快照 > 完整祖先层或世界根层。
   * @param pass 共享的场景几何通道。
   * @param style 当前帧投影与相机。
   * @param opacity 图层不透明度。
   * @example this.encodeBridge(pass, style, 1)
   */
  private encodeBridge(pass: GPURenderPassEncoder, style: UnifiedStyle, opacity: number): void {
    const visibleReady = this.visible.length > 0 && this.visible.every(t => this.cache.has(t.key));
    let selected: readonly Tile[];
    if (visibleReady && this.visible === this.desired && this.visible !== this.roots) {
      selected = this.visible;
    } else if (
      this.bridgeTiles.length > 0 &&
      (!visibleReady || this.visible === this.roots || (this.bridgeTiles[0]?.z ?? 0) >= (this.visible[0]?.z ?? 0)) &&
      this.coversViewport(this.bridgeTiles, style)
    ) {
      selected = this.bridgeTiles;
    } else {
      selected = visibleReady ? this.visible : this.roots;
    }
    // 双网格顶点已内置墨卡托与 WGS84 坐标，单组完整瓦片直接随 curvature/perspective 平滑倾斜与弯曲。
    const harmonics = !this.options.geographic ? this.polarHarmonics : undefined;
    for (const coord of selected) {
      const entry = this.cache.get(coord.key);
      if (entry && entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
        this.drawn++;
      }
    }
  }

  /**
   * 将祖先限制在缺失子瓦片的屏幕矩形，防止覆盖已就绪的同层邻块或重复混合透明影像。
   * @param pass 共享的场景几何通道。
   * @param style 当前正交视口及相机。
   * @param opacity 图层不透明度。
   * @param child 尚未加载的规范瓦片。
   * @param parent 缓存中的最近祖先。
   * @example this.drawGap(pass, style, 1, child, parent)
   */
  private drawGap(pass: GPURenderPassEncoder, style: UnifiedStyle, opacity: number, child: Tile, parent: Resident): void {
    const { view, viewport } = style;
    const width = viewport?.physicalWidth ?? style.width, height = viewport?.physicalHeight ?? style.height;
    const span = view.planarWorldSpan;
    if (!span || !width || !height) return;

    // 地理 TMS 的行高按纬度等分，必须先转墨卡托。屏幕边界按物理像素中心取整。
    const { x, y, z } = child, scheme = this.source.scheme;
    const top = this.options.geographic ? WebMercator.latY(scheme.yLat(y, z), 0) : y / scheme.numY(z);
    const bottom = this.options.geographic ? WebMercator.latY(scheme.yLat(y + 1, z), 0) : (y + 1) / scheme.numY(z);
    const cy = 0.5 - view.origin[1] / EARTH_CIRCUMFERENCE;
    const scaleY = height / style.height * style.width / span;
    const y0 = Math.max(0, rasterEdge(height / 2 + (top - cy) * scaleY));
    const y1 = Math.min(height, rasterEdge(height / 2 + (bottom - cy) * scaleY));
    if (y1 <= y0) return;

    // 同一个规范列可能位于日期线对侧，或同时出现在多个世界副本中。
    const n = scheme.numX(z);
    const left = 0.5 + view.origin[0] / EARTH_CIRCUMFERENCE - span / 2;
    const first = Math.floor(left - (x + 1) / n) + 1;
    const end = Math.ceil(left + span - x / n);
    for (let k = first; k < end; k++) {
      const x0 = Math.max(0, rasterEdge((x / n + k - left) * width / span));
      const x1 = Math.min(width, rasterEdge(((x + 1) / n + k - left) * width / span));
      if (x1 <= x0) continue;
      pass.setScissorRect(x0, y0, x1 - x0, y1 - y0);
      try {
        if (parent.draw.encode(pass, style, 0, opacity, false)) this.drawn++;
      } finally {
        // 后续瓦片和要素共用同一个 RenderPass，异常时也必须解除裁剪。
        pass.setScissorRect(0, 0, width, height);
      }
    }
  }

  /**
   * Drop obsolete detail work before a replacement can reuse the same key.
   * @param retain Optional new working set.
   * @example this.cancelDetails()
   */
  private cancelDetails(retain?: Set<string>): void {
    for (const [key, controller] of this.active) {
      if (retain?.has(key)) continue;
      this.active.delete(key);
      this.activeTiles.delete(key);
      controller.abort();
    }
    for (const [key, timer] of this.retries) {
      if (retain?.has(key)) continue;
      this.retries.delete(key);
      clearTimeout(timer);
    }
  }

  /**
   * Pause a hidden layer without discarding reusable imagery or its world roots.
   * @example raster.suspend()
   * @stability internal
   */
  suspend(): void {
    this.cancelDetails();
    this.frameResident.clear();
    this.planarVisibleKeys.clear();
    this.visiblePromotedKeys.clear();
    this.heldReliefParents.clear();
    this.complementPatchesRef = undefined;
    this.complementMeshRef = undefined;
    this.complementFocusKey = undefined;
    this.complementCache = [];
    this.clearFallbackPatches();
    this.flatBridge = false;
    this.bridgeTiles = [];
    this.focus = undefined;
    this.previous.fill(NaN);
    this.desired = [];
    this.downloadOrder = [];
  }

  /**
   * Release the layer's own resources and cancel network, decode and retry lifetimes.
   * @example raster.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation?.abort();
    this.polarReadback?.abort();
    this.polarReadback = undefined;
    this.polarHarmonics.fill(0);
    this.relief?.destroy();
    this.relief = undefined;
    this.terrainRenderer?.destroy();
    this.terrainRenderer = undefined;
    this.resolvedTerrainPipeline = undefined;
    this.terrainPipelinePending = undefined;
    this.cancelDetails();
    this.requests.cancelAll();
    this.clearFallbackPatches();
    this.missing.clear();
    this.frameResident.clear();
    this.planarVisibleKeys.clear();
    this.visiblePromotedKeys.clear();
    this.heldReliefParents.clear();
    this.complementPatchesRef = undefined;
    this.complementMeshRef = undefined;
    this.complementFocusKey = undefined;
    this.complementCache = [];
    for (const resident of this.cache.values()) resident.draw.destroy();
    this.cache.clear();
    this.flatBridge = false;
    this.bridgeTiles = [];
    this.pinned.clear();
    this.draped.clear();
    this.bound = undefined;
    this.visible = this.desired = this.downloadOrder = [];
    this.drawn = this.bytes = 0;
  }
}
