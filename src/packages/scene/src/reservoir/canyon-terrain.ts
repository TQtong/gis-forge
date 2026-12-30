// ============================================================
// scene/reservoir/canyon-terrain.ts
// 高山 V 型峡谷水库地形场、D8 汇流累积网络与 WGS84 局部 ENU 坐标映射
// 严格遵守 L4 依赖边界：仅导入 L0 (@gis-forge/core) 数学与地理原语。
// ============================================================

import { WGS84_A, WGS84_E2 } from '../../../core/src/geo/ellipsoid.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';

// ======================== 场景地理锚点与工程基准常量 ========================

/** 案例场景 WGS84 地理锚点 [lonDeg, latDeg]（西南金沙江典型高山深切峡谷段）。 */
export const RESERVOIR_SITE_ORIGIN: readonly [number, number] = [102.905, 27.223];

/**
 * 显示海拔基准偏移（米）。
 * MapFull 全局地球基准面位于 zLocal = 0；局部峡谷外缘平滑羽化至 zLocal = 0，
 * 而河床置于 zLocal = 30 m（对应海拔 430 m），从而彻底避免边缘断崖与地球椭球穿透河床。
 */
export const RESERVOIR_BASE_DATUM_M = 400.0;

/** 局部水文峡谷域半边长（米），总覆盖范围 4000 m × 4000 m。 */
export const CANYON_HALF_EXTENT_M = 2000.0;

/** 局部地形高程网格分辨率（256 × 256 顶点，130,050 三角形，约 15.69 m/格）。 */
export const CANYON_GRID_RESOLUTION = 256;

/** 地形顶点浮点步幅：[x, y, zLocal, nx, ny, nz, d8FlowNorm, basinMask]。 */
export const CANYON_VERTEX_FLOATS = 8;

/** 地形顶点字节步幅（8 × 4 = 32 bytes）。 */
export const CANYON_VERTEX_BYTES = CANYON_VERTEX_FLOATS * 4;

/** 拱形重力坝拱轴曲率半径（米）；拱顶在 (0, 0)，圆心在下游 (0, -380)，迎水面向上游 (+Y) 拱起。 */
export const DAM_ARCH_RADIUS_M = 380.0;

/** 大坝横跨峡谷半弧弦跨度（米）；左右坝肩延伸至 ±248 m，深嵌两岸陡峭山体。 */
export const DAM_HALF_SPAN_M = 248.0;

/** 坝基河床海拔高程（米，对应 zLocal = 30 m）。 */
export const ELEV_RIVERBED_M = 430.0;

/** 死水位海拔高程（米，对应 zLocal = 75 m；深孔发电进水口下限）。 */
export const ELEV_DEAD_LEVEL_M = 475.0;

/** 溢流表孔挑流鼻坎出口海拔高程（米，对应 zLocal = 74 m）。 */
export const ELEV_FLIP_BUCKET_M = 474.0;

/** 5 孔 WES 溢流堰顶海拔高程（米，对应 zLocal = 118 m）。 */
export const ELEV_SPILLWAY_CREST_M = 518.0;

/** 汛期防洪限制水位海拔高程（米，对应 zLocal = 135 m）。 */
export const ELEV_FLOOD_LIMIT_M = 535.0;

/** 兴利正常蓄水位海拔高程（米，对应 zLocal = 155 m）。 */
export const ELEV_NORMAL_POOL_M = 555.0;

/** 校核洪水位海拔高程（米，对应 zLocal = 167 m）。 */
export const ELEV_CHECK_FLOOD_M = 567.0;

/** 大坝坝顶交通桥海拔高程（米，对应 zLocal = 175 m）。 */
export const ELEV_DAM_CREST_M = 575.0;

/** 下游消力池枯水基准尾水位海拔高程（米，对应 zLocal = 36 m）。 */
export const ELEV_TAILWATER_BASE_M = 436.0;

/** 弧度与角度换算常数。 */
const DEG_TO_RAD = Math.PI / 180;

/** 角度与弧度换算常数。 */
const RAD_TO_DEG = 180 / Math.PI;

/** 地形内核心完全不羽化半径阈值（米）。 */
const RIM_FEATHER_START_M = 1480.0;

/** 地形外边界完全归零羽化位置（米）。 */
const RIM_FEATHER_END_M = 1965.0;

/** D8 算法 8 邻域偏移（东、东北、北、西北、西、西南、南、东南）。 */
const D8_OFFSETS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1.0],
  [1, 1, Math.SQRT2],
  [0, 1, 1.0],
  [-1, 1, Math.SQRT2],
  [-1, 0, 1.0],
  [-1, -1, Math.SQRT2],
  [0, -1, 1.0],
  [1, -1, Math.SQRT2],
];

