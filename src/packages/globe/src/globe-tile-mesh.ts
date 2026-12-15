/**
 * @module globe/globe-tile-mesh
 * @description 3D Globe 瓦片曲面细分（含裙边抗接缝）、RTE 顶点转换、覆盖瓦片算法
 *   （含 Horizon + Frustum 双裁剪）、屏幕→椭球面反投影。
 *   所有坐标计算可配置椭球体参数（默认 WGS84），与 Pipeline v2 §3-4 设计对齐。
 *
 * 设计要点：
 * - 瓦片网格使用 lat/lng 规则网格映射到椭球面
 * - Float64 存储 ECEF 位置（CPU 精度），RTE 转 Float32 后上传 GPU
 * - 极地退化三角形使用扇形替代
 * - 裙边（skirt）遮挡相邻瓦片接缝——无需两遍 draw call，额外 ~20% 顶点
 * - 椭球体参数化：所有函数接受可选 Ellipsoid 参数，默认 WGS84，支持月球/火星等天体
 * - 视口可见瓦片通过 screenToGlobe 射线-椭球体求交 + Horizon Cull + Frustum Cull 三重过滤
 *
 * @stability experimental
 */

import {
    WGS84_A,
    WGS84_B,
    WGS84_E2,
    surfaceNormal,
    haversineDistance,
} from '../../core/src/geo/ellipsoid.ts';
import type { Vec3d } from '../../core/src/geo/ellipsoid.ts';
import type { TilingScheme } from '../../core/src/geo/tiling-scheme.ts';
import type { TileCoord } from '../../core/src/types/tile.ts';
import { createObjectPool, GeoForgeError, GeoForgeErrorCode, type ObjectPool } from '../../core/src/infra/index.ts';
import {
    tileBoundsInto,
    tileCenterInto,
    touchesPole,
    tileKeyAuto,
} from '../../core/src/geo/tiling-scheme.ts';
import { writeReversedFrustumPlanes } from '../../core/src/math/frustum.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';

// ════════════════════════════════════════════════════════════════
// 常量
// ════════════════════════════════════════════════════════════════

/** 度转弧度乘数 */
const DEG2RAD = Math.PI / 180;

/** 弧度转度乘数 */
const RAD2DEG = 180 / Math.PI;

/** 圆周率 */
const PI = Math.PI;

/** 帧预算为 200 个 draw，地球表面最多占用 192 个，为天空与合成等 Pass 保留余量。 */
const MAX_GLOBE_TILES = 192;

/** 与 Globe3D 影像配置和 tileKeyAuto 兼容的最大网格层级。 */
const MAX_GLOBE_ZOOM = 24;

/**
 * 裙边深度因子：裙边高度 = ellipsoid.a × SKIRT_DEPTH_FACTOR。
 * 0.005 × 6378137 ≈ 31891m（约 32km），足以覆盖任何亚像素缝隙。
 * 值过大会导致裙边在低视角下可见，过小则无法遮挡接缝。
 */
const SKIRT_DEPTH_FACTOR = 0.005;

// ════════════════════════════════════════════════════════════════
// 椭球体参数化
// ════════════════════════════════════════════════════════════════

/**
 * 椭球体参数接口，描述旋转椭球体的几何形状。
 * 支持 WGS84（地球）、月球、火星等任意天体。
 *
 * @example
 * // WGS84 地球椭球体
 * const earth: Ellipsoid = { a: 6378137.0, b: 6356752.314245179, e2: 0.00669437999014 };
 *
 * @example
 * // 月球椭球体（IAU 2015）
 * const moon: Ellipsoid = { a: 1737400.0, b: 1737400.0, e2: 0.0 };
 */
export interface Ellipsoid {
    /** 长半轴（赤道半径），单位：米。定义值，无误差 */
    readonly a: number;
    /** 短半轴（极半径），单位：米。由 b = a × (1 - f) 推导 */
    readonly b: number;
    /** 第一偏心率的平方 e² = 2f - f²，无量纲。描述偏离正球体的程度 */
    readonly e2: number;
}

/**
 * WGS84 椭球体常量对象。
 * 参考来源：NIMA TR8350.2 (2000)，IERS Conventions (2010)。
 * 所有函数的 ellipsoid 参数默认值均指向此对象。
 */
export const WGS84_ELLIPSOID: Ellipsoid = {
    a: 6378137.0,
    b: 6356752.314245179,
    e2: 0.00669437999014,
};

// ════════════════════════════════════════════════════════════════
// 极地常量
// ════════════════════════════════════════════════════════════════

/**
 * Web Mercator（EPSG:3857）纬度极限（度）。
 * 超出此纬度的区域无法由 Mercator 瓦片覆盖——sin(85.05112878°) 使 Mercator Y 趋向无穷。
 * 数学推导：lat = 2·arctan(e^π) - π/2 ≈ 85.05112878°。
 * 极地冰盖网格从此纬度延伸到 ±90°。
 *
 * @stability stable
 */
export const MERCATOR_LAT_LIMIT = 85.05112878;

/**
 * 北极极点纬度（度），即极地冰盖网格的北向极限。
 *
 * @stability stable
 */
export const POLE_LAT_NORTH = 90.0;

/**
 * 南极极点纬度（度），即极地冰盖网格的南向极限。
 *
 * @stability stable
 */
export const POLE_LAT_SOUTH = -90.0;

/**
 * 极地冰盖网格的默认经向扇区数。
 * 64 扇区 → 每扇区 5.625°，在极冠外缘（85°纬度圆上）
 * 的弧长约 6378137 × cos(85°) × 5.625° × π/180 ≈ 54.7km，
 * 肉眼不可见锯齿。
 *
 * @stability experimental
 */
export const POLAR_CAP_SECTORS = 64;

/**
 * 极地冰盖网格的默认径向环数。
 * 8 环覆盖 5° 纬度跨度（85° → 90°），每环约 0.625°。
 * 在高纬度球面曲率变化较小，8 环足以近似为无缝曲面。
 *
 * @stability experimental
 */
export const POLAR_CAP_RINGS = 8;

/**
 * 判断给定瓦片是否为极地瓦片（北极或南极边缘行）。
 * 极地瓦片在 Web Mercator 网格中位于 y=0（北极边缘）或 y=numTiles-1（南极边缘）。
 *
 * @param z - 瓦片 zoom 级别（0, 1, 2, ...）
 * @param y - 瓦片行号（0 = 最北行）
 * @returns 若瓦片位于极地行则返回 true
 *
 * @example
 * isPolarTile(0, 0);   // true — zoom=0 只有 1 行，既是北极也是南极
 * isPolarTile(2, 0);   // true — 北极行
 * isPolarTile(2, 3);   // true — 南极行（numTiles=4, y=3）
 * isPolarTile(2, 1);   // false — 中纬度
 *
 * @stability stable
 */
export function isPolarTile(z: number, y: number): boolean {
    const numTiles = 1 << z;
    return y === 0 || y === numTiles - 1;
}

// ════════════════════════════════════════════════════════════════
// 类型定义
// ════════════════════════════════════════════════════════════════

/**
 * Globe 瓦片曲面网格（含裙边几何）。
 * positions 使用 Float64Array（ECEF 精度），normals/uvs 使用 Float32Array（GPU 精度足够）。
 * vertexCount 包含主网格和裙边顶点之和。
 */
export interface GlobeTileMesh {
    /** ECEF 坐标，Float64 紧凑排列 [x0,y0,z0, x1,y1,z1, ...]，每顶点 3 个分量 */
    readonly positions: Float64Array;
    /** 椭球面法线（球面近似），Float32 紧凑排列 */
    readonly normals: Float32Array;
    /** UV 纹理坐标，Float32 紧凑排列 [u0,v0, u1,v1, ...]，u∈[0,1] v∈[0,1] */
    readonly uvs: Float32Array;
    /** 三角形索引，CCW 正面朝外 */
    readonly indices: Uint32Array;
    /** 顶点总数 = 主网格 (segments+1)² + 裙边顶点 */
    readonly vertexCount: number;
    /** 索引总数（主网格 + 裙边三角形） */
    readonly indexCount: number;
    /** 包围球（ECEF 坐标），用于 Frustum Culling，涵盖主网格和裙边 */
    readonly boundingSphere: {
        readonly center: [number, number, number];
        readonly radius: number;
    };
}

/**
 * 3D Globe 瓦片标识——渲染调度用的完整标识。
 * v3 变更：常规层级使用数值键，高层级自动回退字符串键，并新增 schemeId。
 */
export interface GlobeTileID {
    /** 瓦片 zoom 级别 */
    readonly z: number;
    /** 瓦片列号 */
    readonly x: number;
    /** 瓦片行号 */
    readonly y: number;
    /** 安全缓存键；zoom≤17 为 number，更高 zoom 自动回退为 string。 */
    readonly key: number | string;
    /** 与相机注视点的大圆距离（米），用于排序 */
    readonly distToCamera: number;
    /** 方案 ID，轻量引用而非完整 TilingScheme 对象 */
    readonly schemeId: number;
}

/**
 * 将显示网格解析到指定影像层级，写入北向起算的祖先坐标和纹理子区域。
 * @param out 可复用的原生请求坐标。
 * @param uv 每次绘制的 Uniform 暂存，前四项为 u、v 偏移和缩放。
 * @param tile 几何瓦片，Geographic 方案可有两个根列。
 * @param level 指定的可用影像层级，不能高于几何层级。
 * @returns 成功返回原生坐标，非法层级、坐标或输出空间不足返回 null。
 * @example writeGlobeImageryRegion({x:0, y:0, z:0}, new Float32Array(4), tile, 2)
 * @stability internal
 */
export function writeGlobeImageryRegion(
    out: { -readonly [Key in keyof TileCoord]: TileCoord[Key] },
    uv: Float32Array, tile: GlobeTileID, level: number,
): TileCoord | null {
    if (!Number.isInteger(level) || level < 0 || level > tile.z || !Number.isInteger(tile.z)
        || tile.z > MAX_GLOBE_ZOOM || uv.length < 4 || !Number.isSafeInteger(tile.x)
        || !Number.isSafeInteger(tile.y) || tile.x < 0 || tile.y < 0) return null;

    // XYZ 与地理矩阵每细分一次行列数均翻倍。TMS 翻转只在网络 URL 边界进行。
    const scale = 2 ** (level - tile.z);
    out.z = level;
    out.x = Math.floor(tile.x * scale);
    out.y = Math.floor(tile.y * scale);

    // 直接相对最终就绪祖先求 UV，避免逐级回退时重复缩放。
    uv[0] = tile.x * scale - out.x;
    uv[1] = tile.y * scale - out.y;
    uv[2] = scale;
    uv[3] = scale;
    return out;
}

/**
 * 3D 相机状态子集——coveringTilesGlobe / screenToGlobe 所需的最小字段集合。
 * 与 core/types/viewport.ts 的 CameraState 兼容但不强制完整依赖。
 */
export interface GlobeCamera {
    /** Finite reversed near distance in metres. */
    readonly nearPlane: number;
    /** Finite reversed far distance in metres. */
    readonly farPlane: number;
    /** 视图投影矩阵（RTE 空间），Float64Array[16]，column-major；上传 GPU 时截断为 Float32 */
    readonly vpMatrix: Float64Array;
    /** 逆 VP 矩阵（ECEF 绝对空间版），Float64 精度——用于 screenToGlobe 射线反投影 */
    readonly inverseVP_ECEF: Float64Array;
    /** 逆 VP 矩阵（RTE 版），Float64 精度——用于大气/天穹 shader 射线方向计算 */
    readonly inverseVP_RTE: Float64Array;
    /** 相机 ECEF 坐标 [x, y, z]（米），Float64 精度 */
    readonly cameraECEF: [number, number, number];
    /** 注视点经纬度 [lng, lat]（度） */
    readonly center: [number, number];
    /** 连续 zoom 级别 */
    readonly zoom: number;
    /** 相机海拔（米） */
    readonly altitude: number;
    /** 地平线距离（米） */
    readonly horizonDist: number;
    /** 垂直 FOV（弧度） */
    readonly fov: number;
    /** 视口宽度（CSS 像素） */
    readonly viewportWidth: number;
    /** 视口高度（CSS 像素） */
    readonly viewportHeight: number;
    /**
     * 可选椭球体参数。
     * 默认 WGS84。设为月球/火星椭球体可渲染非地球天体。
     * 影响球面视锥、地平线裁剪和投影误差计算。
     */
    readonly ellipsoid?: Ellipsoid;
}

// ════════════════════════════════════════════════════════════════
// 模块级复用缓冲（避免每次调用分配）
// ════════════════════════════════════════════════════════════════

/** tessellateGlobeTile 内部 tileBoundsInto 独立缓冲，避免与模块级 _boundsBuf 冲突 */
const _tsBoundsBuf = new Float64Array(4);

/** localGeodeticToECEF / surfaceNormal 输出暂存 */
const _ecefBuf = new Float64Array(3) as Vec3d;

/** surfaceNormal 输出暂存 */
const _normalBuf = new Float64Array(3) as Vec3d;

/** 通用 Float64 暂存 3 分量 */
const _tmpVec3 = new Float64Array(3) as Vec3d;

// ════════════════════════════════════════════════════════════════
// Mercator UV 辅助函数
// ════════════════════════════════════════════════════════════════

