import type { Layer } from './scene-graph.ts';
import type { LayerContext } from './layer-manager.ts';
import { UnifiedDraw, unifiedPipeline, type UnifiedStyle } from './unified-draw.ts';
import type { UnifiedRaster } from './unified-raster.ts';
import { unifiedTerrainPipeline } from './unified-terrain-gpu.ts';
import type { WorkerPool, RenderResourceServices } from '../../runtime/src/index.ts';
import type { Feature, CameraState, FilterExpression } from '../../core/src/types/index.ts';
import type { UnifiedMeshOptions } from '../../core/src/algorithm/unified-geometry.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { matchesGeoJSONFilter } from '../../layer-geojson/src/index.ts';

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
  /** Raster cache factory. */ raster?: (
    device: GPUDevice,
    services: RenderResourceServices,
    pipeline: GPURenderPipeline,
    terrainPipeline?: GPURenderPipeline,
  ) => UnifiedRaster;
  /** Geometry tile source factory. */ tiles?: (change: (features: Feature[]) => void) => TileFeed;

  /** Dynamic failure reporting. */ report: (cause: unknown) => void;
  /** Invalidate the current frame. */ dirty: () => void;
  /** Persistent application state. */ state: (id: string | number) => Record<string, unknown>;
}

/** One immutable mesh generation, also used to resolve pending reads after a data update. */
export interface WorldBatch {
  /** Inputs in encoded order. */ features: readonly Feature[];
  /** Device-local draw, absent for an empty source. */ draw?: UnifiedDraw;
  /** Keep the offset uniform and shader in sync until the next generation is ready. */ cartography: boolean;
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
   * @param device Current device.
   * @param services Shared render services.
   * @returns Ready generation.
   * @example await this.initialize(device,services)
   */
  private async initialize(device: GPUDevice, services: RenderResourceServices): Promise<void> {
    const variants = [unifiedPipeline(services, 'surface')];
    if (this.type === 'fill-extrusion') variants.push(unifiedPipeline(services, 'shadow'));
    const [pipelines, terrainPipeline, features] = await Promise.all([
      Promise.all(variants),
      this.opts.raster ? unifiedTerrainPipeline(services) : Promise.resolve(undefined),
      this.opts.features,
    ]);
    if (this.abort.signal.aborted) return;
    this.pipeline = pipelines;
    if (this.opts.raster) {
      this.raster = this.opts.raster(device, services, pipelines[0], terrainPipeline);
      this.raster.setPolarOnly(this.paint['raster-polar-only'] === true);
      await this.raster.initialize();
    } else if (this.opts.tiles) {
      this.stream = this.opts.tiles((updated) => {
        this.features = updated;
        this.refresh();
      });
    } else {
      this.features = features ?? [];
      await this.rebuild();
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
    this.job?.abort();
    this.job = new AbortController();
    const features = this.features.filter((f) => matchesGeoJSONFilter(f, this.opts.filter, this.zoom));
    const first = 1;
    const key = kind + '-color';
    const color = String(this.paint[key] ?? '#cedadf');
    // Preserve IDs and original properties for picking, even if the render style overrides them.
    const styled = features.map((f) => {
      const state = f.id === undefined ? undefined : this.opts.state(f.id);
      const override = state?.color ?? this.paint[key];
      return override === undefined ? f : { ...f, properties: { ...f.properties, color: override } };
    });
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
      this.batch = {
        features,
        cartography,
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
    draw?.encode(pass, style, this.pickOffset, this.opacity, false, false, this.batch?.cartography);
  }
  /** @inheritdoc */
  onRemove(): void {
    this.abort.abort();
    this.job?.abort();
    this.stream?.destroy();
    this.raster?.destroy();
    this.batch?.draw?.destroy();
    this.batch = undefined;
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
