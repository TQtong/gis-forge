// ============================================================
// scene/reservoir/dam-geometry.ts
// 参数化 3D 拱形混凝土重力坝、5 孔 WES 溢流堰、可旋转弧形钢闸门、
// 坝顶交通桥与门式启闭机、坝后水电站厂房、消力池护坦与挑流水舌网格构建器。
// 严格遵守 L4 依赖边界：零外部模型/库依赖，仅引用 L0 与同模块常量。
// ============================================================

import {
  DAM_ARCH_RADIUS_M,
  DAM_HALF_SPAN_M,
  ELEV_DAM_CREST_M,
  ELEV_FLIP_BUCKET_M,
  ELEV_RIVERBED_M,
  ELEV_SPILLWAY_CREST_M,
  RESERVOIR_BASE_DATUM_M,
} from './canyon-terrain.ts';
import {
  FLIP_BUCKET_ANGLE_RAD,
  SPILLWAY_GATE_COUNT,
  SPILLWAY_GATE_WIDTH_M,
} from './hydrology-engine.ts';

// ======================== 顶点布局与材质/拾取常量 ========================

/** 大坝网格交错顶点浮点步幅：`[x, y, zLocal, nx, ny, nz, u, v, materialId, partToken]`。 */
export const DAM_VERTEX_FLOATS = 10;

/** 大坝网格顶点字节步幅（40 bytes）。 */
export const DAM_VERTEX_BYTES = DAM_VERTEX_FLOATS * 4;

/** 材质编号：主坝体大体积混凝土（带施工横缝/水平升层纹路）。 */
export const MAT_CONCRETE_MAIN = 0;
/** 材质编号：溢流堰高速过水抗冲磨混凝土。 */
export const MAT_CONCRETE_SPILLWAY = 1;
/** 材质编号：弧形钢闸门与支臂防锈涂装钢材。 */
export const MAT_STEEL_GATE = 2;
/** 材质编号：坝顶门式启闭机工程安全黄涂装钢构。 */
export const MAT_GANTRY_YELLOW = 3;
/** 材质编号：坝顶交通桥沥青路面。 */
export const MAT_ROAD_ASPHALT = 4;
/** 材质编号：水电站厂房外墙与透视窗带。 */
export const MAT_POWERHOUSE_WALL = 5;
/** 材质编号：压力引水钢管深灰金属漆。 */
export const MAT_PENSTOCK_STEEL = 6;
/** 材质编号：上游水位标尺高对比刻度涂装。 */
export const MAT_STAFF_GAUGE = 7;
/** 材质编号：护栏、灯柱与警示设施亮色金属。 */
export const MAT_WARNING_ACCENT = 8;

/** GPU Color-ID 局部拾取 Token：拱形混凝土大坝主体。 */
export const DAM_PICK_BODY = 1;
/** GPU Color-ID 局部拾取 Token：5 孔 WES 溢流坝段与挑流鼻坎。 */
export const DAM_PICK_SPILLWAY = 2;
/** GPU Color-ID 局部拾取 Token：坝顶交通桥与门式启闭机。 */
export const DAM_PICK_CREST_CRANE = 3;
/** GPU Color-ID 局部拾取 Token：坝后水电站厂房与压力钢管。 */
export const DAM_PICK_POWERHOUSE = 4;
/** GPU Color-ID 局部拾取 Token：下游消力池护坦与导墙。 */
export const DAM_PICK_STILLING_BASIN = 5;
/** GPU Color-ID 局部拾取 Token：上游水位标尺塔。 */
export const DAM_PICK_STAFF_GAUGE = 6;
/** GPU Color-ID 局部拾取 Token 基址：#1–#5 孔弧形钢闸门（分别占用 11..15）。 */
export const DAM_PICK_GATE_BASE = 11;
/** GPU Color-ID 局部拾取 Token：上游水库水体。 */
export const DAM_PICK_RESERVOIR_WATER = 16;
/** GPU Color-ID 局部拾取 Token：下游尾水河道。 */
export const DAM_PICK_TAILWATER = 17;
/** 水库大坝图层向 MapFull 申请的局部拾取 Token 总数。 */
export const DAM_TOTAL_PICK_TOKENS = 20;

// ======================== 大坝关键几何尺寸常量 ========================

/** 大坝基础埋深局部高程（zLocal = 12 m，深嵌于 zLocal = 30 m 河床基岩以下 18 m）。 */
const DAM_BASE_Z = ELEV_RIVERBED_M - RESERVOIR_BASE_DATUM_M - 18.0; // 12 m

/** 溢流堰顶局部高程（zLocal = 118 m，海拔 518 m）。 */
const SPILLWAY_CREST_Z = ELEV_SPILLWAY_CREST_M - RESERVOIR_BASE_DATUM_M; // 118 m

/** 挑流鼻坎出口局部高程（zLocal = 74 m，海拔 474 m）。 */
const FLIP_BUCKET_Z = ELEV_FLIP_BUCKET_M - RESERVOIR_BASE_DATUM_M; // 74 m

/** 坝顶交通桥面局部高程（zLocal = 175 m，海拔 575 m）。 */
const DAM_TOP_Z = ELEV_DAM_CREST_M - RESERVOIR_BASE_DATUM_M; // 175 m

/** 河床消力池基准局部高程（zLocal = 30 m，海拔 430 m）。 */
const RIVERBED_Z = ELEV_RIVERBED_M - RESERVOIR_BASE_DATUM_M; // 30 m

/** 分水闸墩宽度（米）。 */
const PIER_WIDTH_M = 4.6;

/** 相邻溢流孔中心沿拱弧间距（米，14 m 净宽 + 4.6 m 闸墩 = 18.6 m）。 */
export const SPILLWAY_BAY_PITCH_M = SPILLWAY_GATE_WIDTH_M + PIER_WIDTH_M;

/** 5 孔溢流段半弧长（米，含两端边墩）。 */
const SPILLWAY_HALF_ARC_M = (SPILLWAY_GATE_COUNT * SPILLWAY_BAY_PITCH_M + PIER_WIDTH_M) * 0.5;

/** 拱形主坝体半弧长（米，两端深入两岸山体基岩 > 50 m）。 */
const DAM_MAX_ARC_M = Math.asin(Math.min(0.9, DAM_HALF_SPAN_M / DAM_ARCH_RADIUS_M)) * DAM_ARCH_RADIUS_M + 14.0;

/** 弧形闸门面板曲率半径（米，等于支臂长度）。 */
const RADIAL_GATE_RADIUS_M = 17.5;

/** 弧形闸门面板高度（米，覆盖堰顶以上 21 m 挡水高度）。 */
const RADIAL_GATE_HEIGHT_M = 21.0;

/** 弧形闸门全开最大绕铰轴旋转角（弧度，约 54°，完全脱离急流水面）。 */
export const RADIAL_GATE_MAX_ROTATION_RAD = (54.0 * Math.PI) / 180.0;

// ======================== 数据接口 ========================

/**
 * 打包好的索引三角形网格数据，可直接上传至 WebGPU GPUBuffer。
 */
export interface PackedIndexedMesh {
  /** 交错顶点数组（步幅 `DAM_VERTEX_FLOATS = 10` floats）。 */
  readonly vertices: Float32Array;
  /** 三角形索引数组（CCW 外法向）。 */
  readonly indices: Uint32Array;
  /** 顶点数量。 */
  readonly vertexCount: number;
  /** 索引数量。 */
  readonly indexCount: number;
}

/**
 * 单孔可动弧形钢闸门的支铰安装位姿与挑流鼻坎出口运动学参数。
 */
