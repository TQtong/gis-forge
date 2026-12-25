import { WGS84_A, WGS84_B, WGS84_E2 } from '../../core/src/geo/ellipsoid.ts';
import { EARTH_CIRCUMFERENCE, MAX_LATITUDE } from '../../core/src/geo/mercator.ts';
import type { TilingScheme } from '../../core/src/geo/tiling-scheme.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';
import type { TileCoord } from '../../core/src/types/index.ts';
import type { UnifiedStyle } from './unified-draw.ts';

/** Pixels across one source photograph at its intended sampling scale. */
const TILE_PIXELS = 256;
/** Spend no more than twice the focal sampling density on the nearest edge. */
const MIN_DEPTH_RATIO = 0.5;
/** Convert tiling scheme degrees to WGS84 radians. */
const RAD = Math.PI / 180;
/** Full turn in radians for antimeridian unwrapping. */
const TURN = 2 * Math.PI;
/** Quarter turn in radians for longitudinal extremum tests. */
const POLE = Math.PI / 2;
/** Mercator latitude cutoff in radians for mixed-curvature clamping. */
const CAP = MAX_LATITUDE * RAD;

interface Leaf extends TileCoord {
  /** Apparent tile size relative to a source image, zero after a failed split. */
  error: number;
  /** Squared distance to the optical target, in local metres squared. */
  distance: number;
}

interface CurvedSample {
  /** Squared local ENU distance from the target-level curved surface box to origin. */
  readonly distance: number;
  /** Apparent tile resolution ratio; zero when kept only inside the offscreen pan margin. */
  readonly error: number;
}

/**
 * Select a non-overlapping adaptive tile cover across planar (2.5D), morph, and
 * curved WGS84 (3D) perspective views. Tests elevation-shifted 3D bounding boxes
 * against all six WebGPU Reversed-Z clip planes and WGS84 ellipsoid horizon culling,
 * keeping crisp foreground detail while leaving coarse leaves toward the horizon.
 * @param style Synchronized unified camera, curvature, and optional terrain bounds.
 * @param scheme North-origin source tiling matrix (WebMercator or Geographic).
 * @param base Minimum level with a complete resident image matrix.
 * @param maximum Maximum useful resolution level.
 * @param budget Maximum leaf draws including distant parents and pan margin.
 * @returns Nearest leaves first, each with a canonical XYZ column.
 * @example unifiedCover(style, WebMercator, 1, 16, 64)
 * @stability internal
 */
