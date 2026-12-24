import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';

/** Quantized-mesh 顶点坐标量化精度（14 bit，范围 [0, 32767]）。 */
export const QM_COORD_RANGE = 32767;
/** 空间索引横纵分格数（32×32 = 1024 格，单量化单位不跨最外侧格内边界）。 */
export const QM_BIN_COUNT = 32;
/** Cesium quantized-mesh 扩展 ID：八面体压缩法线。 */
export const QM_EXT_OCT_VERTEX_NORMALS = 1;
/** Cesium quantized-mesh 扩展 ID：水体遮罩。 */
export const QM_EXT_WATER_MASK = 2;
/** Cesium quantized-mesh 扩展 ID：JSON 元数据。 */
export const QM_EXT_METADATA = 4;

/** quantized-mesh 头部固定字节数（88 B）加 vertexCount（4 B）。 */
const MIN_BUFFER_BYTES = 92;
/** 防御恶意/损坏载荷的顶点数上限。 */
const MAX_VERTEX_COUNT = 5_000_000;
/** 估算索引对象固定结构开销（字节），用于 LRU 内存计费。 */
const SAMPLER_STRUCT_OVERHEAD_BYTES = 4096;

/** Cesium quantized-mesh 1.0 二进制瓦片 88 字节头部。 */
export interface QuantizedMeshHeader {
  /** 瓦片中心 ECEF X（米）。 */
  readonly centerX: number;
  /** 瓦片中心 ECEF Y（米）。 */
  readonly centerY: number;
  /** 瓦片中心 ECEF Z（米）。 */
  readonly centerZ: number;
  /** 瓦片最小椭球高程（米）。 */
  readonly minimumHeight: number;
  /** 瓦片最大椭球高程（米）。 */
  readonly maximumHeight: number;
  /** 包围球心 ECEF（米）。 */
  readonly boundingSphereCenter: readonly [number, number, number];
  /** 包围球半径（米）。 */
  readonly boundingSphereRadius: number;
  /** 地平线遮挡点（椭球归一化坐标）。 */
  readonly horizonOcclusionPoint: readonly [number, number, number];
}

/** 扁平 CSR 格式的 32×32 三角形空间索引，支持 Worker 零拷贝移交与无 GC 连续扫描。 */
export interface QuantizedMeshSpatialIndex {
  /** 长度 1025 的前缀偏移表：第 cell 格对应 `binTriangles[binOffsets[cell] .. binOffsets[cell + 1])`。 */
  readonly binOffsets: Uint32Array;
  /** 按格紧凑排列的三角形索引首偏移（3 的倍数，指向 `triangleIndices`）。 */
  readonly binTriangles: Uint32Array;
  /** 含顶点、索引与空间桶估算占用的总字节数，供 LRU 预算统计。 */
  readonly byteSize: number;
}

/** 解码后的 quantized-mesh 原始几何及可选预构建空间索引。 */
export interface QuantizedMeshRaw {
  /** 88 字节头部元数据。 */
  readonly header: QuantizedMeshHeader;
  /** 顶点数量。 */
  readonly vertexCount: number;
  /** 每顶点量化横坐标 u，范围 [0, 32767]。 */
  readonly uArray: Uint16Array;
  /** 每顶点量化纵坐标 v，范围 [0, 32767]。 */
  readonly vArray: Uint16Array;
  /** 每顶点量化高程 h，范围 [0, 32767]，线性映射至 [minimumHeight, maximumHeight]。 */
  readonly hArray: Uint16Array;
  /** 三角形顶点索引列表（长度 = triangleCount × 3）。 */
  readonly triangleIndices: Uint16Array | Uint32Array;
  /** 西边界顶点索引。 */
  readonly westIndices: Uint16Array | Uint32Array;
  /** 南边界顶点索引。 */
  readonly southIndices: Uint16Array | Uint32Array;
  /** 东边界顶点索引。 */
  readonly eastIndices: Uint16Array | Uint32Array;
  /** 北边界顶点索引。 */
  readonly northIndices: Uint16Array | Uint32Array;
  /** 可选八面体编码法线，每顶点 2 字节。 */
  readonly octNormals: Uint8Array | null;
  /** 可选水体遮罩原始字节。 */
  readonly waterMask: Uint8Array | null;
  /** 可选扩展元数据 JSON 字符串。 */
  readonly metadata: string | null;
  /** 可选 Worker 预构建的扁平空间索引，避免主线程重复建桶。 */
  readonly spatialIndex?: QuantizedMeshSpatialIndex;
}