/**
 * Mercator Y 投影值（代数优化版）。
 *
 * 标准公式：`ln(tan(φ) + sec(φ))`
 * 等价变换：`tan(φ) + sec(φ) = sin(φ)/cos(φ) + 1/cos(φ) = (sin(φ)+1)/cos(φ)`
 * 最终：`ln((sin(φ)+1) / cos(φ))`
 *
 * 优化点：当 sinLat / cosLat 已在调用方计算时（法线计算需要 sin/cos），
 * 直接传入避免重复 trig 调用。标准 `tan+sec` 需 4 次运算（tan+cos+div+log），
 * 此版本仅需 1 次加法 + 1 次除法 + 1 次 log = 3 次运算，且 sin/cos 复用后
 * 实际只有 1 次除法 + 1 次 log 的增量开销。
 *
 * 边界保护：
 * - cosLat → 0（lat → ±90°）时，(sin+1)/cos 趋向 +∞ 或 0/0。
 *   北极（sinLat≈+1）：(1+1)/0 → +∞ → log(+∞) = +∞。
 *   南极（sinLat≈-1）：(−1+1)/0 = 0/0 → NaN。
 * - 返回有限大哨兵值（±30.0），确保后续 clamp 到 [0,1] 正确工作。
 *   参考：mercatorY(85.051°) ≈ 3.13，±30.0 远超有效范围。
 *
 * @param sinLat - sin(纬度弧度)
 * @param cosLat - cos(纬度弧度)，正常情况下 > 0（纬度 ∈ (-90°, 90°)）
 * @returns Mercator Y 值，赤道处 = 0，北极方向增大，南极方向减小
 *
 * @example
 * // 赤道：sin(0)=0, cos(0)=1 → ln(1/1) = 0
 * mercatorY(0, 1); // 0
 *
 * @example
 * // 45°N：sin(45°)≈0.707, cos(45°)≈0.707 → ln(1.707/0.707) ≈ 0.881
 * mercatorY(Math.sin(Math.PI/4), Math.cos(Math.PI/4)); // ≈ 0.881
 */
function mercatorY(sinLat: number, cosLat: number): number {
    // cosLat ≈ 0 时 (sin+1)/cos 退化为 +∞（北极）或 0/0=NaN（南极）
    // 返回有限哨兵值，后续 rawTextureV × invMercRange → 远大/远小于 [0,1] → clamp 正确
    if (cosLat < 1e-10) {
        return sinLat >= 0 ? 30.0 : -30.0;
    }
    // (sin(φ)+1) / cos(φ) 总是 > 0（对 lat ∈ (-90°, 90°)），log 安全
    return Math.log((sinLat + 1.0) / cosLat);
}

// ════════════════════════════════════════════════════════════════
// 椭球体参数化本地辅助函数
// ════════════════════════════════════════════════════════════════

/**
 * 将大地坐标（经度、纬度、高程）转换为 ECEF 地心地固笛卡尔坐标（参数化椭球体版本）。
 *
 * 与 core/geo/ellipsoid.ts 中的 geodeticToECEF 逻辑一致，但接受任意椭球体参数，
 * 支持月球/火星等非 WGS84 天体。核心模块不修改，此为本模块内的局部辅助函数。
 *
 * ECEF 坐标系：X→0°经线赤道交点，Y→90°E 赤道交点，Z→北极
 *
 * @param out - 预分配的 Float64Array(3) 输出，存储 [X, Y, Z]（米）
 * @param lonRad - 经度（弧度），范围 [-π, π]
 * @param latRad - 纬度（弧度），范围 [-π/2, π/2]
 * @param alt - 椭球面上方高程（米），负值表示椭球面以下
 * @param ellipsoid - 椭球体参数（a=长半轴, b=短半轴, e2=偏心率²）
 * @returns out 引用，便于链式调用
 *
 * @example
 * const ecef = new Float64Array(3);
 * localGeodeticToECEF(ecef, 0, 0, 0, WGS84_ELLIPSOID);
 * // ecef ≈ [6378137, 0, 0]  （赤道与本初子午线交点）
 */
function localGeodeticToECEF(
    out: Vec3d,
    lonRad: number,
    latRad: number,
    alt: number,
    ellipsoid: Ellipsoid,
): Vec3d {
    // 预计算三角函数值，避免重复调用（V8 无法自动 CSE 跨 Math.sin/cos 调用）
    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const sinLon = Math.sin(lonRad);
    const cosLon = Math.cos(lonRad);

    // N = 卯酉圈曲率半径：N = a / sqrt(1 - e²·sin²φ)
    // 赤道处 N = a ≈ 6378137m，极点处 N = a²/b ≈ 6399594m（WGS84）
    const N = ellipsoid.a / Math.sqrt(1.0 - ellipsoid.e2 * sinLat * sinLat);

    // ECEF 转换公式（标准大地测量）
    // X = (N + h) · cosφ · cosλ
    out[0] = (N + alt) * cosLat * cosLon;
    // Y = (N + h) · cosφ · sinλ
    out[1] = (N + alt) * cosLat * sinLon;
    // Z = (N·(1-e²) + h) · sinφ — Z 方向因扁率 e² 而比 X/Y 短
    out[2] = (N * (1.0 - ellipsoid.e2) + alt) * sinLat;

    return out;
}

// ════════════════════════════════════════════════════════════════
// §3.1 细分段数
// ════════════════════════════════════════════════════════════════

/**
 * 根据瓦片覆盖的角跨度决定曲面细分段数。
 * 低 zoom（大瓦片）覆盖角度大→需要更多段以逼近球面曲率；
 * 高 zoom（小瓦片）几乎平面→4 段足够。
 *
 * @param tileZ - 瓦片的整数 zoom 级别
 * @returns 细分段数（4 | 8 | 16 | 32 | 64）
 *
 * @example
 * getSegments(0);  // 64 — zoom 0 每瓦片覆盖 180° 纬度
 * getSegments(10); // 4  — zoom 10 每瓦片覆盖 ~0.18°
 */
export function getSegments(tileZ: number): number {
    // 每个瓦片覆盖的纬度度数（赤道处最大）
    const angularSpanDeg = 180 / (1 << tileZ);

    if (angularSpanDeg > 45) { return 64; }   // z=0~1: 90°~180°
    if (angularSpanDeg > 10) { return 32; }   // z=2~4: 11°~45°
    if (angularSpanDeg > 2) { return 16; }    // z=5~6: 2.8°~5.6°
    if (angularSpanDeg > 0.5) { return 8; }   // z=7~8: 0.7°~1.4°
    return 4;                                  // z=9+: < 0.35°
}

/**
 * 估算经纬格网按纬度等分时单段圆弧的弦高（chord sag），单位：米。
 *
 * 几何意义：当球面被三角形（弦）逼近时，弦的中点比真实球面**低 sag 米**。
 * 弦位于球面内侧。该值用于描述几何逼近误差，不能作为相机最低安全高度。
 *
 * 公式（一段段最大半角）：
 *   arc_per_segment = (180° / 2^z / segments) × π/180
 *   sag = R × (1 - cos(arc/2))
 *
 * 该参考弧长不包含三角形对角线，也不描述 WebMercator 的非等距纬度划分。
 *
 * @param tileZ - 瓦片 zoom level
 * @param segments - 该 zoom 的细分段数（来自 {@link getSegments}）
 * @param ellipsoidA - 椭球长半轴（默认 WGS84_A）
 * @returns 参考圆弧的弦高（米）
 *
 * @example
 * tileChordSag(0, 64);  // ≈ 1921 米
 * tileChordSag(20, 4);  // ≈ 4.47e-7 米
 */
export function tileChordSag(
    tileZ: number,
    segments: number,
    ellipsoidA: number = WGS84_A,
): number {
    const angularSpanDeg = 180 / (1 << tileZ);
    const arcPerSegment = (angularSpanDeg / segments) * (Math.PI / 180);
    const halfArc = arcPerSegment * 0.5;
    return ellipsoidA * (1 - Math.cos(halfArc));
}

// ════════════════════════════════════════════════════════════════
// §3.2 瓦片曲面细分（含裙边抗接缝）
// ════════════════════════════════════════════════════════════════

/**
 * 经度 → 瓦片列号（浮点，需 floor 取整）。
 *
 * @deprecated 使用 `WebMercator.lngX(lngDeg, z)` 替代。保留至 v4 移除。
 * @param lngDeg - 经度（度）
 * @param z - zoom 级别
 * @returns 浮点瓦片 X 坐标
 */
export function lngToTileX(lngDeg: number, z: number): number {
    return WebMercator.lngX(lngDeg, z);
}

/**
 * 纬度 → 瓦片行号（浮点，需 floor 取整）。
 *
 * @deprecated 使用 `WebMercator.latY(latDeg, z)` 替代。保留至 v4 移除。
 * @param latDeg - 纬度（度）
 * @param z - zoom 级别
 * @returns 浮点瓦片 Y 坐标
 */
export function latToTileY(latDeg: number, z: number): number {
    return WebMercator.latY(latDeg, z);
}

/**
 * 瓦片行号 → 纬度（度）。
 *
 * @deprecated 使用 `WebMercator.yLat(y, z)` 替代。保留至 v4 移除。
 * @param y - 瓦片行号（浮点或整数）
 * @param z - zoom 级别
 * @returns 纬度（度）
 */
export function tileYToLat(y: number, z: number): number {
    return WebMercator.yLat(y, z);
}

/**
 * 生成一个 Globe 瓦片的曲面网格（含裙边抗接缝几何，Pipeline v2 §3.2）。
 *
 * 算法：
 * 1. 根据瓦片 (z, x, y) 计算经纬度范围
 * 2. 在经纬度范围内均匀采样 (segments+1)² 个网格点
 * 3. 每个点通过 localGeodeticToECEF 映射到椭球面
 * 4. 极地行（y=0 北极 / y=numTiles-1 南极）使用扇形三角形替代退化矩形
 * 5. 为非退化边缘生成裙边顶点（海拔 = -skirtDepth），裙边三角形连接主网格边缘与裙边
 * 6. 计算包围球（含裙边）用于后续 Frustum Culling
 *
 * 裙边设计：
 * - 每条非退化边缘（segments+1 个顶点）生成 (segments+1) 个裙边顶点
 * - 裙边深度 = ellipsoid.a × SKIRT_DEPTH_FACTOR ≈ 32km（WGS84）
 * - 极地行边缘（所有顶点汇聚到极点）跳过裙边生成（退化三角形无视觉意义）
 * - 裙边三角形绕序保证正面朝外（远离瓦片中心方向）
 *
 * @param z - 瓦片 zoom 级别
 * @param x - 瓦片列号
 * @param y - 瓦片行号
 * @param segments - 细分段数（推荐使用 getSegments(z) 获取）
 * @param ellipsoid - 椭球体参数，默认 WGS84。支持月球/火星等非地球天体
 * @returns 完整网格数据（含裙边）
 *
 * @example
 * const mesh = tessellateGlobeTile(2, 1, 1, getSegments(2));
 * // 主网格: (32+1)² = 1089 顶点，裙边: 4×33 = 132 顶点，总计 1221 顶点
 *
 * @example
 * // 月球瓦片
 * const MOON: Ellipsoid = { a: 1737400, b: 1737400, e2: 0 };
 * const moonMesh = tessellateGlobeTile(3, 2, 2, 16, MOON);
 */
