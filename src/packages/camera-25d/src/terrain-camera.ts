import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import * as mat4 from '../../core/src/math/mat4.ts';
import { DEFAULT_TERRAIN_ELEVATION_RANGE } from '../../core/src/geo/terrain-elevation-range.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';
import { createObjectPool } from '../../core/src/infra/object-pool.ts';
import { EARTH_CIRCUMFERENCE, TILE_SIZE, clampLatitude } from '../../core/src/geo/mercator.ts';

export type TerrainSampler = (lng: number, lat: number) => number | null;

/**
 * 为地形修正后的相机分配独立存储，避免引用控制器下一次 update 将覆写的数组。
 * @returns 一个只属于本次借用者的快照和 lookAt 临时向量
 * @example const frame = createTerrainFrame();
 */
function createTerrainFrame() {
  const center: [number, number] = [0, 0];
  const terrainElevationRange: [number, number] = [0, 0];
  return {
    state: {
      center, terrainElevationRange, targetElevation: 0, zoom: 0, bearing: 0, pitch: 0, roll: 0, fov: 0,
      altitude: 0, nearPlane: 0, farPlane: 0, position: new Float32Array(3),
      viewMatrix: new Float32Array(16), projectionMatrix: new Float32Array(16),
      vpMatrix: new Float32Array(16), inverseVPMatrix: new Float32Array(16),
    } satisfies CameraState,
    eye: new Float32Array(3), target: new Float32Array(3), up: new Float32Array(3),
  };
}

/** 地形相机独占的快照存储，只能通过所属的快照池获取和归还。 */
export type TerrainCameraFrame = ReturnType<typeof createTerrainFrame>;

/**
 * 分离渲染帧与同步查询的存储，确保连续交互不改写仍在使用的相机。
 * @returns 每个地图独立拥有的快照池
 * @example const pool = createTerrainCameraPool();
 * @stability internal
 */
export function createTerrainCameraPool() {
  // 一份渲染帧、一份候选帧或同步查询。标量与矩阵每次计算全部写入。
  return createObjectPool(createTerrainFrame, frame => frame.target.fill(0), 2);
}

/**
 * 将地形高度、相机中心和经纬度统一到同一缩放下的墨卡托世界像素。
 * @param camera 当前透视相机
 * @returns 正算、相对坐标反算以及每米像素数
 * @example terrainPixelSpace(camera).toLngLat(0, 0)
 * @stability internal
 */
export function terrainPixelSpace(camera: CameraState) {
  const world = TILE_SIZE * 2 ** camera.zoom;
  const toPixel = (lng: number, lat: number): [number, number] => [
    (lng + 180) / 360 * world,
    (1 - Math.asinh(Math.tan(clampLatitude(lat) * Math.PI / 180)) / Math.PI) / 2 * world,
  ];
  const center = toPixel(...camera.center);
  return {
    world, center, toPixel,
    ppm: world / (EARTH_CIRCUMFERENCE * Math.cos(camera.center[1] * Math.PI / 180)),
    toLngLat: (x: number, y: number): [number, number] => [
      (x + center[0]) / world * 360 - 180,
      Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + center[1]) / world))) * 180 / Math.PI,
    ],
  };
}

/**
 * 将轨道抬至地形之上，并给近平面留出安全间距。
 * @param camera 未约束的相机
 * @param viewport 视口，CSS 像素
 * @param sample 轨道目标高程，米
 * @param elevationRange 潜在地形范围，米
 * @param collisionSample 兼顾当前网格和目标高程的碰撞采样
 * @param frame 可选的独占快照存储，在调用方归还前有效
 * @returns 与当前有限反向深度矩阵一致的独立快照
 * @example const view = constrainCameraToTerrain(base, viewport, sample);
 * @stability internal
 */
