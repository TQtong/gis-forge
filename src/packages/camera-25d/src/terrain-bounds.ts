import { TILE_SIZE, clampLatitude, lngLatToPixel, pixelToLngLat } from '../../core/src/geo/mercator.ts';
import type { BBox2D } from '../../core/src/math/bbox.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';
import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import { terrainPixelSpace, unprojectTerrainPoint, type TerrainSampler } from './terrain-camera.ts';

/** 二维坐标，单位由所用坐标系决定。 */
type Point = [x: number, y: number];
/** 半空间 ax + by + cz + d >= 0 的四个系数。 */
type Plane = [a: number, b: number, c: number, d: number];
/** 可用屏幕范围，按 NDC 的正向排序。 */
type WindowNdc = [left: number, right: number, bottom: number, top: number];
/** 将相同方向、地形和视口约束应用于候选视图，不改变用户视图。 */
type ViewAt = (center: Point, zoom: number) => CameraState;

/** 22 级缩放区间二分 26 次，最终误差小于 4e-7 级。 */
const ZOOM_ITERATIONS = 26;
/** 地形碰撞改变中心处的姿态和每米像素数，限制不连续地形上的重算次数。 */
const TERRAIN_ITERATIONS = 6;
/** 采用 8 等分覆盖目标四边、中心和内部，地形只在缩放搜索前采样一次。 */
const TERRAIN_DIVISIONS = 8;
/** 为视图矩阵的 f32 舍入保留千分之一 CSS 像素。 */
const EDGE_MARGIN = 0.001;

/**
 * 从列主序 VP 直接提取 WebGPU 有限反向深度视锥，保留齐次坐标的符号。
 * @param m 视图投影矩阵
 * @param window NDC 中扣除边距后的可用区域
 * @returns 左、右、下、上、远、近半空间
 * @example planes(camera.vpMatrix, [-1, 1, -1, 1])
 */
function planes(m: Float32Array, [left, right, bottom, top]: WindowNdc): Plane[] {
  // 每个侧平面都能写成某个行向量乘系数再加上 w 行的倍数。
  const row = (index: number, factor: number, w: number): Plane => [
    factor * m[index] + w * m[3], factor * m[index + 4] + w * m[7],
    factor * m[index + 8] + w * m[11], factor * m[index + 12] + w * m[15],
  ];
  return [row(0, 1, -left), row(0, -1, right), row(1, 1, -bottom), row(1, -1, top),
    row(2, 1, 0), row(2, -1, 1)];
}

/**
 * 用半平面裁剪凸多边形，恰好压在边界上的点保留。
 * @param polygon 相机相对世界像素组成的凸多边形
 * @param a X 系数
 * @param b Y 系数
 * @param d 常数项
 * @returns 满足 ax + by + d >= 0 的部分
 * @example clip(vertices, 1, 0, 0)
 */
function clip(polygon: Point[], a: number, b: number, d: number): Point[] {
  if (polygon.length === 0) return polygon;
  const result: Point[] = [];
  let prev = polygon[polygon.length - 1];
  let start = a * prev[0] + b * prev[1] + d;
  for (const point of polygon) {
    const end = a * point[0] + b * point[1] + d;
    // 严格异号才插入交点，边界顶点由下面的原始顶点分支加入。
    if ((start < 0 && end > 0) || (start > 0 && end < 0)) {
      const t = start / (start - end);
      result.push([prev[0] + t * (point[0] - prev[0]), prev[1] + t * (point[1] - prev[1])]);
    }
    if (end >= 0) result.push(point);
    prev = point;
    start = end;
  }
  return result;
}

/**
 * 计算可见地表的地理包围盒。平地直接裁剪视锥，地形按已加载高程估算局部高差。
 * @param camera 地形相机快照
 * @param viewport 可视区域，CSS 像素
 * @param sample 当前显示的地表采样器，无地形省略
 * @returns 跨日期线时保持连续的经度范围，纬度不超过墨卡托边界
 * @example terrainBounds(camera, viewport)
 * @stability internal
 */