export function tessellateGlobeTile(
    z: number,
    x: number,
    y: number,
    segments: number,
    ellipsoid: Ellipsoid = WGS84_ELLIPSOID,
    scheme: TilingScheme = WebMercator,
): GlobeTileMesh {
    // v3：通过 scheme 获取地理边界，替代硬编码 Mercator 公式
    // _tsBoundsBuf 是函数局部的独立缓冲，避免与模块级 _boundsBuf 冲突
    const bounds = tileBoundsInto(scheme, z, x, y, _tsBoundsBuf);
    const lngMin = bounds[0];  // west
    const lngMax = bounds[2];  // east

    // 原始纬度范围（用于 UV 映射——纹理内容仅覆盖此范围）
    const mercatorLatMax = bounds[3];  // north（较大）
    const mercatorLatMin = bounds[1];  // south（较小）

    // 极地判定：行位置（y=0 或 y=最后行）OR 纬度达到 ±89.99°
    // WebMercator y=0 的纬度仅 85.05°（不触达 89.99° 阈值），但仍需扇形三角形 + 极地延伸
    // Geographic y=0 的纬度 = 90°，touchesPole 会直接命中
    // 两种条件取 OR 确保所有方案的极地行都被正确处理
    const pole = touchesPole(scheme, z, y);
    const numYTiles = scheme.numY(z);
    const isNorthPole = pole === 'north' || y === 0;
    const isSouthPole = pole === 'south' || y === numYTiles - 1;

    // 极地瓦片几何范围延伸到真正的极点（±90°），填补 Mercator 投影的 85°→90° 空白。
    // 纹理 UV 将被 clamp 到 [0,1]，使延伸区域采样纹理的边缘像素——
    // 视觉上极地区域与相邻瓦片的边缘无缝衔接，无需独立的极地纹理。
    // 注意：Geographic 方案 latRange = [-90, 90]，不需要延伸（touchesPole 会正确判定）
    const latMax = isNorthPole ? POLE_LAT_NORTH : mercatorLatMax;
    const latMin = isSouthPole ? POLE_LAT_SOUTH : mercatorLatMin;

    // ═══ Mercator UV 预计算 ═══
    //
    // WebMercator 瓦片纹理 V 坐标按 Mercator Y = ln(tan(φ)+sec(φ)) 分布：
    //   v = (mercY(lat) - mercY(north)) / (mercY(south) - mercY(north))
    // Geographic 瓦片纹理 V 坐标按地理纬度线性分布：
    //   v = row / segments
    //
    // 布尔判断在循环外计算一次，循环内零分支。
    // invMercRange = 1/range 预计算，循环内乘法替代除法（每行节省 1 次除法）。

    /** WebMercator 方案 ID = 0，该方案的纹理需要非线性 UV */
    const useMercatorUV = (scheme.id === 0);
    /** Mercator Y 值在瓦片北边缘（用于 UV 归一化的起点） */
    let mercNorth = 0;
    /** 1 / (mercSouth - mercNorth)，预计算替代循环内除法 */
    let invMercRange = 0;

    if (useMercatorUV) {
        // 使用 Mercator 原始纬度范围（不含极地 ±90° 延伸部分）
        // 防御性 clamp 到 ±85.051°：WebMercator yLat() 不超此值，
        // 但极端数值输入可能越界——85.051° 处 cos(φ)≈0.0872，mercatorY 完全有限
        const northRad = Math.min(mercatorLatMax, 85.051) * DEG2RAD;
        const southRad = Math.max(mercatorLatMin, -85.051) * DEG2RAD;

        // 北边缘 Mercator Y（较大值，Mercator Y 向北增大）
        mercNorth = mercatorY(Math.sin(northRad), Math.cos(northRad));
        // 南边缘 Mercator Y（较小值）
        const mercSouth = mercatorY(Math.sin(southRad), Math.cos(southRad));

        // range = mercSouth - mercNorth（负值，因为南 < 北）
        // UV V 从 0（北边缘）到 1（南边缘）递增
        const range = mercSouth - mercNorth;
        // |range| < 1e-10 → 退化瓦片（实际不会发生：zoom=24 最小瓦片 lat 跨度 > 0.00001°）
        invMercRange = Math.abs(range) > 1e-10 ? 1.0 / range : 0.0;
    }

    // 网格维度
    const n1 = segments + 1;
    const mainVertexCount = n1 * n1;

    // 四条边是否生成裙边
    const hasTopSkirt = !isNorthPole;
    const hasBottomSkirt = !isSouthPole;
    // 左右边缘始终需要裙边（即使极地瓦片，左右边缘也是非退化的经线段）
    const hasLeftSkirt = true;
    const hasRightSkirt = true;

    // 裙边边数和顶点/索引计数
    const skirtEdgeCount = (hasTopSkirt ? 1 : 0) + (hasBottomSkirt ? 1 : 0)
        + (hasLeftSkirt ? 1 : 0) + (hasRightSkirt ? 1 : 0);
    // 每条裙边边缘复制 n1 个顶点到负高程处
    const skirtVertexCount = skirtEdgeCount * n1;
    const totalVertexCount = mainVertexCount + skirtVertexCount;

    // 裙边深度：椭球赤道半径 × 深度因子（WGS84 ≈ 31891m）
    const skirtDepth = ellipsoid.a * SKIRT_DEPTH_FACTOR;

    // ═══ 分配顶点数组（主网格 + 裙边）═══
    const positions = new Float64Array(totalVertexCount * 3);
    const normals = new Float32Array(totalVertexCount * 3);
    const uvs = new Float32Array(totalVertexCount * 2);

    // ═══ 填充主网格顶点 ═══
    for (let row = 0; row <= segments; row++) {
        const v = row / segments;
        // 从北到南线性插值纬度（使用可能已延伸的 latMax/latMin）
        const latDeg = latMax + (latMin - latMax) * v;
        const latRad = latDeg * DEG2RAD;

        // ★ 外层循环预算 sinLat / cosLat（法线 + Mercator UV 共用）
        // 同行所有列共享纬度——提升到外层避免 (segments+1) 倍重复 sin/cos 调用
        const sinLat = Math.sin(latRad);
        const cosLat = Math.cos(latRad);

        // ★ Mercator UV V 每行计算一次（同行所有列 V 值相同——纬度恒定）
        //
        // WebMercator 纹理像素按 Mercator Y 均匀分布，线性 v 在高纬度偏差 >5%：
        //   正确公式：v = (mercY(lat) - mercY(north)) / (mercY(south) - mercY(north))
        // Geographic 纹理像素按地理纬度线性分布，直接使用 v = row/segments。
        //
        // 极地延伸区域（latDeg 超出 Mercator 原始范围 [mercatorLatMin, mercatorLatMax]）：
        //   mercatorY 产生超范围值 → rawTextureV 落在 [0,1] 之外 → clamp 归位。
        //   clamp 到 0（北极延伸）或 1（南极延伸），GPU clamp-to-edge 采样纹理边缘像素。
        const rawTextureV = useMercatorUV
            ? (mercatorY(sinLat, cosLat) - mercNorth) * invMercRange
            : v;
        const textureV = Math.max(0, Math.min(1, rawTextureV));

        for (let col = 0; col <= segments; col++) {
            const u = col / segments;
            // 从西到东线性插值经度
            const lngDeg = lngMin + (lngMax - lngMin) * u;
            const lngRad = lngDeg * DEG2RAD;

            const idx = row * n1 + col;

            // ECEF 位置（Float64 精度），使用参数化椭球体
            localGeodeticToECEF(_ecefBuf, lngRad, latRad, 0, ellipsoid);
            positions[idx * 3] = _ecefBuf[0];
            positions[idx * 3 + 1] = _ecefBuf[1];
            positions[idx * 3 + 2] = _ecefBuf[2];

            // ★ 法线：复用外层 sinLat / cosLat，消除内层重复 trig 调用
            // 球面近似法线 = normalized(cosLat·cosLon, cosLat·sinLon, sinLat)
            // 证明：(cosLat·cosLon)² + (cosLat·sinLon)² + sinLat²
            //      = cosLat²(cosLon²+sinLon²) + sinLat² = cosLat²+sinLat² = 1
            // 但浮点舍入可能微偏，显式归一化保证安全
            const sinLon = Math.sin(lngRad);
            const cosLon = Math.cos(lngRad);
            const nx = cosLat * cosLon;
            const ny = cosLat * sinLon;
            const nz = sinLat;
            const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
            // nLen ≈ 1.0（理论严格 = 1），容错处理 NaN 极端场景
            const invN = nLen > 1e-10 ? 1.0 / nLen : 0.0;

            normals[idx * 3]     = nx * invN;
            normals[idx * 3 + 1] = ny * invN;
            normals[idx * 3 + 2] = nz * invN;

            // UV：U 线性（经度均匀），V 已在外层循环预算（Mercator 非线性或线性）
            uvs[idx * 2]     = u;
            uvs[idx * 2 + 1] = textureV;
        }
    }

    // ═══ 填充裙边顶点 ═══
    // 每条活跃边缘生成 n1 个裙边顶点，位置 = 相同经纬度但海拔 = -skirtDepth
    // 法线和 UV 直接复制自对应的主网格边缘顶点
    let svOffset = mainVertexCount;

    // 记录每条边裙边顶点的起始偏移，用于后续索引生成
    const skirtTopBase = hasTopSkirt ? svOffset : -1;
    if (hasTopSkirt) {
        // 顶边（row=0）：从西向东遍历所有列
        const latRad = latMax * DEG2RAD;
        for (let col = 0; col <= segments; col++) {
            const u = col / segments;
            const lngRad = (lngMin + (lngMax - lngMin) * u) * DEG2RAD;

            // 裙边 ECEF：相同经纬度，海拔 = -skirtDepth（向球心内缩）
            localGeodeticToECEF(_ecefBuf, lngRad, latRad, -skirtDepth, ellipsoid);
            positions[svOffset * 3] = _ecefBuf[0];
            positions[svOffset * 3 + 1] = _ecefBuf[1];
            positions[svOffset * 3 + 2] = _ecefBuf[2];

            // 法线和 UV 完全复制自主网格对应顶点（row=0, col）
            const mainIdx = col;
            normals[svOffset * 3] = normals[mainIdx * 3];
            normals[svOffset * 3 + 1] = normals[mainIdx * 3 + 1];
            normals[svOffset * 3 + 2] = normals[mainIdx * 3 + 2];
            uvs[svOffset * 2] = uvs[mainIdx * 2];
            uvs[svOffset * 2 + 1] = uvs[mainIdx * 2 + 1];

            svOffset++;
        }
    }

    const skirtBottomBase = hasBottomSkirt ? svOffset : -1;
    if (hasBottomSkirt) {
        // 底边（row=segments）：从西向东遍历所有列
        const latRad = latMin * DEG2RAD;
        for (let col = 0; col <= segments; col++) {
            const u = col / segments;
            const lngRad = (lngMin + (lngMax - lngMin) * u) * DEG2RAD;

            // 裙边 ECEF：同上，海拔 = -skirtDepth
            localGeodeticToECEF(_ecefBuf, lngRad, latRad, -skirtDepth, ellipsoid);
            positions[svOffset * 3] = _ecefBuf[0];
            positions[svOffset * 3 + 1] = _ecefBuf[1];
            positions[svOffset * 3 + 2] = _ecefBuf[2];

            // 法线和 UV 复制自主网格底边顶点（row=segments, col）
            const mainIdx = segments * n1 + col;
            normals[svOffset * 3] = normals[mainIdx * 3];
            normals[svOffset * 3 + 1] = normals[mainIdx * 3 + 1];
            normals[svOffset * 3 + 2] = normals[mainIdx * 3 + 2];
            uvs[svOffset * 2] = uvs[mainIdx * 2];
            uvs[svOffset * 2 + 1] = uvs[mainIdx * 2 + 1];

            svOffset++;
        }
    }

    const skirtLeftBase = svOffset;
    {
        // 左边（col=0）：从北向南遍历所有行
        const lngRad = lngMin * DEG2RAD;
        for (let row = 0; row <= segments; row++) {
            const v = row / segments;
            const latRad = (latMax + (latMin - latMax) * v) * DEG2RAD;

            // 裙边 ECEF
            localGeodeticToECEF(_ecefBuf, lngRad, latRad, -skirtDepth, ellipsoid);
            positions[svOffset * 3] = _ecefBuf[0];
            positions[svOffset * 3 + 1] = _ecefBuf[1];
            positions[svOffset * 3 + 2] = _ecefBuf[2];

            // 法线和 UV 复制自主网格左边顶点（row, col=0）
            const mainIdx = row * n1;
            normals[svOffset * 3] = normals[mainIdx * 3];
            normals[svOffset * 3 + 1] = normals[mainIdx * 3 + 1];
            normals[svOffset * 3 + 2] = normals[mainIdx * 3 + 2];
            uvs[svOffset * 2] = uvs[mainIdx * 2];
            uvs[svOffset * 2 + 1] = uvs[mainIdx * 2 + 1];

            svOffset++;
        }
    }

    const skirtRightBase = svOffset;
    {
        // 右边（col=segments）：从北向南遍历所有行
        const lngRad = lngMax * DEG2RAD;
        for (let row = 0; row <= segments; row++) {
            const v = row / segments;
            const latRad = (latMax + (latMin - latMax) * v) * DEG2RAD;

            // 裙边 ECEF
            localGeodeticToECEF(_ecefBuf, lngRad, latRad, -skirtDepth, ellipsoid);
            positions[svOffset * 3] = _ecefBuf[0];
            positions[svOffset * 3 + 1] = _ecefBuf[1];
            positions[svOffset * 3 + 2] = _ecefBuf[2];

            // 法线和 UV 复制自主网格右边顶点（row, col=segments）
            const mainIdx = row * n1 + segments;
            normals[svOffset * 3] = normals[mainIdx * 3];
            normals[svOffset * 3 + 1] = normals[mainIdx * 3 + 1];
            normals[svOffset * 3 + 2] = normals[mainIdx * 3 + 2];
            uvs[svOffset * 2] = uvs[mainIdx * 2];
            uvs[svOffset * 2 + 1] = uvs[mainIdx * 2 + 1];

            svOffset++;
        }
    }

    // ═══ 包围球（含裙边顶点）═══
    // 使用所有顶点的质心作为球心，最远顶点到质心的距离作为半径
    let bsX = 0, bsY = 0, bsZ = 0;
    for (let i = 0; i < totalVertexCount; i++) {
        bsX += positions[i * 3];
        bsY += positions[i * 3 + 1];
        bsZ += positions[i * 3 + 2];
    }
    // 质心 = 所有顶点坐标的算术平均值
    bsX /= totalVertexCount;
    bsY /= totalVertexCount;
    bsZ /= totalVertexCount;

    // 半径 = 质心到最远顶点的欧几里德距离
    let bsRadius = 0;
    for (let i = 0; i < totalVertexCount; i++) {
        const dx = positions[i * 3] - bsX;
        const dy = positions[i * 3 + 1] - bsY;
        const dz = positions[i * 3 + 2] - bsZ;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist > bsRadius) { bsRadius = dist; }
    }

    // ═══ 索引生成（主网格 + 裙边）═══
    // 北极和南极分别独立处理：z=0 时同一瓦片既是北极又是南极，
    // 需要第一行用北极扇形、最后一行用南极扇形，中间行用标准网格。

    // 扇形行数（被极点替代的行）
    const northFanRows = isNorthPole ? 1 : 0;
    const southFanRows = isSouthPole ? 1 : 0;
    // 标准网格行数 = 总行数 - 极点扇形行数
    const gridRows = segments - northFanRows - southFanRows;

    // 预计算主网格索引的精确数量
    const fanIdxCount = (northFanRows + southFanRows) * segments * 3;  // 每个扇形行 segments 个三角形
    const gridIdxCount = gridRows * segments * 6;                       // 每行 segments 个四边形 × 2 三角形
    const mainIdxCount = fanIdxCount + gridIdxCount;

    // 裙边索引：每条活跃边缘 × segments 个四边形 × 每四边形 2 三角形 × 每三角形 3 索引
    const skirtIdxCount = skirtEdgeCount * segments * 6;
    const totalMaxIdxCount = mainIdxCount + skirtIdxCount;

    const indices = new Uint32Array(totalMaxIdxCount);
    let ii = 0;

    // ── 北极扇形（第一行 → 极点汇聚到第二行）──
    // 第一行所有顶点（row=0）在 lat=90° 时共享同一 ECEF 位置
    if (isNorthPole) {
        for (let col = 0; col < segments; col++) {
            // CCW 从地球外部/上方观察：极点 → 第二行左 → 第二行右
            indices[ii++] = 0;              // 极点（row=0 所有列共享同一 ECEF）
            indices[ii++] = n1 + col;       // 第二行（row=1）左
            indices[ii++] = n1 + col + 1;   // 第二行（row=1）右
        }
    }

    // ── 中间标准网格行 ──
    // 起始行：若有北极扇形则从 row=1 开始，否则 row=0
    // 结束行：若有南极扇形则到 row=segments-2，否则 row=segments-1
    const gridRowStart = isNorthPole ? 1 : 0;
    const gridRowEnd = isSouthPole ? segments - 1 : segments;
    for (let row = gridRowStart; row < gridRowEnd; row++) {
        for (let col = 0; col < segments; col++) {
            const tl = row * n1 + col;
            const tr = tl + 1;
            const bl = (row + 1) * n1 + col;
            const br = bl + 1;
            // CCW 正面朝外（从地球外部观察）
            indices[ii++] = tl; indices[ii++] = bl; indices[ii++] = tr;
            indices[ii++] = tr; indices[ii++] = bl; indices[ii++] = br;
        }
    }

    // ── 南极扇形（最后一行 → 极点汇聚）──
    // 最后一行所有顶点（row=segments）在 lat=-90° 时共享同一 ECEF 位置。
    // 绕序推导：从地球外部观察南极（视线方向 +Z，即从 -Z 向上看），
    // 经度递增方向在下方视角下为顺时针，所以 CCW 绕序为 外圈左 → 极点 → 外圈右。
    // 与北极绕序结构一致（极点在中间），镜像关系体现在 Z 轴方向相反。
    // 叉积验证：(pole-outerLeft) × (outerRight-outerLeft) 法线指向 -Z 方向 = 外向 ✓
    if (isSouthPole) {
        const lastRow = segments;
        const poleIdx = lastRow * n1;  // 极点索引（最后一行任一列，ECEF 相同）
        for (let col = 0; col < segments; col++) {
            indices[ii++] = (lastRow - 1) * n1 + col;        // 外圈左
            indices[ii++] = poleIdx;                          // 极点（中间）
            indices[ii++] = (lastRow - 1) * n1 + col + 1;    // 外圈右
        }
    }

    // ── 裙边索引 ──
    // 绕序规则：裙边三角形的正面必须朝向瓦片外侧，以便从地球外部可见。
    //   顶边/左边：edge[i], skirt[i], edge[i+1]; edge[i+1], skirt[i], skirt[i+1]
    //   底边/右边：edge[i], edge[i+1], skirt[i]; skirt[i], edge[i+1], skirt[i+1]
    // 推导：对每条边，edge→skirt 方向指向球心（inward），沿边缘方向叉积决定法线朝向。
    //   顶边法线朝北、左边法线朝西 → 使用 "正向" 绕序
    //   底边法线朝南、右边法线朝东 → 使用 "反向" 绕序

    if (hasTopSkirt) {
        // 顶边裙边（row=0 的所有列段）：正面朝北（瓦片上方）
        for (let col = 0; col < segments; col++) {
            // 主网格顶边的两个相邻顶点
            const e0 = col;
            const e1 = col + 1;
            // 对应的裙边顶点
            const s0 = skirtTopBase + col;
            const s1 = skirtTopBase + col + 1;
            // 正向绕序：CCW 从北侧（瓦片外侧）观察
            indices[ii++] = e0; indices[ii++] = s0; indices[ii++] = e1;
            indices[ii++] = e1; indices[ii++] = s0; indices[ii++] = s1;
        }
    }

    if (hasBottomSkirt) {
        // 底边裙边（row=segments 的所有列段）：正面朝南（瓦片下方）
        for (let col = 0; col < segments; col++) {
            // 主网格底边的两个相邻顶点
            const e0 = segments * n1 + col;
            const e1 = segments * n1 + col + 1;
            // 对应的裙边顶点
            const s0 = skirtBottomBase + col;
            const s1 = skirtBottomBase + col + 1;
            // 反向绕序：CCW 从南侧（瓦片外侧）观察
            indices[ii++] = e0; indices[ii++] = e1; indices[ii++] = s0;
            indices[ii++] = s0; indices[ii++] = e1; indices[ii++] = s1;
        }
    }

    {
        // 左边裙边（col=0 的所有行段）：正面朝西（瓦片左侧）
        for (let row = 0; row < segments; row++) {
            // 主网格左边的两个相邻顶点（沿纬度方向，从北到南）
            const e0 = row * n1;
            const e1 = (row + 1) * n1;
            // 对应的裙边顶点
            const s0 = skirtLeftBase + row;
            const s1 = skirtLeftBase + row + 1;
            // 正向绕序：CCW 从西侧（瓦片外侧）观察
            indices[ii++] = e0; indices[ii++] = s0; indices[ii++] = e1;
            indices[ii++] = e1; indices[ii++] = s0; indices[ii++] = s1;
        }
    }

    {
        // 右边裙边（col=segments 的所有行段）：正面朝东（瓦片右侧）
        for (let row = 0; row < segments; row++) {
            // 主网格右边的两个相邻顶点
            const e0 = row * n1 + segments;
            const e1 = (row + 1) * n1 + segments;
            // 对应的裙边顶点
            const s0 = skirtRightBase + row;
            const s1 = skirtRightBase + row + 1;
            // 反向绕序：CCW 从东侧（瓦片外侧）观察
            indices[ii++] = e0; indices[ii++] = e1; indices[ii++] = s0;
            indices[ii++] = s0; indices[ii++] = e1; indices[ii++] = s1;
        }
    }

    // 最终索引数 = 主网格 + 裙边
    const totalIndexCount = ii;

    return {
        positions,
        normals,
        uvs,
        indices: indices.slice(0, totalIndexCount),
        vertexCount: totalVertexCount,
        indexCount: totalIndexCount,
        boundingSphere: {
            center: [bsX, bsY, bsZ],
            radius: bsRadius,
        },
    };
}

