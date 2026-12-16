import { wrapTileColumn } from '../../core/src/geo/perspective-tile-cover.ts';
import type { TileCoord } from '../../core/src/types/tile.ts';

/** 地表每边的网格间隔数。二次幂使跨层映射可以精确二分。 */
export const GRID_SIZE = 64;
const N = GRID_SIZE;
const SIDE = N + 1;
/** 每个 vec4 依次存储北、南、西、东的一个高度。 */
const EDGES = 4;
const LENGTH = SIDE * EDGES;
/** 两组边界数组之后是基准高程 vec4 和四边各自的跨级步长 vec4。 */
const STEPS = LENGTH * 2 + EDGES;
/** 合并网格的四份独立动画进度，按西北、东北、西南、东南排列。 */
const CHILD_PROGRESS = STEPS + EDGES;
export const PROFILE_FLOATS = CHILD_PROGRESS + EDGES;
/** 网格单位下的重心容差，吸收投影往返误差。 */
const EDGE_EPSILON = 1e-9;
/** 高差修正最多延伸到四分之一边长，网格中央保持原始细节。 */
export const BLEND_CELLS = N / 4;

/** 上一帧采样版本及当前帧插值状态，不拥有 GPU 资源。 */
export interface TerrainSamples {
  /** 原始采样网格级别。省略时等同于当前显示级别。 */
  readonly level?: number;
  /** 当前目标高度，米。 */
  heights: Float32Array;
  /** 插值开始时的高度，米。 */
  previousHeights: Float32Array;
  /** 与 WGSL 参数一致的 f32 进度。 */
  drawnProgress: number;
}

/**
 * 用每块自己的动画进度读取未约束的米制高程。
 * @param mesh 当前子块。
 * @param x 本地列号，含两端点。
 * @param y 本地行号，含两端点。
 * @returns 与 GPU 顶点插值一致的显示高度，米。
 * @example childVertex(mesh, 0, 0)
 */
function childVertex(mesh: TerrainSamples, x: number, y: number): number {
  const i = y * SIDE + x, t = mesh.drawnProgress;
  return t === 1 ? mesh.heights[i] : Math.fround(mesh.previousHeights[i] * (1 - t) + mesh.heights[i] * t);
}

/**
 * 父格顶点恰好落在子格的偶数顶点上。内部共边统一归东侧或南侧，与着色器一致。
 * @param children 已覆盖完整父位置的四个子网格。
 * @param index 父网格行主序顶点编号。
 * @returns 当前动画帧夸张后的高程，米。
 * @example childHeight(grids, 0)
 * @stability internal
 */
export function childHeight(children: readonly TerrainSamples[], index: number): number {
  const x = (index % SIDE) * 2, y = Math.floor(index / SIDE) * 2;
  const east = Number(x >= N), south = Number(y >= N);
  const q = east + south * 2, mesh = children[q];
  const u = x - east * N, v = y - south * N;
  let height = childVertex(mesh, u, v);
  // 四块启动过渡的帧可能不同。合并后中线不再是外边界，仍需保留原来的双侧平均及衰减带。
  const wx = influence(Math.abs(x - N)), wy = influence(Math.abs(y - N));
  const ex = (1 - east) * N, ey = (1 - south) * N;
  if (wx > 0) height += wx * 0.5 * (childVertex(children[q ^ 1], N - ex, v) - childVertex(mesh, ex, v));
  if (wy > 0) height += wy * 0.5 * (childVertex(children[q ^ 2], u, N - ey) - childVertex(mesh, u, ey));
  if (wx > 0 && wy > 0) {
    // 交点恢复四角平均，扣除横纵两边重复计入的改变量。
    height += wx * wy * 0.25 * (childVertex(mesh, ex, ey) + childVertex(children[q ^ 3], N - ex, N - ey)
      - childVertex(children[q ^ 1], N - ex, ey) - childVertex(children[q ^ 2], ex, N - ey));
  }
  return Math.fround(height);
}

/**
 * 在祖先网格的两个三角形上读取目标高度，保持与地表索引相同的东北至西南对角线。
 * @param heights 祖先网格的一组顶点高程，米。
 * @param x 祖先网格内的列坐标，[0, N]。
 * @param y 祖先网格内的行坐标，[0, N]。
 * @returns 三角形内插值，米。
 * @example parentHeight(samples, 3.25, 4.5)
 * @stability internal
 */
