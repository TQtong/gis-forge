import { geodeticToECEF, WGS84_A } from '../../core/src/geo/ellipsoid.ts';
import { groundResolution } from '../../core/src/geo/mercator.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { create, multiply } from '../../core/src/math/mat4d.ts';
import { transformMat4 } from '../../core/src/math/vec3d.ts';
import type { Feature } from '../../core/src/types/index.ts';
import { TileStream, type UnifiedTileOptions } from '../../runtime/src/tile-stream.ts';
import type { BoundingVolume, TileNode } from './tileset-traversal.ts';

/** Prevent cyclic external references and malformed trees from exhausting the stack. */
const MAX_DEPTH = 64;
/** Conversion from API angles to radians. */
const RAD = Math.PI / 180;
/** Overscan terrain and tilted views. Bounds are conservative; GPU clipping is exact. */
const OVERSCAN = 2.5;
/** 3D Tiles default SSE in CSS pixels. */
const DEFAULT_SSE = 16;

/** A precomputed subtree. Tree placement, not resource URL, identifies a repeated model. */
interface Branch {
  /** Stable path from root. */
  key:string;
  /** Absolute URIs relative to the containing manifest. */
  urls:string[];
  /** Up axis inherited from tileset metadata. */
  axis:'X'|'Y'|'Z';
  /** Depth including external references. */
  depth:number;
  /** Effective refinement policy. */
  additive:boolean;
  /** Screen-space refinement numerator in metres. */
  error:number;
  /** Local-to-ECEF matrix. */
  transform:Float64Array;
  /** Bounding sphere ECEF centre. */
  center:Float64Array;
  /** Bounding sphere radius in metres. */
  radius:number;
  /** Explicit child tiles. */
  children:Branch[];
}

/** Reject invalid external content using structured layer errors.
 * @param message Validation failure.
 * @returns Does not return.
 * @example rejectTile('Bad sphere.')
 */
function rejectTile(message:string):never {
  throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED,message,{});
}

/** Resolve relative tileset references without relying on the page directory for nested tilesets.
 * @param url Manifest or model URI.
 * @param base Parent URL.
 * @returns Absolute HTTP(S), blob or data URL.
 * @example resourceURL('tile.glb','https://example.org/a/tileset.json')
 */
function resourceURL(url:string,base?:string):string {
  if (typeof url !== 'string' || !url.trim()) rejectTile('Missing tile content URL.');
  let target:URL;
  try { target = new URL(url,base); }
  catch { return rejectTile('Invalid tile content URL.'); }
  if (!['http:','https:','blob:','data:'].includes(target.protocol)) rejectTile('Unsupported tile scheme.');
  return target.href;
}

/** Check explicit numeric arrays, including those received from a remote tileset.
 * @param values Raw JSON array.
 * @param n Expected length.
 * @returns Whether the array is usable.
 * @example validNumbers(node.transform,16)
 */
function validNumbers(values:unknown,n:number): values is number[] {
  return Array.isArray(values) && values.length === n && values.every(Number.isFinite);
}

/** Express a tile bounding volume in ECEF. Region is already georeferenced by specification.
 * @param out Normalized branch.
 * @param volume Original sphere, oriented box or cartographic region.
 * @param scale Maximum transform scale.
 * @returns Nothing.
 * @example bounds(branch, tile.boundingVolume, 1)
 */
function bounds(out:Branch,volume:BoundingVolume,scale:number):void {
  if (validNumbers(volume?.region,6)) {
    const [west,south,east,north,min,max] = volume.region;
    if (north < south || max < min || south < -Math.PI/2 || north > Math.PI/2) rejectTile('Invalid region bounds.');
    const span = east < west ? east + 2*Math.PI - west : east-west;
    geodeticToECEF(out.center, west + span / 2, (south+north)/2, (min+max)/2);
    // Upper bound from the sum of meridian, parallel and height displacement.
    out.radius = (WGS84_A * 1.01 + Math.max(Math.abs(min),Math.abs(max))) * (span + north - south) / 2 + (max-min)/2;
  } else {
    if (validNumbers(volume?.sphere,4)) {
      out.center.set(volume.sphere.slice(0,3));
      out.radius = scale * volume.sphere[3];
    } else if (validNumbers(volume?.box,12)) {
      out.center.set(volume.box.slice(0,3));
      // The norm of all nine half-axis entries bounds the OBB diagonal.
      out.radius = scale * Math.hypot(...volume.box.slice(3));
    } else rejectTile('A 3D tile requires a boundingVolume.');
    transformMat4(out.center,out.center,out.transform);
  }
  if (out.radius < 0 || !Number.isFinite(out.radius) || !out.center.every(Number.isFinite)) rejectTile('Invalid volume.');
}

