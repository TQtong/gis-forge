import { geodeticToECEF } from '../geo/ellipsoid.ts';
import { Geographic } from '../geo/geographic-tiling-scheme.ts';
import { lngLatToMercator } from '../geo/mercator.ts';
import { WebMercator } from '../geo/web-mercator-tiling-scheme.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';
import { UNIFIED_VERTEX_FLOATS } from './unified-geometry.ts';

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
  const { z, x, y, geographic, segments, heights } = options;
  const scheme = geographic ? Geographic : WebMercator;
  if (!Number.isInteger(z) || z < 0 || z > MAX_LEVEL ||
      !Number.isInteger(x) || x < 0 || x >= scheme.numX(z) ||
      !Number.isInteger(y) || y < 0 || y >= scheme.numY(z) ||
      !Number.isInteger(segments) || segments < 1 || segments > MAX_SEGMENTS) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid dual grid extent or subdivisions.',
      { z, x, y, geographic, segments });
  }

  // Reject truncated DEM rows before allocating the larger expanded triangle list.
  const nodes = segments + 1;
  if (heights !== undefined && (!(heights instanceof Float32Array) || heights.length !== nodes * nodes)) {
    throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED, 'Invalid elevation grid dimensions.',
      { z, x, y, expected: nodes * nodes, actual: heights?.length });
  }
  const result = new Float32Array(segments * segments * VERTICES_PER_CELL * UNIFIED_VERTEX_FLOATS);
  let previous = new Float32Array(nodes * UNIFIED_VERTEX_FLOATS);
  let current = new Float32Array(previous.length);
  const xy = new Float64Array(2), xyz = new Float64Array(3);

  // Use one wrapping origin per tile. Rounding each vertex to its nearest
  // world copy independently can stretch a triangle across the antimeridian.
  const centreX = lngLatToMercator(xy, scheme.xLng(x + 0.5, z), 0)[0];
  let cursor = 0;
  for (let row = 0; row < nodes; row++) {
    const v = row / segments;
    const lat = scheme.yLat(y + v, z);
    for (let col = 0; col < nodes; col++) {
      const u = col / segments, lon = scheme.xLng(x + u, z);
      const height = heights ? heights[row * nodes + col] : 0;
      if (!Number.isFinite(height)) {
        throw new GeoForgeError(GeoForgeErrorCode.TILE_DECODE_FAILED, 'Non-finite terrain height.', { z, x, y, row, col });
      }

      // Only the flat branch clamps latitude. The ellipsoid retains both poles.
      lngLatToMercator(xy, lon, lat);
      geodeticToECEF(xyz, lon * RAD, lat * RAD, height);
      if (Math.abs(lat) === 90) xyz[0] = xyz[1] = 0;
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
      current[i + 11] = current[i + 12] = current[i + 13] = current[i + 14] = 1;
      current[i + 15] = 0;
      current[i + 16] = u; current[i + 17] = v;
      current[i + 18] = RASTER_KIND; current[i + 19] = centreX;
      if (row === 0 || col === 0) continue;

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