export function parentHeight(heights: Float32Array, x: number, y: number): number {
  const col = Math.min(N - 1, Math.floor(x)), row = Math.min(N - 1, Math.floor(y));
  const dx = x - col, dy = y - row, a = row * SIDE + col;
  return Math.fround(dx + dy <= 1
    ? heights[a] * (1 - dx - dy) + heights[a + 1] * dx + heights[a + SIDE] * dy
    : heights[a + 1] * (1 - dy) + heights[a + SIDE] * (1 - dx) + heights[a + SIDE + 1] * (dx + dy - 1));
}

/** 同一地理角点只求解一次，细网格的 T 接点可由粗边锁定。 */
class Corner {
  /** 入射网格的当前高度和，米。 */
  sum = 0;
  /** 共享该角点的瓦片数。 */
  count = 0;
  /** 最终共同高度，米。 */
  height = 0;
}

/**
 * 将边和边内序号映射为网格索引。
 * @param edge 北、南、西、东依次为 0 至 3。
 * @param i 边上从西到东或从北到南的样本序号。
 * @returns 按行排列的顶点下标。
 * @example edgeIndex(2, 1)
 * @stability internal
 */
export function edgeIndex(edge: number, i: number): number {
  return edge === 0 ? i : edge === 1 ? N * SIDE + i : edge === 2 ? i * SIDE : i * SIDE + N;
}

/**
 * 与着色器一致的三次平滑衰减。
 * @param distance 到最近边界的格数。
 * @returns 边界为 1，过渡带之外为 0。
 * @example influence(0)
 */
function influence(distance: number): number {
  const t = Math.max(0, 1 - distance / BLEND_CELLS);
  return t * t * (3 - 2 * t);
}

/**
 * 细边顶点归并到距离最近的粗边端点。恰好等距时向最近的角点收拢，
 * 避免两条相邻粗边把角格拉成三个不同高度共线的顶点。
 * @param i 沿边的网格顶点编号。
 * @param stride 以细格为单位的粗格跨度，范围 1 至 N。
 * @returns 对齐后的细侧边界序号。
 * @example snap(1, 2) // 0
 */
function snap(i: number, stride: number): number {
  const bias = i < N / 2 ? (stride - 1) >> 1 : stride >> 1;
  return Math.floor((i + bias) / stride) * stride;
}

/** 单个显示位置的边界。副本共享采样结果，但各自的相邻网格可有不同 LOD。 */
export class TerrainPatch {
  /** 连续世界列号。 */
  x = 0;
  /** 从北向南的行号。 */
  y = 0;
  /** 墨卡托层级。 */
  z = 0;
  /** 上一帧求解使用的几何版本。 */
  version = -1;
  /** 同级或较粗邻居，顺序为北、南、西、东。 */
  readonly neighbours: (TerrainPatch | undefined)[] = [];
  /** 西北、东北、西南、东南角。 */
  readonly corners: Corner[] = [];
  /** 每个瓦片的 GPU 只读参数，常驻 CPU 缓存。 */
  readonly profile = new Float32Array(PROFILE_FLOATS);
  /** 当前地表网格，排队期间用共享平地。 */
  mesh: TerrainSamples | undefined;
  /** 父块尚未就绪时借用的完整四子块。与单网格互斥。 */
  children: readonly TerrainSamples[] | undefined;
  /** 求解使用的动画进度。 */
  progress = 1;
  /** 暂缺整块高程时的显示基准，米。 */
  base = 0;
  /** 子块原点在祖先网格中的列，单位为祖先网格间隔。 */
  parentX = 0;
  /** 子块原点在祖先网格中的行，单位为祖先网格间隔。 */
  parentY = 0;
  /** 单个子格占祖先网格间隔的比例。零表示使用自有顶点。 */
  parentStep = 0;
  /** 至少有一边贴合更粗的网格，需要使用接合后的外圈三角形。 */
  stitched = false;
  /** 高度完全相同时跳过扩展 Uniform 上传和着色计算。 */
  adjusted = false;

