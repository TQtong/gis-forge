import { MAX_LATITUDE, TILE_SIZE } from '../../core/src/geo/mercator.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';
import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import { terrainPixelSpace, type TerrainSampler } from './terrain-camera.ts';

/** 每个 CSS 像素最多容许移动八分之一逻辑瓦片，正常 85° 中心约为 11.5 世界像素。 */
const MAX_WORLD_PIXELS_PER_POINTER_PIXEL = TILE_SIZE / 8;

/**
 * 检查已命中的地面点能否作为拖拽或缩放锚点。该判断不改变拾取和坐标查询。
 * @param camera 经过地形碰撞修正的相机
 * @param viewport 画布视口，CSS 像素
 * @param point 指针相对画布的坐标，CSS 像素
 * @param hit 射线命中的连续经纬度，度
 * @param sample 实际显示高程采样，米
 * @returns 相邻像素在交点所在水平面上的位移增益是否可控
 * @example isStableTerrainAnchor(camera, viewport, [600, 296], hit, sample)
 * @stability internal
 */
export function isStableTerrainAnchor(camera: CameraState, viewport: Viewport, point: [number, number],
  hit: [number, number], sample: TerrainSampler): boolean {
  if (!hit.every(Number.isFinite) || Math.abs(hit[1]) > MAX_LATITUDE) return false;

  // 用实际地表交点的齐次 w 作为视深，保留经度连续性。只有查询高程时需要环绕经度。
  const space = terrainPixelSpace(camera);
  const [x, y] = space.toPixel(...hit);
  const z = (sample(wrapLongitude(hit[0]), hit[1]) ?? 0) * space.ppm;
  const m = camera.vpMatrix;
  const depth = m[3] * (x - space.center[0]) + m[7] * (y - space.center[1]) + m[11] * z + m[15];
  const focal = camera.projectionMatrix[5] * viewport.height / 2;
  if (!(depth > 0 && focal > 0)) return false;

  // 水平地面的射线分母在地平线处趋近零。由透视射线与水平面的交点
  // 对屏幕 x、y 分别求导，得到两列雅可比向量的长度，单位为世界像素 / CSS 像素。
  const sin = Math.sin(camera.pitch);
  const u = (point[0] - viewport.width / 2) / focal;
  const v = (point[1] - viewport.height / 2) / focal;
  const down = Math.abs(Math.cos(camera.pitch) + v * sin);
  if (down <= Number.EPSILON) return false;

  // Frobenius 范数是任意拖动方向位移增益的上界，不依赖具体窗口高度或地图朝向。
  const gainX = depth / focal;
  const gainY = gainX * Math.hypot(1, u * sin) / down;
  return Math.hypot(gainX, gainY) <= MAX_WORLD_PIXELS_PER_POINTER_PIXEL;
}
