import {
  buildQuantizedMeshSpatialIndex,
  QM_BIN_COUNT,
  QM_COORD_RANGE,
  type QuantizedMeshRaw,
} from '../../core/src/algorithm/quantized-mesh.ts';

/** 保留投影往返的归一化坐标误差容限。 */
const UV_EPSILON = 1e-9;
/** 三角形共边的重心权重误差容限。 */
const WEIGHT_EPSILON = 1e-6;
/** 声明边界的最大允许内缩量，单位为一个量化坐标刻度。 */
const INSET = 1;
const UPPER_INSET = QM_COORD_RANGE - INSET;
type Edge = QuantizedMeshRaw['eastIndices'];

/**
 * 只接受整条声明边恰好内缩一个单位、且至少有两个不同端点的情况。
 * @param indices 提供者声明的边界顶点索引
 * @param axis 垂直于边的量化坐标
 * @param along 沿边的量化坐标
 * @param inset 该边内缩后的坐标
 * @returns 可用于边界补采样的索引，边界正常、缺失或不一致时返回 null
 * @example insetEdge(raw.eastIndices, raw.uArray, raw.vArray, UPPER_INSET)
 */
function insetEdge(indices: Edge | undefined, axis: Uint16Array, along: Uint16Array, inset: number): Edge | null {
  if (!indices || indices.length < 2) { return null; }
  let distinct = false;
  for (const i of indices) {
    if (axis[i] !== inset || i >= along.length) { return null; }
    distinct ||= along[i] !== along[indices[0]];
  }
  return distinct ? indices : null;
}

/** 使用扁平 CSR 空间索引的量化三角网采样器，保留内部真实缺洞并消除 1024 数组 GC 开销。 */
export class QuantizedMeshSampler {
  /** 32×32 网格的前缀偏移表（长度 1025），指向 `binTriangles` 的连续区间。 */
  private readonly binOffsets: Uint32Array;
  /** 按空间格紧凑存储的三角形索引偏移（3 的倍数）。 */
  private readonly binTriangles: Uint32Array;
  /** 索引和几何缓冲估计占用的字节数。 */
  readonly byteSize: number;
  private readonly raw: QuantizedMeshRaw;
  private readonly west: Edge | null;
  private readonly east: Edge | null;
  private readonly south: Edge | null;
  private readonly north: Edge | null;

  /**
   * 复用 Worker 预构建的扁平空间索引，或在主线程直调场景下按需构建。
   * @param raw 解码后的量化三角网（可携带 Worker 构建的 `spatialIndex`）
   * @example const sampler = new QuantizedMeshSampler(raw);
   * @stability internal
   */
  constructor(raw: QuantizedMeshRaw) {
    this.raw = raw;
    const { uArray: u, vArray: v } = raw;
    this.west = insetEdge(raw.westIndices, u, v, INSET);
    this.east = insetEdge(raw.eastIndices, u, v, UPPER_INSET);
    this.south = insetEdge(raw.southIndices, v, u, INSET);
    this.north = insetEdge(raw.northIndices, v, u, UPPER_INSET);

    // 优先直接消费 Worker 零拷贝移交的 CSR 空间索引，主线程零建桶耗时。
    const spatial = raw.spatialIndex ?? buildQuantizedMeshSpatialIndex(raw);
    this.binOffsets = spatial.binOffsets;
    this.binTriangles = spatial.binTriangles;
    this.byteSize = spatial.byteSize;
  }
  /**
   * 在瓦片局部坐标采样。优先使用原三角网，仅在未命中时检查一单位宽的声明边带。
   * @param u 从西向东的归一化位置，范围 [0, 1]
   * @param v 从南向北的归一化位置，范围 [0, 1]
   * @returns 高程，米。无覆盖、非有限值或越界时返回 null
   * @example sampler.sample(1, 0.5)
   * @stability internal
   */
  sample(u: number, v: number): number | null {
    if (!Number.isFinite(u) || !Number.isFinite(v) ||
        u < -UV_EPSILON || u > 1 + UV_EPSILON || v < -UV_EPSILON || v > 1 + UV_EPSILON) { return null; }
    u = Math.max(0, Math.min(1, u)); v = Math.max(0, Math.min(1, v));
    const px = u * QM_COORD_RANGE, py = v * QM_COORD_RANGE;
    const x = Math.min(QM_BIN_COUNT - 1, Math.floor(u * QM_BIN_COUNT));
    const y = Math.min(QM_BIN_COUNT - 1, Math.floor(v * QM_BIN_COUNT));
    const cell = y * QM_BIN_COUNT + x;
    const start = this.binOffsets[cell];
    const end = this.binOffsets[cell + 1];
    if (start === end) { return null; }
    const value = this.interpolate(start, end, px, py, null, null);
    if (value !== null) { return value; }

    // 只把越过声明边的轴投回该边，沿边位置不变。角点需同时命中两条声明边。
    const vertical = px < INSET ? this.west : px > UPPER_INSET ? this.east : null;
    const horizontal = py < INSET ? this.south : py > UPPER_INSET ? this.north : null;
    if (!vertical && !horizontal) { return null; }
    return this.interpolate(start, end, vertical ? this.raw.uArray[vertical[0]] : px,
      horizontal ? this.raw.vArray[horizontal[0]] : py, vertical, horizontal);
  }