// ======================== 公开数据类型 ========================

/**
 * 局部峡谷地形与水文基础数据集（CPU 侧查询与 GPU 上传单一数据源）。
 */
export interface CanyonTerrainData {
  /** 网格分辨率（每边顶点数，默认 256）。 */
  readonly resolution: number;
  /** 覆盖半边长（米，默认 2000）。 */
  readonly halfExtentM: number;
  /** 相邻网格节点间距（米）。 */
  readonly cellSizeM: number;
  /** 每个格点的局部高程 zLocal（米，相对 RESERVOIR_BASE_DATUM_M），长度 resolution²。 */
  readonly zLocalGrid: Float32Array;
  /** 每个格点的归一化 D8 汇流累积指数 [0, 1]，高值对应冲沟与河槽，长度 resolution²。 */
  readonly d8FlowGrid: Float32Array;
  /** 每个格点的流域掩码：+1 上游库区流域，-1 下游尾水河道，0 外缘或坝体区，长度 resolution²。 */
  readonly basinMaskGrid: Float32Array;
  /**
   * 打包为 GPU Storage Buffer 的 `vec4f` 数组，长度 resolution² × 4：
   * `[zLocalM, d8FlowNorm, slopeSin, basinMask]`，支持全阶段手动双线性采样。
   */
  readonly gpuHeightfieldVec4: Float32Array;
  /** 渲染用交错顶点数组，步幅 8 floats：`[x, y, zLocal, nx, ny, nz, d8FlowNorm, basinMask]`。 */
  readonly vertices: Float32Array;
  /** 渲染用三角形索引数组（CCW 朝上），长度 `(resolution - 1)² × 6`。 */
  readonly indices: Uint32Array;
  /** 地形局部最高点 zLocal（米）。 */
  readonly maxZLocalM: number;
  /** 地形局部最低点 zLocal（米）。 */
  readonly minZLocalM: number;
}

// ======================== 确定性分形噪声 ========================

/**
 * 基于整数格点哈希的确定性 2D 伪随机标量，区间 [0, 1]。
 *
 * @param ix - 整数格点 X 坐标
 * @param iy - 整数格点 Y 坐标
 * @returns 稳定伪随机值 [0, 1]
 */
function hash2D(ix: number, iy: number): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/**
 * 五次 Hermite 平滑步函数，确保地形法线 C² 连续无折棱。
 *
 * @param edge0 - 下界
 * @param edge1 - 上界
 * @param x - 输入值
 * @returns 平滑插值结果 [0, 1]
 */
export function smootherstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * 2D 连续值噪声（五次平滑插值）。
 *
 * @param x - 采样坐标 X
 * @param y - 采样坐标 Y
 * @returns 连续噪声值 [0, 1]
 */
