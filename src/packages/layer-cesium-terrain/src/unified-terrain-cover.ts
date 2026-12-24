import { WGS84_A, WGS84_B, WGS84_E2 } from '../../core/src/geo/ellipsoid.ts';
import { MAX_LATITUDE } from '../../core/src/geo/mercator.ts';
import type { TileCoord } from '../../core/src/types/tile.ts';
import type { CameraState } from '../../core/src/types/viewport.ts';
import type { UnifiedView } from '../../view-morph/src/index.ts';
import type { AvailabilityChecker, GeographicScheduleOptions } from './geographic-tile-scheduler.ts';
import { DEFAULT_MAX_SCREEN_SPACE_ERROR, DEG_TO_RAD, GEOMETRIC_ERROR_Z0 } from './types.ts';

/** 与原地理调度器共用 128 块细节上限和 ±10% 的合并、细分滞回区。 */
const DETAIL_LIMIT = 128, HYSTERESIS = 0.1;
/** 与 L0 瓦片坐标契约一致，限制损坏的元数据对遍历深度的影响。 */
const MAX_LEVEL = 30;
/** 经度相对中心子午线展开，纬度只在平面分量裁至墨卡托边界。 */
const TURN = 2 * Math.PI, POLE = Math.PI / 2, CAP = MAX_LATITUDE * DEG_TO_RAD;

interface Candidate extends TileCoord {
  /** 视点至海平面包围盒的最近距离，米。 */
  readonly distance: number;
  /** 屏幕误差与细分阈值的比值，预算不足时置零。 */
  priority: number;
}

/**
 * 按 WebGPU 的六个齐次裁剪半空间测试局部 ENU 米制包围盒。
 * @param vp 当前视图的列主序矩阵。
 * @param x 东向中心，米。
 * @param y 北向中心，米。
 * @param z 天向中心，米。
 * @param dx 东向半径，米。
 * @param dy 北向半径，米。
 * @param dz 天向半径，米。
 * @returns 至少与视锥相交时为 true，保留反向深度的 0 ≤ Z ≤ W。
 * @example intersects(view.vp, 0, 0, 0, 100, 100, 50)
 */
function intersects(vp: Float32Array, x: number, y: number, z: number,
  dx: number, dy: number, dz: number): boolean {
  for (let i = 0; i < 3; i++) for (let sign = -1; sign <= 1; sign += 2) {
    // 只有远面约束是 Z ≥ 0，其余五面均由 W ± 分量构成。
    const w = i === 2 && sign > 0 ? 0 : 1;
    const a = vp[3] * w + sign * vp[i], b = vp[7] * w + sign * vp[4 + i];
    const c = vp[11] * w + sign * vp[8 + i], d = vp[15] * w + sign * vp[12 + i];
    if (a * x + b * y + c * z + d + Math.abs(a) * dx + Math.abs(b) * dy + Math.abs(c) * dz < 0) return false;
  }
  return true;
}

/**
 * 计算统一视图中地理 TMS 地形块的可见覆盖。每一块以真实 WGS84 曲面及平面
 * 两端的区间界保守裁剪，地平线和经度切口不依赖屏幕四角恰好命中地面。
 * @param camera 与 view 同帧的 ENU 相机快照。
 * @param view 负责渲染和拾取的同一视图。
 * @param options 视口、层级、地形高度界和 SSE 约束。
 * @param availability 细节可用性检查，冷启动粗分时省略以允许回退祖先。
 * @param maxTiles 首批或最终可见地理块预算。
 * @returns 规范化的地理列号及由南向北递增的 TMS 行号，近景优先。
 * @example computeUnifiedTerrainCover(camera, view, options, provider)
 * @stability internal
 */