export function unifiedCover(style: UnifiedStyle, scheme: TilingScheme, base: number,
  maximum: number, budget: number): TileCoord[] {
  const { view, terrain } = style;
  const vp = view.vp, width = EARTH_CIRCUMFERENCE * view.scale;
  if (!(view.resolution > 0 && view.distance > 0 && width > 0) ||
      !Number.isSafeInteger(budget) || budget < 1 ||
      !Number.isSafeInteger(base) || base < 0 ||
      !Number.isSafeInteger(maximum) || maximum < base ||
      !vp.every(Number.isFinite)) return [];

  const c = view.surfaceCurvature;
  const perspective = style.perspective;
  const centerX = view.origin[0] * view.scale, centerY = view.origin[1] * view.scale;
  // Retain a screen of coarse siblings for panning and underfoot collision queries
  // while the next generation is in flight. The same budget covers view and margin.
  const margin = Math.max(style.width, style.height) * view.resolution;
  const targetRaw = terrain && Number.isFinite(style.targetElevation) ? style.targetElevation! : 0;
  const targetShift = targetRaw * perspective;
  const rawLow = terrain ? terrain.elevationRange[0] * terrain.exaggeration : 0;
  const rawHigh = terrain ? terrain.elevationRange[1] * terrain.exaggeration : 0;
  const lowH = terrain ? Math.min(rawLow, rawHigh, targetRaw) : 0;
  const highH = terrain ? Math.max(rawLow, rawHigh, targetRaw) : 0;
  const relief = Math.max(Math.abs(lowH), Math.abs(highH));
  if (!Number.isFinite(relief) || !Number.isFinite(targetShift)) return [];

  // Planar vertical range in local ENU metres after subtracting targetShift.
  const planarLow = (lowH - targetRaw) * perspective;
  const planarHigh = (highH - targetRaw) * perspective;
  const planarZMid = (planarLow + planarHigh) / 2;
  const planarZHalf = (planarHigh - planarLow) / 2;

  // Precompute Float64 geodetic origin and eye parameters once for curved/morph views.
  // On the sea-level ellipsoid origin, atan2(Z, rho * (1 - e²)) recovers geodetic latitude exactly.
  const lon = view.origin[0] / WGS84_A;
  const rho = Math.hypot(view.origin[2], view.origin[3]);
  const lat = Math.atan2(view.origin[4], rho * (1 - WGS84_E2));
  const sin = Math.sin(lat), cos = Math.cos(lat);
  const flatScale = (1 - c) * view.scale;
  // Row 3 of vp holds forward * (perspective / distance); normalize to recover local ENU eye.
  const fLen = Math.hypot(vp[3], vp[7], vp[11]);
  const ex = fLen > 0 ? (-vp[3] / fLen) * view.distance : 0;
  const ey = fLen > 0 ? (-vp[7] / fLen) * view.distance : 0;
  const ez = fLen > 0 ? (-vp[11] / fLen) * view.distance : view.distance;
  // Restore targetShift before computing WGS84 unit-sphere horizon culling.
  const eyeUp = ez + targetShift;
  const eyeE = ex / WGS84_A, eyeR = (rho - ey * sin + eyeUp * cos) / WGS84_A;
  const eyeZ = (view.origin[4] + ey * cos + eyeUp * sin) / WGS84_B;
  const eye2 = eyeE * eyeE + eyeR * eyeR + eyeZ * eyeZ;
  const eyeLongitude = Math.atan2(eyeE, eyeR), eyeRadius = Math.hypot(eyeE, eyeR);
  const hHorizon = Math.max(0, highH) / WGS84_B;
  const horizon = 1 - hHorizon - Math.sqrt(Math.max(0, eye2 - 1) * hHorizon * (2 + hHorizon));

  /**
   * Convert XYZ rows to local northing. Geographic tiles stop at the Mercator cap.
   * @param row North-origin row boundary.
   * @param level Matrix level.
   * @returns Metres north of the target.
   * @example north(1, 2)
   */
  function north(row: number, level: number): number {
    return (0.5 - WebMercator.latY(scheme.yLat(row, level), 0)) * width - centerY;
  }

  /**
   * Test a planar Mercator tile against homogeneous WebGPU clip half-spaces.
   * @param z Level.
   * @param x Source column.
   * @param y North-origin row.
   * @returns A visible leaf, or null for an excluded tile.
   * @example candidatePlanar(1, 0, 1)
   */
  function candidatePlanar(z: number, x: number, y: number): Leaf | null {
    const size = width / scheme.numX(z);
    const mid = (x + 0.5) * size - width / 2 - centerX;
    // Match the vertex shader: choose one world copy using the tile centre.
    const cx = mid - Math.round(mid / width) * width;
    const top = north(y, z), bottom = north(y + 1, z);
    const cy = (top + bottom) / 2, hx = size / 2, hy = (top - bottom) / 2;
    if (hy <= 0) return null;
    let visible = true;
    for (let axis = 0; axis < 3; axis++) for (let sign = -1; sign <= 1; sign += 2) {
      // Reversed-Z: the far plane is Z >= 0, all other constraints use W.
      const w = axis === 2 && sign > 0 ? 0 : 1;
      const a = w * vp[3] + sign * vp[axis], b = w * vp[7] + sign * vp[4 + axis];
      const f = w * vp[11] + sign * vp[8 + axis], d = w * vp[15] + sign * vp[12 + axis];
      const support = a * cx + b * cy + f * planarZMid + d +
        Math.abs(a) * hx + Math.abs(b) * hy + Math.abs(f) * planarZHalf;
      if (support >= 0) continue;
      // Expand only in the two horizontal axes. Offscreen siblings cover
      // motion but never split further at the expense of visible terrain.
      if (support + margin * (Math.abs(a) + Math.abs(b)) < 0) return null;
      visible = false;
    }
    // Prioritize the closest target-plane point. Clipping uses the full height
    // range, but a tall bounding box must not monopolize foreground detail.
    const dx = Math.max(0, Math.abs(cx) - hx), dy = Math.max(0, Math.abs(cy) - hy);
    const distance = dx * dx + dy * dy;
    const ratio = Math.max(MIN_DEPTH_RATIO, 1 + vp[3] * Math.sign(cx) * dx + vp[7] * Math.sign(cy) * dy,
      Math.sqrt(distance) / view.distance);
    // Ground spacing along the viewing direction foreshortens with inverse
    // depth squared. A linear falloff would spend the near budget on the horizon.
    const error = visible ? Math.max(size, 2 * hy) / (TILE_PIXELS * view.resolution * ratio * ratio) : 0;
    return { z, x, y, distance, error };
  }

  /**
   * Test one continuous unwrapped longitude slice of a curved or morphing tile
   * against the WGS84 horizon, elevation-shifted ENU frustum, and pan margin.
   * @param west Relative western longitude in [-π, π], radians.
   * @param east Relative eastern longitude in [west, π], radians.
   * @param south Southern latitude in [-π/2, π/2], radians.
   * @param northRad Northern latitude in [south, π/2], radians.
   * @param fullLonSpan Full unclipped tile longitude width in radians.
   * @returns Distance and error metrics when visible or within margin, else null.
   * @example evaluateCurvedPiece(-0.2, 0.2, 0.5, 0.6, 0.4)
   */
  function evaluateCurvedPiece(
    west: number,
    east: number,
    south: number,
    northRad: number,
    fullLonSpan: number,
  ): CurvedSample | null {
    const s = Math.max(-CAP, Math.min(CAP, south));
    const n = Math.max(-CAP, Math.min(CAP, northRad));
    const southY = Math.asinh(Math.tan(s)) * WGS84_A - view.origin[1];
    const northY = Math.asinh(Math.tan(n)) * WGS84_A - view.origin[1];
    let x0 = flatScale * WGS84_A * west, x1 = flatScale * WGS84_A * east;
    let y0 = flatScale * southY, y1 = flatScale * northY;
    const span = Math.max(Math.abs(west), Math.abs(east));
    // During morph, the rear seam and polar caps taper Mercator X toward zero.
    if (c < 1 && (span >= Math.PI - view.rearWidth * TURN || south < -CAP || northRad > CAP)) {
      x0 = Math.min(0, x0); x1 = Math.max(0, x1);
    }

    const ss = Math.sin(south), sn = Math.sin(northRad);
    const cs = Math.cos(south), cn = Math.cos(northRad);
    const ns = WGS84_A / Math.sqrt(1 - WGS84_E2 * ss * ss);
    const nn = WGS84_A / Math.sqrt(1 - WGS84_E2 * sn * sn);
    const rs = ns * cs, rn = nn * cn;
    const r0 = Math.min(rs, rn), r1 = south <= 0 && northRad >= 0 ? WGS84_A : Math.max(rs, rn);
    const sw = Math.sin(west), se = Math.sin(east);
    const lo = west <= -POLE && east >= -POLE ? -1 : Math.min(sw, se);
    const hi = west <= POLE && east >= POLE ? 1 : Math.max(sw, se);
    const e0 = lo * (lo < 0 ? r1 : r0), e1 = hi * (hi < 0 ? r0 : r1);
    const cw = Math.cos(span);
    const ce = west <= 0 && east >= 0 ? 1 : Math.cos(Math.min(Math.abs(west), Math.abs(east)));
    const rMin = cw * (cw < 0 ? r1 : r0), rMax = ce * (ce < 0 ? r0 : r1);
    const aMin = ns * (1 - WGS84_E2) * ss, aMax = nn * (1 - WGS84_E2) * sn;

    // Cull far-hemisphere tiles in full 3D perspective using the true eye altitude.
    if (c === 1 && perspective === 1 && eye2 > 1) {
      const radial = eyeLongitude >= west && eyeLongitude <= east ? eyeRadius
        : Math.max(eyeE * sw + eyeR * Math.cos(west), eyeE * se + eyeR * Math.cos(east));
      const length = Math.hypot(radial, eyeZ);
      const interior = radial > 0 && eyeZ * WGS84_B >= aMin * length && eyeZ * WGS84_B <= aMax * length;
      const facing = interior ? length : Math.max(
        radial * rs / WGS84_A + eyeZ * aMin / WGS84_B,
        radial * rn / WGS84_A + eyeZ * aMax / WGS84_B,
      );
      if (facing < horizon) return null;
    }

    // Subtract the sea-level ECEF centre in Float64 before rotating into ENU.
    const dr0 = rMin - rho, dr1 = rMax - rho;
    const da0 = aMin - view.origin[4], da1 = aMax - view.origin[4];
    x0 += c * e0; x1 += c * e1;
    y0 += c * (cos * da0 - sin * (sin < 0 ? dr0 : dr1));
    y1 += c * (cos * da1 - sin * (sin < 0 ? dr1 : dr0));
    let z0 = c * (cos * dr0 + sin * (sin < 0 ? da1 : da0));
    const z1 = Math.min(0, c * (cos * dr1 + sin * (sin < 0 ? da0 : da1)));
    // Preserve latitude correlation on the front hemisphere to keep curved boxes tight.
    if (cw >= 0) z0 = c * Math.min(cos * (rs * cw - rho) + sin * da0, cos * (rn * cw - rho) + sin * da1);

    // Bound dot(geodeticNormal, localUp) across the patch to project [lowH, highH] into local Z.
    const cPhiMin = Math.min(cs, cn), cPhiMax = south <= 0 && northRad >= 0 ? 1 : Math.max(cs, cn);
    const t1a = sin * ss, t1b = sin * sn;
    const dMin = Math.max(-1, Math.min(t1a, t1b) + cos * (cw < 0 ? cPhiMax * cw : cPhiMin * cw));
    const dMax = Math.min(1, Math.max(t1a, t1b) + cos * (ce < 0 ? cPhiMin * ce : cPhiMax * ce));
    const wMin = (1 - c) * perspective + c * dMin;
    const wMax = (1 - c) * perspective + c * dMax;
    const h0 = Math.min(lowH * wMin, lowH * wMax, highH * wMin, highH * wMax);
    const h1 = Math.max(lowH * wMin, lowH * wMax, highH * wMin, highH * wMax);
    const zLow = z0 + h0 - targetShift;
    const zHigh = z1 + h1 - targetShift;
    const lateral = c * relief * Math.min(
      1,
      Math.max(Math.abs(south - lat), Math.abs(northRad - lat)) + span * r1 / WGS84_A,
    );

    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (zLow + zHigh) / 2;
    const hx = (x1 - x0) / 2 + lateral, hy = (y1 - y0) / 2 + lateral, hz = (zHigh - zLow) / 2;
    let visible = true;
    for (let axis = 0; axis < 3; axis++) for (let sign = -1; sign <= 1; sign += 2) {
      // Reversed-Z: the far plane is Z >= 0, all other five planes use W.
      const w = axis === 2 && sign > 0 ? 0 : 1;
      const a = w * vp[3] + sign * vp[axis], b = w * vp[7] + sign * vp[4 + axis];
      const f = w * vp[11] + sign * vp[8 + axis], d = w * vp[15] + sign * vp[12 + axis];
      const support = a * cx + b * cy + f * cz + d + Math.abs(a) * hx + Math.abs(b) * hy + Math.abs(f) * hz;
      if (support >= 0) continue;
      if (support + margin * (Math.abs(a) + Math.abs(b)) < 0) return null;
      visible = false;
    }

    // Score resolution on the target-level curved surface [x0..x1, y0..y1, z0..z1]
    // so elevated relief bounds do not distort foreground-vs-horizon priority.
    const tx = x0 > 0 ? x0 : x1 < 0 ? x1 : 0;
    const ty = y0 > 0 ? y0 : y1 < 0 ? y1 : 0;
    const tz = z0 > 0 ? z0 : z1 < 0 ? z1 : 0;
    const distance = tx * tx + ty * ty + tz * tz;
    const minW = 1 +
      (vp[3] > 0 ? vp[3] * x0 : vp[3] * x1) +
      (vp[7] > 0 ? vp[7] * y0 : vp[7] * y1) +
      (vp[11] > 0 ? vp[11] * z0 : vp[11] * z1);
    const ratio = Math.max(MIN_DEPTH_RATIO, minW, Math.sqrt(distance) / view.distance);
    const flatSpan = Math.max(flatScale * WGS84_A * fullLonSpan, flatScale * (northY - southY));
    const curvedSpan = c * Math.max(fullLonSpan * r1, (northRad - south) * WGS84_A);
    const error = visible ? (flatSpan + curvedSpan) / (TILE_PIXELS * view.resolution * ratio * ratio) : 0;
    return { distance, error };
  }

  /**
   * Evaluate a curved or morphing XYZ tile, splitting cleanly across the opposite
   * meridian ±π when a wide coarse tile straddles the antimeridian of the view.
   * @param z Level.
   * @param x Source column.
   * @param y North-origin row.
   * @returns A visible or margin leaf, or null when excluded.
   * @example candidateCurved(1, 1, 0)
   */
  function candidateCurved(z: number, x: number, y: number): Leaf | null {
    const spanLon = TURN / scheme.numX(z);
    // Boundary Web Mercator tiles carry curved polar cap geometry extending all the way
    // to ±90°; expanding their curved AABB prevents polar culling when zoomed onto ±90°.
    const northRad = y === 0 ? POLE : scheme.yLat(y, z) * RAD;
    const southRad = y === scheme.numY(z) - 1 ? -POLE : scheme.yLat(y + 1, z) * RAD;
    if (!(northRad > southRad)) return null;
    let west = scheme.xLng(x, z) * RAD - lon;
    west -= TURN * Math.floor((west + Math.PI) / TURN);
    const east = west + spanLon;
    const first = evaluateCurvedPiece(west, Math.min(east, Math.PI), southRad, northRad, spanLon);
    const second = east > Math.PI && east - TURN > -Math.PI
      ? evaluateCurvedPiece(-Math.PI, east - TURN, southRad, northRad, spanLon)
      : null;
    if (!first && !second) return null;
    if (first && second) {
      return { z, x, y, distance: Math.min(first.distance, second.distance), error: Math.max(first.error, second.error) };
    }
    const piece = (first ?? second)!;
    return { z, x, y, distance: piece.distance, error: piece.error };
  }

  const evaluate = c === 0 ? candidatePlanar : candidateCurved;
  const leaves: Leaf[] = [];
  for (let y = 0; y < scheme.numY(base); y++) for (let x = 0; x < scheme.numX(base); x++) {
    const root = evaluate(base, x, y);
    if (root) leaves.push(root);
  }
  for (;;) {
    let best = -1;
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      if (leaf.z >= maximum || leaf.error <= 1) continue;
      if (best < 0 || leaf.error > leaves[best].error ||
          (leaf.error === leaves[best].error && leaf.distance < leaves[best].distance)) best = i;
    }
    if (best < 0) break;
    const parent = leaves[best], children: Leaf[] = [];
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const child = evaluate(parent.z + 1, parent.x * 2 + i, parent.y * 2 + j);
      if (child) children.push(child);
    }
    // Replace only a complete visible sibling set. Never overdraw a valley
    // with a second parent surface at the same location.
    if (children.length && leaves.length - 1 + children.length <= budget) leaves.splice(best, 1, ...children);
    else parent.error = 0;
  }
  return leaves.sort((a, b) => a.distance - b.distance || b.z - a.z || a.y - b.y || a.x - b.x);
}

/**
 * Select a non-overlapping adaptive cover for an oblique ENU view.
 * Retained as a named alias to {@link unifiedCover} for planar callers and tests.
 * @param style Synchronized camera and relief.
 * @param scheme North-origin source matrix.
 * @param base Minimum level with a complete resident image matrix.
 * @param maximum Maximum useful resolution.
 * @param budget Maximum draws including distant parents.
 * @returns Nearest leaves first, each with a canonical XYZ column.
 * @example planarCover(style, WebMercator, 1, 14, 64)
 * @stability internal
 */
export function planarCover(style: UnifiedStyle, scheme: TilingScheme, base: number,
  maximum: number, budget: number): TileCoord[] {
  return unifiedCover(style, scheme, base, maximum, budget);
}