/**
 * ZigZag 解码（对应 Cesium quantized-mesh 规范 `decodeZigZag`）。
 * @param value 16 位无符号编码值。
 * @returns 带符号增量整数。
 * @example zigzagDecode(3) // -2
 */
function zigzagDecode(value: number): number {
  return (value >> 1) ^ -(value & 1);
}

/**
 * 解码 High-Water-Mark 压缩的三角形索引流。
 * @param view 二进制视图。
 * @param byteOffset 起始字节偏移。
 * @param count 索引总数（triangleCount × 3）。
 * @param use32 顶点数超过 65536 时使用 32 位索引。
 * @param littleEndian 小端序标记。
 * @returns 解压后的连续索引数组。
 * @example decodeHighWaterMark(view, 128, 300, false, true)
 */
function decodeHighWaterMark(
  view: DataView,
  byteOffset: number,
  count: number,
  use32: boolean,
  littleEndian: boolean,
): Uint16Array | Uint32Array {
  const out: Uint16Array | Uint32Array = use32
    ? new Uint32Array(count)
    : new Uint16Array(count);
  let highest = 0;
  const step = use32 ? 4 : 2;
  for (let i = 0; i < count; i++) {
    const code = use32
      ? view.getUint32(byteOffset + i * step, littleEndian)
      : view.getUint16(byteOffset + i * step, littleEndian);
    const index = highest - code;
    out[i] = index;
    if (code === 0) {
      highest++;
    }
  }
  return out;
}

/**
 * 读取一条边缘的连续顶点索引列表。
 * @param view 二进制视图。
 * @param byteOffset 起始字节偏移。
 * @param count 边缘顶点数。
 * @param use32 是否为 32 位索引。
 * @param littleEndian 小端序标记。
 * @returns 边缘索引数组。
 * @example readIndices(view, 512, 33, false, true)
 */
function readIndices(
  view: DataView,
  byteOffset: number,
  count: number,
  use32: boolean,
  littleEndian: boolean,
): Uint16Array | Uint32Array {
  if (count === 0) {
    return use32 ? new Uint32Array(0) : new Uint16Array(0);
  }
  const out: Uint16Array | Uint32Array = use32
    ? new Uint32Array(count)
    : new Uint16Array(count);
  const step = use32 ? 4 : 2;
  for (let i = 0; i < count; i++) {
    out[i] = use32
      ? view.getUint32(byteOffset + i * step, littleEndian)
      : view.getUint16(byteOffset + i * step, littleEndian);
  }
  return out;
}

/**
 * 解码 Cesium quantized-mesh 1.0 二进制瓦片。
 * @param buffer 原始 `.terrain` 响应字节缓冲。
 * @returns 纯几何解码结果。
 * @example const raw = decodeQuantizedMesh(arrayBuffer)
 * @stability internal
 */