export interface SpillwayBayDescriptor {
  /** 闸孔索引 `0..4`（对应 #1–#5 泄洪孔）。 */
  readonly bayIndex: number;
  /** 沿大坝拱轴的弧长坐标（米，中孔为 0）。 */
  readonly arcPositionM: number;
  /** 沿拱轴方位角（弧度）。 */
  readonly archThetaRad: number;
  /** 弧形闸门支铰中心站点局部坐标 `[x, y, zLocal]`（米）。 */
  readonly hingeOrigin: readonly [number, number, number];
  /** 挑流鼻坎出口中心站点局部坐标 `[x, y, zLocal]`（米）。 */
  readonly bucketLipOrigin: readonly [number, number, number];
  /** 挑流鼻坎出射单位方向矢量 `[dx, dy, dz]`（已包含 28° 向上挑角）。 */
  readonly bucketExitDir: readonly [number, number, number];
  /** 闸孔宽度方向单位切矢量 `[tx, ty, 0]`。 */
  readonly tangentDir: readonly [number, number, number];
  /** GPU 拾取局部 Token（11..15）。 */
  readonly pickToken: number;
}

/**
 * 完整大坝三维工程模型集合（静态主坝 + 可旋转单扇闸门原型 + 可移动门机 + 5 孔泄槽挑流带）。
 */
export interface DamModelBundle {
  /** 静态主体网格（主拱坝、溢流堰、6 闸墩、坝顶桥、护栏灯柱、厂房与钢管、消力池、标尺塔）。 */
  readonly staticDamMesh: PackedIndexedMesh;
  /** 单扇弧形钢闸门局部空间网格（原点位于支铰轴，围绕局部 X 轴旋转即可真实启闭）。 */
  readonly radialGateLocalMesh: PackedIndexedMesh;
  /** 坝顶黄色门式启闭机局部空间网格（原点位于坝顶轨道中心，可沿拱轴平移）。 */
  readonly gantryCraneLocalMesh: PackedIndexedMesh;
  /**
   * 5 孔泄槽高速急流 + 抛物线挑流水舌共享基础网格。
   * `meta.x = bayIndex (0..4)`，`meta.y = isBallisticJet (0 = 贴壁泄槽, 1 = 自由挑流抛物线)`。
   */
  readonly spillwayWaterRibbonMesh: PackedIndexedMesh;
  /** 5 孔溢流表孔支铰与鼻坎出口完整运动学描述符。 */
  readonly bays: readonly SpillwayBayDescriptor[];
}

// ======================== 轻量网格累加构建器 ========================

/**
 * 内部三角形网格构建器，统一完成平面/曲面拼接、法线归一化与 CCW 绕序保证。
 */
class MeshBuilder {
  private readonly verts: number[] = [];
  private readonly idxs: number[] = [];

  /** 当前已压入顶点数。 */
  get vertexCount(): number {
    return this.verts.length / DAM_VERTEX_FLOATS;
  }

  /**
   * 压入单个顶点并返回其索引。
   */
  pushVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    materialId: number,
    partToken: number,
  ): number {
    const len = Math.hypot(nx, ny, nz);
    const inv = len > 1e-8 ? 1.0 / len : 1.0;
    const fnx = len > 1e-8 ? nx * inv : 0.0;
    const fny = len > 1e-8 ? ny * inv : 0.0;
    const fnz = len > 1e-8 ? nz * inv : 1.0;
    const index = this.vertexCount;
    this.verts.push(x, y, z, fnx, fny, fnz, u, v, materialId, partToken);
    return index;
  }

  /**
   * 按自动面法线添加扁平着色四边形（`p0 -> p1 -> p2 -> p3` CCW 面向外部）。
   */
  addFlatQuad(
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    materialId: number,
    partToken: number,
  ): void {
    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p3[0] - p0[0];
    const e2y = p3[1] - p0[1];
    const e2z = p3[2] - p0[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (Math.hypot(nx, ny, nz) < 1e-7) return;

    const i0 = this.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, materialId, partToken);
    const i1 = this.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v0, materialId, partToken);
    const i2 = this.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, u1, v1, materialId, partToken);
    const i3 = this.pushVertex(p3[0], p3[1], p3[2], nx, ny, nz, u0, v1, materialId, partToken);
    this.idxs.push(i0, i1, i2, i0, i2, i3);
  }

  /**
   * 在任意局部正交坐标系中压入实体六面体（用于建筑、厂房、护栏、门机梁柱等）。
   */
  addOrientedBox(
    center: readonly [number, number, number],
    axisX: readonly [number, number, number],
    axisY: readonly [number, number, number],
    axisZ: readonly [number, number, number],
    halfX: number,
    halfY: number,
    halfZ: number,
    materialId: number,
    partToken: number,
    uvScale = 0.05,
  ): void {
    const corner = (sx: number, sy: number, sz: number): [number, number, number] => [
      center[0] + axisX[0] * sx * halfX + axisY[0] * sy * halfY + axisZ[0] * sz * halfZ,
      center[1] + axisX[1] * sx * halfX + axisY[1] * sy * halfY + axisZ[1] * sz * halfZ,
      center[2] + axisX[2] * sx * halfX + axisY[2] * sy * halfY + axisZ[2] * sz * halfZ,
    ];

    const c000 = corner(-1, -1, -1);
    const c100 = corner(1, -1, -1);
    const c110 = corner(1, 1, -1);
    const c010 = corner(-1, 1, -1);
    const c001 = corner(-1, -1, 1);
    const c101 = corner(1, -1, 1);
    const c111 = corner(1, 1, 1);
    const c011 = corner(-1, 1, 1);

    const ux = halfX * 2 * uvScale;
    const uy = halfY * 2 * uvScale;
    const uz = halfZ * 2 * uvScale;

    // +Z 顶面与 -Z 底面
    this.addFlatQuad(c001, c101, c111, c011, 0, 0, ux, uy, materialId, partToken);
    this.addFlatQuad(c010, c110, c100, c000, 0, 0, ux, uy, materialId, partToken);
    // +Y 与 -Y 侧面
    this.addFlatQuad(c110, c010, c011, c111, 0, 0, ux, uz, materialId, partToken);
    this.addFlatQuad(c000, c100, c101, c001, 0, 0, ux, uz, materialId, partToken);
    // +X 与 -X 端面
    this.addFlatQuad(c100, c110, c111, c101, 0, 0, uy, uz, materialId, partToken);
    this.addFlatQuad(c010, c000, c001, c011, 0, 0, uy, uz, materialId, partToken);
  }

  /**
   * 压入任意起止点的光滑圆柱管段（用于压力钢管、灯柱、闸门转轴与支臂）。
   */
  addCylinder(
    pStart: readonly [number, number, number],
    pEnd: readonly [number, number, number],
    radiusStart: number,
    radiusEnd: number,
    radialSegments: number,
    materialId: number,
    partToken: number,
  ): void {
    const dx = pEnd[0] - pStart[0];
    const dy = pEnd[1] - pStart[1];
    const dz = pEnd[2] - pStart[2];
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-5) return;

    const ax = dx / length;
    const ay = dy / length;
    const az = dz / length;

    // 构造与轴向正交的基向量 U, V
    const refX = Math.abs(az) < 0.9 ? 0 : 1;
    const refY = Math.abs(az) < 0.9 ? 0 : 0;
    const refZ = Math.abs(az) < 0.9 ? 1 : 0;
    let ux = ay * refZ - az * refY;
    let uy = az * refX - ax * refZ;
    let uz = ax * refY - ay * refX;
    const uLen = Math.hypot(ux, uy, uz);
    ux /= uLen;
    uy /= uLen;
    uz /= uLen;
    const vx = ay * uz - az * uy;
    const vy = az * ux - ax * uz;
    const vz = ax * uy - ay * ux;

    const ring0: number[] = [];
    const ring1: number[] = [];
    for (let i = 0; i <= radialSegments; i++) {
      const a = (i / radialSegments) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const nx = ux * ca + vx * sa;
      const ny = uy * ca + vy * sa;
      const nz = uz * ca + vz * sa;
      const uCoord = i / radialSegments;

      ring0.push(
        this.pushVertex(
          pStart[0] + nx * radiusStart,
          pStart[1] + ny * radiusStart,
          pStart[2] + nz * radiusStart,
          nx,
          ny,
          nz,
          uCoord,
          0,
          materialId,
          partToken,
        ),
      );
      ring1.push(
        this.pushVertex(
          pEnd[0] + nx * radiusEnd,
          pEnd[1] + ny * radiusEnd,
          pEnd[2] + nz * radiusEnd,
          nx,
          ny,
          nz,
          uCoord,
          length * 0.08,
          materialId,
          partToken,
        ),
      );
    }

    for (let i = 0; i < radialSegments; i++) {
      const a0 = ring0[i]!;
      const b0 = ring0[i + 1]!;
      const a1 = ring1[i]!;
      const b1 = ring1[i + 1]!;
      this.idxs.push(a0, b0, b1, a0, b1, a1);
    }
  }

  /**
   * 压入由任意索引组成的三角形。
   */
  pushTri(i0: number, i1: number, i2: number): void {
    this.idxs.push(i0, i1, i2);
  }

  /**
   * 打包为不可变 TypedArray 网格。
   */
  build(): PackedIndexedMesh {
    return {
      vertices: new Float32Array(this.verts),
      indices: new Uint32Array(this.idxs),
      vertexCount: this.vertexCount,
      indexCount: this.idxs.length,
    };
  }
}

