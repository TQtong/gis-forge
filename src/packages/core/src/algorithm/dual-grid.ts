import { WGS84_A, WGS84_E2, geodeticToECEF } from '../geo/ellipsoid.ts';
import { Geographic } from '../geo/geographic-tiling-scheme.ts';
import { MAX_LATITUDE, lngLatToMercator } from '../geo/mercator.ts';
import { WebMercator } from '../geo/web-mercator-tiling-scheme.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';
import { UNIFIED_VERTEX_FLOATS } from './unified-geometry.ts';

/**
 * Number of latitude rings subdividing each Web Mercator polar cap (±85.051° → ±90°).
 * Keeps WGS84 ellipsoid chord sag under ~93 m (vs ~5.9 km for a single fan) while
 * keeping vertex counts compact across both CPU dual-grid and GPU terrain pipelines.
 * @stability internal
 */
export const POLAR_CAP_RINGS = 8;
/** The common tile schemes use signed shifts. Geographic has two columns at zoom 0. */
const MAX_LEVEL = 29;
/** Two triangles per grid cell. */
const VERTICES_PER_CELL = 6;
/** Maximum 120 MiB of geometry per transfer at 80 bytes per vertex. */
const MAX_SEGMENTS = 512;
/** Raster vertex discriminator in the unified projection shader. */
const RASTER_KIND = 2;
/** Convert tiling scheme degrees to WGS84 radians. */
const RAD = Math.PI / 180;
/** Exact geodetic pole latitude in degrees. */
const POLE_LATITUDE = 90;

/** XYZ tile and optional sampled heights supplied by the tile worker. */
export interface DualGridOptions {
  /** Integer zoom in [0,29]. */
  readonly z: number;
  /** Zero-based column from the west, excluding wrapped copies. */
  readonly x: number;
  /** Zero-based row from the north. */
  readonly y: number;
  /** True for the 2:1 geographic matrix, false for a square Web Mercator matrix. */
  readonly geographic: boolean;
  /** Number of subdivisions on each side, 1 to 512 inclusive. */
  readonly segments: number;
  /** (segments + 1)² row-major ellipsoid heights in metres from NW to SE, default zero. */
  readonly heights?: Float32Array;
  /** Supply one extra row and column on all four sides for shared normals, giving (segments + 3)² samples. */
  readonly padded?: boolean;
  /** Imagery ancestor level. A finer DEM mesh reuses the corresponding subrectangle of that texture. */
  readonly textureZoom?: number;
  /** Optional east/north/up vector toward the local relief light. */
  readonly light?: readonly [number, number, number];
  /** Diffuse ambient fraction, zero to one, default 0.3. */
  readonly ambient?: number;
  /**
   * Extend north/south boundary Web Mercator tiles (`y === 0` / `y === numY(z) - 1`)
   * from `±MAX_LATITUDE` to `±90°` on the WGS84 ellipsoid using clamped edge UVs (`v = 0` / `v = 1`).
   * Mercator XY clamps at `±HALF_WORLD` so 2D/2.5D polar triangles have zero area. Default false.
   */
  readonly extendPoles?: boolean;
  /** Shared ellipsoid height at the North Pole (+90°) in metres when `extendPoles` is true, default 0. */
  readonly northPoleHeight?: number;
  /** Shared ellipsoid height at the South Pole (-90°) in metres when `extendPoles` is true, default 0. */
  readonly southPoleHeight?: number;
}

/**
 * Copy one packed vertex without allocating a short-lived subarray for each triangle.
 * @param out Destination triangles.
 * @param at First destination float.
 * @param row Packed strip containing the source vertex.
 * @param offset First source float.
 * @returns The next destination offset.
 * @example cursor = appendVertex(grid, cursor, previous, 0)
 */
function appendVertex(out: Float32Array, at: number, row: Float32Array, offset: number): number {
  for (let i = 0; i < UNIFIED_VERTEX_FLOATS; i++) out[at + i] = row[offset + i];
  return at + UNIFIED_VERTEX_FLOATS;
}

/**
 * Generate a transferable, non-indexed triangle list with both Mercator and
 * WGS84 positions. Each source grid node is converted once. The shader can
 * continuously deform the same buffer without CPU retessellation.
 * @param options Tile matrix, XYZ coordinate, segment count and optional heights.
 * @returns Six vertices per cell, each in the shared 20-float material and picking layout.
 * @example buildDualGrid({ z: 0, x: 1, y: 0, geographic: true, segments: 32 })
 * @stability experimental
 */