export function decodeQuantizedMesh(buffer: ArrayBuffer): QuantizedMeshRaw {
  if (!buffer || buffer.byteLength < MIN_BUFFER_BYTES) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      `[TERRAIN_DECODE_FAILED] quantized-mesh buffer too small: ${buffer?.byteLength ?? 0}`,
      { byteLength: buffer?.byteLength ?? 0 },
    );
  }

  const view = new DataView(buffer);
  let offset = 0;
  const littleEndian = true;

  // 解析固定 88 字节头部（ECEF 中心、高程极值、包围球及地平线遮挡点）。
  const centerX = view.getFloat64(offset, littleEndian); offset += 8;
  const centerY = view.getFloat64(offset, littleEndian); offset += 8;
  const centerZ = view.getFloat64(offset, littleEndian); offset += 8;
  const minimumHeight = view.getFloat32(offset, littleEndian); offset += 4;
  const maximumHeight = view.getFloat32(offset, littleEndian); offset += 4;
  const bsX = view.getFloat64(offset, littleEndian); offset += 8;
  const bsY = view.getFloat64(offset, littleEndian); offset += 8;
  const bsZ = view.getFloat64(offset, littleEndian); offset += 8;
  const bsR = view.getFloat64(offset, littleEndian); offset += 8;
  const hopX = view.getFloat64(offset, littleEndian); offset += 8;
  const hopY = view.getFloat64(offset, littleEndian); offset += 8;
  const hopZ = view.getFloat64(offset, littleEndian); offset += 8;

  const header: QuantizedMeshHeader = {
    centerX, centerY, centerZ,
    minimumHeight, maximumHeight,
    boundingSphereCenter: [bsX, bsY, bsZ],
    boundingSphereRadius: bsR,
    horizonOcclusionPoint: [hopX, hopY, hopZ],
  };

  // 解析 ZigZag 差分压缩的 (u, v, h) 顶点数组。
  const vertexCount = view.getUint32(offset, littleEndian); offset += 4;
  if (vertexCount === 0 || vertexCount > MAX_VERTEX_COUNT) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      `[TERRAIN_DECODE_FAILED] invalid vertexCount ${vertexCount}`,
      { vertexCount },
    );
  }
  const vertexBytes = vertexCount * 6;
  if (offset + vertexBytes > buffer.byteLength) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      `[TERRAIN_DECODE_FAILED] vertex data overflow (need ${vertexBytes} bytes)`,
      { vertexCount, byteLength: buffer.byteLength },
    );
  }

  const uArray = new Uint16Array(vertexCount);
  const vArray = new Uint16Array(vertexCount);
  const hArray = new Uint16Array(vertexCount);

  let u = 0, v = 0, h = 0;
  for (let i = 0; i < vertexCount; i++) {
    u = (u + zigzagDecode(view.getUint16(offset, littleEndian))) & QM_COORD_RANGE;
    uArray[i] = u;
    offset += 2;
  }
  for (let i = 0; i < vertexCount; i++) {
    v = (v + zigzagDecode(view.getUint16(offset, littleEndian))) & QM_COORD_RANGE;
    vArray[i] = v;
    offset += 2;
  }
  for (let i = 0; i < vertexCount; i++) {
    h = (h + zigzagDecode(view.getUint16(offset, littleEndian))) & QM_COORD_RANGE;
    hArray[i] = h;
    offset += 2;
  }

  // 索引段按 2 字节（<= 65536 顶点）或 4 字节对齐。
  const use32 = vertexCount > 65536;
  const bytesPerIndex = use32 ? 4 : 2;
  if (offset % bytesPerIndex !== 0) {
    offset += bytesPerIndex - (offset % bytesPerIndex);
  }
  if (offset + 4 > buffer.byteLength) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      '[TERRAIN_DECODE_FAILED] truncated triangleCount',
      { offset, byteLength: buffer.byteLength },
    );
  }

  const triangleCount = view.getUint32(offset, littleEndian); offset += 4;
  const indexBytes = triangleCount * 3 * bytesPerIndex;
  if (offset + indexBytes > buffer.byteLength) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      `[TERRAIN_DECODE_FAILED] triangle indices overflow (need ${indexBytes} bytes)`,
      { triangleCount, indexBytes, byteLength: buffer.byteLength },
    );
  }

  const triangleIndices = decodeHighWaterMark(
    view, offset, triangleCount * 3, use32, littleEndian,
  );
  offset += indexBytes;

  // 顺序读取四条边界的顶点索引（西、南、东、北）。
  const westCount = view.getUint32(offset, littleEndian); offset += 4;
  const westIndices = readIndices(view, offset, westCount, use32, littleEndian);
  offset += westCount * bytesPerIndex;

  const southCount = view.getUint32(offset, littleEndian); offset += 4;
  const southIndices = readIndices(view, offset, southCount, use32, littleEndian);
  offset += southCount * bytesPerIndex;

  const eastCount = view.getUint32(offset, littleEndian); offset += 4;
  const eastIndices = readIndices(view, offset, eastCount, use32, littleEndian);
  offset += eastCount * bytesPerIndex;

  const northCount = view.getUint32(offset, littleEndian); offset += 4;
  const northIndices = readIndices(view, offset, northCount, use32, littleEndian);
  offset += northCount * bytesPerIndex;

  // 解析尾部可选扩展块（法线、水体遮罩、元数据），损坏尾部安全停止。
  let octNormals: Uint8Array | null = null;
  let waterMask: Uint8Array | null = null;
  let metadata: string | null = null;

  while (offset + 5 <= buffer.byteLength) {
    const extId = view.getUint8(offset); offset += 1;
    const extLen = view.getUint32(offset, littleEndian); offset += 4;
    if (offset + extLen > buffer.byteLength) {
      break;
    }
    const slice = new Uint8Array(buffer, offset, extLen);

    if (extId === QM_EXT_OCT_VERTEX_NORMALS && extLen === vertexCount * 2) {
      octNormals = new Uint8Array(slice);
    } else if (extId === QM_EXT_WATER_MASK) {
      waterMask = new Uint8Array(slice);
    } else if (extId === QM_EXT_METADATA && extLen >= 4) {
      const jlen = view.getUint32(offset, littleEndian);
      if (jlen + 4 <= extLen) {
        const jbytes = new Uint8Array(buffer, offset + 4, jlen);
        metadata = new TextDecoder('utf-8').decode(jbytes);
      }
    }
    offset += extLen;
  }

  return {
    header,
    vertexCount,
    uArray, vArray, hArray,
    triangleIndices,
    westIndices, southIndices, eastIndices, northIndices,
    octNormals,
    waterMask,
    metadata,
  };
}