export function constrainCameraToTerrain(camera: CameraState, viewport: Viewport, sample: TerrainSampler,
  elevationRange: readonly [number, number] = DEFAULT_TERRAIN_ELEVATION_RANGE,
  collisionSample: TerrainSampler = sample, frame = createTerrainFrame()): CameraState {
  const space = terrainPixelSpace(camera);
  const targetElevation = sample(...camera.center) ?? 0;
  const distance = viewport.height / (2 * Math.tan(camera.fov / 2));
  const back = Math.sin(camera.pitch) * distance;
  const sinB = Math.sin(camera.bearing), cosB = Math.cos(camera.bearing);
  const x = -sinB * back, y = cosB * back;
  const targetZ = targetElevation * space.ppm;
  const near = Math.max(1, distance * 0.01);
  // Clearance includes the entire near plane, not just the eye's single point.
  const radius = near * (1 + Math.tan(camera.fov / 2) * Math.max(1, viewport.width / viewport.height));
  let floor = targetZ;
  for (const dx of [-radius, 0, radius]) for (const dy of [-radius, 0, radius]) {
    const [lng, lat] = space.toLngLat(x + dx, y + dy);
    const h = collisionSample(wrapLongitude(lng), lat);
    if (h !== null && Number.isFinite(h)) { floor = Math.max(floor, h * space.ppm); }
  }
  const z = Math.max(targetZ + Math.cos(camera.pitch) * distance, floor + Math.max(5 * space.ppm, radius * 2));
  const pitch = Math.atan2(back, z - targetZ);
  const { state, eye, target, up } = frame;
  const { projectionMatrix, viewMatrix, vpMatrix, inverseVPMatrix, terrainElevationRange } = state;
  const actualDistance = Math.hypot(back, z - targetZ);
  terrainElevationRange[0] = Math.min(0, targetElevation, elevationRange[0]);
  terrainElevationRange[1] = Math.max(0, targetElevation, elevationRange[1]);
  // An orbit distance only describes the nearby slope, not the valley below it.
  // Bound forward depth by the actual world's AABB. When every ray points down,
  // the top ray's intersection with the lowest terrain plane is a tighter bound.
  const forward = [sinB * Math.sin(pitch), -cosB * Math.sin(pitch), -Math.cos(pitch)];
  // 经度方向使用距中心最近的世界副本，面向日期线时远平面仍需覆盖另一侧。
  const worldFar = Math.abs(forward[0]) * space.world / 2 - forward[0] * x
    + forward[1] * ((forward[1] >= 0 ? space.world : 0) - space.center[1] - y)
    + forward[2] * (terrainElevationRange[0] * space.ppm - z);
  const topRayDown = Math.cos(pitch + camera.fov / 2);
  const groundFar = topRayDown > 0
    ? (z - terrainElevationRange[0] * space.ppm) * Math.cos(camera.fov / 2) / topRayDown
    : Infinity;
  const far = Math.max(actualDistance * 2, Math.min(worldFar, groundFar)) * 1.05;
  mat4.perspectiveReversedZ(projectionMatrix, camera.fov, viewport.width / viewport.height, near, far);
  projectionMatrix[0] = -projectionMatrix[0];
  eye[0] = x; eye[1] = y; eye[2] = z;
  target[2] = targetZ;
  up[0] = sinB * Math.cos(pitch); up[1] = -cosB * Math.cos(pitch); up[2] = Math.sin(pitch);
  mat4.lookAt(viewMatrix, eye, target, up);
  mat4.multiply(vpMatrix, projectionMatrix, viewMatrix);
  mat4.invert(inverseVPMatrix, vpMatrix);
  // 控制器复用 center。按分量复制，并发布与最终地形相机一致的裁剪面。
  state.center[0] = camera.center[0]; state.center[1] = camera.center[1];
  state.bearing = camera.bearing; state.pitch = pitch; state.roll = camera.roll;
  state.zoom = camera.zoom; state.fov = camera.fov; state.targetElevation = targetElevation;
  state.nearPlane = near; state.farPlane = far;

  const mercatorPerPixel = EARTH_CIRCUMFERENCE / space.world;
  state.altitude = z / space.ppm;
  state.position[0] = (space.center[0] + x - space.world / 2) * mercatorPerPixel;
  state.position[1] = (space.world / 2 - space.center[1] - y) * mercatorPerPixel;
  state.position[2] = state.altitude;
  return state;
}

