// ============================================================
// camera-3d/Camera3D.ts — ECEF 四向量相机（Cesium 兼容）
// 职责：Camera3D 接口、ECEF position/direction/up/right 四向量、
//       旋转/极地穿越/缩放原语、CameraController 接口实现。
// 对标：Cesium Camera.js — rotate / rotateVertical / rotateHorizontal
// ============================================================

import type { CameraAnimation, CameraConstraints, CameraController } from '../../runtime/src/camera-controller.ts';
import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import type { BBox2D } from '../../core/src/types/math-types.ts';
import type { Vec3d } from '../../core/src/geo/ellipsoid.ts';
import { geodeticToECEF, ecefToGeodetic, surfaceNormal, WGS84_A } from '../../core/src/geo/ellipsoid.ts';
import * as mat4 from '../../core/src/math/mat4.ts';
import { clampLatitude, computeGlobeClipPlanes, groundResolution, intersectWGS84Segment } from '../../core/src/geo/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

// ─── 常量 ────────────────────────────────────────────────────

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI / 2;

/** 首帧收到真实视口前的默认 CSS 高度（像素），用于无视口时的 zoom ↔ altitude 换算 */
const DEFAULT_VIEWPORT_HEIGHT = 800;
/** 用于 zoom 换算的最小有效视线距离（米），避免 0 或负高度导致 log2 发散 */
const MIN_ZOOM_DISTANCE_M = 1e-3;

/** 默认 zoom 范围 */
const DEFAULT_MIN_ZOOM = 0;
const DEFAULT_MAX_ZOOM = 22;
/** 默认 FOV（弧度） */
const DEFAULT_FOV = Math.PI / 4;

/** 极点检测 epsilon（≈cos(2.5°)） */
const EPSILON2 = 1e-2;
/** 角度 clamp 安全边距 */
const EPSILON4 = 1e-4;

/** 动画默认时长 */
const DEFAULT_ANIM_MS = 1500;
/** 小于此量级的法向叉积已接近浮点误差，地表距离不足微米。 */
const ARC_EPSILON = 32 * Number.EPSILON;

/** 惯性阈值 */
const INERTIA_EPS = 1e-5;

// ─── Float64 向量工具 ────────────────────────────────────────

function v3Set(out: Float64Array, x: number, y: number, z: number): void {
    out[0] = x; out[1] = y; out[2] = z;
}

function v3Copy(out: Float64Array, a: Float64Array): void {
    out[0] = a[0]; out[1] = a[1]; out[2] = a[2];
}

function v3Dot(a: Float64Array, b: Float64Array): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function v3Cross(out: Float64Array, a: Float64Array, b: Float64Array): void {
    const ax = a[0], ay = a[1], az = a[2];
    const bx = b[0], by = b[1], bz = b[2];
    out[0] = ay * bz - az * by;
    out[1] = az * bx - ax * bz;
    out[2] = ax * by - ay * bx;
}

function v3Length(a: Float64Array): number {
    return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
}

function v3Normalize(out: Float64Array, a: Float64Array): void {
    const len = v3Length(a);
    if (len < 1e-15) { out[0] = 0; out[1] = 0; out[2] = 1; return; }
    const inv = 1 / len;
    out[0] = a[0] * inv; out[1] = a[1] * inv; out[2] = a[2] * inv;
}

function v3Sub(out: Float64Array, a: Float64Array, b: Float64Array): void {
    out[0] = a[0] - b[0]; out[1] = a[1] - b[1]; out[2] = a[2] - b[2];
}

function v3Add(out: Float64Array, a: Float64Array, b: Float64Array): void {
    out[0] = a[0] + b[0]; out[1] = a[1] + b[1]; out[2] = a[2] + b[2];
}

function v3Scale(out: Float64Array, a: Float64Array, s: number): void {
    out[0] = a[0] * s; out[1] = a[1] * s; out[2] = a[2] * s;
}

function v3ScaleAndAdd(out: Float64Array, a: Float64Array, b: Float64Array, s: number): void {
    out[0] = a[0] + b[0] * s; out[1] = a[1] + b[1] * s; out[2] = a[2] + b[2] * s;
}

function v3Negate(out: Float64Array, a: Float64Array): void {
    out[0] = -a[0]; out[1] = -a[1]; out[2] = -a[2];
}