/**
 * 用两趟计数 + 前缀和构建扁平 CSR 空间索引，彻底消除每瓦片 1024 个 JS 数组的分配开销。
 * @param raw 已解码的 quantized-mesh 几何数据。
 * @returns 可零拷贝跨线程传输的扁平空间索引。
 * @example const index = buildQuantizedMeshSpatialIndex(raw)
 * @stability internal
 */
export function buildQuantizedMeshSpatialIndex(raw: QuantizedMeshRaw): QuantizedMeshSpatialIndex {
  const { uArray: u, vArray: v, triangleIndices: indices } = raw;
  const cells = QM_BIN_COUNT * QM_BIN_COUNT;
  const binOffsets = new Uint32Array(cells + 1);
  const scale = QM_BIN_COUNT / QM_COORD_RANGE;
  const maxBin = QM_BIN_COUNT - 1;

  // 第一趟：统计每个空间格覆盖的三角形数量，直接暂存在 binOffsets[cell + 1]。
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const ua = u[a], ub = u[b], uc = u[c];
    const va = v[a], vb = v[b], vc = v[c];
    const minU = ua < ub ? (ua < uc ? ua : uc) : (ub < uc ? ub : uc);
    const maxU = ua > ub ? (ua > uc ? ua : uc) : (ub > uc ? ub : uc);
    const minV = va < vb ? (va < vc ? va : vc) : (vb < vc ? vb : vc);
    const maxV = va > vb ? (va > vc ? va : vc) : (vb > vc ? vb : vc);
    let x0 = (minU * scale) | 0; if (x0 < 0) x0 = 0; else if (x0 > maxBin) x0 = maxBin;
    let x1 = (maxU * scale) | 0; if (x1 < 0) x1 = 0; else if (x1 > maxBin) x1 = maxBin;
    let y0 = (minV * scale) | 0; if (y0 < 0) y0 = 0; else if (y0 > maxBin) y0 = maxBin;
    let y1 = (maxV * scale) | 0; if (y1 < 0) y1 = 0; else if (y1 > maxBin) y1 = maxBin;
    for (let y = y0; y <= y1; y++) {
      const rowOffset = y * QM_BIN_COUNT + 1;
      for (let x = x0; x <= x1; x++) {
        binOffsets[rowOffset + x]++;
      }
    }
  }

  // 计算前缀和并复制写入游标，保证所有格子的三角形索引紧密排在单块 Uint32Array 中。
  for (let cell = 1; cell <= cells; cell++) {
    binOffsets[cell] += binOffsets[cell - 1];
  }
  const totalEntries = binOffsets[cells];
  const binTriangles = new Uint32Array(totalEntries);
  const cursor = binOffsets.slice(0, cells);

  // 第二趟：按游标将三角形首偏移写入扁平数组。
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const ua = u[a], ub = u[b], uc = u[c];
    const va = v[a], vb = v[b], vc = v[c];
    const minU = ua < ub ? (ua < uc ? ua : uc) : (ub < uc ? ub : uc);
    const maxU = ua > ub ? (ua > uc ? ua : uc) : (ub > uc ? ub : uc);
    const minV = va < vb ? (va < vc ? va : vc) : (vb < vc ? vb : vc);
    const maxV = va > vb ? (va > vc ? va : vc) : (vb > vc ? vb : vc);
    let x0 = (minU * scale) | 0; if (x0 < 0) x0 = 0; else if (x0 > maxBin) x0 = maxBin;
    let x1 = (maxU * scale) | 0; if (x1 < 0) x1 = 0; else if (x1 > maxBin) x1 = maxBin;
    let y0 = (minV * scale) | 0; if (y0 < 0) y0 = 0; else if (y0 > maxBin) y0 = maxBin;
    let y1 = (maxV * scale) | 0; if (y1 < 0) y1 = 0; else if (y1 > maxBin) y1 = maxBin;
    for (let y = y0; y <= y1; y++) {
      const rowBase = y * QM_BIN_COUNT;
      for (let x = x0; x <= x1; x++) {
        const cell = rowBase + x;
        binTriangles[cursor[cell]++] = i;
      }
    }
  }

  const byteSize =
    u.byteLength * 3 +
    indices.byteLength +
    binOffsets.byteLength +
    binTriangles.byteLength +
    SAMPLER_STRUCT_OVERHEAD_BYTES;
  return { binOffsets, binTriangles, byteSize };
}