export function terrainBounds(camera: CameraState, viewport: Viewport, sample?: TerrainSampler): BBox2D {
  const space = terrainPixelSpace(camera);
  const frustum = planes(camera.vpMatrix, [-1, 1, -1, 1]);
  const half = space.world / 2;
  const y0 = -space.center[1], y1 = space.world + y0;
  let low = camera.targetElevation ?? 0, high = low;

  // 可见区域与有效世界矩形求交，天空方向自然截在远平面或世界边缘。
  const footprint = (): Point[] => {
    let polygon: Point[] = [[-half, y0], [half, y0], [half, y1], [-half, y1]];
    for (const [a, b, c, d] of frustum) {
      // 高程对各个约束都是线性的，选能使该约束最宽松的高度端点。
      polygon = clip(polygon, a, b, d + c * space.ppm * (c < 0 ? low : high));
    }
    return polygon;
  };

  let polygon = footprint();
  if (sample) {
    const include = (lng: number, lat: number): void => {
      const z = sample(wrapLongitude(lng), lat) ?? 0;
      if (Number.isFinite(z)) { low = Math.min(low, z); high = Math.max(high, z); }
    };
    // 角点按真实射线求交。地平线上方可能没有交点，不能拿地图中心代替。
    for (const x of [0, viewport.width]) for (const y of [0, viewport.height]) {
      const hit = unprojectTerrainPoint(camera, viewport.width, viewport.height, [x, y], sample);
      if (hit) include(...hit);
    }

    // 视锥与地形相交的边界可能弯曲。扩张局部高程后重采边缘，处理山坡和谷地。
    for (let pass = 0; pass < TERRAIN_ITERATIONS; pass++) {
      const previousLow = low, previousHigh = high;
      polygon = footprint();
      for (let i = 0; i < polygon.length; i++) {
        const [x, y] = polygon[i], [nextX, nextY] = polygon[(i + 1) % polygon.length];
        for (let j = 0; j < TERRAIN_DIVISIONS; j++) {
          const t = j / TERRAIN_DIVISIONS;
          include(...space.toLngLat(x + (nextX - x) * t, y + (nextY - y) * t));
        }
      }
      if (previousLow === low && previousHigh === high) break;
    }
    polygon = footprint();
  }

  // 注视点位于视锥中心。无论边界如何裁剪都保持包含该点。
  let minX = 0, maxX = 0, minY = 0, maxY = 0;
  for (const [x, y] of polygon) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const [west, north] = space.toLngLat(minX, minY);
  const [east, south] = space.toLngLat(maxX, maxY);
  const global = maxX - minX >= space.world;
  return { west: global ? -180 : west, east: global ? 180 : east, north: clampLatitude(north), south: clampLatitude(south) };
}

/**
 * 求目标中心位于可用屏幕中心时的相机平移量。
 * @param frustum 六个视锥半空间
 * @param z 目标中心高度，世界像素
 * @returns 相对目标中心的相机偏移，世界像素
 * @example preferredOffset(frustum, 0)
 */
function preferredOffset(frustum: Plane[], z: number): Point {
  // 相对两条边的齐次距离相同时，目标就在相应屏幕方向的中点。
  const [left, right, bottom, top] = frustum;
  const x = left.map((v, i) => v - right[i]);
  const y = bottom.map((v, i) => v - top[i]);
  const det = x[0] * y[1] - x[1] * y[0];
  if (Math.abs(det) < Number.EPSILON) return [0, 0];
  const u = x[2] * z + x[3], v = y[2] * z + y[3];
  return [(u * y[1] - v * x[1]) / det, (x[0] * v - y[0] * u) / det];
}

/**
 * 求已知姿态下的最大连续缩放。每个候选中心都经地形和碰撞约束重新检查。
 * @param bounds 目标经纬度范围，允许跨日期线
 * @param viewport 可用屏幕的原始视口
 * @param padding 上右下左留白，CSS 像素
 * @param minZoom 最低允许缩放
 * @param maxZoom 最高允许缩放
 * @param viewAt 预设实际渲染的相机计算路径
 * @param sample 显示地表高程采样，米
 * @returns 中心与缩放，输入无效时返回 null
 * @example fitTerrainBounds(bounds, viewport, [0, 0, 0, 0], 0, 22, viewAt)
 * @stability internal
 */