function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash2D(ix, iy);
  const b = hash2D(ix + 1, iy);
  const c = hash2D(ix, iy + 1);
  const d = hash2D(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * 4 倍频分形布朗运动（FBM），用于刻画山坡自然起伏与河谷微地貌。
 *
 * @param x - 采样坐标 X
 * @param y - 采样坐标 Y
 * @returns 归一化分形值 [0, 1]
 */
function fbm2D(x: number, y: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < 4; i++) {
    sum += amp * valueNoise2D(x * freq, y * freq);
    norm += amp;
    // 旋转域坐标消除轴对齐伪影
    const rx = x * 0.8 - y * 0.6;
    const ry = x * 0.6 + y * 0.8;
    x = rx;
    y = ry;
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * 4 倍频山脊多重分形（Ridged Multifractal），用于刻画高山深切峡谷的尖锐山脊与冲沟。
 *
 * @param x - 采样坐标 X
 * @param y - 采样坐标 Y
 * @returns 归一化山脊高度因子 [0, 1]
 */
function ridgedFbm2D(x: number, y: number): number {
  let sum = 0;
  let amp = 0.52;
  let weight = 1.0;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < 4; i++) {
    const n = valueNoise2D(x * freq, y * freq);
    let ridge = 1.0 - Math.abs(n * 2.0 - 1.0);
    ridge = ridge * ridge * weight;
    weight = Math.max(0.25, Math.min(1.0, ridge * 1.6));
    sum += ridge * amp;
    norm += amp;
    const rx = x * 0.8 - y * 0.6;
    const ry = x * 0.6 + y * 0.8;
    x = rx;
    y = ry;
    freq *= 2.12;
    amp *= 0.48;
  }
  return sum / norm;
}

// ======================== 大坝拱轴与河道解析曲线 ========================

/**
 * 计算拱形重力坝拱轴在给定横向坐标 `x`（米）处的纵向位置 `y`（米）。
 * 拱顶位于 `(0, 0)`，圆心位于下游 `(0, -DAM_ARCH_RADIUS_M)`，使迎水面向着上游 `+Y` 拱起，
 * 将水库静水推力真实传递至两岸陡峭基岩坝肩。
 *
 * @param xM - 局部东向坐标（米），有效范围 `[-DAM_HALF_SPAN_M, DAM_HALF_SPAN_M]`
 * @returns 对应拱轴中心线的局部北向坐标 `y`（米）
 * @example
 * const crownY = damAxisY(0); // 0
 * @stability experimental
 */
export function damAxisY(xM: number): number {
  const clampedX = Math.max(-DAM_ARCH_RADIUS_M * 0.92, Math.min(DAM_ARCH_RADIUS_M * 0.92, xM));
  return Math.sqrt(DAM_ARCH_RADIUS_M * DAM_ARCH_RADIUS_M - clampedX * clampedX) - DAM_ARCH_RADIUS_M;
}

/**
 * 计算大坝拱轴在横向坐标 `x` 处的切线方位角（相对 +X 轴的弧度，向上游偏转为正）。
 *
 * @param xM - 局部东向坐标（米）
 * @returns 切线倾角（弧度）
 * @example
 * const angle = damAxisTangentAngle(0); // 0
 * @stability experimental
 */
export function damAxisTangentAngle(xM: number): number {
  const clampedX = Math.max(-DAM_ARCH_RADIUS_M * 0.92, Math.min(DAM_ARCH_RADIUS_M * 0.92, xM));
  const dyDx = -clampedX / Math.sqrt(DAM_ARCH_RADIUS_M * DAM_ARCH_RADIUS_M - clampedX * clampedX);
  return Math.atan(dyDx);
}

/**
 * 计算主河道中心线在给定纵向坐标 `y`（米）处的横向坐标 `x`（米）。
 * 坝址核心段 `y ∈ [-260, 220]` 强制收束居中，确保大坝对称嵌合于最窄峡口；
 * 上游库区与下游河谷呈现自然蜿蜒河湾。
 *
 * @param yM - 局部北向坐标（米），`> 0` 为上游，`< 0` 为下游
 * @returns 主河槽中心线东向坐标 `x`（米）
 * @example
 * const cx = riverCenterX(600);
 * @stability experimental
 */
export function riverCenterX(yM: number): number {
  // 坝址附近通过平滑包络抑制弯曲，避免河槽偏离大坝溢流孔中心
  const damQuiet = smootherstep(150.0, 420.0, Math.abs(yM));
  const primaryBend = Math.sin(yM * 0.00235) * 165.0;
  const secondaryBend = Math.sin(yM * 0.0054 + 0.85) * 52.0;
  return (primaryBend + secondaryBend) * damQuiet;
}

/**
 * 计算给定 `(x, y)` 处至主河槽与两条上游支沟的最短加权距离以及局部谷底基准高度。
 * 两条支沟（西北支沟、东北支沟）在降雨蓄水时可呈现清晰的淹没支汊与坡面汇流径流。
 *
 * @param xM - 局部东向坐标（米）
 * @param yM - 局部北向坐标（米）
 * @returns `{ bedZ, canyonDist, gorgeWidth, tributaryCut }`
 */
function evaluateValleyProfile(xM: number, yM: number): {
  bedZ: number;
  canyonDist: number;
  gorgeWidth: number;
  tributaryCut: number;
} {
  const cx = riverCenterX(yM);
  const dxMain = Math.abs(xM - cx);

  // 1. 纵向河床纵比降：
  //    - 坝址 (y=0) 至上游 900 m：平缓库盆河床 zLocal 从 30 m 缓升至 58 m
  //    - 上游远端 (y > 950 m)：自然抬升至 zLocal = 195 m（海拔 595 m > 坝顶 575 m），形成闭合库盆
  //    - 下游 (y < 0)：消力池段平坦 30 m，随后按 0.005 纵坡缓降至 24 m
  let bedZ = ELEV_RIVERBED_M - RESERVOIR_BASE_DATUM_M; // 30 m
  if (yM > 0) {
    const gentleRise = Math.min(yM, 950.0) * 0.026;
    const headwaterClimb = smootherstep(920.0, 1520.0, yM) * 145.0;
    bedZ += gentleRise + headwaterClimb;
  } else {
    const downstreamDrop = smootherstep(-180.0, -1300.0, yM) * 7.5;
    bedZ -= downstreamDrop;
  }

  // 2. 河谷半宽分布：坝址天然束窄峡口（62 m），上游库盆开阔（最高 195 m），下游消力池略展宽（88 m）
  const damPinch = 1.0 - smootherstep(40.0, 340.0, Math.abs(yM));
  const upstreamWiden = smootherstep(140.0, 720.0, yM) * (1.0 - smootherstep(1050.0, 1500.0, yM));
  const basinPoolPocket = Math.exp(-Math.pow((yM + 145.0) / 95.0, 2));
  const gorgeWidth = 60.0 + upstreamWiden * 128.0 + basinPoolPocket * 26.0 - damPinch * 10.0;

  // 3. 西北支沟（约在 y = 620 m 汇入主库）与东北支沟（约在 y = 1020 m 汇入主库）
  let tributaryCut = 0.0;
  if (yM > 220.0 && yM < 1520.0) {
    // 西北支沟中心线：从 (cx(620), 620) 向 (-860, 1180) 延伸
    const tWest = Math.max(0, Math.min(1, (-xM + riverCenterX(620.0)) / 920.0));
    if (xM < riverCenterX(620.0) + 40.0) {
      const yWest = 620.0 + tWest * 540.0 + Math.sin(tWest * 4.2) * 42.0;
      const dWest = Math.abs(yM - yWest);
      const cutW = (1.0 - smootherstep(24.0, 210.0, dWest)) * smootherstep(0.02, 0.22, tWest) * (1.0 - smootherstep(0.75, 1.0, tWest));
      tributaryCut = Math.max(tributaryCut, cutW * 0.72);
    }

    // 东北支沟中心线：从 (cx(980), 980) 向 (+880, 1380) 延伸
    const tEast = Math.max(0, Math.min(1, (xM - riverCenterX(980.0)) / 900.0));
    if (xM > riverCenterX(980.0) - 40.0) {
      const yEast = 980.0 + tEast * 380.0 - Math.sin(tEast * 3.8) * 36.0;
      const dEast = Math.abs(yM - yEast);
      const cutE = (1.0 - smootherstep(24.0, 200.0, dEast)) * smootherstep(0.02, 0.24, tEast) * (1.0 - smootherstep(0.74, 1.0, tEast));
      tributaryCut = Math.max(tributaryCut, cutE * 0.66);
    }
  }

  return { bedZ, canyonDist: dxMain, gorgeWidth, tributaryCut };
}

/**
 * 解析求值任意局部平面点 `(xM, yM)` 的峡谷地形局部高程 `zLocal`（米，相对 400 m 基准面）。
 * 该函数保证确定性、C¹ 连续，且在边界 `max(|x|, |y|) >= 1965 m` 平滑衰减为 0，
 * 与 MapFull 全球 WGS84 地球无缝衔接。
 *
 * @param xM - 局部东向坐标（米）
 * @param yM - 局部北向坐标（米）
 * @returns 局部高程 zLocal（米，>= 0）
 * @example
 * const z = evaluateCanyonZLocal(0, 0); // ~30 m (display 430 m)
 * @stability experimental
 */
export function evaluateCanyonZLocal(xM: number, yM: number): number {
  const maxAbs = Math.max(Math.abs(xM), Math.abs(yM));
  if (maxAbs >= CANYON_HALF_EXTENT_M) return 0.0;

  const { bedZ, canyonDist, gorgeWidth, tributaryCut } = evaluateValleyProfile(xM, yM);

  // V 型峡谷陡坡剖面：近河床缓过渡，两侧 60–380 m 快速拉升为险峻花岗岩峡壁
  const wallT = Math.max(0, canyonDist - gorgeWidth * 0.55) / (gorgeWidth * 1.45 + 95.0);
  const vWall = Math.pow(Math.min(wallT, 2.8), 1.28) * 142.0;

  // 在大坝两翼区域额外强化两岸基岩厚度，保证 |x| >= 188 m 时山脊显著高于坝顶 (zLocal = 175 m)
  const nearDamY = Math.exp(-Math.pow((yM - damAxisY(xM)) / 150.0, 2));
  const abutmentReinforce = smootherstep(105.0, 215.0, Math.abs(xM)) * nearDamY * 125.0;

  // 叠加高山山脊分形与自然侵蚀阶地，河槽底部噪声衰减至零确保水面流畅无杂刺
  const valleyMask = smootherstep(gorgeWidth * 0.42, gorgeWidth * 1.65, canyonDist);
  const ridge = ridgedFbm2D((xM + 2600) * 0.00095, (yM + 2600) * 0.00095);
  const detail = fbm2D((xM - 1400) * 0.0026, (yM + 1900) * 0.0026);
  const alpinePeaks = (ridge * 265.0 + detail * 68.0) * valleyMask;

  // 沿陡壁切出 2 级细微河流侵蚀阶地，提升地质层次感
  const rawAboveBed = (vWall + alpinePeaks) * (1.0 - tributaryCut * 0.62) + abutmentReinforce;
  const terraceRipple = Math.sin(rawAboveBed * 0.085) * 4.5 * valleyMask;
  const unfeatheredZ = Math.max(bedZ, bedZ + rawAboveBed + terraceRipple);

  // 外缘平滑羽化至 zLocal = 0，避免与 MapFull 全球椭球底图形成边缘台阶
  const radialDist = Math.hypot(xM, yM);
  const edgeMetric = Math.max(maxAbs, radialDist * 0.96);
  const rimBlend = 1.0 - smootherstep(RIM_FEATHER_START_M, RIM_FEATHER_END_M, edgeMetric);

  return Math.max(0.0, unfeatheredZ * rimBlend);
}

// ======================== D8 汇流累积与流域掩码 ========================

/**
 * 基于 O'Callaghan & Mark D8 最陡下坡算法计算 256×256 网格汇流累积值。
 * 使用 Kahn 拓扑排序在 O(N) 线性时间内完成，保证无环且精确捕捉所有山谷冲沟。
 *
 * @param zLocalGrid - 高程数组（长度 resolution²）
 * @param resolution - 网格边长分辨率
 * @param cellSizeM - 单格间距（米）
 * @returns 归一化对数汇流累积数组 `[0, 1]`（长度 resolution²）
 */
function computeD8FlowAccumulation(
  zLocalGrid: Float32Array,
  resolution: number,
  cellSizeM: number,
): Float32Array {
  const count = resolution * resolution;
  const downstream = new Int32Array(count).fill(-1);
  const inDegree = new Int32Array(count);

  // 1. 寻找每个格点的唯一最陡下坡接收邻域
  for (let gy = 1; gy < resolution - 1; gy++) {
    const row = gy * resolution;
    for (let gx = 1; gx < resolution - 1; gx++) {
      const idx = row + gx;
      const z0 = zLocalGrid[idx]!;
      let bestSlope = 0.0;
      let bestTarget = -1;

      for (let d = 0; d < D8_OFFSETS.length; d++) {
        const off = D8_OFFSETS[d]!;
        const nIdx = (gy + off[1]) * resolution + (gx + off[0]);
        const drop = z0 - zLocalGrid[nIdx]!;
        if (drop > 0) {
          const slope = drop / (cellSizeM * off[2]);
          if (slope > bestSlope) {
            bestSlope = slope;
            bestTarget = nIdx;
          }
        }
      }

      if (bestTarget !== -1) {
        downstream[idx] = bestTarget;
        inDegree[bestTarget] = inDegree[bestTarget]! + 1;
      }
    }
  }

  // 2. Kahn 拓扑排序由山脊向河谷逐级累加汇水单元数
  const accum = new Float32Array(count).fill(1.0);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < count; i++) {
    if (inDegree[i] === 0) {
      queue[tail++] = i;
    }
  }

  while (head < tail) {
    const cur = queue[head++]!;
    const target = downstream[cur]!;
    if (target !== -1) {
      accum[target] = accum[target]! + accum[cur]!;
      const nextDeg = inDegree[target]! - 1;
      inDegree[target] = nextDeg;
      if (nextDeg === 0) {
        queue[tail++] = target;
      }
    }
  }

  // 3. 对数归一化：压制主河道极端峰值，使中小型山坡冲沟在雨天径流着色中清晰可见
  let maxAccum = 1.0;
  for (let i = 0; i < count; i++) {
    if (accum[i]! > maxAccum) maxAccum = accum[i]!;
  }
  const invLogMax = 1.0 / Math.log1p(maxAccum);
  const flowNorm = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    // 截断低于 3 个汇水格点的平缓山脊噪点，保留真正成股的沟谷径流通道
    const raw = Math.max(0, accum[i]! - 2.5);
    flowNorm[i] = Math.min(1.0, Math.log1p(raw) * invLogMax * 1.35);
  }
  return flowNorm;
}

