import { Geographic } from '../../core/src/geo/geographic-tiling-scheme.ts';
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
  /** L1 vertex allocation, returned when the complete set is replaced. */
  vertices: ReturnType<RenderResourceServices['bufferPool']['acquire']>;
  /** Size of the non-indexed triangle list. */ count: number;
}

/** At most 64 × 32² × 2 triangles (30 MiB) per complete detail set. */
const DETAIL_STEPS = 32;
/** Separate CPU sampling from large batches of completed async jobs. */
const SAMPLE_BUDGET_MS = 3;
/** Let immediate sibling DEM arrivals share one rebuild. */
const COALESCE_MS = 80;
/** Bounded recovery after a failed upload, without spinning the frame loop. */
const RECOVERY_MS = 2000;
let sequence = 0;

/**
 * Match a finer tile's boundary to the straight triangle edges of its coarser
 * neighbour. Both grids include a one-cell apron for hillshade normals.
 * @param fine Higher resolution XYZ tile.
 * @param coarse Lower resolution XYZ tile in the same matrix.
 * @returns Updates only samples on a shared edge.
 * @example alignBoundary(child, neighbour)
 */
function alignBoundary(fine: DualGridOptions, coarse: DualGridOptions): void {
  const span = 2 ** (fine.z - coarse.z);
  const columns = (fine.geographic ? Geographic : WebMercator).numX(fine.z);
  const dx = (fine.x - coarse.x * span + columns) % columns;
  const dy = fine.y - coarse.y * span;
  const vertical = dy >= 0 && dy < span && (dx === span || dx === columns - 1);
  const horizontal = dx < span && (dy === span || dy === -1);
  if (!vertical && !horizontal) return;

  const n = fine.segments, m = coarse.segments;
  const side = vertical ? dx === span : dy === span;
  const from = side ? m : 0, to = side ? 0 : n;
  // Translate cell indices into the padded row-major arrays on each side.
  const a = vertical ? (m + 3) + 1 + from : (from + 1) * (m + 3) + 1;
  const b = vertical ? (n + 3) + 1 + to : (to + 1) * (n + 3) + 1;
  const step = vertical ? m + 3 : 1, stride = vertical ? n + 3 : 1;
  for (let i = 0; i <= n; i++) {
    const t = ((vertical ? dy : dx) + i / n) * m / span;
    const cell = Math.min(m - 1, Math.floor(t));
    let fraction = t - cell;
    // Geographic XYZ is linear in latitude but the rendered edge is linear
    // in Mercator northing. Interpolate in that space at an oblique view.
    if (vertical && fine.geographic && fraction > 0 && fraction < 1) {
      const north = WebMercator.latY(Geographic.yLat(coarse.y + cell / m, coarse.z), 0);
      const south = WebMercator.latY(Geographic.yLat(coarse.y + (cell + 1) / m, coarse.z), 0);
      const row = WebMercator.latY(Geographic.yLat(fine.y + i / n, fine.z), 0);
      if (south > north) fraction = (row - north) / (south - north);
    }
    const start = a + cell * step;
    fine.heights![b + i * stride] = coarse.heights![start] * (1 - fraction) + coarse.heights![start + step] * fraction;
  }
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
   * @param tiles Candidate geometry set.
   * @returns Whether the centre remains covered.
   * @example this.containsFocus(this.cover)
   */
  private containsFocus(tiles: readonly TileCoord[]): boolean {
    const focus = this.focus;
    return !!focus && tiles.some(t => t.z === focus.z && t.x === focus.x && t.y === focus.y);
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
   * Yield between small bounded sampling batches. Only publish after every worker has finished.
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
    let deadline = performance.now() + SAMPLE_BUDGET_MS;
    try {
      // A new tile arriving during sampling must not invalidate every previous
      // worker result. This read-only snapshot holds a single set of shared edges.
      const snapshot = source.captureSurface?.() ?? source;
      const revision = snapshot.revision;
      const grids: DualGridOptions[] = [];
      for (const tile of tiles) {
        if (performance.now() >= deadline) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          deadline = performance.now() + SAMPLE_BUDGET_MS;
        }
        signal.throwIfAborted();
        if (revision !== snapshot.revision) return;
        grids.push(this.grid(snapshot, tile));
      }
      // Finish all edge constraints before transferring any height buffers.
      // Coarse edges can themselves depend on a coarser neighbour.
      grids.sort((a, b) => a.z - b.z);
      for (const fine of grids) {
        for (const coarse of grids) {
          if (coarse.z >= fine.z) break;
          alignBoundary(fine, coarse);
        }
      }
      for (const options of grids) {
        const tile = { x: options.x, y: options.y, z: options.z };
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
        staged.push({ tile, texture: '', uv: new Float32Array(3), vertices, count });
      }
      // A canceled view or changed vertical scale must not publish stale
      // positions. A newer data revision will immediately schedule refinement.
      if (!this.ready || !this.containsFocus(tiles) || source.exaggeration !== snapshot.exaggeration) return;
      const old = this.live;
      this.live = staged;
      this.revision = this.cover === tiles ? revision : -1;
      this.release(old);
    } catch (cause) {
      if (!signal.aborted) {
        this.wake = setTimeout(() => {
          this.wake = undefined;
          if (!this.disposed) this.dirty();
        }, RECOVERY_MS);
        this.report(cause);
      }
    } finally {
      if (this.live !== staged) this.release(staged);
      if (this.pending === controller) {
        this.pending = undefined;
        this.building = undefined;
        if (!this.disposed) this.dirty();
      }
    }
  }

  /**
   * Release a complete or partially staged generation.
   * @param patches Owned GPU buffers.
   * @example this.release(old)
   */
  private release(patches: SurfacePatch[]): void {
    for (const patch of patches) {
      if (patch.frame) this.services.bufferPool.release(patch.frame.uniform);
      this.services.bufferPool.release(patch.vertices);
    }
    patches.length = 0;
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
    this.release(this.live);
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