// ======================== 拱坝坐标映射辅助 ========================

/**
 * 将拱柱面坐标 `(arcS, radialOffset, zLocal)` 映射至站点局部直角坐标 `[x, y, zLocal]`。
 * - `arcS`: 沿拱轴弧长（米，拱顶 0，右岸为正）
 * - `radialOffset`: 径向偏移（米，`> 0` 向上游库区，`< 0` 向下游河谷）
 * - `zLocal`: 局部高度（米，相对 400 m 基准面）
 */
function archToSite(arcS: number, radialOffset: number, zLocal: number): [number, number, number] {
  const theta = arcS / DAM_ARCH_RADIUS_M;
  const r = DAM_ARCH_RADIUS_M + radialOffset;
  return [r * Math.sin(theta), r * Math.cos(theta) - DAM_ARCH_RADIUS_M, zLocal];
}

/**
 * 返回拱轴弧长 `arcS` 处的切向（沿东向 +arcS）与径向（向上游 +radial）单位向量。
 */
function archBasis(arcS: number): {
  theta: number;
  tan: [number, number, number];
  rad: [number, number, number];
} {
  const theta = arcS / DAM_ARCH_RADIUS_M;
  const s = Math.sin(theta);
  const c = Math.cos(theta);
  return {
    theta,
    tan: [c, -s, 0],
    rad: [s, c, 0],
  };
}

/**
 * 计算非溢流主坝段在归一化高度 `t ∈ [0, 1]`（自 `DAM_BASE_Z` 至 `DAM_TOP_Z`）处的上下游径向轮廓。
 */
function mainDamProfile(t: number): { rUp: number; rDown: number; z: number } {
  const z = DAM_BASE_Z + t * (DAM_TOP_Z - DAM_BASE_Z);
  // 上游迎水弧面微斜防渗坡，下游背水面呈优雅重力拱坝弧形变厚
  const rUp = 17.5 - 7.5 * t + 2.5 * t * t;
  const rDown = -47.0 + 44.5 * Math.pow(t, 0.72);
  return { rUp, rDown, z };
}

/**
 * 计算 WES 溢流堰 + 泄槽 + 28° 上翘挑流鼻坎剖面点序列（从上游堰顶前缘至鼻坎出口唇缘）。
 * 每一点返回 `[radialOffset, zLocal]`。
 */
function buildSpillwayChuteProfile(): readonly (readonly [number, number])[] {
  const pts: [number, number][] = [];
  // 1. 堰顶上游圆弧过渡与 WES 实用堰顶（radialOffset: +12.5 -> -4.0, z: 115.0 -> 118.0 -> 114.0）
  pts.push([12.5, SPILLWAY_CREST_Z - 3.2]);
  pts.push([9.5, SPILLWAY_CREST_Z - 0.8]);
  pts.push([5.0, SPILLWAY_CREST_Z]);
  pts.push([0.5, SPILLWAY_CREST_Z - 0.35]);
  pts.push([-4.5, SPILLWAY_CREST_Z - 2.6]);
  pts.push([-10.5, SPILLWAY_CREST_Z - 7.8]);
  // 2. 陡坡高速泄槽（约 50° 倾角直泄而下）
  pts.push([-18.5, SPILLWAY_CREST_Z - 17.5]);
  pts.push([-27.5, SPILLWAY_CREST_Z - 29.0]);
  pts.push([-36.0, SPILLWAY_CREST_Z - 39.2]);
  // 3. 反弧凹面挑流鼻坎：最低谷 z = 69.5 m 后平滑上翘 28° 至出口唇缘 (radial = -55.5, z = 74.0)
  pts.push([-43.0, FLIP_BUCKET_Z - 4.2]);
  pts.push([-49.5, FLIP_BUCKET_Z - 3.1]);
  pts.push([-55.5, FLIP_BUCKET_Z]);
  return pts;
}

// ======================== 子结构几何构建函数 ========================

/**
 * 沿给定弧段 `[sStart, sEnd]` 扫掠生成封闭拱形混凝土非溢流坝体。
 */
function appendArchDamWing(
  mb: MeshBuilder,
  sStart: number,
  sEnd: number,
  arcSegments: number,
  heightSegments: number,
): void {
  const prof: { rUp: number; rDown: number; z: number }[] = [];
  for (let j = 0; j <= heightSegments; j++) {
    prof.push(mainDamProfile(j / heightSegments));
  }

  for (let i = 0; i < arcSegments; i++) {
    const s0 = sStart + (i / arcSegments) * (sEnd - sStart);
    const s1 = sStart + ((i + 1) / arcSegments) * (sEnd - sStart);
    const u0 = s0 * 0.04;
    const u1 = s1 * 0.04;

    for (let j = 0; j < heightSegments; j++) {
      const p0 = prof[j]!;
      const p1 = prof[j + 1]!;
      const v0 = p0.z * 0.04;
      const v1 = p1.z * 0.04;

      // 上游迎水弧面（朝 +radial / 上游）
      mb.addFlatQuad(
        archToSite(s0, p0.rUp, p0.z),
        archToSite(s0, p1.rUp, p1.z),
        archToSite(s1, p1.rUp, p1.z),
        archToSite(s1, p0.rUp, p0.z),
        u0,
        v0,
        u1,
        v1,
        MAT_CONCRETE_MAIN,
        DAM_PICK_BODY,
      );

      // 下游背水阶梯弧面（朝 -radial / 下游）
      mb.addFlatQuad(
        archToSite(s0, p0.rDown, p0.z),
        archToSite(s1, p0.rDown, p0.z),
        archToSite(s1, p1.rDown, p1.z),
        archToSite(s0, p1.rDown, p1.z),
        u0,
        v0,
        u1,
        v1,
        MAT_CONCRETE_MAIN,
        DAM_PICK_BODY,
      );
    }

    // 坝顶封盖面与底面
    const top = prof[heightSegments]!;
    mb.addFlatQuad(
      archToSite(s0, top.rDown, top.z),
      archToSite(s1, top.rDown, top.z),
      archToSite(s1, top.rUp, top.z),
      archToSite(s0, top.rUp, top.z),
      u0,
      0,
      u1,
      1,
      MAT_CONCRETE_MAIN,
      DAM_PICK_BODY,
    );
  }

  // 两端封口横截面，保证实体闭合并与溢流段无缝贴合
  for (const [sCap, flip] of [
    [sStart, false],
    [sEnd, true],
  ] as const) {
    for (let j = 0; j < heightSegments; j++) {
      const p0 = prof[j]!;
      const p1 = prof[j + 1]!;
      const a = archToSite(sCap, p0.rDown, p0.z);
      const b = archToSite(sCap, p0.rUp, p0.z);
      const c = archToSite(sCap, p1.rUp, p1.z);
      const d = archToSite(sCap, p1.rDown, p1.z);
      if (flip) {
        mb.addFlatQuad(a, b, c, d, 0, p0.z * 0.04, 2, p1.z * 0.04, MAT_CONCRETE_MAIN, DAM_PICK_BODY);
      } else {
        mb.addFlatQuad(b, a, d, c, 0, p0.z * 0.04, 2, p1.z * 0.04, MAT_CONCRETE_MAIN, DAM_PICK_BODY);
      }
    }
  }
}

