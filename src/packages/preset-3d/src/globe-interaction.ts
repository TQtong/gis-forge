// ============================================================
// globe-interaction.ts — 鼠标/触摸交互 → Camera3D 操作
// 对标：Cesium ScreenSpaceCameraController — spin3D / pan3D / rotate3D / zoom3D / tilt3D
// 职责：左键拖拽旋转（含极地穿越）、滚轮缩放（光标位置感知）、
//       中键 tilt3D（对标 Cesium MIDDLE_DRAG）、morph 动画。
// ============================================================

import { createCameraAnchorConstraint, eastNorthUpToFixedFrame, type Camera3D, type CameraAnchorConstraint } from '../../camera-3d/src/index.ts';
import type { GlobeInteractionState, MorphState } from './globe-types.ts';
import {
    _panRejA, _panRejB,
    _panTmpA, _panTmpB, _panRotationAxis, _panRefinedECEF, _panBasis1, _panBasis2,
    _zoomDir, _zoomUnitPos,
    _zoomCenterHit,
    _zoomPosNormal, _zoomPickNormal, _zoomRotAxis,
    _zoomPosToTarget, _zoomPosToTargetNorm,
    _zoomCamPos, _zoomCenter, _zoomForward, _zoomUp, _zoomRight,
    _zoomPan, _zoomCMid, _zoomTmpA, _zoomTmpB, _zoomRayDir,
    _zoomAnchorPosition, _zoomAnchorScreen, _zoomAnchorGeodetic,
    _spinCurrentECEF,
    _tiltCenterECEF, _tiltENUMat, _tiltOldAxis,
    _tiltVerticalCenterECEF, _tiltVerticalENUMat, _tiltRayDirection, _tiltRayToCenter,
    _tiltWorldConstrainedAxis, _tiltCorrectedRight, _tiltCorrectedUp,
} from './globe-buffers.ts';
import { closestPointOnEllipsoid, ecefToGeodetic, geodeticToECEF, WGS84_A, WGS84_B } from '../../core/src/geo/ellipsoid.ts';

// ─── 常量 ────────────────────────────────────────────────────

/** 高空 trackball 阈值（米）。高于此高度且未命中球面时使用 rotate3D */
const TRACKBALL_HEIGHT = 7_500_000;

/** 缩放灵敏度因子 */
const ZOOM_FACTOR = 5.0;

/** 最小缩放高度（米），防止 zoomRate 为 0 */
const MIN_ZOOM_HEIGHT = 1.0;

/** 旋转速率因子（对标 Cesium _rotateFactor = 1/ellipsoid.radius） */
const ROTATE_FACTOR = 1.0 / WGS84_A;

/** 旋转速率范围调整 */
const ROTATE_RANGE_ADJUST = WGS84_A;

/** 最小旋转速率 */
const MIN_ROTATE_RATE = 1 / 5000;

/** 最大旋转速率 */
const MAX_ROTATE_RATE = 1.77;

/** tilt3D：高度高于此值使用 tilt3DOnEllipsoid，低于则用 look 模式（对标 SSCC:246） */
const MINIMUM_COLLISION_TERRAIN_HEIGHT = 15_000;

/** maximumMovementRatio（对标 Cesium SSCC:272）—— 单帧最大移动比率 */
const MAXIMUM_MOVEMENT_RATIO = 0.1;

/** 最大仰角限制（对标 Cesium maximumTiltAngle = PI/2 → 不允许翻过地平线） */
const MAXIMUM_TILT_ANGLE = Math.PI / 2;

const EPSILON3 = 1e-3;

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI / 2;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** ENU 局部空间中的 up 方向（Z 轴）—— tilt3D constrainedAxis */
const UNIT_Z = new Float64Array([0, 0, 1]);

// ─── Float64 向量工具 ────────────────────────────────────────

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

function v3Copy(out: Float64Array, a: Float64Array): void {
    out[0] = a[0]; out[1] = a[1]; out[2] = a[2];
}