/**
 * 构建单个高精局部峡谷地形及全部 GPU 辅助数据（顶点、索引、法线、D8 汇流、流域掩码）。
 *
 * @param resolution - 网格分辨率（必须 >= 16 且为整数，默认 `CANYON_GRID_RESOLUTION = 256`）
 * @returns 完整的 {@link CanyonTerrainData}
 * @throws {GeoForgeError} 当分辨率非法时抛出 `CONFIG_INVALID_LAYER`
 * @example
 * const terrain = buildCanyonTerrainData();
 * @stability experimental
 */
export function buildCanyonTerrainData(resolution: number = CANYON_GRID_RESOLUTION): CanyonTerrainData {
  if (!Number.isInteger(resolution) || resolution < 16 || resolution > 1024) {
    throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_LAYER_SPEC,
      'Canyon terrain resolution must be an integer between 16 and 1024.',
      { resolution },
    );
  }

  const halfExtentM = CANYON_HALF_EXTENT_M;
  const fullSpanM = halfExtentM * 2.0;
  const cellSizeM = fullSpanM / (resolution - 1);
  const count = resolution * resolution;

  const zLocalGrid = new Float32Array(count);
  const basinMaskGrid = new Float32Array(count);
  let maxZLocalM = -Infinity;
  let minZLocalM = Infinity;

  // 1. 生成高程场与上下游流域掩码（单次遍历完成）
  for (let gy = 0; gy < resolution; gy++) {
    const yM = -halfExtentM + gy * cellSizeM;
    const row = gy * resolution;
    for (let gx = 0; gx < resolution; gx++) {
      const xM = -halfExtentM + gx * cellSizeM;
      const idx = row + gx;
      const z = evaluateCanyonZLocal(xM, yM);
      zLocalGrid[idx] = z;
      if (z > maxZLocalM) maxZLocalM = z;
      if (z < minZLocalM) minZLocalM = z;

      // 外缘羽化带外不参与蓄水/尾水渲染，确保水体严丝合缝位于闭合山谷碗内
      const insideBowl =
        Math.abs(xM) < RIM_FEATHER_START_M * 0.96 &&
        yM > -RIM_FEATHER_START_M * 0.96 &&
        yM < RIM_FEATHER_START_M * 0.98;
      if (!insideBowl) {
        basinMaskGrid[idx] = 0.0;
      } else {
        const archY = damAxisY(xM);
        // 拱坝体自身厚度约 [-24 m, +14 m]，上游蓄水截止于迎水面板前缘，下游尾水始于坝趾消力池
        if (yM > archY + 6.0) {
          basinMaskGrid[idx] = 1.0;
        } else if (yM < archY - 40.0) {
          basinMaskGrid[idx] = -1.0;
        } else {
          basinMaskGrid[idx] = 0.0;
        }
      }
    }
  }

  // 2. 计算 D8 汇流累积网络
  const d8FlowGrid = computeD8FlowAccumulation(zLocalGrid, resolution, cellSizeM);

  // 3. 中心差分计算法线、坡度正弦并打包顶点缓冲与 GPU vec4 存储缓冲
  const vertices = new Float32Array(count * CANYON_VERTEX_FLOATS);
  const gpuHeightfieldVec4 = new Float32Array(count * 4);
  const twoCell = cellSizeM * 2.0;

  for (let gy = 0; gy < resolution; gy++) {
    const yM = -halfExtentM + gy * cellSizeM;
    const gyPrev = Math.max(0, gy - 1);
    const gyNext = Math.min(resolution - 1, gy + 1);
    const row = gy * resolution;

    for (let gx = 0; gx < resolution; gx++) {
      const xM = -halfExtentM + gx * cellSizeM;
      const gxPrev = Math.max(0, gx - 1);
      const gxNext = Math.min(resolution - 1, gx + 1);
      const idx = row + gx;
      const z = zLocalGrid[idx]!;

      const dzDx = (zLocalGrid[row + gxNext]! - zLocalGrid[row + gxPrev]!) / (gxNext === gxPrev ? cellSizeM : (gxNext - gxPrev) * cellSizeM);
      const dzDy = (zLocalGrid[gyNext * resolution + gx]! - zLocalGrid[gyPrev * resolution + gx]!) / (gyNext === gyPrev ? cellSizeM : (gyNext - gyPrev) * cellSizeM);
      // 保留 twoCell 用于内格验证一致性（不变量保证非零）
      void twoCell;

      const invLen = 1.0 / Math.hypot(-dzDx, -dzDy, 1.0);
      const nx = -dzDx * invLen;
      const ny = -dzDy * invLen;
      const nz = invLen;
      const slopeSin = Math.sqrt(Math.max(0.0, 1.0 - nz * nz));

      const flow = d8FlowGrid[idx]!;
      const mask = basinMaskGrid[idx]!;

      const vBase = idx * CANYON_VERTEX_FLOATS;
      vertices[vBase] = xM;
      vertices[vBase + 1] = yM;
      vertices[vBase + 2] = z;
      vertices[vBase + 3] = nx;
      vertices[vBase + 4] = ny;
      vertices[vBase + 5] = nz;
      vertices[vBase + 6] = flow;
      vertices[vBase + 7] = mask;

      const hBase = idx * 4;
      gpuHeightfieldVec4[hBase] = z;
      gpuHeightfieldVec4[hBase + 1] = flow;
      gpuHeightfieldVec4[hBase + 2] = slopeSin;
      gpuHeightfieldVec4[hBase + 3] = mask;
    }
  }

  // 4. 生成 CCW 朝上三角形索引（沿 +Z 俯视逆时针）
  const quadCount = (resolution - 1) * (resolution - 1);
  const indices = new Uint32Array(quadCount * 6);
  let ptr = 0;
  for (let gy = 0; gy < resolution - 1; gy++) {
    const row0 = gy * resolution;
    const row1 = (gy + 1) * resolution;
    for (let gx = 0; gx < resolution - 1; gx++) {
      const i00 = row0 + gx;
      const i10 = row0 + gx + 1;
      const i01 = row1 + gx;
      const i11 = row1 + gx + 1;
      // 交错对角线方向以消除规则网格在斜向山脊上的锯齿伪影
      if (((gx + gy) & 1) === 0) {
        indices[ptr++] = i00;
        indices[ptr++] = i10;
        indices[ptr++] = i11;
        indices[ptr++] = i00;
        indices[ptr++] = i11;
        indices[ptr++] = i01;
      } else {
        indices[ptr++] = i00;
        indices[ptr++] = i10;
        indices[ptr++] = i01;
        indices[ptr++] = i10;
        indices[ptr++] = i11;
        indices[ptr++] = i01;
      }
    }
  }

  return {
    resolution,
    halfExtentM,
    cellSizeM,
    zLocalGrid,
    d8FlowGrid,
    basinMaskGrid,
    gpuHeightfieldVec4,
    vertices,
    indices,
    maxZLocalM,
    minZLocalM,
  };
}