// ════════════════════════════════════════════════════════════════
// §3.2b 极地冰盖曲面细分（Plan B: Natural Earth 极地纹理）
// ════════════════════════════════════════════════════════════════

/**
 * 生成极地冰盖（Polar Cap）球面网格。
 * 覆盖 Web Mercator 无法投影的 ±85.05° → ±90° 极地区域，
 * 使用方位等距（Azimuthal Equidistant）UV 映射将圆形极地纹理正确贴合到球冠曲面上。
 *
 * ## 网格拓扑
 * - **中心极点**：1 个顶点，位于 ±90° 纬度的椭球面位置，UV = (0.5, 0.5)
 * - **同心环**：`rings` 个环，从极点向外（朝 ±85.05°）等纬度间距分布
 * - **径向扇区**：每环 `sectors` 个顶点，沿经度均匀分布（0°~360°）
 * - **内层扇形**：极点 → 第 1 环的 `sectors` 个三角形
 * - **外层网格**：第 1~rings 环之间的 `(rings-1) × sectors` 个四边形 → `×2` 三角形
 *
 * ## UV 映射——方位等距投影（Azimuthal Equidistant）
 * ```
 *   r = (90° - |latitude|) / (90° - 85.05°)    ∈ [0, 1]
 *   θ = longitude（弧度）
 *   u = 0.5 + 0.5 × r × cos(θ)
 *   v = 0.5 + 0.5 × r × sin(θ)    (南极取 -sin(θ) 以镜像翻转)
 * ```
 * 极点映射到 UV 中心 (0.5, 0.5)，外缘（85.05° 纬度圆）映射到 UV 单位圆边缘。
 * 这使得以极点为中心拍摄/投影的卫星影像可以无变形地映射到球冠上。
 *
 * ## 绕序
 * 所有三角形均为 CCW（从地球外部观察），兼容 `cullMode: 'back'` + `frontFace: 'ccw'`。
 * - 北极：极点 → ring[i] → ring[i+1]（逆时针，因为从上方看经度递增方向为逆时针）
 * - 南极：极点 → ring[i+1] → ring[i]（从下方看翻转后仍为逆时针）
 *
 * @param isNorth - `true` 生成北极冰盖（90° → 85.05°N），`false` 生成南极冰盖（-90° → -85.05°S）
 * @param sectors - 经向扇区数，默认 {@link POLAR_CAP_SECTORS}（64）
 * @param rings - 径向环数（不含极点），默认 {@link POLAR_CAP_RINGS}（8）
 * @param ellipsoid - 椭球体参数，默认 WGS84
 * @returns 与标准 GlobeTileMesh 兼容的极地冰盖网格，可直接 meshToRTE 后送 GPU
 *
 * @example
 * // 生成北极冰盖网格（默认 64 扇区 × 8 环）
 * const northCap = tessellateGlobePolarCap(true);
 * // 生成南极冰盖网格
 * const southCap = tessellateGlobePolarCap(false);
 * // 自定义分辨率（128 扇区 × 12 环）
 * const hiResCap = tessellateGlobePolarCap(true, 128, 12);
 *
 * @stability experimental
 */