/**
 * 构建 5 孔溢流坝基座、光滑 WES 曲线泄槽、28° 挑流鼻坎与 6 座圆头分水闸墩。
 */
function appendSpillwayStructure(mb: MeshBuilder, chuteProfile: readonly (readonly [number, number])[]): void {
  const sMin = -SPILLWAY_HALF_ARC_M;
  const sMax = SPILLWAY_HALF_ARC_M;
  const arcSegs = 24;

  // 1. 溢流坝段实体（基岩 z = 12 m 至 WES 曲线顶部与挑流鼻坎）
  const lipPt = chuteProfile[chuteProfile.length - 1]!;
  const upPt = chuteProfile[0]!;
  const baseProfile = mainDamProfile(0);

  for (let i = 0; i < arcSegs; i++) {
    const s0 = sMin + (i / arcSegs) * (sMax - sMin);
    const s1 = sMin + ((i + 1) / arcSegs) * (sMax - sMin);
    const u0 = s0 * 0.05;
    const u1 = s1 * 0.05;

    // 溢流段上游竖直防渗迎水面（z = 12 -> 114.8 m）
    mb.addFlatQuad(
      archToSite(s0, baseProfile.rUp, DAM_BASE_Z),
      archToSite(s0, upPt[0], upPt[1]),
      archToSite(s1, upPt[0], upPt[1]),
      archToSite(s1, baseProfile.rUp, DAM_BASE_Z),
      u0,
      0,
      u1,
      4,
      MAT_CONCRETE_MAIN,
      DAM_PICK_SPILLWAY,
    );

    // 连续光滑 WES 实用堰面 + 泄槽 + 反弧挑流鼻坎顶面
    for (let k = 0; k < chuteProfile.length - 1; k++) {
      const a = chuteProfile[k]!;
      const b = chuteProfile[k + 1]!;
      const v0 = k / (chuteProfile.length - 1);
      const v1 = (k + 1) / (chuteProfile.length - 1);
      mb.addFlatQuad(
        archToSite(s0, b[0], b[1]),
        archToSite(s1, b[0], b[1]),
        archToSite(s1, a[0], a[1]),
        archToSite(s0, a[0], a[1]),
        u0,
        v0 * 4,
        u1,
        v1 * 4,
        MAT_CONCRETE_SPILLWAY,
        DAM_PICK_SPILLWAY,
      );
    }

    // 鼻坎悬挑底面与下游基础封墙（从唇缘 z = 74 m 收回到坝基 z = 12 m）
    mb.addFlatQuad(
      archToSite(s0, -47.0, DAM_BASE_Z),
      archToSite(s1, -47.0, DAM_BASE_Z),
      archToSite(s1, lipPt[0], lipPt[1] - 6.0),
      archToSite(s0, lipPt[0], lipPt[1] - 6.0),
      u0,
      0,
      u1,
      2.5,
      MAT_CONCRETE_MAIN,
      DAM_PICK_SPILLWAY,
    );
    // 鼻坎前唇厚度端面（6 m 厚挑坎唇缘，结构稳健有体量感）
    mb.addFlatQuad(
      archToSite(s0, lipPt[0], lipPt[1] - 6.0),
      archToSite(s1, lipPt[0], lipPt[1] - 6.0),
      archToSite(s1, lipPt[0], lipPt[1]),
      archToSite(s0, lipPt[0], lipPt[1]),
      u0,
      0,
      u1,
      0.3,
      MAT_CONCRETE_SPILLWAY,
      DAM_PICK_SPILLWAY,
    );
  }

  // 2. 6 座高耸分水闸墩与泄槽导墙（在每个闸孔之间与外侧）
  for (let p = 0; p <= SPILLWAY_GATE_COUNT; p++) {
    const sCenter = -SPILLWAY_HALF_ARC_M + PIER_WIDTH_M * 0.5 + p * SPILLWAY_BAY_PITCH_M;
    const halfW = PIER_WIDTH_M * 0.5;
    const sL = sCenter - halfW;
    const sR = sCenter + halfW;

    // 2a. 上部闸墩（z = 114 -> 175 m，支撑弧形闸门支铰与坝顶交通桥）
    const rFront = 16.0;
    const rBack = -22.0;
    const zBot = SPILLWAY_CREST_Z - 4.0;
    const zTop = DAM_TOP_Z;

    // 左右墩面
    mb.addFlatQuad(
      archToSite(sL, rBack, zBot),
      archToSite(sL, rFront, zBot),
      archToSite(sL, rFront, zTop),
      archToSite(sL, rBack, zTop),
      0,
      0,
      1.8,
      2.6,
      MAT_CONCRETE_MAIN,
      DAM_PICK_SPILLWAY,
    );
    mb.addFlatQuad(
      archToSite(sR, rFront, zBot),
      archToSite(sR, rBack, zBot),
      archToSite(sR, rBack, zTop),
      archToSite(sR, rFront, zTop),
      0,
      0,
      1.8,
      2.6,
      MAT_CONCRETE_MAIN,
      DAM_PICK_SPILLWAY,
    );
    // 闸墩背水面、顶部与圆弧分水迎水墩头（4 段棱柱近似流线圆头）
    mb.addFlatQuad(
      archToSite(sL, rBack, zBot),
      archToSite(sR, rBack, zBot),
      archToSite(sR, rBack, zTop),
      archToSite(sL, rBack, zTop),
      0,
      0,
      0.3,
      2.6,
      MAT_CONCRETE_MAIN,
      DAM_PICK_SPILLWAY,
    );
    mb.addFlatQuad(
      archToSite(sL, rBack, zTop),
      archToSite(sR, rBack, zTop),
      archToSite(sR, rFront, zTop),
      archToSite(sL, rFront, zTop),
      0,
      0,
      0.3,
      1.8,
      MAT_CONCRETE_MAIN,
      DAM_PICK_SPILLWAY,
    );

    const noseSteps = 4;
    for (let k = 0; k < noseSteps; k++) {
      const a0 = -Math.PI * 0.5 + (k / noseSteps) * Math.PI;
      const a1 = -Math.PI * 0.5 + ((k + 1) / noseSteps) * Math.PI;
      const sA = sCenter + Math.sin(a0) * halfW;
      const rA = rFront + Math.cos(a0) * halfW * 1.45;
      const sB = sCenter + Math.sin(a1) * halfW;
      const rB = rFront + Math.cos(a1) * halfW * 1.45;
      mb.addFlatQuad(
        archToSite(sA, rA, zBot),
        archToSite(sA, rA, zTop),
        archToSite(sB, rB, zTop),
        archToSite(sB, rB, zBot),
        0,
        0,
        0.2,
        2.6,
        MAT_CONCRETE_MAIN,
        DAM_PICK_SPILLWAY,
      );
    }

    // 2b. 沿陡坡泄槽延伸至挑流鼻坎的分水导墙（高出泄槽底面 6.5 m，束水导流）
    for (let k = 2; k < chuteProfile.length - 1; k++) {
      const p0 = chuteProfile[k]!;
      const p1 = chuteProfile[k + 1]!;
      const wallH = 7.0;
      const gw = halfW * 0.55;
      const gsL = sCenter - gw;
      const gsR = sCenter + gw;
      mb.addFlatQuad(
        archToSite(gsL, p1[0], p1[1]),
        archToSite(gsL, p0[0], p0[1]),
        archToSite(gsL, p0[0], p0[1] + wallH),
        archToSite(gsL, p1[0], p1[1] + wallH),
        0,
        0,
        0.6,
        0.35,
        MAT_CONCRETE_SPILLWAY,
        DAM_PICK_SPILLWAY,
      );
      mb.addFlatQuad(
        archToSite(gsR, p0[0], p0[1]),
        archToSite(gsR, p1[0], p1[1]),
        archToSite(gsR, p1[0], p1[1] + wallH),
        archToSite(gsR, p0[0], p0[1] + wallH),
        0,
        0,
        0.6,
        0.35,
        MAT_CONCRETE_SPILLWAY,
        DAM_PICK_SPILLWAY,
      );
      mb.addFlatQuad(
        archToSite(gsL, p1[0], p1[1] + wallH),
        archToSite(gsR, p1[0], p1[1] + wallH),
        archToSite(gsR, p0[0], p0[1] + wallH),
        archToSite(gsL, p0[0], p0[1] + wallH),
        0,
        0,
        0.2,
        0.6,
        MAT_CONCRETE_SPILLWAY,
        DAM_PICK_SPILLWAY,
      );
    }
  }
}