// ======================== WGS84 经纬度 ↔ 站点局部 ENU 换算 ========================

/** 预先在站点锚点纬度计算 WGS84 子午圈曲率半径 M 与卯酉圈曲率半径 N，避免热路径重复开方。 */
const ORIGIN_LAT_RAD = RESERVOIR_SITE_ORIGIN[1] * DEG_TO_RAD;
const ORIGIN_SIN_LAT = Math.sin(ORIGIN_LAT_RAD);
const ORIGIN_COS_LAT = Math.cos(ORIGIN_LAT_RAD);
const ORIGIN_W2 = 1.0 - WGS84_E2 * ORIGIN_SIN_LAT * ORIGIN_SIN_LAT;
const ORIGIN_PRIME_VERTICAL_M = WGS84_A / Math.sqrt(ORIGIN_W2);
const ORIGIN_MERIDIAN_RADIUS_M = (WGS84_A * (1.0 - WGS84_E2)) / Math.pow(ORIGIN_W2, 1.5);
const METRES_PER_DEG_LON = ORIGIN_PRIME_VERTICAL_M * ORIGIN_COS_LAT * DEG_TO_RAD;
const METRES_PER_DEG_LAT = ORIGIN_MERIDIAN_RADIUS_M * DEG_TO_RAD;

