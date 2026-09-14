// Finite WebGPU Reversed-Z frustum: left/right/bottom/top/physical near/physical far.
import type { BBox2D, BBox3D } from './bbox.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';

/** Float32 plane [a,b,c,d], inward unit normal. */
export type Vec4f = Float32Array;
/** Float32 point. */
export type Vec3f = Float32Array;
/** Column-major Float32 matrix. */
export type Mat4f = Float32Array;
/** Six normalized planes in left/right/bottom/top/near/far order. */
export type Frustum = Vec4f[];
/** Number of clipping planes of a finite projection. */
const PLANE_COUNT = 6;

/**
 * Validate or write normalized plane coefficients without allocating a temporary vector.
 * @param out Four-element destination.
 * @param a X normal coefficient.
 * @param b Y normal coefficient.
 * @param c Z normal coefficient.
 * @param d Plane offset.
 * @param write False for validation; true for the already-validated commit pass.
 * @example normalizeInto(plane, 0, 0, -2, -4, true);
 */
function normalizeInto(out: Vec4f, a: number, b: number, c: number, d: number, write: boolean): void {
    // hypot avoids overflow/underflow when the homogeneous matrix is uniformly scaled.
    const length = Math.hypot(a, b, c);
    const nx = a / length, ny = b / length, nz = c / length, offset = d / length;
    if (!(length > 0) || !Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz) ||
        !Number.isFinite(Math.fround(offset))) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
            'Finite frustum plane must have a nonzero normal and representable coefficients.', { a, b, c, d });
    }
    if (write) { out[0] = nx; out[1] = ny; out[2] = nz; out[3] = offset; }
}

/**
 * Normalize a finite nonzero plane in place; no epsilon may discard a small valid normal.
 * @param plane Four-element Float32 plane; unchanged on failure.
 * @returns The same plane.
 * @example normalizePlane(new Float32Array([0, 0, 1e-10, 1]));
 * @stability stable
 */
export function normalizePlane(plane: Vec4f): Vec4f {
    if (!plane || plane.length < 4) throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
        'Plane destination needs four coefficients.', {});
    normalizeInto(plane, plane[0], plane[1], plane[2], plane[3], true);
    return plane;
}

/**
 * Write the six physical planes of a finite reversed view-projection matrix, without allocations.
 * @param out Six distinct four-element Float32 destinations, disjoint from vp.
 * @param vp Column-major Float32/Float64 finite Reversed-Z matrix.
 * @returns out; invalid inputs leave every destination unchanged.
 * @example writeReversedFrustumPlanes(cachedPlanes, camera.vpMatrix);
 * @stability stable
 */
export function writeReversedFrustumPlanes(out: Frustum, vp: Float32Array | Float64Array): Frustum {
    if (!vp || vp.length < 16 || !out || out.length !== PLANE_COUNT) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Frustum needs a matrix and six plane destinations.', {});
    }
    for (let i = 0; i < 16; i++) if (!Number.isFinite(vp[i])) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Frustum matrix must be finite.', { index: i });
    }
    for (let i = 0; i < PLANE_COUNT; i++) {
        const plane = out[i];
        if (!(plane instanceof Float32Array) || plane.length < 4) throw new GeoForgeError(
            GeoForgeErrorCode.INVALID_PROJECTION, 'Each frustum plane requires four Float32 coefficients.', { index: i });
        // Prevent an output write from changing coefficients that later planes still need.
        if (plane.buffer === vp.buffer && plane.byteOffset < vp.byteOffset + 16 * vp.BYTES_PER_ELEMENT &&
            plane.byteOffset + 16 > vp.byteOffset) throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
                'Frustum destinations must not overlap the source matrix.', { index: i });
        for (let j = 0; j < i; j++) if (plane.buffer === out[j].buffer &&
            plane.byteOffset < out[j].byteOffset + 16 && plane.byteOffset + 16 > out[j].byteOffset) {
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Frustum destinations must not overlap.', { index: i });
        }
    }
    // Validate every normalized plane first; only the second pass publishes the complete frustum.
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < PLANE_COUNT; i++) {
        const row = i < 2 ? 0 : i < 4 ? 1 : 2;
        const sign = i < 4 ? (i % 2 === 0 ? 1 : -1) : (i === 4 ? -1 : 1);
        const base = i === 5 ? 0 : 1;
        // Near is w-z>=0; far is z>=0. The side half-spaces are unchanged by depth reversal.
        normalizeInto(out[i], base * vp[3] + sign * vp[row], base * vp[7] + sign * vp[row + 4],
            base * vp[11] + sign * vp[row + 8], base * vp[15] + sign * vp[row + 12], pass === 1);
    }
    return out;
}