/**
 * 投影到距相机最近的世界副本，采样器始终接收规范经度。
 * @param camera 当前地形相机
 * @param width 视口宽度，CSS 像素
 * @param height 视口高度，CSS 像素
 * @param point 经纬度，度
 * @param sample 地形采样函数，米
 * @returns 屏幕 CSS 像素
 * @example projectTerrainPoint(camera, 1200, 800, [-179.9, 40], sample);
 * @stability internal
 */
export function projectTerrainPoint(camera: CameraState, width: number, height: number, point: [number, number], sample: TerrainSampler): [number, number] {
  const space = terrainPixelSpace(camera);
  const dx = wrapLongitude(point[0] - camera.center[0]) / 360 * space.world;
  const dy = space.toPixel(...point)[1] - space.center[1];
  const xyz = [dx, dy, (sample(wrapLongitude(point[0]), point[1]) ?? 0) * space.ppm];
  const m = camera.vpMatrix;
  const clip = [0, 1, 3].map(i => m[i] * xyz[0] + m[4 + i] * xyz[1] + m[8 + i] * xyz[2] + m[12 + i]);
  return [(clip[0] / clip[2] + 1) * width / 2, (1 - clip[1] / clip[2]) * height / 2];
}

/**
 * 在有限视锥内寻找沿屏幕射线的第一个地形交点。
 * @param camera 当前地形相机
 * @param width 视口宽度，CSS 像素
 * @param height 视口高度，CSS 像素
 * @param point 屏幕坐标，CSS 像素
 * @param sample 地形高程查询，米
 * @returns 相对当前世界副本连续的经纬度，无交点返回 null
 * @example unprojectTerrainPoint(camera, 1200, 800, [600, 400], sample)
 * @stability internal
 */
export function unprojectTerrainPoint(camera: CameraState, width: number, height: number, point: [number, number], sample: TerrainSampler): [number, number] | null {
  const nx = point[0] / width * 2 - 1, ny = 1 - point[1] / height * 2;
  const view = camera.viewMatrix, projection = camera.projectionMatrix;
  const near = projection[14] / (projection[10] + 1), far = projection[14] / projection[10];
  // Derive a ray from the orthonormal view basis. Inverting a VP with an enormous
  // far/near ratio loses the foreground precision needed by cursor-anchored zoom.
  const eye = [0, 1, 2].map(i => -(view[i * 4] * view[12] + view[i * 4 + 1] * view[13] + view[i * 4 + 2] * view[14]));
  const direction = [0, 1, 2].map(i => view[i * 4] * nx / projection[0] + view[i * 4 + 1] * ny / projection[5] - view[i * 4 + 2]);
  const a = eye.map((v, i) => v + direction[i] * near);
  if (![...a, far].every(Number.isFinite) || far <= near) { return null; }
  const space = terrainPixelSpace(camera);
  const delta = direction.map(v => v * (far - near));
  const at = (t: number) => a.map((v, i) => v + delta[i] * t);
  const heightAbove = (t: number) => {
    const p = at(t);
    const [lng, lat] = space.toLngLat(p[0], p[1]);
    return p[2] - (sample(wrapLongitude(lng), lat) ?? 0) * space.ppm;
  };
  let previous = 0;
  // Scale the logarithmic steps to the near plane, so extending far never skips
  // nearby ridges. Refine the first crossing by bisection.
  const range = (far - near) / near;
  for (let i = 1; i <= 96; i++) {
    const t = Math.expm1(i / 96 * Math.log1p(range)) / range;
    if (heightAbove(t) <= 0) {
      let lo = previous, hi = t;
      for (let j = 0; j < 28; j++) {
        const mid = (lo + hi) / 2;
        if (heightAbove(mid) > 0) { lo = mid; } else { hi = mid; }
      }
      const hit = at((lo + hi) / 2);
      return space.toLngLat(hit[0], hit[1]);
    }
    previous = t;
  }
  return null;
}