/**
 * 构建贯穿整个拱坝顶部的悬挑交通桥面、双侧防撞护栏与夜景灯柱。
 */
function appendCrestBridge(mb: MeshBuilder): void {
  const sLimit = DAM_MAX_ARC_M - 10.0;
  const segs = 40;
  const deckBotZ = DAM_TOP_Z - 1.8;
  const deckTopZ = DAM_TOP_Z + 0.5;
  const roadZ = DAM_TOP_Z + 0.65;
  const rUp = 15.2;
  const rDown = -5.2;
  const railH = 1.65;

  for (let i = 0; i < segs; i++) {
    const s0 = -sLimit + (i / segs) * (sLimit * 2);
    const s1 = -sLimit + ((i + 1) / segs) * (sLimit * 2);
    const u0 = s0 * 0.08;
    const u1 = s1 * 0.08;

    // 悬挑混凝土桥面板上下侧边
    mb.addFlatQuad(
      archToSite(s0, rDown, deckTopZ),
      archToSite(s1, rDown, deckTopZ),
      archToSite(s1, rUp, deckTopZ),
      archToSite(s0, rUp, deckTopZ),
      u0,
      0,
      u1,
      1,
      MAT_CONCRETE_MAIN,
      DAM_PICK_CREST_CRANE,
    );
    // 沥青行车道（略高于混凝土桥板，左右预留人行道与门机轨道）
    mb.addFlatQuad(
      archToSite(s0, rDown + 2.4, roadZ),
      archToSite(s1, rDown + 2.4, roadZ),
      archToSite(s1, rUp - 2.4, roadZ),
      archToSite(s0, rUp - 2.4, roadZ),
      u0,
      0,
      u1,
      1,
      MAT_ROAD_ASPHALT,
      DAM_PICK_CREST_CRANE,
    );
    // 上游/下游挑檐梁侧面
    mb.addFlatQuad(
      archToSite(s0, rUp, deckBotZ),
      archToSite(s0, rUp, deckTopZ),
      archToSite(s1, rUp, deckTopZ),
      archToSite(s1, rUp, deckBotZ),
      u0,
      0,
      u1,
      0.2,
      MAT_CONCRETE_MAIN,
      DAM_PICK_CREST_CRANE,
    );
    mb.addFlatQuad(
      archToSite(s0, rDown, deckBotZ),
      archToSite(s1, rDown, deckBotZ),
      archToSite(s1, rDown, deckTopZ),
      archToSite(s0, rDown, deckTopZ),
      u0,
      0,
      u1,
      0.2,
      MAT_CONCRETE_MAIN,
      DAM_PICK_CREST_CRANE,
    );
    // 桥底面（跨越 5 孔溢流孔顶部）
    mb.addFlatQuad(
      archToSite(s0, rUp, deckBotZ),
      archToSite(s1, rUp, deckBotZ),
      archToSite(s1, rDown, deckBotZ),
      archToSite(s0, rDown, deckBotZ),
      u0,
      0,
      u1,
      1,
      MAT_CONCRETE_MAIN,
      DAM_PICK_CREST_CRANE,
    );

    // 上游与下游双侧防撞矮墙护栏
    for (const rRail of [rUp - 0.55, rDown + 0.55]) {
      const rIn = rRail - 0.3;
      const rOut = rRail + 0.3;
      mb.addFlatQuad(
        archToSite(s0, rOut, deckTopZ),
        archToSite(s0, rOut, deckTopZ + railH),
        archToSite(s1, rOut, deckTopZ + railH),
        archToSite(s1, rOut, deckTopZ),
        u0,
        0,
        u1,
        0.2,
        MAT_WARNING_ACCENT,
        DAM_PICK_CREST_CRANE,
      );
      mb.addFlatQuad(
        archToSite(s0, rIn, deckTopZ),
        archToSite(s1, rIn, deckTopZ),
        archToSite(s1, rIn, deckTopZ + railH),
        archToSite(s0, rIn, deckTopZ + railH),
        u0,
        0,
        u1,
        0.2,
        MAT_WARNING_ACCENT,
        DAM_PICK_CREST_CRANE,
      );
      mb.addFlatQuad(
        archToSite(s0, rIn, deckTopZ + railH),
        archToSite(s1, rIn, deckTopZ + railH),
        archToSite(s1, rOut, deckTopZ + railH),
        archToSite(s0, rOut, deckTopZ + railH),
        u0,
        0,
        u1,
        0.1,
        MAT_WARNING_ACCENT,
        DAM_PICK_CREST_CRANE,
      );
    }

    // 每隔 4 段竖立一对坝顶路灯柱
    if (i % 4 === 2) {
      const pBase = archToSite(s0, rDown + 1.1, deckTopZ + railH);
      const pTop = archToSite(s0, rDown + 1.1, deckTopZ + railH + 6.8);
      mb.addCylinder(pBase, pTop, 0.22, 0.14, 6, MAT_WARNING_ACCENT, DAM_PICK_CREST_CRANE);
    }
  }
}

/**
 * 构建坝后右岸水电站厂房（主厂房、安装间、变压器廊道）与 3 条大直径压力引水钢管。
 */
function appendPowerhouseAndPenstocks(mb: MeshBuilder): void {
  const X: [number, number, number] = [1, 0, 0];
  const Y: [number, number, number] = [0, 1, 0];
  const Z: [number, number, number] = [0, 0, 1];

  // 主厂房主体：右岸坝趾 x ∈ [66, 134], y ∈ [-106, -54], 深嵌河床 z = 14 -> 62 m
  mb.addOrientedBox([100, -80, 38], X, Y, Z, 34, 24, 24, MAT_POWERHOUSE_WALL, DAM_PICK_POWERHOUSE);
  // 厂房顶层设备间与女儿墙
  mb.addOrientedBox([100, -80, 64.5], X, Y, Z, 35, 25, 2.5, MAT_CONCRETE_MAIN, DAM_PICK_POWERHOUSE);
  mb.addOrientedBox([114, -76, 70], X, Y, Z, 14, 12, 3.5, MAT_POWERHOUSE_WALL, DAM_PICK_POWERHOUSE);
  // 副厂房/升压开关站
  mb.addOrientedBox([146, -78, 44], X, Y, Z, 14, 18, 22, MAT_CONCRETE_MAIN, DAM_PICK_POWERHOUSE);
  // 尾水渠导墙（3 台机组尾水出口面向河谷中心）
  for (const ty of [-94, -80, -66]) {
    mb.addOrientedBox([56, ty, 32], X, Y, Z, 12, 2.2, 10, MAT_CONCRETE_SPILLWAY, DAM_PICK_POWERHOUSE);
  }

  // 3 条钢制压力引水钢管（自右坝翼背水面 z = 104 m 斜穿直入水轮机蜗壳 z = 44 m）
  const pipeArcs = [74.0, 92.0, 110.0];
  for (let i = 0; i < pipeArcs.length; i++) {
    const s = pipeArcs[i]!;
    const pIntake = archToSite(s, -16.0, 104.0);
    const pElbow = archToSite(s, -36.0, 62.0);
    const pTurbine: [number, number, number] = [80.0 + i * 16.0, -56.0, 44.0];
    mb.addCylinder(pIntake, pElbow, 3.4, 3.4, 12, MAT_PENSTOCK_STEEL, DAM_PICK_POWERHOUSE);
    mb.addCylinder(pElbow, pTurbine, 3.4, 3.2, 12, MAT_PENSTOCK_STEEL, DAM_PICK_POWERHOUSE);
    // 钢管镇墩支座
    const mid: [number, number, number] = [
      (pIntake[0] + pElbow[0]) * 0.5,
      (pIntake[1] + pElbow[1]) * 0.5,
      (pIntake[2] + pElbow[2]) * 0.5 - 6.0,
    ];
    mb.addOrientedBox(mid, X, Y, Z, 4.8, 5.2, 8.0, MAT_CONCRETE_MAIN, DAM_PICK_POWERHOUSE);
  }
}