export function tessellateGlobePolarCap(
    isNorth: boolean,
    sectors: number = POLAR_CAP_SECTORS,
    rings: number = POLAR_CAP_RINGS,
    ellipsoid: Ellipsoid = WGS84_ELLIPSOID,
): GlobeTileMesh {
    // ═══ 纬度范围（度）═══
    // 北极：从 90° 向外到 MERCATOR_LAT_LIMIT（85.05°）
    // 南极：从 -90° 向外到 -MERCATOR_LAT_LIMIT（-85.05°）
    const poleLat = isNorth ? POLE_LAT_NORTH : POLE_LAT_SOUTH;
    const edgeLat = isNorth ? MERCATOR_LAT_LIMIT : -MERCATOR_LAT_LIMIT;
    // 极点到外缘的纬度跨度（度），约 4.95°
    const latSpan = Math.abs(poleLat - edgeLat);

    // ═══ 顶点布局 ═══
    // 极点 1 个 + rings 个环 × 每环 sectors 个 = 1 + rings × sectors
    const vertexCount = 1 + rings * sectors;

    // ═══ 索引计数 ═══
    // 内层扇形：sectors 个三角形 × 3 = sectors × 3
    // 外层网格：(rings - 1) 个环间 × sectors 个四边形 × 2 三角形 × 3 索引
    const fanTriCount = sectors;
    const gridTriCount = (rings - 1) * sectors * 2;
    const indexCount = (fanTriCount + gridTriCount) * 3;

    // ═══ 分配数组 ═══
    const positions = new Float64Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = new Uint32Array(indexCount);

    // ═══ 极点顶点（索引 0）═══
    const poleLatRad = poleLat * DEG2RAD;
    // 极点经度取 0（无关紧要，因为极点处所有经线汇聚）
    localGeodeticToECEF(_ecefBuf, 0, poleLatRad, 0, ellipsoid);
    positions[0] = _ecefBuf[0];
    positions[1] = _ecefBuf[1];
    positions[2] = _ecefBuf[2];

    surfaceNormal(_normalBuf, 0, poleLatRad);
    normals[0] = _normalBuf[0];
    normals[1] = _normalBuf[1];
    normals[2] = _normalBuf[2];

    // 极点 UV = 纹理中心
    uvs[0] = 0.5;
    uvs[1] = 0.5;

    // ═══ 环形顶点（索引 1..rings×sectors）═══
    // ring=0 是最靠近极点的环，ring=rings-1 是最靠近 85.05° 的外缘环
    for (let ring = 0; ring < rings; ring++) {
        // 归一化径向距离：ring 0 最靠近极点但不在极点上
        // (ring+1)/rings 使 ring=0 → 1/rings（极点附近），ring=rings-1 → 1.0（外缘）
        const rNorm = (ring + 1) / rings;

        // 纬度：从极点向外线性插值
        const latDeg = isNorth
            ? poleLat - latSpan * rNorm    // 北极：90° → 85.05°
            : poleLat + latSpan * rNorm;   // 南极：-90° → -85.05°
        const latRad = latDeg * DEG2RAD;

        for (let sec = 0; sec < sectors; sec++) {
            // 经度：0° → 360°，均匀分布（sec/sectors 使首尾不重合，避免退化三角形）
            const lngRad = (sec / sectors) * 2 * PI;

            // 顶点索引：跳过极点（索引 0），ring × sectors + sec + 1
            const vi = 1 + ring * sectors + sec;

            // ECEF 位置（Float64 精度）
            localGeodeticToECEF(_ecefBuf, lngRad, latRad, 0, ellipsoid);
            positions[vi * 3] = _ecefBuf[0];
            positions[vi * 3 + 1] = _ecefBuf[1];
            positions[vi * 3 + 2] = _ecefBuf[2];

            // 椭球面法线
            surfaceNormal(_normalBuf, lngRad, latRad);
            normals[vi * 3] = _normalBuf[0];
            normals[vi * 3 + 1] = _normalBuf[1];
            normals[vi * 3 + 2] = _normalBuf[2];

            // 方位等距 UV 映射
            // r ∈ [0, 1]：极点中心 → 外缘边界
            // θ = lngRad：经度方向角
            const u = 0.5 + 0.5 * rNorm * Math.cos(lngRad);
            // 南极镜像翻转 sin 分量，使纹理从南极下方观察时方向正确
            const v = isNorth
                ? 0.5 + 0.5 * rNorm * Math.sin(lngRad)
                : 0.5 - 0.5 * rNorm * Math.sin(lngRad);
            uvs[vi * 2] = u;
            uvs[vi * 2 + 1] = v;
        }
    }

    // ═══ 索引生成 ═══
    let ii = 0;

    // ── 内层扇形：极点 → 第 1 环 ──
    // 每个扇区生成 1 个三角形，连接极点（索引 0）与第 1 环（ring=0）的相邻两点
    for (let sec = 0; sec < sectors; sec++) {
        const cur = 1 + sec;                           // ring=0 当前扇区顶点
        const next = 1 + (sec + 1) % sectors;          // ring=0 下一扇区（环绕取模）

        if (isNorth) {
            // 北极 CCW（从地球外部/上方观察）：
            // 极点 → 当前 → 下一个（经度递增方向为逆时针）
            indices[ii++] = 0;     // 极点
            indices[ii++] = cur;   // 当前扇区
            indices[ii++] = next;  // 下一扇区
        } else {
            // 南极 CCW（从地球外部/下方观察）：
            // 经度递增方向从下方看为顺时针，所以反转为 极点 → 下一个 → 当前
            indices[ii++] = 0;     // 极点
            indices[ii++] = next;  // 下一扇区（交换）
            indices[ii++] = cur;   // 当前扇区（交换）
        }
    }

    // ── 外层网格：ring=0 → ring=rings-1 之间的四边形带 ──
    for (let ring = 0; ring < rings - 1; ring++) {
        for (let sec = 0; sec < sectors; sec++) {
            // 内环（靠近极点）的两个相邻顶点
            const innerCur = 1 + ring * sectors + sec;
            const innerNext = 1 + ring * sectors + (sec + 1) % sectors;
            // 外环（远离极点）的两个相邻顶点
            const outerCur = 1 + (ring + 1) * sectors + sec;
            const outerNext = 1 + (ring + 1) * sectors + (sec + 1) % sectors;

            if (isNorth) {
                // 北极 CCW 四边形拆分：
                // 三角形 1：innerCur → outerCur → innerNext
                // 三角形 2：innerNext → outerCur → outerNext
                indices[ii++] = innerCur;
                indices[ii++] = outerCur;
                indices[ii++] = innerNext;

                indices[ii++] = innerNext;
                indices[ii++] = outerCur;
                indices[ii++] = outerNext;
            } else {
                // 南极 CCW（从下方观察需翻转）：
                // 三角形 1：innerCur → innerNext → outerCur
                // 三角形 2：innerNext → outerNext → outerCur
                indices[ii++] = innerCur;
                indices[ii++] = innerNext;
                indices[ii++] = outerCur;

                indices[ii++] = innerNext;
                indices[ii++] = outerNext;
                indices[ii++] = outerCur;
            }
        }
    }

    // ═══ 包围球 ═══
    // 极地冰盖质心近似为极点 ECEF 位置（偏移很小）
    let bsX = 0, bsY = 0, bsZ = 0;
    for (let i = 0; i < vertexCount; i++) {
        bsX += positions[i * 3];
        bsY += positions[i * 3 + 1];
        bsZ += positions[i * 3 + 2];
    }
    bsX /= vertexCount;
    bsY /= vertexCount;
    bsZ /= vertexCount;

    let bsRadius = 0;
    for (let i = 0; i < vertexCount; i++) {
        const dx = positions[i * 3] - bsX;
        const dy = positions[i * 3 + 1] - bsY;
        const dz = positions[i * 3 + 2] - bsZ;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist > bsRadius) { bsRadius = dist; }
    }

    return {
        positions,
        normals,
        uvs,
        indices,
        vertexCount,
        indexCount: ii,
        boundingSphere: {
            center: [bsX, bsY, bsZ],
            radius: bsRadius,
        },
    };
}

// ════════════════════════════════════════════════════════════════
// §3.3 RTE 顶点转换
// ════════════════════════════════════════════════════════════════

/**
 * 将 Globe 瓦片网格从 ECEF 绝对坐标转为 RTE（Relative-To-Eye）交错格式。
 * Float64 减法在 CPU 侧完成，输出 Float32 用于 GPU 上传。
 *
 * 输出交错格式（每顶点 8 个 Float32）：
 *   [relX, relY, relZ, nx, ny, nz, u, v]
 *
 * 含裙边顶点——vertexCount 已包含裙边，无需额外处理。
 *
 * @param mesh - 瓦片网格（ECEF Float64 位置，含裙边）
 * @param camECEF - 相机 ECEF 位置 [x, y, z]（Float64 精度）
 * @returns Float32Array 交错顶点数据，长度 = vertexCount × 8
 *
 * @example
 * const rte = meshToRTE(mesh, camera.cameraECEF);
 * device.queue.writeBuffer(vertexBuffer, 0, rte);
 */
/**
 * 将 RTE 顶点数据写入已有 `Float32Array`（无堆分配），供每帧批量上传 GPU 时复用 scratch。
 * 要求 `out.length >= mesh.vertexCount * 8`。
 *
 * @param out - 预分配缓冲，长度至少 vertexCount×8
 * @param mesh - 瓦片网格
 * @param camECEF - 相机 ECEF（米）
 */
export function meshToRTEInto(
    out: Float32Array,
    mesh: GlobeTileMesh,
    camECEF: [number, number, number],
): void {
    const n = mesh.vertexCount;
    const need = n * 8;
    if (out.length < need) {
        throw new RangeError(`meshToRTEInto: out.length ${out.length} < required ${need}`);
    }
    const cx = camECEF[0], cy = camECEF[1], cz = camECEF[2];

    for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        const i8 = i * 8;
        const i2 = i * 2;

        out[i8] = mesh.positions[i3] - cx;
        out[i8 + 1] = mesh.positions[i3 + 1] - cy;
        out[i8 + 2] = mesh.positions[i3 + 2] - cz;

        out[i8 + 3] = mesh.normals[i3];
        out[i8 + 4] = mesh.normals[i3 + 1];
        out[i8 + 5] = mesh.normals[i3 + 2];

        out[i8 + 6] = mesh.uvs[i2];
        out[i8 + 7] = mesh.uvs[i2 + 1];
    }
}

export function meshToRTE(
    mesh: GlobeTileMesh,
    camECEF: [number, number, number],
): Float32Array {
    const n = mesh.vertexCount;
    const out = new Float32Array(n * 8);
    meshToRTEInto(out, mesh, camECEF);
    return out;
}

// ════════════════════════════════════════════════════════════════
// §3.3b RTE 高低精度拆分（EncodedCartesian3 方式）
// ════════════════════════════════════════════════════════════════

/**
 * 将 Globe 瓦片网格从 ECEF 转为 RTE 高低精度拆分格式（EncodedCartesian3）。
 * 每个位置分量拆分为 high + low 两个 Float32，在 GPU 着色器中重组：
 *   position = (posHigh - eyeHigh) + (posLow - eyeLow)
 * 
 * 这种方式避免了大数减法的 Float32 精度丢失，适用于 Intel Arc 等 GPU。
 *
 * 输出交错格式（每顶点 14 个 Float32）：
 *   [highX, highY, highZ, lowX, lowY, lowZ, nx, ny, nz, u, v, pad, pad, pad]
 *
 * @param mesh - 瓦片网格（ECEF Float64 位置）
 * @param camECEF - 相机 ECEF 位置
 * @returns Float32Array 交错顶点数据
 *
 * @example
 * const rte = meshToRTE_HighLow(mesh, camera.cameraECEF);
 */
export function meshToRTE_HighLow(
    mesh: GlobeTileMesh,
    camECEF: [number, number, number],
): Float32Array {
    const n = mesh.vertexCount;
    // 14 floats/vertex: highXYZ(3) + lowXYZ(3) + normal(3) + uv(2) + pad(3)
    const out = new Float32Array(n * 14);
    const cx = camECEF[0], cy = camECEF[1], cz = camECEF[2];

    /**
     * 拆分因子：高位对齐到 SPLIT_FACTOR 的整数倍。
     * 使用 2048 而非 CesiumJS 的 65536，在 ECEF 量级（~6.4×10⁶ m）下
     * 可保证 high 部分约 3120 个离散级别，low 部分 ≤ 2048m → 亚厘米级精度。
     */
    const SPLIT_FACTOR = 2048.0;

    for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        const i14 = i * 14;
        const i2 = i * 2;

        // 对每个分量做 high/low 拆分
        for (let axis = 0; axis < 3; axis++) {
            const ecef = mesh.positions[i3 + axis];
            const cam = axis === 0 ? cx : axis === 1 ? cy : cz;

            // high = 对齐到 SPLIT_FACTOR 的倍数（截断到整数倍）
            const posHigh = Math.floor(ecef / SPLIT_FACTOR) * SPLIT_FACTOR;
            // low = 原始值与 high 的差值，必然 |low| < SPLIT_FACTOR
            const posLow = ecef - posHigh;
            const camHigh = Math.floor(cam / SPLIT_FACTOR) * SPLIT_FACTOR;
            const camLow = cam - camHigh;

            // GPU 将计算: (posHigh - camHigh) + (posLow - camLow)
            // 两个减法都在 Float32 安全范围内，避免大数相减精度丢失
            out[i14 + axis] = posHigh - camHigh;      // high part（差值量级 ≤ 数千 km）
            out[i14 + 3 + axis] = posLow - camLow;    // low part（差值量级 ≤ 4096m）
        }

        // 法线直接拷贝（Float32 精度足够）
        out[i14 + 6] = mesh.normals[i3];
        out[i14 + 7] = mesh.normals[i3 + 1];
        out[i14 + 8] = mesh.normals[i3 + 2];

        // UV 纹理坐标
        out[i14 + 9] = mesh.uvs[i2];
        out[i14 + 10] = mesh.uvs[i2 + 1];

        // padding 对齐到 16 字节 (vec4) 边界，确保 GPU 内存访问效率
        out[i14 + 11] = 0;
        out[i14 + 12] = 0;
        out[i14 + 13] = 0;
    }

    return out;
}

// ════════════════════════════════════════════════════════════════
// §3.5 / §4.1 screenToGlobe — 射线-椭球体求交
// ════════════════════════════════════════════════════════════════

/**
 * 4×4 列主序矩阵 × 齐次向量乘法（内部工具函数）。
 *
 * @param m - 4×4 矩阵（Float32Array[16]，column-major）
 * @param x - 齐次向量 x
 * @param y - 齐次向量 y
 * @param z - 齐次向量 z
 * @param w - 齐次向量 w
 * @returns [rx, ry, rz, rw]
 */
function mulMat4Vec4(
    m: Float64Array,
    x: number, y: number, z: number, w: number,
): [number, number, number, number] {
    return [
        m[0] * x + m[4] * y + m[8] * z + m[12] * w,
        m[1] * x + m[5] * y + m[9] * z + m[13] * w,
        m[2] * x + m[6] * y + m[10] * z + m[14] * w,
        m[3] * x + m[7] * y + m[11] * z + m[15] * w,
    ];
}

/**
 * 在椭球归一化空间中判断从相机到目标的有限线段是否被地球遮挡。
 * @param eye 相机 ECEF 位置，米。
 * @param target 目标 ECEF 位置，米。负海拔目标传入对应椭球面位置。
 * @param ellipsoid 与坐标转换一致的旋转椭球。
 * @returns 线段穿入椭球内部时返回 true，切线和表面端点不被遮挡。
 * @example isGlobePointOccluded(camera.cameraECEF, position, WGS84_ELLIPSOID)
 * @stability internal
 */