  /**
   * 读取尚未压边的当前三角网顶点高度。
   * @param i 行主序样本下标。
   * @returns 夸张后的显示高度，米。
   * @example patch.raw(0)
   * @stability internal
   */
  raw(i: number): number {
    if (this.children) return childHeight(this.children, i);
    const m = this.mesh;
    if (m && this.parentStep > 0) {
      const x = this.parentX + (i % SIDE) * this.parentStep;
      const y = this.parentY + Math.floor(i / SIDE) * this.parentStep;
      const target = parentHeight(m.heights, x, y);
      // 过渡时两张高程表使用同一个三角形，与顶点着色器的插值顺序一致。
      return this.progress === 1 ? target : Math.fround(
        parentHeight(m.previousHeights, x, y) * (1 - this.progress) + target * this.progress);
    }
    return m ? Math.fround(m.previousHeights[i] * (1 - this.progress) + m.heights[i] * this.progress) : this.base;
  }

  /**
   * 返回与 GPU 相同的实际顶点编号，只有边界上的细分点会移动。
   * @param i 规则网格的顶点下标。
   * @returns 归并后的行主序下标。
   * @example patch.vertexIndex(1)
   * @stability internal
   */
  vertexIndex(i: number): number {
    if (!this.stitched) { return i; }
    const x = i % SIDE, y = Math.floor(i / SIDE);
    if (y === 0 || y === N) { return y * SIDE + snap(x, this.profile[STEPS + (y === 0 ? 0 : 1)]); }
    if (x === 0 || x === N) { return x + SIDE * snap(y, this.profile[STEPS + (x === 0 ? 2 : 3)]); }
    return i;
  }

  /**
   * 对归并后的三角形做重心插值。重合顶点形成的零面积三角形不参与拾取。
   * @param x 查询列，单位为细格。
   * @param y 查询行，单位为细格。
   * @param a 第一个实际顶点编号。
   * @param b 第二个实际顶点编号。
   * @param c 第三个实际顶点编号。
   * @returns 交点高程，米。未命中时返回 null。
   * @example this.triangle(1.5, 1.5, 66, 131, 67)
   */
  private triangle(x: number, y: number, a: number, b: number, c: number): number | null {
    if (a === b || b === c || c === a) { return null; }
    const ax = a % SIDE, ay = Math.floor(a / SIDE);
    const bx = b % SIDE - ax, by = Math.floor(b / SIDE) - ay;
    const cx = c % SIDE - ax, cy = Math.floor(c / SIDE) - ay;
    const det = bx * cy - by * cx;
    if (!det) { return null; }
    const u = ((x - ax) * cy - (y - ay) * cx) / det;
    const v = ((y - ay) * bx - (x - ax) * by) / det;
    if (u < -EDGE_EPSILON || v < -EDGE_EPSILON || u + v > 1 + EDGE_EPSILON) { return null; }
    return this.height(a) * (1 - u - v) + this.height(b) * u + this.height(c) * v;
  }

  /**
   * 以实际绘制的三角形查询地表。规则内点直接寻址，外圈只在半个粗格范围内查找。
   * @param x 网格列坐标，范围 [0, N]。
   * @param y 网格行坐标，范围 [0, N]。
   * @returns 夸张和过渡后的可见高程，米。
   * @example patch.sample(20.25, 0.5)
   * @stability internal
   */
  sample(x: number, y: number): number {
    if (this.stitched && (x <= 1 || x >= N - 1 || y <= 1 || y >= N - 1)) {
      for (let e = 0; e < EDGES; e++) {
        const stride = this.profile[STEPS + e];
        const across = e < 2 ? y : x;
        if (stride <= 1 || ((e & 1) ? N - across : across) > 1) { continue; }
        // 着色器最多平移半个粗格。共角处两个扇形都可能包含目标点。
        const along = e < 2 ? x : y;
        const end = Math.min(N - 1, Math.floor(along + stride / 2));
        for (let k = Math.max(0, Math.ceil(along - stride / 2) - 1); k <= end; k++) {
          const i = edgeIndex(e, k) - (e === 1 ? SIDE : e === 3 ? 1 : 0);
          const a = this.vertexIndex(i), b = this.vertexIndex(i + 1);
          const c = this.vertexIndex(i + SIDE), d = this.vertexIndex(i + SIDE + 1);
          const h = this.triangle(x, y, a, c, b) ?? this.triangle(x, y, b, c, d);
          if (h !== null) { return h; }
        }
      }
    }
    const col = Math.min(N - 1, Math.floor(x)), row = Math.min(N - 1, Math.floor(y));
    const dx = x - col, dy = y - row, a = row * SIDE + col;
    return dx + dy <= 1
      ? this.height(a) * (1 - dx - dy) + this.height(a + 1) * dx + this.height(a + SIDE) * dy
      : this.height(a + 1) * (1 - dy) + this.height(a + SIDE) * (1 - dx) + this.height(a + SIDE + 1) * (dx + dy - 1);
  }

