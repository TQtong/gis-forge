/**
 * @module preset-3d/globe-camera
 * @description
 * **Globe 专用相机数学**：在 `Camera3D` 之上构造透视 VP、RTE 与 ECEF 两套矩阵、上传 GPU uniform、以及 __DEV__ 下 EggShape 诊断。
 * 依赖 {@link import('./globe-buffers.ts')} 中模块级矩阵缓冲，调用须注意与 `computeGlobeCamera` 的时序（诊断依赖 `_tmpMat4A` 仍为投影矩阵）。
 *
 * @stability experimental
 */

declare const __DEV__: boolean | undefined;

import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import * as mat4d from '../../core/src/math/mat4d.ts';
import * as vec3d from '../../core/src/math/vec3d.ts';
import type { Camera3D } from '../../camera-3d/src/index.ts';
import type { GlobeCamera } from '../../globe/src/index.ts';
import {
    _cameraUniformData,
    _ecefCam64,
    _tmpMat4A,
    _tmpMat4B,
    _tmpMat4C,
    _tmpVec3A,
    _tmpVec3B,
    _tmpVec3C,
} from './globe-buffers.ts';
import { computeGlobeClipPlanes } from '../../core/src/geo/index.ts';
import type { GlobeGPURefs } from './globe-types.ts';

/** 同步视距计算的复用缓冲；返回的帧相机保存独立参数值。 */
const globeClipDistances = new Float64Array(3);

/** Actual projection plus the existing Globe camera contract, reusable by the frame owner. */
export interface GlobeFrameCamera extends GlobeCamera {
    /** Unjittered finite reversed projection, column-major Float64[16]. */
    readonly projectionMatrix: Float64Array;
}
/**
 * Allocate one reusable camera slot; computeGlobeCamera fills it before publication.
 * @returns Private storage for a staged or submitted frame.
 * @stability internal
 * @example const camera = createGlobeFrameCamera();
 */
export function createGlobeFrameCamera(): GlobeFrameCamera {
    return { projectionMatrix: mat4d.create(), vpMatrix: mat4d.create(), inverseVP_ECEF: mat4d.create(),
        inverseVP_RTE: mat4d.create(), cameraECEF: [0, 0, 0], center: [0, 0], zoom: 0, altitude: 0,
        horizonDist: 0, nearPlane: 0, farPlane: 0, fov: 0, viewportWidth: 0, viewportHeight: 0 };
}

/**
 * 根据 `Camera3D` 当前位置与 `CameraState` 计算椭球视线用 {@link GlobeCamera}。
 *
 * @param camera3D - 用于 `getPosition()` 取 Float64 精度经纬高
 * @param camState - 帧更新结果（含 `fov`、注视中心、`altitude` 等）
 * @param vp - CSS 视口（宽高用于 aspect）
 * @param out - 可复用相机槽；生产宿主使用两个槽保护最后提交的拾取帧
 * @returns 含 `vpMatrix`、`inverseVP_ECEF`（拾取）、`inverseVP_RTE`（天穹）、`horizonDist` 等
 *
 * @remarks
 * - RTE 视图：eye 在原点，target 为中心 ECEF 减相机 ECEF（Float64 差）。
 * - ECEF 视图：用于 `screenToGlobe` 反投影，与 RTE 共享同一透视矩阵 `_tmpMat4A`。
 */