/** Compile explicit tile hierarchy once per manifest download, including parent transforms.
 * @param json Loaded manifest.
 * @param url Its absolute URL.
 * @param key Placement path.
 * @param parent Parent placement for an external manifest.
 * @returns Root branch of the new subtree.
 * @example compileManifest(json,url,'root')
 */
function compileManifest(json:unknown,url:string,key:string,parent?:Branch):Branch {
  if (!json || typeof json !== 'object' || !('root' in json)) rejectTile('Expected tileset.json root.');
  const axis = (json as {asset?:{gltfUpAxis?:string}}).asset?.gltfUpAxis ?? 'Y';
  if (axis !== 'X' && axis !== 'Y' && axis !== 'Z') rejectTile('Invalid gltfUpAxis.');
  /** Accumulate transforms before selecting content.
   * @param raw Explicit OGC node.
   * @param path Stable source-local identifier.
   * @param ancestor Parent node, including across external boundaries.
   * @returns Prepared branch.
   * @example compile(root,key)
   */
  function compile(raw:TileNode,path:string,ancestor?:Branch):Branch {
    const depth = (ancestor?.depth ?? -1)+1;
    if (!raw || depth > MAX_DEPTH || !Number.isFinite(raw.geometricError) || raw.geometricError < 0 ||
      (raw.transform !== undefined && !validNumbers(raw.transform,16)) ||
      (raw.children !== undefined && !Array.isArray(raw.children))) rejectTile('Invalid explicit tile or depth.');
    if ('implicitTiling' in raw) rejectTile('Implicit tilesets require a subtree decoder.');
    const local = raw.transform === undefined ? create() : new Float64Array(raw.transform);
    const transform = ancestor ? multiply(create(),ancestor.transform,local) : local;
    const scale = Math.max(...[0,4,8].map(i => Math.hypot(transform[i],transform[i+1],transform[i+2])));
    if (!(scale > 0) || !Number.isFinite(scale)) rejectTile('Singular tileset scale.');
    const contents = 'contents' in raw ? raw.contents : raw.content ? [raw.content] : [];
    if (!Array.isArray(contents)) rejectTile('Invalid tile contents.');
    const refine = raw.refine?.toUpperCase();
    if (refine && refine !== 'ADD' && refine !== 'REPLACE') rejectTile('Unknown refinement mode.');
    const branch:Branch = {key:path,depth,transform,axis:axis as Branch['axis'],
      additive:refine ? refine === 'ADD' : ancestor?.additive ?? false,
      error:raw.geometricError * scale,center:new Float64Array(3),radius:0,
      urls:contents.map(item => resourceURL(item?.uri ?? item?.url,url)),children:[]};
    bounds(branch,raw.boundingVolume,scale);
    branch.children = (raw.children ?? []).map((child,i) => compile(child,path+'.'+i,branch));
    return branch;
  }
  return compile(json.root as TileNode,key,parent);
}

/** Unified source adapter for explicit OGC 3D Tiles with b3dm or GLB content. */
export class UnifiedTileset {
  private readonly stream: TileStream<Branch>;
  private readonly url:string;
  private readonly sse:number;
  private readonly center = new Float64Array(3);
  private resolution = 0;
  private range = 0;
  private active = false;
  private longitude = NaN;
  private latitude = NaN;