export function isGlobePointOccluded(eye: GlobeCamera['cameraECEF'], target: Vec3d, ellipsoid: Ellipsoid): boolean {
    // 三个轴分别缩放后，单位球内的任一点都在原椭球内。不能直接使用赤道半径代替极半径。
    const px = target[0] / ellipsoid.a;
    const py = target[1] / ellipsoid.a;
    const pz = target[2] / ellipsoid.b;
    const dx = (eye[0] - target[0]) / ellipsoid.a;
    const dy = (eye[1] - target[1]) / ellipsoid.a;
    const dz = (eye[2] - target[2]) / ellipsoid.b;

    // 从目标端出发可避免地表点抵消大尺度相机坐标。仅考察视线段，排除目标后方的交点。
    const lengthSquared = dx * dx + dy * dy + dz * dz;
    if (!Number.isFinite(lengthSquared) || lengthSquared <= 0) return true;
    const t = Math.max(0, Math.min(1, -(px * dx + py * dy + pz * dz) / lengthSquared));
    const x = px + t * dx, y = py + t * dy, z = pz + t * dz;

    // 为三角函数、缩放、点积与求和保留舍入余量，WGS84 表面等价误差小于 0.1 微米。
    const squaredRadiusTolerance = 64 * Number.EPSILON;
    return x * x + y * y + z * z < 1 - squaredRadiusTolerance;
}

/**
 * 使用绘制帧的 Float64 相机投影地理位置，并剔除椭球背面和有限视锥外的点。
 * @param lon 经度，度。
 * @param lat 纬度，度，范围 [-90, 90]。
 * @param altitude 相对椭球面的高程，米。
 * @param camera 最后成功绘制帧的相机快照。
 * @returns 左上原点的 CSS 像素，或位置无效、不可见时返回 null。
 * @example globeToScreen(116.3974, 39.9093, 0, camera)
 * @stability internal
 */
export function globeToScreen(
    lon: number, lat: number, altitude: number, camera: GlobeCamera,
): [number, number] | null {
    const { viewportWidth, viewportHeight, cameraECEF, vpMatrix, ellipsoid = WGS84_ELLIPSOID } = camera;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lat < -90 || lat > 90
        || !Number.isFinite(altitude) || altitude <= -ellipsoid.b
        || !Number.isFinite(viewportWidth) || viewportWidth <= 0
        || !Number.isFinite(viewportHeight) || viewportHeight <= 0 || vpMatrix.length !== 16
        || !Number.isFinite(ellipsoid.a) || !Number.isFinite(ellipsoid.b)
        || ellipsoid.a <= 0 || ellipsoid.b <= 0
        || !Number.isFinite(ellipsoid.e2) || ellipsoid.e2 < 0 || ellipsoid.e2 >= 1) return null;

    // GPU 深度拾取可能落在椭球网格的弦上。负高程按对应地表点判断可见面，投影仍保留真实高程。
    const longitude = lon * DEG2RAD, latitude = lat * DEG2RAD;
    localGeodeticToECEF(_ecefBuf, longitude, latitude, Math.max(altitude, 0), ellipsoid);
    if (isGlobePointOccluded(cameraECEF, _ecefBuf, ellipsoid)) return null;
    if (altitude < 0) localGeodeticToECEF(_ecefBuf, longitude, latitude, altitude, ellipsoid);

    // RTE 差值先在 Float64 中计算，避免低空投影随 ECEF 大坐标损失精度。
    const rx = _ecefBuf[0] - cameraECEF[0];
    const ry = _ecefBuf[1] - cameraECEF[1];
    const rz = _ecefBuf[2] - cameraECEF[2];

    // 直接读取列主序分量，批量投影地标时避免创建临时齐次向量。
    const cx = vpMatrix[0] * rx + vpMatrix[4] * ry + vpMatrix[8] * rz + vpMatrix[12];
    const cy = vpMatrix[1] * rx + vpMatrix[5] * ry + vpMatrix[9] * rz + vpMatrix[13];
    const cz = vpMatrix[2] * rx + vpMatrix[6] * ry + vpMatrix[10] * rz + vpMatrix[14];
    const cw = vpMatrix[3] * rx + vpMatrix[7] * ry + vpMatrix[11] * rz + vpMatrix[15];

    // 在齐次空间检查有限 Reversed-Z 视锥，再做透视除法。正向条件同时拒绝 NaN。
    if (!(Number.isFinite(cw) && cw > 0 && Math.abs(cx) <= cw && Math.abs(cy) <= cw
        && cz >= 0 && cz <= cw)) return null;
    return [(cx / cw + 1) * 0.5 * viewportWidth, (1 - cy / cw) * 0.5 * viewportHeight];
}

/**
 * 屏幕像素 → 椭球面经纬度（度）。
 * 使用 ECEF 空间的 inverseVP 矩阵构造射线，与椭球体 (x/a)²+(y/a)²+(z/b)²=1 求交。
 *
 * @param sx - 屏幕 x（CSS 像素）
 * @param sy - 屏幕 y（CSS 像素）
 * @param inverseVP_ECEF - 逆 VP 矩阵（ECEF 绝对坐标版）
 * @param vpWidth - 视口宽度
 * @param vpHeight - 视口高度
 * @param ellipsoid - 椭球体参数，默认 WGS84。影响射线-椭球体求交和 ECEF→大地坐标逆转换
 * @returns [lngDeg, latDeg] 或 null（射线不与椭球面相交——太空方向）
 *
 * @example
 * const hit = screenToGlobe(400, 300, camera.inverseVP_ECEF, 800, 600);
 * if (hit) console.log(`Hit at ${hit[0]}°, ${hit[1]}°`);
 *
 * @example
 * // 月球椭球体
 * const MOON: Ellipsoid = { a: 1737400, b: 1737400, e2: 0 };
 * const moonHit = screenToGlobe(400, 300, cam.inverseVP_ECEF, 800, 600, MOON);
 */
export function screenToGlobe(
    sx: number, sy: number,
    inverseVP_ECEF: Float64Array,
    vpWidth: number, vpHeight: number,
    ellipsoid: Ellipsoid = WGS84_ELLIPSOID,
): [number, number] | null {
    // Resize 和输入异常不能产生 NaN 地理坐标；允许覆盖调度采样视口外的有限射线。
    if (!Number.isFinite(sx) || !Number.isFinite(sy)
        || !Number.isFinite(vpWidth) || !Number.isFinite(vpHeight)
        || vpWidth <= 0 || vpHeight <= 0 || inverseVP_ECEF.length !== 16
        || !Number.isFinite(ellipsoid.a) || !Number.isFinite(ellipsoid.b)
        || ellipsoid.a <= 0 || ellipsoid.b <= 0
        || !Number.isFinite(ellipsoid.e2) || ellipsoid.e2 < 0 || ellipsoid.e2 >= 1) {
        return null;
    }
    // 从椭球体参数计算射线-椭球体求交所需的缩放因子
    // invA2 = 1/a²，invB2 = 1/b²，用于将椭球体方程化为标准二次型
    const invA2 = 1.0 / (ellipsoid.a * ellipsoid.a);
    const invB2 = 1.0 / (ellipsoid.b * ellipsoid.b);

    // 屏幕坐标 → NDC [-1, 1]
    const nx = (sx / vpWidth) * 2 - 1;
    const ny = 1 - (sy / vpHeight) * 2;

    // 反投影到 ECEF 空间：near plane (z=1) 和 far plane (z=0)
    const a4 = mulMat4Vec4(inverseVP_ECEF, nx, ny, 1, 1);
    const b4 = mulMat4Vec4(inverseVP_ECEF, nx, ny, 0, 1);

    // 透视除法：齐次坐标 → 笛卡尔坐标
    // w=0 检查：如果 w 接近零，矩阵可能有问题，返回 null 避免 NaN 扩散
    if (!a4.every(Number.isFinite) || !b4.every(Number.isFinite)
        || Math.abs(a4[3]) < 1e-15 || Math.abs(b4[3]) < 1e-15) { return null; }
    const near: [number, number, number] = [a4[0] / a4[3], a4[1] / a4[3], a4[2] / a4[3]];
    const far: [number, number, number] = [b4[0] / b4[3], b4[1] / b4[3], b4[2] / b4[3]];

    // 射线方向 = far 点 - near 点
    const dir: [number, number, number] = [
        far[0] - near[0],
        far[1] - near[1],
        far[2] - near[2],
    ];

    // 射线-椭球体求交：(x/a)² + (y/a)² + (z/b)² = 1
    // 参数化射线 P(t) = near + t·dir
    // 代入得 A·t² + B·t + C = 0
    const A = dir[0] * dir[0] * invA2
            + dir[1] * dir[1] * invA2
            + dir[2] * dir[2] * invB2;

    const B = 2 * (
        near[0] * dir[0] * invA2
        + near[1] * dir[1] * invA2
        + near[2] * dir[2] * invB2
    );

    const C = near[0] * near[0] * invA2
            + near[1] * near[1] * invA2
            + near[2] * near[2] * invB2
            - 1;

    const disc = B * B - 4 * A * C;
    // 判别式 < 0 → 射线不与椭球面相交（指向太空）
    if (!Number.isFinite(disc) || disc < 0 || A <= 0) { return null; }

    // 取较小的正根（最近交点）
    const t = (-B - Math.sqrt(disc)) / (2 * A);
    // 有限反向投影只显示近、远裁剪面之间的交点。
    if (!Number.isFinite(t) || t < 0 || t > 1) { return null; }

    // 交点 ECEF 坐标
    const hitX = near[0] + t * dir[0];
    const hitY = near[1] + t * dir[1];
    const hitZ = near[2] + t * dir[2];

    // ECEF → 大地坐标（Bowring 简化迭代，精度 <1m 足够用于瓦片选择）
    const lngRad = Math.atan2(hitY, hitX);
    const p = Math.sqrt(hitX * hitX + hitY * hitY);
    // 初始近似纬度
    let latRad = Math.atan2(hitZ, p * (1 - ellipsoid.e2));
    // 两次 Bowring 迭代（精度 < 1m）
    for (let i = 0; i < 2; i++) {
        const sinLat = Math.sin(latRad);
        // 卯酉圈曲率半径 N 使用参数化椭球体的 a 和 e2
        const N = ellipsoid.a / Math.sqrt(1 - ellipsoid.e2 * sinLat * sinLat);
        latRad = Math.atan2(hitZ + ellipsoid.e2 * N * sinLat, p);
    }

    return [lngRad * RAD2DEG, latRad * RAD2DEG];
}

// ════════════════════════════════════════════════════════════════
// §4.2 Horizon Cull
// ════════════════════════════════════════════════════════════════

/**
 * 瓦片是否在地平线以上（面向相机的半球上）。
 *
 * 原理：
 * - 相机到瓦片中心的向量与瓦片法线的点积
 * - dot < 0 → 法线朝向相机 → 可见
 * - 大瓦片需要加余量（边缘可能跨越地平线）
 *
 * @param tx - 瓦片列号
 * @param ty - 瓦片行号
 * @param tz - 瓦片 zoom 级别
 * @param camECEF - 相机 ECEF 坐标
 * @param ellipsoid - 椭球体参数，默认 WGS84。影响瓦片中心 ECEF 和地平线余量
 * @returns true = 可见（在地平线之上或部分跨越）
 *
 * @example
 * const visible = isTileVisible_Horizon(3, 2, 4, camera.cameraECEF);
 * if (!visible) { /* 背面瓦片，跳过渲染 *\/ }
 */
export function isTileVisible_Horizon(
    tx: number, ty: number, tz: number,
    camECEF: [number, number, number],
    ellipsoid: Ellipsoid = WGS84_ELLIPSOID,
    scheme: TilingScheme = WebMercator,
): boolean {
    // ⚠ Root z=0 (WebMercator: 1 tile, Geographic: 2×1 tiles) 覆盖整个地球，
    // 中心点的 back-face 测试没意义——无论相机在哪里，中心点的法线方向
    // 都很可能和 cam→tile 向量同向。公式里 `tileAngularRadius = π/maxTiles`
    // 在 maxTiles ≤ 1 时给出 π 或更大，sin(π)=0 → margin=0 → 永远返回 false。
    // 这会导致 coveringTilesGlobe 整棵树都递归不进来。
    // 根瓦片永远可见（它就是整个地球，总有一部分被看到）。
    if (tz === 0) return true;

    // v3：通过 scheme 获取瓦片中心经纬度，替代硬编码 Mercator 公式
    const center = tileCenterInto(scheme, tz, tx, ty);
    const lngRad = center[0] * DEG2RAD;
    const latRad = center[1] * DEG2RAD;

    // 使用参数化椭球体计算瓦片中心 ECEF
    localGeodeticToECEF(_ecefBuf, lngRad, latRad, 0, ellipsoid);

    // 椭球面法线（球面近似，不依赖椭球体参数）
    surfaceNormal(_normalBuf, lngRad, latRad);

    // 相机到瓦片的向量
    const camToTileX = _ecefBuf[0] - camECEF[0];
    const camToTileY = _ecefBuf[1] - camECEF[1];
    const camToTileZ = _ecefBuf[2] - camECEF[2];

    // 点积：camToTile · normal < 0 表示法线朝向相机 → 可见
    const dot = camToTileX * _normalBuf[0]
              + camToTileY * _normalBuf[1]
              + camToTileZ * _normalBuf[2];

    // 角半径余量——根据方案获取正确的 numX/numY
    const numYTiles = scheme.numY(tz);
    const numXTiles = scheme.numX(tz);
    const maxTiles = Math.max(numXTiles, numYTiles);
    const tileAngularRadius = PI / maxTiles;
    // margin = sin(角半径) × 椭球体赤道半径
    const margin = Math.sin(tileAngularRadius) * ellipsoid.a;

    // dot < margin → 法线大致朝向相机 → 可见
    return dot < margin;
}

