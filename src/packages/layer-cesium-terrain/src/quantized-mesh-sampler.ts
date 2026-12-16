import type { QuantizedMeshRaw } from './quantized-mesh-decoder.ts';
import { QM_COORD_RANGE } from './types.ts';

/** 空间索引横纵各分 32 格。一个量化单位不会越过最外侧格子的内边界。 */
const BIN_COUNT = 32;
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

/** 使用量化三角网的空间索引插值，保留内部真实缺洞。 */
export class QuantizedMeshSampler {
  private readonly bins: number[][] = Array.from({ length: BIN_COUNT * BIN_COUNT }, () => []);
  /** 索引和几何缓冲估计占用的字节数。 */
  readonly byteSize: number;
  private readonly raw: QuantizedMeshRaw;
  private readonly west: Edge | null;
  private readonly east: Edge | null;
  private readonly south: Edge | null;
  private readonly north: Edge | null;

  /**
   * 建立三角形查询索引，保留原始坐标和声明边，避免改变内部地貌。
   * @param raw 解码后的量化三角网
   * @example const sampler = new QuantizedMeshSampler(raw);
   * @stability internal
   */
  constructor(raw: QuantizedMeshRaw) {
    this.raw = raw;
    const { uArray: u, vArray: v, triangleIndices: indices } = raw;
    this.west = insetEdge(raw.westIndices, u, v, INSET);
    this.east = insetEdge(raw.eastIndices, u, v, UPPER_INSET);
    this.south = insetEdge(raw.southIndices, v, u, INSET);
    this.north = insetEdge(raw.northIndices, v, u, UPPER_INSET);

    // 记录覆盖三角形包围盒的格子，避免逐点遍历全部三角形。
    let count = 0;
    const bin = (q: number) => Math.max(0, Math.min(BIN_COUNT - 1, Math.floor(q / QM_COORD_RANGE * BIN_COUNT)));
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      const x0 = bin(Math.min(u[a], u[b], u[c])), x1 = bin(Math.max(u[a], u[b], u[c]));
      const y0 = bin(Math.min(v[a], v[b], v[c])), y1 = bin(Math.max(v[a], v[b], v[c]));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        this.bins[y * BIN_COUNT + x].push(i); count++;
      }
    }
    this.byteSize = u.byteLength * 3 + indices.byteLength + count * 8 + 32768;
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
    const x = Math.min(BIN_COUNT - 1, Math.floor(u * BIN_COUNT));
    const y = Math.min(BIN_COUNT - 1, Math.floor(v * BIN_COUNT));
    const candidates = this.bins[y * BIN_COUNT + x];
    const value = this.interpolate(candidates, px, py, null, null);
    if (value !== null) { return value; }

    // 只把越过声明边的轴投回该边，沿边位置不变。角点需同时命中两条声明边。
    const vertical = px < INSET ? this.west : px > UPPER_INSET ? this.east : null;
    const horizontal = py < INSET ? this.south : py > UPPER_INSET ? this.north : null;
    if (!vertical && !horizontal) { return null; }
    return this.interpolate(candidates, vertical ? this.raw.uArray[vertical[0]] : px,
      horizontal ? this.raw.vArray[horizontal[0]] : py, vertical, horizontal);
  }

  /**
   * 在候选三角形上做重心插值。补采样要求每个实际贡献高度的顶点都属于声明边。
   * @param candidates 当前格内的三角形索引偏移
   * @param px 量化横坐标
   * @param py 量化纵坐标
   * @param vertical 补采样时限制命中的西或东边索引
   * @param horizontal 补采样时限制命中的南或北边索引
   * @returns 三角形高度，米。点处没有有效面时返回 null
   * @example this.interpolate(candidates, 100, 200, null, null)
   */
  private interpolate(candidates: readonly number[], px: number, py: number,
    vertical: Edge | null, horizontal: Edge | null): number | null {
    const { uArray: xs, vArray: ys, hArray: heights, triangleIndices: indices, header } = this.raw;
    for (const i of candidates) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      const denominator = (ys[b] - ys[c]) * (xs[a] - xs[c]) + (xs[c] - xs[b]) * (ys[a] - ys[c]);
      if (Math.abs(denominator) < 1e-10) { continue; }
      const wa = ((ys[b] - ys[c]) * (px - xs[c]) + (xs[c] - xs[b]) * (py - ys[c])) / denominator;
      const wb = ((ys[c] - ys[a]) * (px - xs[c]) + (xs[a] - xs[c]) * (py - ys[c])) / denominator;
      const wc = 1 - wa - wb;
      if (wa >= -WEIGHT_EPSILON && wb >= -WEIGHT_EPSILON && wc >= -WEIGHT_EPSILON) {
        // 同一坐标上可能还有未声明的孤立顶点，不能跨过真实缺口外推它们的高度。
        if (vertical && ((wa > WEIGHT_EPSILON && !vertical.includes(a)) ||
            (wb > WEIGHT_EPSILON && !vertical.includes(b)) || (wc > WEIGHT_EPSILON && !vertical.includes(c)))) { continue; }
        if (horizontal && ((wa > WEIGHT_EPSILON && !horizontal.includes(a)) ||
            (wb > WEIGHT_EPSILON && !horizontal.includes(b)) || (wc > WEIGHT_EPSILON && !horizontal.includes(c)))) { continue; }
        return header.minimumHeight + (wa * heights[a] + wb * heights[b] + wc * heights[c]) / QM_COORD_RANGE * (header.maximumHeight - header.minimumHeight);
      }
    }
    return null;
  }
}
