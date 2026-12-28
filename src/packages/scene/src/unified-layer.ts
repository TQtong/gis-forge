import type { Layer } from './scene-graph.ts';
import type { LayerContext } from './layer-manager.ts';
import { UnifiedDraw, unifiedPipeline, type UnifiedStyle } from './unified-draw.ts';
import type { UnifiedRaster } from './unified-raster.ts';
import { unifiedTerrainPipeline } from './unified-terrain-gpu.ts';
import type { WorkerPool, RenderResourceServices } from '../../runtime/src/index.ts';
import type { Feature, Geometry, Position, CameraState, FilterExpression } from '../../core/src/types/index.ts';
import type { UnifiedMeshOptions } from '../../core/src/algorithm/unified-geometry.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { matchesGeoJSONFilter } from '../../layer-geojson/src/index.ts';

/** Minimum terrain elevation change (metres) that triggers re-clamping a circle layer. */
const TERRAIN_CLAMP_EPSILON_M = 0.25;
/** Maximum point anchors tracked per circle layer for live terrain elevation updates. */
const MAX_TERRAIN_TRACKED_POINTS = 1024;
/** Recursion guard for nested GeoJSON GeometryCollections when clamping point heights. */
const MAX_GEOMETRY_NESTING = 64;

/**
 * Clamp a GeoJSON point position to the exaggerated terrain surface while preserving
 * any explicit vertical offset (`point[2]`) above ground.
 * @param point Source `[lon, lat, alt?]` position.
 * @param sampleTerrain Active exaggerated terrain height sampler, in metres.
 * @param tracked Flat `[lon, lat, heightOrNaN, ...]` buffer recording sampled anchors.
 * @returns Clamped position (or original when uncovered) and whether terrain elevation applied.
 * @example clampPointToTerrain([110.08, 34.485], sampler, tracked)
 */
function clampPointToTerrain(
  point: Position,
  sampleTerrain: (lon: number, lat: number) => number | null,
  tracked: number[],
): { position: Position; clamped: boolean } {
  if (!Array.isArray(point) || point.length < 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
    return { position: point, clamped: false };
  }
  const raw = sampleTerrain(point[0], point[1]);
  const ground = raw !== null && Number.isFinite(raw) ? raw : Number.NaN;
  if (tracked.length < MAX_TERRAIN_TRACKED_POINTS * 3) {
    tracked.push(point[0], point[1], ground);
  }
  if (Number.isNaN(ground)) {
    return { position: point, clamped: false };
  }
  // Treat an explicit 3rd coordinate as relative height above the terrain surface.
  const rawOffset = point[2];
  const offset = typeof rawOffset === 'number' && Number.isFinite(rawOffset) ? rawOffset : 0;
  return { position: [point[0], point[1], ground + offset], clamped: true };
}

/**
 * Recursively clamp Point / MultiPoint / GeometryCollection coordinates for circle layers
 * without mutating the source feature objects retained for picking and inspection.
 * @param geometry Source GeoJSON geometry.
 * @param sampleTerrain Active exaggerated terrain height sampler, in metres.
 * @param tracked Flat `[lon, lat, heightOrNaN, ...]` buffer recording sampled anchors.
 * @param depth Nesting counter guarding against malformed cyclic collections.
 * @returns Updated geometry (reusing reference when unchanged) and whether any point clamped.
 * @example clampCircleGeometry(feature.geometry, sampler, tracked)
 */
function clampCircleGeometry(
  geometry: Geometry,
  sampleTerrain: (lon: number, lat: number) => number | null,
  tracked: number[],
  depth = 0,
): { geometry: Geometry; clamped: boolean } {
  if (depth > MAX_GEOMETRY_NESTING) return { geometry, clamped: false };
  if (geometry.type === 'Point') {
    const res = clampPointToTerrain(geometry.coordinates, sampleTerrain, tracked);
    return res.clamped
      ? { geometry: { type: 'Point', coordinates: res.position }, clamped: true }
      : { geometry, clamped: false };
  }
  if (geometry.type === 'MultiPoint') {
    let anyClamped = false;
    const coords = geometry.coordinates.map((pt) => {
      const res = clampPointToTerrain(pt, sampleTerrain, tracked);
      if (res.clamped) anyClamped = true;
      return res.position;
    });
    return anyClamped
      ? { geometry: { type: 'MultiPoint', coordinates: coords }, clamped: true }
      : { geometry, clamped: false };
  }
  if (geometry.type === 'GeometryCollection') {
    let anyClamped = false;
    const geometries = geometry.geometries.map((part) => {
      const res = clampCircleGeometry(part, sampleTerrain, tracked, depth + 1);
      if (res.clamped) anyClamped = true;
      return res.geometry;
    });
    return anyClamped
      ? { geometry: { type: 'GeometryCollection', geometries }, clamped: true }
      : { geometry, clamped: false };
  }
  return { geometry, clamped: false };
}