// ════════════════════════════════════════════════════════════════
// §4.3 Frustum Cull
// ════════════════════════════════════════════════════════════════

/**
 * 从 VP 矩阵提取 6 个视锥平面（Gribb-Hartmann 方法）。
 * 每个平面 [a, b, c, d]，满足 ax+by+cz+d >= 0 表示在视锥内。
 *
 * ⚠ **WebGPU/D3D 约定**（depth ∈ [0,1]）：Reversed-Z far plane = row2、near plane = row3-row2。
 * 近远裁剪依据 0 <= clip.z <= clip.w，不能套用 OpenGL 的 [-1,1] 区间。
 * 平面提取与归一化统一使用 L0 的有限反向投影契约。
 *
 * ⚠ **零分配**：写入模块级 `_frustumPlanes` 缓冲（6 × Float32Array(4)）。
 *
 * 命名约定：变量 `mCR` = column C, row R（即 vp[C*4 + R]）。
 * "math row r" = [m0r, m1r, m2r, m3r]（即点 p 的 c.r 分量）。
 *
 * @param vp - VP 矩阵（Float32Array[16]，column-major）
 */
function extractFrustumPlanes(vp: Float32Array): Float32Array[] {
    return writeReversedFrustumPlanes(_frustumPlanes, vp);
}

/** 模块级常驻 frustum plane 缓冲——零分配复用 */
const _frustumPlanes: Float32Array[] = [
    new Float32Array(4), new Float32Array(4), new Float32Array(4),
    new Float32Array(4), new Float32Array(4), new Float32Array(4),
];

/**
 * 瓦片包围球是否与视锥体相交。
 * 在 RTE 空间中执行（包围球中心需减去相机 ECEF）。
 *
 * @param bsCenter - 包围球中心 ECEF [x, y, z]
 * @param bsRadius - 包围球半径（米）
 * @param vpMatrix - RTE 空间的 VP 矩阵
 * @param camECEF - 相机 ECEF 坐标
 * @returns true = 在视锥内或部分相交
 */
export function isTileVisible_Frustum(
    bsCenter: [number, number, number],
    bsRadius: number,
    vpMatrix: Float32Array,
    camECEF: [number, number, number],
): boolean {
    extractFrustumPlanes(vpMatrix); // 写入 _frustumPlanes
    return _testSphereAgainstCachedFrustum(bsCenter, bsRadius, camECEF);
}

/**
 * 内部：用上一次 `extractFrustumPlanes` 留在 `_frustumPlanes` 里的 6 个平面，
 * 测试给定 ECEF 包围球的可见性。**不重新提取平面**，零分配。
 *
 * 调用方必须保证 `_frustumPlanes` 自上一次 `extractFrustumPlanes` 后没被覆盖。
 */
function _testSphereAgainstCachedFrustum(
    bsCenter: [number, number, number],
    bsRadius: number,
    camECEF: [number, number, number],
): boolean {
    // 包围球中心转为 RTE 坐标（Float64 减法保持精度）
    const cx = bsCenter[0] - camECEF[0];
    const cy = bsCenter[1] - camECEF[1];
    const cz = bsCenter[2] - camECEF[2];

    for (let pi = 0; pi < 6; pi++) {
        const p = _frustumPlanes[pi];
        const dist = p[0] * cx + p[1] * cy + p[2] * cz + p[3];
        if (dist < -bsRadius) { return false; }
    }
    return true;
}

// ════════════════════════════════════════════════════════════════
// §4.4 coveringTilesGlobe
// ════════════════════════════════════════════════════════════════

/** 256 像素原生影像，允许单个像素的投影对角线最大为 2 CSS 像素。 */
const TILE_TEXELS = 256;
const SSE_THRESHOLD = 2;

/** 四叉树分裂时一个父块至多净增加三个叶节点。 */
const CHILD_COUNT = 4;
/** 比较半空间边界时，为双精度 ECEF 坐标变换和投影保留浮点余量。 */
const SUPPORT_TOLERANCE = 128 * Number.EPSILON;

/** 单位球参数空间中的半空间法向和偏移，视锥和地平线共用。 */
interface SurfacePlane {
    /** 水平法向的方位角，弧度，[-π, π]。 */
    longitude: number;
    /** 水平法向的模，非负。 */
    horizontal: number;
    /** 垂直法向分量，向北为正。 */
    vertical: number;
    /** 代入相机 ECEF 原点后的平面偏移，米。 */
    offset: number;
}

/** 用于所有可见性测试的六个归一化视锥平面，复用到下一帧。 */
const _coveragePlanes: SurfacePlane[] = Array.from({ length: _frustumPlanes.length }, () => ({
    longitude: 0, horizontal: 0, vertical: 0, offset: 0,
}));
/** 地平线半空间使用椭球半轴归一化后的相机位置，点积无量纲。 */
const _horizon: SurfacePlane = { longitude: 0, horizontal: 0, vertical: 0, offset: -1 };

/**
 * 计算法向量与经纬矩形内所有单位球面点的最大点积。
 * @param plane 已旋入缩放空间的平面法向。
 * @param middle 瓦片中央经线，弧度。
 * @param halfWidth 经度跨度的一半，弧度。
 * @param southSin 南边缘归化纬度的正弦。
 * @param southCos 南边缘归化纬度的余弦。
 * @param northSin 北边缘归化纬度的正弦。
 * @param northCos 北边缘归化纬度的余弦。
 * @returns 最大点积，不包括平面常数项。
 * @example maximumSurfaceDot(_horizon, 0, Math.PI, -1, 0, 1, 0)
 */
function maximumSurfaceDot(
    plane: SurfacePlane, middle: number, halfWidth: number,
    southSin: number, southCos: number, northSin: number, northCos: number,
): number {
    // 归化纬度 β 的 cos 非负，先取与法向经度最接近的经线。日期线两侧取较短弧。
    const delta = Math.abs(plane.longitude - middle);
    const separation = Math.max(0, Math.min(delta, 2 * PI - delta) - halfWidth);
    const h = plane.horizontal * Math.cos(separation);
    const v = plane.vertical;

    // h cosβ + v sinβ 的极大值要么位于南北边缘，要么位于导数由正转负的内部驻点。
    if (h > 0 && v * southCos >= h * southSin && v * northCos <= h * northSin) {
        return Math.sqrt(h * h + v * v);
    }
    return Math.max(h * southCos + v * southSin, h * northCos + v * northSin);
}

/**
 * 为当前相机生成视锥与可见半球约束。
 * @param camera 已完成更新的渲染相机。
 * @param ell 当前旋转椭球。
 * @returns 归一化相机到原点的距离平方，供最近点距离复用。
 * @example prepareCoveragePlanes(camera, WGS84_ELLIPSOID)
 */
function prepareCoveragePlanes(camera: GlobeCamera, ell: Ellipsoid): number {
    // RTE 裁剪条件 n·(P-E)+d ≥ 0。P 用 (a cosβ cosλ, a cosβ sinλ, b sinβ) 表示。
    writeReversedFrustumPlanes(_frustumPlanes, camera.vpMatrix);
    const [x, y, z] = camera.cameraECEF;
    for (let i = 0; i < _frustumPlanes.length; i++) {
        const p = _frustumPlanes[i], plane = _coveragePlanes[i];
        plane.longitude = Math.atan2(p[1], p[0]);
        plane.horizontal = ell.a * Math.hypot(p[0], p[1]);
        plane.vertical = ell.b * p[2];
        plane.offset = p[3] - (p[0] * x + p[1] * y + p[2] * z);
    }

    // 单位球面上法向量就是该点本身，点与归一化相机的点积大于等于 1 时可见。
    _horizon.longitude = Math.atan2(y, x);
    _horizon.horizontal = Math.hypot(x, y) / ell.a;
    _horizon.vertical = z / ell.b;
    return _horizon.horizontal ** 2 + _horizon.vertical ** 2;
}

/**
 * 评估网格可见性及单个纹理像素的投影误差。四个角和中心都在视口外时仍可能可见。
 * @param scheme 当前瓦片矩阵。
 * @param z 网格层级。
 * @param x 网格列号。
 * @param y 网格行号。
 * @param ell 当前旋转椭球。
 * @param eyeSquared 归一化相机到原点的距离平方。
 * @param minimumDistance 以米计的最小投影距离，避免贴地时舍入到零。
 * @param focalScale 垂直焦距除以纹理边长，单位为屏幕像素每纹素。
 * @returns 确认不可见返回 -1，其余返回非负的屏幕误差。
 * @example coverageError(Geographic, 0, 0, 0, ell, eyeSquared, 100, 3)
 */
function coverageError(
    scheme: TilingScheme, z: number, x: number, y: number, ell: Ellipsoid,
    eyeSquared: number, minimumDistance: number, focalScale: number,
): number {
    const bounds = tileBoundsInto(scheme, z, x, y);
    const middle = (bounds[0] + bounds[2]) * DEG2RAD * 0.5;
    const halfWidth = (bounds[2] - bounds[0]) * DEG2RAD * 0.5;

    // 网格首尾行延伸到两极。裁剪边界必须与 tessellateGlobeTile 一致，纹理分辨率仍按原始范围计算。
    const south = y === scheme.numY(z) - 1 ? -PI / 2 : bounds[1] * DEG2RAD;
    const north = y === 0 ? PI / 2 : bounds[3] * DEG2RAD;
    const ratio = ell.b / ell.a;
    const s = Math.atan2(ratio * Math.sin(south), Math.cos(south));
    const n = Math.atan2(ratio * Math.sin(north), Math.cos(north));
    const ss = Math.sin(s), sc = Math.cos(s), ns = Math.sin(n), nc = Math.cos(n);

    // 用整个球面区间的支撑值排除确实不可见的节点，避免按中心剔除地平线和跨极区瓦片。
    const closestDot = maximumSurfaceDot(_horizon, middle, halfWidth, ss, sc, ns, nc);
    if (closestDot < 1 - SUPPORT_TOLERANCE) return -1;
    for (let i = 0; i < _coveragePlanes.length; i++) {
        const plane = _coveragePlanes[i];
        const side = maximumSurfaceDot(plane, middle, halfWidth, ss, sc, ns, nc) + plane.offset;
        if (side < -SUPPORT_TOLERANCE * ell.a) return -1;
    }

    // 最近点距离来自 |E-P|² = |E|² + 1 - 2 E·P。短半轴给出实际米制距离的保守下界。
    const distance = Math.max(minimumDistance, ell.b * Math.sqrt(Math.max(0, eyeSquared + 1 - 2 * closestDot)));
    const latitude = Math.max(bounds[1], Math.min(bounds[3], 0)) * DEG2RAD;
    const width = 2 * halfWidth * Math.cos(latitude);
    const height = (bounds[3] - bounds[1]) * DEG2RAD;
    return Math.hypot(width, height) * ell.a * focalScale / distance;
}

/** 按优先级细分叶节点的同步暂存，使用不同数值精度，保留 Geographic 的 25 位列号。 */
const _leafX = new Uint32Array(MAX_GLOBE_TILES);
const _leafY = new Uint32Array(MAX_GLOBE_TILES);
const _leafZ = new Uint8Array(MAX_GLOBE_TILES);
const _leafError = new Float64Array(MAX_GLOBE_TILES);

/**
 * 从根节点开始细分可见瓦片。优先处理单纹素屏幕误差最大的叶节点。
 * @param camera 当前渲染相机。几何分辨率取决于实际视口、焦距和距离。
 * @param scheme 纹理与网格共享的瓦片矩阵，默认 WebMercator。
 * @returns 按距离排序的完整可见叶节点集，预算不足时保留未细分的父瓦片。
 * @example const tiles = coveringTilesGlobe(camera, Geographic);
 * @stability experimental
 */
export function coveringTilesGlobe(
    camera: GlobeCamera,
    scheme: TilingScheme = WebMercator,
): GlobeTileID[] {
    return collectGlobeTiles(camera, scheme, []);
}

/** 可写节点仅由实例池持有，交给绘制阶段的节点仍按只读契约使用。 */
type FrameTile = { -readonly [K in keyof GlobeTileID]: GlobeTileID[K] };

/**
 * 创建独立于其他场景的同步瓦片选择器，返回值仅在下一次调用之前有效。
 * @returns 每帧接收相机、矩阵及可选起始层级的选择函数。默认从 0 级开始，1 级可直接覆盖四个子象限。
 * 异步请求应复制坐标值。
 * @example const cover = createGlobeTileCover(); const tiles = cover(camera, Geographic);
 * @stability internal
 */
export function createGlobeTileCover(): (camera: GlobeCamera, scheme: TilingScheme, rootLevel?: 0 | 1) => GlobeTileID[] {
    const tiles: FrameTile[] = [];
    const pool = createObjectPool<FrameTile>(
        () => ({ z: 0, x: 0, y: 0, key: 0, distToCamera: 0, schemeId: 0 }),
        tile => { tile.key = 0; },
    );

    // RenderGraph 同步编码结束后所有读取均已完成。请求与网格缓存仅持有独立的数值和键。
    return (camera, scheme, rootLevel = 0) => {
        // 起始层必须有界，不能因上层传入无效级别而枚举超出预算的初始网格。
        if (rootLevel !== 0 && rootLevel !== 1) {
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Globe root level must be 0 or 1.', { rootLevel });
        }
        for (let i = 0; i < tiles.length; i++) pool.release(tiles[i]);
        tiles.length = 0;
        return collectGlobeTiles(camera, scheme, tiles, pool, rootLevel);
    };
}

