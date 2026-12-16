/** Worker-side tile decoding. No renderer or layer dependencies are loaded here. */
import { decodeMVT, type MVTFeature } from '../../core/src/algorithm/mvt-decoder.ts';
import { parseGLTF, type GLTFMaterial, type GLTFPrimitive } from '../../core/src/algorithm/gltf-parser.ts';
import { ecefToGeodetic } from '../../core/src/geo/ellipsoid.ts';
import { pixelToLngLat, TILE_SIZE } from '../../core/src/geo/mercator.ts';
import { create, multiply } from '../../core/src/math/mat4d.ts';
import { transformMat4 } from '../../core/src/math/vec3d.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { Feature, Geometry, Position, TileCoord } from '../../core/src/types/index.ts';

/** Fields passed through WorkerPool.submit for one visible tile. */
export interface TiledPayload {
  /** Vector tile coordinates, XYZ. */
  coord?: TileCoord;
  /** Logical MVT layer. */
  sourceLayer?: string;
  /** Accumulated local-to-ECEF matrix in column-major order. */
  transform?: Float64Array;
  /** Axis up in the glTF asset, default Y. */
  axis?: 'X' | 'Y' | 'Z';
  /** Tile tree path, stable across fetches. */
  key?: string;
}

/** Convert radians to WGS84 degrees. */
const DEGREES = 180 / Math.PI;
/** 3D Tiles 1.0 b3dm little-endian header magic and byte size. */
const B3DM = 0x6d643362;
const HEADER = 28;
/** Restrict traversal to a finite height even for cyclic glTF scenes. */
const MAX_DEPTH = 256;

/** Propagate a structured failure through the worker response.
 * @param message Reason for rejecting the tile.
 * @returns Does not return.
 * @example invalid('Unknown content.')
 */
function invalid(message: string): never {
  throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED, message, {});
}

/** Convert tile-local coordinates to lon/lat and group exterior rings with holes.
 * @param entry Decoded MVT geometry.
 * @param coord Tile index.
 * @param extent Layer coordinate extent.
 * @returns RFC 7946 geometry, or null for unknown/empty primitives.
 * @example geometryOf(entry, {x:0, y:0, z:0}, 4096)
 */
function geometryOf(entry: MVTFeature, coord: TileCoord, extent: number): Geometry | null {
  const scratch = new Float64Array(2);
  const parts: Position[][] = [];
  const polygons: Position[][][] = [];
  for (const raw of entry.geometry) {
    if (!raw.length) continue;
    const part: Position[] = [];
    let area = 0;
    for (let i = 0; i < raw.length; i++) {
      // Compute orientation before reversing Y in the Mercator transform.
      const [x, y] = raw[i];
      const prev = raw[i ? i - 1 : raw.length - 1];
      area += prev[0] * y - x * prev[1];
      pixelToLngLat(scratch, (coord.x + x / extent) * TILE_SIZE, (coord.y + y / extent) * TILE_SIZE, coord.z);
      part.push([scratch[0], scratch[1]]);
    }
    if (entry.type === 'Polygon') {
      if (part.length < 4 || !area) continue;
      // MVT v2 exterior rings are clockwise in screen coordinates.
      if (area > 0) polygons.push([part.reverse()]);
      else if (polygons.length) polygons[polygons.length - 1].push(part.reverse());
    } else if (entry.type === 'Point' || part.length >= 2) parts.push(part);
  }
  if (polygons.length) return polygons.length === 1
    ? { type: 'Polygon', coordinates: polygons[0] } : { type: 'MultiPolygon', coordinates: polygons };
  if (!parts.length) return null;
  if (entry.type === 'Point') return parts.length === 1
    ? { type: 'Point', coordinates: parts[0][0] } : { type: 'MultiPoint', coordinates: parts.flat() };
  if (entry.type === 'LineString') return parts.length === 1
    ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts };
  return null;
}

/** Convert all requested MVT layers to geographic features.
 * @param buffer Transferred PBF body.
 * @param options Tile coordinate and optional source layer.
 * @returns Geographic features carrying source IDs.
 * @example vectorFeatures(buffer, {coord:{x:0,y:0,z:0}})
 */
function vectorFeatures(buffer: ArrayBuffer, options: TiledPayload): Feature[] {
  const coord = options.coord;
  if (!coord || ![coord.x, coord.y, coord.z].every(n => Number.isInteger(n) && n >= 0)
    || coord.z > 30 || Math.max(coord.x, coord.y) >= 2 ** coord.z) invalid('Invalid XYZ tile coordinates.');
  const result: Feature[] = [];
  for (const layer of decodeMVT(buffer, true).layers) {
    if (options.sourceLayer !== undefined && layer.name !== options.sourceLayer) continue;
    for (const [i, item] of layer.features.entries()) {
      const geometry = geometryOf(item, coord, layer.extent);
      if (!geometry) continue;
      // Native IDs are shared between fragments of the same feature across several cells.
      const id = item.id64 ?? item.id ?? `${coord.z}/${coord.x}/${coord.y}:${i}`;
      result.push({ type: 'Feature', id: options.sourceLayer !== undefined ? id : layer.name + ':' + id,
        _tileCoord: coord, geometry, properties: { ...item.properties, sourceLayer: layer.name } });
    }
  }
  return result;
}

