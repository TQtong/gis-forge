import * as vec3d from '../../core/src/math/vec3d.ts';
import type { Camera3D } from './Camera3D.ts';

/**
 * 单次相机移动的屏幕锚点约束；数据按实例持有，无 GPU 资源。
 * @stability internal
 */
export interface CameraAnchorConstraint {
    /**
     * 复制可见锚点及其相机局部射线；每次调用先清除之前的记录。
     * @param anchor - 当前相机坐标空间内的锚点；Globe 使用 Float64 ECEF 米。null 表示未命中。
     * @returns 有限、位于相机前方且不与相机重合时为 true。
     * @example constraint.capture(surfacePoint);
     * @stability internal
     */
    capture(anchor: Float64Array | null): boolean;
    /**
     * 消费记录，在移动及高度约束之后仅旋转朝向，恢复锚点的屏幕射线。
     * 投影参数及坐标空间必须与 capture 时一致；相机位置和高度不变。
     * @returns 有有效记录且校正成功时为 true；无记录或退化时不修改相机。
     * @example camera.zoomIn(100); constraint.restore();
     * @stability internal
     */
    restore(): boolean;
}

/**
 * 检查三维向量，避免退化输入污染相机姿态。
 * @param value - 待检查的向量。
 * @returns 前三个分量存在且均为有限数时为 true。
 * @example isFiniteVector(new Float64Array(3)); // true
 */
function isFiniteVector(value: Float64Array): boolean {
    return value.length >= 3 && Number.isFinite(value[0]) &&
        Number.isFinite(value[1]) && Number.isFinite(value[2]);
}

/**
 * 原地归一化射线，保留亚毫米 ECEF 差值，不使用 Float32 或任意距离阈值。
 * @param out - 输入及输出向量。
 * @returns 长度有限且严格大于零时为 true。
 * @example normalizeRay(ray);
 */
function normalizeRay(out: Float64Array): boolean {
    const length = Math.hypot(out[0], out[1], out[2]);
    if (!(length > 0) || !Number.isFinite(length)) return false;
    // 逐分量除法避免极短向量的倒数溢出。
    out[0] /= length;
    out[1] /= length;
    out[2] /= length;
    return true;
}

/**
 * 创建精确屏幕锚点约束。局部射线的 right/up/forward 分量决定透视屏幕坐标；
 * 移动后将该射线最短旋转到新位置通往锚点的方向，即可保持原屏幕坐标。
 * 所有暂存数组只在创建时分配，capture/restore 不分配对象、不持有外部数组。
 * @param camera - 通过 look 原语仅旋转朝向的三维相机。
 * @returns 独立、一次消费的约束；随其宿主释放引用即可回收。
 * @example
 * const constraint = createCameraAnchorConstraint(camera);
 * constraint.capture(surfacePoint);
 * camera.zoomIn(100);
 * constraint.restore();
 * @stability internal
 */
export function createCameraAnchorConstraint(camera: Camera3D): CameraAnchorConstraint {
    const anchor = new Float64Array(3);
    const localRay = new Float64Array(3);
    const targetRay = new Float64Array(3);
    const screenRay = new Float64Array(3);
    const axis = new Float64Array(3);
    let captured = false;

    return {
        capture(point: Float64Array | null): boolean {
            captured = false;
            if (!point || !isFiniteVector(point)) return false;
            const position = camera.getPositionECEF();
            const right = camera.getRight(), up = camera.getUp(), direction = camera.getDirection();
            if (!isFiniteVector(position) || !isFiniteVector(right) ||
                !isFiniteVector(up) || !isFiniteVector(direction)) return false;

            // 先在 Float64 中相减再归一化，防止地球尺度的绝对坐标吞掉低空位移。
            vec3d.sub(targetRay, point, position);
            if (!normalizeRay(targetRay)) return false;
            vec3d.set(localRay, vec3d.dot(targetRay, right),
                vec3d.dot(targetRay, up), vec3d.dot(targetRay, direction));
            if (!(localRay[2] > 0) || !normalizeRay(localRay)) return false;

            // Picking 的结果可能是共享暂存数组；复制后调用者可立即复用它。
            vec3d.copy(anchor, point);
            captured = true;
            return true;
        },
        restore(): boolean {
            if (!captured) return false;
            captured = false;
            const position = camera.getPositionECEF();
            const right = camera.getRight(), up = camera.getUp(), direction = camera.getDirection();
            if (!isFiniteVector(position) || !isFiniteVector(right) ||
                !isFiniteVector(up) || !isFiniteVector(direction)) return false;

            // 高度钳制也会改变 position，因此必须读取最终位置再重建目标射线。
            vec3d.sub(targetRay, anchor, position);
            for (let i = 0; i < 3; i++) {
                screenRay[i] = right[i] * localRay[0] + up[i] * localRay[1] + direction[i] * localRay[2];
            }
            if (!normalizeRay(targetRay) || !normalizeRay(screenRay)) return false;

            vec3d.cross(axis, screenRay, targetRay);
            const sine = Math.hypot(axis[0], axis[1], axis[2]);
            const cosine = Math.max(-1, Math.min(1, vec3d.dot(screenRay, targetRay)));
            if (sine === 0 && cosine >= 0) return true;

            // 完全反向时旋转轴不唯一，选择与射线更正交的相机基向量，避免零叉积。
            if (sine === 0) {
                const basis = Math.abs(vec3d.dot(screenRay, right)) < Math.abs(vec3d.dot(screenRay, up)) ? right : up;
                vec3d.cross(axis, screenRay, basis);
            }
            if (!normalizeRay(axis)) return false;
            // Camera.look 的角度符号与右手轴角相反；atan2 保留微小漂移的精度。
            camera.look(axis, -Math.atan2(sine, cosine));
            return true;
        },
    };
}
