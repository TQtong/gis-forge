import type { CameraState } from '../types/viewport.ts';
import type { TileCoord } from '../types/tile.ts';

export interface PerspectiveCoverOptions {
  /** 瓦片投影，地理坐标系的根层有两列。 */
  scheme: 'mercator' | 'geographic';
  /** 允许返回的最小瓦片层级，从 0 开始。 */
  minZoom: number;
  /** 允许细分到的最大瓦片层级。 */
  maxZoom: number;
  /** 所有世界副本共享的叶节点数量上限。 */
  maxTiles: number;
  /** CSS 像素高度，用于计算焦距。 */
  viewportHeight: number;
  /** 可见瓦片的目标像素宽度，默认 512。 */
  tilePixels?: number;
  /** 视锥裁剪的最低高程，默认 0 米。 */
  minElevation?: number;
  /** 视锥裁剪的最高高程，默认 0 米。 */
  maxElevation?: number;
  /** 启用横向世界副本，返回连续的显示列号，默认仅处理主世界。 */
  wrapX?: boolean;
  /** Last coverage for split/merge hysteresis. Geometry coverage is still recomputed. */
  previousTiles?: readonly TileCoord[];
  /** 数据源可用性查询，传入规范化的源列号。 */
  isAvailable?: (z: number, x: number, y: number) => boolean;
}

/**
 * 将任意世界的显示列映射到数据源的列，负列也向下取整。
 * @param x 连续显示列号。
 * @param columns 每世界的列数，必须是正整数。
 * @returns [0, columns) 的源列号，无效输入返回 NaN。
 * @example wrapTileColumn(-1, 16) // 15
 * @stability internal
 */
export function wrapTileColumn(x: number, columns: number): number {
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(columns) || columns < 1) { return NaN; }
  return x - Math.floor(x / columns) * columns;
}

/**
 * 按屏幕误差细分视锥内瓦片，所有根节点共享预算，不重叠绘制父子瓦片。
 * @param camera 相机相对坐标系下的透视相机。
 * @param options 投影、精度、覆盖上限及可用性约束。
 * @returns 按距离从近到远排列的显示瓦片。
 * @example computePerspectiveTileCover(camera, { scheme: 'mercator', minZoom: 0, maxZoom: 18, maxTiles: 200, viewportHeight: 720 })
 * @stability internal
 */