/**
 * 构建下游消力池混凝土护坦、两侧重力导墙与消能尾坎。
 */
function appendStillingBasin(mb: MeshBuilder): void {
  const X: [number, number, number] = [1, 0, 0];
  const Y: [number, number, number] = [0, 1, 0];
  const Z: [number, number, number] = [0, 0, 1];

  // 消力池底板护坦（顶面 z = 30.8 m，埋深至 z = 18 m，覆盖挑流水舌全部落区 y ∈ [-225, -45]）
  mb.addOrientedBox([0, -135, 24.4], X, Y, Z, 54, 90, 6.4, MAT_CONCRETE_SPILLWAY, DAM_PICK_STILLING_BASIN);

  // 左右两侧混凝土重力导墙（z = 18 -> 55 m）
  mb.addOrientedBox([-57, -135, 36.5], X, Y, Z, 4.5, 92, 18.5, MAT_CONCRETE_MAIN, DAM_PICK_STILLING_BASIN);
  mb.addOrientedBox([57, -135, 36.5], X, Y, Z, 4.5, 92, 18.5, MAT_CONCRETE_MAIN, DAM_PICK_STILLING_BASIN);

  // 消力池末端梯形消能尾坎（y = -222 m）
  mb.addOrientedBox([0, -222, 33.5], X, Y, Z, 54, 5.5, 4.0, MAT_CONCRETE_SPILLWAY, DAM_PICK_STILLING_BASIN);
}

/**
 * 构建上游水位标尺塔（位于上游左岸靠近溢流段，清晰标示死水位/堰顶/汛限/正常/校核高程）。
 */
function appendUpstreamStaffGauge(mb: MeshBuilder): void {
  const pBase = archToSite(-62.0, 22.0, RIVERBED_Z);
  const half = 2.4;
  const z0 = RIVERBED_Z;
  const z1 = DAM_TOP_Z + 1.5;

  // 四个立面均将 uv.y 直接编码为局部高程 zLocal（米），由片元着色器精确绘制各警戒高程色带与 2 m 刻度
  const c00 = [pBase[0] - half, pBase[1] - half, z0] as const;
  const c10 = [pBase[0] + half, pBase[1] - half, z0] as const;
  const c11 = [pBase[0] + half, pBase[1] + half, z0] as const;
  const c01 = [pBase[0] - half, pBase[1] + half, z0] as const;
  const t00 = [pBase[0] - half, pBase[1] - half, z1] as const;
  const t10 = [pBase[0] + half, pBase[1] - half, z1] as const;
  const t11 = [pBase[0] + half, pBase[1] + half, z1] as const;
  const t01 = [pBase[0] - half, pBase[1] + half, z1] as const;

  mb.addFlatQuad(c00, c10, t10, t00, 0, z0, 1, z1, MAT_STAFF_GAUGE, DAM_PICK_STAFF_GAUGE);
  mb.addFlatQuad(c10, c11, t11, t10, 0, z0, 1, z1, MAT_STAFF_GAUGE, DAM_PICK_STAFF_GAUGE);
  mb.addFlatQuad(c11, c01, t01, t11, 0, z0, 1, z1, MAT_STAFF_GAUGE, DAM_PICK_STAFF_GAUGE);
  mb.addFlatQuad(c01, c00, t00, t01, 0, z0, 1, z1, MAT_STAFF_GAUGE, DAM_PICK_STAFF_GAUGE);
  mb.addFlatQuad(t00, t10, t11, t01, 0, 0, 1, 1, MAT_WARNING_ACCENT, DAM_PICK_STAFF_GAUGE);
}

/**
 * 构建单扇可绕支铰旋转的 3D 弧形钢闸门局部网格。
 * 局部坐标系约定：
 * - 原点 `(0, 0, 0)` 为左右支铰轴线中心；
 * - `+X` 沿闸孔宽度方向（`[-6.85, +6.85]` m）；
 * - `+Y` 指向水库上游迎水弧面（面板位于半径 `R = 17.5 m` 圆柱面上）；
 * - `+Z` 竖直向上；绕 `+X` 轴正向旋转（面板向上游上方抬起）即实现机械开闸！
 */
function buildRadialGateLocalMesh(): PackedIndexedMesh {
  const mb = new MeshBuilder();
  const halfW = SPILLWAY_GATE_WIDTH_M * 0.5 - 0.15; // 6.85 m，给两侧闸墩留 0.15 m 止水缝
  const R = RADIAL_GATE_RADIUS_M;
  const thickness = 1.15;
  const arcSegs = 12;
  // 关闸态：支铰高出堰顶 10.5 m，面板覆盖圆心角 [-0.62 rad, +0.62 rad]（总高 ~20.4 m）
  const aMin = -0.62;
  const aMax = 0.62;

  for (let i = 0; i < arcSegs; i++) {
    const a0 = aMin + (i / arcSegs) * (aMax - aMin);
    const a1 = aMin + ((i + 1) / arcSegs) * (aMax - aMin);
    const y0Out = Math.cos(a0) * R;
    const z0Out = Math.sin(a0) * R;
    const y1Out = Math.cos(a1) * R;
    const z1Out = Math.sin(a1) * R;

    const y0In = Math.cos(a0) * (R - thickness);
    const z0In = Math.sin(a0) * (R - thickness);
    const y1In = Math.cos(a1) * (R - thickness);
    const z1In = Math.sin(a1) * (R - thickness);

    const v0 = i / arcSegs;
    const v1 = (i + 1) / arcSegs;

    // 迎水外弧面（朝 +Y）
    mb.addFlatQuad(
      [-halfW, y0Out, z0Out],
      [-halfW, y1Out, z1Out],
      [halfW, y1Out, z1Out],
      [halfW, y0Out, z0Out],
      0,
      v0,
      1,
      v1,
      MAT_STEEL_GATE,
      0,
    );
    // 背水内弧面（朝 -Y）
    mb.addFlatQuad(
      [-halfW, y0In, z0In],
      [halfW, y0In, z0In],
      [halfW, y1In, z1In],
      [-halfW, y1In, z1In],
      0,
      v0,
      1,
      v1,
      MAT_STEEL_GATE,
      0,
    );
    // 左右面板侧封边
    mb.addFlatQuad(
      [-halfW, y0In, z0In],
      [-halfW, y1In, z1In],
      [-halfW, y1Out, z1Out],
      [-halfW, y0Out, z0Out],
      0,
      v0,
      0.1,
      v1,
      MAT_STEEL_GATE,
      0,
    );
    mb.addFlatQuad(
      [halfW, y0Out, z0Out],
      [halfW, y1Out, z1Out],
      [halfW, y1In, z1In],
      [halfW, y0In, z0In],
      0,
      v0,
      0.1,
      v1,
      MAT_STEEL_GATE,
      0,
    );
  }

  // 顶部与底部止水封边
  mb.addFlatQuad(
    [-halfW, Math.cos(aMax) * (R - thickness), Math.sin(aMax) * (R - thickness)],
    [halfW, Math.cos(aMax) * (R - thickness), Math.sin(aMax) * (R - thickness)],
    [halfW, Math.cos(aMax) * R, Math.sin(aMax) * R],
    [-halfW, Math.cos(aMax) * R, Math.sin(aMax) * R],
    0,
    0,
    1,
    0.1,
    MAT_WARNING_ACCENT,
    0,
  );
  mb.addFlatQuad(
    [-halfW, Math.cos(aMin) * R, Math.sin(aMin) * R],
    [halfW, Math.cos(aMin) * R, Math.sin(aMin) * R],
    [halfW, Math.cos(aMin) * (R - thickness), Math.sin(aMin) * (R - thickness)],
    [-halfW, Math.cos(aMin) * (R - thickness), Math.sin(aMin) * (R - thickness)],
    0,
    0,
    1,
    0.1,
    MAT_WARNING_ACCENT,
    0,
  );

  // 4 根箱型斜支臂（每侧上下两根连接至支铰轴）+ 水平加强主梁 + 支铰横轴
  for (const sx of [-halfW + 1.15, halfW - 1.15]) {
    for (const angle of [-0.34, 0.34]) {
      const pAttach: [number, number, number] = [
        sx,
        Math.cos(angle) * (R - thickness * 0.8),
        Math.sin(angle) * (R - thickness * 0.8),
      ];
      const pHinge: [number, number, number] = [sx, 0, 0];
      mb.addCylinder(pHinge, pAttach, 0.62, 0.56, 8, MAT_STEEL_GATE, 0);
    }
  }
  // 水平主横梁（增强背水面工业结构质感）
  for (const angle of [-0.34, 0.0, 0.34]) {
    const ry = Math.cos(angle) * (R - thickness - 0.55);
    const rz = Math.sin(angle) * (R - thickness - 0.55);
    mb.addOrientedBox(
      [0, ry, rz],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      halfW - 0.25,
      0.55,
      0.55,
      MAT_STEEL_GATE,
      0,
    );
  }
  // 支铰钢轴
  mb.addCylinder([-halfW - 0.4, 0, 0], [halfW + 0.4, 0, 0], 0.85, 0.85, 10, MAT_WARNING_ACCENT, 0);

  return mb.build();
}

