import { Geographic } from '../../core/src/geo/geographic-tiling-scheme.ts';
import { EARTH_CIRCUMFERENCE } from '../../core/src/geo/mercator.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';
import { createTileSource, tileUrl, type TileSource } from '../../core/src/geo/tile-source.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { DualGridOptions } from '../../core/src/algorithm/dual-grid.ts';
import type { TileCoord } from '../../core/src/types/index.ts';
import { createErrorRecovery, createRequestScheduler, type RenderResourceServices, type WorkerPool } from '../../runtime/src/index.ts';
import { UnifiedDraw, type UnifiedStyle } from './unified-draw.ts';
import { UnifiedTerrain, type SurfacePatch } from './unified-terrain.ts';
import { unifiedCover } from './unified-planar-cover.ts';

/** Dependencies borrowed from a single map. The layer owns its requests, textures and meshes. */
export interface UnifiedRasterOptions {
  /** Owning map layer, attached only to recoverable imagery failures. */ layerId?: string;
  /** Device bound to the map surface. */ device: GPUDevice;
  /** L1 allocation and transfer services. */ services: RenderResourceServices;
  /** Already initialized shared pool. */ workers: WorkerPool;
  /** Shared geodetic pipeline. */ pipeline: GPURenderPipeline;
  /** XYZ, TMS or quadkey template. */ url: string;
  /** Use the two-column geographic root with real poles. */ geographic: boolean;
  /** Flip the URL row only. */ tms: boolean;
  /** Last available source level, 0–29. */ maxzoom: number;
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

/** Limit network and decoding together, including when the cache is cold. */
const CONCURRENCY = 6;
/** 32 base tiles + at most 64 visible detail draws, leaving room for overlays. */
const DETAIL_LIMIT = 64;
/** Unpinned tile memory must fit this share of the 512 MiB map budget. */
const CACHE_BYTES = 96 * 1024 * 1024;
/** Retry a failed detail group after RequestScheduler's own jittered backoff. */
const RETRY_MS = 30_000;
/** D3D 光栅边界用 8 位亚像素。边界落在样本中心时，采样点属于右侧或下侧。 */
const SUBPIXEL_SCALE = 256;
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
 * Whole-world fallback plus viewport-resolution imagery. Geometry is cached independently
 * of the current projection, so an animated bend never reuploads a loaded mesh.
 */
export class UnifiedRaster {
  private readonly options: UnifiedRasterOptions;
  private readonly source: TileSource;
  private readonly requests = createRequestScheduler({ maxConcurrent: CONCURRENCY, maxPerHost: CONCURRENCY }, createErrorRecovery());
  private readonly roots: Tile[] = [];
  private readonly cache = new Map<string, Resident>();
  private readonly active = new Map<string, AbortController>();
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pinned = new Set<string>();
  private readonly previous = new Float64Array(12).fill(NaN);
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
  private relief?: UnifiedTerrain;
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

  /**
   * Choose a small complete world matrix. Bounded sources such as Natural Earth
   * can stay entirely resident, even while looking straight at a pole.
   * @param options Map resource owners and source description.
   * @example new UnifiedRaster(options)
   * @stability internal
   */
  constructor(options: UnifiedRasterOptions) {
    if (!options || !Number.isInteger(options.maxzoom) || options.maxzoom < 0 || options.maxzoom > 29 ||
      !options.url?.trim() || (!options.url.includes('{quadkey}') &&
        !(options.url.includes('{z}') && options.url.includes('{x}') && /\{-?y\}/.test(options.url)))) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid unified raster source.');
    }
    this.options = options;
    const scheme = options.geographic ? Geographic : WebMercator;
    this.source = createTileSource({ scheme, urlTemplate: options.url, tmsFlipY: options.tms, maxZoom: options.maxzoom });
    const level = options.maxzoom <= 2 ? options.maxzoom : 1;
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