export function computePerspectiveTileCover(camera: CameraState, options: PerspectiveCoverOptions): TileCoord[] {
  if (!Number.isSafeInteger(options.maxTiles) || options.maxTiles < 1 ||
      !Number.isFinite(options.viewportHeight) || options.viewportHeight <= 0 ||
      !Number.isFinite(camera.center[0]) || !Number.isFinite(camera.center[1])) { return []; }
  const world = 512 * 2 ** camera.zoom;
  if (!Number.isFinite(world) || world <= 0) { return []; }
  const mercY = (lat: number): number => {
    const rad = Math.max(-85.0511287798066, Math.min(85.0511287798066, lat)) * Math.PI / 180;
    return (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * world;
  };
  const cx = (camera.center[0] + 180) / 360 * world;
  const cy = mercY(camera.center[1]);
  const ppm = world / (40075016.68557849 * Math.cos(camera.center[1] * Math.PI / 180));
  const minHeight = (options.minElevation ?? 0) * ppm;
  const maxHeight = (options.maxElevation ?? 0) * ppm;
  const view = camera.viewMatrix;
  const eye = [0, 1, 2].map(i => -(view[i * 4] * view[12] + view[i * 4 + 1] * view[13] + view[i * 4 + 2] * view[14]));
  const vp = camera.vpMatrix;
  const focal = options.viewportHeight / (2 * Math.tan(camera.fov / 2));
  const minZoom = Math.max(0, Math.floor(options.minZoom));
  const maxZoom = Math.max(minZoom, Math.floor(options.maxZoom));
  const roots = options.scheme === 'geographic' ? 2 : 1;
  const previouslySplit = new Set<string>();
  for (const tile of options.previousTiles ?? []) {
    for (let z = tile.z - 1; z >= 0; z--) {
      const scale = 2 ** (tile.z - z);
      previouslySplit.add(`${z}/${Math.floor(tile.x / scale)}/${Math.floor(tile.y / scale)}`);
    }
  }
  type Node = TileCoord & { priority: number; distance: number };
  const makeNode = (z: number, x: number, y: number): Node | null => {
    const n = 2 ** z;
    // 根层的可用性在裁剪后单独检查，缺失的根瓦片不代表更远的世界不可见。
    if (z > 0 && z >= minZoom && options.isAvailable && !options.isAvailable(z, wrapTileColumn(x, n * roots), y)) { return null; }
    const x0 = x / (n * roots) * world - cx;
    const x1 = (x + 1) / (n * roots) * world - cx;
    const y0 = options.scheme === 'geographic' ? mercY(-90 + (y + 1) / n * 180) - cy : y / n * world - cy;
    const y1 = options.scheme === 'geographic' ? mercY(-90 + y / n * 180) - cy : (y + 1) / n * world - cy;
    // Homogeneous AABB/frustum test, including reversed-Z near and far planes.
    let outside = 63;
    for (const px of [x0, x1]) for (const py of [y0, y1]) for (const pz of [minHeight, maxHeight]) {
      const clip = [0, 1, 2, 3].map(i => vp[i] * px + vp[4 + i] * py + vp[8 + i] * pz + vp[12 + i]);
      const [a, b, c, w] = clip;
      outside &= (a < -w ? 1 : 0) | (a > w ? 2 : 0) | (b < -w ? 4 : 0) | (b > w ? 8 : 0) | (c < 0 ? 16 : 0) | (c > w ? 32 : 0);
    }
    if (outside !== 0) { return null; }
    const dx = Math.max(x0 - eye[0], 0, eye[0] - x1);
    const dy = Math.max(y0 - eye[1], 0, eye[1] - y1);
    const ground = (camera.targetElevation ?? 0) * ppm;
    const distance = Math.max(1, Math.hypot(dx, dy, eye[2] - ground));
    const size = Math.max(x1 - x0, y1 - y0);
    // A node splits above 110% of the target size, but merges only below 90%.
    // At integer map zooms the center tile's error is exactly 1; float32 eye
    // reconstruction must not flip it between one parent and four children.
    const threshold = previouslySplit.has(`${z}/${x}/${y}`) ? 0.9 : 1.1;
    return { z, x, y, distance, priority: z < minZoom ? Infinity : size * focal / distance / (options.tilePixels ?? 512) / threshold };
  };
  const leaves: Node[] = [];
  // 每个裁剪平面对根列 x 的约束都是半区间。由视点目标所在列向两侧扫描，
  // 该方向首次落在视锥外即可停止。用预算限制极宽视口和掠射视角的枚举量。
  const start = options.wrapX ? Math.floor(cx / world * roots) : 0;
  if (!Number.isSafeInteger(start)) { return []; }
  const limit = options.wrapX ? options.maxTiles : roots;
  let left = !!options.wrapX, right = true;
  for (let offset = 0; offset < limit && (left || right) && leaves.length < options.maxTiles; offset++) {
    for (let side = offset === 0 ? 1 : -1; side <= 1 && leaves.length < options.maxTiles; side += 2) {
      if (side < 0 ? !left : !right) { continue; }
      const x = start + side * offset;
      const node = makeNode(0, x, 0);
      if (!node) {
        if (side < 0) { left = false; }
        else if (options.wrapX && offset > 0) { right = false; }
        continue;
      }
      if (minZoom > 0 || !options.isAvailable || options.isAvailable(0, wrapTileColumn(x, roots), 0)) {
        leaves.push(node);
      }
    }
  }
  // Best-first refinement spends the budget on foreground detail and preserves distant parents.
  for (;;) {
    let best = -1;
    for (let i = 0; i < leaves.length; i++) {
      if (leaves[i].z < maxZoom && leaves[i].priority > 1 + 1e-5 && (best < 0 || leaves[i].priority > leaves[best].priority)) { best = i; }
    }
    if (best < 0) { break; }
    const parent = leaves[best];
    const children: Node[] = [];
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const child = makeNode(parent.z + 1, parent.x * 2 + dx, parent.y * 2 + dy);
      if (child) { children.push(child); }
    }
    if (children.length === 0 || leaves.length - 1 + children.length > options.maxTiles) {
      parent.priority = 0;
    } else {
      leaves.splice(best, 1, ...children);
    }
  }
  return leaves.filter(t => t.z >= minZoom).sort((a, b) => a.distance - b.distance).map(({ z, x, y }) => ({ z, x, y }));
}