  /** Keep geometry and material data alive when the map changes projections.
   * @param options Source URL and permitted screen-space error.
   * @param changed Visible georeferenced features.
   * @param fail Structured loading or decoding errors.
   * @example new UnifiedTileset({url:'/city/tileset.json'}, render, report)
   * @stability experimental
   */
  constructor(options:UnifiedTileOptions,changed:(features:Feature[])=>void,fail:(cause:unknown)=>void) {
    this.sse = options?.maximumScreenSpaceError ?? DEFAULT_SSE;
    if (!Number.isFinite(this.sse) || this.sse <= 0 || typeof options?.url !== 'string' || !options.url.trim()) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC,'Expected a 3D Tiles URL and positive SSE.',{});
    }
    this.url = resourceURL(options.url,globalThis.document?.baseURI ?? globalThis.location?.href);
    this.stream = new TileStream<Branch>(() => this.select(),changed,fail);
  }

  /** Update a conservative ground footprint shared by transformed and planar camera states.
   * @param lon Centre longitude in degrees.
   * @param lat Centre latitude in degrees.
   * @param zoom Zoom for a 512px world at level zero.
   * @param width CSS width.
   * @param height CSS height.
   * @returns Nothing.
   * @example tiles.update(0,0,12,900,600)
   * @stability experimental
   */
  update(lon:number,lat:number,zoom:number,width:number,height:number):void {
    if (!this.stream.accepts(lon,lat,zoom,width,height)) { this.active = false; return; }
    const resolution = groundResolution(lat,zoom);
    const range = resolution * Math.hypot(width,height) * OVERSCAN;
    // While the camera is idle, only network/worker completions need to revisit the hierarchy.
    if (this.active && lon === this.longitude && lat === this.latitude &&
      resolution === this.resolution && range === this.range) return;
    this.active = true;
    this.longitude = lon;
    this.latitude = lat;
    geodeticToECEF(this.center,lon*RAD,lat*RAD,0);
    this.resolution = resolution;
    this.range = range;
    this.select();
  }

  /** Select the current tree, prioritising the nearest available ancestor over holes.
   * @returns Nothing.
   * @example this.select()
   */
  private select():void {
    if (!this.active || !this.stream.begin()) return;
    const root = this.stream.get('manifest',this.url,json => compileManifest(json,this.url,'root'))?.document;
    const selected:Feature[][] = [];
    if (root) this.visit(root,selected);
    this.stream.finish(selected);
  }

  /** Walk visible tiles and keep a REPLACE parent until every visible branch has coverage.
   * @param node Current placement.
   * @param selected Selected source blocks in append order.
   * @returns Whether no visible portion of this subtree is missing.
   * @example this.visit(root,selected)
   */
  private visit(node:Branch,selected:Feature[][]):boolean {
    const distance = Math.hypot(node.center[0]-this.center[0], node.center[1]-this.center[1],
      node.center[2]-this.center[2]) - node.radius;
    if (distance > this.range) return true;
    const start = selected.length;
    let parentReady = true;
    for (const [i,url] of node.urls.entries()) {
      const key = node.key + '/' + i;
      if (/\.json(?:$|[?#])/i.test(url)) {
        const nested = this.stream.get(key,url,json => compileManifest(json,url,key,node))?.document;
        if (!nested || !this.visit(nested,selected)) parentReady = false;
      } else {
        const body = this.stream.get(key,url,'tiles3d-bvh',{key,transform:node.transform,axis:node.axis})?.features;
        if (body) selected.push(body);
        else parentReady = false;
      }
    }
    // At the focused ground plane, projected error is geometric error divided by metres/pixel.
    if (!node.children.length || (node.urls.length && node.error <= this.sse * this.resolution)) return parentReady;
    const childStart = selected.length;
    let childrenReady = true;
    for (const child of node.children) if (!this.visit(child,selected)) childrenReady = false;
    if (!node.urls.length) return childrenReady;
    if (node.additive) return parentReady && childrenReady;
    if (childrenReady) {
      selected.splice(start,childStart-start);
      return true;
    }
    if (parentReady) selected.length = childStart;
    return parentReady;
  }

  /** Stop loading and release visible geometry and worker slots.
   * @returns Nothing.
   * @example tiles.destroy()
   * @stability experimental
   */
  destroy():void { this.active = false; this.stream.destroy(); }
}