/**
 * 将站点局部 ENU 平面坐标 `(xM, yM)` 换算为 WGS84 经纬度 `[lonDeg, latDeg]`。
 *
 * @param xM - 东向偏移（米）
 * @param yM - 北向偏移（米）
 * @returns `[lonDeg, latDeg]` WGS84 经纬度（度）
 * @example
 * const [lon, lat] = siteLocalToGeodetic(0, 0); // [102.905, 27.223]
 * @stability experimental
 */
export function siteLocalToGeodetic(xM: number, yM: number): [number, number] {
  const lon = RESERVOIR_SITE_ORIGIN[0] + xM / METRES_PER_DEG_LON;
  const lat = RESERVOIR_SITE_ORIGIN[1] + yM / METRES_PER_DEG_LAT;
  return [lon, lat];
}

/**
 * 将 WGS84 经纬度 `(lonDeg, latDeg)` 换算为站点局部 ENU 平面坐标 `[xM, yM]`（米）。
 *
 * @param lonDeg - 经度（度）
 * @param latDeg - 纬度（度）
 * @returns `[xM, yM]` 站点局部米制坐标
 * @example
 * const [x, y] = geodeticToSiteLocal(102.905, 27.223); // [0, 0]
 * @stability experimental
 */
export function geodeticToSiteLocal(lonDeg: number, latDeg: number): [number, number] {
  const xM = (lonDeg - RESERVOIR_SITE_ORIGIN[0]) * METRES_PER_DEG_LON;
  const yM = (latDeg - RESERVOIR_SITE_ORIGIN[1]) * METRES_PER_DEG_LAT;
  return [xM, yM];
}