/**
 * Extract finite reversed frustum planes; retain the original allocating convenience entry.
 * @param vp Column-major finite Reversed-Z matrix.
 * @param out Optional cached destinations; hot paths should use writeReversedFrustumPlanes.
 * @returns Planes in left/right/bottom/top/near/far order.
 * @example const planes = extractPlanes(vpMatrix);
 * @stability stable
 */
export function extractPlanes(vp: Mat4f | Float64Array, out?: Frustum): Frustum {
    const planes = out ?? Array.from({ length: PLANE_COUNT }, () => new Float32Array(4));
    return writeReversedFrustumPlanes(planes, vp);
}

/**
 * 测试轴对齐包围盒（AABB）是否与视锥体相交。
 * 使用"正顶点/负顶点"优化：对每个平面只测试 AABB 离平面最远的角点。
 *
 * 支持 BBox2D（z 范围默认 [-Infinity, Infinity]）和 BBox3D。
 *
 * @param planes - 视锥体的 6 个归一化平面
 * @param bbox - 轴对齐包围盒
 * @returns true 表示可能可见（相交或包含），false 表示完全在视锥体外
 *
 * @example
 * const visible = intersectsBBox(frustumPlanes, tileBBox);
 * if (!visible) skipRendering(tile);
 */
export function intersectsBBox(planes: Frustum, bbox: BBox2D | BBox3D): boolean {
    // 确定 Z 范围：BBox3D 有 minAlt/maxAlt，BBox2D 默认全范围
    const minZ = 'minAlt' in bbox ? bbox.minAlt : -1e10;
    const maxZ = 'maxAlt' in bbox ? bbox.maxAlt : 1e10;

    // 提取 AABB 的 min/max（与视锥体平面法线方向对齐使用）
    const minX = bbox.west;
    const maxX = bbox.east;
    const minY = bbox.south;
    const maxY = bbox.north;

    // 对每个平面执行"正顶点"测试
    for (let i = 0; i < 6; i++) {
        const plane = planes[i];
        const a = plane[0], b = plane[1], c = plane[2], d = plane[3];

        // 正顶点（p-vertex）：在法线方向上离平面最远的 AABB 角点
        // 如果法线分量为正则取 max，否则取 min
        const px = a >= 0 ? maxX : minX;
        const py = b >= 0 ? maxY : minY;
        const pz = c >= 0 ? maxZ : minZ;

        // 若正顶点在平面负侧（距离 < 0），则 AABB 完全在该平面外
        if (a * px + b * py + c * pz + d < 0) {
            return false;
        }
    }

    // 所有平面测试通过，AABB 至少部分可见
    return true;
}

/**
 * 测试球体是否与视锥体相交。
 * 对每个平面计算球心到平面的有符号距离，若距离 < -radius 则球体完全在外。
 *
 * @param planes - 视锥体的 6 个归一化平面
 * @param center - 球心坐标 [x, y, z]
 * @param radius - 球体半径（正值）
 * @returns true 表示球体可能可见
 *
 * @example
 * const visible = intersectsSphere(frustumPlanes, [0, 0, 0], 100);
 */
export function intersectsSphere(planes: Frustum, center: Vec3f, radius: number): boolean {
    const cx = center[0], cy = center[1], cz = center[2];

    for (let i = 0; i < 6; i++) {
        const plane = planes[i];
        // 球心到平面的有符号距离（归一化平面下等于欧几里得距离）
        const dist = plane[0] * cx + plane[1] * cy + plane[2] * cz + plane[3];
        // 若球心在平面外侧超过半径距离，则球体完全不可见
        if (dist < -radius) {
            return false;
        }
    }

    // 所有平面测试通过
    return true;
}

/**
 * 测试一个 3D 点是否在视锥体内。
 *
 * @param planes - 视锥体的 6 个归一化平面
 * @param point - 3D 点坐标 [x, y, z]
 * @returns true 表示点在视锥体内或边界上
 *
 * @example
 * const inside = containsPoint(frustumPlanes, [10, 20, 30]);
 */
export function containsPoint(planes: Frustum, point: Vec3f): boolean {
    const px = point[0], py = point[1], pz = point[2];

    for (let i = 0; i < 6; i++) {
        const plane = planes[i];
        // 点到平面的有符号距离
        const dist = plane[0] * px + plane[1] * py + plane[2] * pz + plane[3];
        // 若点在任一平面的外侧，则不在视锥体内
        if (dist < 0) {
            return false;
        }
    }

    // 所有平面测试通过，点在视锥体内
    return true;
}
