import { Geographic } from '../../core/src/geo/geographic-tiling-scheme.ts';
import { MAX_LATITUDE } from '../../core/src/geo/mercator.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';
import { UNIFIED_VERTEX_FLOATS } from '../../core/src/algorithm/unified-geometry.ts';
import type { DualGridOptions } from '../../core/src/algorithm/dual-grid.ts';
import type { TileCoord } from '../../core/src/types/index.ts';
import type { RenderResourceServices, WorkerPool } from '../../runtime/src/index.ts';
import type { TerrainSurfaceSource } from './terrain-surface.ts';

/** One visual relief tile. Its imagery belongs to the raster LRU, not the elevation cache. */
export interface SurfacePatch {
  /** Current imagery lease in the raster cache. */ texture: string;
  /** Texture coordinates are local UV times scale plus the two offsets. */ uv: Float32Array;
  /** A separate frame binding per patch keeps sibling offsets distinct until submission. */
  frame?: {
    /** L1 uniform allocation owned by this patch. */ uniform: ReturnType<RenderResourceServices['bufferPool']['acquire']>;
    /** Group zero of the surface pipeline. */ group: GPUBindGroup;
  };
  /** Mesh tile and projection-independent address. */ tile: TileCoord;
  /** Grid cells along each tile edge, matching the uploaded dual-grid triangles. */ segments: number;
  /** Unpadded (segments + 1)² row-major exaggerated elevations in metres, NW to SE. */ heights: Float32Array;
  /** L1 vertex allocation, returned when the complete set is replaced. */
  vertices: ReturnType<RenderResourceServices['bufferPool']['acquire']>;
  /** Size of the non-indexed triangle list. */ count: number;
  /** Last DEM revision verified for this patch, used to skip redundant resampling. */
  demRevision?: number;
  /** Sorted keys of coarser neighbours aligned onto this patch's edges. */
  seamKey?: string;
  /** Style signature (exaggeration/hillshade/light) baked into CPU vertices, or 'gpu' in GPU mode. */
  styleKey?: string;
}

/** At most 64 × 32² × 2 triangles (30 MiB) per complete detail set. */
const DETAIL_STEPS = 32;
/** Main-thread sampling time slice per yield before resuming the next batch. */
const SAMPLE_BUDGET_MS = 8;
/** Let immediate sibling DEM arrivals share one rebuild without adding perceptible lag. */
const COALESCE_MS = 16;
/** Bounded recovery after a failed upload, without spinning the frame loop. */
const RECOVERY_MS = 2000;
/** Maximum LOD delta tolerated on the first unpublished build during a mode morph. */
const FIRST_BUILD_LOD_TOLERANCE = 1;
/** Upper bound on concurrent dual-grid worker lanes dispatched per generation. */
const MAX_PARALLEL_WORKERS = 8;
/** Bounded LRU of recently offscreen CPU patches retained for instant pan-back reuse. */
const RETAINED_PATCH_LIMIT = 32;
let sequence = 0;

/**
 * Yield one macrotask slice without hitting browsers' 4 ms nested setTimeout clamp.
 * @returns Promise resolved on the next task turn.
 * @example await yieldFrameSlice()
 */