export function fitTerrainBounds(bounds: BBox2D, viewport: Viewport,
  padding: readonly [top: number, right: number, bottom: number, left: number],
  minZoom: number, maxZoom: number, viewAt: ViewAt, sample?: TerrainSampler,
): { center: Point; zoom: number } | null {
  const { width, height } = viewport;
  const [top, right, bottom, left] = padding;
  if (!bounds || ![bounds.west, bounds.east, bounds.north, bounds.south, width, height, minZoom, maxZoom,
    ...padding].every(Number.isFinite) || bounds.south < -90 || bounds.north > 90 || minZoom > maxZoom ||
    padding.some(p => p < 0) || width <= left + right || height <= top + bottom) return null;

  // 在零级连续世界里一次性定位目标。后续相对坐标只需乘以 2^zoom。
  const span = bounds.east - bounds.west + (bounds.east < bounds.west ? 360 : 0);
  if (span <= 0 || span > 360 || clampLatitude(bounds.north) <= clampLatitude(bounds.south)) return null;
  const west = wrapLongitude(bounds.west), temp = new Float64Array(2);
  const [x0, y0] = lngLatToPixel(temp, west, bounds.north, 0);
  const [x1, y1] = lngLatToPixel(temp, west + span, bounds.south, 0);
  const midX = (x0 + x1) / 2, midY = (y0 + y1) / 2;
  const at = (x: number, y: number): Point => {
    const [lon, lat] = pixelToLngLat(temp, midX + x, midY + y, 0);
    return [wrapLongitude(lon), clampLatitude(lat)];
  };

  // 地形数据在本次同步查询中保持不变。无高程时透视投影的极值必出现在四角。
  const samples: [number, number, number][] = [];
  const count = sample ? TERRAIN_DIVISIONS : 1;
  for (let i = 0; i <= count; i++) for (let j = 0; j <= count; j++) {
    const x = (x1 - x0) * (i / count - 0.5), y = (y1 - y0) * (j / count - 0.5);
    const z = sample?.(...at(x, y)) ?? 0;
    samples.push([x, y, Number.isFinite(z) ? z : 0]);
  }
  const margin = Math.min(EDGE_MARGIN, (width - left - right) / 4, (height - top - bottom) / 4);
  const window: WindowNdc = [2 * (left + margin) / width - 1, 1 - 2 * (right + margin) / width,
    2 * (bottom + margin) / height - 1, 1 - 2 * (top + margin) / height];

  // 候选中心的经度不能使区域分裂成两个世界副本，纬度不越过墨卡托极限。
  const limitX = Math.max(0, (TILE_SIZE - (x1 - x0)) / 2);
  const limitY = TILE_SIZE - midY;
  const tryZoom = (zoom: number): Point | null => {
    const scale = 2 ** zoom;
    let center = at(0, 0), dx = 0, dy = 0;
    for (let iteration = 0; iteration < TERRAIN_ITERATIONS; iteration++) {
      const camera = viewAt(center, zoom);
      const { ppm } = terrainPixelSpace(camera);
      const frustum = planes(camera.vpMatrix, window);
      const [ux, uy] = preferredOffset(frustum, (camera.targetElevation ?? 0) * ppm);
      const px = ux / scale, py = uy / scale;
      // 地平线进入视口后，无限远的目标也可能“装得下”。要求注视点仍落在目标范围，
      // 只允许因边距把注视点移出，防止把整个地区压成地平线上的一条细线。
      const leftX = Math.max(-limitX, Math.min(x0 - midX, px)), rightX = Math.min(limitX, Math.max(x1 - midX, px));
      const topY = Math.max(-midY, Math.min(y0 - midY, py)), bottomY = Math.min(limitY, Math.max(y1 - midY, py));
      let preferred = px >= leftX && px <= rightX && py >= topY && py <= bottomY;
      let region: Point[] = [[leftX, topY], [rightX, topY], [rightX, bottomY], [leftX, bottomY]];

      // 超宽视口可能允许从一个角看见其余三个角。限定中点相对注视点的深度增量
      // 不超过轨道半径，使中点横向比例至少保留一半。非对称边距所需的偏移另计。
      const m = camera.vpMatrix;
      const orbit = (m[15] + m[11] * (camera.targetElevation ?? 0) * ppm) / scale;
      const depthLimit = Math.max(orbit, -m[3] * px - m[7] * py);
      region = clip(region, m[3], m[7], depthLimit);
      let feasible = m[3] * dx + m[7] * dy >= -depthLimit;

      // 每个点对中心施加同法向的半平面约束。每个视锥面只裁剪一次最紧的约束。
      for (const [a, b, c, d] of frustum) {
        let bound = Infinity;
        for (const [x, y, z] of samples) {
          bound = Math.min(bound, a * x + b * y + (c * z * ppm + d) / scale);
        }
        feasible &&= a * dx + b * dy <= bound;
        preferred &&= a * px + b * py <= bound;
        region = clip(region, -a, -b, bound);
        if (region.length === 0) return null;
      }
      if (feasible && (iteration > 0 || (!top && !right && !bottom && !left))) return center;

      // 优先让目标居中。若该点在可行域之外，取凸域顶点均值，远离边缘舍入误差。
      dx = preferred ? px : region.reduce((sum, p) => sum + p[0], 0) / region.length;
      dy = preferred ? py : region.reduce((sum, p) => sum + p[1], 0) / region.length;
      center = at(dx, dy);
    }
    return null;
  };

  // 先试上限，避免 maxZoom 把已经可以完全显示的目标再缩小。
  const capped = tryZoom(maxZoom);
  if (capped) return { center: capped, zoom: maxZoom };
  let lo = minZoom, hi = maxZoom;
  let center = tryZoom(lo);
  if (!center) return { center: at(0, 0), zoom: minZoom };
  for (let i = 0; i < ZOOM_ITERATIONS; i++) {
    const mid = (lo + hi) / 2, candidate = tryZoom(mid);
    if (candidate) { lo = mid; center = candidate; }
    else hi = mid;
  }
  return { center, zoom: lo };
}