/**
 * 在预计算的 256×256 网格上双线性采样局部地形高程 `zLocal`（米）。
 * 超出 4 km × 4 km 范围返回 `null`，供 MapFull 地形碰撞与高程读数回退使用。
 *
 * @param terrain - 预构建峡谷地形数据
 * @param xM - 站点局部东向坐标（米）
 * @param yM - 站点局部北向坐标（米）
 * @returns 局部高程 `zLocal`（米），越界或非法输入返回 `null`
 * @example
 * const z = sampleTerrainZLocal(terrain, 0, 120);
 * @stability experimental
 */
export function sampleTerrainZLocal(terrain: CanyonTerrainData, xM: number, yM: number): number | null {
  if (!Number.isFinite(xM) || !Number.isFinite(yM)) return null;
  const { halfExtentM, resolution, zLocalGrid } = terrain;
  if (Math.abs(xM) > halfExtentM || Math.abs(yM) > halfExtentM) return null;

  const u = ((xM + halfExtentM) / (halfExtentM * 2.0)) * (resolution - 1);
  const v = ((yM + halfExtentM) / (halfExtentM * 2.0)) * (resolution - 1);
  const gx0 = Math.max(0, Math.min(resolution - 2, Math.floor(u)));
  const gy0 = Math.max(0, Math.min(resolution - 2, Math.floor(v)));
  const fx = Math.max(0, Math.min(1, u - gx0));
  const fy = Math.max(0, Math.min(1, v - gy0));

  const row0 = gy0 * resolution;
  const row1 = (gy0 + 1) * resolution;
  const z00 = zLocalGrid[row0 + gx0]!;
  const z10 = zLocalGrid[row0 + gx0 + 1]!;
  const z01 = zLocalGrid[row1 + gx0]!;
  const z11 = zLocalGrid[row1 + gx0 + 1]!;

  const z0 = z00 + (z10 - z00) * fx;
  const z1 = z01 + (z11 - z01) * fx;
  return z0 + (z1 - z0) * fy;
}

