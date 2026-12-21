import { EARTH_CIRCUMFERENCE } from '../../core/src/geo/mercator.ts';
import type { TilingScheme } from '../../core/src/geo/tiling-scheme.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';
import type { TileCoord } from '../../core/src/types/index.ts';
import type { UnifiedStyle } from './unified-draw.ts';

/** Pixels across one source photograph at its intended sampling scale. */
const TILE_PIXELS = 256;
/** Spend no more than twice the focal sampling density on the nearest edge. */
const MIN_DEPTH_RATIO = 0.5;

interface Leaf extends TileCoord {
  /** Apparent tile size relative to a source image, zero after a failed split. */
  error: number;
  /** Squared distance to the optical target, in local metres squared. */
  distance: number;
}

/**
 * Select a non-overlapping Mercator-plane cover for an oblique ENU view.
 * A ray that misses the ground has no footprint. Test the tiles against the
 * frustum instead, leaving coarse leaves at the horizon as the budget fills.
 * @param style Synchronized planar camera and relief.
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
  const { view, terrain } = style;
  const vp = view.vp, width = EARTH_CIRCUMFERENCE * view.scale;
  if (!(view.resolution > 0 && width > 0) || budget < 1 || maximum < base) return [];
  const centerX = view.origin[0] * view.scale, centerY = view.origin[1] * view.scale;
  // Retain a screen of coarse siblings for panning while the next generation
  // is in flight. The same 64-leaf budget covers the view and its margin.
  const margin = Math.max(style.width, style.height) * view.resolution;
  const target = style.targetElevation ?? 0;
  const low = terrain ? (terrain.elevationRange[0] * terrain.exaggeration - target) * style.perspective : 0;
  const high = terrain ? (terrain.elevationRange[1] * terrain.exaggeration - target) * style.perspective : 0;
  const zMid = (low + high) / 2, zHalf = (high - low) / 2;
  const leaves: Leaf[] = [];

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
   * Test an axis-aligned tile against homogeneous WebGPU clip half-spaces.
   * @param z Level.
   * @param x Source column.
   * @param y North-origin row.
   * @returns A visible leaf, or null for an excluded tile.
   * @example candidate(1, 0, 1)
   */
  function candidate(z: number, x: number, y: number): Leaf | null {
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
      const c = w * vp[11] + sign * vp[8 + axis], d = w * vp[15] + sign * vp[12 + axis];
      const support = a * cx + b * cy + c * zMid + d + Math.abs(a) * hx + Math.abs(b) * hy + Math.abs(c) * zHalf;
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

  for (let y = 0; y < scheme.numY(base); y++) for (let x = 0; x < scheme.numX(base); x++) {
    const root = candidate(base, x, y);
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
      const child = candidate(parent.z + 1, parent.x * 2 + i, parent.y * 2 + j);
      if (child) children.push(child);
    }
    // Replace only a complete visible sibling set. Never overdraw a valley
    // with a second parent surface at the same location.
    if (children.length && leaves.length - 1 + children.length <= budget) leaves.splice(best, 1, ...children);
    else parent.error = 0;
  }
  return leaves.sort((a, b) => a.distance - b.distance || b.z - a.z || a.y - b.y || a.x - b.x);
}