export function buildDualGrid(options: DualGridOptions): Float32Array {
  if (!options || typeof options.geographic !== 'boolean') {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Dual grid requires a tile scheme.', {});
  }
  const { z, x, y, geographic, segments, heights, textureZoom = z } = options;
  const scheme = geographic ? Geographic : WebMercator;
  if (!Number.isInteger(z) || z < 0 || z > MAX_LEVEL ||
      !Number.isInteger(x) || x < 0 || x >= scheme.numX(z) ||
      !Number.isInteger(y) || y < 0 || y >= scheme.numY(z) ||
      !Number.isInteger(segments) || segments < 1 || segments > MAX_SEGMENTS ||
      !Number.isInteger(textureZoom) || textureZoom < 0 || textureZoom > z) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid dual grid extent or subdivisions.',
      { z, x, y, geographic, segments });
  }

  // Reject truncated DEM rows before allocating the larger expanded triangle list.
  const nodes = segments + 1;
  // A single low-resolution image can cover many independent relief tiles.
  // Derive the UV offset from integer child coordinates to match adjacent edges.
  const span = 2 ** (z - textureZoom);
  const column = x % span, line = y % span;
  const padding = options.padded ? 1 : 0;
  const stride = nodes + padding * 2;
  if (heights !== undefined && (!(heights instanceof Float32Array) || heights.length !== stride * stride ||
      (padding && !heights.every(Number.isFinite)))) {
    throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED, 'Invalid elevation grid dimensions.',
      { z, x, y, expected: stride * stride, actual: heights?.length });
  }
  const { light, ambient = 0.3 } = options;
  const lightLength = light ? Math.hypot(light[0], light[1], light[2]) : 1;
  if (!Number.isFinite(lightLength) || !(lightLength > 0) || !Number.isFinite(ambient) || ambient < 0 || ambient > 1) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid relief light.', { ambient });
  }
  const northPoleHeight = options.northPoleHeight ?? 0;
  const southPoleHeight = options.southPoleHeight ?? 0;
  if (!Number.isFinite(northPoleHeight) || !Number.isFinite(southPoleHeight)) {
    throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED, 'Non-finite polar cap elevation.', {
      z, x, y, northPoleHeight, southPoleHeight,
    });
  }

  // Only Web Mercator boundary rows require polar cap geometry; Geographic matrices already reach ±90°.
  const extendPoles = Boolean(options.extendPoles) && !geographic;
  const northBands = extendPoles && y === 0 ? POLAR_CAP_RINGS : 0;
  const southBands = extendPoles && y === scheme.numY(z) - 1 ? POLAR_CAP_RINGS : 0;
  const totalCellRows = northBands + segments + southBands;
  const totalVertexRows = totalCellRows + 1;

  const result = new Float32Array(totalCellRows * segments * VERTICES_PER_CELL * UNIFIED_VERTEX_FLOATS);
  let previous = new Float32Array(nodes * UNIFIED_VERTEX_FLOATS);
  let current = new Float32Array(previous.length);
  const xy = new Float64Array(2), xyz = new Float64Array(3);

  // Use one wrapping origin per tile. Rounding each vertex to its nearest
  // world copy independently can stretch a triangle across the antimeridian.
  const centreX = lngLatToMercator(xy, scheme.xLng(x + 0.5, z), 0)[0];
  let cursor = 0;
  for (let meshRow = 0; meshRow < totalVertexRows; meshRow++) {
    const isNorthCap = meshRow < northBands;
    const isSouthCap = meshRow >= northBands + nodes;
    const isCapRow = isNorthCap || isSouthCap;

    // Resolve geodetic latitude, texture V, and polar blend fraction per row.
    // North cap rows descend from +90° (meshRow = 0) into row 0 (+MAX_LATITUDE).
    // South cap rows descend from row = segments (-MAX_LATITUDE) into -90°.
    let row = 0;
    let v = 0;
    let lat = 0;
    let poleFrac = 0;
    let edgeRow = 0;
    let poleHeight = 0;
    let top = 0;
    let bottom = 0;
    let dx = 0;
    let dy = 0;

    if (isNorthCap) {
      poleFrac = 1 - meshRow / POLAR_CAP_RINGS;
      lat = meshRow === 0 ? POLE_LATITUDE : MAX_LATITUDE + (POLE_LATITUDE - MAX_LATITUDE) * poleFrac;
      v = 0;
      edgeRow = 0;
      poleHeight = northPoleHeight;
    } else if (isSouthCap) {
      const southStep = meshRow - (northBands + segments);
      poleFrac = southStep / POLAR_CAP_RINGS;
      lat = southStep === POLAR_CAP_RINGS
        ? -POLE_LATITUDE
        : -MAX_LATITUDE - (POLE_LATITUDE - MAX_LATITUDE) * poleFrac;
      v = 1;
      edgeRow = segments;
      poleHeight = southPoleHeight;
    } else {
      row = meshRow - northBands;
      v = row / segments;
      lat = scheme.yLat(y + v, z);
      // Adjacent meshes share both sides of the normal stencil. Unpadded
      // inputs retain a one-sided gradient at their outer boundary.
      top = Math.max(-padding, row - 1);
      bottom = Math.min(segments + padding, row + 1);
      const d = 1 - WGS84_E2 * Math.sin(lat * RAD) ** 2;
      const radius = WGS84_A / Math.sqrt(d);
      dx = (2 * Math.PI / (scheme.numX(z) * segments)) * radius * Math.cos(lat * RAD);
      dy = (scheme.yLat(y + top / segments, z) - scheme.yLat(y + bottom / segments, z)) *
        RAD * radius * (1 - WGS84_E2) / d;
    }

    for (let col = 0; col < nodes; col++) {
      const u = col / segments, lon = scheme.xLng(x + u, z);
      const sampleRow = isCapRow ? edgeRow : row;
      const sample = (sampleRow + padding) * stride + col + padding;
      const sampleHeight = heights ? heights[sample] : 0;
      if (!Number.isFinite(sampleHeight)) {
        throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED, 'Non-finite terrain height.', {
          z, x, y, row: sampleRow, col,
        });
      }
      // Blend polar cap heights linearly from the boundary row to a single shared pole apex
      // so adjacent meridians converge watertight without craters or spikes.
      const height = isCapRow ? sampleHeight * (1 - poleFrac) + poleHeight * poleFrac : sampleHeight;

      // Only the flat branch clamps latitude (giving zero-area polar triangles in 2D/2.5D).
      // The WGS84 ellipsoid retains exact polar geometry all the way to ±90°.
      lngLatToMercator(xy, lon, lat);
      geodeticToECEF(xyz, lon * RAD, lat * RAD, height);
      if (Math.abs(lat) === POLE_LATITUDE) xyz[0] = xyz[1] = 0;
      if (Math.abs(lon) === 180) xyz[1] = 0;

      // Subtract the rounded f32 high part, not the original Float64 value.
      const i = col * UNIFIED_VERTEX_FLOATS;
      current[i] = xy[0]; current[i + 1] = xy[1];
      current[i + 2] = xy[0] - current[i]; current[i + 3] = xy[1] - current[i + 1];
      current[i + 4] = xyz[0]; current[i + 5] = xyz[1]; current[i + 6] = xyz[2];
      for (let j = 0; j < 3; j++) current[i + 7 + j] = xyz[j] - current[i + 4 + j];

      // Raster colour comes entirely from the sampled texture. Zero is the
      // reserved non-feature ID so foreground geometry always owns its pick.
      current[i + 10] = height;
      let shade = 1;
      if (!isCapRow && heights && light && Math.abs(lat) < POLE_LATITUDE && dx > 0 && dy > 0) {
        const west = Math.max(-padding, col - 1), east = Math.min(segments + padding, col + 1);
        const nx = (heights[sample + west - col] - heights[sample + east - col]) / ((east - west) * dx);
        const ny = (heights[sample + (bottom - row) * stride] - heights[sample + (top - row) * stride]) / dy;
        const diffuse = Math.max(0, nx * light[0] + ny * light[1] + light[2]) / Math.hypot(nx, ny, 1);
        // Preserve the original photograph over level ground, including oceans.
        const baseline = ambient + (1 - ambient) * Math.max(0, light[2]) / lightLength;
        shade = (ambient + (1 - ambient) * diffuse / lightLength) / (baseline || 1);
      }
      current[i + 11] = current[i + 12] = current[i + 13] = shade;
      current[i + 14] = 1;
      current[i + 15] = 0;
      current[i + 16] = (column + u) / span; current[i + 17] = (line + v) / span;
      current[i + 18] = RASTER_KIND; current[i + 19] = centreX;
      if (meshRow === 0 || col === 0) continue;

      // Counterclockwise when seen from above: NW, SW, SE and NW, SE, NE.
      // Shared edge vertices are copied bit-for-bit to both triangles.
      const left = i - UNIFIED_VERTEX_FLOATS;
      cursor = appendVertex(result, cursor, previous, left);
      cursor = appendVertex(result, cursor, current, left);
      cursor = appendVertex(result, cursor, current, i);
      cursor = appendVertex(result, cursor, previous, left);
      cursor = appendVertex(result, cursor, current, i);
      cursor = appendVertex(result, cursor, previous, i);
    }
    const older = previous;
    previous = current;
    current = older;
  }
  return result;
}
