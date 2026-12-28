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
const CONCURRENCY = 8;
/** Standard per-host concurrency ceiling aligned with browser HTTP connection budgets. */
const MAX_PER_HOST = 6;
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
/** Minimum zoom gap between desired leaf and nearest cached ancestor before preloading a stepping-stone ancestor. */
const STEPPING_STONE_GAP = 4;
/** Levels above a focal desired leaf used to pick a single regional stepping-stone covering the screen during rapid zoom. */
const STEPPING_STONE_OFFSET = 4;
/** Maximum stepping-stone ancestors queued per pump so focal detail downloads are never starved. */
const STEPPING_STONE_LIMIT = 2;
/** Maximum child depth reused on slight zoom-out/tilt to avoid detail regressions (Cesium canRenderWithoutLosingDetail). */
const DESCENDANT_REUSE_DEPTH = 2;
/** Cap extra retained in-flight ancestor/child tiles during rapid tilt oscillation so fresh focal requests still run. */
const RETAINED_INFLIGHT_LIMIT = 4;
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
  private readonly requests = createRequestScheduler({ maxConcurrent: CONCURRENCY, maxPerHost: MAX_PER_HOST }, createErrorRecovery());
  private readonly roots: Tile[] = [];
  private readonly cache = new Map<string, Resident>();
  private readonly active = new Map<string, AbortController>();
  /** Tile coordinates mirroring `active` so tilt oscillation can retain in-flight ancestors/children. */
  private readonly activeTiles = new Map<string, Tile>();
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
  /** Bounded LRU of permanently unavailable detail tile keys so 404/&n=z leaves fall back to parents immediately. */
  private readonly missing = new Set<string>();
  /** Cached lightweight flat dual-grid patches for non-overlapping perspective fallback leaves. */
  private readonly fallbackPatches = new Map<string, SurfacePatch>();
  /** Cached tile keys referenced by the latest perspective progressive draw, protected from LRU eviction. */
  private readonly perspectiveResident = new Set<string>();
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
  private visible: Tile[] = [];
  /** 同级平移尚未载入的子瓦片与借用的祖先，资源仍由 cache 统一管理。 */
  private readonly panParents = new Map<string, Resident>();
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

  /** Level of the active imagery grid, including locally filled gaps during a pan or 3D progressive load.
   * @returns XYZ level, or null if the layer has not loaded yet.
   * @example raster.imageryLevel @stability internal
   */
  get imageryLevel(): number | null {
    if (this.perspectiveMode && this.desired.length) {
      let best = -1;
      for (const coord of this.desired) {
        const z = this.nearestCachedLevel(coord);
        if (z > best) best = z;
      }
      if (best >= 0) return best;
    }
    return (this.panParents.size ? this.desired : this.visible)[0]?.z ?? null;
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
   * @returns New resident tile.
   * @example await this.load(coord, controller)
   */
  private async load(coord: Tile, controller: AbortController, cached?: Blob): Promise<Resident> {
    const { device, workers, pipeline, services } = this.options;
    const id = 'unified-raster-' + ++nextJob;
    const { signal } = controller;
    signal.throwIfAborted();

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
        id, priority: this.ready ? 'normal' : 'high', url: tileUrl(this.source, coord.z, coord.x, coord.y),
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
      id, type: 'custom', priority: this.ready ? 1 : 5, input: { operation: 'dual-grid', options },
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
    const lane = async (): Promise<void> => {
      while (index < work.length) {
        const coord = work[index++];
        const result = await this.load(coord, controller, this.cache.get(coord.key)?.blob);
        if (controller.signal.aborted) { result.draw.destroy(); controller.signal.throwIfAborted(); }
        staged.set(coord.key, result);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, work.length) }, lane));
      controller.signal.throwIfAborted();
      for (const entry of this.cache.values()) entry.draw.destroy();
      this.cache.clear();
      this.clearFallbackPatches();
      this.missing.clear();
      this.perspectiveResident.clear();
      this.draped.clear();
      this.bound = undefined;
      this.bytes = 0;
      for (const [key, entry] of staged) {
        this.cache.set(key, entry);
        this.bytes += entry.bytes;
      }
      staged.clear();
      this.panParents.clear();
      this.flatBridge = false;
      this.bridgeTiles = [];
      this.visible = visible;
      this.desired = visible;
      this.ready = true;
      if (!this.options.geographic) this.refreshPolarHarmonics();
    } catch (cause) {
      controller.abort();
      for (const entry of staged.values()) entry.draw.destroy();
      throw cause;
    } finally {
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
   * @returns Wrapped, non-overlapping target tiles.
   * @example this.cover(179.8, 52, 8, style)
   */
  private cover(lon: number, lat: number, zoom: number, style: UnifiedStyle, limit = this.source.maxZoom): Tile[] {
    const { scheme } = this.source;
    const base = this.roots[0].z;
    let z = Math.min(limit, Math.floor(zoom) + (this.options.geographic ? 0 : 1));
    if (z <= base) return this.roots;
    const ideal = z;
    // Curved 3D/morph terrain — and close-up curved views over either pole — need 3D
    // frustum AABBs and horizon culling; 9-point lon/lat unwrapping around ±90° can drop
    // a 90° longitude wedge when the pole sits inside the viewport.
    if (style.perspective > 0 && style.curvature > 0 &&
        (style.terrain || (!this.options.geographic && Math.abs(lat) >= MAX_LATITUDE - 1))) {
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
      // A single far corner may see sky or kilometres of horizon. Once a
      // uniform grid costs more than one level of detail, refine locally.
      if (style.perspective > 0 && (style.curvature > 0 || style.terrain) && (globe || z < ideal - 1)) {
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
        if (!this.cache.has(key)) continue;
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
    const planarPan = p[5] === 0 && p[6] === 0 && style.view.planarWorldSpan > 0;
    this.perspectiveMode = style.perspective > 0;
    p[0] = lon; p[1] = lat; p[2] = zoom; p[3] = style.width; p[4] = style.height;
    p[5] = style.curvature; p[6] = style.perspective;
    p[7] = matrix[0]; p[8] = matrix[4]; p[9] = matrix[9]; p[10] = matrix[5];
    p[11] = Number(!!style.terrain);

    // Even when imagery stops at z2, a pitched view still needs fine terrain.
    // Cap the requested images only after deciding the non-overlapping mesh set.
    const relief = style.terrain && style.perspective > 0;
    const cover = this.cover(lon, lat, zoom, style, relief ? 24 : this.source.maxZoom);
    this.meshTiles = cover;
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
    if (relief && target !== this.roots) {
      // Rectangular covers are scanned north-to-south. Start the focal request
      // first, without reordering the mesh array that defines shared edges.
      const { scheme } = this.source;
      const center = lon - 360 * Math.floor((lon + 180) / 360);
      const index = target.findIndex(t => t.x === Math.floor(scheme.lngX(center, t.z)) &&
        t.y === Math.floor(scheme.latY(lat, t.z)));
      if (index > 0) {
        target = target.slice();
        target.unshift(...target.splice(index, 1));
      }
    }
    if ((!this.panParents.size || planarPan) && target.length === this.desired.length &&
        target.every((t, i) => this.desired[i].key === t.key)) return;
    // 快速平移可能短暂离开全部缓存。保持已就绪的层级，折返时可立即复用细图。
    const keepDetail = planarPan && target[0].z === this.imageryLevel;
    this.panParents.clear();
    this.desired = target;
    this.pinned.clear();
    for (const coord of this.roots) this.pinned.add(coord.key);
    // 2D→2.5D/3D 首代地形尚未发布期间钉住上次完整 2D 瓦片，防止在加载新视角瓦片时被 LRU 淘汰。
    if (this.flatBridge && this.bridgeTiles.length && (relief || (this.relief && !this.relief.patches.length))) {
      for (const coord of this.bridgeTiles) this.pinned.add(coord.key);
    }
    for (const coord of target) {
      this.pinned.add(coord.key);
      const cached = this.cache.get(coord.key);
      if (cached) { this.cache.delete(coord.key); this.cache.set(coord.key, cached); }
      else if (keepDetail) {
        // 只有同级平移可以分区更新。冷启动和更换层级仍原子地替换完整覆盖。
        for (let z = coord.z - 1; z >= this.roots[0].z; z--) {
          const factor = 2 ** (coord.z - z);
          const key = z + '/' + Math.floor(coord.x / factor) + '/' + Math.floor(coord.y / factor);
          const parent = this.cache.get(key);
          if (!parent) continue;
          this.panParents.set(coord.key, parent);
          this.pinned.add(key);
          break;
        }
      }
    }
    // 透视 2.5D/3D 模式下，中键上下变倾角或连续缩放会微调目标集合；保留少量作为新目标
    // 祖先或直接子块的在途下载，避免同一 quadkey 被反复中止重发，同时保证远距跳转立即取消。
    let retain = this.pinned;
    if (this.perspectiveMode && this.activeTiles.size > 0) {
      let retainedExtra = 0;
      for (const [key, activeTile] of this.activeTiles) {
        if (this.pinned.has(key)) continue;
        if (retainedExtra >= RETAINED_INFLIGHT_LIMIT) break;
        if (target.some((leaf) => isAncestorOrNearChild(activeTile, leaf))) {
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
   * immediately instead of blocking for 30s; rapid 3D zoom jumps also preload a compact regional
   * stepping-stone ancestor ahead of distant horizon tiles.
   * @example this.pump()
   */
  private pump(): void {
    if (this.disposed || this.generation) return;
    let complete = true;
    let cachedDesiredCount = 0;
    const promotedAncestors: Tile[] = [];
    const normalDownloads: Tile[] = [];
    const seenQueue = new Set<string>();

    for (const coord of this.desired) {
      const key = coord.key;
      if (this.cache.has(key)) {
        cachedDesiredCount++;
        continue;
      }
      if (this.missing.has(key)) {
        // 缺失的高缩放叶节点直接回退至最近未标记缺失的祖先，立即下载真实可用的次高层影像。
        const fallback = this.resolveNonMissingAncestor(coord);
        if (this.cache.has(fallback.key)) continue;
        complete = false;
        if (!seenQueue.has(fallback.key)) {
          seenQueue.add(fallback.key);
          promotedAncestors.push(fallback);
        }
        continue;
      }
      complete = false;
      if (!seenQueue.has(key)) {
        seenQueue.add(key);
        normalDownloads.push(coord);
      }
    }

    // 大跨度透视缩放冷启动（视口过半目标未缓存且距最近缓存祖先 >= 4 级）时，
    // 预先插入最多 2 块区域垫脚石祖先（约 coord.z - 4），~100 ms 内即消除 z=1 糊图。
    const steppingStones: Tile[] = [];
    if (
      this.perspectiveMode &&
      normalDownloads.length > 0 &&
      cachedDesiredCount < this.desired.length / 2
    ) {
      const base = this.roots[0].z;
      for (const coord of normalDownloads) {
        if (steppingStones.length >= STEPPING_STONE_LIMIT) break;
        const ancZ = this.nearestCachedLevel(coord);
        if (ancZ < 0 || coord.z - ancZ < STEPPING_STONE_GAP) continue;
        const stepZ = Math.max(
          base + 1,
          Math.min(coord.z - 2, Math.max(ancZ + 2, coord.z - STEPPING_STONE_OFFSET)),
        );
        if (stepZ <= ancZ || stepZ >= coord.z) continue;
        const span = 2 ** (coord.z - stepZ);
        const stone = tile(stepZ, Math.floor(coord.x / span), Math.floor(coord.y / span));
        if (this.cache.has(stone.key) || this.missing.has(stone.key) || seenQueue.has(stone.key)) continue;
        seenQueue.add(stone.key);
        steppingStones.push(stone);
      }
    }

    // 优先级顺序：404 替代父块 → 1~2 块大跨度垫脚石祖先 → 近到远常规前景/中景/远景叶节点。
    const workQueue = promotedAncestors.length || steppingStones.length
      ? [...promotedAncestors, ...steppingStones, ...normalDownloads]
      : normalDownloads;

    for (const coord of workQueue) {
      const key = coord.key;
      if (this.cache.has(key)) continue;
      if (this.active.size >= CONCURRENCY) break;
      if (this.active.has(key) || this.retries.has(key)) continue;
      const controller = new AbortController();
      this.active.set(key, controller);
      this.activeTiles.set(key, coord);
      void this.load(coord, controller).then(entry => {
        if (this.active.get(key) !== controller) { entry.draw.destroy(); return; }
        this.cache.set(key, entry);
        this.bytes += entry.bytes;
        if (this.relief || this.panParents.size || this.perspectiveMode) {
          // A single completed bitmap improves its own patch immediately in relief, 2D pan, and 2.5D/3D progressive modes.
          this.bound = undefined;
          this.options.dirty();
        }
      }).catch(cause => {
        if (this.active.get(key) !== controller || controller.signal.aborted) return;
        if (coord.z > this.roots[0].z && isMissingTileError(cause)) {
          // Permanent `&n=z`/404/empty leaf: mark missing without 30s retry lock so finally->pump() fetches parent immediately.
          this.markMissing(key);
          this.bound = undefined;
          this.options.dirty();
          return;
        }
        this.retries.set(key, setTimeout(() => {
          this.retries.delete(key);
          this.pump();
        }, RETRY_MS));
        if (this.relief || this.perspectiveMode) this.options.dirty();
        this.options.report(cause instanceof GeoForgeError ? cause : new GeoForgeError(
          GeoForgeErrorCode.TILE_LOAD_FAILED, 'Raster detail failed.', { key }, cause instanceof Error ? cause : undefined));
      }).finally(() => {
        if (this.active.get(key) !== controller) return;
        this.active.delete(key);
        this.activeTiles.delete(key);
        this.pump();
      });
    }
    for (const [key, resident] of this.cache) {
      if (this.bytes <= CACHE_BYTES) break;
      if (this.pinned.has(key) || this.draped.has(key) || this.perspectiveResident.has(key)) continue;
      this.cache.delete(key);
      this.bytes -= resident.bytes;
      resident.draw.destroy();
    }
    if (complete && this.visible !== this.desired) {
      this.panParents.clear();
      this.visible = this.desired;
      this.options.dirty();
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
    // 透视 2.5D/3D 非地形路径：使用四叉树渐进不重叠绘制（对标 Cesium QuadtreePrimitive），
    // 已就绪前景高清瓦片始终保持清晰，不因个别邻居或远景瓦片在途/404 而整球坍缩回 z=1。
    if (style.perspective > 0 && this.desired.length > 0 && this.source.maxZoom > this.roots[0].z) {
      this.encodePerspective(pass, style, opacity, harmonics);
    } else {
      for (const coord of this.panParents.size ? this.desired : this.visible) {
        const entry = this.cache.get(coord.key);
        if (entry) {
          if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) this.drawn++;
        } else {
          const parent = this.panParents.get(coord.key);
          if (parent) this.drawGap(pass, style, opacity, coord, parent);
        }
      }
    }
    if (this.drawn > 0) {
      this.flatBridge = true;
      // 仅记录完整无拼缝的精细 2D 覆盖，平移缺口或世界根层不覆盖已有清晰快照。
      if (!this.panParents.size && this.visible !== this.roots && this.visible.length > 0) {
        this.bridgeTiles = this.visible;
      }
    }
  }

  /**
   * 尝试将单个尚未缓存的叶瓦片向下展开为最多 `depthLeft` 层完整已缓存的子孙瓦片，
   * 对标 Cesium `canRenderWithoutLosingDetail`，防止轻微变倾角或拉远时丢失已渲染清晰细节。
   * @param coord 未缓存的目标叶瓦片。
   * @param depthLeft 允许向下检查的最大深度。
   * @param out 收集命中的已缓存子孙瓦片。
   * @returns 全部 4 个象限均被缓存完整覆盖时返回 `true`。
   * @example this.collectCachedDescendants(leaf, 2, out)
   */
  private collectCachedDescendants(coord: Tile, depthLeft: number, out: Tile[]): boolean {
    if (this.cache.has(coord.key)) {
      out.push(coord);
      return true;
    }
    if (depthLeft <= 0 || coord.z >= this.source.maxZoom) return false;
    const startLen = out.length;
    const childZ = coord.z + 1;
    const baseX = coord.x * 2;
    const baseY = coord.y * 2;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        if (!this.collectCachedDescendants(tile(childZ, baseX + dx, baseY + dy), depthLeft - 1, out)) {
          out.length = startLen;
          return false;
        }
      }
    }
    return true;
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
   * 解析并编码 2.5D/3D 透视视图的不重叠四叉树渐进绘制集合：
   * - 若某已缓存内部祖先下没有任何更细的已缓存子孙，直接原生绘制该祖先一次（零额外几何、零重复纹理调用）。
   * - 若某分支已有更细的清晰瓦片驻留，则仅对同分支下尚未到达的叶节点以轻量回退补丁借用祖先 UV 子矩形，
   *   实现数学上严格的零重叠、零 Z-fighting、单块到达即提锐。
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
    for (const leaf of this.desired) {
      if (this.cache.has(leaf.key)) {
        effectiveLeaves.push(leaf);
      } else if (!this.collectCachedDescendants(leaf, DESCENDANT_REUSE_DEPTH, effectiveLeaves)) {
        effectiveLeaves.push(leaf);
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

    this.perspectiveResident.clear();
    // 冷启动或缓存中仅有根层时直接提交完整世界根矩阵，保持零额外几何与全球完整兜底。
    if (!anyCachedBelowRoots) {
      for (const root of this.roots) {
        const entry = this.cache.get(root.key);
        if (!entry) continue;
        this.perspectiveResident.add(root.key);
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
        const entry = this.cache.get(item.tile.key);
        if (!entry) continue;
        this.perspectiveResident.add(item.tile.key);
        if (entry.draw.encode(pass, style, 0, opacity, false, false, false, undefined, false, harmonics)) {
          this.drawn++;
        }
      } else {
        const entry = this.cache.get(item.ancestor.key);
        if (!entry) continue;
        this.perspectiveResident.add(item.ancestor.key);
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
    this.panParents.clear();
    this.perspectiveResident.clear();
    this.clearFallbackPatches();
    this.flatBridge = false;
    this.bridgeTiles = [];
    this.focus = undefined;
    this.previous.fill(NaN);
    this.desired = [];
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
    this.perspectiveResident.clear();
    for (const resident of this.cache.values()) resident.draw.destroy();
    this.cache.clear();
    this.panParents.clear();
    this.flatBridge = false;
    this.bridgeTiles = [];
    this.pinned.clear();
    this.draped.clear();
    this.bound = undefined;
    this.visible = this.desired = [];
    this.drawn = this.bytes = 0;
  }
}