/**
 * 构建坝顶双向门式启闭机（安全黄涂装门架，原点位于桥面轨道中心，可沿坝顶弧线平滑移动）。
 */
function buildGantryCraneLocalMesh(): PackedIndexedMesh {
  const mb = new MeshBuilder();
  const X: [number, number, number] = [1, 0, 0];
  const Y: [number, number, number] = [0, 1, 0];
  const Z: [number, number, number] = [0, 0, 1];

  // 4 条门腿立柱（跨桥面行走轨道 y = ±6.4 m, x = ±4.8 m, 高度 14 m）
  for (const sx of [-4.8, 4.8]) {
    for (const sy of [-6.4, 6.4]) {
      mb.addOrientedBox([sx, sy, 7.5], X, Y, Z, 0.72, 0.72, 7.5, MAT_GANTRY_YELLOW, DAM_PICK_CREST_CRANE);
    }
    // 底部大车台车梁
    mb.addOrientedBox([sx, 0, 1.1], X, Y, Z, 1.1, 7.4, 0.9, MAT_STEEL_GATE, DAM_PICK_CREST_CRANE);
  }
  // 顶部主梁 + 卷扬机房 + 悬臂检修挑梁
  mb.addOrientedBox([0, 0, 15.2], X, Y, Z, 7.2, 8.6, 1.3, MAT_GANTRY_YELLOW, DAM_PICK_CREST_CRANE);
  mb.addOrientedBox([0, 0.6, 18.0], X, Y, Z, 5.2, 4.8, 1.8, MAT_GANTRY_YELLOW, DAM_PICK_CREST_CRANE);
  mb.addOrientedBox([3.8, -5.0, 13.4], X, Y, Z, 1.6, 1.6, 1.5, MAT_POWERHOUSE_WALL, DAM_PICK_CREST_CRANE);
  // 顶置警示灯塔
  mb.addCylinder([0, 0, 19.8], [0, 0, 21.8], 0.35, 0.25, 8, MAT_WARNING_ACCENT, DAM_PICK_CREST_CRANE);

  return mb.build();
}

/**
 * 构建 5 孔共享的泄槽急流 + 抛物线挑流水舌参数化条带网格。
 * - `v ∈ [0, 0.45]`（`meta.y = 0`）：紧贴 WES 堰面与陡坡泄槽的掺气高速水流片；
 * - `v ∈ [0.45, 1.0]`（`meta.y = 1`）：顶点存挑流鼻坎唇缘原点、出射方向与飞行相位，
 *   由顶点着色器依据实时出射流速 `vExit` 与重力加速度 `g` 精确展开为真实抛物线水舌！
 */
function buildSpillwayWaterRibbonMesh(
  bays: readonly SpillwayBayDescriptor[],
  chuteProfile: readonly (readonly [number, number])[],
): PackedIndexedMesh {
  const mb = new MeshBuilder();
  const acrossSegs = 6;
  const jetSegs = 22;
  const chuteSteps = chuteProfile.length - 2; // 从堰顶第 2 点开始直至挑流唇缘
  const halfBayW = SPILLWAY_GATE_WIDTH_M * 0.5 - 0.35;

  for (const bay of bays) {
    // 1. 贴壁泄槽急流段（meta.x = bayIndex, meta.y = 0.0）
    const chuteRingBase: number[] = [];
    for (let j = 0; j < chuteSteps; j++) {
      const pt = chuteProfile[j + 2]!;
      const prevPt = chuteProfile[j + 1]!;
      const nextPt = chuteProfile[Math.min(chuteProfile.length - 1, j + 3)]!;
      const vPhase = j / Math.max(1, chuteSteps - 1);
      // 过流表面略高于混凝土底板 1.35 m，确保深度测试清晰无 z-fighting
      const thicknessOffset = 1.65 - 0.4 * vPhase;
      const dr = nextPt[0] - prevPt[0];
      const dz = nextPt[1] - prevPt[1];
      const segLen = Math.hypot(dr, dz) || 1.0;
      const nRad = -dz / segLen;
      const nZ = dr / segLen;

      const rowStart = mb.vertexCount;
      chuteRingBase.push(rowStart);
      const basis = archBasis(bay.arcPositionM);
      const nx = basis.rad[0] * nRad;
      const ny = basis.rad[1] * nRad;

      for (let i = 0; i <= acrossSegs; i++) {
        const u = i / acrossSegs;
        const s = bay.arcPositionM + (u * 2 - 1) * halfBayW;
        const pos = archToSite(s, pt[0], pt[1] + thicknessOffset);
        mb.pushVertex(pos[0], pos[1], pos[2], nx, ny, nZ, u, vPhase * 0.45, bay.bayIndex, 0.0);
      }
    }

    for (let j = 0; j < chuteSteps - 1; j++) {
      const r0 = chuteRingBase[j]!;
      const r1 = chuteRingBase[j + 1]!;
      for (let i = 0; i < acrossSegs; i++) {
        mb.pushTri(r0 + i, r1 + i, r1 + i + 1);
        mb.pushTri(r0 + i, r1 + i + 1, r0 + i + 1);
      }
    }

    // 2. 自由抛物线挑流水舌段（meta.x = bayIndex, meta.y = 1.0）
    //    position 存该横向采样点在挑流鼻坎唇缘的起始位置；normal 存出射单位方向；
    //    uv = (横截面 u ∈ [0,1], 抛物线飞行进度 phase ∈ [0,1])。
    const jetRingBase: number[] = [];
    const lipPt = chuteProfile[chuteProfile.length - 1]!;
    for (let j = 0; j <= jetSegs; j++) {
      const phase = j / jetSegs;
      const rowStart = mb.vertexCount;
      jetRingBase.push(rowStart);

      for (let i = 0; i <= acrossSegs; i++) {
        const u = i / acrossSegs;
        const s = bay.arcPositionM + (u * 2 - 1) * halfBayW;
        const lipPos = archToSite(s, lipPt[0], lipPt[1] + 1.25);
        mb.pushVertex(
          lipPos[0],
          lipPos[1],
          lipPos[2],
          bay.bucketExitDir[0],
          bay.bucketExitDir[1],
          bay.bucketExitDir[2],
          u,
          phase,
          bay.bayIndex,
          1.0,
        );
      }
    }

    for (let j = 0; j < jetSegs; j++) {
      const r0 = jetRingBase[j]!;
      const r1 = jetRingBase[j + 1]!;
      for (let i = 0; i < acrossSegs; i++) {
        mb.pushTri(r0 + i, r1 + i, r1 + i + 1);
        mb.pushTri(r0 + i, r1 + i + 1, r0 + i + 1);
      }
    }
  }

  return mb.build();
}