export function computeGlobeCamera(
    camera3D: Camera3D,
    camState: CameraState,
    vp: Viewport,
    out: GlobeFrameCamera = createGlobeFrameCamera(),
): GlobeFrameCamera {
    const alt = camState.altitude;
    const fov = camState.fov;
    const aspect = vp.width / Math.max(vp.height, 1);

    computeGlobeClipPlanes(globeClipDistances, alt);
    const nearZ = camState.nearPlane ?? globeClipDistances[0];
    const farZ = camState.farPlane ?? globeClipDistances[1];
    const horizonDist = globeClipDistances[2];
    mat4d.perspectiveReversedZ(_tmpMat4A, fov, aspect, nearZ, farZ);

    // ─── 从 Camera3D 读取 ECEF 向量 ─────────────────────────
    // 直接使用 Camera3D 维护的 position/direction/up 四向量，
    // 而非从经纬度重新推导视线方向。
    // 这样 tilt3D / rotateUp / rotateRight 对 direction/up 的修改才能反映到渲染中。
    const camPosECEF = camera3D.getPositionECEF(); // Float64Array(3)
    const camDir = camera3D.getDirection();          // Float64Array(3) 单位向量
    const camUp = camera3D.getUp();                  // Float64Array(3) 单位向量

    // 填充 _ecefCam64 供其他模块使用
    _ecefCam64[0] = camPosECEF[0]; _ecefCam64[1] = camPosECEF[1]; _ecefCam64[2] = camPosECEF[2];

    const camECEFx: number = camPosECEF[0];
    const camECEFy: number = camPosECEF[1];
    const camECEFz: number = camPosECEF[2];

    // ─── RTE 视图矩阵：eye=origin，target=direction，up=camera.up ────
    // RTE（Relative To Eye）将相机置于原点，避免大 ECEF 坐标的精度问题。
    // 全程 Float64 计算，最后转 Float32 上传 GPU。
    vec3d.set(_tmpVec3A, 0, 0, 0);
    vec3d.set(_tmpVec3B, camDir[0], camDir[1], camDir[2]);
    vec3d.set(_tmpVec3C, camUp[0], camUp[1], camUp[2]);

    mat4d.lookAt(_tmpMat4B, _tmpVec3A, _tmpVec3B, _tmpVec3C);

    mat4d.multiply(_tmpMat4C, _tmpMat4A, _tmpMat4B);
    const vpMatrix = out.vpMatrix;
    mat4d.copy(vpMatrix, _tmpMat4C);

    // ─── ECEF 视图矩阵（用于 screenToGlobe 拾取）────────────
    // eye = cameraECEF, target = cameraECEF + direction, up = camera.up
    // 全程 Float64——不再需要 DIR_SCALE 技巧，Float64 精度足以表达 1m 偏移于 2.6×10⁷m 坐标上。
    vec3d.set(_tmpVec3A, camECEFx, camECEFy, camECEFz);
    vec3d.set(_tmpVec3B,
        camECEFx + camDir[0],
        camECEFy + camDir[1],
        camECEFz + camDir[2],
    );
    vec3d.set(_tmpVec3C, camUp[0], camUp[1], camUp[2]);
    mat4d.lookAt(_tmpMat4B, _tmpVec3A, _tmpVec3B, _tmpVec3C);
    mat4d.multiply(_tmpMat4C, _tmpMat4A, _tmpMat4B);

    const inverseVP_ECEF = out.inverseVP_ECEF;
    mat4d.invert(inverseVP_ECEF, _tmpMat4C);

    const inverseVP_RTE = out.inverseVP_RTE;
    mat4d.invert(inverseVP_RTE, vpMatrix);

    // Only scalar fields change; all four matrices and coordinate tuples keep their identity.
    out.projectionMatrix.set(_tmpMat4A);
    const target = out as { -readonly [K in keyof GlobeFrameCamera]: GlobeFrameCamera[K] };
    target.cameraECEF[0] = camECEFx; target.cameraECEF[1] = camECEFy; target.cameraECEF[2] = camECEFz;
    target.center[0] = camState.center[0]; target.center[1] = camState.center[1];
    target.zoom = camState.zoom; target.altitude = alt; target.horizonDist = horizonDist;
    target.nearPlane = nearZ; target.farPlane = farZ; target.fov = fov;
    target.viewportWidth = vp.width; target.viewportHeight = vp.height;
    return out;
}

/**
 * 将 `GlobeCamera` 与仿真时间写入复用数组，经 L1 Uploader 更新相机 Uniform。
 *
 * @param device - 当前 GPU 设备，保留既有调用签名
 * @param gc - 本帧 `computeGlobeCamera` 结果
 * @param refs - 需含相机 Uniform 句柄及本设备代次的 L1 服务
 * @param sunDir - 同一仿真时刻计算的地心 ECEF 太阳单位方向
 *
 * @remarks
 * 深度完全由有限反向投影产生；旧对数系数字段保留为零填充以保持 Uniform 布局。
 */
export function updateGlobeCameraUniforms(
    device: GPUDevice,
    gc: GlobeCamera,
    refs: GlobeGPURefs,
    sunDir: ArrayLike<number>,
): void {
    if (!refs.cameraUniformHandle || !refs.resources) { return; }

    // Sun/Moon/star time conversion is evaluated once by the frame owner. The
    // uploader only serializes that result, keeping all effects on one instant.
    _cameraUniformData.set(gc.vpMatrix, 0);
    _cameraUniformData[16] = gc.cameraECEF[0];
    _cameraUniformData[17] = gc.cameraECEF[1];
    _cameraUniformData[18] = gc.cameraECEF[2];
    _cameraUniformData[19] = gc.altitude;
    // sunDir 已经是归一化的 ECEF 方向向量（单位球面上的点）
    _cameraUniformData[20] = sunDir[0];
    _cameraUniformData[21] = sunDir[1];
    _cameraUniformData[22] = sunDir[2];
    _cameraUniformData[23] = 0;

    // CPU 双精度相减后才转换为 GPU float，避免 ECEF 大数抵消造成伪运动。
    refs.frameRenderer?.writeMotionUniforms(_cameraUniformData, gc.vpMatrix, gc.cameraECEF);
    refs.resources.uploader.writeUniform(refs.cameraUniformHandle, _cameraUniformData);
}
