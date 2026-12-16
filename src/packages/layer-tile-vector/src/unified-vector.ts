import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { lngLatToPixel, TILE_SIZE } from '../../core/src/geo/mercator.ts';
import type { Feature, TileCoord } from '../../core/src/types/index.ts';
import { TileStream, type UnifiedTileOptions } from '../../runtime/src/tile-stream.ts';

/** Highest source level used when the template omits a maximum. */
const DEFAULT_MAX_ZOOM = 22;
/** Additional coverage for rotation, tilted viewports and partial cells. */
const MARGIN = 1.25;
/** Avoid pathological allocations on exceptionally large offscreen surfaces. */
const MAX_CELLS_PER_AXIS = 32;

/** Map source serving the same logical MVT features in planar, tilted and globe views. */
export class UnifiedVectorTiles {
  private readonly stream: TileStream;
  private readonly url: string;
  private readonly sourceLayer?: string;
  private readonly max: number;
  private readonly min: number;
  private readonly center = new Float64Array(2);
  private cells: TileCoord[] = [];
  private signature = '';

  /** Configure an XYZ URL and optional logical layer.
   * @param options URL template and source LOD limits.
   * @param changed Receives complete visible features after each change.
   * @param fail Receives structured loading and decoding errors.
   * @example new UnifiedVectorTiles({url:'/map/{z}/{x}/{y}.pbf'}, update, fail)
   * @stability experimental
   */
  constructor(options:UnifiedTileOptions,changed:(features:Feature[])=>void,fail:(cause:unknown)=>void) {
    this.min = options?.minzoom ?? 0;
    this.max = options?.maxzoom ?? DEFAULT_MAX_ZOOM;
    if (typeof options?.url !== 'string' || !['{x}','{y}','{z}'].every(token => options.url.includes(token)) ||
      !Number.isInteger(this.min) || !Number.isInteger(this.max) || this.min < 0 || this.max > 30 || this.min > this.max) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC,'Expected an XYZ vector URL and valid zoom limits.',{});
    }
    this.url = options.url;
    this.sourceLayer = options.sourceLayer;
    this.stream = new TileStream(() => this.select(), changed, fail);
  }

  /** Recompute coverage only when the integer tile range changes.
   * @param lon View longitude in degrees.
   * @param lat View latitude in degrees.
   * @param zoom Continuous 512px map zoom.
   * @param width CSS pixels.
   * @param height CSS pixels.
   * @returns Nothing.
   * @example source.update(121,31,14,1280,720)
   * @stability experimental
   */
  update(lon:number,lat:number,zoom:number,width:number,height:number): void {
    if (!this.stream.accepts(lon,lat,zoom,width,height)) {
      this.signature = ''; this.cells = []; return;
    }
    if (zoom < this.min) {
      this.signature = ''; this.cells = []; this.stream.begin(); this.stream.finish([]); return;
    }
    const z = Math.min(this.max,Math.floor(zoom)), span = 2 ** z;
    lngLatToPixel(this.center,lon,lat,z);
    const x = this.center[0] / TILE_SIZE, y = this.center[1] / TILE_SIZE;
    // Use a rotation-invariant radius and wrap X before scheduling downloads.
    const radius = Math.min((MAX_CELLS_PER_AXIS - 1) / 2,
      MARGIN * Math.hypot(width,height) / (2 * TILE_SIZE * 2 ** (zoom-z)));
    const left = Math.floor(x-radius), right = Math.min(left+span-1, Math.floor(x+radius));
    const top = Math.max(0,Math.floor(y-radius)), bottom = Math.min(span-1,Math.floor(y+radius));
    const signature = [z,left,right,top,bottom].join('/');
    if (signature === this.signature) return;
    this.signature = signature;
    this.cells = [];
    for (let row = top; row <= bottom; row++) {
      for (let col = left; col <= right; col++) this.cells.push({x:(col % span + span) % span,y:row,z});
    }
    // Prioritize center cells, including those on the opposite side of the date line.
    const distance = (c:TileCoord):number => Math.hypot(c.y + 0.5 - y,
      c.x + 0.5 - x - Math.round((c.x + 0.5 - x) / span) * span);
    this.cells.sort((a,b) => distance(a)-distance(b));
    this.select();
  }

  /** Request an individual tile or consult its existing cache entry.
   * @param coord Normalized XYZ.
   * @param cachedOnly Avoid requesting off-LOD fallback data.
   * @returns Decoded tile if available.
   * @example this.lookup(coord,false)
   */
  private lookup(coord:TileCoord,cachedOnly:boolean):Feature[]|undefined {
    const {x,y,z} = coord;
    const url = this.url.replaceAll('{x}',String(x)).replaceAll('{y}',String(y)).replaceAll('{z}',String(z));
    return this.stream.get([z,x,y].join('/'),url,'mvt-decode',{coord,sourceLayer:this.sourceLayer},cachedOnly)?.features;
  }

  /** Retain a cached ancestor until its visible children have all decoded.
   * @returns Nothing.
   * @example this.select()
   */
  private select():void {
    // Each pass repins the active set, including when triggered by a worker response.
    if (!this.stream.begin()) return;
    const ready = new Map<TileCoord,Feature[]>();
    const parents = new Map<string,{coord:TileCoord,items:Feature[]}>();
    for (const cell of this.cells) {
      const body = this.lookup(cell,false);
      if (body) { ready.set(cell,body); continue; }
      // Prefer the most detailed existing coverage. A cached root should not flatten a city.
      for (let z = cell.z - 1; z >= this.min; z--) {
        const x = cell.x >>> (cell.z-z), y = cell.y >>> (cell.z-z);
        const parent = this.lookup({x,y,z},true);
        if (parent) { parents.set([z,x,y].join('/'),{coord:{x,y,z},items:parent}); break; }
      }
    }
    // Remove nested fallbacks when another sibling requires a coarser ancestor.
    for (const parent of parents.values()) ready.set(parent.coord,parent.items);
    const selected:Feature[][] = [];
    for (const [cell,items] of ready) {
      let covered = false;
      for (let z = this.min; parents.size && z < cell.z; z++) {
        const x = cell.x >>> (cell.z-z), y = cell.y >>> (cell.z-z);
        if (parents.has([z,x,y].join('/'))) { covered = true; break; }
      }
      if (!covered) selected.push(items);
    }
    this.stream.finish(selected);
  }

  /** Release downloads, workers and retained data.
   * @returns Nothing.
   * @example source.destroy()
   * @stability experimental
   */
  destroy():void {
    this.stream.destroy();
    this.cells.length = 0;
  }
}