// ======================== 主入口：组装大坝全套 3D 几何 ========================

/**
 * 构建完整参数化 3D 拱形混凝土重力坝与 5 孔可动弧形钢闸门几何集合。
 *
 * @returns {@link DamModelBundle}
 * @example
 * const dam = buildDamModelBundle();
 * @stability experimental
 */
export function buildDamModelBundle(): DamModelBundle {
  const staticMb = new MeshBuilder();
  const chuteProfile = buildSpillwayChuteProfile();

  // 1. 左岸与右岸非溢流主拱坝体（两翼深埋入两岸峡谷陡岩，零漏缝）
  appendArchDamWing(staticMb, -DAM_MAX_ARC_M, -SPILLWAY_HALF_ARC_M, 18, 12);
  appendArchDamWing(staticMb, SPILLWAY_HALF_ARC_M, DAM_MAX_ARC_M, 18, 12);

  // 2. 5 孔 WES 溢流堰、陡坡泄槽、28° 挑流鼻坎与 6 座圆头分水闸墩
  appendSpillwayStructure(staticMb, chuteProfile);

  // 3. 坝顶悬挑交通桥面、沥青路面、防撞护栏与路灯柱
  appendCrestBridge(staticMb);

  // 4. 坝后右岸水电站厂房与 3 条压力引水钢管
  appendPowerhouseAndPenstocks(staticMb);

  // 5. 下游消力池护坦、左右重力导墙与消能尾坎
  appendStillingBasin(staticMb);

  // 6. 上游水位标尺塔
  appendUpstreamStaffGauge(staticMb);

  // 7. 计算 5 孔溢流表孔支铰中心与挑流鼻坎出射运动学描述符
  const lipPt = chuteProfile[chuteProfile.length - 1]!;
  const cosAngle = Math.cos(FLIP_BUCKET_ANGLE_RAD);
  const sinAngle = Math.sin(FLIP_BUCKET_ANGLE_RAD);
  const bays: SpillwayBayDescriptor[] = [];

  for (let bayIndex = 0; bayIndex < SPILLWAY_GATE_COUNT; bayIndex++) {
    const arcPositionM = (bayIndex - 2) * SPILLWAY_BAY_PITCH_M;
    const basis = archBasis(arcPositionM);
    // 弧形闸门支铰位于下游侧闸墩锚块上：radial = -11.5 m（面向 +radial 上游半径 17.5 m 正好落于堰顶 radial = +6 m）
    const hingeOrigin = archToSite(arcPositionM, -11.5, SPILLWAY_CREST_Z + 10.5);
    const bucketLipOrigin = archToSite(arcPositionM, lipPt[0], lipPt[1] + 1.25);
    // 挑流射出方向：水平沿 -radial（指向下游河谷），竖直向上仰角 28°
    const bucketExitDir: [number, number, number] = [
      -basis.rad[0] * cosAngle,
      -basis.rad[1] * cosAngle,
      sinAngle,
    ];
    bays.push({
      bayIndex,
      arcPositionM,
      archThetaRad: basis.theta,
      hingeOrigin,
      bucketLipOrigin,
      bucketExitDir,
      tangentDir: basis.tan,
      pickToken: DAM_PICK_GATE_BASE + bayIndex,
    });
  }

  return {
    staticDamMesh: staticMb.build(),
    radialGateLocalMesh: buildRadialGateLocalMesh(),
    gantryCraneLocalMesh: buildGantryCraneLocalMesh(),
    spillwayWaterRibbonMesh: buildSpillwayWaterRibbonMesh(bays, chuteProfile),
    bays,
  };
}

/**
 * 计算指定闸孔在给定机械开度 `opening01 ∈ [0, 1]` 下的 Column-Major 4×4 局部→站点变换矩阵。
 * 写入目标 Float32Array（热路径零分配，直接供 GPU Uniform 上传）。
 *
 * @param out - 目标 16 元素 Float32Array（Column-Major）
 * @param bay - 闸孔描述符
 * @param opening01 - 当前机械开度 `[0, 1]`
 * @returns `out`
 * @example
 * computeRadialGateMatrix(matOut, dam.bays[2], 0.75);
 * @stability experimental
 */
export function computeRadialGateMatrix(
  out: Float32Array,
  bay: SpillwayBayDescriptor,
  opening01: number,
): Float32Array {
  const open = Math.max(0.0, Math.min(1.0, Number.isFinite(opening01) ? opening01 : 0.0));
  const rot = open * RADIAL_GATE_MAX_ROTATION_RAD;
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);

  // 闸孔局部基准基向量：
  //   X_local = tangentDir (沿坝宽方向)
  //   Y_local = radialDir (指向水库上游)
  //   Z_local = (0, 0, 1) (竖直向上)
  // 绕 X_local 旋转 rot（使迎水面板 +Y 向上抬起 +Z）：
  //   Y' = cos(rot) * Y_local + sin(rot) * Z_local
  //   Z' = -sin(rot) * Y_local + cos(rot) * Z_local
  const tx = bay.tangentDir[0];
  const ty = bay.tangentDir[1];
  const rx = Math.sin(bay.archThetaRad);
  const ry = Math.cos(bay.archThetaRad);

  // Column 0 (X')
  out[0] = tx;
  out[1] = ty;
  out[2] = 0.0;
  out[3] = 0.0;
  // Column 1 (Y')
  out[4] = rx * cr;
  out[5] = ry * cr;
  out[6] = sr;
  out[7] = 0.0;
  // Column 2 (Z')
  out[8] = -rx * sr;
  out[9] = -ry * sr;
  out[10] = cr;
  out[11] = 0.0;
  // Column 3 (Translation = hingeOrigin)
  out[12] = bay.hingeOrigin[0];
  out[13] = bay.hingeOrigin[1];
  out[14] = bay.hingeOrigin[2];
  out[15] = 1.0;

  return out;
}

/**
 * 计算坝顶门式启闭机在指定拱轴弧长 `arcPositionM` 处的 Column-Major 4×4 局部→站点变换矩阵。
 *
 * @param out - 目标 16 元素 Float32Array（Column-Major）
 * @param arcPositionM - 沿大坝拱轴的位置（米，推荐范围 `[-95, +95]`）
 * @returns `out`
 * @example
 * computeGantryCraneMatrix(matOut, 0);
 * @stability experimental
 */
export function computeGantryCraneMatrix(out: Float32Array, arcPositionM: number): Float32Array {
  const safeArc = Number.isFinite(arcPositionM) ? Math.max(-110, Math.min(110, arcPositionM)) : 0;
  const basis = archBasis(safeArc);
  const pos = archToSite(safeArc, 5.0, DAM_TOP_Z + 0.5);

  out[0] = basis.tan[0];
  out[1] = basis.tan[1];
  out[2] = 0.0;
  out[3] = 0.0;

  out[4] = basis.rad[0];
  out[5] = basis.rad[1];
  out[6] = 0.0;
  out[7] = 0.0;

  out[8] = 0.0;
  out[9] = 0.0;
  out[10] = 1.0;
  out[11] = 0.0;

  out[12] = pos[0];
  out[13] = pos[1];
  out[14] = pos[2];
  out[15] = 1.0;

  return out;
}

/** 门机与静态大坝共用常量导出（供测试与渲染器读取）。 */
export const DAM_CREST_LOCAL_Z = DAM_TOP_Z;
export const DAM_SPILLWAY_CREST_LOCAL_Z = SPILLWAY_CREST_Z;
export const DAM_FLIP_BUCKET_LOCAL_Z = FLIP_BUCKET_Z;
export const DAM_RADIAL_GATE_HEIGHT_M = RADIAL_GATE_HEIGHT_M;