/**
 * 一次性在 Worker 线程内完成 quantized-mesh 二进制解码与扁平空间索引构建。
 * @param buffer 原始 `.terrain` 二进制缓冲。
 * @returns 带 `spatialIndex` 的完整解码结果。
 * @example const raw = decodeQuantizedMeshWithIndex(arrayBuffer)
 * @stability internal
 */
export function decodeQuantizedMeshWithIndex(buffer: ArrayBuffer): QuantizedMeshRaw {
  const raw = decodeQuantizedMesh(buffer);
  const spatialIndex = buildQuantizedMeshSpatialIndex(raw);
  return { ...raw, spatialIndex };
}

/**
 * 收集解码结果中全部独立的 TypedArray 底层 ArrayBuffer，用于 Worker 零拷贝移交。
 * @param raw 带可选空间索引的解码结果。
 * @returns 去重后的 Transferable 列表。
 * @example const transferables = collectQuantizedMeshTransferables(raw)
 * @stability internal
 */
export function collectQuantizedMeshTransferables(raw: QuantizedMeshRaw): Transferable[] {
  const buffers = new Set<ArrayBuffer>();
  const add = (view: ArrayBufferView | null | undefined): void => {
    if (view && view.buffer instanceof ArrayBuffer && view.byteLength > 0) {
      buffers.add(view.buffer);
    }
  };
  add(raw.uArray);
  add(raw.vArray);
  add(raw.hArray);
  add(raw.triangleIndices);
  add(raw.westIndices);
  add(raw.southIndices);
  add(raw.eastIndices);
  add(raw.northIndices);
  add(raw.octNormals);
  add(raw.waterMask);
  add(raw.spatialIndex?.binOffsets);
  add(raw.spatialIndex?.binTriangles);
  return [...buffers];
}

/**
 * 将 Oct-编码 uint8x2 解码为单位法向量 vec3 并写入输出数组。
 * @param x 八面体 X 分量，[0, 255]。
 * @param y 八面体 Y 分量，[0, 255]。
 * @param outXYZ 输出 Float32Array。
 * @param outOffset 写入起始偏移。
 * @example octDecodeNormal(128, 128, normals, 0)
 * @stability internal
 */
export function octDecodeNormal(x: number, y: number, outXYZ: Float32Array, outOffset: number): void {
  let fx = (x / 255) * 2 - 1;
  let fy = (y / 255) * 2 - 1;
  let fz = 1 - (Math.abs(fx) + Math.abs(fy));
  if (fz < 0) {
    const oldX = fx;
    fx = (1 - Math.abs(fy)) * Math.sign(oldX || 1);
    fy = (1 - Math.abs(oldX)) * Math.sign(fy || 1);
  }
  const len = Math.hypot(fx, fy, fz);
  outXYZ[outOffset + 0] = fx / len;
  outXYZ[outOffset + 1] = fy / len;
  outXYZ[outOffset + 2] = fz / len;
}