/** Source-specific streaming operations supplied by the composition root. */
export interface TileFeed {
  /** Select content for a geographical viewport. */
  update(lon: number, lat: number, zoom: number, width: number, height: number): void;
  /** Cancel requests, dispose worker and retire evicted content. */
  destroy(): void;
}

/** Map-owned source, style and device services; no layer owns the underlying map. */
export interface WorldLayerOptions {
  /** Unique layer key. */ id: string;
  /** Unique source key. */ source: string;
  /** Geometry representation. */ kind: UnifiedMeshOptions['kind'] | 'raster';
  /** Shared coordinate system. */ style: UnifiedStyle;
  /** Engine-owned worker queue. */ workers: WorkerPool;
  /** Initial paint properties. */ paint?: Record<string, unknown>;
  /** Initial visibility. */ layout?: Record<string, unknown>;
  /** Inclusive lower zoom bound. */ minzoom?: number;
  /** Exclusive upper zoom bound. */ maxzoom?: number;
  /** Source predicate. */ filter?: FilterExpression;
  /** Already parsed source data shared by all layers. */ features?: Promise<readonly Feature[]>;
  /** Raster cache factory. Accepts a pending surface pipeline and lazy terrain pipeline factory for fast startup. */
  raster?: (
    device: GPUDevice,
    services: RenderResourceServices,
    pipeline: GPURenderPipeline | Promise<GPURenderPipeline>,
    terrainPipeline?: GPURenderPipeline | (() => Promise<GPURenderPipeline>),
  ) => UnifiedRaster;
  /** Geometry tile source factory. */ tiles?: (change: (features: Feature[]) => void) => TileFeed;

  /** Dynamic failure reporting. */ report: (cause: unknown) => void;
  /** Invalidate the current frame. */ dirty: () => void;
  /** Persistent application state. */ state: (id: string | number) => Record<string, unknown>;
  /** Optional exaggerated terrain height sampler (metres) for clamping surface circle markers. */
  sampleTerrain?: (lon: number, lat: number) => number | null;
}

/** One immutable mesh generation, also used to resolve pending reads after a data update. */
export interface WorldBatch {
  /** Inputs in encoded order. */ features: readonly Feature[];
  /** Device-local draw, absent for an empty source. */ draw?: UnifiedDraw;
  /** Keep the offset uniform and shader in sync until the next generation is ready. */ cartography: boolean;
  /** True when circle elevations align with active terrain and share the ENU targetElevation shift. */
  terrainClamped: boolean;
}

/** A common layer contract for raster, vector, extrusion and spatial mesh data. */
export class UnifiedLayer implements Layer {
  readonly projection = 'geodetic';
  readonly id: string;
  readonly source: string;
  readonly type: string;
  visible: boolean;
  opacity = 1;
  zIndex = 0;
  isLoaded = false;
  batch?: WorldBatch;
  raster?: UnifiedRaster;
  private readonly opts: WorldLayerOptions;
  private readonly paint: Record<string, unknown>;
  private readonly layout: Record<string, unknown>;
  private readonly abort = new AbortController();
  private stream?: TileFeed;
  private pending: Promise<void> = Promise.resolve();
  private pipeline: GPURenderPipeline[] = [];
  private device?: GPUDevice;
  private services?: RenderResourceServices;
  private features: readonly Feature[] = [];
  private revision = 0;
  private zoom = 0;
  private readonly selected: number[] = [];
  /** Offset allocated only for the current frame, independent of the data generation. */
  pickOffset = 0;
  private job?: AbortController;
  /** Flat `[lon, lat, sampledHeightOrNaN, ...]` anchors for live terrain re-clamping on circle layers. */
  private terrainSamples: number[] = [];
  /** Guards against redundant terrain-clamp refreshes while a worker rebuild is already in flight. */
  private rebuilding = false;