  /**
   * 在候选三角形上做重心插值。补采样要求每个实际贡献高度的顶点都属于声明边。
   * @param start 扁平索引表中当前格的起始偏移（含）
   * @param end 扁平索引表中当前格的结束偏移（不含）
   * @param px 量化横坐标
   * @param py 量化纵坐标
   * @param vertical 补采样时限制命中的西或东边索引
   * @param horizontal 补采样时限制命中的南或北边索引
   * @returns 三角形高度，米。点处没有有效面时返回 null
   * @example this.interpolate(0, 4, 100, 200, null, null)
   */
  private interpolate(start: number, end: number, px: number, py: number,
    vertical: Edge | null, horizontal: Edge | null): number | null {
    const { uArray: xs, vArray: ys, hArray: heights, triangleIndices: indices, header } = this.raw;
    const binTriangles = this.binTriangles;
    const minHeight = header.minimumHeight;
    const heightSpan = (header.maximumHeight - minHeight) / QM_COORD_RANGE;
    for (let k = start; k < end; k++) {
      const i = binTriangles[k];
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      const xa = xs[a], ya = ys[a];
      const xb = xs[b], yb = ys[b];
      const xc = xs[c], yc = ys[c];
      const denominator = (yb - yc) * (xa - xc) + (xc - xb) * (ya - yc);
      if (Math.abs(denominator) < 1e-10) { continue; }
      const invDenom = 1 / denominator;
      const wa = ((yb - yc) * (px - xc) + (xc - xb) * (py - yc)) * invDenom;
      if (wa < -WEIGHT_EPSILON) { continue; }
      const wb = ((yc - ya) * (px - xc) + (xa - xc) * (py - yc)) * invDenom;
      if (wb < -WEIGHT_EPSILON) { continue; }
      const wc = 1 - wa - wb;
      if (wc >= -WEIGHT_EPSILON) {
        // 同一坐标上可能还有未声明的孤立顶点，不能跨过真实缺口外推它们的高度。
        if (vertical && ((wa > WEIGHT_EPSILON && !vertical.includes(a)) ||
            (wb > WEIGHT_EPSILON && !vertical.includes(b)) || (wc > WEIGHT_EPSILON && !vertical.includes(c)))) { continue; }
        if (horizontal && ((wa > WEIGHT_EPSILON && !horizontal.includes(a)) ||
            (wb > WEIGHT_EPSILON && !horizontal.includes(b)) || (wc > WEIGHT_EPSILON && !horizontal.includes(c)))) { continue; }
        return minHeight + (wa * heights[a] + wb * heights[b] + wc * heights[c]) * heightSpan;
      }
    }
    return null;
  }
}