/** Convert glTF linear base color to sRGB, preserving alpha for blend materials.
 * @param material Primitive PBR material.
 * @returns CSS hex RGBA.
 * @example cssColor(undefined)
 */
function cssColor(material: GLTFMaterial | undefined): string {
  const rgba = material?.baseColorFactor ?? [1, 1, 1, 1];
  return '#' + rgba.map((value, i) => {
    if (!Number.isFinite(value)) invalid('Invalid base color factor.');
    const v = Math.min(1, Math.max(value, 0));
    const channel = i === 3 ? (material?.alphaMode === 'OPAQUE' ? 1 : v)
      : v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(channel * 255).toString(16).padStart(2, '0');
  }).join('');
}

/** Decode a triangle primitive and retain distinct feature IDs for b3dm batches.
 * @param primitive glTF geometry with optional indexed connectivity.
 * @param matrix Model to ECEF transform.
 * @returns Triangle rings keyed by batch ID.
 * @example triangles(primitive, matrix)
 */
function triangles(primitive: GLTFPrimitive, matrix: Float64Array): Map<number, Position[][][]> {
  const { attributes, indices, mode } = primitive;
  const positions = attributes.POSITION;
  const batches = attributes._BATCHID ?? attributes.BATCHID ?? attributes._FEATURE_ID_0;
  if (!positions || positions.length % 3 || ![4, 5, 6].includes(mode)) invalid('Expected a glTF triangle mesh.');
  const count = indices?.length ?? positions.length / 3;
  if (count < 3 || (mode === 4 && count % 3)) invalid('Invalid triangle count.');
  const vertices: Position[] = [];
  const scratch = new Float64Array(3);
  // Transform each indexed vertex only once, preserving all three ECEF components as doubles.
  for (let i = 0; i < positions.length; i += 3) {
    scratch[0] = positions[i]; scratch[1] = positions[i + 1]; scratch[2] = positions[i + 2];
    transformMat4(scratch, scratch, matrix);
    if (!scratch.every(Number.isFinite) || Math.hypot(...scratch) < 1) invalid('Mesh lacks ECEF georeferencing.');
    ecefToGeodetic(scratch, scratch[0], scratch[1], scratch[2]);
    vertices.push([scratch[0] * DEGREES, scratch[1] * DEGREES, scratch[2]]);
  }
  const groups = new Map<number, Position[][][]>();
  for (let i = 2; i < count; i += mode === 4 ? 3 : 1) {
    // Triangle strips alternate winding. Fans share vertex zero.
    let a = mode === 6 ? 0 : i - 2, b = i - 1;
    if (mode === 5 && i % 2) [a, b] = [b, a];
    const ia = indices?.[a] ?? a, ib = indices?.[b] ?? b, ic = indices?.[i] ?? i;
    const p = vertices[ia], q = vertices[ib], r = vertices[ic];
    if (!p || !q || !r) invalid('Triangle index exceeds vertex buffer.');
    if (ia === ib || ib === ic || ia === ic) continue;
    const batch = batches?.[ia] ?? 0;
    if (!Number.isSafeInteger(batch) || batch < 0) invalid('Invalid mesh feature ID.');
    let group = groups.get(batch);
    if (!group) { group = []; groups.set(batch, group); }
    group.push([[p, q, r, p]]);
  }
  return groups;
}

/** Decode a GLB or b3dm, apply RTC, tile and glTF transforms in world order.
 * @param buffer Tile content.
 * @param options Tree key, axis and transform.
 * @returns Material and batch grouped triangle features.
 * @example modelFeatures(buffer, {key:'root', axis:'Y'})
 */