  /** Store the data binding independently of the GPU. @param opts Source and scene. @example new UnifiedLayer(options) @stability internal */
  constructor(opts: WorldLayerOptions) {
    this.opts = opts;
    this.id = opts.id;
    this.source = opts.source;
    this.type = opts.kind;
    this.paint = { ...opts.paint };
    this.layout = { ...opts.layout };
    this.visible = this.layout.visibility !== 'none';
    this.updateOpacity();
  }
  /** @inheritdoc */
  get renderOrder(): number {
    return this.zIndex;
  }
  /** @inheritdoc */
  get isTransparent(): boolean {
    return this.opacity < 1;
  }
  /** @inheritdoc */
  onAdd(ctx: LayerContext): void {
    if (!ctx.gpuDevice || !ctx.renderServices)
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Missing map device.');
    this.device = ctx.gpuDevice;
    this.services = ctx.renderServices;
    this.pending = this.initialize(ctx.gpuDevice, ctx.renderServices);
    void this.pending.catch((cause) => {
      if (!this.abort.signal.aborted) this.opts.report(cause);
    });
  }
  /** @inheritdoc */
  whenReady(): Promise<void> {
    return this.pending;
  }

  /**
   * Wait for the real render pipelines, and for initial geometry if this is a static source.
   * For raster layers, overlaps surface pipeline compilation with root tile fetch/decode/mesh
   * work and defers terrain displacement shader compilation until a terrain layer activates.
   * @param device Current device.
   * @param services Shared render services.
   * @returns Ready generation.
   * @example await this.initialize(device,services)
   */
  private async initialize(device: GPUDevice, services: RenderResourceServices): Promise<void> {
    const surfacePromise = unifiedPipeline(services, 'surface');
    const variants = [surfacePromise];
    if (this.type === 'fill-extrusion') variants.push(unifiedPipeline(services, 'shadow'));
    if (this.opts.raster) {
      // 仅当视图真正激活地形起伏时才按需编译 1,655 行重型地形管线，冷启动无地形零开销。
      let terrainPromise: Promise<GPURenderPipeline> | undefined;
      const lazyTerrainPipeline = (): Promise<GPURenderPipeline> =>
        (terrainPromise ??= unifiedTerrainPipeline(services));
      // 立即启动根瓦片下载与 Worker 网格构建，与 surface 管线编译完全并行。
      this.raster = this.opts.raster(device, services, surfacePromise, lazyTerrainPipeline);
      this.raster.setPolarOnly(this.paint['raster-polar-only'] === true);
      const [pipelines] = await Promise.all([Promise.all(variants), this.raster.initialize()]);
      if (this.abort.signal.aborted) return;
      this.pipeline = pipelines;
    } else {
      const [pipelines, features] = await Promise.all([
        Promise.all(variants),
        this.opts.features,
      ]);
      if (this.abort.signal.aborted) return;
      this.pipeline = pipelines;
      if (this.opts.tiles) {
        this.stream = this.opts.tiles((updated) => {
          this.features = updated;
          this.refresh();
        });
      } else {
        this.features = features ?? [];
        await this.rebuild();
      }
    }
    if (!this.abort.signal.aborted) {
      this.isLoaded = true;
      this.opts.dirty();
    }
  }