/**
 * 在固定的叶节点预算内生成覆盖集。
 * @param camera 视锥与相机位置。
 * @param scheme 当前瓦片矩阵。
 * @param result 由调用方清空的结果数组。
 * @param pool 传入时复用帧内节点，省略时独立持有结果。
 * @param rootLevel 第一个允许成为叶节点的层级，默认 0。
 * @returns 从近到远的可见叶节点。
 * @example collectGlobeTiles(camera, Geographic, [])
 */
function collectGlobeTiles(
    camera: GlobeCamera, scheme: TilingScheme, result: FrameTile[], pool?: ObjectPool<FrameTile>, rootLevel: 0 | 1 = 0,
): GlobeTileID[] {
    const ell = camera.ellipsoid ?? WGS84_ELLIPSOID;
    if (!Number.isFinite(camera.viewportHeight) || camera.viewportHeight <= 0
        || !Number.isFinite(camera.viewportWidth) || camera.viewportWidth <= 0
        || !Number.isFinite(camera.fov) || camera.fov <= 0 || camera.fov >= PI
        || !camera.cameraECEF.every(Number.isFinite) || !Number.isFinite(camera.altitude)
        || !camera.center.every(Number.isFinite) || !Number.isFinite(camera.nearPlane) || camera.nearPlane <= 0
        || !Number.isFinite(ell.a) || !Number.isFinite(ell.b) || ell.a <= 0 || ell.b <= 0) return result;

    // 每帧只做一次视锥提取。屏幕焦距与可见距离直接决定分辨率，独立于影像源的原生层级。
    const eyeSquared = prepareCoveragePlanes(camera, ell);
    const focalScale = camera.viewportHeight / (2 * Math.tan(camera.fov * 0.5) * TILE_TEXELS);
    const minimumDistance = Math.max(camera.nearPlane, camera.altitude);
    let count = 0;
    // 从实际覆盖的首级开始，低分辨率和远景也不会选出没有可用影像祖先的叶节点。
    for (let y = 0; y < scheme.numY(rootLevel); y++) {
        for (let x = 0; x < scheme.numX(rootLevel); x++) {
            const error = coverageError(scheme, rootLevel, x, y, ell, eyeSquared, minimumDistance, focalScale);
            if (error < 0) continue;
            _leafX[count] = x; _leafY[count] = y; _leafZ[count] = rootLevel;
            _leafError[count++] = error;
        }
    }

    // 每次预留完整兄弟组的空间。预算耗尽时未分裂的父块仍覆盖屏幕，不能从排序后的结果裁掉远处网格。
    while (count + CHILD_COUNT - 1 <= MAX_GLOBE_TILES) {
        let best = -1;
        let maximum = SSE_THRESHOLD;
        for (let i = 0; i < count; i++) {
            if (_leafError[i] > maximum && _leafZ[i] < MAX_GLOBE_ZOOM) {
                best = i;
                maximum = _leafError[i];
            }
        }
        if (best < 0) break;

        // 先移出父节点，再加入所有可见子节点。无可见子节点表示父块由不同区域分别通过了各半空间测试。
        const z = _leafZ[best] + 1, x0 = _leafX[best] * 2, y0 = _leafY[best] * 2;
        count--;
        _leafX[best] = _leafX[count]; _leafY[best] = _leafY[count];
        _leafZ[best] = _leafZ[count]; _leafError[best] = _leafError[count];
        for (let child = 0; child < CHILD_COUNT; child++) {
            const x = x0 + (child & 1), y = y0 + (child >> 1);
            const error = coverageError(scheme, z, x, y, ell, eyeSquared, minimumDistance, focalScale);
            if (error < 0) continue;
            _leafX[count] = x; _leafY[count] = y; _leafZ[count] = z;
            _leafError[count++] = error;
        }
    }

    // 仅最终叶节点需要稳定的缓存键及排序距离，不为已分裂的中间节点分配对象。
    for (let i = 0; i < count; i++) {
        _emitTile(scheme, _leafZ[i], _leafX[i], _leafY[i], camera, result, pool);
    }
    result.sort((a, b) => a.distToCamera - b.distToCamera);
    return result;
}

/**
 * 将通过筛选的瓦片加入输出列表。
 * 计算瓦片中心到相机注视点的 haversine 距离用于排序。
 *
 * @param scheme - 瓦片方案
 * @param z - zoom
 * @param x - 列号
 * @param y - 行号
 * @param camera - Globe 相机
 * @param result - 输出数组
 * @param pool - 场景独立的帧内节点池。
 * @returns 将叶节点追加至输出数组。
 * @example _emitTile(Geographic, 0, 0, 0, camera, result)
 */
function _emitTile(
    scheme: TilingScheme, z: number, x: number, y: number,
    camera: GlobeCamera, result: FrameTile[], pool?: ObjectPool<FrameTile>,
): void {
    const center = tileCenterInto(scheme, z, x, y);
    const dist = haversineDistance(
        camera.center[0] * DEG2RAD, camera.center[1] * DEG2RAD,
        center[0] * DEG2RAD, center[1] * DEG2RAD,
    );
    const key = tileKeyAuto(scheme.id, z, x, y);
    if (!pool) {
        result.push({ z, x, y, key, distToCamera: dist, schemeId: scheme.id });
        return;
    }

    // 覆盖所有字段，避免复用时残留前一帧的层级或矩阵。
    const tile = pool.acquire();
    tile.z = z; tile.x = x; tile.y = y;
    tile.key = key;
    tile.distToCamera = dist;
    tile.schemeId = scheme.id;
    result.push(tile);
}

// ════════════════════════════════════════════════════════════════
// §6.1 Morph 辅助函数
// ════════════════════════════════════════════════════════════════

/**
 * 根据 zoom 计算 2.5D ↔ 3D morph 因子。
 * - zoom >= 5 → 0（纯 2.5D 平面）
 * - zoom <= 3 → 1（纯 3D Globe）
 * - 中间线性过渡
 *
 * @param zoom - 当前连续 zoom 级别
 * @returns morphFactor ∈ [0, 1]
 *
 * @example
 * computeMorphFactor(6);   // 0 — 纯 2.5D
 * computeMorphFactor(4);   // 0.5 — 过渡中
 * computeMorphFactor(2);   // 1 — 纯 Globe
 */
export function computeMorphFactor(zoom: number): number {
    /** morph 开始的 zoom（平面→开始弯曲） */
    const MORPH_START = 5.0;
    /** morph 完成的 zoom（完全球形） */
    const MORPH_END = 3.0;

    if (zoom >= MORPH_START) { return 0; }
    if (zoom <= MORPH_END) { return 1; }
    return 1 - (zoom - MORPH_END) / (MORPH_START - MORPH_END);
}

/**
 * 为 morph 过渡生成双坐标顶点数据。
 * 两套坐标都是**相对坐标**（数值量级相近 ±几千），适合 shader 中 mix。
 *
 * 输出交错格式（每顶点 11 个 Float32）：
 *   [flatRelX, flatRelY, flatRelZ, globeRelX, globeRelY, globeRelZ, nx, ny, nz, u, v]
 *
 * v3 变更：
 * - 新增 `scheme` 参数（默认 WebMercator，保持向后兼容）
 * - UV V 使用 Mercator Y 非线性映射（WebMercator 方案）或线性映射（Geographic 方案）
 * - sinLat/cosLat 提升到外层循环——同行所有列共享纬度，消除内层重复 trig
 * - 法线改为内联球面近似计算，复用外层 sinLat/cosLat
 *
 * @param tileZ - 瓦片 zoom
 * @param tileX - 瓦片列号
 * @param tileY - 瓦片行号
 * @param segments - 细分段数
 * @param worldSize2D - 2.5D 模式下的 worldSize = 512 × 2^zoom
 * @param centerWorld2D - 2.5D 相机中心世界像素坐标 [cx, cy]
 * @param camECEF - 相机 ECEF 位置
 * @param ellipsoid - 椭球体参数，默认 WGS84。影响 3D 球面坐标的 ECEF 计算
 * @param scheme - 瓦片方案，默认 WebMercator。影响 UV V 坐标的映射方式
 * @returns Float32Array 交错顶点数据
 *
 * @example
 * const morphVerts = computeMorphVertices(4, 8, 5, 16, worldSize, center, camECEF);
 * device.queue.writeBuffer(morphBuffer, 0, morphVerts);
 */
export function computeMorphVertices(
    tileZ: number, tileX: number, tileY: number,
    segments: number,
    worldSize2D: number,
    centerWorld2D: [number, number],
    camECEF: [number, number, number],
    ellipsoid: Ellipsoid = WGS84_ELLIPSOID,
    scheme: TilingScheme = WebMercator,
): Float32Array {
    const numTiles = 1 << tileZ;
    const n1 = segments + 1;

    // 瓦片经纬度范围（Mercator 公式——morph 过渡仅用于 WebMercator 瓦片源）
    const lngMin = (tileX / numTiles) * 360 - 180;
    const lngMax = ((tileX + 1) / numTiles) * 360 - 180;
    const latMax = tileYToLat(tileY, tileZ);
    const latMin = tileYToLat(tileY + 1, tileZ);

    // ═══ Mercator UV 预计算（与 tessellateGlobeTile 逻辑对齐）═══
    /** WebMercator 方案 ID = 0 */
    const useMercatorUV = (scheme.id === 0);
    /** 北边缘 Mercator Y 值 */
    let mercNorth = 0;
    /** 1 / (mercSouth - mercNorth) 预计算 */
    let invMercRange = 0;

    if (useMercatorUV) {
        // latMax/latMin 来自 tileYToLat（WebMercator），不超过 ±85.051°
        // 防御性 clamp 确保 mercatorY 输入安全
        const northRad = Math.min(latMax, 85.051) * DEG2RAD;
        const southRad = Math.max(latMin, -85.051) * DEG2RAD;

        mercNorth = mercatorY(Math.sin(northRad), Math.cos(northRad));
        const mercSouth = mercatorY(Math.sin(southRad), Math.cos(southRad));

        const range = mercSouth - mercNorth;
        invMercRange = Math.abs(range) > 1e-10 ? 1.0 / range : 0.0;
    }

    // 11 floats/vertex: flatRel(3) + globeRel(3) + normal(3) + uv(2)
    const out = new Float32Array(n1 * n1 * 11);

    for (let row = 0; row <= segments; row++) {
        const v = row / segments;
        const latDeg = latMax + (latMin - latMax) * v;
        const latRad = latDeg * DEG2RAD;

        // ★ 外层循环预算 sinLat / cosLat
        // 同行所有列共享纬度——消除内层 (segments+1) 倍重复 sin/cos 调用
        // sinLat 还被 2.5D Mercator Y 投影公式复用
        const sinLat = Math.sin(latRad);
        const cosLat = Math.cos(latRad);

        // ★ Mercator UV V 每行计算一次
        // morph 函数不做极地延伸（latMax/latMin 均在 ±85.051° 以内），
        // textureV 自然落在 [0,1] 范围，但保留 clamp 作为防御
        const rawTextureV = useMercatorUV
            ? (mercatorY(sinLat, cosLat) - mercNorth) * invMercRange
            : v;
        const textureV = Math.max(0, Math.min(1, rawTextureV));

        for (let col = 0; col <= segments; col++) {
            const u = col / segments;
            const lngDeg = lngMin + (lngMax - lngMin) * u;
            const lngRad = lngDeg * DEG2RAD;
            const idx = (row * n1 + col) * 11;

            // 2.5D 相对坐标（Mercator 世界像素 - 相机中心）
            const mx = ((lngDeg + 180) / 360) * worldSize2D - centerWorld2D[0];
            // ★ 复用外层 sinLat，避免内层每顶点重复 Math.sin(latRad)
            // Mercator Y 投影公式：y = 0.5 - ln((1+sinφ)/(1-sinφ))/(4π)
            const my = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * PI))
                       * worldSize2D - centerWorld2D[1];
            out[idx]     = mx;
            out[idx + 1] = my;
            out[idx + 2] = 0;

            // 3D RTE 坐标（ECEF - 相机 ECEF），使用参数化椭球体
            localGeodeticToECEF(_ecefBuf, lngRad, latRad, 0, ellipsoid);
            out[idx + 3] = _ecefBuf[0] - camECEF[0];
            out[idx + 4] = _ecefBuf[1] - camECEF[1];
            out[idx + 5] = _ecefBuf[2] - camECEF[2];

            // ★ 法线：复用外层 sinLat/cosLat，内联球面近似计算
            // (cosLat·cosLon)² + (cosLat·sinLon)² + sinLat² = 1（精确单位向量）
            const cosLon = Math.cos(lngRad);
            const sinLon = Math.sin(lngRad);
            out[idx + 6] = cosLat * cosLon;
            out[idx + 7] = cosLat * sinLon;
            out[idx + 8] = sinLat;

            // UV：U 线性（经度均匀），V 已在外层预算（★ Mercator 非线性修复）
            out[idx + 9]  = u;
            out[idx + 10] = textureV;
        }
    }

    return out;
}