  /**
   * 计算和 WGSL 相同的地表顶点，供拾取及相机反投影。
   * @param i 网格内部顶点下标。
   * @returns 衔接后高度，米。
   * @example patch.height(65)
   * @stability internal
   */
  height(i: number): number {
    if (!this.adjusted) { return this.raw(i); }
    const x = i % SIDE, y = Math.floor(i / SIDE), p = this.profile;
    // 边界直接返回共用值，避免在大绝对海拔上加减引入差异。
    if (y === 0 || y === N) { return p[x * EDGES + (y === 0 ? 0 : 1)]; }
    if (x === 0 || x === N) { return p[y * EDGES + (x === 0 ? 2 : 3)]; }
    const east = x > N / 2, south = y > N / 2;
    const u = influence(east ? N - x : x), v = influence(south ? N - y : y);
    // 双向混合扣除重复计算的角点项（Coons 曲面边界插值）。
    const vertical = p[LENGTH + y * EDGES + (east ? 3 : 2)];
    const horizontal = p[LENGTH + x * EDGES + (south ? 1 : 0)];
    const corner = p[LENGTH + (east ? N * EDGES : 0) + (south ? 1 : 0)];
    return this.raw(i) + u * vertical + v * horizontal - u * v * corner;
  }
}

/**
 * 由细边沿粗边的实际三角形折线取值，包括相差多个层级的情形。
 * @param fine 细网格。
 * @param coarse 对面的粗网格。
 * @param edge 细网格的边号。
 * @param i 细边内的样本序号。
 * @returns 粗边上的插值高程，米。
 * @example onCoarseEdge(tile, neighbour, 0, 32)
 */
function onCoarseEdge(fine: TerrainPatch, coarse: TerrainPatch, edge: number, i: number): number {
  const scale = 2 ** (fine.z - coarse.z);
  const along = edge < 2 ? fine.x : fine.y;
  const pos = (wrapTileColumn(along, scale) * N + i) / scale;
  const start = Math.min(N - 1, Math.floor(pos)), t = pos - start;
  const j = start * EDGES + (edge ^ 1);
  return Math.fround(coarse.profile[j] * (1 - t) + coarse.profile[j + EDGES] * t);
}

/**
 * 按可见覆盖建立可重复使用的边界拓扑。只在瓦片集合变化时重建邻接。
 * @stability internal
 */
export class TerrainEdges {
  /** 按连续世界位置连接实际邻居。 */
  readonly visible = new Map<string, TerrainPatch>();
  /** 原始经度对应的副本离屏时，允许通过规范化键查询。 */
  readonly canonical = new Map<string, TerrainPatch>();
  private readonly pool: TerrainPatch[];
  private readonly active: TerrainPatch[] = [];
  private readonly points = new Map<string, Corner>();
  private dirty = false;
  private rebuild = false;
  private count = 0;

  /**
   * 预分配每个可见位置的上传区，避免动画期间创建 TypedArray。
   * @param capacity 最大可见瓦片数。
   * @example new TerrainEdges(200)
   */
  constructor(capacity: number) {
    this.pool = Array.from({ length: capacity }, () => new TerrainPatch());
  }