  /** Atomically swap style-dependent geometry. @returns Completed GPU upload. @example await this.rebuild() */
  private async rebuild(): Promise<void> {
    const kind = this.opts.kind;
    if (kind === 'raster' || !this.device || !this.services || !this.pipeline.length || this.abort.signal.aborted)
      return;
    const revision = ++this.revision;
    this.rebuilding = true;
    this.job?.abort();
    this.job = new AbortController();
    const features = this.features.filter((f) => matchesGeoJSONFilter(f, this.opts.filter, this.zoom));
    const first = 1;
    const key = kind + '-color';
    const color = String(this.paint[key] ?? '#cedadf');
    const sampleTerrain = kind === 'circle' ? this.opts.sampleTerrain : undefined;
    const sampledPoints: number[] = [];
    let anyPointClamped = false;
    // Preserve IDs and original properties for picking, even if the render style overrides them.
    // For circle layers on terrain-enabled maps, clamp worker coordinates to live exaggerated DEM height.
    const styled = features.map((f) => {
      const state = f.id === undefined ? undefined : this.opts.state(f.id);
      const override = state?.color ?? this.paint[key];
      let geometry = f.geometry;
      if (sampleTerrain && geometry) {
        const clamped = clampCircleGeometry(geometry, sampleTerrain, sampledPoints);
        geometry = clamped.geometry;
        if (clamped.clamped) anyPointClamped = true;
      }
      const needsProperties = override !== undefined;
      if (!needsProperties && geometry === f.geometry) return f;
      return {
        ...f,
        geometry,
        properties: needsProperties ? { ...f.properties, color: override } : f.properties,
      };
    });
    // Share terrain's targetElevation shift and slope-safe billboard bias whenever terrain is active
    // or any circle anchor resolved a terrain height, avoiding floating markers during DEM streaming.
    const terrainClamped =
      kind === 'circle' &&
      sampleTerrain !== undefined &&
      (anyPointClamped || this.opts.style.terrain !== undefined);
    const options: UnifiedMeshOptions = {
      kind,
      firstId: first,
      color,
      selectionMarker: this.paint['selection-marker'] === true,
      width: Number(this.paint['line-width'] ?? 2),
      radius: Number(this.paint['circle-radius'] ?? 6),
      height: Number(this.paint['fill-extrusion-height'] ?? 10),
      base: Number(this.paint['fill-extrusion-base'] ?? 0),
    };
    const input = { operation: 'unified-mesh', features: styled, options };
    // Opted-in lines and fills drape their fragments. Symbols keep their billboard depth,
    // and meshes, extrusions and imagery always retain their original geometry.
    const cartography =
      this.paint['cartographic-offset'] === true && (kind === 'line' || kind === 'fill' || kind === 'circle');
    const draped = cartography && kind !== 'circle';
    try {
      const mesh = this.opts.workers.submit<typeof input, Float32Array>({
        id: 'world-' + this.id + '-' + first + '-' + revision,
        type: 'custom',
        input,
        priority: 1,
        abortSignal: this.job.signal,
      });
      const [{ output }, pipeline] = await Promise.all([
        mesh,
        draped ? unifiedPipeline(this.services, 'cartography') : undefined,
      ]);
      if (this.abort.signal.aborted || revision !== this.revision) return;
      const previous = this.batch;
      this.terrainSamples = sampledPoints;
      this.batch = {
        features,
        cartography,
        terrainClamped,
        draw: output.length
          ? new UnifiedDraw(
              this.device,
              this.services,
              output,
              pipeline ? [pipeline] : this.pipeline,
              undefined,
              features.length,
            )
          : undefined,
      };
      previous?.draw?.destroy();
      this.syncState();
      this.opts.dirty();
    } catch (cause) {
      if (!this.abort.signal.aborted && revision === this.revision) throw cause;
    } finally {
      if (revision === this.revision) this.rebuilding = false;
    }
  }

  /** Re-evaluate a dynamic style without blocking a camera frame. @example layer.refresh() @stability internal */
  refresh(): void {
    if (!this.pipeline.length || this.abort.signal.aborted) return;
    this.pending = this.rebuild();
    void this.pending.catch(this.opts.report);
  }
  /** Map selected identities back to GPU tokens after a new tile generation. @example layer.syncState() @stability internal */
  syncState(): void {
    const batch = this.batch;
    if (!batch) return;
    this.selected.length = 0;
    batch.features.forEach((feature, index) => {
      if (feature.id !== undefined && this.opts.state(feature.id).selected === true) this.selected.push(1 + index);
    });
    batch.draw?.select(this.selected);
    this.opts.dirty();
  }
  /** @inheritdoc */
  onUpdate(_dt: number, camera: CameraState): void {
    const { center, zoom } = camera,
      style = this.opts.style;
    if (this.opts.filter && this.zoom !== zoom && JSON.stringify(this.opts.filter).includes('"zoom"')) {
      this.zoom = zoom;
      this.refresh();
    }
    this.zoom = zoom;
    if (!this.inRange()) return;
    this.raster?.update(center[0], center[1], zoom, style);
    this.raster?.updateTerrain(center[0], center[1], zoom, style);
    this.stream?.update(center[0], center[1], zoom, style.width, style.height);
    this.syncTerrainClamp();
  }