export function computeUnifiedTerrainCover(camera: CameraState, view: UnifiedView, options: GeographicScheduleOptions,
  availability?: AvailabilityChecker, maxTiles = DETAIL_LIMIT): TileCoord[] {
  const minZoom = Math.max(0, Math.ceil(options.minZoom)), maxZoom = Math.min(MAX_LEVEL, Math.floor(options.maxZoom));
  if (!Number.isSafeInteger(maxTiles) || maxTiles < 1 || !Number.isFinite(minZoom) || !Number.isFinite(maxZoom) ||
      minZoom > maxZoom || !(view.resolution > 0) || !(view.distance > 0) ||
      !Number.isFinite(options.viewportHeight) || !Number.isFinite(options.viewportWidth) ||
      options.viewportHeight <= 0 || options.viewportWidth <= 0 || !camera.position.every(Number.isFinite) ||
      !Number.isFinite(camera.center[1]) || !view.vp.every(Number.isFinite)) return [];
  const c = view.surfaceCurvature, flatScale = (1 - c) * view.scale;
  const lon = view.origin[0] / WGS84_A, lat = camera.center[1] * DEG_TO_RAD;
  const sin = Math.sin(lat), cos = Math.cos(lat), rho = Math.hypot(view.origin[2], view.origin[3]);
  const [ex, ey, ez] = camera.position;
  const targetShift = Number.isFinite(camera.targetElevation) ? camera.targetElevation! : 0;
  const minElev = options.minElevation ?? 0, maxElev = options.maxElevation ?? 0;
  const threshold = options.maxScreenSpaceError ?? DEFAULT_MAX_SCREEN_SPACE_ERROR;
  const sse = Number.isFinite(threshold) && threshold > 0 ? threshold : DEFAULT_MAX_SCREEN_SPACE_ERROR;
  const orthographic = camera.projectionMatrix[15];
  const perspective = 1 - orthographic;
  const targetHeight = perspective > 0 ? targetShift / perspective : 0;
  const lowH = Math.min(minElev, maxElev, targetHeight);
  const highH = Math.max(minElev, maxElev, targetHeight);
  const relief = Math.max(Math.abs(lowH), Math.abs(highH));
  if (!Number.isFinite(minElev) || !Number.isFinite(maxElev) || !Number.isFinite(relief)) return [];

  // 以中心子午线旋转 ECEF 后，除以半轴把椭球映成单位球。
  // 局部相机 ez 已扣除 targetShift，地平线切平面必须先还原真实 WGS84 海拔。
  const eyeUp = ez + targetShift;
  const eyeE = ex / WGS84_A, eyeR = (rho - ey * sin + eyeUp * cos) / WGS84_A;
  const eyeZ = (view.origin[4] + ey * cos + eyeUp * sin) / WGS84_B;
  const eye2 = eyeE * eyeE + eyeR * eyeR + eyeZ * eyeZ;
  const eyeLongitude = Math.atan2(eyeE, eyeR), eyeRadius = Math.hypot(eyeE, eyeR);
  const h = Math.max(0, highH) / WGS84_B;
  const horizon = 1 - h - Math.sqrt(Math.max(0, eye2 - 1) * h * (2 + h));

  /**
   * 在中央经线两侧各自连续的区间上求距离。区间内三角函数极值包括赤道和正侧方。
   * @param west 西界相对经度，弧度。
   * @param east 东界相对经度，弧度。
   * @param south 南界纬度，弧度。
   * @param north 北界纬度，弧度。
   * @returns 最近米制距离，不可见返回正无穷。
   * @example distance(-0.2, 0.2, 0, 0.3)
   */
  function distance(west: number, east: number, south: number, north: number): number {
    const s = Math.max(-CAP, south), n = Math.min(CAP, north);
    if (c === 0 && s > n) return Infinity;
    const southY = Math.asinh(Math.tan(Math.min(CAP, s))) * WGS84_A - view.origin[1];
    const northY = Math.asinh(Math.tan(Math.max(-CAP, n))) * WGS84_A - view.origin[1];
    let x0 = flatScale * WGS84_A * west, x1 = flatScale * WGS84_A * east;
    let y0 = flatScale * southY, y1 = flatScale * northY, z0 = 0, z1 = 0, lateral = 0;
    let dMin = 1, dMax = 1;
    if (c > 0) {
      // 混合阶段切口和极冠的平面权重在 [0,1]，保留该区间的两个端点。
      const span = Math.max(Math.abs(west), Math.abs(east));
      if (span >= Math.PI - view.rearWidth * TURN || south < -CAP || north > CAP) {
        x0 = Math.min(0, x0); x1 = Math.max(0, x1);
      }
      const ss = Math.sin(south), sn = Math.sin(north);
      const cs = Math.cos(south), cn = Math.cos(north);
      const ns = WGS84_A / Math.sqrt(1 - WGS84_E2 * ss * ss), nn = WGS84_A / Math.sqrt(1 - WGS84_E2 * sn * sn);
      const rs = ns * cs, rn = nn * cn;
      const r0 = Math.min(rs, rn), r1 = south <= 0 && north >= 0 ? WGS84_A : Math.max(rs, rn);
      // 分别求东西、子午线径向和地轴三个方向的极值，避免仅用四角漏掉弯曲块的中部。
      const sw = Math.sin(west), se = Math.sin(east);
      const lo = west <= -POLE && east >= -POLE ? -1 : Math.min(sw, se);
      const hi = west <= POLE && east >= POLE ? 1 : Math.max(sw, se);
      const e0 = lo * (lo < 0 ? r1 : r0), e1 = hi * (hi < 0 ? r0 : r1);
      const cw = Math.cos(span), ce = west <= 0 && east >= 0 ? 1 : Math.cos(Math.min(Math.abs(west), Math.abs(east)));
      const rMin = cw * (cw < 0 ? r1 : r0), rMax = ce * (ce < 0 ? r0 : r1);
      const aMin = ns * (1 - WGS84_E2) * ss, aMax = nn * (1 - WGS84_E2) * sn;
      // 计算瓦片内大地法向与中心天向的点积界，用于把海拔区间精确投影到局部 ENU Z。
      const cPhiMin = Math.min(cs, cn), cPhiMax = south <= 0 && north >= 0 ? 1 : Math.max(cs, cn);
      const t1a = sin * ss, t1b = sin * sn;
      dMin = Math.max(-1, Math.min(t1a, t1b) + cos * (cw < 0 ? cPhiMax * cw : cPhiMin * cw));
      dMax = Math.min(1, Math.max(t1a, t1b) + cos * (ce < 0 ? cPhiMin * ce : cPhiMax * ce));
      if (c === 1 && orthographic === 0 && eye2 > 1) {
        // 单位球上先选离视点最近的经线，再检查指向视点的纬度及两个端点。
        const radial = eyeLongitude >= west && eyeLongitude <= east ? eyeRadius
          : Math.max(eyeE * sw + eyeR * Math.cos(west), eyeE * se + eyeR * Math.cos(east));
        const length = Math.hypot(radial, eyeZ);
        const interior = radial > 0 && eyeZ * WGS84_B >= aMin * length && eyeZ * WGS84_B <= aMax * length;
        const facing = interior ? length : Math.max(radial * rs / WGS84_A + eyeZ * aMin / WGS84_B,
          radial * rn / WGS84_A + eyeZ * aMax / WGS84_B);
        if (facing < horizon) return Infinity;
      }
      // 先在 Float64 中减去中心，再把区间旋入 ENU，近地时保留亚米精度。
      const dr0 = rMin - rho, dr1 = rMax - rho;
      const da0 = aMin - view.origin[4], da1 = aMax - view.origin[4];
      x0 += c * e0; x1 += c * e1;
      y0 += c * (cos * da0 - sin * (sin < 0 ? dr0 : dr1));
      y1 += c * (cos * da1 - sin * (sin < 0 ? dr1 : dr0));
      z0 = c * (cos * dr0 + sin * (sin < 0 ? da1 : da0));
      z1 = Math.min(0, c * (cos * dr1 + sin * (sin < 0 ? da0 : da1)));
      // 朝向中心半球时，沿子午线的高度极小值必在端点。保留经纬相关性，
      // 消除近景地形盒在切平面下方多伸出一整块、误调度地平线以外细节的问题。
      if (cw >= 0) z0 = c * Math.min(cos * (rs * cw - rho) + sin * da0, cos * (rn * cw - rho) + sin * da1);
      // 近中心法向几乎朝上，按经纬方向弧长界给横向高程位移留余量。
      lateral = c * relief * Math.min(1, Math.max(Math.abs(south - lat), Math.abs(north - lat)) + span * r1 / WGS84_A);
    }
    // 顶点着色器按 mix(flat, globe, c) 再减 targetShift 定位，视锥包围盒必须对齐该局部 Z 区间。
    const wMin = (1 - c) * perspective + c * dMin;
    const wMax = (1 - c) * perspective + c * dMax;
    const h0 = Math.min(lowH * wMin, lowH * wMax, highH * wMin, highH * wMax);
    const h1 = Math.max(lowH * wMin, lowH * wMax, highH * wMin, highH * wMax);
    const zLow = z0 + h0 - targetShift;
    const zHigh = z1 + h1 - targetShift;
    if (!intersects(view.vp, (x0 + x1) / 2, (y0 + y1) / 2, (zLow + zHigh) / 2,
      (x1 - x0) / 2 + lateral, (y1 - y0) / 2 + lateral, (zHigh - zLow) / 2)) return Infinity;
    // 以目标高程面计算 SSE，避免高程区间包住相机时所有近处瓦片都被细分至最高层。
    return Math.hypot(Math.max(0, x0 - ex, ex - x1), Math.max(0, y0 - ey, ey - y1), Math.max(0, z0 - ez, ez - z1));
  }

  const split = new Set<string>();
  for (const tile of options.previousTiles ?? []) {
    if (!Number.isSafeInteger(tile.z) || tile.z > MAX_LEVEL) continue;
    for (let z = tile.z - 1; z >= minZoom; z--) {
      const scale = 2 ** (tile.z - z);
      const key = `${z}/${Math.floor(tile.x / scale)}/${Math.floor(tile.y / scale)}`;
      if (split.has(key)) break;
      split.add(key);
    }
  }
  /**
   * 对同一地理块在世界切口两侧各裁一次，但仅发起一次 TMS 数据请求。
   * @param z 地理层级。
   * @param x 规范化列号。
   * @param y 由南向北的行号。
   * @returns 可见且可用的候选块。
   * @example candidate(0, 1, 0)
   */
  function candidate(z: number, x: number, y: number): Candidate | null {
    const count = 2 ** z, step = Math.PI / count;
    const south = y * step - POLE, north = south + step;
    let west = x * step - Math.PI - lon;
    west -= TURN * Math.floor((west + Math.PI) / TURN);
    const east = west + step;
    let d = distance(west, Math.min(east, Math.PI), south, north);
    if (east > Math.PI) d = Math.min(d, distance(-Math.PI, east - TURN, south, north));
    if (!Number.isFinite(d) || (z >= minZoom && availability && !availability.isTileAvailable(z, x, y))) return null;
    // 正交与透视共享目标平面分辨率，透视分量随距视点距离衰减。
    const scale = orthographic + (1 - orthographic) * Math.max(d, view.near) / view.distance;
    const error = GEOMETRIC_ERROR_Z0 / count / (view.resolution * scale);
    const limit = sse * (1 + (split.has(`${z}/${x}/${y}`) ? -HYSTERESIS : HYSTERESIS));
    return { z, x, y, distance: d, priority: z < minZoom ? Infinity : error / limit };
  }

  const leaves: Candidate[] = [];
  for (let x = 0; x < 2; x++) {
    const root = candidate(0, x, 0);
    if (root) leaves.push(root);
  }
  // 优先细分误差最大的块；预算不足时保留其父块，避免丢掉边缘或地平线。
  for (;;) {
    let best = -1;
    for (let i = 0; i < leaves.length; i++) {
      const tile = leaves[i];
      if (tile.z >= maxZoom || tile.priority <= 1) continue;
      if (best < 0 || tile.priority > leaves[best].priority ||
          (tile.priority === leaves[best].priority && tile.distance < leaves[best].distance)) best = i;
    }
    if (best < 0) break;
    const parent = leaves[best], children: Candidate[] = [];
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
      const child = candidate(parent.z + 1, parent.x * 2 + x, parent.y * 2 + y);
      if (child) children.push(child);
    }
    if (children.length && leaves.length - 1 + children.length <= maxTiles) leaves.splice(best, 1, ...children);
    else parent.priority = 0;
  }
  return leaves.filter(tile => tile.z >= minZoom).sort((a, b) => a.distance - b.distance).slice(0, maxTiles);
}