  /**
   * 按绘制顺序登记当前帧可见瓦片。
   * @param key 连续世界的位置键。
   * @param c 显示坐标。
   * @param mesh 已经计算好本帧进度的地表。
   * @param version 顶点上传序号。
   * @param base 无网格时的暂用高程，米。
   * @param children 从缓存借用的完整四子块，按北到南逐行排列。
   * @returns 记录数据变化并延后统一求解。
   * @example edges.add(key, coord, mesh, 1, 0)
   * @stability internal
   */
  add(key: string, c: TileCoord, mesh: TerrainSamples | undefined, version: number, base: number,
    children?: readonly TerrainSamples[]): void {
    const p = this.pool[this.count++];
    if (this.visible.get(key) !== p) { this.rebuild = true; }
    // 两个世界副本共享高程，偏移使用非负余数，保证日期线以西的子格也落在祖先内部。
    const factor = 2 ** (c.z - (mesh?.level ?? c.z));
    const progress = mesh?.drawnProgress ?? 1;
    // 多块的进度可以不同。共边约束只在绑定或任一进度变化时重算。
    if (p.children !== children) this.dirty = true;
    p.children = children;
    if (children) {
      for (let q = 0; q < children.length; q++) {
        const t = children[q].drawnProgress;
        if (p.profile[CHILD_PROGRESS + q] !== t) this.dirty = true;
        p.profile[CHILD_PROGRESS + q] = t;
      }
    }
    p.parentStep = factor > 1 ? 1 / factor : 0;
    p.parentX = factor > 1 ? wrapTileColumn(c.x, factor) * N / factor : 0;
    p.parentY = factor > 1 ? (c.y % factor) * N / factor : 0;
    if (p.mesh !== mesh || p.version !== version || p.progress !== progress || p.base !== base) { this.dirty = true; }
    p.x = c.x; p.y = c.y; p.z = c.z;
    p.mesh = mesh; p.version = version; p.progress = progress; p.base = base;
  }

  /**
   * 重建同级及跨级邻接关系，保持连续列，不能与其他世界的同级副本配对。
   * @returns 邻居列表和按粗到细排列的可见集合。
   * @example this.connect()
   */
  private connect(): void {
    this.visible.clear();
    this.canonical.clear();
    this.points.clear();
    this.active.length = 0;
    for (let i = 0; i < this.count; i++) {
      const p = this.pool[i], n = 2 ** p.z;
      this.visible.set(`${p.z}/${p.x}/${p.y}`, p);
      this.canonical.set(`${p.z}/${wrapTileColumn(p.x, n)}/${p.y}`, p);
      this.active.push(p);
      for (let k = 0; k < EDGES; k++) {
        // 二进制分数精确表示任意层级的瓦片端点，日期线两侧的连续列自然相接。
        const id = `${(p.x + (k & 1)) / n}/${(p.y + (k >> 1)) / n}`;
        let corner = this.points.get(id);
        if (!corner) { corner = new Corner(); this.points.set(id, corner); }
        p.corners[k] = corner;
      }
    }
    this.active.sort((a, b) => a.z - b.z);
    for (const p of this.active) {
      const n = 2 ** p.z;
      p.stitched = false;
      for (let e = 0; e < EDGES; e++) {
        let x = p.x + (e === 2 ? -1 : e === 3 ? 1 : 0);
        let y = p.y + (e === 0 ? -1 : e === 1 ? 1 : 0);
        p.neighbours[e] = undefined;
        p.profile[STEPS + e] = 1;
        if (y < 0 || y >= n) { continue; }
        for (let z = p.z; z >= 0; z--) {
          const other = this.visible.get(`${z}/${x}/${y}`);
          if (other && other !== p) {
            p.neighbours[e] = other;
            if (z < p.z) {
              p.stitched = true;
              p.profile[STEPS + e] = Math.min(N, 2 ** (p.z - z));
            }
            break;
          }
          x = Math.floor(x / 2); y = Math.floor(y / 2);
        }
      }
    }
  }