  /**
   * Re-sample active circle anchors against streaming terrain tiles and rebuild when
   * DEM availability or surface elevation changes beyond the clamping threshold.
   * @example this.syncTerrainClamp()
   */
  private syncTerrainClamp(): void {
    const sampleTerrain = this.opts.sampleTerrain;
    const batch = this.batch;
    if (this.opts.kind !== 'circle' || !sampleTerrain || this.rebuilding || !batch) return;
    const terrainActive = this.opts.style.terrain !== undefined;
    const samples = this.terrainSamples;
    if (!samples.length) return;
    let anySampled = false;
    for (let i = 0; i < samples.length; i += 3) {
      const raw = sampleTerrain(samples[i], samples[i + 1]);
      const next = raw !== null && Number.isFinite(raw) ? raw : Number.NaN;
      const prev = samples[i + 2];
      if (!Number.isNaN(next)) anySampled = true;
      if (
        Number.isNaN(prev) !== Number.isNaN(next) ||
        (!Number.isNaN(prev) && Math.abs(next - prev) > TERRAIN_CLAMP_EPSILON_M)
      ) {
        this.refresh();
        return;
      }
    }
    const shouldClamp = anySampled || terrainActive;
    if (shouldClamp !== batch.terrainClamped) {
      this.refresh();
    }
  }
  /** Only dispatch visible layers in their declared zoom interval. @returns Drawable flag. @example this.inRange() */
  private inRange(): boolean {
    return (
      this.visible &&
      this.opacity > 0 &&
      this.zoom >= (this.opts.minzoom ?? 0) &&
      this.zoom < (this.opts.maxzoom ?? Infinity)
    );
  }
  /** @inheritdoc */
  encode(pass: GPURenderPassEncoder): void {
    if (!this.inRange()) {
      if (
        this.visible &&
        this.selected.length &&
        this.zoom < (this.opts.minzoom ?? 0) &&
        this.paint['selection-marker'] === true
      ) {
        this.batch?.draw?.encode(pass, this.opts.style, this.pickOffset, this.opacity, false, true);
      }
      return;
    }
    const style = this.opts.style;
    this.raster?.encode(pass, style, this.opacity, this.paint['raster-preload'] === true);
    const draw = this.batch?.draw;
    if (draw && style.shadows && style.perspective > 0 && this.type === 'fill-extrusion')
      draw.encode(pass, style, 0, this.opacity, true);
    draw?.encode(
      pass,
      style,
      this.pickOffset,
      this.opacity,
      false,
      false,
      this.batch?.cartography,
      undefined,
      false,
      undefined,
      this.batch?.terrainClamped ?? false,
    );
  }
  /** @inheritdoc */
  onRemove(): void {
    this.abort.abort();
    this.job?.abort();
    this.stream?.destroy();
    this.raster?.destroy();
    this.batch?.draw?.destroy();
    this.batch = undefined;
    this.terrainSamples.length = 0;
    this.rebuilding = false;
    this.features = [];
    this.isLoaded = false;
  }
  /** @inheritdoc */
  setLayoutProperty(name: string, value: unknown): void {
    this.layout[name] = value;
    if (name === 'visibility') {
      this.visible = value !== 'none';
      if (!this.visible) this.raster?.suspend();
    }
    this.opts.dirty();
  }
  /** @inheritdoc */
  getLayoutProperty(name: string): unknown {
    return this.layout[name];
  }
  /**
   * Sample the currently rendered relief elevation of this layer, excluding
   * hidden, transparent or preloading imagery layers that do not draw yet.
   * @param lon Geodetic longitude in degrees.
   * @param lat Geodetic latitude in degrees.
   * @returns Exaggerated rendered elevation in metres, or null when unavailable.
   * @example layer.querySurfaceElevation(110.08, 34.485)
   * @stability internal
   */
  querySurfaceElevation(lon: number, lat: number): number | null {
    if (!this.visible || this.opacity <= 0 || this.paint['raster-preload'] === true || !this.raster) return null;
    return this.raster.querySurfaceElevation(lon, lat);
  }

  /**
   * Return current source statistics for the workbench, without exposing GPU leases.
   * @returns Visible content or an imagery status snapshot.
   * @example layer.getData()
   * @stability internal
   */
  getData(): unknown {
    const raster = this.raster;
    if (!raster) return this.features;
    return {
      visibleTiles: this.inRange() ? raster.visibleTiles : 0,
      level: raster.imageryLevel, cacheBytes: raster.cacheBytes, pendingTiles: raster.pendingTiles,
      failedTiles: raster.failedTiles, terrainTiles: raster.terrainTileCount,
      hasTerrainImagery: raster.hasTerrainImagery,
      surfaceReady: this.isLoaded && (!this.opts.style.terrain || raster.focalTerrainReady),
    };
  }

  /** @inheritdoc */
  setPaintProperty(name: string, value: unknown): void {
    if (name === 'raster-polar-only') this.raster?.setPolarOnly(value === true);
    this.paint[name] = value;
    if (name.endsWith('-opacity')) this.updateOpacity();
    else if (this.type !== 'raster') this.refresh();
    this.opts.dirty();
  }
  /** Read premultiplied coverage from the typed layer prefix. @example this.updateOpacity() */
  private updateOpacity(): void {
    const value = Number(this.paint[this.type + '-opacity'] ?? 1);
    if (!Number.isFinite(value))
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid opacity.', { id: this.id });
    this.opacity = Math.min(1, Math.max(0, value));
  }
  /** @inheritdoc */
  getPaintProperty(name: string): unknown {
    return this.paint[name];
  }
  /** Update source filtering for all geometry types. @param filter Style expression. @example layer.filterBy(filter) @stability internal */
  filterBy(filter: FilterExpression): void {
    this.opts.filter = filter;
    this.refresh();
  }
}