  /** Level of the active imagery grid, including locally filled gaps during a pan.
   * @returns XYZ level, or null if the layer has not loaded yet.
   * @example raster.imageryLevel @stability internal
   */
  get imageryLevel(): number | null {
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
    // Hold angular error constant over the first levels. At z=2 the geographic
    // mesh occupies 15 MiB for all 32 tiles (32² cells × 6 × 80 bytes each).
    const segments = Math.max(sample ? 16 : 4, (geographic ? 128 : 192) / 2 ** z);
    const options = { x, y, z, geographic, segments };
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
    return { ...options, heights };
  }

  /**
   * Load one bitmap and worker grid. Ownership passes to the receiving cache only
   * if the caller is still current; ImageBitmap is closed after upload in all cases.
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
    const blob = cached ?? await this.requests.schedule<Blob>({
      id, priority: this.ready ? 'normal' : 'high', url: tileUrl(this.source, coord.z, coord.x, coord.y),
      responseType: 'blob', abortController: controller,
    }).catch((cause: unknown) => {
      signal.throwIfAborted();
      throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED, 'Raster image request failed.',
        { layerId: this.options.layerId, key: coord.key }, cause instanceof Error ? cause : undefined);
    });
    signal.throwIfAborted();
    const options = this.grid(coord);
    const result = await workers.submit<{ operation: 'dual-grid'; options: DualGridOptions }, Float32Array>({
      id, type: 'custom', priority: this.ready ? 1 : 5, input: { operation: 'dual-grid', options },
      abortSignal: signal, transferables: options.heights ? [options.heights.buffer] : undefined,
    });
    signal.throwIfAborted();
    // Keep decoding errors separate from worker and GPU failures. Only the
    // network and image decoder can be recovered by changing the basemap.
    const bitmap = await createImageBitmap(blob).catch((cause: unknown) => {
      signal.throwIfAborted();
      throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED, 'Raster image decoding failed.',
        { layerId: this.options.layerId, key: coord.key, stage: 'decode' }, cause instanceof Error ? cause : undefined);
    });
    try {
      signal.throwIfAborted();
      const bytes = result.output.byteLength + bitmap.width * bitmap.height * 4 + blob.size;
      const columns = this.source.scheme.numX(coord.z);
      const draw = new UnifiedDraw(device, services, result.output, [pipeline], bitmap, 0, coord.x, columns);
      return { draw, bytes, blob };
    } finally {
      bitmap.close();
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
      this.draped.clear();
      this.bound = undefined;
      this.bytes = 0;
      for (const [key, entry] of staged) {
        this.cache.set(key, entry);
        this.bytes += entry.bytes;
      }
      staged.clear();
      this.panParents.clear();
      this.visible = visible;
      this.desired = visible;
      this.ready = true;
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
    // Curved 3D/morph terrain needs 3D elevation-shifted frustum AABBs and horizon
    // culling at every tilt; sea-level 9-point probes miss edge valleys/ridges at
    // close zoom and collapse tilted skies to a coarse whole-world z=3 grid.
    if (style.perspective > 0 && style.terrain && style.curvature > 0) {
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
      this.relief?.destroy();
      this.relief = undefined;
      this.draped.clear();
      this.bound = undefined;
      return;
    }
    const { services, workers, geographic, dirty, report } = this.options;
    this.relief ??= new UnifiedTerrain(services, workers, geographic, dirty, report);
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
    const focus = this.meshTiles.find(t => t.x === Math.floor(scheme.lngX(center, t.z)) &&
      t.y === Math.floor(scheme.latY(lat, t.z)));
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
      if (t.x !== Math.floor(scheme.lngX(lon, t.z)) || t.y !== Math.floor(scheme.latY(lat, t.z))) continue;
      if (this.retries.has(t.key) || this.cache.has(t.key)) return true;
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
   * Reuse the nearest complete cached ancestor patch when zooming in. No parent
   * may be combined with a child in the same draw, even if the child is ready.
   * @param target Wrapped XYZ detail matrix.
   * @returns One complete cached resolution or the pinned world.
   * @example this.ancestors(target)
   */
  private ancestors(target: Tile[]): Tile[] {
    const first = target[0].z;
    // Mixed levels use per-patch imagery lookup. A whole-matrix fallback
    // could otherwise compute a parent address at the wrong scale.
    if (target.some(t => t.z !== first)) return this.roots;
    for (let z = first - 1; z > this.roots[0].z; z--) {
      const factor = 2 ** (first - z);
      const parents = new Map<string, Tile>();
      for (const child of target) {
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
    this.cancelDetails(this.pinned);
    // Never draw the parent underneath a depressed terrain patch; the parent
    // could win Reversed-Z and cover otherwise valid pixels in a valley.
    this.visible = this.ancestors(target);
    for (const coord of this.visible) this.pinned.add(coord.key);
    this.pump();
  }

  /**
   * Start the next group of downloads. A failed child keeps its parent until retry.
   * @example this.pump()
   */
  private pump(): void {
    if (this.disposed || this.generation) return;
    let complete = true;
    for (const coord of this.desired) {
      const key = coord.key;
      if (this.cache.has(key)) continue;
      complete = false;
      if (this.active.size >= CONCURRENCY) break;
      if (this.active.has(key) || this.retries.has(key)) continue;
      const controller = new AbortController();
      this.active.set(key, controller);
      void this.load(coord, controller).then(entry => {
        if (this.active.get(key) !== controller) { entry.draw.destroy(); return; }
        this.cache.set(key, entry);
        this.bytes += entry.bytes;
        if (this.relief || this.panParents.size) {
          // A single completed bitmap improves its own patch immediately.
          this.bound = undefined;
          this.options.dirty();
        }
      }).catch(cause => {
        if (this.active.get(key) !== controller || controller.signal.aborted) return;
        this.retries.set(key, setTimeout(() => {
          this.retries.delete(key);
          this.pump();
        }, RETRY_MS));
        if (this.relief) this.options.dirty();
        this.options.report(cause instanceof GeoForgeError ? cause : new GeoForgeError(
          GeoForgeErrorCode.TILE_LOAD_FAILED, 'Raster detail failed.', { key }, cause instanceof Error ? cause : undefined));
      }).finally(() => {
        if (this.active.get(key) !== controller) return;
        this.active.delete(key);
        this.pump();
      });
    }
    for (const [key, resident] of this.cache) {
      if (this.bytes <= CACHE_BYTES) break;
      if (this.pinned.has(key) || this.draped.has(key)) continue;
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
    if (relief) {
      // A terrain source owns the visible geometry. While its first generation
      // or a moved-to generation is incomplete, do not submit the same imagery
      // through the flat raster path.
      if (!patches?.length || !this.bindImagery(patches) || preload) return;
      this.drawn = patches.length;
      for (const patch of patches) {
        this.cache.get(patch.texture)!.draw.encode(pass, style, 0, opacity, false, false, false, patch);
      }
      return;
    }
    if (preload) return;
    for (const coord of this.panParents.size ? this.desired : this.visible) {
      const entry = this.cache.get(coord.key);
      if (entry) {
        if (entry.draw.encode(pass, style, 0, opacity, false)) this.drawn++;
      } else {
        const parent = this.panParents.get(coord.key);
        if (parent) this.drawGap(pass, style, opacity, coord, parent);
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
    this.relief?.destroy();
    this.relief = undefined;
    this.cancelDetails();
    this.requests.cancelAll();
    for (const resident of this.cache.values()) resident.draw.destroy();
    this.cache.clear();
    this.panParents.clear();
    this.pinned.clear();
    this.draped.clear();
    this.bound = undefined;
    this.visible = this.desired = [];
    this.drawn = this.bytes = 0;
  }
}