  /**
   * 统一共享角点及 T 接点，再确定每条边的目标与内侧改变量。
   * @returns 同一高度和覆盖下沿用前次结果。
   * @example edges.solve()
   * @stability internal
   */
  solve(): void {
    if (this.rebuild || this.count !== this.active.length) {
      for (let i = this.count; i < this.active.length; i++) {
        this.pool[i].mesh = undefined;
        this.pool[i].children = undefined;
      }
      this.connect();
      this.dirty = true;
    }
    this.rebuild = false;
    this.count = 0;
    if (!this.dirty) { return; }
    this.dirty = false;
    for (const c of this.points.values()) { c.sum = 0; c.count = 0; }
    for (const p of this.active) {
      for (let k = 0; k < EDGES; k++) {
        const c = p.corners[k];
        c.sum += p.raw((k & 1) * N + (k >> 1) * N * SIDE);
        c.count++;
      }
    }
    for (const c of this.points.values()) { c.height = Math.fround(c.sum / c.count); }
    for (let first = 0; first < this.active.length;) {
      // 在求解同级边前锁定所有落在更粗边内部的角点，避免顺序依赖。
      let end = first;
      while (end < this.active.length && this.active[end].z === this.active[first].z) {
        const p = this.active[end++];
        for (let e = 0; e < EDGES; e++) {
          const other = p.neighbours[e];
          if (!other || other.z === p.z) { continue; }
          const start = e < 2 ? e * 2 : e - 2;
          p.corners[start].height = onCoarseEdge(p, other, e, 0);
          p.corners[start + (e < 2 ? 1 : 2)].height = onCoarseEdge(p, other, e, N);
        }
      }
      for (; first < end; first++) { this.resolve(this.active[first]); }
    }
  }

  /**
   * 填写一个位置的 WGSL 参数。无邻接边保留真实高程。
   * @param p 当前显示网格。
   * @returns 同一折线同时用于查询和顶点着色。
   * @example this.resolve(patch)
   */
  private resolve(p: TerrainPatch): void {
    const data = p.profile;
    p.adjusted = p.stitched || p.base !== 0 || p.parentStep > 0 || !!p.children;
    for (let edge = 0; edge < EDGES; edge++) {
      const other = p.neighbours[edge];
      const start = edge < 2 ? edge * 2 : edge - 2;
      const end = start + (edge < 2 ? 1 : 2);
      // 两块的边内平均与四块共享角点可能不同。沿边衰减这一差值，
      // 否则 Coons 角点扣除项会把单个尖峰扩散到整片内侧网格。
      const a = p.corners[start].height - sharedHeight(p, other, edge, 0);
      const b = p.corners[end].height - sharedHeight(p, other, edge, N);
      for (let i = 0; i <= N; i++) {
        const h = p.raw(edgeIndex(edge, i));
        const target = i === 0 ? p.corners[start].height : i === N ? p.corners[end].height :
          Math.fround(sharedHeight(p, other, edge, i) + a * influence(i) + b * influence(N - i));
        const j = i * EDGES + edge;
        data[j] = target;
        data[LENGTH + j] = target - h;
        p.adjusted ||= target !== h;
      }
    }
    data[2 * LENGTH] = p.base;
    data[2 * LENGTH + 1] = p.parentX;
    data[2 * LENGTH + 2] = p.parentY;
    // 正数按父网格插值，零使用自有顶点，负数从四张细网格读取偶数顶点。
    data[2 * LENGTH + 3] = p.children ? -1 : p.parentStep;
  }

  /**
   * 换源及销毁时断开全部网格引用。
   * @returns 查询集合立即清空。
   * @example edges.clear()
   * @stability internal
   */
  clear(): void {
    for (const p of this.pool) {
      p.mesh = undefined; p.children = undefined; p.neighbours.length = 0; p.corners.length = 0;
    }
    this.visible.clear(); this.canonical.clear(); this.points.clear(); this.active.length = 0;
    this.count = 0; this.rebuild = false; this.dirty = false;
  }
}

/**
 * 同级取两侧当前值的均值，跨级以粗网格折线为准。
 * @param p 当前显示网格。
 * @param other 此边相接的同级或较粗网格。
 * @param edge 北、南、西、东的边号。
 * @param i 边内顶点序号。
 * @returns 未计入四角修正的高度，米。
 * @example sharedHeight(p, neighbour, 1, 32)
 */
function sharedHeight(p: TerrainPatch, other: TerrainPatch | undefined, edge: number, i: number): number {
  if (other && other.z < p.z) { return onCoarseEdge(p, other, edge, i); }
  const h = p.raw(edgeIndex(edge, i));
  return other ? Math.fround((h + other.raw(edgeIndex(edge ^ 1, i))) / 2) : h;
}