function modelFeatures(buffer: ArrayBuffer, options: TiledPayload): Feature[] {
  if (buffer.byteLength < 4) invalid('Empty model.');
  const data = new DataView(buffer);
  let offset = 0;
  let rtc: number[] | undefined;
  const decoder = new TextDecoder();
  let table: Record<string, unknown> = {};
  if (data.getUint32(0, true) === B3DM) {
    if (data.byteLength < HEADER || data.getUint32(4, true) !== 1 ||
      data.getUint32(8, true) !== data.byteLength) invalid('Invalid b3dm header.');
    const featureLength = data.getUint32(12, true), binaryLength = data.getUint32(16, true);
    const batchLength = data.getUint32(20, true);
    const batchStart = HEADER + featureLength + binaryLength;
    offset = batchStart + batchLength + data.getUint32(24, true);
    if (offset >= buffer.byteLength) invalid('b3dm tables exceed body length.');
    if (featureLength) {
      const meta = JSON.parse(decoder.decode(new Uint8Array(buffer, HEADER, featureLength)));
      const center = meta.RTC_CENTER;
      if (Array.isArray(center)) rtc = center;
      else if (center !== undefined) {
        const start = center?.byteOffset;
        if (!Number.isInteger(start) || start < 0 || start + 12 > binaryLength) invalid('Invalid RTC_CENTER.');
        rtc = [0, 4, 8].map(i => data.getFloat32(HEADER + featureLength + start + i, true));
      }
    }
    if (batchLength) table = JSON.parse(decoder.decode(new Uint8Array(buffer, batchStart, batchLength)));
  }
  const model = parseGLTF(offset ? buffer.slice(offset) : buffer);
  const frame = create();
  if (options.transform) {
    if (options.transform.length !== 16 || !options.transform.every(Number.isFinite)) invalid('Bad tileset matrix.');
    frame.set(options.transform);
  }
  // Column-major axes. Convert glTF Y-up or X-up to the 3D Tiles Z-up frame.
  const axis = create();
  if (options.axis === 'X') { axis[0] = axis[10] = 0; axis[2] = 1; axis[8] = -1; }
  else if (options.axis !== 'Z') { axis[5] = axis[10] = 0; axis[6] = 1; axis[9] = -1; }
  const center = rtc ?? model.rtcCenter;
  if (center) {
    if (center.length !== 3 || !center.every(Number.isFinite)) invalid('Malformed RTC_CENTER.');
    axis.set(center, 12);
  }
  multiply(frame, frame, axis);
  const result: Feature[] = [];
  const seen = new Set<number>();
  const pending = model.sceneNodes.map(index => ({ index, parent: frame, depth: 0 }));
  if (!pending.length) invalid('Model has no scene root.');
  while (pending.length) {
    const {index, parent, depth} = pending.pop()!;
    const node = model.nodes[index];
    if (!node || seen.has(index) || depth > MAX_DEPTH) invalid('Invalid glTF hierarchy.');
    seen.add(index);
    const world = multiply(create(), parent, node.preciseMatrix ?? new Float64Array(node.matrix));
    for (const child of node.children) pending.push({index: child, parent: world, depth: depth + 1});
    if (node.meshIndex === null) continue;
    const mesh = model.meshes[node.meshIndex];
    if (!mesh) invalid('Missing glTF mesh.');
    for (const [p, primitive] of mesh.primitives.entries()) {
      const mat = primitive.materialIndex === null ? undefined : model.materials[primitive.materialIndex];
      if (primitive.materialIndex !== null && !mat) invalid('Missing glTF material.');
      if (mat?.alphaMode === 'MASK' && mat.baseColorFactor[3] < mat.alphaCutoff) continue;
      const color = cssColor(mat);
      for (const [batchId, coordinates] of triangles(primitive, world)) {
        // Extract per-feature JSON columns without exposing arbitrary table references.
        const properties = Object.fromEntries(Object.entries(table).filter(([,v]) => Array.isArray(v))
          .map(([name,v]) => [name, (v as unknown[])[batchId]]));
        result.push({ type: 'Feature', id: [options.key ?? 'model', index, p, batchId].join(':'),
          geometry: { type: 'MultiPolygon', coordinates },
          properties: {name: node.name || mesh.name, ...properties, material: mat?.name, color, batchId} });
      }
    }
  }
  return result;
}

/** Decode transferred vector or glTF tile content entirely within the WorkerPool task.
 * @param type Built-in task name.
 * @param payload Worker message body.
 * @returns Source features shared by all view modes.
 * @example decodeTiledGeometry('mvt-decode', {buffer,coord:{x:0,y:0,z:0}})
 * @stability internal
 */
export function decodeTiledGeometry(type: 'mvt-decode' | 'tiles3d-bvh', payload: unknown): Feature[] {
  if (!payload || typeof payload !== 'object' || !('buffer' in payload) ||
    !(payload.buffer instanceof ArrayBuffer)) invalid('A transferred tile buffer is required.');
  try {
    return type === 'mvt-decode' ? vectorFeatures(payload.buffer, payload as TiledPayload)
      : modelFeatures(payload.buffer, payload as TiledPayload);
  } catch (cause) {
    if (cause instanceof GeoForgeError) throw cause;
    throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED, 'Malformed tile body.', {type},
      cause instanceof Error ? cause : undefined);
  }
}