function v3EqualsEpsilon(a: Float64Array, b: Float64Array, eps: number): boolean {
    return Math.abs(a[0] - b[0]) <= eps &&
           Math.abs(a[1] - b[1]) <= eps &&
           Math.abs(a[2] - b[2]) <= eps;
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

function acosClamped(v: number): number {
    return Math.acos(clamp(v, -1, 1));
}

// ─── Float64 四元数 → 3×3 旋转（对标 Cesium Quaternion→Matrix3）───

/** 四元数 [x,y,z,w] from axis-angle */
function quatFromAxisAngle(out: Float64Array, axis: Float64Array, angle: number): void {
    const half = angle * 0.5;
    const s = Math.sin(half);
    out[0] = axis[0] * s;
    out[1] = axis[1] * s;
    out[2] = axis[2] * s;
    out[3] = Math.cos(half);
}

/** 3×3 rotation matrix from quaternion (column-major: m[col*3+row]) */
function mat3FromQuat(out: Float64Array, q: Float64Array): void {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    // column 0
    out[0] = 1 - yy - zz; out[1] = xy + wz;     out[2] = xz - wy;
    // column 1
    out[3] = xy - wz;     out[4] = 1 - xx - zz; out[5] = yz + wx;
    // column 2
    out[6] = xz + wy;     out[7] = yz - wx;     out[8] = 1 - xx - yy;
}

/** mat3 × vec3 (column-major) */
function mat3MulVec(out: Float64Array, m: Float64Array, v: Float64Array): void {
    const x = v[0], y = v[1], z = v[2];
    out[0] = m[0] * x + m[3] * y + m[6] * z;
    out[1] = m[1] * x + m[4] * y + m[7] * z;
    out[2] = m[2] * x + m[5] * y + m[8] * z;
}

// ─── Float64 4×4 矩阵工具（transform 切换用）────────────────

/** 4x4 列主序矩阵 × 点（齐次 w=1） */
function m4MulPoint(out: Float64Array, m: Float64Array, p: Float64Array): void {
    const x = p[0], y = p[1], z = p[2];
    out[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
}

/** 4x4 列主序矩阵 × 向量（齐次 w=0，忽略平移列） */
function m4MulVec(out: Float64Array, m: Float64Array, v: Float64Array): void {
    const x = v[0], y = v[1], z = v[2];
    out[0] = m[0] * x + m[4] * y + m[8] * z;
    out[1] = m[1] * x + m[5] * y + m[9] * z;
    out[2] = m[2] * x + m[6] * y + m[10] * z;
}

/**
 * Float64 4x4 矩阵求逆（仿射变换特化：旋转部分转置 + 平移部分重算）。
 * 前提：m 的 3×3 左上为正交矩阵（ENU 变换满足此条件）。
 */
function m4InvertAffine(out: Float64Array, m: Float64Array): void {
    // 旋转部分转置（行列互换）
    out[0] = m[0]; out[1] = m[4]; out[2] = m[8];  out[3] = 0;
    out[4] = m[1]; out[5] = m[5]; out[6] = m[9];  out[7] = 0;
    out[8] = m[2]; out[9] = m[6]; out[10] = m[10]; out[11] = 0;
    // 平移部分：-R^T * t
    const tx = m[12], ty = m[13], tz = m[14];
    out[12] = -(out[0] * tx + out[4] * ty + out[8] * tz);
    out[13] = -(out[1] * tx + out[5] * ty + out[9] * tz);
    out[14] = -(out[2] * tx + out[6] * ty + out[10] * tz);
    out[15] = 1;
}

/**
 * 在 ECEF 点 center 处构建 East-North-Up → Fixed 变换矩阵（4x4 列主序 Float64）。
 * 对标 Cesium Transforms.eastNorthUpToFixedFrame。
 *
 * @param out - 输出 Float64Array(16)，列主序 4x4
 * @param center - ECEF 坐标 Float64Array(3)
 *
 * @remarks
 * 极点退化处理：当 center 的 XY 分量接近零（= 极点），
 * 回退到固定 east=[sign,0,0] / north=[0,sign,0] / up=[0,0,sign]，
 * 对标 Cesium Transforms.js:181-211。
 */
export function eastNorthUpToFixedFrame(out: Float64Array, center: Float64Array): void {
    const cx = center[0], cy = center[1], cz = center[2];

    // 极点退化检测
    const xyLen = Math.sqrt(cx * cx + cy * cy);
    let ex: number, ey: number, ez: number;
    let nx: number, ny: number, nz: number;
    let ux: number, uy: number, uz: number;

    if (xyLen < 1e-14) {
        // 在极点：up = [0,0,sign(z)], east = [sign(z),0,0]
        const sign = cz >= 0 ? 1 : -1;
        ex = sign; ey = 0; ez = 0;
        nx = 0; ny = sign; nz = 0;
        ux = 0; uy = 0; uz = sign;
    } else {
        // up = normalize(center)（球面法线近似）
        const len = Math.sqrt(cx * cx + cy * cy + cz * cz);
        const invLen = 1 / len;
        ux = cx * invLen; uy = cy * invLen; uz = cz * invLen;

        // east = normalize(cross([0,0,1], up)) = normalize([-cy, cx, 0])
        const invXY = 1 / xyLen;
        ex = -cy * invXY; ey = cx * invXY; ez = 0;

        // north = cross(up, east)
        nx = uy * ez - uz * ey;
        ny = uz * ex - ux * ez;
        nz = ux * ey - uy * ex;
    }

    // 列主序：col0=east, col1=north, col2=up, col3=center
    out[0] = ex;  out[1] = ey;  out[2] = ez;  out[3] = 0;
    out[4] = nx;  out[5] = ny;  out[6] = nz;  out[7] = 0;
    out[8] = ux;  out[9] = uy;  out[10] = uz; out[11] = 0;
    out[12] = cx; out[13] = cy; out[14] = cz; out[15] = 1;
}

// ─── 预分配暂存 ─────────────────────────────────────────────

const _quat = new Float64Array(4);
const _mat3 = new Float64Array(9);
const _tmpA = new Float64Array(3);
const _tmpB = new Float64Array(3);
const _tmpC = new Float64Array(3);
const _tmpD = new Float64Array(3);
const _geodetic = new Float64Array(3) as Vec3d;
const _targetECEF = new Float64Array(3) as Vec3d;
const _normalUp = new Float64Array(3) as Vec3d;

// Float32 缓冲（CameraState 输出）
const _viewMat = mat4.create();
const _projMat = mat4.create();
/** Shared [near, far, horizon] scratch in metres; consumed synchronously. */
const _clipDistances = new Float64Array(3);
const _vpMat = mat4.create();
const _invVPMat = mat4.create();
const _posF32 = new Float32Array(3);
const _eyeF32 = new Float32Array(3);
const _centerF32 = new Float32Array(3);
const _upF32 = new Float32Array(3);
/** 复用中心地表交点与连续缩放结果，避免帧循环与 getZoom() 热路径分配。 */
const _surfaceZoomResult = { centerLon: 0, centerLat: 0, zoom: 0 };

// ─── zoom ↔ altitude 换算 ───────────────────────────────────

/**
 * 将 Web Mercator 连续缩放级别换算为等效 3D 球面俯视相机高度（米）。
 *
 * 与 `src/view-transfer.ts`、`src/search-navigation.ts` 和 2D/2.5D 共用同一套
 * `groundResolution(clampLatitude(latDeg), zoom) * focalLength(viewportHeight, fovRad)` 尺度契约，
 * 保证 2D / 2.5D / 3D 切换与状态栏 `zoom` 读数完全一致。
 *
 * @param zoom - 连续缩放级别（通常在 `[0, 22]`）
 * @param latDeg - 目标纬度（度），自动裁剪至 Web Mercator 有效范围 `±85.0511°`
 * @param viewportHeight - 视口 CSS 高度（像素），缺省或非正时回退至 `800`
 * @param fovRad - 垂直视场角（弧度），缺省或越界时回退至 `π/4`
 * @returns 等效相机海拔（米）
 * @throws {GeoForgeError} 当 `zoom` 非有限数时抛出 `INVALID_PROJECTION`
 * @stability experimental
 * @example altitudeFromZoom(15, 39.9093, 800, Math.PI / 4)
 */
export function altitudeFromZoom(
    zoom: number,
    latDeg = 0,
    viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
    fovRad = DEFAULT_FOV,
): number {
    if (!Number.isFinite(zoom)) {
        throw new GeoForgeError(
            GeoForgeErrorCode.INVALID_PROJECTION,
            'Camera zoom must be a finite number.',
            { zoom },
        );
    }
    const safeLat = Number.isFinite(latDeg) ? clampLatitude(latDeg) : 0;
    const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0
        ? viewportHeight
        : DEFAULT_VIEWPORT_HEIGHT;
    const safeFov = Number.isFinite(fovRad) && fovRad > 0 && fovRad < Math.PI
        ? fovRad
        : DEFAULT_FOV;
    const focal = safeHeight / (2 * Math.tan(safeFov * 0.5));
    return groundResolution(safeLat, zoom) * focal;
}

/**
 * 将 3D 相机至地表目标的距离（米）换算为连续 Web Mercator 缩放级别。
 *
 * @param distanceMeters - 相机至屏幕中心地表交点的斜距（或朝天时退化为相机海拔），单位米
 * @param latDeg - 屏幕中心地表纬度（度），自动裁剪至 Web Mercator 有效范围 `±85.0511°`
 * @param viewportHeight - 视口 CSS 高度（像素），缺省或非正时回退至 `800`
 * @param fovRad - 垂直视场角（弧度），缺省或越界时回退至 `π/4`
 * @param minZoom - 最小缩放级别下限，默认 `0`
 * @param maxZoom - 最大缩放级别上限，默认 `22`
 * @returns 钳制在 `[minZoom, maxZoom]` 内的连续缩放级别
 * @stability experimental
 * @example zoomFromAltitude(20_000_000, 39.9093, 800, Math.PI / 4)
 */
export function zoomFromAltitude(
    distanceMeters: number,
    latDeg = 0,
    viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
    fovRad = DEFAULT_FOV,
    minZoom = DEFAULT_MIN_ZOOM,
    maxZoom = DEFAULT_MAX_ZOOM,
): number {
    const safeDist = Number.isFinite(distanceMeters)
        ? Math.max(MIN_ZOOM_DISTANCE_M, distanceMeters)
        : MIN_ZOOM_DISTANCE_M;
    const safeLat = Number.isFinite(latDeg) ? clampLatitude(latDeg) : 0;
    const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0
        ? viewportHeight
        : DEFAULT_VIEWPORT_HEIGHT;
    const safeFov = Number.isFinite(fovRad) && fovRad > 0 && fovRad < Math.PI
        ? fovRad
        : DEFAULT_FOV;
    const focal = safeHeight / (2 * Math.tan(safeFov * 0.5));
    const resolution = safeDist / focal;
    const baseResolution = groundResolution(safeLat, 0);
    return clamp(Math.log2(baseResolution / resolution), minZoom, maxZoom);
}

// ─── smoothstep 缓动 ────────────────────────────────────────

function smoothstep(t: number): number {
    const x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * clamp(t, 0, 1);
}

/**
 * 在大地坐标的东、北基中测量大圆切向方位。极点使用传入经度定义的东向。
 * @param tangent 大圆的单位前进方向。
 * @param lon 大地经度（弧度）。
 * @param lat 大地纬度（弧度）。
 * @returns 正北为零、顺时针为正的航向（弧度）。
 * @example arcCourse(new Float64Array([0, 1, 0]), 0, 0)
 */
function arcCourse(tangent: Float64Array, lon: number, lat: number): number {
    const east = tangent[1] * Math.cos(lon) - tangent[0] * Math.sin(lon);
    const north = tangent[2] * Math.cos(lat)
        - (tangent[0] * Math.cos(lon) + tangent[1] * Math.sin(lon)) * Math.sin(lat);
    return Math.atan2(east, north);
}

// ─── 动画句柄 ───────────────────────────────────────────────

function makeId(): string {
    try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID(); } catch { /* */ }
    return `c3d-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

type AnimHandle = CameraAnimation & { _st: 'running' | 'finished' | 'cancelled'; _res?: () => void };

function mkHandle(id: string, onCancel: () => void): AnimHandle {
    let done = false;
    let res: (() => void) | undefined;
    const finished = new Promise<void>(r => { res = r; });
    const h: AnimHandle = {
        id, _st: 'running',
        get state() { return h._st; },
        cancel() {
            if (h._st !== 'running') return;
            h._st = 'cancelled';
            try { onCancel(); } catch { /* */ }
            if (!done && res) { done = true; res(); }
        },
        finished,
    };
    h._res = () => { if (!done && res) { done = true; res(); } };
    return h;
}

function finishHandle(h: AnimHandle): void {
    if (h._st !== 'running') return;
    h._st = 'finished';
    h._res?.();
}

// ─── Camera3D 接口 ──────────────────────────────────────────

export interface Camera3DOptions {
    readonly position?: { lon: number; lat: number; alt: number };
    readonly bearing?: number;
    readonly pitch?: number;
    readonly fov?: number;
    readonly minimumZoomDistance?: number;
    readonly maximumZoomDistance?: number;
    /**
     * 是否启用椭球碰撞检测（默认 true）。
     * 启用时所有改变 position 的原语（zoomIn / moveAlongDirection /
     * setPositionDirectionUp）都会做 ray-ellipsoid 求交拒入，
     * 保证相机不会穿透 (R + minimumZoomDistance) 的安全椭球。
     * 关闭时允许相机进入地球内部（地下视角，对标 Cesium
     * ScreenSpaceCameraController.enableCollisionDetection=false）。
     */
    readonly enableCollisionDetection?: boolean;
}

export interface Camera3D extends CameraController {
    readonly type: '3d';
    setPosition(lon: number, lat: number, alt: number): void;
    /**
     * 根据当前实时 ECEF 位置与视线方向计算连续 Web Mercator 缩放级别。
     * 即使在调用 setPosition / zoomIn 后、下一帧 update() 运行前，仍返回即时一致的结果。
     *
     * @param viewportHeight - 可选视口 CSS 高度（像素），缺省时使用最近一次有效视口高度
     * @returns 钳制在当前缩放约束范围内的连续缩放级别
     * @stability experimental
     * @example camera.getZoom(800)
     */
    getZoom(viewportHeight?: number): number;
    getPosition(): { lon: number; lat: number; alt: number };
    setHeadingPitchRoll(heading: number, pitch: number, roll: number): void;
    lookAt(target: [number, number, number], offset?: { heading?: number; bearing?: number; pitch?: number; range?: number }): void;
    readonly terrainCollisionEnabled: boolean;
    setTerrainCollisionEnabled(enabled: boolean): void;
    setMinAltitudeAboveTerrain(meters: number): void;
    queryTerrainHeight(lon: number, lat: number): Promise<number>;

    /**
     * 椭球碰撞检测开关。
     * 对标 Cesium ScreenSpaceCameraController.enableCollisionDetection。
     * 启用时（默认）相机不能穿透 (R + minimumZoomDistance) 椭球；
     * 关闭时允许相机进入地球内部（地下视角）。
     */
    readonly ellipsoidCollisionEnabled: boolean;
    setEllipsoidCollisionEnabled(enabled: boolean): void;

    /** 当前 minimumZoomDistance（米）——硬性配置下界 */
    readonly minimumZoomDistance: number;
    /** 当前 maximumZoomDistance（米） */
    readonly maximumZoomDistance: number;
    /**
     * 当前有效的最小高度（米）= max(minimumZoomDistance, minTerrainAlt)。
     * 仅由位置配置和显式地表净空约束决定，切换影像源或几何层级不改变此值。
     * globe-interaction.handleZoom 应使用这个值作为 minHeight，而不是裸 minimumZoomDistance。
     */
    readonly effectiveMinAltitude: number;
    flyToPosition(options: { lon: number; lat: number; alt: number; heading?: number; bearing?: number; pitch?: number; duration?: number }): CameraAnimation;

    getOrientation(): { bearing: number; pitch: number; roll: number };
    setOrientation(bearing: number, pitch: number, roll: number): void;

    // ━━ ECEF 访问（供 globe-interaction 使用）━━
    getPositionECEF(): Float64Array;
    getDirection(): Float64Array;
    getUp(): Float64Array;
    getRight(): Float64Array;
    getConstrainedAxis(): Float64Array | null;

    /**
     * 替换 constrainedAxis。传 null 则移除约束。
     * 对标 Cesium Camera.constrainedAxis setter。
     */
    setConstrainedAxis(axis: Float64Array | null): void;

    rotate(axis: Float64Array, angle: number): void;
    rotateRight(angle: number): void;
    rotateUp(angle: number): void;
    look(axis: Float64Array, angle: number): void;
    zoomIn(amount: number): void;
    moveAlongDirection(direction: Float64Array, distance: number): void;

    /**
     * 直接设置相机的 position/direction/up（ECEF 世界空间）。
     * 对标 Cesium handleZoom sub-path B 中直接写入 camera.position / camera.direction / camera.up。
     * 内部自动重正交化 right/up（Gram-Schmidt）并 clamp altitude。
     *
     * @param pos - 新的 ECEF 位置 (Float64Array[3])
     * @param dir - 新的视线方向（无需归一化，内部归一化）
     * @param up - 新的上方向参考（无需归一化，内部通过 cross 重正交化）
     */
    setPositionDirectionUp(pos: Float64Array, dir: Float64Array, up: Float64Array): void;

    /**
     * 将 position/direction/up 从世界空间转换到 transform 定义的局部空间。
     * 对标 Cesium Camera._setTransform：保存世界坐标快照，乘以逆变换写入局部坐标。
     * 调用后 getPositionECEF/getDirection/getUp 返回的是局部空间向量。
     * 必须与 restoreTransform 配对使用。
     */
    setTransform(transform: Float64Array): void;

    /**
     * 将 position/direction/up 从局部空间转换回世界空间。
     * 与 setTransform 配对调用。
     */
    restoreTransform(): void;
}

// ─── 工厂 ───────────────────────────────────────────────────

export function createCamera3D(opts: Camera3DOptions): Camera3D {
    // ─── 内部状态 ─────────────────────────────────────
    const _position = new Float64Array(3);
    const _direction = new Float64Array(3);
    const _up = new Float64Array(3);
    const _right = new Float64Array(3);
    let _constrainedAxis: Float64Array | null = new Float64Array([0, 0, 1]); // Z = north pole
    /** 备用轴（当 _constrainedAxis 为 null 时用于 bearing 计算等非轨道操作） */
    const _defaultAxis = new Float64Array([0, 0, 1]);

    // transform 切换状态（对标 Cesium Camera._setTransform）
    const _currentTransform = new Float64Array(16);
    const _invTransform = new Float64Array(16);
    let _hasTransform = false;

    const _fov = opts.fov ?? DEFAULT_FOV;
    // 默认值对标 Cesium ScreenSpaceCameraController：
    //   Cesium: minimumZoomDistance = 1.0, maximumZoomDistance = +Infinity
    // 这里取 0.1m 让用户能近距离贴近地面（街景级别）。
    // ⚠ 不要设置成 100 这种"高空"值——会出现"放大到一定程度卡住 + 近平面把地面裁掉"的现象。
    const _minZoomDist = opts.minimumZoomDistance ?? 0.1;
    const _maxZoomDist = opts.maximumZoomDistance ?? Number.POSITIVE_INFINITY;

    let _terrainCollision = false;
    // 未收到地表净空约束时以显式 minimumZoomDistance 为准，避免隐含 10 米下限。
    let _minTerrainAlt = 0;

    // 椭球碰撞检测开关（对标 Cesium SSCC.enableCollisionDetection）
    let _ellipsoidCollision = opts.enableCollisionDetection ?? true;

    // 约束
    let _constraints: CameraConstraints = {
        minZoom: DEFAULT_MIN_ZOOM,
        maxZoom: DEFAULT_MAX_ZOOM,
        minPitch: -HALF_PI,
        maxPitch: HALF_PI,
    };

    /** 轨迹两端的大地坐标与相对局部切面的姿态。 */
    type FlightPose = {
        /** 经度（弧度）。 */
        lon: number;
        /** 纬度（弧度）。 */
        lat: number;
        /** 椭球高度（米）。 */
        alt: number;
        /** 局部方位（弧度）。 */
        bearing: number;
        /** 相对地平线的俯仰（弧度）。 */
        pitch: number;
        /** 绕视线的滚转（弧度）。 */
        roll: number;
    };

    /** 每次飞行只计算一次大圆基底，每帧采样不再创建目标相机或临时数组。 */
    type FlyAnim = {
        /** 起飞时刻，performance.now 毫秒。 */
        startMs: number;
        /** 时长（毫秒），0 表示立即到达。 */
        durationMs: number;
        /** 已读取的当前位姿。 */
        from: FlightPose;
        /** 完整的目标位姿。 */
        to: FlightPose;
        /** 起点的单位大地法向。 */
        normal: Float64Array;
        /** 确定大圆正方向的起点单位切向。 */
        tangent: Float64Array;
        /** 两地间短弧的圆心角（弧度）。 */
        angle: number;
        /** 中点相对线性高度的增量（米）。 */
        rise: number;
        /** 起始视线相对大圆前进方向的方位差（弧度）。 */
        offset: number;
        /** 沿轨迹应额外旋转的最短角（弧度）。 */
        turn: number;
        /** 时间进度映射到大圆弧长比例。 */
        easing: (t: number) => number;
        /** 完成或取消后结算一次的句柄。 */
        handle: AnimHandle;
    };
    let _anim: FlyAnim | null = null;

    // 事件回调
    const _onMoveStart: Set<() => void> = new Set();
    const _onMove: Set<(s: CameraState) => void> = new Set();
    const _onMoveEnd: Set<() => void> = new Set();
    let _moving = false;

    // 惯性（简化：3D 交互由 globe-interaction 驱动，惯性在那里处理）
    let _inertiaEnabled = true;

    // nadir 时 direction 的水平投影退化为零，bearing 无法从向量唯一恢复。
    // 保留最后一次有效值，避免 atan2(浮点噪声, 浮点噪声) 产生随机方位角。
    let _lastValidBearing = opts.bearing ?? 0;

    // 最新视口 CSS 高度（用于在 setZoom / jumpTo / flyTo 时维持与上一帧一致的焦距换算）
    let _viewportHeight = DEFAULT_VIEWPORT_HEIGHT;

    // 最新 CameraState 缓存
    let _cachedState: CameraState;

    // ─── 初始化 ───────────────────────────────────────

    function _initFromGeodetic(lonDeg: number, latDeg: number, alt: number, bearing: number, pitch: number): void {
        const lonR = lonDeg * DEG2RAD;
        const latR = latDeg * DEG2RAD;
        const safeAlt = clamp(alt, _minZoomDist, _maxZoomDist);

        // 相机 ECEF 位置
        geodeticToECEF(_position as Vec3d, lonR, latR, safeAlt);

        // 地表正下方
        geodeticToECEF(_targetECEF, lonR, latR, 0);

        // 地表法线（局部 up）
        surfaceNormal(_normalUp, lonR, latR);

        // direction = normalize(target - position)（即向下看向地表）
        v3Sub(_direction, _targetECEF, _position);
        v3Normalize(_direction, _direction);

        // 构建正交基：直接从经度计算 east 方向，
        // 避免 cross(direction, normalUp) 在 nadir（direction ≈ -normalUp）时退化为零向量。
        // east = (-sin(lon), cos(lon), 0)——赤道平面上始终垂直于径向，长度恒为 1。
        _right[0] = -Math.sin(lonR);
        _right[1] = Math.cos(lonR);
        _right[2] = 0;
        // up = cross(right, direction)：nadir 时等价于 north 方向
        v3Cross(_up, _right, _direction);
        v3Normalize(_up, _up);

        // 应用 pitch: 绕 right 旋转。pitch < 0 表示俯视（默认状态下 direction 已经是正下方）
        // Cesium 约定：pitch=0 对应水平看，pitch=-π/2 对应正下方看
        // 我们的初始 direction 指向地心（≈-π/2 pitch），需要先调整到水平，再加 pitch
        // 但 globe-3d.ts 传入 pitch=-45°*DEG2RAD 表示"45度俯视"
        // 所以：从正下方开始，rotateUp(π/2 + pitch) 把视线提升到水平+pitch
        if (Math.abs(pitch + HALF_PI) > 0.001) {
            // 当前是正下方（-π/2），需要旋转到目标 pitch
            const rotateDelta = -(HALF_PI + pitch); // 负号因为从正下方往水平方向旋转
            _look(_right, rotateDelta);
        }

        // 应用 bearing：只旋转姿态，不移动相机位置。
        // heading/bearing 是局部 ENU 中绕地表法线的 look 旋转；
        // _applyRotate 会连 position 一起绕地心旋转，不能用于设置姿态。
        if (Math.abs(bearing) > 0.001) {
            _look(_normalUp, bearing);
        }
        _lastValidBearing = bearing;
    }

    const initPos = opts.position ?? { lon: 0, lat: 0, alt: 1e7 };
    const initBearing = opts.bearing ?? 0;
    const initPitch = opts.pitch ?? -HALF_PI * 0.5; // 默认 -45 度俯视
    _initFromGeodetic(initPos.lon, initPos.lat, initPos.alt, initBearing, initPitch);
    // 构造完成后立即建立真实状态，避免首帧读取到尚未初始化的原点矩阵；
    // 占位视口高度 1 不覆盖默认 800px 焦距，避免首帧前 zoom 读数失真。
    _cachedState = _makeState({ width: 1, height: 1, physicalWidth: 1, physicalHeight: 1, pixelRatio: 1 }, false);

    // ─── 旋转原语（对标 Cesium Camera.rotate）────────

    /**
     * 绕 axis 旋转 angle 弧度。
     * 对标 Cesium Camera.js:2027-2048。
     * 旋转 position、direction、up 三个向量，然后重正交化。
     */
    function _applyRotate(axis: Float64Array, angle: number): void {
        // 四元数 from axis-angle（Cesium 用 -turnAngle）
        quatFromAxisAngle(_quat, axis, -angle);
        mat3FromQuat(_mat3, _quat);

        // 旋转 position
        mat3MulVec(_tmpA, _mat3, _position);
        v3Copy(_position, _tmpA);

        // 旋转 direction
        mat3MulVec(_tmpA, _mat3, _direction);
        v3Copy(_direction, _tmpA);

        // 旋转 up
        mat3MulVec(_tmpA, _mat3, _up);
        v3Copy(_up, _tmpA);

        // Gram-Schmidt 重正交化
        v3Cross(_right, _direction, _up);
        v3Normalize(_right, _right);
        v3Cross(_up, _right, _direction);
        v3Normalize(_up, _up);
    }

    /**
     * 水平旋转。对标 Cesium rotateHorizontal (Camera.js:2162-2168)。
     * 有 constrainedAxis 时绕约束轴旋转（经度方向），否则绕 up 旋转。
     */
    function _rotateRight(angle: number): void {
        if (_constrainedAxis) {
            _applyRotate(_constrainedAxis, -angle);
        } else {
            _applyRotate(_up, -angle);
        }
    }

    /**
     * 垂直旋转（含极地检测）。对标 Cesium rotateVertical (Camera.js:2080-2134)。
     */
    function _rotateUp(angle: number): void {
        const a = -angle; // Cesium: rotateUp 调用 rotateVertical(-angle)

        // 无约束轴或位置在原点 → 绕 right 自由旋转（对标 Cesium rotateVertical outer else）
        if (!_constrainedAxis ||
            v3EqualsEpsilon(_position, new Float64Array(3), EPSILON2)) {
            _applyRotate(_right, a);
            return;
        }

        // 归一化位置
        v3Normalize(_tmpA, _position);

        // 北极检测
        const northParallel = v3EqualsEpsilon(_tmpA, _constrainedAxis, EPSILON2);
        // 南极检测
        v3Negate(_tmpB, _constrainedAxis);
        const southParallel = v3EqualsEpsilon(_tmpA, _tmpB, EPSILON2);

        if (!northParallel && !southParallel) {
            // 非极点：计算到极点的角度并 clamp
            let dot = v3Dot(_tmpA, _constrainedAxis);
            let angleToAxis = acosClamped(dot);
            let clampedAngle = a;

            if (clampedAngle > 0 && clampedAngle > angleToAxis) {
                clampedAngle = angleToAxis - EPSILON4;
            }

            v3Negate(_tmpB, _constrainedAxis);
            dot = v3Dot(_tmpA, _tmpB);
            angleToAxis = acosClamped(dot);
            if (clampedAngle < 0 && -clampedAngle > angleToAxis) {
                clampedAngle = -angleToAxis + EPSILON4;
            }

            // tangent = cross(constrainedAxis, p)
            v3Cross(_tmpC, _constrainedAxis, _tmpA);
            v3Normalize(_tmpC, _tmpC);
            _applyRotate(_tmpC, clampedAngle);
        } else if ((northParallel && a < 0) || (southParallel && a > 0)) {
            // 在极点且旋转方向"离开"极点 → 绕 right 旋转
            _applyRotate(_right, a);
        }
        // 其他情况（在极点但旋转方向"更深入"极点）→ 不旋转
    }

    /**
     * 仅旋转 direction/up/right（不动 position）。对标 Cesium Camera.look。
     */
    function _look(axis: Float64Array, angle: number): void {
        quatFromAxisAngle(_quat, axis, -angle);
        mat3FromQuat(_mat3, _quat);

        mat3MulVec(_tmpA, _mat3, _direction);
        v3Copy(_direction, _tmpA);

        mat3MulVec(_tmpA, _mat3, _up);
        v3Copy(_up, _tmpA);

        v3Cross(_right, _direction, _up);
        v3Normalize(_right, _right);
        v3Cross(_up, _right, _direction);
        v3Normalize(_up, _up);
    }

    /**
     * 从当前 ECEF 姿态读取 GIS 语义的 bearing/pitch/roll。
     *
     * pitch 定义为 direction 与局部地表切平面的夹角：
     *   -π/2 = nadir，0 = horizon，+π/2 = zenith。
     * nadir/zenith 没有唯一 bearing，此时返回最后一次有效 bearing。
     * @returns 由真实向量恢复的弧度姿态，roll 规范化到 [-π, π]。
     * @example const { roll } = _readOrientation();
     */
    function _readOrientation(): { bearing: number; pitch: number; roll: number } {
        ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
        surfaceNormal(_normalUp, _geodetic[0], _geodetic[1]);

        // Geodetic east remains defined at the poles and matches the setter's ENU basis.
        _tmpA[0] = -Math.sin(_geodetic[0]); _tmpA[1] = Math.cos(_geodetic[0]); _tmpA[2] = 0;
        v3Cross(_tmpB, _normalUp, _tmpA); v3Normalize(_tmpB, _tmpB);
        const de = v3Dot(_direction, _tmpA), dn = v3Dot(_direction, _tmpB);
        if (Math.hypot(de, dn) > 1e-10) {
            _lastValidBearing = Math.atan2(de, dn);
        }

        // 正俯视时 asin 在 ±1 附近放大误差，直接使用两个正交分量可保留端点姿态。
        const pitch = Math.atan2(v3Dot(_direction, _normalUp), Math.hypot(de, dn));
        const cosine = Math.cos(_lastValidBearing), sine = Math.sin(_lastValidBearing);
        // Zero-roll right = east*cos(bearing) - north*sin(bearing). At nadir/zenith
        // bearing is retained, making roll unambiguous relative to the last pose.
        for (let i = 0; i < 3; i++) _tmpC[i] = _tmpA[i] * cosine - _tmpB[i] * sine;
        v3Cross(_tmpB, _tmpC, _direction); v3Normalize(_tmpB, _tmpB);
        const roll = Math.atan2(-v3Dot(_up, _tmpC), v3Dot(_up, _tmpB));
        return { bearing: _lastValidBearing, pitch, roll };
    }

    // 世界空间位置写入后沿地表法线校正。滚轮先按可用高度约束步长，
    // 直接移动、倾斜恢复和偏心锚点造成的高度变化仍由这里兜底。

    function _getAlt(): number {
        ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
        return _geodetic[2];
    }

    function _clampAltitude(): void {
        ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
        const alt = _geodetic[2];
        // 插值网格的弦位于椭球内侧，几何误差不能作为正向地表高度。
        const lo = _ellipsoidCollision
            ? Math.max(_minZoomDist, _minTerrainAlt)
            : -Infinity;
        const hi = _maxZoomDist;
        if (alt < lo || alt > hi) {
            const clamped = alt < lo ? lo : hi;
            // 沿地表法线方向调整位置
            surfaceNormal(_normalUp, _geodetic[0], _geodetic[1]);
            const delta = clamped - alt;
            v3ScaleAndAdd(_position, _position, _normalUp, delta);
        }
    }

    // ─── CameraState 构建 ─────────────────────────────

    /**
     * 基于当前实时 ECEF 位置与视线方向计算中心地表交点及连续缩放级别。
     * @param lonDeg 相机当前经度（度）
     * @param latDeg 相机当前纬度（度）
     * @param alt 相机当前椭球海拔（米）
     * @param farZ 有限远裁剪平面距离（米）
     * @param vpHeight 视口 CSS 高度（像素）
     * @returns 复用对象，包含中心地表经纬度与连续 zoom
     */
    function _computeSurfaceZoom(
        lonDeg: number,
        latDeg: number,
        alt: number,
        farZ: number,
        vpHeight: number,
    ): { centerLon: number; centerLat: number; zoom: number } {
        // CameraState.center is the geodetic point under the current view ray,
        // not the camera's own longitude/latitude when the view is oblique.
        // Bound the ray by the same finite far plane used by the projection so
        // sky directions remain a deterministic camera-position fallback.
        let centerLon = lonDeg;
        let centerLat = latDeg;
        let surfaceDistance = alt;
        v3ScaleAndAdd(_tmpA, _position, _direction, farZ);
        if (intersectWGS84Segment(_targetECEF, _position, _tmpA)) {
            ecefToGeodetic(_geodetic, _targetECEF[0], _targetECEF[1], _targetECEF[2]);
            centerLon = _geodetic[0] * RAD2DEG;
            centerLat = _geodetic[1] * RAD2DEG;
            surfaceDistance = Math.hypot(
                _position[0] - _targetECEF[0],
                _position[1] - _targetECEF[1],
                _position[2] - _targetECEF[2],
            );
        }

        // 与 view-transfer / 2D / 2.5D 共用视口焦距与中心地面分辨率，避免高空 zoom 全部归零。
        _surfaceZoomResult.centerLon = centerLon;
        _surfaceZoomResult.centerLat = centerLat;
        _surfaceZoomResult.zoom = zoomFromAltitude(
            surfaceDistance,
            centerLat,
            vpHeight,
            _fov,
            _constraints.minZoom,
            _constraints.maxZoom,
        );
        return _surfaceZoomResult;
    }

    function _makeState(vp: Viewport, useViewportHeight = true): CameraState {
        ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
        const lonDeg = _geodetic[0] * RAD2DEG;
        const latDeg = _geodetic[1] * RAD2DEG;
        const alt = _geodetic[2];

        const { bearing, pitch, roll } = _readOrientation();

        // 构建矩阵（Float32 精度 for GPU）
        const w = Math.max(1, vp.width);
        const h = Math.max(1, vp.height);
        const aspect = w / h;
        if (useViewportHeight && Number.isFinite(vp.height) && vp.height > 0) {
            _viewportHeight = vp.height;
        }

        // Shared finite reversed depth: public camera and Globe use identical clip distances.
        computeGlobeClipPlanes(_clipDistances, alt);
        const nearZ = _clipDistances[0];
        const farZ = _clipDistances[1];

        const surface = _computeSurfaceZoom(lonDeg, latDeg, alt, farZ, _viewportHeight);
        const centerLon = surface.centerLon;
        const centerLat = surface.centerLat;
        const zoom = surface.zoom;

        mat4.perspectiveReversedZ(_projMat, _fov, aspect, nearZ, farZ);

        // RTE view matrix: eye at origin, target = direction（使用实际视线方向，不假设俯视）
        _eyeF32[0] = 0; _eyeF32[1] = 0; _eyeF32[2] = 0;

        // target = direction（lookAt 需要一个目标点，用 direction 作为相对偏移）
        _centerF32[0] = _direction[0];
        _centerF32[1] = _direction[1];
        _centerF32[2] = _direction[2];

        _upF32[0] = _up[0]; _upF32[1] = _up[1]; _upF32[2] = _up[2];

        mat4.lookAt(_viewMat, _eyeF32, _centerF32, _upF32);
        mat4.multiply(_vpMat, _projMat, _viewMat);
        mat4.invert(_invVPMat, _vpMat);

        _posF32[0] = _position[0]; _posF32[1] = _position[1]; _posF32[2] = _position[2];

        return {
            center: [centerLon, centerLat],
            zoom,
            bearing,
            pitch,
            viewMatrix: new Float32Array(_viewMat),
            projectionMatrix: new Float32Array(_projMat),
            nearPlane: nearZ,
            farPlane: farZ,
            vpMatrix: new Float32Array(_vpMat),
            inverseVPMatrix: new Float32Array(_invVPMat),
            position: new Float32Array(_posF32),
            altitude: alt,
            fov: _fov,
            roll,
        };
    }

    // ─── 动画推进 ─────────────────────────────────────

    /**
     * 沿地表大圆采样，对高度独立施加抛物线与实时净空约束。
     * @param flight 当前轨迹及端点姿态。
     * @param s 缓动后的弧长比例，范围 [0, 1]。
     * @returns 无返回值。
     * @example _sampleFlight(flight, 0.5)
     */
    function _sampleFlight(flight: FlyAnim, s: number): void {
        const { from, to, normal, tangent } = flight;
        const theta = s * flight.angle;
        const c = Math.cos(theta), sn = Math.sin(theta);
        // 在同一正交基中旋转大地法向及切向，避免日期线跳变和对跖时除以 sin(π)。
        for (let i = 0; i < 3; i++) {
            _normalUp[i] = c * normal[i] + sn * tangent[i];
            _tmpA[i] = c * tangent[i] - sn * normal[i];
        }
        const endpoint = s === 0 ? from : s === 1 ? to : undefined;
        const lon = endpoint?.lon ?? Math.atan2(_normalUp[1], _normalUp[0]);
        const lat = endpoint?.lat ?? Math.atan2(_normalUp[2], Math.hypot(_normalUp[0], _normalUp[1]));
        const height = endpoint?.alt ?? (lerp(from.alt, to.alt, s) + 4 * s * (1 - s) * flight.rise);
        const floor = _ellipsoidCollision ? Math.max(_minZoomDist, _minTerrainAlt) : -Infinity;
        geodeticToECEF(_position, lon, lat, clamp(height, floor, _maxZoomDist));

        // 大圆切向沿途平行移动，穿越极点时与当地经线一同切换，避免世界朝向翻转。
        const bearing = endpoint?.bearing ?? (arcCourse(_tmpA, lon, lat) + flight.offset + s * flight.turn);
        const pitch = endpoint?.pitch ?? lerp(from.pitch, to.pitch, s);
        const roll = endpoint?.roll ?? lerp(from.roll, to.roll, s);
        _lastValidBearing = Math.atan2(Math.sin(bearing), Math.cos(bearing));

        // 从当地东、北、天重建正交相机。正俯视时右向不能靠视线与法向叉乘获得。
        surfaceNormal(_normalUp, lon, lat);
        v3Set(_tmpA, -Math.sin(lon), Math.cos(lon), 0);
        v3Cross(_tmpB, _normalUp, _tmpA);
        const sinB = Math.sin(bearing), cosB = Math.cos(bearing);
        const sinP = Math.sin(pitch), cosP = Math.cos(pitch);
        const sinR = Math.sin(roll), cosR = Math.cos(roll);
        for (let i = 0; i < 3; i++) {
            const forward = sinB * _tmpA[i] + cosB * _tmpB[i];
            const side = cosB * _tmpA[i] - sinB * _tmpB[i];
            _direction[i] = cosP * forward + sinP * _normalUp[i];
            _up[i] = cosR * (cosP * _normalUp[i] - sinP * forward) - sinR * side;
        }
        v3Cross(_right, _direction, _up);
    }

    /**
     * 推进当前动画，精确覆盖两端，取消或替换后不再写入旧轨迹。
     * @param now 单调时钟（毫秒）。
     * @returns 当前飞行是否仍在运行。
     * @example _tickAnim(performance.now())
     */
    function _tickAnim(now: number): boolean {
        const flight = _anim;
        if (!flight) return false;
        const t = flight.durationMs === 0 ? 1 : clamp((now - flight.startMs) / flight.durationMs, 0, 1);
        let s: number;
        try {
            s = t === 0 || t === 1 ? t : flight.easing(t);
        } catch (cause) {
            flight.handle.cancel();
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Camera flight easing failed.',
                { time: t }, cause instanceof Error ? cause : undefined);
        }
        // 外部缓动回调可能发起新飞行或主动取消当前飞行。
        if (_anim !== flight) return _anim !== null;
        if (!Number.isFinite(s)) {
            flight.handle.cancel();
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Camera flight progress must be finite.', { time: t });
        }
        _sampleFlight(flight, clamp(s, 0, 1));
        if (t < 1) return true;
        _anim = null;
        finishHandle(flight.handle);
        return false;
    }

    /**
     * 基于当前相机建立大圆航线与高度抛物线，在全部输入验证完成后替换旧动画。
     * @param options 目标经纬度（度）、椭球高度（米）、方向（弧度）与时长（毫秒）。
     * @param easing 从时间到弧长的缓动函数。
     * @returns 可等待和取消的动画句柄。
     * @example _startFlight({ lon: 121.47, lat: 31.23, alt: 2000 })
     */
    function _startFlight(options: Parameters<Camera3D['flyToPosition']>[0], easing = smoothstep): CameraAnimation {
        const durationMs = options?.duration ?? DEFAULT_ANIM_MS;
        const bearing = options?.heading ?? options?.bearing ?? 0;
        const pitch = options?.pitch ?? -HALF_PI * 0.5;
        if (!options || ![options.lon, options.lat, options.alt, bearing, pitch, durationMs].every(Number.isFinite)
            || Math.abs(options.lat) > 90 || Math.abs(pitch) > HALF_PI || durationMs < 0 || typeof easing !== 'function') {
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Invalid camera flight destination or duration.',
                { lon: options?.lon, lat: options?.lat, alt: options?.alt, bearing, pitch, durationMs });
        }
        const orientation = _readOrientation();
        ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
        const from: FlightPose = { lon: _geodetic[0], lat: _geodetic[1], alt: _geodetic[2], ...orientation };
        const to: FlightPose = { lon: options.lon * DEG2RAD, lat: options.lat * DEG2RAD,
            alt: clamp(options.alt, _minZoomDist, _maxZoomDist), bearing, pitch, roll: 0 };

        // 用 atan2 计算短弧角，保留接近 0 和 π 时仍可辨识的方位信息。
        const normal = surfaceNormal(new Float64Array(3), from.lon, from.lat);
        const tangent = new Float64Array(3);
        surfaceNormal(_normalUp, to.lon, to.lat);
        v3Cross(_tmpA, normal, _normalUp);
        const sine = v3Length(_tmpA), cosine = v3Dot(normal, _normalUp);
        const angle = sine > ARC_EPSILON ? Math.atan2(sine, cosine) : cosine < 0 ? Math.PI : 0;
        if (sine > ARC_EPSILON) {
            v3Cross(tangent, _tmpA, normal);
            v3Normalize(tangent, tangent);
        } else {
            // 同点不平移，精确对跖时大圆不唯一。二者都选起点当地正东作确定基准。
            v3Set(tangent, -Math.sin(from.lon), Math.cos(from.lon), 0);
        }
        const offset = from.bearing - arcCourse(tangent, from.lon, from.lat);
        for (let i = 0; i < 3; i++) _tmpA[i] = Math.cos(angle) * tangent[i] - Math.sin(angle) * normal[i];
        const delta = to.bearing - arcCourse(_tmpA, to.lon, to.lat) - offset;
        const turn = Math.atan2(Math.sin(delta), Math.cos(delta));

        // 抬升量取大圆弓高 R(1−cos(θ/2))，用半角平方避免短距离相消。
        // 两端到限高的余量限制整个抛物线，避免路径中段被截成平台。
        const sagitta = 2 * WGS84_A * Math.sin(angle / 4) ** 2;
        const headroom = Math.sqrt(Math.max(0, _maxZoomDist - from.alt)) + Math.sqrt(_maxZoomDist - to.alt);
        const rise = Math.min(sagitta, headroom * headroom / 4);
        _anim?.handle.cancel();
        const handle = mkHandle(makeId(), () => { _anim = null; });
        const startMs = performance.now();
        _anim = { startMs, durationMs, from, to, normal, tangent, angle, rise, offset, turn, easing, handle };
        if (durationMs === 0) _tickAnim(startMs);
        return handle;
    }

    // ─── 公共 API（Camera3D + CameraController）──────

    const cam: Camera3D = {
        type: '3d' as const,

        get state() { return _cachedState; },

        // ─── 地理位置 API ────────────────────────────

        setCenter(center: [number, number]) {
            cam.setPosition(center[0], center[1], _getAlt());
        },

        setZoom(zoom: number) {
            if (!Number.isFinite(zoom)) {
                throw new GeoForgeError(
                    GeoForgeErrorCode.INVALID_PROJECTION,
                    'Camera zoom must be a finite number.',
                    { zoom },
                );
            }
            ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
            const lonDeg = _geodetic[0] * RAD2DEG;
            const latDeg = _geodetic[1] * RAD2DEG;
            const clamped = clamp(zoom, _constraints.minZoom, _constraints.maxZoom);
            const alt = altitudeFromZoom(clamped, latDeg, _viewportHeight, _fov);
            cam.setPosition(lonDeg, latDeg, alt);
        },

        setBearing(b: number) {
            const orientation = _readOrientation();
            cam.setHeadingPitchRoll(b, orientation.pitch, orientation.roll);
        },

        setPitch(p: number) {
            const orientation = _readOrientation();
            cam.setHeadingPitchRoll(orientation.bearing, clamp(p, _constraints.minPitch, _constraints.maxPitch), orientation.roll);
        },

        jumpTo(options) {
            if (_anim) { _anim.handle.cancel(); _anim = null; }
            const pos = cam.getPosition();
            const lon = options.center?.[0] ?? pos.lon;
            const lat = options.center?.[1] ?? pos.lat;
            const alt = options.zoom != null
                ? altitudeFromZoom(options.zoom, lat, _viewportHeight, _fov)
                : pos.alt;
            _initFromGeodetic(lon, lat, alt, options.bearing ?? 0, options.pitch ?? -HALF_PI * 0.5);
        },

        flyTo(options) {
            const pos = cam.getPosition();
            const lon = options.center?.[0] ?? pos.lon;
            const lat = options.center?.[1] ?? pos.lat;
            return _startFlight({
                lon,
                lat,
                alt: options.zoom != null
                    ? altitudeFromZoom(options.zoom, lat, _viewportHeight, _fov)
                    : pos.alt,
                bearing: options.bearing,
                pitch: options.pitch,
                duration: options.duration,
            }, options.easing);
        },

        easeTo(options) {
            return cam.flyTo({ ...options, duration: options.duration ?? 600 });
        },

        stop() {
            if (_anim) { _anim.handle.cancel(); _anim = null; }
        },

        get isAnimating() { return _anim != null; },

        get constraints() { return _constraints; },
        setConstraints(c: Partial<CameraConstraints>) {
            _constraints = { ..._constraints, ...c };
        },

        // ─── 每帧更新 ───────────────────────────────

        update(deltaTime: number, viewport: Viewport): CameraState {
            const now = performance.now();
            _tickAnim(now);
            _cachedState = _makeState(viewport);

            // 事件通知
            for (const cb of _onMove) {
                try { cb(_cachedState); } catch { /* */ }
            }

            return _cachedState;
        },

        // ─── 交互入口（由 globe-interaction 驱动）────

        handlePanStart(_sx: number, _sy: number) { /* noop — globe-interaction manages */ },
        handlePanMove(_sx: number, _sy: number) { /* noop */ },
        handlePanEnd() { /* noop */ },
        handleZoom(delta: number, _sx: number, _sy: number) {
            const alt = _getAlt();
            const amount = alt * 0.001 * delta;
            v3ScaleAndAdd(_position, _position, _direction, amount);
            _clampAltitude();
        },
        handleRotate(bearingDelta: number, pitchDelta: number) {
            if (Math.abs(bearingDelta) > 1e-8) _rotateRight(-bearingDelta);
            if (Math.abs(pitchDelta) > 1e-8) _rotateUp(pitchDelta);
        },

        get inertiaEnabled() { return _inertiaEnabled; },
        setInertiaEnabled(enabled: boolean) { _inertiaEnabled = enabled; },

        onMoveStart(cb: () => void) {
            _onMoveStart.add(cb);
            return () => { _onMoveStart.delete(cb); };
        },
        onMove(cb: (s: CameraState) => void) {
            _onMove.add(cb);
            return () => { _onMove.delete(cb); };
        },
        onMoveEnd(cb: () => void) {
            _onMoveEnd.add(cb);
            return () => { _onMoveEnd.delete(cb); };
        },

        destroy() {
            if (_anim) { _anim.handle.cancel(); _anim = null; }
            _onMoveStart.clear();
            _onMove.clear();
            _onMoveEnd.clear();
        },

        // ─── 3D 专用 API ────────────────────────────

        setPosition(lon: number, lat: number, alt: number) {
            // ⚠ 必须传 pitch = -HALF_PI（nadir），否则 _initFromGeodetic 内部的
            // `if (Math.abs(pitch + HALF_PI) > 0.001) _applyRotate(_right, ...)`
            // 会**绕地心旋转相机位置**，把相机从目标经纬度挪走。
            //
            // 之前的 `-HALF_PI * 0.5` 会强制 45° 旋转：
            //   setPosition(116.4, 39.9, 500) → 实际到 (116.4, -5.3, -8072)
            // 即 lat 偏移 45°，alt 变成地下。
            //
            // 姿态应该由调用方随后用 setHeadingPitchRoll/setOrientation 显式设置。
            _initFromGeodetic(lon, lat, clamp(alt, _minZoomDist, _maxZoomDist), 0, -HALF_PI);
        },

        getPosition() {
            ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
            return { lon: _geodetic[0] * RAD2DEG, lat: _geodetic[1] * RAD2DEG, alt: _geodetic[2] };
        },

        getZoom(viewportHeight?: number) {
            ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
            const lonDeg = _geodetic[0] * RAD2DEG;
            const latDeg = _geodetic[1] * RAD2DEG;
            const alt = _geodetic[2];
            computeGlobeClipPlanes(_clipDistances, alt);
            const effectiveHeight = Number.isFinite(viewportHeight) && (viewportHeight as number) > 0
                ? (viewportHeight as number)
                : _viewportHeight;
            return _computeSurfaceZoom(lonDeg, latDeg, alt, _clipDistances[1], effectiveHeight).zoom;
        },

        setHeadingPitchRoll(heading: number, pitch: number, roll: number) {
            if (!Number.isFinite(heading) || !Number.isFinite(pitch) || !Number.isFinite(roll)) {
                throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
                    'Camera orientation angles must be finite.', { bearing: heading, pitch, roll });
            }
            // 从当前位置重新计算方向（nadir 基准）
            ecefToGeodetic(_geodetic, _position[0], _position[1], _position[2]);
            geodeticToECEF(_targetECEF, _geodetic[0], _geodetic[1], 0);
            v3Sub(_direction, _targetECEF, _position);
            v3Normalize(_direction, _direction);
            surfaceNormal(_normalUp, _geodetic[0], _geodetic[1]);
            // 直接从经度计算 east，避免 cross(direction, normalUp) 在 nadir 时退化
            _right[0] = -Math.sin(_geodetic[0]);
            _right[1] = Math.cos(_geodetic[0]);
            _right[2] = 0;
            v3Cross(_up, _right, _direction);
            v3Normalize(_up, _up);

            // ⚠ 只能用 _look（原地旋转 direction/up/right）——
            // 不能用 _applyRotate（_applyRotate 会把 position 一起旋转 →
            // 每次 setOrientation 相机都会被搬到地球另一侧）。
            if (Math.abs(pitch + HALF_PI) > 0.001) {
                const rotateDelta = -(HALF_PI + pitch);
                _look(_right, rotateDelta);
            }
            if (Math.abs(heading) > 0.001) {
                _look(_normalUp, heading);
            }
            _lastValidBearing = heading;
            // _look rotates about the viewing axis without moving the eye.
            // Rolling the orthonormal frame also updates the actual GPU view matrix.
            if (roll !== 0) _look(_direction, roll);
        },

        lookAt(target: [number, number, number], offset?: { heading?: number; bearing?: number; pitch?: number; range?: number }) {
            const tLonR = target[0] * DEG2RAD;
            const tLatR = target[1] * DEG2RAD;
            const tAlt = target[2] ?? 0;
            const range = offset?.range ?? 1e6;
            if (!Number.isFinite(range) || range <= 0) {
                throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
                    'Camera lookAt range must be a finite positive distance.', { range });
            }
            const heading = offset?.heading ?? offset?.bearing ?? 0;
            const pitch = offset?.pitch ?? -HALF_PI * 0.5;

            // 目标 ECEF
            geodeticToECEF(_targetECEF, tLonR, tLatR, tAlt);
            // 在目标点构建 ENU 坐标系
            surfaceNormal(_normalUp, tLonR, tLatR);
            // 经度定义的 east 在两极仍然有效；不要用 global Z × up，那里会退化。
            _tmpA[0] = -Math.sin(tLonR);
            _tmpA[1] = Math.cos(tLonR);
            _tmpA[2] = 0;
            v3Normalize(_tmpA, _tmpA);
            v3Cross(_tmpB, _normalUp, _tmpA); // north
            v3Normalize(_tmpB, _tmpB);

            // 相机在 ENU 中的偏移
            const cosP = Math.cos(pitch);
            const sinP = Math.sin(pitch);
            const cosH = Math.cos(heading);
            const sinH = Math.sin(heading);
            for (let i = 0; i < 3; i++) {
                _position[i] = _targetECEF[i]
                    + range * cosP * sinH * _tmpA[i]   // east
                    + range * cosP * cosH * _tmpB[i]   // north
                    - range * sinP * _normalUp[i];     // up; negative pitch is above target
            }

            // direction = normalize(target - position)
            v3Sub(_direction, _targetECEF, _position);
            v3Normalize(_direction, _direction);
            v3Copy(_up, _normalUp);
            v3Cross(_right, _direction, _up);
            v3Normalize(_right, _right);
            v3Cross(_up, _right, _direction);
            v3Normalize(_up, _up);
        },

        getOrientation() {
            return _readOrientation();
        },

        setOrientation(bearing: number, pitch: number, roll: number) {
            cam.setHeadingPitchRoll(bearing, pitch, roll);
        },

        get terrainCollisionEnabled() { return _terrainCollision; },
        setTerrainCollisionEnabled(enabled: boolean) { _terrainCollision = enabled; },
        setMinAltitudeAboveTerrain(meters: number) { _minTerrainAlt = meters; },
        async queryTerrainHeight(_lon: number, _lat: number): Promise<number> { return 0; },

        get ellipsoidCollisionEnabled() { return _ellipsoidCollision; },
        setEllipsoidCollisionEnabled(enabled: boolean) {
            _ellipsoidCollision = enabled;
            // 启用时立刻把当前位置拉回安全椭球外（防止从 underground 模式切回时滞留）
            if (enabled) _clampAltitude();
        },

        get minimumZoomDistance() { return _minZoomDist; },
        get maximumZoomDistance() { return _maxZoomDist; },
        get effectiveMinAltitude() {
            return Math.max(_minZoomDist, _minTerrainAlt);
        },

        flyToPosition(options) {
            return _startFlight(options);
        },

        // ─── ECEF 直接访问 ──────────────────────────

        getPositionECEF() { return _position; },
        getDirection() { return _direction; },
        getUp() { return _up; },
        getRight() { return _right; },
        getConstrainedAxis() { return _constrainedAxis; },

        setConstrainedAxis(axis: Float64Array | null) {
            if (axis) {
                // 原地写入而非替换引用——减少 GC 压力
                if (!_constrainedAxis) _constrainedAxis = new Float64Array(3);
                _constrainedAxis[0] = axis[0];
                _constrainedAxis[1] = axis[1];
                _constrainedAxis[2] = axis[2];
            } else {
                _constrainedAxis = null;
            }
        },

        rotate(axis: Float64Array, angle: number) { _applyRotate(axis, angle); },
        rotateRight(angle: number) { _rotateRight(angle); },
        rotateUp(angle: number) { _rotateUp(angle); },
        look(axis: Float64Array, angle: number) { _look(axis, angle); },

        zoomIn(amount: number) {
            // 对标 Cesium Camera.zoomIn —— 沿视线方向直接前进。
            // 直接调用和光标缩放统一使用世界空间高度钳制。
            v3ScaleAndAdd(_position, _position, _direction, amount);
            _clampAltitude();
        },

        moveAlongDirection(dir: Float64Array, dist: number) {
            v3ScaleAndAdd(_position, _position, dir, dist);
            _clampAltitude();
        },

        setPositionDirectionUp(pos: Float64Array, dir: Float64Array, up: Float64Array) {
            // 对标 Cesium handleZoom sub-path B：直接写入 position/direction/up/right
            v3Copy(_position, pos);
            v3Copy(_direction, dir);
            v3Normalize(_direction, _direction);
            // Gram-Schmidt 重正交化：right = normalize(cross(direction, up))
            v3Cross(_right, _direction, up);
            v3Normalize(_right, _right);
            // up = normalize(cross(right, direction))
            v3Cross(_up, _right, _direction);
            v3Normalize(_up, _up);
            _clampAltitude();
        },

        // ─── transform 切换（对标 Cesium Camera._setTransform）───

        setTransform(transform: Float64Array) {
            // 1. 保存变换矩阵，计算逆矩阵
            _currentTransform.set(transform);
            m4InvertAffine(_invTransform, transform);

            // 2. 将 position/direction/up 从世界空间转到局部空间
            m4MulPoint(_tmpA, _invTransform, _position);
            v3Copy(_position, _tmpA);

            m4MulVec(_tmpA, _invTransform, _direction);
            v3Copy(_direction, _tmpA);

            m4MulVec(_tmpA, _invTransform, _up);
            v3Copy(_up, _tmpA);

            // 3. 重正交化（数值稳定性）
            v3Cross(_right, _direction, _up);
            v3Normalize(_right, _right);
            v3Cross(_up, _right, _direction);
            v3Normalize(_up, _up);

            _hasTransform = true;
        },

        restoreTransform() {
            if (!_hasTransform) return;

            // 将 position/direction/up 从局部空间转回世界空间
            m4MulPoint(_tmpA, _currentTransform, _position);
            v3Copy(_position, _tmpA);

            m4MulVec(_tmpA, _currentTransform, _direction);
            v3Copy(_direction, _tmpA);
            v3Normalize(_direction, _direction);

            m4MulVec(_tmpA, _currentTransform, _up);
            v3Copy(_up, _tmpA);
            v3Normalize(_up, _up);

            // 重正交化
            v3Cross(_right, _direction, _up);
            v3Normalize(_right, _right);
            v3Cross(_up, _right, _direction);
            v3Normalize(_up, _up);

            _hasTransform = false;
        },
    };

    return cam;
}