/**
 * 供 `MapFullOptions.elevation` 使用的零分配高程采样回调（返回 `zLocal` 局部米制高度，
 * 与 3D 地形渲染网格及大坝高程完全一致，从而自动赋能相机防穿地碰撞）。
 *
 * @param terrain - 预构建峡谷地形数据
 * @returns `(lon: number, lat: number) => number | null` 采样函数
 * @example
 * const elevation = createCanyonElevationSampler(terrain);
 * @stability experimental
 */
export function createCanyonElevationSampler(
  terrain: CanyonTerrainData,
): (lon: number, lat: number) => number | null {
  const { halfExtentM } = terrain;
  return (lon: number, lat: number): number | null => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    const xM = (lon - RESERVOIR_SITE_ORIGIN[0]) * METRES_PER_DEG_LON;
    const yM = (lat - RESERVOIR_SITE_ORIGIN[1]) * METRES_PER_DEG_LAT;
    if (Math.abs(xM) > halfExtentM || Math.abs(yM) > halfExtentM) return null;
    return sampleTerrainZLocal(terrain, xM, yM);
  };
}

/** 单例默认地形缓存，避免场景重建或预览重复计算 256×256 D8 网格。 */
let sharedDefaultTerrain: CanyonTerrainData | null = null;

/**
 * 获取共享的默认 256×256 高精峡谷地形实例（懒初始化）。
 *
 * @returns 默认 {@link CanyonTerrainData}
 * @example
 * const terrain = getSharedCanyonTerrainData();
 * @stability experimental
 */
export function getSharedCanyonTerrainData(): CanyonTerrainData {
  if (!sharedDefaultTerrain) {
    sharedDefaultTerrain = buildCanyonTerrainData(CANYON_GRID_RESOLUTION);
  }
  return sharedDefaultTerrain;
}

/**
 * 将方位角（弧度）规整至 `[0, 360)` 角度值，便于风向遥测展示。
 *
 * @param rad - 弧度
 * @returns 角度 `[0, 360)`
 */
export function normalizeDegrees(rad: number): number {
  const deg = (rad * RAD_TO_DEG) % 360;
  return deg < 0 ? deg + 360 : deg;
}