function v3Distance(a: Float64Array, b: Float64Array): number {
    const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

/**
 * Cesium Cartesian3.mostOrthogonalAxis：找到与 v 最正交的标准轴，
 * 返回 cross(result, v) 归一化后的 basis1。
 */
function mostOrthogonalBasis(out: Float64Array, v: Float64Array): void {
    const ax = Math.abs(v[0]), ay = Math.abs(v[1]), az = Math.abs(v[2]);
    // 选与 v 最正交的标准轴
    if (ax <= ay && ax <= az) {
        out[0] = 1; out[1] = 0; out[2] = 0;
    } else if (ay <= ax && ay <= az) {
        out[0] = 0; out[1] = 1; out[2] = 0;
    } else {
        out[0] = 0; out[1] = 0; out[2] = 1;
    }
    // basis1 = cross(out, v)  然后 normalize
    v3Cross(out, out, v);
    v3Normalize(out, out);
}

// ═══════════════════════════════════════════════════════════════
// Float64 射线-椭球求交（tilt3D 枢轴计算专用，绕过 Float32 VP 精度问题）
// ═══════════════════════════════════════════════════════════════

/** 射线方向退化阈值；缩放到椭球空间后用于避免除以零。 */
const RAY_DIRECTION_EPSILON = 1e-30;

/** 掠射点计算的预分配中间点，避免每次中键移动产生临时数组。 */
const _grazingRayPoint = new Float64Array(3);

/**
 * Float64 射线-WGS84 椭球求交。返回 ECEF 交点写入 out，未命中返回 null。
 *
 * @param origin - 射线起点 ECEF (Float64Array)
 * @param dir - 射线方向（单位向量，Float64Array）
 * @param out - 输出 ECEF 交点 (Float64Array[3])
 * @returns out 引用或 null
 * @stability internal
 * @example `intersectWGS84Ray(cameraPosition, cameraDirection, scratch)`
 */
export function intersectWGS84Ray(
    origin: Float64Array,
    dir: Float64Array,
    out: Float64Array,
): Float64Array | null {
    const ox = origin[0], oy = origin[1], oz = origin[2];
    const dx = dir[0], dy = dir[1], dz = dir[2];

    // 在单位椭球空间解方程 |(origin + t * dir) / radii|² = 1，
    // 系数量级约为 1，避免 ECEF 米制系数带来的判别式精度损失。
    const qx = ox / WGS84_A, qy = oy / WGS84_A, qz = oz / WGS84_B;
    const wx = dx / WGS84_A, wy = dy / WGS84_A, wz = dz / WGS84_B;
    const q2 = qx * qx + qy * qy + qz * qz;
    const qw = qx * wx + qy * wy + qz * wz;
    const w2 = wx * wx + wy * wy + wz * wz;
    if (!(w2 > RAY_DIRECTION_EPSILON) || !Number.isFinite(w2)) {
        return null;
    }

    const c = q2 - 1.0;
    const discriminant = qw * qw - w2 * c;
    if (discriminant < 0.0 || !Number.isFinite(discriminant)) {
        return null;
    }

    const root = Math.sqrt(Math.max(0.0, discriminant));
    let t: number;
    if (q2 > 1.0) {
        // 椭球外且背离椭球时，两个根都在射线反方向。
        if (qw >= 0.0) {
            return null;
        }
        const near = (-qw - root) / w2;
        const far = (-qw + root) / w2;
        t = near >= 0.0 ? near : far;
    } else if (q2 < 1.0) {
        // 椭球内部只有远端根沿射线正方向，是离开椭球的交点。
        t = (-qw + root) / w2;
    } else {
        // 起点在表面：向内射线从当前点开始，向外射线没有前向交点。
        if (qw >= 0.0) {
            return null;
        }
        t = 0.0;
    }

    if (t < 0.0 || !Number.isFinite(t)) {
        return null;
    }

    out[0] = ox + t * dx;
    out[1] = oy + t * dy;
    out[2] = oz + t * dz;
    return out;
}

/**
 * 计算 WGS84 射线的近椭球掠射点，供地平线倾斜枢轴使用。
 *
 * @param origin - 射线起点 ECEF（米）
 * @param dir - 射线方向（单位向量）
 * @param out - 输出 WGS84 地表点 ECEF（米）
 * @returns 地表掠射点，射线退离地球且无法建立前向近点时返回 null
 * @stability internal
 * @example `grazingWGS84Ray(cameraPosition, cameraDirection, scratch)`
 */
export function grazingWGS84Ray(
    origin: Float64Array,
    dir: Float64Array,
    out: Float64Array,
): Float64Array | null {
    const ox = origin[0], oy = origin[1], oz = origin[2];
    const dx = dir[0], dy = dir[1], dz = dir[2];
    const qx = ox / WGS84_A, qy = oy / WGS84_A, qz = oz / WGS84_B;
    const wx = dx / WGS84_A, wy = dy / WGS84_A, wz = dz / WGS84_B;
    const q2 = qx * qx + qy * qy + qz * qz;
    const qw = qx * wx + qy * wy + qz * wz;
    const w2 = wx * wx + wy * wy + wz * wz;
    if (!(q2 > 1.0) || !(w2 > RAY_DIRECTION_EPSILON) || !Number.isFinite(w2)) {
        return null;
    }

    // 射线远离椭球时，最近的前向地表点就是相机的地表垂足。
    if (qw >= 0.0) {
        return closestPointOnEllipsoid(out, ox, oy, oz);
    }

    // 缩放空间中的 t0 是射线离椭球最近的参数；投影后的点保持地表经纬度。
    const t0 = -qw / w2;
    if (!(t0 >= 0.0) || !Number.isFinite(t0)) {
        return null;
    }
    _grazingRayPoint[0] = ox + t0 * dx;
    _grazingRayPoint[1] = oy + t0 * dy;
    _grazingRayPoint[2] = oz + t0 * dz;
    return closestPointOnEllipsoid(
        out,
        _grazingRayPoint[0],
        _grazingRayPoint[1],
        _grazingRayPoint[2],
    );
}

// ═══════════════════════════════════════════════════════════════
// pan3D — 极地穿越核心（对标 Cesium SSCC:2102-2311 with constrainedAxis）
// ═══════════════════════════════════════════════════════════════

function pan3D(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    sx: number,
    sy: number,
    pickGlobe: (x: number, y: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
): void {
    // ─── 关键：每帧用当前相机状态 pick 上一帧和当前帧的鼠标位置 ───
    // 对标 Cesium：p0 = pickEllipsoid(movement.startPosition)
    //             p1 = pickEllipsoid(movement.endPosition)
    // 这样每帧的 delta 都是小增量，不会累积错误。

    // ⚠ pickGlobe 返回共享 Float64Array 缓冲（_pickECEFBuf），
    // 第二次调用会覆盖第一次的结果。必须在第二次 pick 之前
    // 将 p0 的值复制到独立缓冲 _spinCurrentECEF 中。
    const p0Raw = pickGlobe(state.spinLastScreenX, state.spinLastScreenY);
    if (!p0Raw) {
        // 上一帧位置未命中球面 → 回退到屏幕空间旋转
        rotate3D(camera3D, state, sx, sy, getViewport);
        return;
    }

    // 复制到独立缓冲——防止第二次 pickGlobe 覆盖
    v3Copy(_spinCurrentECEF, p0Raw);

    const p1 = pickGlobe(sx, sy);
    if (!p1) {
        // 当前位置未命中球面 → 回退到屏幕空间旋转
        rotate3D(camera3D, state, sx, sy, getViewport);
        return;
    }

    // p0 = 上一帧交点（独立缓冲），p1 = 当前帧交点（共享缓冲但后续不再 pick）
    const p0 = _spinCurrentECEF;

    const axis = camera3D.getConstrainedAxis();
    if (!axis) {
        // 对标 Cesium SSCC pan3D 无约束分支（camera.constrainedAxis === undefined/null）：
        // 仅在显式解除极轴约束时，才允许使用自由 trackball 任意轴旋转。
        v3Normalize(_panTmpA, p0);
        v3Normalize(_panTmpB, p1);
        v3Cross(_panRotationAxis, _panTmpA, _panTmpB);
        const trackballAxisLength = v3Length(_panRotationAxis);
        if (trackballAxisLength > 1e-12) {
            v3Normalize(_panRotationAxis, _panRotationAxis);
            camera3D.rotate(_panRotationAxis, Math.acos(clamp(v3Dot(_panTmpA, _panTmpB), -1, 1)));
        }
        return;
    }

    // ─── 默认约束轴分支（constrainedAxis = UNIT_Z）───
    // 使用本步指针位移长度限制贴极自旋角速度，避免在极点 1~3 px 旁擦过时瞬间甩出大角度。
    const vp = getViewport();
    const dragPx = Math.hypot(sx - state.spinLastScreenX, sy - state.spinLastScreenY);
    const maxStepPhiRad = Math.atan(dragPx / PAN_MIN_POLAR_SPIN_LEVER_PX);
    let remainingPhiRad = maxStepPhiRad;

    applyConstrainedPanStep(camera3D, axis, p0, p1, remainingPhiRad, vp.height, _panStepResult);
    if (_panStepResult.damped) return;
    remainingPhiRad = Math.max(0, remainingPhiRad - Math.abs(_panStepResult.deltaPhi));

    // 在严格遵守 constrainedAxis（仅 rotateRight / rotateUp）的前提下，
    // 利用实时 Float64 相机射线对 WGS84 椭球斜视耦合残差做最多 3 次精化，
    // 既锁死南北极与零滚转，又保持中低纬度斜视拖拽亚像素贴地。
    for (let iter = 0; iter < PAN_CONSTRAINED_REFINE_ITERS; iter++) {
        screenRayDirection(camera3D, sx, sy, getViewport, _tiltRayDirection);
        const p1Next = intersectWGS84Ray(camera3D.getPositionECEF(), _tiltRayDirection, _panRefinedECEF);
        if (!p1Next) break;
        v3Normalize(_panTmpA, p0);
        v3Normalize(_panTmpB, p1Next);
        if (v3Dot(_panTmpA, _panTmpB) > PAN_REFINE_DOT_CONVERGED) break;

        const camBefore = camera3D.getPositionECEF();
        const bx = camBefore[0], by = camBefore[1], bz = camBefore[2];
        applyConstrainedPanStep(camera3D, axis, p0, p1Next, remainingPhiRad, vp.height, _panStepResult);
        remainingPhiRad = Math.max(0, remainingPhiRad - Math.abs(_panStepResult.deltaPhi));
        if (_panStepResult.damped) break;
        const camAfter = camera3D.getPositionECEF();
        const dxPos = camAfter[0] - bx;
        const dyPos = camAfter[1] - by;
        const dzPos = camAfter[2] - bz;
        if (dxPos * dxPos + dyPos * dyPos + dzPos * dzPos < PAN_REFINE_MIN_MOVE_SQ_M2) break;
    }
}

/** pan3D 约束轴精化最大迭代次数（在严格遵守 constrainedAxis 的前提下消除 WGS84 椭球斜视锚点漂移）。 */
const PAN_CONSTRAINED_REFINE_ITERS = 3;

/** pan3D 约束轴精化收敛阈值：1 - cos(angle) < 1e-14（对应夹角 < 1.4e-7 rad ≈ 0.9m）。 */
const PAN_REFINE_DOT_CONVERGED = 1.0 - 1e-14;

/** pan3D 约束轴精化最小位移平方阈值（米²）：相机触及南北极锁时立即终止迭代。 */
const PAN_REFINE_MIN_MOVE_SQ_M2 = 1e-10;

/** 赤道投影退化阈值（单位球半径）：小于此值视为落在精确南北极点，跳过方位角计算防除零与 NaN。 */
const PAN_POLE_RHO_EPSILON = 1e-12;

/** 极轴阻尼软核屏幕半径（CSS 像素）：平滑收敛 1~3 px 贴极擦过拖拽的奇异角速度。 */
const PAN_POLAR_SPINDLE_CORE_PX = 10;

/** 极轴阻尼软核最大角半径（弧度，≈ 2.29°）：防止极高空视角下阻尼核过度扩张。 */
const PAN_MAX_POLAR_SPINDLE_CORE_RAD = 0.04;

/** 极区自旋最小等效杠杆臂（CSS 像素）：约束单步方位角增量不超过 atan(dragPx / 16)。 */
const PAN_MIN_POLAR_SPIN_LEVER_PX = 16;

/** 子午面投影平滑退化半径（单位球）：仅在赤道东西边缘局部东轴附近向地心纬差平滑过渡。 */
const PAN_MERIDIAN_LIMB_BLEND_RADIUS = 0.35;

/** 相机位置赤道投影退化阈值（占相机半径比例）：低于此值时改用 cross(right, axis) 恢复子午面参考轴。 */
const PAN_MERIDIAN_AXIS_EPSILON = 1e-6;

/** 约束轴单步求解结果复写结构，避免热路径每帧分配临时对象。 */
const _panStepResult = { deltaPhi: 0, damped: false };

/**
 * 将弧度差包裹至 `(-π, π]` 区间，避免跨越 ±π 经线或子午面象限时产生 360° 突跳。
 *
 * @param rad - 原始弧度角差
 * @returns 包裹后的最短有符号弧度角差
 * @stability internal
 * @example wrapAngleRad(Math.PI * 1.5)
 */
function wrapAngleRad(rad: number): number {
    let wrapped = (rad + Math.PI) % TWO_PI;
    if (wrapped <= 0) wrapped += TWO_PI;
    return wrapped - Math.PI;
}

/**
 * 计算当前相机在 `axis` 赤道平面上的单位子午面参考向量（指向相机所在经线方向）。
 *
 * 常规纬度下直接取相机位置的赤道投影；当相机位于极点奇异域时，
 * 依据 `Camera3D._rotateUp` 的离极旋转轴 `right`，使用 `normalize(cross(right, axis))`
 * 保持与真实离极子午面完全一致。
 *
 * @param out - 输出单位参考向量（长度 3，Float64Array）
 * @param camera3D - ECEF 相机实例
 * @param axis - 单位约束轴（默认 `UNIT_Z`）
 * @returns 写入后的 `out` 引用
 * @stability internal
 * @example computeMeridianReference(_panRejA, camera3D, axis)
 */
function computeMeridianReference(
    out: Float64Array,
    camera3D: Camera3D,
    axis: Float64Array,
): Float64Array {
    const camPos = camera3D.getPositionECEF();
    const camLen = v3Length(camPos);
    const proj = v3Dot(camPos, axis);
    out[0] = camPos[0] - proj * axis[0];
    out[1] = camPos[1] - proj * axis[1];
    out[2] = camPos[2] - proj * axis[2];
    const rejLen = v3Length(out);
    if (camLen > 0 && rejLen > camLen * PAN_MERIDIAN_AXIS_EPSILON) {
        const inv = 1 / rejLen;
        out[0] *= inv;
        out[1] *= inv;
        out[2] *= inv;
        return out;
    }
    // 相机已精确重合极轴时，沿 Camera3D 离极旋转轴（right）对应的子午面方向求解。
    v3Cross(out, camera3D.getRight(), axis);
    v3Normalize(out, out);
    return out;
}

/**
 * 执行一次严格遵守 `constrainedAxis`（默认 `UNIT_Z`）的连续无分支球面经纬角分解旋转。
 *
 * 相比旧版按 `side0/side1` 象限硬分支的实现（绕极点 3 点/9 点钟旋转时会误判跨极并瞬间掉纬），
 * 本实现分两步完成：
 * 1. 在 `axis` 垂直平面内直接用 `atan2(sinD, cosD)` 求解 `deltaPhi`，结合 C¹ Hermite 对跖阻尼、
 *    屏幕空间极点软核阻尼与杠杆臂角速上限，确保绕极旋转全向跟手、穿极不反转、精确点极无 NaN；
 * 2. 将锚点 `p0` 投影到旋后子午面、将当前点 `p1` 投影到旋前子午面，以零分支 `atan2(w, pm)`
 *    连续求出纬度旋转 `deltaLat`，仅在赤道东西边缘局部东轴附近平滑混合地心纬差，最后经
 *    `camera3D.rotateUp(-deltaLat)` 应用（保留 `Camera3D` 内置极锁与零滚转）。
 *
 * @param camera3D - ECEF 相机实例
 * @param axis - 单位约束轴（默认 `[0, 0, 1]`）
 * @param p0 - 拖拽锚点 ECEF 坐标（米）
 * @param p1 - 当前指针下椭球交点 ECEF 坐标（米）
 * @param maxStepPhiRad - 本步允许的最大方位角变化（弧度）
 * @param viewportHeight - 当前视口 CSS 高度（像素）
 * @param outResult - 复用的单步输出结构（记录实际 `deltaPhi` 与是否触发极核阻尼）
 * @returns 写入后的 `outResult` 引用
 * @stability internal
 * @example applyConstrainedPanStep(camera3D, axis, p0, p1, 0.5, 720, _panStepResult)
 */
function applyConstrainedPanStep(
    camera3D: Camera3D,
    axis: Float64Array,
    p0: Float64Array,
    p1: Float64Array,
    maxStepPhiRad: number,
    viewportHeight: number,
    outResult: { deltaPhi: number; damped: boolean },
): { deltaPhi: number; damped: boolean } {
    outResult.deltaPhi = 0;
    outResult.damped = false;

    // 归一化到单位球方向，消除不同海拔/椭球扁率对点积和反三角函数尺度的扰动。
    v3Normalize(_panTmpA, p0);
    v3Normalize(_panTmpB, p1);

    // 构造与约束轴匹配的右手正交基 (basis1, basis2, axis)，其中 basis1 × basis2 = axis。
    mostOrthogonalBasis(_panBasis1, axis);
    v3Cross(_panBasis2, axis, _panBasis1);

    const u0 = v3Dot(_panTmpA, _panBasis1);
    const v0 = v3Dot(_panTmpA, _panBasis2);
    const w0 = clamp(v3Dot(_panTmpA, axis), -1, 1);
    const rho0 = Math.hypot(u0, v0);

    const u1 = v3Dot(_panTmpB, _panBasis1);
    const v1 = v3Dot(_panTmpB, _panBasis2);
    const w1 = clamp(v3Dot(_panTmpB, axis), -1, 1);
    const rho1 = Math.hypot(u1, v1);

    // 1. 绕约束轴的连续方位角增量 deltaPhi = wrap(phi(p0) - phi(p1))。
    let deltaPhi = 0;
    let poleDamped = false;
    if (rho0 > PAN_POLE_RHO_EPSILON && rho1 > PAN_POLE_RHO_EPSILON) {
        const invRho = 1 / (rho0 * rho1);
        const cosD = clamp((u0 * u1 + v0 * v1) * invRho, -1, 1);
        const sinD = (v0 * u1 - u0 * v1) * invRho;
        const rawPhi = Math.atan2(sinD, cosD);
        let weight = 1;

        // 当 p0 与 p1 夹角超过 90°（直穿极点）时用 C¹ Hermite 曲线平滑衰减，消除 180° 瞬时反转；
        // 常规绕极画圆和水平/斜向拖拽（cosD >= 0）完全不衰减。
        if (cosD < 0) {
            const s = 1 + cosD;
            weight *= s * s * (3 - 2 * s);
            poleDamped = true;
        }

        // 依据当前相机海拔估算屏幕中心地面分辨率，构造随缩放自适应的极轴软核阻尼。
        const camPos = camera3D.getPositionECEF();
        const alt = Math.max(1, v3Length(camPos) - WGS84_A);
        const fov = camera3D.state.fov;
        const safeHeight = viewportHeight > 0 ? viewportHeight : 720;
        const metersPerPixel = (2 * alt * Math.tan(fov * 0.5)) / safeHeight;
        const coreRad = Math.min(
            PAN_MAX_POLAR_SPINDLE_CORE_RAD,
            (PAN_POLAR_SPINDLE_CORE_PX * metersPerPixel) / WGS84_A,
        );
        const rMin = Math.min(rho0, rho1);
        if (coreRad > 0 && rMin < coreRad * 2.5) {
            const ratio = rMin / coreRad;
            const coreWeight = (ratio * ratio) / (1 + ratio * ratio);
            weight *= coreWeight;
            if (coreWeight < 0.85) poleDamped = true;
        }

        deltaPhi = rawPhi * weight;
        if (Math.abs(deltaPhi) > maxStepPhiRad) {
            deltaPhi = Math.sign(deltaPhi) * maxStepPhiRad;
            poleDamped = true;
        }
    }

    // 2. 记录旋前子午面参考轴 mOld，应用 rotateRight(deltaPhi) 后再取旋后子午面 mNew。
    computeMeridianReference(_panRejA, camera3D, axis);
    if (deltaPhi !== 0) {
        camera3D.rotateRight(deltaPhi);
    }
    computeMeridianReference(_panRejB, camera3D, axis);

    // 将锚点 p0 投影到旋后子午面 mNew，将当前命中点 p1 投影到旋前子午面 mOld：
    // 由于 rotateRight(deltaPhi) 已令 p1 的方位角对齐至 p0，atan2(w, pm) 之差在相机同侧、
    // 极点对侧、跨极拖拽及 3 点/9 点绕极画圆时全程连续无跳变。
    const p0m = v3Dot(_panTmpA, _panRejB);
    const p1m = v3Dot(_panTmpB, _panRejA);
    const rawAlpha = wrapAngleRad(Math.atan2(w0, p0m) - Math.atan2(w1, p1m));
    const rMerid = Math.min(Math.hypot(p0m, w0), Math.hypot(p1m, w1));
    let deltaLat = rawAlpha;
    if (rMerid < PAN_MERIDIAN_LIMB_BLEND_RADIUS) {
        // 赤道东西边缘是局部东轴旋转的固定点，靠近时以 Hermite 权重向直接地心纬差平滑过渡。
        const t = rMerid / PAN_MERIDIAN_LIMB_BLEND_RADIUS;
        const wMerid = t * t * (3 - 2 * t);
        deltaLat = wMerid * rawAlpha + (1 - wMerid) * (Math.asin(w0) - Math.asin(w1));
    }

    // Camera3D.rotateUp(angle) 内部令 a = -angle 并沿 +axis 增加纬度 a，
    // 因此传入 -deltaLat 使相机纬度精确变化 +deltaLat，同时保留南北极锁与零滚转。
    if (deltaLat !== 0) {
        camera3D.rotateUp(-deltaLat);
    }

    outResult.deltaPhi = deltaPhi;
    outResult.damped = poleDamped;
    return outResult;
}

// ═══════════════════════════════════════════════════════════════
// rotate3D — 高空屏幕空间旋转（对标 Cesium SSCC:2025-2088）
// ═══════════════════════════════════════════════════════════════

function rotate3D(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    sx: number,
    sy: number,
    getViewport: () => { width: number; height: number },
): void {
    const vp = getViewport();
    const dx = (state.spinLastScreenX - sx) / vp.width;
    const dy = (state.spinLastScreenY - sy) / vp.height;

    const camPos = camera3D.getPositionECEF();
    const rho = v3Length(camPos);
    let rotateRate = ROTATE_FACTOR * (rho - ROTATE_RANGE_ADJUST);
    rotateRate = clamp(rotateRate, MIN_ROTATE_RATE, MAX_ROTATE_RATE);

    const deltaPhi = rotateRate * dx * TWO_PI;
    const deltaTheta = rotateRate * dy * Math.PI;

    camera3D.rotateRight(deltaPhi);
    camera3D.rotateUp(deltaTheta);
}

/**
 * Cesium `tilt3DOnTerrain` 的双枢轴实现。
 *
 * 地表附近不能只在一个 ENU 枢轴上同时 pitch/yaw：垂直拖拽需要围绕
 * 鼠标起始点对应的地表切平面，水平拖拽则要围绕固定地表枢轴。分别执行
 * 两次局部旋转可以避免相机在低空把地表推成错误的斜面，并保留 Cesium
 * 对越过 up 轴的方向约束。
 *
 * @param camera3D - ECEF 相机
 * @param state - 当前交互状态；保存一整个拖拽手势的地表枢轴
 * @param startSX - 当前帧起始鼠标 X
 * @param startSY - 当前帧起始鼠标 Y
 * @param endSX - 当前帧结束鼠标 X
 * @param endSY - 当前帧结束鼠标 Y
 * @param pickGlobe - 同步椭球/地表拾取
 * @param getViewport - CSS 视口尺寸
 */
function tilt3DOnTerrain(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    startSX: number,
    startSY: number,
    endSX: number,
    endSY: number,
    pickGlobe: (x: number, y: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
): void {
    const viewport = getViewport();
    if (!(viewport.width > 0) || !(viewport.height > 0)) return;

    // Cesium 在第一次 terrain tilt 中固定起始鼠标位置对应的世界枢轴，
    // 后续帧不重新用移动后的中心点替换它，否则拖拽会产生累积漂移。
    if (!state.tiltCenter) {
        const picked = pickGlobe(state.tiltStartScreenX, state.tiltStartScreenY);
        state.tiltCenter = new Float64Array(3);
        if (picked) {
            v3Copy(state.tiltCenter, picked);
        } else {
            screenRayDirection(camera3D, state.tiltStartScreenX, state.tiltStartScreenY,
                getViewport, _tiltRayDirection);
            if (!intersectWGS84Ray(camera3D.getPositionECEF(), _tiltRayDirection, state.tiltCenter)) {
                // 低空没有可见枢轴时与 Cesium 一致退化为 look，不移动相机位置。
                look3DBetween(camera3D, startSX, startSY, endSX, endSY, getViewport);
                return;
            }
        }
    }

    const center = state.tiltCenter;
    const radius = v3Length(center);
    screenRayDirection(camera3D, viewport.width * 0.5, state.tiltStartScreenY,
        getViewport, _tiltRayDirection);
    if (!intersectSupportSphere(camera3D.getPositionECEF(), _tiltRayDirection, radius,
        _tiltVerticalCenterECEF)) {
        look3DBetween(camera3D, startSX, startSY, endSX, endSY, getViewport);
        return;
    }

    // 保存原 constrainedAxis；Camera3D 会原地更新轴引用，必须先复制。
    const rawOldAxis = camera3D.getConstrainedAxis();
    const hasOldAxis = rawOldAxis !== null;
    if (rawOldAxis) {
        _tiltOldAxis[0] = rawOldAxis[0];
        _tiltOldAxis[1] = rawOldAxis[1];
        _tiltOldAxis[2] = rawOldAxis[2];
    }

    eastNorthUpToFixedFrame(_tiltENUMat, center);
    eastNorthUpToFixedFrame(_tiltVerticalENUMat, _tiltVerticalCenterECEF);

    // 第一段在垂直枢轴局部坐标中只执行 rotateUp。
    camera3D.setTransform(_tiltVerticalENUMat);
    const verticalCenterLocal = camera3D.getPositionECEF();
    const verticalTangent = _panTmpA;
    // 垂直枢轴在自身 ENU 坐标中位于局部 Z 轴；不能把世界 ECEF 点
    // 与已转换到局部空间的 camera.position 混合，否则极地/高纬度会错轴。
    _panTmpB[0] = 0;
    _panTmpB[1] = 0;
    _panTmpB[2] = radius;
    v3Cross(verticalTangent, _panTmpB, verticalCenterLocal);
    const cameraUnderground = !camera3D.ellipsoidCollisionEnabled;
    let terrainAxis: Float64Array | null = UNIT_Z;
    if (v3Dot(camera3D.getRight(), verticalTangent) < 0) {
        const movementDelta = startSY - endSY;
        if ((cameraUnderground && movementDelta < 0) || (!cameraUnderground && movementDelta > 0)) {
            terrainAxis = null;
        }
    }
    rotate3DBetween(camera3D, startSX, startSY, endSX, endSY,
        getViewport, terrainAxis, true, false);
    camera3D.restoreTransform();

    // 第二段回到固定地表枢轴，只执行 rotateRight，和 Cesium 的第二次
    // rotate3D(..., rotateOnlyHorizontal=true) 保持相同顺序。
    camera3D.setTransform(_tiltENUMat);
    rotate3DBetween(camera3D, startSX, startSY, endSX, endSY,
        getViewport, terrainAxis, false, true);
    camera3D.restoreTransform();

    // Cesium 在第二次旋转后按 constrainedAxis 重建 right/up，避免两次
    // 局部变换的舍入误差积累为 roll。ENU 的局部 Z 轴变换回世界空间后，
    // 对 direction 做同样的叉积重建，结果与 Cesium 的 camera basis 校正等价。
    _tiltWorldConstrainedAxis[0] = _tiltENUMat[8];
    _tiltWorldConstrainedAxis[1] = _tiltENUMat[9];
    _tiltWorldConstrainedAxis[2] = _tiltENUMat[10];
    const worldDirection = camera3D.getDirection();
    v3Cross(_tiltCorrectedRight, worldDirection, _tiltWorldConstrainedAxis);
    if (v3Length(_tiltCorrectedRight) > 1e-12) {
        v3Normalize(_tiltCorrectedRight, _tiltCorrectedRight);
        if (v3Dot(_tiltCorrectedRight, camera3D.getRight()) < 0) {
            v3Scale(_tiltCorrectedRight, _tiltCorrectedRight, -1);
        }
        v3Cross(_tiltCorrectedUp, _tiltCorrectedRight, worldDirection);
        v3Normalize(_tiltCorrectedUp, _tiltCorrectedUp);
        camera3D.setPositionDirectionUp(
            camera3D.getPositionECEF(), worldDirection, _tiltCorrectedUp,
        );
    }

    // ENU 旋转可能将相机压到碰撞椭球内；统一入口会在世界空间重新钳制。
    camera3D.setPositionDirectionUp(
        camera3D.getPositionECEF(), camera3D.getDirection(), camera3D.getUp(),
    );
    camera3D.setConstrainedAxis(hasOldAxis ? _tiltOldAxis : null);
}

// ═══════════════════════════════════════════════════════════════
// look3D — 低空自由观察（仅旋转方向不动位置）
// ═══════════════════════════════════════════════════════════════

function look3D(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    sx: number,
    sy: number,
    getViewport: () => { width: number; height: number },
): void {
    const vp = getViewport();
    const dx = (state.spinLastScreenX - sx) / vp.width;
    const dy = (state.spinLastScreenY - sy) / vp.height;

    camera3D.look(camera3D.getUp(), -dx * Math.PI * 0.5);
    camera3D.look(camera3D.getRight(), -dy * Math.PI * 0.5);
}

/** 使用一对屏幕坐标执行一次低空自由观察旋转。 */
function look3DBetween(
    camera3D: Camera3D,
    startSX: number,
    startSY: number,
    endSX: number,
    endSY: number,
    getViewport: () => { width: number; height: number },
): void {
    const vp = getViewport();
    const dx = (startSX - endSX) / vp.width;
    const dy = (startSY - endSY) / vp.height;
    camera3D.look(camera3D.getUp(), -dx * Math.PI * 0.5);
    camera3D.look(camera3D.getRight(), -dy * Math.PI * 0.5);
}

/**
 * 按当前 Camera3D 的透视参数生成 CSS 像素射线。
 *
 * Cesium 的 terrain tilt 分支会从屏幕中心和起始纵坐标各取一条 pick ray；
 * 这里直接使用 Float64 相机基向量重建射线，避免把上一帧 Float32 inverseVP
 * 当作交互输入，保证布局尺寸变化和近地面高精度下的枢轴稳定。
 *
 * @param camera3D - 当前 ECEF 相机
 * @param screenX - 视口内 CSS 像素 X
 * @param screenY - 视口内 CSS 像素 Y
 * @param getViewport - 返回当前 CSS 视口尺寸
 * @param out - 输出归一化 ECEF 射线方向
 * @returns `out`；输入非法时写入当前相机方向
 */
function screenRayDirection(
    camera3D: Camera3D,
    screenX: number,
    screenY: number,
    getViewport: () => { width: number; height: number },
    out: Float64Array,
): Float64Array {
    const viewport = getViewport();
    const width = viewport.width;
    const height = viewport.height;
    const fov = camera3D.state.fov;
    if (!(width > 0) || !(height > 0) || !(fov > 0) || !Number.isFinite(screenX) || !Number.isFinite(screenY)) {
        v3Copy(out, camera3D.getDirection());
        return out;
    }

    // WebGPU 的透视矩阵以 y 向上为 NDC；鼠标 CSS 像素 y 轴向下，因此取反。
    const ndcX = screenX / width * 2 - 1;
    const ndcY = 1 - screenY / height * 2;
    const tanHalfFov = Math.tan(fov * 0.5);
    const aspect = width / height;
    const x = ndcX * aspect * tanHalfFov;
    const y = ndcY * tanHalfFov;
    const direction = camera3D.getDirection();
    const right = camera3D.getRight();
    const up = camera3D.getUp();
    out[0] = direction[0] + right[0] * x + up[0] * y;
    out[1] = direction[1] + right[1] * x + up[1] * y;
    out[2] = direction[2] + right[2] * x + up[2] * y;
    v3Normalize(out, out);
    return out;
}

/**
 * 求射线与半径为 `radius` 的辅助球体的前向交点。
 *
 * Cesium `tilt3DOnTerrain` 使用起始地表点的地心距离构造辅助球，
 * 让垂直枢轴与实际 DEM/椭球地表保持同一高度尺度。相机在球内时取远根，
 * 在球外时取近根；两种情况都只接受 t >= 0 的前向交点。
 *
 * @param origin - 射线起点 ECEF
 * @param direction - 归一化射线方向
 * @param radius - 辅助球半径（米）
 * @param out - 输出 ECEF 交点
 * @returns 是否存在前向交点
 */
function intersectSupportSphere(
    origin: Float64Array,
    direction: Float64Array,
    radius: number,
    out: Float64Array,
): boolean {
    if (!(radius > 0) || !Number.isFinite(radius)) return false;
    const b = v3Dot(origin, direction);
    const c = v3Dot(origin, origin) - radius * radius;
    const discriminant = b * b - c;
    if (!(discriminant >= 0) || !Number.isFinite(discriminant)) return false;
    const root = Math.sqrt(Math.max(0, discriminant));
    const near = -b - root;
    const far = -b + root;
    const originRadius = v3Length(origin);
    const t = originRadius > radius ? near : far;
    if (!(t >= 0) || !Number.isFinite(t)) return false;
    v3Scale(_tiltRayToCenter, direction, t);
    v3Add(out, origin, _tiltRayToCenter);
    return true;
}

/**
 * 以 Cesium `rotate3D` 的同一速率执行一次指定方向旋转。
 * `constrainedAxis` 由调用方管理，允许 terrain 分支在两次旋转之间切换约束轴。
 *
 * @param camera3D - 当前局部空间相机
 * @param startSX - 起始 CSS 像素 X
 * @param startSY - 起始 CSS 像素 Y
 * @param endSX - 结束 CSS 像素 X
 * @param endSY - 结束 CSS 像素 Y
 * @param getViewport - 返回当前视口
 * @param constrainedAxis - 局部约束轴；null 表示自由旋转
 * @param rotateOnlyVertical - true 时只执行 rotateUp
 * @param rotateOnlyHorizontal - true 时只执行 rotateRight
 */
function rotate3DBetween(
    camera3D: Camera3D,
    startSX: number,
    startSY: number,
    endSX: number,
    endSY: number,
    getViewport: () => { width: number; height: number },
    constrainedAxis: Float64Array | null,
    rotateOnlyVertical: boolean,
    rotateOnlyHorizontal: boolean,
): void {
    camera3D.setConstrainedAxis(constrainedAxis);
    const viewport = getViewport();
    if (!(viewport.width > 0) || !(viewport.height > 0)) return;

    const rho = v3Length(camera3D.getPositionECEF());
    const rotateRate = clamp(rho - 1, MIN_ROTATE_RATE, MAX_ROTATE_RATE);
    let phiWindowRatio = (startSX - endSX) / viewport.width;
    let thetaWindowRatio = (startSY - endSY) / viewport.height;
    phiWindowRatio = clamp(phiWindowRatio, -MAXIMUM_MOVEMENT_RATIO, MAXIMUM_MOVEMENT_RATIO);
    thetaWindowRatio = clamp(thetaWindowRatio, -MAXIMUM_MOVEMENT_RATIO, MAXIMUM_MOVEMENT_RATIO);
    const deltaPhi = rotateRate * phiWindowRatio * TWO_PI;
    let deltaTheta = rotateRate * thetaWindowRatio * Math.PI;

    // 约束与 Cesium rotate3D 一致：只限制向地平线外翻，允许从 nadir 离开。
    if (constrainedAxis && !rotateOnlyHorizontal) {
        const tilt = Math.PI - Math.acos(clamp(v3Dot(camera3D.getDirection(), constrainedAxis), -1, 1));
        const tiltAfter = tilt + deltaTheta;
        if (tiltAfter > MAXIMUM_TILT_ANGLE) deltaTheta -= tiltAfter - MAXIMUM_TILT_ANGLE;
    }

    if (!rotateOnlyVertical) camera3D.rotateRight(deltaPhi);
    if (!rotateOnlyHorizontal) camera3D.rotateUp(deltaTheta);
}

// ═══════════════════════════════════════════════════════════════
// spin3D — 分发逻辑（对标 Cesium SSCC:1906-2023）
// ═══════════════════════════════════════════════════════════════

function spin3D(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    sx: number,
    sy: number,
    pickGlobe: (x: number, y: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
): void {
    // 连续拖拽中：保持当前模式
    if (state.spinStartScreenX === state.spinLastScreenX &&
        state.spinStartScreenY === state.spinLastScreenY) {
        // 这是第一帧移动，不是连续帧
    } else {
        // 连续帧：继续之前的模式
        if (state.spinning) {
            pan3D(camera3D, state, sx, sy, pickGlobe, getViewport);
            return;
        }
        if (state.rotating) {
            rotate3D(camera3D, state, sx, sy, getViewport);
            return;
        }
        if (state.looking) {
            look3D(camera3D, state, sx, sy, getViewport);
            return;
        }
    }

    // 新拖拽起始或第一帧：判断模式
    state.spinning = false;
    state.rotating = false;
    state.looking = false;

    if (state.spinStartECEF) {
        // 起始点命中球面 → pan3D
        state.spinning = true;
        pan3D(camera3D, state, sx, sy, pickGlobe, getViewport);
    } else {
        // 未命中球面
        const alt = camera3D.getPosition().alt;
        if (alt > TRACKBALL_HEIGHT) {
            state.rotating = true;
            rotate3D(camera3D, state, sx, sy, getViewport);
        } else {
            state.looking = true;
            look3D(camera3D, state, sx, sy, getViewport);
        }
    }
}

// ═══════════════════════════════════════════════════════════════
// zoom3D — 滚轮缩放入口（完全对标 Cesium SSCC:2318-2408）
//
// 与旧实现的核心区别：
//   1. distanceMeasure 从**屏幕中心** pick（非光标位置）
//   2. 首次滚轮在光标位置 pick 锚点，后续帧复用
//   3. height < 2000km 时调用旋转缩放（camera.rotate / 球面正弦定律）
//      同时更新 position + direction + up → 修复缩放后 tilt 偏移 bug
//   4. height >= 2000km 时回退到 camera.zoomIn（沿视线方向平移）
// ═══════════════════════════════════════════════════════════════

/** handleZoom 前一次相交距离（对标 Cesium 模块级 preIntersectionDistance） */
let _preIntersectionDistance = 0;

/** 最小缩放速率（对标 Cesium controller._minimumZoomRate = 20） */
const MIN_ZOOM_RATE = 20.0;

/** 最大缩放速率（对标 Cesium controller._maximumZoomRate = 5906376272000） */
const MAX_ZOOM_RATE = 5_906_376_272_000.0;

/** 旋转缩放激活阈值 2000km（对标 Cesium camera.positionCartographic.height < 2000000） */
const ROTATING_ZOOM_HEIGHT = 2_000_000;

/**
 * 高精度旋转缩放阈值 1000km（对标 Cesium camera.positionCartographic.height < 1000000）。
 * 低于此值且相机朝向地表时使用 sub-path B 球面正弦定律大圆旋转。
 */
const HIGH_PRECISION_ZOOM_HEIGHT = 1_000_000;

/**
 * 低空水平视角检测阈值 3000m（对标 Cesium camera.positionCartographic.height < 3000）。
 * 低于此值且相机几乎水平时回退到 zoomOnVector。
 */
const LOW_ALT_HORIZONTAL_HEIGHT = 3_000;

/** sub-path A denom 分界角度 20°（对标 Cesium CesiumMath.toRadians(20)） */
const ZOOM_ANGLE_THRESHOLD = 20 * DEG2RAD;

/**
 * zoom3D 入口——对标 Cesium SSCC:2318-2408。
 *
 * 职责：
 *   1. 在屏幕中心 pick 得到 distanceMeasure
 *   2. 计算 unitPositionDotDirection
 *   3. 委托给 handleZoom 执行实际缩放
 */
function zoom3D(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    deltaY: number,
    sx: number,
    sy: number,
    pickGlobe: (x: number, y: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
    minimumZoomDistance: number,
    anchorConstraint: CameraAnchorConstraint,
    anchorStorage: Float64Array,
): void {
    const vp = getViewport();
    const distanceMeasure = camera3D.getPosition().alt;
    // 到达下限时整个手势不再写入位置和姿态，避免旧锚点恢复使视点跳动。
    if (!Number.isFinite(deltaY) || deltaY === 0 || !Number.isFinite(sx) || !Number.isFinite(sy)
        || !Number.isFinite(vp.width) || !Number.isFinite(vp.height) || vp.width <= 0 || vp.height <= 0
        || !Number.isFinite(distanceMeasure) || !Number.isFinite(minimumZoomDistance)
        || (deltaY > 0 && distanceMeasure <= minimumZoomDistance + EPSILON3)) return;
    const camPos = camera3D.getPositionECEF();
    const originalOrientation = camera3D.getOrientation();

    // ─── 1. 在屏幕中心 pick 计算 distanceMeasure（对标 Cesium zoom3D:2331-2394）───
    //    Cesium 使用屏幕中心（非光标位置）来计算距离度量。
    //    ⚠ pickGlobe 返回共享缓冲，后续 handleZoom 中会再次 pick 光标位置，
    //    必须在此处复制结果到 _zoomCenterHit。
    const cx = vp.width / 2;
    const cy = vp.height / 2;
    const centerHitRaw = pickGlobe(cx, cy);

    // distanceMeasure 严格对标 Cesium ScreenSpaceCameraController.zoom3D
    // (ScreenSpaceCameraController.js:2342-2394)：
    //
    //   const height = ellipsoid.cartesianToCartographic(camera.position).height;
    //   ...
    //   if (defined(intersection)) distance = Cartesian3.distance(ray.origin, intersection);
    //   if (!defined(distance))    distance = height;
    //
    // ⚠ Cesium 注释明确写道（handleZoom:578）：
    //   "distanceMeasure should be the height above the ellipsoid."
    //
    // 也就是说 Cesium 默认就是用相机的几何高度，只有当相机非常贴近地面
    // （`height < minimumPickingTerrainHeight = 150km`）才用 pickPosition
    // 拿到更精确的 ground 距离来 refine。这个 refine 是为了 terrain 起伏，
    // 不是为了"防穿透切向 dive"——因为 Cesium 的 `distance` 总是沿
    // camera→pickedPosition 方向，对纯椭球几何 anchorDist ≥ height 时
    // 取 anchorDist 反而更宽松。
    //
    // 我们这里没有 terrain，且 minHeight 是相对于 alt 的硬下界，
    // **直接用 camera 的几何高度作为 distanceMeasure 即可**。
    let centerHit: Float64Array | null = null;
    if (centerHitRaw) {
        v3Copy(_zoomCenterHit, centerHitRaw);
        centerHit = _zoomCenterHit;
        _preIntersectionDistance = v3Distance(camPos, centerHit);
    }

    // ─── 2. unitPositionDotDirection（对标 Cesium zoom3D:2396-2407）───
    v3Normalize(_zoomUnitPos, camPos);
    const unitPosDotDir = v3Dot(_zoomUnitPos, camera3D.getDirection());

    // ─── 3. 委托 handleZoom ───
    handleZoom(
        camera3D, state,
        deltaY, sx, sy,
        distanceMeasure, unitPosDotDir,
        pickGlobe, getViewport,
        minimumZoomDistance, centerHit,
        anchorConstraint, anchorStorage,
        originalOrientation.bearing, originalOrientation.pitch, originalOrientation.roll,
    );
    anchorConstraint.restore();
    // Cesium handleZoom 通过球面移动路径保持锚点，随后 setView 恢复原 HPR；
    // 不能用任意最短 look 旋转补锚点，否则正俯视偏心滚轮会制造 roll。
    const cursorIsViewportCenter =
        Math.abs(sx - vp.width * 0.5) < 2 && Math.abs(sy - vp.height * 0.5) < 2;
    // Cesium handleZoom always calls camera.setView(scratchZoomViewOptions) after
    // moving the eye, including a center-pixel zoom. Without this restore an oblique
    // camera keeps its old ECEF basis at a new ENU position, which looks like globe
    // rotation and accumulates pitch/roll. Keep the exact nadir fast path untouched:
    // its bearing is geometrically underdetermined and rebuilding it only adds noise.
    const isNadir = Math.abs(originalOrientation.pitch + HALF_PI) < 1e-10;
    if (!cursorIsViewportCenter || !isNadir) {
        camera3D.setHeadingPitchRoll(
            originalOrientation.bearing, originalOrientation.pitch, originalOrientation.roll,
        );
    }
    // The picked surface point is the Cesium zoom anchor even at the viewport
    // center. Reproject it after restoring HPR so a pitched center zoom cannot
    // make the visible globe slide/rotate under a supposedly stationary cursor.
    if (state.useZoomWorldPosition && state.zoomWorldPosition) {
        restoreZoomAnchorAtHPR(
            camera3D, state.zoomWorldPosition, sx, sy, getViewport,
            originalOrientation.bearing, originalOrientation.pitch, originalOrientation.roll,
            camera3D.getPosition().alt,
        );
    }
}

/**
 * 在 Cesium `handleZoom` 恢复 HPR 后，用位置而非 look 旋转消除屏幕锚点误差。
 *
 * 锚点的相机深度为 `d` 时，沿相机 right/up 平移 `a/b` 会分别改变投影
 * `-fx*a/d` 与 `fy*b/d` 像素；因此可直接解出平移量，再把新位置投影回
 * 同一大地高的 WGS84 椭球壳。迭代重新计算 ENU/HPR，避免大范围滚轮的
 * 经纬变化让一次线性校正失效。整个过程不旋转相机基，不会重新引入 roll。
 *
 * @param camera3D - ECEF 相机
 * @param anchor - 固定滚轮锚点 ECEF
 * @param screenX - 锚点应保持的 CSS X
 * @param screenY - 锚点应保持的 CSS Y
 * @param getViewport - 返回 CSS 视口尺寸
 * @param bearing - Cesium handleZoom 开始时的 bearing
 * @param pitch - Cesium handleZoom 开始时的 pitch
 * @param roll - Cesium handleZoom 开始时的 roll
 * @param targetAltitude - 缩放后要保持的相机大地高（米）
 * @returns 无返回值；退化投影或非有限输入时保持原相机
 * @example restoreZoomAnchorAtHPR(camera, anchor, 820, 400, getViewport, 0, -Math.PI / 2, 0, 1000);
 */
function restoreZoomAnchorAtHPR(
    camera3D: Camera3D,
    anchor: Float64Array,
    screenX: number,
    screenY: number,
    getViewport: () => { width: number; height: number },
    bearing: number,
    pitch: number,
    roll: number,
    targetAltitude: number,
): void {
    const viewport = getViewport();
    if (!(viewport.width > 0) || !(viewport.height > 0) ||
        !Number.isFinite(targetAltitude) || targetAltitude < 0) return;
    const tanHalfFov = Math.tan(camera3D.state.fov * 0.5);
    if (!(tanHalfFov > 0) || !Number.isFinite(tanHalfFov)) return;
    const aspect = viewport.width / viewport.height;
    const focalX = viewport.width / (2 * aspect * tanHalfFov);
    const focalY = viewport.height / (2 * tanHalfFov);

    // Large-space zooms can start with a sub-pixel-to-meter Jacobian error;
    // retain enough iterations for the WGS84 shell reprojection to converge.
    for (let iteration = 0; iteration < 64; iteration++) {
        const position = camera3D.getPositionECEF();
        v3Sub(_zoomTmpA, anchor, position);
        const direction = camera3D.getDirection();
        const depth = v3Dot(_zoomTmpA, direction);
        if (!(depth > 1) || !Number.isFinite(depth)) return;

        const projectedX = viewport.width * 0.5 +
            v3Dot(_zoomTmpA, camera3D.getRight()) / depth * focalX;
        const projectedY = viewport.height * 0.5 -
            v3Dot(_zoomTmpA, camera3D.getUp()) / depth * focalY;
        _zoomAnchorScreen[0] = projectedX;
        _zoomAnchorScreen[1] = projectedY;
        const errorX = screenX - projectedX;
        const errorY = screenY - projectedY;
        if (Math.hypot(errorX, errorY) < 1e-4) return;

        // screenX derivative is -focalX/depth along right; screenY derivative
        // is +focalY/depth along up because CSS Y grows downward.
        let shiftRight = -errorX * depth / focalX;
        let shiftUp = errorY * depth / focalY;
        // Keep the Newton step bounded, but allow large FOV offsets at the
        // maximum zoom shell to converge in a single gesture.
        const maxShift = Math.max(depth * 0.5, 1);
        shiftRight = clamp(shiftRight, -maxShift, maxShift);
        shiftUp = clamp(shiftUp, -maxShift, maxShift);
        v3Copy(_zoomAnchorPosition, position);
        v3Scale(_zoomTmpB, camera3D.getRight(), shiftRight);
        v3Add(_zoomAnchorPosition, _zoomAnchorPosition, _zoomTmpB);
        v3Scale(_zoomTmpB, camera3D.getUp(), shiftUp);
        v3Add(_zoomAnchorPosition, _zoomAnchorPosition, _zoomTmpB);

        ecefToGeodetic(_zoomAnchorGeodetic,
            _zoomAnchorPosition[0], _zoomAnchorPosition[1], _zoomAnchorPosition[2]);
        if (!Number.isFinite(_zoomAnchorGeodetic[0]) || !Number.isFinite(_zoomAnchorGeodetic[1])) return;
        geodeticToECEF(_zoomAnchorPosition,
            _zoomAnchorGeodetic[0], _zoomAnchorGeodetic[1], targetAltitude);

        camera3D.setPositionDirectionUp(
            _zoomAnchorPosition, camera3D.getDirection(), camera3D.getUp(),
        );
        camera3D.setHeadingPitchRoll(bearing, pitch, roll);
    }
}

// ═══════════════════════════════════════════════════════════════
// _restoreOrientationAtPosition — 对标 Cesium setView3D (Camera.js:1267-1300)
//
// 在当前位置用给定 bearing/pitch 重建 direction/up/right，**不修改 position**。
//
// ⚠ 不使用 setTransform/restoreTransform（在 ENU 空间调用 _clampAltitude 会崩溃）。
// 改为直接在世界空间中用 ENU 基向量合成 direction 和 up。
// ═══════════════════════════════════════════════════════════════

function _restoreOrientationAtPosition(
    camera3D: Camera3D,
    bearing: number,
    pitch: number,
): void {
    // 1. 在当前相机位置构建 ENU 变换，提取 east/north/up 世界空间基向量
    const camPos = camera3D.getPositionECEF();
    eastNorthUpToFixedFrame(_tiltENUMat, camPos);
    // 列主序：col0=east, col1=north, col2=up
    const ex = _tiltENUMat[0], ey = _tiltENUMat[1], ez = _tiltENUMat[2];
    const nx = _tiltENUMat[4], ny = _tiltENUMat[5], nz = _tiltENUMat[6];
    const ux = _tiltENUMat[8], uy = _tiltENUMat[9], uz = _tiltENUMat[10];

    // 2. 从 bearing/pitch 计算 ENU 局部方向，然后用世界空间基向量合成
    //    getOrientation 约定：pitch=0 → nadir, pitch=-π/2 → horizontal
    //    elev = -pitch - π/2 → nadir: elev=-π/2, horizontal: elev=0
    const elev = -pitch - HALF_PI;
    const cosE = Math.cos(elev);
    const sinE = Math.sin(elev);
    const cosB = Math.cos(bearing);
    const sinB = Math.sin(bearing);

    // direction(world) = cosE·sinB·east + cosE·cosB·north + sinE·up
    _zoomTmpA[0] = cosE * sinB * ex + cosE * cosB * nx + sinE * ux;
    _zoomTmpA[1] = cosE * sinB * ey + cosE * cosB * ny + sinE * uy;
    _zoomTmpA[2] = cosE * sinB * ez + cosE * cosB * nz + sinE * uz;

    // up(world) = -sinE·sinB·east - sinE·cosB·north + cosE·up
    _zoomTmpB[0] = -sinE * sinB * ex - sinE * cosB * nx + cosE * ux;
    _zoomTmpB[1] = -sinE * sinB * ey - sinE * cosB * ny + cosE * uy;
    _zoomTmpB[2] = -sinE * sinB * ez - sinE * cosB * nz + cosE * uz;

    // nadir 退化：elev ≈ -π/2 时 cosE ≈ 0，up 变零向量。
    // 此时 up 必须包含 bearing 信息，否则 heading 会被重置为 0。
    // 对标 Cesium setView3D：使用 HeadingPitchRoll 四元数保留 heading。
    // nadir 下 up = -sin(bearing)*east + cos(bearing)*north（绕 down 轴旋转 bearing）
    if (Math.abs(cosE) < 1e-10) {
        _zoomTmpB[0] = -sinB * ex + cosB * nx;
        _zoomTmpB[1] = -sinB * ey + cosB * ny;
        _zoomTmpB[2] = -sinB * ez + cosB * nz;
    }

    // 3. 写入相机——position 不变，只更新 direction/up/right
    camera3D.setPositionDirectionUp(camPos, _zoomTmpA, _zoomTmpB);
}

// ═══════════════════════════════════════════════════════════════
// _handleZoomRotatingSimple — sub-path A（对标 Cesium SSCC:913-939）
//
// height >= 1,000,000m 或相机几乎水平时的简单旋转缩放。
// 计算 screenCenter↔anchor 之间的角度，按 distance 比例旋转相机。
// camera.rotate 同时旋转 position + direction + up → 保持姿态一致。
// ═══════════════════════════════════════════════════════════════

function _handleZoomRotatingSimple(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    distance: number,
    centerHit: Float64Array,
): void {
    // positionNormal = normalize(centerHit)（屏幕中心球面交点的径向方向）
    v3Normalize(_zoomPosNormal, centerHit);
    // pickedNormal = normalize(zoomWorldPosition)（光标锚点的径向方向）
    v3Normalize(_zoomPickNormal, state.zoomWorldPosition!);

    const dotProduct = v3Dot(_zoomPickNormal, _zoomPosNormal);

    // 点积 ≤ 0 表示两点在球体对侧，≥ 1 表示重合——均无法定义旋转轴
    if (dotProduct <= 0 || dotProduct >= 1) { return; }

    // 两点间的角度
    const angle = Math.acos(clamp(dotProduct, -1, 1));

    // 旋转轴 = cross(pickedNormal, positionNormal)，垂直于两点所在的大圆平面
    v3Cross(_zoomRotAxis, _zoomPickNormal, _zoomPosNormal);
    v3Normalize(_zoomRotAxis, _zoomRotAxis);

    // denom 决定旋转比例的分母（对标 Cesium SSCC:932-936）
    //   大角度（> 20°）：用 height * 0.75，减小旋转幅度避免过冲
    //   小角度（≤ 20°）：用 height - distance，线性缩小
    const alt = camera3D.getPosition().alt;
    const denom = Math.abs(angle) > ZOOM_ANGLE_THRESHOLD
        ? alt * 0.75
        : alt - distance;
    const scalar = distance / denom;

    // camera.rotate 同时旋转 position + direction + up（对标 Cesium camera.rotate）
    camera3D.rotate(_zoomRotAxis, angle * scalar);
}

// ═══════════════════════════════════════════════════════════════
// _handleZoomRotatingFull — sub-path B（完全对标 Cesium SSCC:762-911）
//
// height < 1,000,000m 且相机朝向地表时的**完整球面旋转缩放**。
//
// 核心算法：
//   1. 在 camera-target 平面内用球面正弦定律求旋转角 beta
//   2. 构建 up/right/forward 旋转基底
//   3. 沿大圆路径移动 camera position 和 center 参考点
//   4. 重算 direction = normalize(center - position)
//   5. setPositionDirectionUp 直接写入相机向量
//
// 这是 Cesium handleZoom 中最精确的路径。
// ═══════════════════════════════════════════════════════════════

function _handleZoomRotatingFull(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    distance: number,
    _centerHit: Float64Array,
): void {
    const camPos = camera3D.getPositionECEF();
    const camDir = camera3D.getDirection();
    const target = state.zoomWorldPosition!;

    // ─── center = cameraPosition + forward * 1000（对标 Cesium SSCC:775-782）───
    // 沿视线前方 1000m 处的参考点，用于后续重算 direction。
    v3Copy(_zoomForward, camDir);
    v3Scale(_zoomTmpA, _zoomForward, 1000);
    v3Add(_zoomCenter, camPos, _zoomTmpA);

    // ─── positionToTarget = target - cameraPosition（对标 SSCC:784-788）───
    v3Sub(_zoomPosToTarget, target, camPos);
    v3Normalize(_zoomPosToTargetNorm, _zoomPosToTarget);

    // ─── 检查 target 和 camera 是否在椭球同侧（对标 SSCC:769-773）───
    v3Normalize(_zoomUp, camPos);    // cameraPositionNormal
    v3Normalize(_zoomTmpA, target);  // targetNormal
    if (v3Dot(_zoomTmpA, _zoomUp) < 0) { return; }

    // ─── alpha（对标 SSCC:790-800）───
    // alpha = acos(-dot(cameraPositionNormal, positionToTargetNormal))
    // 相机径向与 camera→target 方向之间的角度补角
    const alphaDot = v3Dot(_zoomUp, _zoomPosToTargetNorm);
    if (alphaDot >= 0) {
        // 已 zoom 过目标点（camera→target 方向朝外而非朝地表）→ invalidate
        state.zoomMouseStartX = -1;
        return;
    }
    const alpha = Math.acos(clamp(-alphaDot, -1, 1));

    // ─── 距离参数（对标 SSCC:801-805）───
    const cameraDistance = v3Length(camPos);
    const targetDistance = v3Length(target);
    const remainingDistance = cameraDistance - distance;
    const positionToTargetDistance = v3Length(_zoomPosToTarget);

    // ─── 球面正弦定律（对标 SSCC:807-821）───
    // 在 camera-center-target 球面三角形中：
    //   gamma = 当前 camera→target 对应的球面角
    //   delta = 缩放后 camera→target 对应的球面角
    //   beta = gamma - delta + alpha = 相机需要旋转的大圆角度
    const sinAlpha = Math.sin(alpha);
    const gamma = Math.asin(clamp(
        (positionToTargetDistance / targetDistance) * sinAlpha, -1, 1,
    ));
    const delta = Math.asin(clamp(
        (remainingDistance / targetDistance) * sinAlpha, -1, 1,
    ));
    const beta = gamma - delta + alpha;

    // ─── 构建旋转基底（对标 SSCC:823-832）───
    // up = normalize(cameraPosition)（径向方向，已在 _zoomUp 中）
    // right = normalize(cross(positionToTargetNormal, up))（旋转轴，⊥ camera-target 平面）
    v3Cross(_zoomRight, _zoomPosToTargetNorm, _zoomUp);
    v3Normalize(_zoomRight, _zoomRight);
    // forward = normalize(cross(up, right))（大圆切线方向）
    v3Cross(_zoomForward, _zoomUp, _zoomRight);
    v3Normalize(_zoomForward, _zoomForward);

    // ─── 移动 center 参考点（对标 SSCC:834-839）───
    // center = normalize(center) * (|center| - distance)
    const centerMag = v3Length(_zoomCenter);
    v3Normalize(_zoomTmpA, _zoomCenter);
    v3Scale(_zoomCenter, _zoomTmpA, centerMag - distance);

    // ─── 移动 camera position 到新半径（对标 SSCC:840-845）───
    // cameraPosition = normalize(camPos) * remainingDistance
    v3Normalize(_zoomTmpA, camPos);
    v3Scale(_zoomCamPos, _zoomTmpA, remainingDistance);

    // ─── 沿大圆位移 camera（对标 SSCC:847-866）───
    // pMid = ((cos(β)-1) * up + sin(β) * forward) * remainingDistance
    const cosBeta = Math.cos(beta);
    const sinBeta = Math.sin(beta);
    v3Scale(_zoomTmpA, _zoomUp, cosBeta - 1);
    v3Scale(_zoomTmpB, _zoomForward, sinBeta);
    v3Add(_zoomPan, _zoomTmpA, _zoomTmpB);
    v3Scale(_zoomPan, _zoomPan, remainingDistance);
    v3Add(_zoomCamPos, _zoomCamPos, _zoomPan);

    // ─── 重新计算 up 和 forward 用于 center 位移（对标 SSCC:868-872）───
    v3Normalize(_zoomUp, _zoomCenter);
    v3Cross(_zoomForward, _zoomUp, _zoomRight);
    v3Normalize(_zoomForward, _zoomForward);

    // ─── 沿大圆位移 center（对标 SSCC:874-892）───
    // cMid = ((cos(β)-1) * up + sin(β) * forward) * |center|
    v3Scale(_zoomTmpA, _zoomUp, cosBeta - 1);
    v3Scale(_zoomTmpB, _zoomForward, sinBeta);
    v3Add(_zoomCMid, _zoomTmpA, _zoomTmpB);
    v3Scale(_zoomCMid, _zoomCMid, v3Length(_zoomCenter));
    v3Add(_zoomCenter, _zoomCenter, _zoomCMid);

    // ─── 更新相机（对标 SSCC:894-910）───
    // direction = normalize(center - cameraPosition)  ← 这是修复 bug 的关键！
    v3Sub(_zoomDir, _zoomCenter, _zoomCamPos);
    v3Normalize(_zoomDir, _zoomDir);

    // right = cross(direction, camera.up)
    // up = cross(right, direction)
    // 使用当前 camera.up 作为参考方向，由 setPositionDirectionUp 内部重正交化
    v3Cross(_zoomRight, _zoomDir, camera3D.getUp());
    v3Normalize(_zoomRight, _zoomRight);
    v3Cross(_zoomUp, _zoomRight, _zoomDir);
    v3Normalize(_zoomUp, _zoomUp);

    // 直接写入相机 position + direction + up（对标 Cesium SSCC:897-908）
    camera3D.setPositionDirectionUp(_zoomCamPos, _zoomDir, _zoomUp);
}

// ═══════════════════════════════════════════════════════════════
// handleZoom — 核心缩放逻辑（完全对标 Cesium SSCC:559-983 的 SCENE3D 路径）
//
// 五个阶段：
//   Phase 1: 计算缩放量 distance
//   Phase 2: 首次滚轮 pick 光标锚点
//   Phase 3: 旋转缩放（三个子路径 A/B/C）
//   Phase 4: 最终移动
//   Phase 5: 恢复 HPR 一致性
// ═══════════════════════════════════════════════════════════════

function handleZoom(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    scrollDelta: number,
    cursorSX: number,
    cursorSY: number,
    distanceMeasure: number,
    unitPosDotDir: number,
    pickGlobe: (x: number, y: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
    minimumZoomDistance: number,
    centerHit: Float64Array | null,
    anchorConstraint: CameraAnchorConstraint,
    anchorStorage: Float64Array,
    /** Cesium handleZoom starts by capturing HPR and restores it after sphere-path zoom. */
    originalBearing: number,
    originalPitch: number,
    originalRoll: number,
): void {
    // ━━━━ Phase 1: 计算缩放量 distance（对标 Cesium handleZoom:567-616）━━━━

    // 保留倾斜视角的速率因子。该因子只调节速度，不能降低物理碰撞下限。
    const approachingSurface = scrollDelta > 0;
    const percentage = clamp(Math.abs(unitPosDotDir), 0.25, 1.0);
    const rateReference = approachingSurface ? minimumZoomDistance * percentage : 0;
    const zoomRate = clamp(ZOOM_FACTOR * (distanceMeasure - rateReference), MIN_ZOOM_RATE, MAX_ZOOM_RATE);

    // 仅允许向前步长消耗剩余净空；双向对称钳制单帧移动比率，避免快速右键上拖或滚轮过冲。
    const rangeWindowRatio = clamp(
        scrollDelta / Math.max(1, getViewport().height),
        -MAXIMUM_MOVEMENT_RATIO,
        MAXIMUM_MOVEMENT_RATIO,
    );
    const step = zoomRate * rangeWindowRatio;
    const distance = approachingSurface ? Math.min(step, Math.max(0, distanceMeasure - minimumZoomDistance)) : step;

    // ━━━━ Phase 2: 首次滚轮 pick 锚点（对标 Cesium handleZoom:627-677）━━━━

    // sameStartPosition：光标位置是否与上一帧相同（2px 阈值）
    const sameStartPosition =
        Math.abs(cursorSX - state.zoomMouseStartX) < 2 &&
        Math.abs(cursorSY - state.zoomMouseStartY) < 2;

    let zoomingOnVector = state.zoomingOnVector;
    let rotatingZoom = state.rotatingZoom;

    if (!sameStartPosition) {
        // 光标位置变化——重新 pick 锚点
        state.zoomMouseStartX = cursorSX;
        state.zoomMouseStartY = cursorSY;

        // 在光标位置 pick 球面交点作为缩放锚点
        const pickedRaw = pickGlobe(cursorSX, cursorSY);
        if (pickedRaw) {
            v3Copy(anchorStorage, pickedRaw);
            state.zoomWorldPosition = anchorStorage;
            state.useZoomWorldPosition = true;
        } else {
            state.useZoomWorldPosition = false;
        }

        zoomingOnVector = state.zoomingOnVector = false;
        rotatingZoom = state.rotatingZoom = false;
    }

    // 未 pick 到锚点 → 简单沿视线方向缩放（对标 Cesium handleZoom:674-677）
    if (!state.useZoomWorldPosition) {
        camera3D.zoomIn(distance);
        return;
    }

    // Cesium 的 SCENE3D 缩放在每一帧都先使用 camera→target 作为移动方向，
    // 不会把视口中心的地表命中点交给姿态恢复。中心射线与 camera.direction
    // 重合时，曲面锚点没有唯一旋转轴；必须在 capture 前直接 zoomIn，避免
    // zoom3D 末尾的 anchorConstraint.restore() 将数值误差放大成 roll 跳变。
    const viewportCenter = getViewport();
    const cursorIsViewportCenter =
        Math.abs(cursorSX - viewportCenter.width * 0.5) < 2 &&
        Math.abs(cursorSY - viewportCenter.height * 0.5) < 2;
    const camPos = camera3D.getPositionECEF();
    v3Sub(_zoomRayDir, state.zoomWorldPosition!, camPos);
    v3Normalize(_zoomRayDir, _zoomRayDir);
    if (cursorIsViewportCenter || v3Dot(_zoomRayDir, camera3D.getDirection()) > 1.0 - 1e-10) {
        camera3D.zoomIn(distance);
        state.zoomingOnVector = false;
        state.rotatingZoom = false;
        return;
    }

    // 在所有位置变化之前保存相机局部射线；朝向校正由 zoom3D 在移动后统一完成。
    anchorConstraint.capture(state.zoomWorldPosition);

    // ━━━━ Phase 3: 旋转缩放（对标 Cesium handleZoom:681-943 SCENE3D）━━━━

    let zoomOnVector = false;
    const alt = camera3D.getPosition().alt;

    if (alt < ROTATING_ZOOM_HEIGHT) {
        rotatingZoom = true;
    }

    if (!sameStartPosition || rotatingZoom) {
        // ─── SCENE3D 路径（对标 Cesium handleZoom:727-941）───
        const camPos = camera3D.getPositionECEF();
        v3Normalize(_zoomTmpA, camPos); // cameraPositionNormal

        if (alt < LOW_ALT_HORIZONTAL_HEIGHT &&
            Math.abs(v3Dot(camera3D.getDirection(), _zoomTmpA)) < 0.6) {
            // 低空 + 相机几乎水平 → zoomOnVector 回退（对标 SSCC:732-739）
            zoomOnVector = true;
        } else if (!centerHit) {
            // 屏幕中心未命中球面 → zoomOnVector 回退（对标 SSCC:753-754）
            zoomOnVector = true;
        } else if (alt < HIGH_PRECISION_ZOOM_HEIGHT) {
            // ─── 低空路径（对标 SSCC:755-912）───
            if (v3Dot(camera3D.getDirection(), _zoomTmpA) >= -0.5) {
                // 相机几乎水平（dot ≥ -0.5）→ zoomOnVector（对标 SSCC:760-761）
                zoomOnVector = true;
            } else {
                // ★ Sub-path B: 完整球面旋转缩放（对标 SSCC:762-911）
                // Sub-path B 自己处理 position + direction + up，然后 return 提前退出。
                // 对标 Cesium SSCC:910-911 的 camera.setView + return。
                _handleZoomRotatingFull(camera3D, state, distance, centerHit);
                // Sub-path B 在 return 前必须恢复 HPR（对标 Cesium SSCC:910 setView）
                camera3D.setHeadingPitchRoll(originalBearing, originalPitch, originalRoll);
                return;
            }
        } else {
            // ─── 中高空路径（对标 SSCC:913-939）───
            // ★ Sub-path A: 简单旋转缩放
            _handleZoomRotatingSimple(camera3D, state, distance, centerHit);
        }

        state.rotatingZoom = !zoomOnVector;
    }

    // ━━━━ Phase 4: 最终移动（对标 Cesium handleZoom:946-978）━━━━

    if ((!sameStartPosition && zoomOnVector) || zoomingOnVector) {
        // Sub-path C: 沿 camera→anchor 方向线性移动（对标 Cesium handleZoom:946-978）
        //
        // Cesium 在此处会将 _zoomWorldPosition 投影回屏幕再取 pickRay，
        // 但我们简化为直接计算 camera→anchor 方向——效果等价：
        // 当 sameStartPosition 时 anchor 不变，camera 方向一致。
        const camPos = camera3D.getPositionECEF();
        v3Sub(_zoomRayDir, state.zoomWorldPosition!, camPos);
        v3Normalize(_zoomRayDir, _zoomRayDir);
        camera3D.moveAlongDirection(_zoomRayDir, distance);

        state.zoomingOnVector = true;
    } else {
        // 沿视线方向移动（对标 Cesium handleZoom:976-978）
        // ⚠ Cesium 中此处无条件执行 camera.zoomIn(distance)。
        // Sub-path A (rotate) 只处理光标跟踪旋转，实际距离移动由 zoomIn 完成。
        // Sub-path B 已在上方 return 退出，不会重复移动。
        camera3D.zoomIn(distance);
    }

    // 不重建 ENU/HPR；zoom3D 中的相机约束以最短旋转消除位置估算和高度钳制的误差。
}

// ═══════════════════════════════════════════════════════════════
// tilt3DCore — 对标 Cesium tilt3DOnEllipsoid（SSCC:2467-2547）
//
// 核心机制（完全对标 Cesium 方案）：
//   1. 在屏幕中心 pick 枢轴点 → 构建 ENU（East-North-Up）局部坐标系
//   2. camera.setTransform(ENU) → 相机坐标切换到 ENU 局部空间
//   3. 在 ENU 空间中，constrainedAxis = UNIT_Z（局部 up），用 rotateRight/rotateUp
//      做 heading + pitch 旋转。rotateUp 内部的极点检测天然处理 nadir 约束：
//      - 当相机在 ENU 空间中处于"北极"（= 世界空间中正上方 = nadir 状态），
//        垂直拖拽被阻断，但水平旋转仍然生效 → 类似极点处旋转地球的效果
//   4. maximumTiltAngle = π/2 防止越过水平线
//   5. camera.restoreTransform() → 坐标回到 ECEF 世界空间
//
// 倾斜角范围：0°（nadir，垂直向下看）→ 90°（水平看），不允许越过水平线。
// nadir 时继续向下拖拽 → 垂直分量被 rotateVertical 极点逻辑屏蔽，
// 但水平分量（rotateRight）始终生效 → 地球绕枢轴法线旋转。
// ═══════════════════════════════════════════════════════════════

function tilt3DCore(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    startSX: number, startSY: number,
    endSX: number, endSY: number,
    pickGlobe: (x: number, y: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
    minimumZoomDistance: number,
): void {
    const vp = getViewport();

    // 1. 防穿地：高度接近最小缩放距离时，禁止向地面方向继续拖拽
    //    对标 Cesium SSCC:2473-2479（endY - startY < 0 = 鼠标向上移动 = 试图压低相机）
    const alt = camera3D.getPosition().alt;
    const minHeight = minimumZoomDistance * 0.25;
    if (alt - minHeight - 1.0 < EPSILON3 &&
        (endSY - startSY) < 0) {
        return;
    }

    // 2. 确定枢轴：每帧用 Camera3D 的 Float64 向量做射线-球求交（对标 Cesium tilt3DOnEllipsoid）。
    //    Cesium 每帧重新计算枢轴——随着相机倾斜，视口中心在球面的交点会移动，
    //    始终围绕当前视口中心旋转可防止地球偏移出屏幕。
    //    ⚠ 不使用 pickGlobe（依赖 Float32 inverseVP，精度不够导致累积漂移），
    //    改为直接用 Camera3D 的 Float64 position+direction 做射线-球求交。
    const camPos = camera3D.getPositionECEF();
    const camDir = camera3D.getDirection();
    const tiltCenter = intersectWGS84Ray(camPos, camDir, _tiltCenterECEF);
    if (!tiltCenter) {
        if (alt <= MINIMUM_COLLISION_TERRAIN_HEIGHT ||
            !grazingWGS84Ray(camPos, camDir, _tiltCenterECEF)) {
            // 低空没有可见椭球枢轴时，与 Cesium 一样改为自由 look。
            look3DBetween(camera3D, startSX, startSY, endSX, endSY, getViewport);
            return;
        }
    }

    // 3. 在枢轴点构建 ENU 变换矩阵（对标 Cesium Transforms.eastNorthUpToFixedFrame）
    //    ENU 列主序：col0=east, col1=north, col2=up, col3=center
    eastNorthUpToFixedFrame(_tiltENUMat, _tiltCenterECEF);

    // 4. 保存相机当前的 constrainedAxis，然后切换到 ENU 局部空间
    //    对标 Cesium SSCC:2523-2533 的 setTransform + 临时修改 rotateFactor
    //    ⚠ getConstrainedAxis() 返回内部数组引用，setConstrainedAxis 会原地修改，
    //    所以必须先把旧值复制到独立缓冲 _tiltOldAxis，否则 restore 时旧值已被覆盖。
    const rawOldAxis = camera3D.getConstrainedAxis();
    let hasOldAxis = false;
    if (rawOldAxis) {
        _tiltOldAxis[0] = rawOldAxis[0];
        _tiltOldAxis[1] = rawOldAxis[1];
        _tiltOldAxis[2] = rawOldAxis[2];
        hasOldAxis = true;
    }

    // 切换到 ENU 空间：position/direction/up 变为 ENU 局部坐标
    camera3D.setTransform(_tiltENUMat);

    // 在 ENU 空间中 constrainedAxis = Z 轴（= 局部 up 方向）
    camera3D.setConstrainedAxis(UNIT_Z);

    // 5. 计算旋转量（对标 Cesium rotate3D SSCC:2025-2088 中的 NDC 归一化方案）
    //    ENU 下使用单位球：rotateFactor=1, rangeAdjustment=1
    const camPosLocal = camera3D.getPositionECEF(); // setTransform 后返回 ENU 局部位置
    const rho = v3Length(camPosLocal);


    // 旋转速率：与 Cesium 一致的 rho - 1 方案（ENU 下椭球半径 = 1）
    let rotateRate = 1.0 * (rho - 1.0);
    rotateRate = clamp(rotateRate, MIN_ROTATE_RATE, MAX_ROTATE_RATE);

    // 屏幕像素 → NDC 归一化比率
    let phiWindowRatio = (startSX - endSX) / vp.width;
    let thetaWindowRatio = (startSY - endSY) / vp.height;

    // 防抖：限制单帧最大移动比率（对标 Cesium SSCC:272 maximumMovementRatio）
    phiWindowRatio = Math.min(phiWindowRatio, MAXIMUM_MOVEMENT_RATIO);
    thetaWindowRatio = Math.min(thetaWindowRatio, MAXIMUM_MOVEMENT_RATIO);

    // 转换为弧度：水平满屏 = 360° 旋转，垂直满屏 = 180° 旋转
    const deltaPhi = rotateRate * phiWindowRatio * TWO_PI;
    let deltaTheta = rotateRate * thetaWindowRatio * Math.PI;

    // 6. maximumTiltAngle 约束（对标 Cesium SSCC:2070-2077）
    //    tilt = π - acos(dot(direction, constrainedAxis))
    //    - nadir（正下方看）：dot(dir, up) ≈ -1 → acos = π → tilt ≈ 0
    //    - 水平看：dot(dir, up) ≈ 0 → acos = π/2 → tilt ≈ π/2
    //    - MAXIMUM_TILT_ANGLE = π/2 → 不允许越过水平线
    const dir = camera3D.getDirection();
    const dotProduct = v3Dot(dir, UNIT_Z);
    const currentTilt = Math.PI - Math.acos(clamp(dotProduct, -1, 1));
    const tiltAfterDelta = currentTilt + deltaTheta;
    if (tiltAfterDelta > MAXIMUM_TILT_ANGLE) {
        // 将超出部分裁剪：deltaTheta 只允许把 tilt 推到 MAXIMUM_TILT_ANGLE
        deltaTheta -= (tiltAfterDelta - MAXIMUM_TILT_ANGLE);
    }

    // 7. 应用旋转
    //    rotateRight：绕 constrainedAxis（ENU Z 轴 = 地表 up）旋转 → heading 变化
    //    rotateUp：绕 tangent 旋转 → pitch 变化
    //    在 nadir 时，rotateUp 内部的极点检测（Camera3D._rotateUp）会：
    //      - 检测 normalize(position) ≈ constrainedAxis（北极 = nadir）
    //      - 阻断"向北极更深处"方向的旋转（= 阻止越过 nadir）
    //      - 允许"离开北极"方向的旋转（= 允许从 nadir 向水平倾斜）
    //    水平旋转 rotateRight 不受极点约束影响 → 始终生效 → nadir 时拖拽只旋转地球
    camera3D.rotateRight(deltaPhi);
    camera3D.rotateUp(deltaTheta);

    // 8. 恢复世界空间 + 恢复原 constrainedAxis
    camera3D.restoreTransform();
    // ENU 旋转会同时改变相机位置；大幅斜向拖拽可能把 ECEF 位置推入椭球。
    // 通过相机统一写入入口重新应用椭球碰撞下界，同时保留旋转后的姿态。
    camera3D.setPositionDirectionUp(
        camera3D.getPositionECEF(),
        camera3D.getDirection(),
        camera3D.getUp(),
    );
    camera3D.setConstrainedAxis(hasOldAxis ? _tiltOldAxis : null);
}

// ═══════════════════════════════════════════════════════════════
// tilt3D — 主分发（对标 Cesium SSCC:2422-2463）
// ═══════════════════════════════════════════════════════════════

function tilt3D(
    camera3D: Camera3D,
    state: GlobeInteractionState,
    startSX: number, startSY: number,
    endSX: number, endSY: number,
    pickGlobe: (x: number, y: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
    minimumZoomDistance: number,
): void {
    // Cesium 在超过碰撞地形阈值后使用椭球中心枢轴；近地面则使用
    // tilt3DOnTerrain 的地表/垂直双枢轴。两条路径的旋转顺序不同，
    // 不能用一个 ENU 简化分支覆盖，否则低空拖拽会放大地表透视误差。
    if (state.tiltOnEllipsoid || camera3D.getPosition().alt > MINIMUM_COLLISION_TERRAIN_HEIGHT) {
        state.tiltOnEllipsoid = true;
        tilt3DCore(camera3D, state, startSX, startSY, endSX, endSY,
                  pickGlobe, getViewport, minimumZoomDistance);
    } else {
        tilt3DOnTerrain(camera3D, state, startSX, startSY, endSX, endSY,
                       pickGlobe, getViewport);
    }
}

// ═══════════════════════════════════════════════════════════════
// createGlobeMouseHandlers — 主入口
// ═══════════════════════════════════════════════════════════════

/** 区分右键单击（保留上下文菜单）与右键拖拽缩放/倾斜（抑制上下文菜单）的最小位移阈值（CSS 像素）。 */
const RIGHT_DRAG_SUPPRESS_PX = 2;

export function createGlobeMouseHandlers(
    camera3D: Camera3D,
    opts: { enableRotate: boolean; enableZoom: boolean; enableTilt: boolean; minimumZoomDistance?: number },
    state: GlobeInteractionState,
    guard: { isDestroyed: () => boolean },
    pickGlobe: (sx: number, sy: number) => Float64Array | null,
    getViewport: () => { width: number; height: number },
    canvas: HTMLCanvasElement,
): {
    onMouseDown: (e: MouseEvent) => void;
    onMouseMove: (e: MouseEvent) => void;
    onMouseUp: (e: MouseEvent) => void;
    onWheel: (e: WheelEvent) => void;
    onContextMenu: (e: Event) => void;
} {
    const rect = () => canvas.getBoundingClientRect();
    // 生命周期跟随当前 Globe；避免两个实例交替滚轮时覆盖彼此的持久锚点。
    const anchorConstraint = createCameraAnchorConstraint(camera3D);
    const anchorStorage = new Float64Array(3);
    // 闭包内维护手势模式与右键拖拽距离，保持外部 GlobeInteractionState 结构兼容。
    let dragMode: 'none' | 'spin' | 'tilt' | 'zoom' = 'none';
    let zoomDragStartX = 0;
    let zoomDragStartY = 0;
    let zoomDragLastX = 0;
    let zoomDragLastY = 0;
    let rightDragDistancePx = 0;
    let suppressNextContextMenu = false;

    function onMouseDown(e: MouseEvent): void {
        if (guard.isDestroyed()) return;
        const r = rect();
        const sx = e.clientX - r.left;
        const sy = e.clientY - r.top;

        // ── 重置 zoom 状态（对标 Cesium：任何 mouseDown 都 invalidate 缩放锚点）──
        state.zoomMouseStartX = -1;
        state.zoomMouseStartY = -1;
        state.zoomWorldPosition = null;
        state.useZoomWorldPosition = false;
        state.zoomingOnVector = false;
        state.rotatingZoom = false;
        dragMode = 'none';

        const isMiddleTilt = e.button === 1;
        const isCtrlTilt = Boolean(e.ctrlKey) && (e.button === 0 || e.button === 2);

        if (e.button === 0 && !e.ctrlKey && opts.enableRotate) {
            // 左键：spin/pan（对标 Cesium LEFT_DRAG → rotate/pan）
            dragMode = 'spin';
            state.isDragging = true;
            state.dragButton = 0;
            state.spinStartScreenX = sx;
            state.spinStartScreenY = sy;
            state.spinLastScreenX = sx;
            state.spinLastScreenY = sy;
            state.spinning = false;
            state.rotating = false;
            state.looking = false;

            // 射线求交起始点
            const hit = pickGlobe(sx, sy);
            if (hit) {
                if (!state.spinStartECEF) {
                    state.spinStartECEF = new Float64Array(3);
                }
                state.spinStartECEF[0] = hit[0];
                state.spinStartECEF[1] = hit[1];
                state.spinStartECEF[2] = hit[2];
            } else {
                state.spinStartECEF = null;
            }
        } else if (e.button === 2 && !e.ctrlKey && opts.enableZoom) {
            // 右键拖拽：缩放（对标 Cesium RIGHT_DRAG → zoom3D，向下拖放大、向上拖缩小）
            dragMode = 'zoom';
            state.isDragging = true;
            state.dragButton = 2;
            zoomDragStartX = sx;
            zoomDragStartY = sy;
            zoomDragLastX = sx;
            zoomDragLastY = sy;
            rightDragDistancePx = 0;
            suppressNextContextMenu = false;
        } else if ((isMiddleTilt || isCtrlTilt) && opts.enableTilt) {
            // 中键或 Ctrl+左/右键：tilt（对标 Cesium MIDDLE_DRAG / CTRL+LEFT_DRAG / CTRL+RIGHT_DRAG → tilt3D）
            if (isMiddleTilt && typeof e.preventDefault === 'function') {
                e.preventDefault();
            } else if (e.button === 2) {
                rightDragDistancePx = 0;
                suppressNextContextMenu = false;
            }
            dragMode = 'tilt';
            state.isDragging = true;
            state.dragButton = e.button;
            state.tiltLastScreenX = sx;
            state.tiltLastScreenY = sy;
            state.tiltStartScreenX = sx;
            state.tiltStartScreenY = sy;
            state.tiltOnEllipsoid = false;
            // 首帧 tilt 时将确定枢轴，此处置 null 触发重新 pick
            state.tiltCenter = null;
        }
    }

    function onMouseMove(e: MouseEvent): void {
        if (guard.isDestroyed() || !state.isDragging || dragMode === 'none') return;
        const r = rect();
        const sx = e.clientX - r.left;
        const sy = e.clientY - r.top;

        if (dragMode === 'spin') {
            // 左键拖拽旋转地球
            spin3D(camera3D, state, sx, sy, pickGlobe, getViewport);
            state.spinLastScreenX = sx;
            state.spinLastScreenY = sy;
        } else if (dragMode === 'zoom') {
            // 右键垂直拖拽缩放：对标 Cesium handleZoom 符号约定（endY - startY > 0 向下拖放大）
            const dy = sy - zoomDragLastY;
            rightDragDistancePx += Math.hypot(sx - zoomDragLastX, dy);
            zoomDragLastX = sx;
            zoomDragLastY = sy;
            if (rightDragDistancePx >= RIGHT_DRAG_SUPPRESS_PX) {
                suppressNextContextMenu = true;
            }
            if (dy !== 0) {
                zoom3D(
                    camera3D,
                    state,
                    dy,
                    zoomDragStartX,
                    zoomDragStartY,
                    pickGlobe,
                    getViewport,
                    camera3D.effectiveMinAltitude,
                    anchorConstraint,
                    anchorStorage,
                );
            }
        } else if (dragMode === 'tilt') {
            if (state.dragButton === 2) {
                rightDragDistancePx += Math.hypot(sx - state.tiltLastScreenX, sy - state.tiltLastScreenY);
                if (rightDragDistancePx >= RIGHT_DRAG_SUPPRESS_PX) {
                    suppressNextContextMenu = true;
                }
            }
            // 中键 / Ctrl+拖拽倾斜旋转
            tilt3D(camera3D, state,
                   state.tiltLastScreenX, state.tiltLastScreenY,
                   sx, sy,
                   pickGlobe, getViewport,
                   // 倾斜与滚轮共用相机的有效净空约束。
                   camera3D.effectiveMinAltitude);
            state.tiltLastScreenX = sx;
            state.tiltLastScreenY = sy;
        }
    }

    function onMouseUp(_e: MouseEvent): void {
        if (guard.isDestroyed()) return;
        dragMode = 'none';
        state.isDragging = false;
        state.dragButton = -1;
        state.spinning = false;
        state.rotating = false;
        state.looking = false;
    }

    function onWheel(e: WheelEvent): void {
        if (guard.isDestroyed() || !opts.enableZoom) return;
        e.preventDefault();

        const r = rect();
        const sx = e.clientX - r.left;
        const sy = e.clientY - r.top;

        // 取反 deltaY：浏览器 deltaY>0 表示向后滚（远离用户），应缩小；
        // deltaY<0 表示向前滚（靠近用户），应放大。zoom3D 中正值=靠近球面，
        // 因此传入 -deltaY 使方向符合用户直觉。
        // 使用相机的有效下限，影像切换和纹理回退不改变滚轮约束。
        zoom3D(camera3D, state, -e.deltaY, sx, sy,
               pickGlobe, getViewport, camera3D.effectiveMinAltitude, anchorConstraint, anchorStorage);
    }

    function onContextMenu(e: Event): void {
        const rightDragging = state.isDragging && state.dragButton === 2;
        if (suppressNextContextMenu || rightDragging) {
            e.preventDefault();
            suppressNextContextMenu = false;
        }
    }

    return { onMouseDown, onMouseMove, onMouseUp, onWheel, onContextMenu };
}

// ═══════════════════════════════════════════════════════════════
// runMorph — 视图模式切换动画
// ═══════════════════════════════════════════════════════════════

export function runMorph(
    morphState: MorphState,
    target: '2d' | '25d' | '3d',
    durationMs: number,
    emit: (type: string, payload?: unknown) => void,
    isDestroyed: () => boolean,
): void {
    if (isDestroyed()) return;

    morphState.morphTarget = target;
    morphState.morphStartTime = performance.now();
    morphState.morphDuration = Math.max(durationMs, 16);
    morphState.morphing = true;

    // 简化：立即切换视图模式（后续可添加插值动画）
    morphState.viewMode = target;
    morphState.morphing = false;

    emit('morphcomplete', { mode: target });
}