function yieldFrameSlice(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.onmessage = null;
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(undefined);
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/**
 * Canonical string key for a surface mesh tile.
 * @param tile XYZ tile coordinate.
 * @returns Unique `z/x/y` cache key.
 * @example patchTileKey({ z: 12, x: 100, y: 1536 })
 */
function patchTileKey(tile: TileCoord): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

/**
 * Build a stable style fingerprint for CPU-baked relief meshes so changes to
 * exaggeration or hillshade lighting cleanly invalidate reused vertex buffers.
 * @param source Active terrain elevation source.
 * @returns Deterministic style signature string.
 * @example cpuStyleSignature(source)
 */
function cpuStyleSignature(source: TerrainSurfaceSource): string {
  const light = source.lightDirection;
  return `${source.exaggeration}|${source.hillshade}|${light[0]},${light[1]},${light[2]}`;
}

/**
 * Check whether a finer tile shares an edge with a coarser tile in the same tiling scheme.
 * @param fine Higher-zoom tile coordinate.
 * @param coarse Lower-zoom tile coordinate (`coarse.z < fine.z`).
 * @param geographic True for the 2:1 geographic matrix, false for Web Mercator.
 * @returns True when the two tiles touch along a vertical or horizontal boundary.
 * @example sharesCoarseEdge({ z: 12, x: 2, y: 0 }, { z: 11, x: 0, y: 0 }, false)
 */
function sharesCoarseEdge(fine: TileCoord, coarse: TileCoord, geographic: boolean): boolean {
  if (coarse.z >= fine.z) return false;
  const span = 2 ** (fine.z - coarse.z);
  const columns = (geographic ? Geographic : WebMercator).numX(fine.z);
  const dx = (fine.x - coarse.x * span + columns) % columns;
  const dy = fine.y - coarse.y * span;
  const vertical = dy >= 0 && dy < span && (dx === span || dx === columns - 1);
  const horizontal = dx < span && (dy === span || dy === -1);
  return vertical || horizontal;
}

/**
 * Test whether a staged tile overlaps the current optical focus within one quadtree
 * level. Both Web Mercator and Geographic schemes halve column and row per level.
 * @param tile Candidate leaf already in an in-flight generation.
 * @param focus Latest focal tile requested by the camera.
 * @returns True when the tiles represent the same cell or an immediate parent/child.
 * @example coversFocusWithinOneLevel({ z: 16, x: 52807, y: 26059 }, { z: 15, x: 26403, y: 13029 })
 */
function coversFocusWithinOneLevel(tile: TileCoord, focus: TileCoord): boolean {
  const dz = tile.z - focus.z;
  if (Math.abs(dz) > FIRST_BUILD_LOD_TOLERANCE) return false;
  if (dz === 0) return tile.x === focus.x && tile.y === focus.y;
  if (dz === 1) return Math.floor(tile.x / 2) === focus.x && Math.floor(tile.y / 2) === focus.y;
  return tile.x === Math.floor(focus.x / 2) && tile.y === Math.floor(focus.y / 2);
}

/**
 * Match a finer tile's boundary to the straight triangle edges of its coarser
 * neighbour. Accepts either a freshly sampled padded grid or an already-reused
 * patch's unpadded interior heights so unchanged coarse tiles never need resampling.
 * @param fine Higher resolution XYZ tile with padded heights.
 * @param coarseTile Lower resolution XYZ tile coordinate.
 * @param coarseSegments Subdivision count of the coarser tile.
 * @param coarseHeights Coarse elevation array (padded or unpadded).
 * @param coarsePadded Whether `coarseHeights` includes a 1-cell normal apron.
 * @returns Updates only samples on a shared edge.
 * @example alignBoundary(child, neighbour, neighbour.segments, neighbour.heights!, true)
 */
function alignBoundary(
  fine: DualGridOptions,
  coarseTile: TileCoord,
  coarseSegments: number,
  coarseHeights: Float32Array,
  coarsePadded: boolean,
): void {
  const span = 2 ** (fine.z - coarseTile.z);
  const columns = (fine.geographic ? Geographic : WebMercator).numX(fine.z);
  const dx = (fine.x - coarseTile.x * span + columns) % columns;
  const dy = fine.y - coarseTile.y * span;
  const vertical = dy >= 0 && dy < span && (dx === span || dx === columns - 1);
  const horizontal = dx < span && (dy === span || dy === -1);
  if (!vertical && !horizontal) return;

  const n = fine.segments, m = coarseSegments;
  const side = vertical ? dx === span : dy === span;
  const from = side ? m : 0, to = side ? 0 : n;
  // Translate cell indices into either padded (m+3) or unpadded (m+1) coarse buffers.
  const coarseStride = coarsePadded ? m + 3 : m + 1;
  const pad = coarsePadded ? 1 : 0;
  const a = vertical ? pad * coarseStride + pad + from : (from + pad) * coarseStride + pad;
  const b = vertical ? (n + 3) + 1 + to : (to + 1) * (n + 3) + 1;
  const step = vertical ? coarseStride : 1, stride = vertical ? n + 3 : 1;
  for (let i = 0; i <= n; i++) {
    const t = ((vertical ? dy : dx) + i / n) * m / span;
    const cell = Math.min(m - 1, Math.floor(t));
    let fraction = t - cell;
    // Geographic XYZ is linear in latitude but the rendered edge is linear
    // in Mercator northing. Interpolate in that space at an oblique view.
    if (vertical && fine.geographic && fraction > 0 && fraction < 1) {
      const north = WebMercator.latY(Geographic.yLat(coarseTile.y + cell / m, coarseTile.z), 0);
      const south = WebMercator.latY(Geographic.yLat(coarseTile.y + (cell + 1) / m, coarseTile.z), 0);
      const row = WebMercator.latY(Geographic.yLat(fine.y + i / n, fine.z), 0);
      if (south > north) fraction = (row - north) / (south - north);
    }
    const start = a + cell * step;
    fine.heights![b + i * stride] = coarseHeights[start] * (1 - fraction) + coarseHeights[start + step] * fraction;
  }
}

/**
 * Copy the interior (segments + 1)² vertex heights after boundary alignment so
 * camera collision queries match the exact triangles uploaded to the GPU.
 * @param options Padded dual-grid job whose height buffer is about to be transferred.
 * @returns Compact unpadded row-major elevation grid in metres (NW to SE).
 * @example const heights = extractPatchHeights(options)
 */
function extractPatchHeights(options: DualGridOptions): Float32Array {
  const nodes = options.segments + 1;
  const stride = nodes + 2;
  const padded = options.heights!;
  const heights = new Float32Array(nodes * nodes);
  // Strip the one-sample normal apron while preserving alignBoundary seam edits.
  for (let row = 0; row < nodes; row++) {
    const start = (row + 1) * stride + 1;
    heights.set(padded.subarray(start, start + nodes), row * nodes);
  }
  return heights;
}

/**
 * Interpolate one published relief patch using the exact NW-SW-SE / NW-SE-NE
 * diagonal split produced by buildDualGrid.
 * @param patch Published terrain patch with unpadded exaggerated elevations.
 * @param geographic True for the 2:1 geographic matrix, false for Web Mercator.
 * @param u Normalized eastward coordinate inside the tile, [0, 1].
 * @param v Normalized southward coordinate inside the tile, [0, 1].
 * @param lat Geodetic latitude in degrees for Mercator-linear geographic row lookup.
 * @returns Interpolated exaggerated surface height in metres.
 * @example samplePatchElevation(patch, false, 0.25, 0.75, 34.5)
 */
function samplePatchElevation(
  patch: SurfacePatch,
  geographic: boolean,
  u: number,
  v: number,
  lat: number,
): number {
  const n = patch.segments;
  const nodes = n + 1;
  const gx = Math.max(0, Math.min(n, u * n));
  const gy = Math.max(0, Math.min(n, v * n));
  const col = Math.min(n - 1, Math.floor(gx));
  const row = Math.min(n - 1, Math.floor(gy));
  const fu = Math.max(0, Math.min(1, gx - col));
  let fv = Math.max(0, Math.min(1, gy - row));
  // Geographic vertices are rendered linearly in Mercator northing on flat views.
  if (geographic && Math.abs(lat) < MAX_LATITUDE && fv > 0 && fv < 1) {
    const north = WebMercator.latY(Geographic.yLat(patch.tile.y + row / n, patch.tile.z), 0);
    const south = WebMercator.latY(Geographic.yLat(patch.tile.y + (row + 1) / n, patch.tile.z), 0);
    if (south > north) {
      fv = Math.max(0, Math.min(1, (WebMercator.latY(lat, 0) - north) / (south - north)));
    }
  }
  const h = patch.heights;
  const top = row * nodes + col;
  const bottom = top + nodes;
  const nw = h[top], ne = h[top + 1], sw = h[bottom], se = h[bottom + 1];
  // Match buildDualGrid's diagonal from NW (0, 0) to SE (1, 1).
  if (fv >= fu) {
    return nw + (sw - nw) * fv + (se - sw) * fu;
  }
  return nw + (ne - nw) * fu + (se - ne) * fv;
}

/**
 * Stage a complete terrain mesh over the current image set. The live patch
 * remains drawable during DEM refreshes. Texture bytes never go through this path.
 * @example const relief = new UnifiedTerrain(services, workers, true, dirty, report)
 * @stability internal
 */
export class UnifiedTerrain {
  private readonly services: RenderResourceServices;
  private readonly workers: WorkerPool;
  private readonly geographic: boolean;
  private readonly dirty: () => void;
  private readonly report: (cause: unknown) => void;
  private live: SurfacePatch[] = [];
  /** Disjoint LRU of recently retired patches eligible for incremental reuse on pan-back. */
  private readonly retained = new Map<string, SurfacePatch>();
  /** O(1) tile key lookup over the active published relief patches. */
  private readonly patchIndex = new Map<string, SurfacePatch>();
  /** Distinct published zoom levels sorted finest-first for surface queries. */
  private patchLevels: number[] = [];
  private pending?: AbortController;
  /** The actual in-flight geometry, independent of subsequent requested covers. */
  private building?: readonly TileCoord[];
  /** Tile containing the latest optical target, independent of traversal order. */
  private focus?: TileCoord;
  private wake?: ReturnType<typeof setTimeout>;
  private source?: TerrainSurfaceSource;
  private revision = -1;
  private ready = false;
  private cover: readonly TileCoord[] = [];
  private disposed = false;

  /**
   * Borrow the map services and its repaint callback.
   * @param services L1 allocation and upload services.
   * @param workers Shared worker queue.
   * @param geographic Geographic image matrix, otherwise Web Mercator.
   * @param dirty Request a frame after upload.
   * @param report Report recoverable decode and device errors.
   * @example new UnifiedTerrain(services, workers, false, dirty, report)
   */
  constructor(
    services: RenderResourceServices,
    workers: WorkerPool,
    geographic: boolean,
    dirty: () => void,
    report: (cause: unknown) => void,
  ) {
    this.services = services;
    this.workers = workers;
    this.geographic = geographic;
    this.dirty = dirty;
    this.report = report;
  }

  /** Current complete mesh, empty while no matching coverage exists.
   * @returns Borrowed vertex buffers. @example relief.patches @stability internal
   */
  get patches(): readonly SurfacePatch[] {
    return this.live;
  }

  /**
   * Sample the exaggerated height of the currently published GPU relief mesh.
   * @param lon Geodetic longitude in degrees, periodic.
   * @param lat Geodetic latitude in degrees, [-90, 90].
   * @returns Rendered elevation in metres, or null outside the published mesh.
   * @example relief.sampleElevation(110.08, 34.485)
   * @stability internal
   */
  sampleElevation(lon: number, lat: number): number | null {
    if (this.disposed || !this.live.length || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) {
      return null;
    }
    if (!this.geographic && Math.abs(lat) > MAX_LATITUDE + 1e-9) {
      return null;
    }
    const wrapped = lon - 360 * Math.floor((lon + 180) / 360);
    const scheme = this.geographic ? Geographic : WebMercator;
    for (let i = 0; i < this.patchLevels.length; i++) {
      const z = this.patchLevels[i];
      const nx = scheme.numX(z), ny = scheme.numY(z);
      const fx = scheme.lngX(wrapped, z);
      const fy = scheme.latY(lat, z);
      // Wrap tile columns across the antimeridian and clamp the south pole row.
      const x = ((Math.floor(fx) % nx) + nx) % nx;
      const y = Math.max(0, Math.min(ny - 1, Math.floor(fy)));
      const patch = this.patchIndex.get(`${z}/${x}/${y}`);
      if (!patch) continue;
      const u = Math.max(0, Math.min(1, fx - Math.floor(fx)));
      const v = Math.max(0, Math.min(1, fy - y));
      const height = samplePatchElevation(patch, this.geographic, u, v, lat);
      return Number.isFinite(height) ? height : null;
    }
    return null;
  }

  /**
   * Change the working set only when the view crosses a tile or relevant DEM boundary.
   * @param source Elevation service or undefined when the map returns to a plane.
   * @param tiles Non-overlapping XYZ leaves, potentially at different levels.
   * @param ready The focus has real data or is outside the source's coverage.
   * @param focus Current XYZ optical target, defaulting to the first leaf.
   * @example relief.update(source, cover)
   * @stability internal
   */
  update(source: TerrainSurfaceSource | undefined, tiles: readonly TileCoord[], ready = true, focus = tiles[0]): void {
    if (this.disposed) return;
    if (source !== this.source) {
      this.reset();
      this.source = source;
    }
    this.ready = ready;
    this.focus = focus;
    // Compare against the in-flight snapshot, never just the preceding view.
    // Several one-column pans can together leave the entire staging area.
    if (this.pending && this.building && !this.containsFocus(this.building)) {
      this.pending.abort();
      this.pending = undefined;
      this.building = undefined;
    }
    // Two quadtrees can share endpoints and size while differing in the middle.
    if (tiles !== this.cover && (tiles.length !== this.cover.length ||
      tiles.some((t, i) => t.z !== this.cover[i].z || t.x !== this.cover[i].x || t.y !== this.cover[i].y))) {
      this.cover = tiles;
      this.revision = -1;
    }
    if (!source || !ready || !tiles.length || this.pending || this.wake || this.revision === source.revision) return;
    if (
      !this.geographic &&
      this.revision >= 0 && this.live.length &&
      source.affectsTileSince &&
      !tiles.some((tile) => source.affectsTileSince!(tile, this.revision))
    ) {
      this.revision = source.revision;
      return;
    }
    // Start a new view immediately. Only coalesce refinements of the same view.
    this.wake = setTimeout(() => {
      this.wake = undefined;
      if (this.disposed || this.source !== source || !this.ready || !this.cover.length) return;
      const controller = new AbortController();
      this.pending = controller;
      this.building = this.cover;
      void this.stage(source, this.cover, controller);
    }, this.revision < 0 ? 0 : COALESCE_MS);
  }

  /**
   * Confirm that a generation can supply the latest focal mesh at its requested LOD.
   * Before the first relief generation is published, accept a ±1 level shift over the
   * same geographic cell so projection morphs publish immediately and then refine.
   * @param tiles Candidate geometry set.
   * @returns Whether the centre remains covered.
   * @example this.containsFocus(this.cover)
   */
  private containsFocus(tiles: readonly TileCoord[]): boolean {
    const focus = this.focus;
    if (!focus) return false;
    const allowMorphLod = this.live.length === 0;
    return tiles.some(t => allowMorphLod
      ? coversFocusWithinOneLevel(t, focus)
      : t.z === focus.z && t.x === focus.x && t.y === focus.y);
  }

  /**
   * Compute the exact shared geodetic nodes for a worker. Read each height
   * once per grid node, including both meridian copies and both polar fans.
   * @param source Current elevation surface.
   * @param tile XYZ mesh address.
   * @returns Transferable worker input.
   * @example this.grid(source, tile)
   */
  private grid(source: TerrainSurfaceSource, tile: TileCoord): DualGridOptions {
    const { x, y, z } = tile,
      geographic = this.geographic;
    const scheme = geographic ? Geographic : WebMercator;
    // Dyadic steps put every coarse node on a fine node at LOD boundaries.
    const segments = Math.max(DETAIL_STEPS, (geographic ? 128 : 256) / 2 ** z);
    // Include a one-sample apron so the hillshade normal of either tile
    // at a common edge uses precisely the same pair of neighbouring heights.
    const stride = segments + 3;
    const heights = new Float32Array(stride ** 2);
    for (let row = -1; row <= segments + 1; row++) {
      const lat = scheme.yLat(Math.min(scheme.numY(z), Math.max(0, y + row / segments)), z);
      for (let col = -1; col <= segments + 1; col++) {
        const lon = scheme.xLng(x + col / segments, z);
        const west = Math.abs(lat) === 90 ? 0 : lon === 180 ? -180 : lon;
        const height = source.sampleElevation(west, lat, 'surface');
        heights[(row + 1) * stride + col + 1] = (height ?? 0) * source.exaggeration;
      }
    }
    return {
      x,
      y,
      z,
      geographic,
      segments,
      heights,
      padded: true,
      light: source.lightDirection,
      ambient: source.hillshade,
    };
  }

  /**
   * Yield between small bounded sampling batches, reuse unchanged patches, and
   * dispatch new dual-grid builds across parallel worker lanes before atomic publish.
   * @param source Mounted terrain source.
   * @param tiles Requested mesh cover.
   * @param controller Generation lifetime.
   * @returns Completes after publish, cancellation or scheduled recovery.
   * @example await this.stage(source, cover, controller)
   */
  private async stage(
    source: TerrainSurfaceSource,
    tiles: readonly TileCoord[],
    controller: AbortController,
  ): Promise<void> {
    const signal = controller.signal;
    const staged: SurfacePatch[] = [];
    const created: SurfacePatch[] = [];
    let deadline = performance.now() + SAMPLE_BUDGET_MS;
    try {
      // A new tile arriving during sampling must not invalidate every previous
      // worker result. This read-only snapshot holds a single set of shared edges.
      const snapshot = source.captureSurface?.() ?? source;
      const revision = snapshot.revision;
      const styleKey = cpuStyleSignature(snapshot);
      // Order coarsest-first so each fine tile sees whether its coarser seam
      // neighbours were reused or rebuilt before deciding reuse eligibility.
      const sorted = [...tiles].sort((a, b) => a.z - b.z);
      const reusedByKey = new Map<string, SurfacePatch>();
      const seamKeyByTile = new Map<string, string>();
      const coarserByTile = new Map<string, TileCoord[]>();
      const pendingBuild: { tile: TileCoord; key: string; seamKey: string }[] = [];

      for (const tile of sorted) {
        const key = patchTileKey(tile);
        const coarser: TileCoord[] = [];
        for (const candidate of sorted) {
          if (candidate.z >= tile.z) break;
          if (sharesCoarseEdge(tile, candidate, this.geographic)) coarser.push(candidate);
        }
        const seamKey = coarser.length
          ? coarser.map(patchTileKey).sort().join(',')
          : '';
        coarserByTile.set(key, coarser);
        seamKeyByTile.set(key, seamKey);

        const cached = this.patchIndex.get(key) ?? this.retained.get(key);
        const expectedSegments = Math.max(DETAIL_STEPS, (this.geographic ? 128 : 256) / 2 ** tile.z);
        const demClean =
          cached !== undefined &&
          cached.demRevision !== undefined &&
          (cached.demRevision === revision ||
            (!this.geographic &&
              Boolean(source.affectsTileSince) &&
              !source.affectsTileSince!(tile, cached.demRevision)));
        const seamClean =
          cached !== undefined &&
          cached.seamKey === seamKey &&
          coarser.every((c) => reusedByKey.has(patchTileKey(c)));
        if (
          cached !== undefined &&
          cached.segments === expectedSegments &&
          cached.styleKey === styleKey &&
          demClean &&
          seamClean
        ) {
          reusedByKey.set(key, cached);
        } else {
          pendingBuild.push({ tile, key, seamKey });
        }
      }

      // Sample only the tiles that actually changed or have changed coarse seams.
      const sampledByKey = new Map<string, { options: DualGridOptions; key: string; seamKey: string }>();
      for (const item of pendingBuild) {
        if (performance.now() >= deadline) {
          await yieldFrameSlice();
          deadline = performance.now() + SAMPLE_BUDGET_MS;
        }
        signal.throwIfAborted();
        if (revision !== snapshot.revision) return;
        sampledByKey.set(item.key, { options: this.grid(snapshot, item.tile), key: item.key, seamKey: item.seamKey });
      }

      // Align edges of newly sampled fine tiles against both newly sampled AND
      // reused coarse neighbours before transferring any padded height buffers.
      const jobs: { options: DualGridOptions; key: string; seamKey: string }[] = [];
      for (const item of pendingBuild) {
        const job = sampledByKey.get(item.key)!;
        const coarser = coarserByTile.get(item.key)!;
        for (const c of coarser) {
          const cKey = patchTileKey(c);
          const sampledCoarse = sampledByKey.get(cKey);
          if (sampledCoarse) {
            alignBoundary(job.options, c, sampledCoarse.options.segments, sampledCoarse.options.heights!, true);
          } else {
            const reusedCoarse = reusedByKey.get(cKey);
            if (reusedCoarse) {
              alignBoundary(job.options, c, reusedCoarse.segments, reusedCoarse.heights, false);
            }
          }
        }
        jobs.push(job);
      }

      // Dispatch dual-grid builds concurrently across available worker slots.
      // Test stubs lacking numeric workerCount stay sequential (concurrency = 1).
      const concurrency = Math.max(
        1,
        Math.min(
          MAX_PARALLEL_WORKERS,
          typeof this.workers.workerCount === 'number' && Number.isFinite(this.workers.workerCount)
            ? Math.floor(this.workers.workerCount)
            : 1,
        ),
      );
      const builtByKey = new Map<string, SurfacePatch>();
      if (jobs.length > 0) {
        let nextIndex = 0;
        const runLane = async (): Promise<void> => {
          while (nextIndex < jobs.length) {
            signal.throwIfAborted();
            if (revision !== snapshot.revision) return;
            const { options, key, seamKey } = jobs[nextIndex++];
            const tile = { x: options.x, y: options.y, z: options.z };
            // Capture post-alignment heights before the padded buffer is transferred.
            const heights = extractPatchHeights(options);
            const { output } = await this.workers.submit<
              { operation: 'dual-grid'; options: DualGridOptions },
              Float32Array
            >({
              id: 'unified-dem-' + ++sequence,
              type: 'custom',
              priority: 3,
              input: { operation: 'dual-grid', options },
              abortSignal: signal,
              transferables: [options.heights!.buffer],
            });
            signal.throwIfAborted();
            if (revision !== snapshot.revision) return;
            const count = output.length / UNIFIED_VERTEX_FLOATS;
            const vertices = this.services.uploader.uploadFromTransferable(
              output.buffer as ArrayBuffer,
              GPUBufferUsage.VERTEX,
              'world-terrain',
            );
            // Geometry always spans [0,1]². The raster owner resolves the latest
            // texture and its affine transform together before submitting the set.
            const patch: SurfacePatch = {
              tile,
              segments: options.segments,
              heights,
              texture: '',
              uv: new Float32Array(3),
              vertices,
              count,
              demRevision: revision,
              seamKey,
              styleKey,
            };
            created.push(patch);
            builtByKey.set(key, patch);
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, runLane));
      }

      signal.throwIfAborted();
      if (revision !== snapshot.revision) return;
      for (const tile of sorted) {
        const key = patchTileKey(tile);
        const patch = reusedByKey.get(key) ?? builtByKey.get(key);
        if (!patch) return;
        staged.push(patch);
      }

      // A canceled view or changed vertical scale must not publish stale
      // positions. A newer data revision will immediately schedule refinement.
      if (!this.ready || !this.containsFocus(tiles) || source.exaggeration !== snapshot.exaggeration) return;
      const old = this.live;
      const stagedSet = new Set(staged);
      // Maintain strict disjoint ownership between live and retained LRU pools.
      for (const patch of staged) {
        const key = patchTileKey(patch.tile);
        if (this.retained.get(key) === patch) this.retained.delete(key);
        // Advance verified DEM revision so unchanged tiles stay inside the 512-entry history ring.
        patch.demRevision = revision;
      }
      this.live = staged;
      this.rebuildIndex(staged);
      this.revision = this.cover === tiles ? revision : -1;
      for (const patch of old) {
        if (stagedSet.has(patch)) continue;
        this.retainOrRelease(patch, styleKey);
      }
    } catch (cause) {
      if (!signal.aborted) {
        this.wake = setTimeout(() => {
          this.wake = undefined;
          if (!this.disposed) this.dirty();
        }, RECOVERY_MS);
        this.report(cause);
      }
    } finally {
      // Only release newly allocated patches on abort/failure; borrowed patches
      // remain safely owned by this.live or this.retained with zero double-free.
      if (this.live !== staged) this.release(created);
      if (this.pending === controller) {
        this.pending = undefined;
        this.building = undefined;
        if (!this.disposed) this.dirty();
      }
    }
  }

  /**
   * Release one patch's GPU buffers cleanly back to L1 BufferPool.
   * @param patch Owned surface patch.
   * @example this.releasePatch(patch)
   */
  private releasePatch(patch: SurfacePatch): void {
    if (patch.frame) this.services.bufferPool.release(patch.frame.uniform);
    this.services.bufferPool.release(patch.vertices);
  }

  /**
   * Move a retired patch into the bounded LRU cache when its style still matches,
   * or release it immediately when superseded or over the retention limit.
   * @param patch Retired patch no longer in `this.live`.
   * @param currentStyleKey Active style fingerprint for reuse eligibility.
   * @example this.retainOrRelease(oldPatch, styleKey)
   */
  private retainOrRelease(patch: SurfacePatch, currentStyleKey: string): void {
    if (patch.styleKey !== currentStyleKey || RETAINED_PATCH_LIMIT <= 0) {
      this.releasePatch(patch);
      return;
    }
    const key = patchTileKey(patch.tile);
    const existing = this.retained.get(key);
    if (existing && existing !== patch) {
      this.releasePatch(existing);
      this.retained.delete(key);
    }
    this.retained.set(key, patch);
    while (this.retained.size > RETAINED_PATCH_LIMIT) {
      const oldestKey = this.retained.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.retained.get(oldestKey)!;
      this.retained.delete(oldestKey);
      this.releasePatch(oldest);
    }
  }

  /**
   * Release a complete or partially staged generation.
   * @param patches Owned GPU buffers.
   * @example this.release(old)
   */
  private release(patches: SurfacePatch[]): void {
    for (const patch of patches) this.releasePatch(patch);
    patches.length = 0;
  }

  /**
   * Rebuild the tile-key lookup and sorted level list for the active mesh set.
   * @param patches Newly published non-overlapping relief patches.
   * @example this.rebuildIndex(staged)
   */
  private rebuildIndex(patches: readonly SurfacePatch[]): void {
    this.patchIndex.clear();
    const levels = new Set<number>();
    for (const patch of patches) {
      const { z, x, y } = patch.tile;
      this.patchIndex.set(`${z}/${x}/${y}`, patch);
      levels.add(z);
    }
    this.patchLevels = [...levels].sort((a, b) => b - a);
  }

  /**
   * Cancel pending work when the layer leaves this source.
   * @example this.reset()
   */
  private reset(): void {
    clearTimeout(this.wake);
    this.wake = undefined;
    this.pending?.abort();
    this.pending = undefined;
    this.building = undefined;
    this.focus = undefined;
    this.patchIndex.clear();
    this.patchLevels = [];
    this.release(this.live);
    for (const patch of this.retained.values()) this.releasePatch(patch);
    this.retained.clear();
    this.revision = -1;
    this.source = undefined;
    this.cover = [];
  }

  /** Release every live lease and cancel pending generations. @example relief.destroy() @stability internal */
  destroy(): void {
    this.disposed = true;
    this.reset();
  }
}
