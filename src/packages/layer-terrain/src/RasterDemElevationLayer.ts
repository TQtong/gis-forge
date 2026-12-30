// ============================================================
// layer-terrain/RasterDemElevationLayer.ts — 栅格 RGB DEM 高程图层（L4）
// 原生支持 Terrarium 与 Mapbox Terrain-RGB PNG 瓦片解码，零 Canvas 2D、零外部依赖。
// 作为 TerrainSurfaceSource 向 UnifiedRaster / UnifiedTerrain 统一地表提供实时高程采样。
// ============================================================

import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { DEFAULT_TERRAIN_ELEVATION_RANGE } from '../../core/src/geo/terrain-elevation-range.ts';
import { EARTH_CIRCUMFERENCE, MAX_LATITUDE } from '../../core/src/geo/mercator.ts';
import { computePerspectiveTileCover, wrapTileColumn } from '../../core/src/geo/perspective-tile-cover.ts';
import { createTileSource, tileUrl, type TileSource } from '../../core/src/geo/tile-source.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';
import type { TileCoord } from '../../core/src/types/tile.ts';
import type { CameraState } from '../../core/src/types/viewport.ts';
import type { Layer } from '../../scene/src/scene-graph.ts';
import type { LayerContext } from '../../scene/src/layer-manager.ts';
import type { TerrainSurfaceSource } from '../../scene/src/terrain-surface.ts';
import type { UnifiedStyle } from '../../scene/src/unified-draw.ts';
import { unifiedCover } from '../../scene/src/unified-planar-cover.ts';
import type { UnifiedView } from '../../view-morph/src/index.ts';

// ===================== 常量定义（消除魔法数字）=====================

/** PNG 文件固定 8 字节魔数头。 */
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
/** 单个合法 PNG 至少包含 8B 签名 + 25B IHDR 块。 */
const MIN_PNG_BYTES = 33;
/** 防御恶意或损坏瓦片：单张 DEM 瓦片边长上限（像素）。 */
const MAX_DEM_PNG_DIMENSION = 4096;
/** 默认并发 DEM 瓦片请求上限，匹配 HTTP/2 多路复用。 */
const DEFAULT_MAX_CONCURRENT_REQUESTS = 12;
/** 单源 DEM 缓存的最大瓦片数量，与环形变更缓冲深度一致。 */
const DEM_CACHE_LIMIT = 512;
/** 单源 DEM 缓存的 CPU 内存预算上限（128 MiB）。 */
const DEM_CACHE_MAX_BYTES = 128 * 1024 * 1024;
/** 每次环形变更记录占用的 Float64 槽位数：[west, north, east, south]。 */
const CHANGE_BOUNDS_STRIDE = 4;
/** 细节到达前保留两级祖先作为粗预览，单块最多覆盖 4×4 个叶块。 */
const PREVIEW_LEVELS = 2;
/** 仅在细级瓦片外侧 1/8 带宽内向粗邻边平滑过渡，避免异级接缝台阶。 */
const DEM_BLEND_SPAN = 1 / 8;
/** 单帧视口覆盖的 DEM 瓦片预算上限，防止高俯仰角下过度细分。 */
const DEM_COVER_BUDGET = 48;
/** 网络失败初始指数退避时长（毫秒）。 */
const RETRY_BASE_MS = 1000;
/** 指数退避上限（毫秒），遵循全局 30 秒退避基线。 */
const RETRY_CAP_MS = 30000;
/** 退避抖动比例（±20%），错开并发重试峰值。 */
const RETRY_JITTER = 0.2;
/** 数字键 `y * (2^z) + x` 保持精确安全整数的最大墨卡托层级（2^26 * 2^26 = 2^52 < 2^53）。 */
const MAX_NUMERIC_MERCATOR_ZOOM = 26;
/** 度转弧度常量。 */
const DEG_TO_RAD = Math.PI / 180;
/** 默认最大屏幕空间误差（CSS 像素）。 */
const DEFAULT_MAX_SSE = 4;
/** Terrarium 编码零海拔偏移量（米）。 */
const TERRARIUM_OFFSET_M = 32768;
/** Mapbox Terrain-RGB 编码零海拔偏移量（米）。 */
const MAPBOX_OFFSET_M = -10000;
/** Mapbox Terrain-RGB 编码分辨率步长（米）。 */
const MAPBOX_SCALE_M = 0.1;
/** 合法 PNG 颜色类型集合：0=灰度、2=RGB、4=灰度+Alpha、6=RGBA。 */
const SUPPORTED_PNG_COLOR_TYPES = new Set([0, 2, 4, 6]);
/** 默认光照方向（指向光源的单位近似向量）。 */
const DEFAULT_LIGHT_DIRECTION: readonly [number, number, number] = [-0.5, -0.7, 1];
/** 占位太阳方向缓冲（unifiedCover 调度不读取太阳向量，复用避免每帧分配）。 */
const NEUTRAL_SUN_DIR = new Float32Array([0.6, 0.78, 0.2]);

// ===================== 公共类型契约 =====================

/**
 * 栅格 RGB DEM 高程编码方案。
 * - `'terrarium'`: Mapzen / AWS Terrarium 编码 `(R * 256 + G + B / 256) - 32768`
 * - `'mapbox'`: Mapbox Terrain-RGB 编码 `-10000 + (R * 65536 + G * 256 + B) * 0.1`
 */
export type RasterDemEncoding = 'terrarium' | 'mapbox';

/**
 * 纯 TypeScript PNG 解码结果（无 Canvas 2D 依赖）。
 */
export interface DecodedDemPng {
  /** 图像宽度（像素，> 0）。 */
  readonly width: number;
  /** 图像高度（像素，> 0）。 */
  readonly height: number;
  /** 紧凑排列的 RGBA 8-bit 像素字节数组（长度 = `width * height * 4`）。 */
  readonly pixels: Uint8Array;
}

/**
 * 单个解码完成的高程瓦片网格（不可变，可安全共享于捕获快照）。
 */
export interface RasterDemTileGrid {
  /** 栅格列数（像素宽度，通常 256 或 512）。 */
  readonly width: number;
  /** 栅格行数（像素高度，通常 256 或 512）。 */
  readonly height: number;
  /** 行优先米制高程网格（自北向南、自西向东），长度 = `width * height`。 */
  readonly heights: Float32Array;
  /** 当前瓦片最小有效海拔（米）。 */
  readonly minHeight: number;
  /** 当前瓦片最大有效海拔（米）。 */
  readonly maxHeight: number;
  /** 高程数组占用字节数，用于内存预算统计。 */
  readonly byteSize: number;
}

/**
 * 栅格 DEM 高程图层构造选项。
 */
export interface RasterDemElevationLayerOptions {
  /** 图层唯一 ID。 */
  readonly id: string;
  /** 关联数据源 ID。 */
  readonly source: string;
  /** Web Mercator XYZ/TMS PNG 瓦片 URL 模板（需包含 `{z}`、`{x}` 与 `{y}` 或 `{-y}`）。 */
  readonly url: string;
  /** RGB 高程解码方案，默认 `'mapbox'`（与 StyleSpec 约定一致）。 */
  readonly encoding?: RasterDemEncoding;
  /** 是否使用 TMS 南起行号翻转，默认 `false`。 */
  readonly tmsFlipY?: boolean;
  /** 最小有效缩放级别（整数，≥ 0），默认 `0`。 */
  readonly minZoom?: number;
  /** 最大有效缩放级别（整数，≥ minZoom），默认 `15`。 */
  readonly maxZoom?: number;
  /** 地形垂直夸张系数（≥ 0），默认 `1.5`。 */
  readonly exaggeration?: number;
  /** 地形不透明度（[0, 1]），为 0 时停用地形源，默认 `1`。 */
  readonly opacity?: number;
  /** 山体阴影环境光强度（[0, 1]），默认 `0.3`。 */
  readonly ambient?: number;
  /** 屏幕空间误差阈值（CSS 像素，> 0），默认 `4`。 */
  readonly maxScreenSpaceError?: number;
  /** 平行光照方向向量 `[x, y, z]`，默认 `[-0.5, -0.7, 1]`。 */
  readonly lightDirection?: readonly [number, number, number];
  /** 并发瓦片请求上限（≥ 1），默认 `12`。 */
  readonly maxConcurrentRequests?: number;
  /** 初始 paint 属性表。 */
  readonly paint?: Record<string, unknown>;
  /** 初始 layout 属性表。 */
  readonly layout?: Record<string, unknown>;
  /** 可选自定义 fetch 实现（用于测试注入或代理适配），默认使用全局 `fetch`。 */
  readonly fetchImpl?: typeof fetch;
}

/**
 * 栅格 DEM 高程图层契约：实现统一 `Layer`、`TerrainSurfaceSource` 及元数据就绪标记。
 */
export type RasterDemElevationLayer = Layer &
  TerrainSurfaceSource & {
    /** 栅格 DEM 模板无需远程元数据握手，构造完成后恒为 `true`。 */
    readonly isMetadataReady: boolean;
    /** 当前生效的 RGB 编码方案。 */
    readonly encoding: RasterDemEncoding;
    /** 当前生效的瓦片 URL 模板。 */
    readonly urlTemplate: string;
  };

// ===================== 纯 TS PNG 解码（零 Canvas 2D）=====================

/**
 * 合并多个 PNG IDAT 切片为连续压缩字节流。
 *
 * @param parts - 按 chunk 顺序收集的 IDAT 字节切片列表
 * @returns 合并后的连续 Uint8Array
 * @example concatenateBytes([chunkA, chunkB])
 */
function concatenateBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    total += parts[i]!.length;
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/**
 * PNG Filter Type 4（Paeth）预测器，遵循 RFC 2083 第 6.6 节规范。
 *
 * @param a - 左侧重建字节
 * @param b - 上方重建字节
 * @param c - 左上方重建字节
 * @returns 距离 `a + b - c` 最近的预测字节
 * @example paethPredictor(120, 130, 125)
 */
function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  return pb <= pc ? b : c;
}

/**
 * 纯 TypeScript 解码 8-bit PNG 字节流为紧凑 RGBA 像素数组。
 * 严格禁用 Canvas 2D，通过标准 Web Streams `DecompressionStream('deflate')` 解压 IDAT，
 * 并完整支持颜色类型 0/2/4/6 与 5 种 PNG 扫描线滤波器。
 *
 * @param bytes - 原始 PNG 文件字节数组
 * @param signal - 可选取消信号，按扫描行响应中止
 * @returns 宽高与 RGBA 像素字节数组
 * @throws {GeoForgeError} 当 PNG 签名、chunk 边界、色深、交错方式或解压结果不合法时抛出 `DATA_TILE_DECODE`
 * @example
 * const png = await decodeDemPngRgba(new Uint8Array(buffer));
 * @stability experimental
 */
export async function decodeDemPngRgba(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<DecodedDemPng> {
  // 校验输入类型与最小长度，防止越界读取 DataView
  if (!(bytes instanceof Uint8Array) || bytes.length < MIN_PNG_BYTES) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'DEM PNG payload is empty or shorter than a valid PNG header.',
      { byteLength: bytes?.length ?? 0 },
    );
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new GeoForgeError(
        GeoForgeErrorCode.TILE_DECODE_FAILED,
        'DEM tile payload does not match the PNG signature.',
        { byteIndex: i },
      );
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  let hasIhdr = false;
  const idatParts: Uint8Array[] = [];

  // 顺序扫描 PNG chunks：提取 IHDR 与所有 IDAT，遇 IEND 终止
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > bytes.length) {
      throw new GeoForgeError(
        GeoForgeErrorCode.TILE_DECODE_FAILED,
        'DEM PNG chunk extends beyond input buffer.',
        { type, offset, length, byteLength: bytes.length },
      );
    }
    if (type === 'IHDR') {
      if (length !== 13) {
        throw new GeoForgeError(
          GeoForgeErrorCode.TILE_DECODE_FAILED,
          'DEM PNG IHDR chunk length must be 13 bytes.',
          { length },
        );
      }
      width = view.getUint32(start);
      height = view.getUint32(start + 4);
      bitDepth = bytes[start + 8]!;
      colorType = bytes[start + 9]!;
      interlace = bytes[start + 12]!;
      hasIhdr = true;
    } else if (type === 'IDAT') {
      idatParts.push(bytes.subarray(start, end));
    } else if (type === 'IEND') {
      break;
    }
    offset = end + 4;
  }

  // 校验尺寸、位深、颜色类型与非交错约束（DEM 瓦片均为非交错 8-bit 图像）
  if (
    !hasIhdr ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_DEM_PNG_DIMENSION ||
    height > MAX_DEM_PNG_DIMENSION ||
    bitDepth !== 8 ||
    interlace !== 0 ||
    !SUPPORTED_PNG_COLOR_TYPES.has(colorType) ||
    idatParts.length === 0
  ) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'DEM PNG uses unsupported dimensions, bit depth, color type, or interlace mode.',
      { width, height, bitDepth, colorType, interlace, idatCount: idatParts.length },
    );
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const rowBytes = width * channels;
  const compressed = concatenateBytes(idatParts);

  // 通过标准 Web Streams deflate 解压 zlib 封装的 IDAT 数据，无需外部解压库
  let inflated: Uint8Array;
  try {
    const copy = compressed.buffer.slice(
      compressed.byteOffset,
      compressed.byteOffset + compressed.byteLength,
    ) as ArrayBuffer;
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate'));
    inflated = new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'DEM PNG zlib decompression failed.',
      { width, height, compressedBytes: compressed.length },
      error instanceof Error ? error : undefined,
    );
  }

  const expectedLength = height * (rowBytes + 1);
  if (inflated.length !== expectedLength) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'DEM PNG inflated scanline byte length does not match IHDR dimensions.',
      { expectedLength, actualLength: inflated.length, width, height, channels },
    );
  }

  // 逐行反向还原 PNG 滤波器（0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth）
  const raw = new Uint8Array(height * rowBytes);
  const previous = new Uint8Array(rowBytes);
  let cursor = 0;

  for (let y = 0; y < height; y++) {
    if (signal?.aborted) {
      throw new DOMException('DEM PNG decode aborted', 'AbortError');
    }
    const filter = inflated[cursor++]!;
    if (filter > 4) {
      throw new GeoForgeError(
        GeoForgeErrorCode.TILE_DECODE_FAILED,
        'DEM PNG contains an unrecognized scanline filter type.',
        { filter, row: y },
      );
    }
    const row = raw.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0; x < rowBytes; x++) {
      const value = inflated[cursor++]!;
      const left = x >= channels ? row[x - channels]! : 0;
      const up = previous[x]!;
      const upLeft = x >= channels ? previous[x - channels]! : 0;
      if (filter === 0) {
        row[x] = value;
      } else if (filter === 1) {
        row[x] = (value + left) & 255;
      } else if (filter === 2) {
        row[x] = (value + up) & 255;
      } else if (filter === 3) {
        row[x] = (value + ((left + up) >>> 1)) & 255;
      } else {
        row[x] = (value + paethPredictor(left, up, upLeft)) & 255;
      }
    }
    previous.set(row);
  }

  // 归一化为 4 字节 RGBA 输出，便于 Terrarium / Mapbox 统一按步长 4 读取 RGB
  if (colorType === 6) {
    return { width, height, pixels: raw };
  }
  const pixelCount = width * height;
  const rgba = new Uint8Array(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const src = i * channels;
    const dst = i * 4;
    if (colorType === 2) {
      rgba[dst] = raw[src]!;
      rgba[dst + 1] = raw[src + 1]!;
      rgba[dst + 2] = raw[src + 2]!;
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      const gray = raw[src]!;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = raw[src + 1]!;
    } else {
      const gray = raw[src]!;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = 255;
    }
  }
  return { width, height, pixels: rgba };
}

/**
 * 将 RGBA 像素数组按 Terrarium 或 Mapbox Terrain-RGB 公式解码为米制 Float32 高程网格。
 *
 * @param pixels - 紧凑排列的 RGBA 像素数组（长度至少为 `width * height * 4`）
 * @param width - 网格宽度（像素，> 0）
 * @param height - 网格高度（像素，> 0）
 * @param encoding - RGB 编码方案（`'terrarium'` 或 `'mapbox'`）
 * @returns 包含 Float32 高程数组及极值统计的不可变瓦片网格
 * @throws {GeoForgeError} 当尺寸非法、像素缓冲不足或编码不支持时抛出 `DATA_TILE_DECODE`
 * @example
 * const grid = decodeRgbElevationPixels(png.pixels, png.width, png.height, 'terrarium');
 * @stability experimental
 */
export function decodeRgbElevationPixels(
  pixels: Uint8Array,
  width: number,
  height: number,
  encoding: RasterDemEncoding,
): RasterDemTileGrid {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_DEM_PNG_DIMENSION ||
    height > MAX_DEM_PNG_DIMENSION
  ) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'DEM pixel grid dimensions must be positive integers within hardware limits.',
      { width, height },
    );
  }
  const pixelCount = width * height;
  if (!(pixels instanceof Uint8Array) || pixels.length < pixelCount * 4) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'DEM RGBA buffer is shorter than width * height * 4.',
      { width, height, byteLength: pixels?.length ?? 0 },
    );
  }
  if (encoding !== 'terrarium' && encoding !== 'mapbox') {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'Unsupported raster-dem encoding.',
      { encoding },
    );
  }

  const heights = new Float32Array(pixelCount);
  let minHeight = Infinity;
  let maxHeight = -Infinity;

  // 按所选编码展开热循环，避免每个像素重复判断字符串分支
  if (encoding === 'terrarium') {
    for (let i = 0; i < pixelCount; i++) {
      const p = i * 4;
      const elevation =
        pixels[p]! * 256 + pixels[p + 1]! + pixels[p + 2]! / 256 - TERRARIUM_OFFSET_M;
      heights[i] = elevation;
      if (elevation < minHeight) minHeight = elevation;
      if (elevation > maxHeight) maxHeight = elevation;
    }
  } else {
    for (let i = 0; i < pixelCount; i++) {
      const p = i * 4;
      const elevation =
        MAPBOX_OFFSET_M + (pixels[p]! * 65536 + pixels[p + 1]! * 256 + pixels[p + 2]!) * MAPBOX_SCALE_M;
      heights[i] = elevation;
      if (elevation < minHeight) minHeight = elevation;
      if (elevation > maxHeight) maxHeight = elevation;
    }
  }

  if (!Number.isFinite(minHeight) || !Number.isFinite(maxHeight)) {
    minHeight = 0;
    maxHeight = 0;
  }

  return {
    width,
    height,
    heights,
    minHeight,
    maxHeight,
    byteSize: heights.byteLength,
  };
}

// ===================== 墨卡托变更追踪与采样索引 =====================

/**
 * 墨卡托 XYZ 地形源专用的环形变更记录。
 * 用于 `UnifiedTerrain` 精确判定哪些渲染瓦片需要因新到达或淘汰的 DEM 块重采样。
 */
class MercatorCoverageChanges {
  private readonly bounds = new Float64Array(CHANGE_BOUNDS_STRIDE * DEM_CACHE_LIMIT);
  private global = 0;
  private version = 0;

  /** 最新单调递增版本号。 */
  get revision(): number {
    return this.version;
  }

  /**
   * 标记所有历史版本失效（用于参数变化、可见性切换或图层卸载）。
   */
  invalidateAll(): void {
    this.global = ++this.version;
  }

  /**
   * 记录单个墨卡托 XYZ DEM 瓦片的归一化影响范围（包含异级接缝混合带宽）。
   *
   * @param z - 墨卡托缩放级别
   * @param x - 规范化列号
   * @param y - 北起行号
   * @param margin - 过渡带宽占瓦片边长的比例
   */
  record(z: number, x: number, y: number, margin: number): void {
    const n = 2 ** z;
    const i = (++this.version % DEM_CACHE_LIMIT) * CHANGE_BOUNDS_STRIDE;
    this.bounds[i] = (x - margin) / n;
    this.bounds[i + 1] = Math.max(0, (y - margin) / n);
    this.bounds[i + 2] = (x + 1 + margin) / n;
    this.bounds[i + 3] = Math.min(1, (y + 1 + margin) / n);
  }

  /**
   * 判断自 `revision` 之后是否有 DEM 覆盖变更与目标渲染瓦片相交。
   *
   * @param tile - 目标渲染墨卡托 XYZ 瓦片
   * @param revision - 渲染瓦片已同步的数据版本
   * @returns 有变更相交或无法证明无变化时返回 `true`
   */
  affects(tile: TileCoord, revision: number): boolean {
    if (
      !Number.isSafeInteger(revision) ||
      revision < this.global ||
      revision > this.version ||
      this.version - revision > DEM_CACHE_LIMIT
    ) {
      return true;
    }
    const n = 2 ** tile.z;
    const west = wrapTileColumn(tile.x, n) / n;
    const east = west + 1 / n;
    const north = tile.y / n;
    const south = (tile.y + 1) / n;
    for (let v = this.version; v > revision; v--) {
      const i = (v % DEM_CACHE_LIMIT) * CHANGE_BOUNDS_STRIDE;
      if (north > this.bounds[i + 3]! || south < this.bounds[i + 1]!) {
        continue;
      }
      const left = this.bounds[i]!;
      const right = this.bounds[i + 2]!;
      // 同步检查跨日期线 ±1 世界周期副本的相交情况
      if (
        (west <= right && east >= left) ||
        (west - 1 <= right && east - 1 >= left) ||
        (west + 1 <= right && east + 1 >= left)
      ) {
        return true;
      }
    }
    return false;
  }
}

/** 按层级分桶的数字键 DEM 网格索引，保障高频采样零字符串分配。 */
interface DemTileIndex {
  /** 字符串键缓存引用，用于极端层级回退。 */
  readonly byKey: ReadonlyMap<string, RasterDemTileGrid>;
  /** 按墨卡托缩放级别分桶的数字键索引（`key = y * (2^z) + x`）。 */
  readonly byZoom: ReadonlyMap<number, ReadonlyMap<number, RasterDemTileGrid>>;
  /** 当前缓存中已加载的最细级别，空缓存为 `-1`。 */
  readonly maxLoadedZoom: number;
  /** 当前缓存中已加载的最粗级别，空缓存为 `Infinity`。 */
  readonly minLoadedZoom: number;
}

/**
 * 零字符串分配按 `(z, x, y)` 查找已解码的 DEM 高程网格。
 *
 * @param index - 层级分桶索引
 * @param z - 墨卡托层级
 * @param x - 规范化列号
 * @param y - 北起行号
 * @returns 命中的高程网格，不存在时返回 `undefined`
 */
function getIndexedGrid(
  index: DemTileIndex,
  z: number,
  x: number,
  y: number,
): RasterDemTileGrid | undefined {
  if (z <= MAX_NUMERIC_MERCATOR_ZOOM) {
    const level = index.byZoom.get(z);
    if (!level || level.size === 0) {
      return undefined;
    }
    return level.get(y * 2 ** z + x);
  }
  return index.byKey.get(`${z}/${x}/${y}`);
}

/**
 * 对单个 DEM 瓦片网格执行双线性插值高程采样。
 *
 * @param grid - 已解码的瓦片高程网格
 * @param u - 瓦片内水平归一化坐标 `[0, 1]`（自西向东）
 * @param v - 瓦片内垂直归一化坐标 `[0, 1]`（自北向南）
 * @returns 未夸张的米制高程
 */
function sampleGridBilinear(grid: RasterDemTileGrid, u: number, v: number): number {
  const { width, height, heights } = grid;
  const clampedU = Math.max(0, Math.min(1, u));
  const clampedV = Math.max(0, Math.min(1, v));
  const px = clampedU * (width - 1);
  const py = clampedV * (height - 1);
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = px - x0;
  const ty = py - y0;
  const row0 = y0 * width;
  const row1 = y1 * width;
  const top = heights[row0 + x0]! * (1 - tx) + heights[row0 + x1]! * tx;
  const bottom = heights[row1 + x0]! * (1 - tx) + heights[row1 + x1]! * tx;
  return top * (1 - ty) + bottom * ty;
}

/**
 * 邻块缺失同级 DEM 时，沿其最近可用祖先的共边采样高度以消除 LOD 裂缝。
 *
 * @param index - 已加载 DEM 网格索引
 * @param z - 当前细块层级
 * @param x - 相邻瓦片连续列号
 * @param y - 相邻瓦片北起行号
 * @param u - 共边在相邻瓦片中的归一化横坐标 `[0, 1]`
 * @param v - 共边在相邻瓦片中的归一化纵坐标 `[0, 1]`
 * @param minZoom - 数据源最小层级
 * @returns 邻边粗级高程；同级已存在或无可用祖先时返回 `null`
 */
function neighbourDemHeight(
  index: DemTileIndex,
  z: number,
  x: number,
  y: number,
  u: number,
  v: number,
  minZoom: number,
): number | null {
  const n = 2 ** z;
  if (y < 0 || y >= n) {
    return null;
  }
  x = wrapTileColumn(x, n);
  if (getIndexedGrid(index, z, x, y) !== undefined) {
    return null;
  }
  // 向上溯源至最近可用祖先，同时将共边局部 UV 折叠进对应象限
  while (z > minZoom) {
    u = ((x & 1) + u) * 0.5;
    v = ((y & 1) + v) * 0.5;
    x = Math.floor(x / 2);
    y = Math.floor(y / 2);
    z--;
    const ancestor = getIndexedGrid(index, z, x, y);
    if (ancestor !== undefined) {
      return sampleGridBilinear(ancestor, u, v);
    }
  }
  return null;
}

/**
 * 计算异级接缝带的 Smoothstep 混合权重。
 *
 * @param distance - 距瓦片边界的归一化距离
 * @returns 边界处为 1（完全对齐粗边），超出 `DEM_BLEND_SPAN` 为 0
 */
function edgeBlendWeight(distance: number): number {
  const t = Math.max(0, 1 - distance / DEM_BLEND_SPAN);
  return t * t * (3 - 2 * t);
}

/**
 * 对细级瓦片外侧 1/8 区域执行异级邻边平滑过渡，防止不同 LOD 间出现垂直裂墙。
 *
 * @param index - 已加载 DEM 网格索引
 * @param z - 当前层级
 * @param x - 当前规范化列号
 * @param y - 当前北起行号
 * @param u - 块内水平归一化位置
 * @param v - 块内垂直归一化位置
 * @param minZoom - 数据源最小层级
 * @param height - 当前块原始双线性采样高度（米）
 * @returns 用于地表网格渲染的米制高程
 */
function surfaceDemHeight(
  index: DemTileIndex,
  z: number,
  x: number,
  y: number,
  u: number,
  v: number,
  minZoom: number,
  height: number,
): number {
  const dx = Math.min(u, 1 - u);
  const dy = Math.min(v, 1 - v);
  if (z <= minZoom || Math.min(dx, dy) >= DEM_BLEND_SPAN) {
    return height;
  }
  const horizontal =
    dx < DEM_BLEND_SPAN
      ? neighbourDemHeight(index, z, x + (u < 0.5 ? -1 : 1), y, u < 0.5 ? 1 : 0, v, minZoom)
      : null;
  const vertical =
    dy < DEM_BLEND_SPAN
      ? neighbourDemHeight(index, z, x, y + (v < 0.5 ? -1 : 1), u, v < 0.5 ? 1 : 0, minZoom)
      : null;
  if (horizontal === null && vertical === null) {
    return height;
  }
  const a = horizontal === null ? 0 : edgeBlendWeight(dx);
  const b = vertical === null ? 0 : edgeBlendWeight(dy);
  const wa = a * (1 - b);
  const wb = b * (1 - a);
  const local = (1 - a) * (1 - b);
  const total = wa + wb + local;
  if (total === 0) {
    return ((horizontal ?? height) + (vertical ?? height)) * 0.5;
  }
  return (height * local + (horizontal ?? height) * wa + (vertical ?? height) * wb) / total;
}

/**
 * 求墨卡托瓦片在指定祖先级别的规范化坐标。
 *
 * @param tile - 输入墨卡托 XYZ 瓦片
 * @param z - 目标祖先级别，默认保留原级别
 * @returns 规范化后的墨卡托瓦片坐标
 */
function normalizeMercatorTile(tile: TileCoord, z = tile.z): TileCoord {
  const scale = 2 ** (tile.z - z);
  const count = 2 ** z;
  return {
    z,
    x: wrapTileColumn(Math.floor(tile.x / scale), count),
    y: Math.max(0, Math.min(count - 1, Math.floor(tile.y / scale))),
  };
}

/**
 * 统一构造 `z/x/y` 缓存与请求键。
 *
 * @param tile - 已规范化的墨卡托瓦片坐标
 * @returns 唯一键字符串
 */
function mercatorTileKey(tile: TileCoord): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

/**
 * 判断异常是否属于视口变更引起的主动请求中止。
 *
 * @param error - 捕获到的异常值
 * @returns 主动取消时返回 `true`
 */
function isAbortError(error: unknown): boolean {
  if (error === null || error === undefined) {
    return false;
  }
  const candidate = error as { name?: unknown };
  return candidate.name === 'AbortError';
}

// ===================== 工厂函数 =====================

/**
 * 创建原生栅格 RGB DEM 高程图层（支持 Terrarium 与 Mapbox Terrain-RGB PNG）。
 * 本图层本身不提交绘制命令，而是通过 `TerrainSurfaceSource` 驱动统一栅格地表的 GPU 顶点位移与山影着色。
 *
 * @param opts - 数据源 URL 模板、编码方案、层级约束与地形外观参数
 * @param view - 可选统一 ENU 视图；提供时使用 2D/2.5D/3D 自适应覆盖，省略时回退透视覆盖
 * @returns 可直接注册至 `MapFull` 场景图的高程图层实例
 * @throws {GeoForgeError} 当 URL 模板、编码方案或数值参数非法时抛出 `CONFIG_INVALID_LAYER`
 * @example
 * const terrain = createRasterDemElevationLayer({
 *   id: 'terrarium-dem',
 *   source: 'terrarium',
 *   url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
 *   encoding: 'terrarium',
 *   maxZoom: 15,
 * });
 * @stability experimental
 */
export function createRasterDemElevationLayer(
  opts: RasterDemElevationLayerOptions,
  view?: UnifiedView,
): RasterDemElevationLayer {
  const urlTemplate = typeof opts.url === 'string' ? opts.url.trim() : '';
  const encoding: RasterDemEncoding = opts.encoding ?? 'mapbox';
  const minZoom = opts.minZoom ?? 0;
  const maxZoom = opts.maxZoom ?? 15;
  const maxConcurrent =
    typeof opts.maxConcurrentRequests === 'number' &&
    Number.isFinite(opts.maxConcurrentRequests) &&
    opts.maxConcurrentRequests >= 1
      ? Math.floor(opts.maxConcurrentRequests)
      : DEFAULT_MAX_CONCURRENT_REQUESTS;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;

  if (
    !urlTemplate ||
    (encoding !== 'terrarium' && encoding !== 'mapbox') ||
    !Number.isInteger(minZoom) ||
    !Number.isInteger(maxZoom) ||
    minZoom < 0 ||
    minZoom > maxZoom ||
    maxZoom > 22
  ) {
    throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_LAYER_SPEC,
      'Invalid raster-dem terrain layer configuration.',
      { id: opts.id, source: opts.source, encoding, minZoom, maxZoom },
    );
  }

  // 借助 L0 TileSource 统一校验与展开 {z}/{x}/{y}/{-y} 模板，保证协议行为与栅格影像一致
  const tileSource: TileSource = createTileSource({
    scheme: WebMercator,
    urlTemplate,
    tmsFlipY: opts.tmsFlipY ?? false,
    minZoom,
    maxZoom,
    format: 'terrain-heightmap',
    name: opts.id,
  });

  const cache = new Map<string, RasterDemTileGrid>();
  const byZoom = new Map<number, Map<number, RasterDemTileGrid>>();
  let maxLoadedZoom = -1;
  let minLoadedZoom = Infinity;
  const liveIndex: DemTileIndex = {
    byKey: cache,
    byZoom,
    get maxLoadedZoom() {
      return maxLoadedZoom;
    },
    get minLoadedZoom() {
      return minLoadedZoom;
    },
  };

  /** 在途瓦片请求的 AbortController 集合，用于快速取消过期视口下载。 */
  const controllers = new Map<string, AbortController>();
  /** 瞬态失败瓦片的退避记录（404/204 空洞不进入重试）。 */
  const failures = new Map<string, { count: number; retryAt: number }>();
  /** 服务端明确返回 404/204 的已知无覆盖瓦片键集合，防止局部 DEM 阻塞首帧就绪。 */
  const missingCoverage = new Set<string>();
  let wanted = new Set<string>();
  let pending = new Map<string, TileCoord>();
  let required = new Set<string>();
  let foregroundLevel = -1;
  let missingRequired = 0;

  const previousView = new Float64Array(16);
  const previousVP = new Float64Array(16);
  let coverageKey = '';

  const changes = new MercatorCoverageChanges();
  const geometryChanges = new MercatorCoverageChanges();

  let mounted = false;
  let generation = 0;
  let cacheBytes = 0;
  let elevationRange: readonly [number, number] = DEFAULT_TERRAIN_ELEVATION_RANGE;
  let context: LayerContext | null = null;
  let repaintPending = false;
  let wakeupTimer: ReturnType<typeof setTimeout> | undefined;
  let nextWakeAt = Infinity;

  const paint = new Map<string, unknown>(Object.entries(opts.paint ?? {}));
  const layout = new Map<string, unknown>(Object.entries(opts.layout ?? {}));
  let exaggeration = opts.exaggeration ?? 1.5;
  let hillshade = opts.ambient ?? 0.3;
  let lightDirection: readonly [number, number, number] =
    opts.lightDirection ?? DEFAULT_LIGHT_DIRECTION;
  let sse = opts.maxScreenSpaceError ?? DEFAULT_MAX_SSE;
  let visible = opts.layout?.visibility !== 'none';
  let opacity = opts.opacity ?? 1;
  let flat = false;
  let suspended = !!view && (!visible || !(opacity > 0));

  /** 复用的视口描述符，用于调用 unifiedCover 而不在热路径重复分配对象。 */
  const coverViewport = {
    width: 1024,
    height: 768,
    physicalWidth: 1024,
    physicalHeight: 768,
    pixelRatio: 1,
  };
  const coverStyle: {
    perspective: number;
    curvature: number;
    atmosphere: boolean;
    shadows: boolean;
    sun: Float32Array;
    width: number;
    height: number;
    viewport: typeof coverViewport;
    view: UnifiedView | undefined;
    terrain: TerrainSurfaceSource | undefined;
    targetElevation: number;
  } = {
    perspective: 1,
    curvature: 0,
    atmosphere: false,
    shadows: false,
    sun: NEUTRAL_SUN_DIR,
    width: 1024,
    height: 768,
    viewport: coverViewport,
    view,
    terrain: undefined,
    targetElevation: 0,
  };

  /**
   * 合并同一微任务内的多次到达通知，仅向宿主请求一次重绘。
   */
  const requestRender = (): void => {
    if (!mounted || suspended || repaintPending) {
      return;
    }
    repaintPending = true;
    queueMicrotask(() => {
      repaintPending = false;
      const render = context?.services?.requestRender;
      if (mounted && !suspended && typeof render === 'function') {
        render();
      }
    });
  };

  /**
   * 为指数退避预约最早的单次唤醒，确保按需渲染模式下退避期满可继续推进下载队列。
   *
   * @param timeMs - 计划重试的单调时间戳（ms）
   */
  const wakeAt = (timeMs: number): void => {
    if (!mounted || timeMs >= nextWakeAt) {
      return;
    }
    clearTimeout(wakeupTimer);
    nextWakeAt = timeMs;
    wakeupTimer = setTimeout(() => {
      nextWakeAt = Infinity;
      wakeupTimer = undefined;
      requestRender();
    }, Math.ceil(Math.max(0, timeMs - performance.now())));
  };

  /**
   * 取消并移除不再位于 `retain` 集合中的在途瓦片下载。
   *
   * @param retain - 需要继续保留的瓦片键集合
   */
  const retainActiveRequests = (retain: ReadonlySet<string>): void => {
    for (const [key, controller] of controllers) {
      if (!retain.has(key)) {
        controllers.delete(key);
        controller.abort();
      }
    }
  };

  /**
   * 全部必需细级瓦片到达后释放残余粗预览请求，避免阻塞静止地图的就绪状态。
   */
  const retirePreviews = (): void => {
    if (missingRequired !== 0 || pending.size === 0) {
      return;
    }
    for (const key of pending.keys()) {
      wanted.delete(key);
      failures.delete(key);
    }
    pending.clear();
    retainActiveRequests(wanted);
    clearTimeout(wakeupTimer);
    wakeupTimer = undefined;
    nextWakeAt = Infinity;
  };

  /**
   * 同步向 LRU 缓存和层级数字键索引写入解码网格，并维护已加载层级上下界。
   */
  const putCachedTile = (key: string, z: number, x: number, y: number, grid: RasterDemTileGrid): void => {
    const prev = cache.get(key);
    if (prev !== undefined) {
      cacheBytes -= prev.byteSize;
      cache.delete(key);
    }
    cache.set(key, grid);
    cacheBytes += grid.byteSize;
    if (z <= MAX_NUMERIC_MERCATOR_ZOOM) {
      let level = byZoom.get(z);
      if (!level) {
        level = new Map<number, RasterDemTileGrid>();
        byZoom.set(z, level);
      }
      level.set(y * 2 ** z + x, grid);
    }
    if (z > maxLoadedZoom) maxLoadedZoom = z;
    if (z < minLoadedZoom) minLoadedZoom = z;
  };

  /**
   * 同步从 LRU 缓存和层级数字键索引移除淘汰网格，并在边界变化时刷新层级极值。
   */
  const deleteCachedTile = (key: string, z: number, x: number, y: number, old: RasterDemTileGrid): void => {
    cache.delete(key);
    cacheBytes -= old.byteSize;
    if (z <= MAX_NUMERIC_MERCATOR_ZOOM) {
      const level = byZoom.get(z);
      if (level) {
        level.delete(y * 2 ** z + x);
        if (level.size === 0) {
          byZoom.delete(z);
        }
      }
    }
    if (z === maxLoadedZoom || z === minLoadedZoom) {
      let nextMax = -1;
      let nextMin = Infinity;
      for (const loadedZoom of byZoom.keys()) {
        if (loadedZoom > nextMax) nextMax = loadedZoom;
        if (loadedZoom < nextMin) nextMin = loadedZoom;
      }
      if (cache.size > 0 && nextMax < 0) {
        for (const cachedKey of cache.keys()) {
          const parsedZoom = Number(cachedKey.slice(0, cachedKey.indexOf('/')));
          if (parsedZoom > nextMax) nextMax = parsedZoom;
          if (parsedZoom < nextMin) nextMin = parsedZoom;
        }
      }
      maxLoadedZoom = nextMax;
      minLoadedZoom = nextMin;
    }
  };

  /**
   * 隐藏、零不透明度或纯 2D 正交态下立即挂起并取消在途下载，保留已解码网格供恢复复用。
   */
  const syncVisibility = (): void => {
    const inactive = flat || !visible || !(opacity > 0);
    if (!view || suspended === inactive) {
      return;
    }
    suspended = inactive;
    changes.invalidateAll();
    geometryChanges.invalidateAll();
    if (!mounted) {
      return;
    }
    if (!suspended) {
      requestRender();
      return;
    }
    // 代次递增先于 abort，彻底阻断旧请求回调污染新周期状态
    generation++;
    for (const controller of controllers.values()) {
      controller.abort();
    }
    controllers.clear();
    clearTimeout(wakeupTimer);
    wakeupTimer = undefined;
    nextWakeAt = Infinity;
    wanted.clear();
    pending.clear();
    required.clear();
    failures.clear();
    foregroundLevel = -1;
    missingRequired = 0;
    coverageKey = '';
  };

  /**
   * 使用与实时和快照一致的数字键索引执行经纬度高程采样。
   *
   * @param index - 实时或捕获的层级分桶索引
   * @param lng - 经度（度，自动归一化至 `[-180, 180)`）
   * @param lat - 纬度（度）
   * @param mode - 地表网格采样传 `'surface'` 以启用异级邻边混合
   * @returns 未夸张的米制高程，超出墨卡托覆盖或未加载时返回 `null`
   */
  const sampleFromIndex = (
    index: DemTileIndex,
    lng: number,
    lat: number,
    mode?: 'surface',
  ): number | null => {
    if (
      !mounted ||
      !visible ||
      opacity <= 0 ||
      index.maxLoadedZoom < 0 ||
      !Number.isFinite(lng) ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > MAX_LATITUDE
    ) {
      return null;
    }
    // 归一化周期经度并投影到 [0, 1] 归一化 Web Mercator 坐标
    if (lng < -180 || lng >= 180) {
      lng -= 360 * Math.floor((lng + 180) / 360);
    }
    const nx = (lng + 180) / 360;
    const ny = (1 - Math.asinh(Math.tan(lat * DEG_TO_RAD)) / Math.PI) * 0.5;
    const topZoom = Math.min(maxZoom, index.maxLoadedZoom);
    const bottomZoom = Math.max(minZoom, index.minLoadedZoom);

    // 自最细已加载层级向下扫描，命中即插值返回，零字符串键分配
    for (let z = topZoom; z >= bottomZoom; z--) {
      const level = z <= MAX_NUMERIC_MERCATOR_ZOOM ? index.byZoom.get(z) : undefined;
      if (z <= MAX_NUMERIC_MERCATOR_ZOOM && (!level || level.size === 0)) {
        continue;
      }
      const n = 2 ** z;
      const fx = nx * n;
      const fy = ny * n;
      const x = Math.max(0, Math.min(n - 1, Math.floor(fx)));
      const y = Math.max(0, Math.min(n - 1, Math.floor(fy)));
      const grid = level ? level.get(y * n + x) : index.byKey.get(`${z}/${x}/${y}`);
      if (grid !== undefined) {
        const u = Math.max(0, Math.min(1, fx - x));
        const v = Math.max(0, Math.min(1, fy - y));
        const rawHeight = sampleGridBilinear(grid, u, v);
        return mode === 'surface'
          ? surfaceDemHeight(index, z, x, y, u, v, bottomZoom, rawHeight)
          : rawHeight;
      }
    }
    return null;
  };

  /**
   * 计算当前相机可见的 Web Mercator DEM 瓦片集、粗预览与优先下载队列。
   */
  const scheduleMercatorDemTiles = (
    camera: CameraState,
    width: number,
    height: number,
    minElevation: number,
    maxElevation: number,
  ): {
    jobs: Map<string, TileCoord>;
    requiredKeys: Set<string>;
    focusZoom: number;
  } => {
    // 按屏幕空间误差微调最高采样级别，既保证山脊精度又避免高倍率下冗余拉取
    const sseShift = sse > DEFAULT_MAX_SSE ? Math.floor(Math.log2(sse / DEFAULT_MAX_SSE)) : 0;
    const effectiveMaxZoom = Math.max(minZoom, maxZoom - sseShift);

    let tiles: TileCoord[];
    if (view) {
      coverViewport.width = width;
      coverViewport.height = height;
      coverViewport.physicalWidth = width;
      coverViewport.physicalHeight = height;
      coverStyle.width = width;
      coverStyle.height = height;
      coverStyle.perspective = Math.max(0, Math.min(1, 1 - camera.projectionMatrix[15]!));
      coverStyle.curvature = view.surfaceCurvature;
      coverStyle.targetElevation = camera.targetElevation ?? 0;
      coverStyle.view = view;
      coverStyle.terrain = layer;
      tiles = unifiedCover(coverStyle as UnifiedStyle, WebMercator, minZoom, effectiveMaxZoom, DEM_COVER_BUDGET);
    } else {
      tiles = computePerspectiveTileCover(camera, {
        scheme: 'mercator',
        wrapX: true,
        minZoom,
        maxZoom: effectiveMaxZoom,
        viewportHeight: height,
        maxTiles: DEM_COVER_BUDGET,
        minElevation,
        maxElevation,
      });
    }

    const previews = new Map<string, TileCoord>();
    const details = new Map<string, TileCoord>();
    let needsCoverage = false;

    for (let i = 0; i < tiles.length; i++) {
      const leaf = normalizeMercatorTile(tiles[i]!);
      const leafKey = mercatorTileKey(leaf);
      if (missingCoverage.has(leafKey)) {
        // 已知无覆盖叶块自动降级锚定最近可用祖先，避免重复发起 404 请求
        for (let z = leaf.z - 1; z >= minZoom; z--) {
          const fallback = normalizeMercatorTile(leaf, z);
          const fk = mercatorTileKey(fallback);
          if (!missingCoverage.has(fk)) {
            details.set(fk, fallback);
            break;
          }
        }
        continue;
      }
      details.set(leafKey, leaf);
      // 优先保护缓存中最细祖先，防止平移期间等待新瓦片时被 LRU 提前淘汰
      let cachedZoom = -1;
      for (let z = leaf.z; cache.size > 0 && z >= minZoom; z--) {
        const ancestor = normalizeMercatorTile(leaf, z);
        const key = mercatorTileKey(ancestor);
        if (cache.has(key)) {
          previews.set(key, ancestor);
          cachedZoom = z;
          break;
        }
      }
      if (cachedZoom < 0) {
        needsCoverage = true;
      }
      const previewZoom = Math.max(minZoom, leaf.z - PREVIEW_LEVELS);
      if (cachedZoom < previewZoom) {
        const preview = normalizeMercatorTile(leaf, previewZoom);
        const pk = mercatorTileKey(preview);
        if (!missingCoverage.has(pk)) {
          previews.set(pk, preview);
        }
      }
    }

    const jobs = new Map<string, TileCoord>();
    let focusZoom = -1;

    // 焦点周边 2×2 近景块优先排队，保证镜头正下方山体最快出图
    const focusLat = camera.center[1];
    if (Math.abs(focusLat) <= MAX_LATITUDE && tiles.length > 0) {
      const targetLevel = view && view.distance > 0
        ? Math.max(
            minZoom,
            Math.min(
              effectiveMaxZoom,
              Math.floor(Math.log2((EARTH_CIRCUMFERENCE * view.scale) / (2 * view.distance))),
            ),
          )
        : Math.max(minZoom, Math.min(effectiveMaxZoom, Math.round(camera.zoom)));
      const n = 2 ** targetLevel;
      const fx = (((camera.center[0] + 180) % 360 + 360) % 360) / 360 * n;
      const fy = (1 - Math.asinh(Math.tan(focusLat * DEG_TO_RAD)) / Math.PI) * 0.5 * n;
      const x0 = Math.floor(fx);
      const y0 = Math.max(0, Math.min(n - 1, Math.floor(fy)));
      const dx = fx - x0 < 0.5 ? -1 : 1;
      const dy = fy - y0 < 0.5 ? -1 : 1;
      for (const y of [y0, y0 + dy]) {
        if (y < 0 || y >= n) continue;
        for (const x of [x0, x0 + dx]) {
          const local = normalizeMercatorTile({ z: targetLevel, x, y });
          const lk = mercatorTileKey(local);
          if (!missingCoverage.has(lk)) {
            focusZoom = targetLevel;
            jobs.set(lk, local);
          }
        }
      }
    }

    // 冷启动阶段优先插入全局根层粗覆盖（通常 z=0 单瓦片），百毫秒内消除空洞
    if (needsCoverage) {
      const rootCount = 2 ** minZoom;
      if (rootCount <= 4) {
        for (let ry = 0; ry < rootCount; ry++) {
          for (let rx = 0; rx < rootCount; rx++) {
            const rootTile: TileCoord = { z: minZoom, x: rx, y: ry };
            const rk = mercatorTileKey(rootTile);
            if (!missingCoverage.has(rk)) {
              jobs.set(rk, rootTile);
            }
          }
        }
      }
    }

    // 顺序注入粗预览与细节叶块，Map 插入顺序即实际并发下载优先级
    for (const group of [previews, details]) {
      for (const [key, tile] of group) {
        jobs.set(key, tile);
      }
    }

    return {
      jobs,
      requiredKeys: new Set(details.keys()),
      focusZoom,
    };
  };

  /**
   * 下载并纯 TS 解码单张栅格 DEM PNG 瓦片。
   */
  const loadDemTile = async (tile: TileCoord, signal: AbortSignal): Promise<RasterDemTileGrid | null> => {
    const url = tileUrl(tileSource, tile.z, tile.x, tile.y);
    let response: Response;
    try {
      response = await fetchFn(url, { signal, mode: 'cors' });
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        throw error;
      }
      throw new GeoForgeError(
        GeoForgeErrorCode.TILE_LOAD_FAILED,
        'Raster DEM tile network request failed.',
        { url, z: tile.z, x: tile.x, y: tile.y },
        error instanceof Error ? error : undefined,
      );
    }
    // 404 / 204 视为数据源在该区域无高程覆盖，返回 null 而不触发指数重试风暴
    if (response.status === 404 || response.status === 204) {
      return null;
    }
    if (!response.ok) {
      throw new GeoForgeError(
        GeoForgeErrorCode.TILE_LOAD_FAILED,
        `Raster DEM tile request returned HTTP ${response.status}.`,
        { url, status: response.status, z: tile.z, x: tile.x, y: tile.y },
      );
    }
    const buffer = await response.arrayBuffer();
    if (signal.aborted) {
      throw new DOMException('DEM tile aborted after download', 'AbortError');
    }
    const png = await decodeDemPngRgba(new Uint8Array(buffer), signal);
    return decodeRgbElevationPixels(png.pixels, png.width, png.height, encoding);
  };

  const layer: RasterDemElevationLayer = {
    id: opts.id,
    type: 'raster-dem',
    source: opts.source,
    projection: 'mercator',
    encoding,
    urlTemplate,
    zIndex: 0,
    isTransparent: false,
    renderOrder: 0,
    get isMetadataReady(): boolean {
      return true;
    },
    get visible(): boolean {
      return visible;
    },
    set visible(value: boolean) {
      visible = Boolean(value);
      syncVisibility();
    },
    get opacity(): number {
      return opacity;
    },
    set opacity(value: number) {
      opacity = Math.max(0, Math.min(1, value));
      syncVisibility();
    },
    get isLoaded(): boolean {
      return suspended || (controllers.size === 0 && pending.size === 0);
    },
    get revision(): number {
      return changes.revision;
    },
    get geometryRevision(): number {
      return geometryChanges.revision;
    },
    affectsTileSince(tile, revision) {
      return changes.affects(tile, revision);
    },
    affectsGeometrySince(tile, geometryRevision) {
      return geometryChanges.affects(tile, geometryRevision);
    },
    get elevationRange(): readonly [number, number] {
      return elevationRange;
    },
    get exaggeration(): number {
      return exaggeration;
    },
    get hillshade(): number {
      return hillshade;
    },
    get lightDirection(): readonly [number, number, number] {
      return lightDirection;
    },
    onAdd(ctx) {
      context = ctx;
      mounted = true;
      requestRender();
    },
    onRemove() {
      mounted = false;
      generation++;
      context = null;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      clearTimeout(wakeupTimer);
      wakeupTimer = undefined;
      nextWakeAt = Infinity;
      cache.clear();
      byZoom.clear();
      maxLoadedZoom = -1;
      minLoadedZoom = Infinity;
      failures.clear();
      missingCoverage.clear();
      wanted.clear();
      pending.clear();
      required.clear();
      foregroundLevel = -1;
      missingRequired = 0;
      coverageKey = '';
      cacheBytes = 0;
      changes.invalidateAll();
      geometryChanges.invalidateAll();
    },
    onUpdate(_dt, camera) {
      // 纯 2D 正交态挂起 DEM 下载并保留已解码缓存，待切回 2.5D/3D 时瞬间恢复
      if (view && flat !== (camera.projectionMatrix[11] === 0)) {
        flat = !flat;
        syncVisibility();
      }
      if (!mounted || suspended) {
        return;
      }
      const size = context?.canvasSize;
      const width = size?.[0] ?? 1024;
      const height = size?.[1] ?? 768;
      const minElevation = camera.terrainElevationRange?.[0] ?? elevationRange[0] * exaggeration;
      const maxElevation = camera.terrainElevationRange?.[1] ?? elevationRange[1] * exaggeration;

      // 静止帧直接复用已排队的覆盖集合，仅在视角/尺寸/SSE 变更时重算四叉树覆盖
      const viewKey = `${camera.center}/${camera.zoom}/${camera.fov}/${camera.targetElevation ?? 0}/${width}/${height}/${minElevation}/${maxElevation}/${minZoom}/${maxZoom}/${sse}/${view?.surfaceCurvature ?? 0}`;
      let changed = coverageKey !== viewKey;
      for (let i = 0; !changed && i < previousView.length; i++) {
        changed = previousView[i] !== camera.viewMatrix[i] || previousVP[i] !== camera.vpMatrix[i];
      }

      if (changed) {
        const scheduled = scheduleMercatorDemTiles(camera, width, height, minElevation, maxElevation);
        coverageKey = viewKey;
        previousView.set(camera.viewMatrix);
        previousVP.set(camera.vpMatrix);
        wanted = new Set(scheduled.jobs.keys());
        retainActiveRequests(wanted);
        pending = scheduled.jobs;
        required = scheduled.requiredKeys;
        foregroundLevel = scheduled.focusZoom;
        missingRequired = 0;
        for (const key of wanted) {
          const hit = cache.get(key);
          if (hit !== undefined) {
            // LRU 续期：重新插入 Map 尾部
            cache.delete(key);
            cache.set(key, hit);
            pending.delete(key);
          } else if (required.has(key)) {
            missingRequired++;
          }
        }
        retirePreviews();
      }

      // 依据优先级与并发上限分发 DEM 瓦片下载
      for (const [key, tile] of pending) {
        if (controllers.size >= maxConcurrent) {
          break;
        }
        if (controllers.has(key)) {
          continue;
        }
        const failure = failures.get(key);
        if (failure && failure.retryAt > performance.now()) {
          wakeAt(failure.retryAt);
          continue;
        }
        const mountGen = generation;
        const controller = new AbortController();
        controllers.set(key, controller);

        void loadDemTile(tile, controller.signal)
          .then((grid) => {
            if (mountGen !== generation || !wanted.has(key)) {
              return;
            }
            if (grid === null) {
              // 已知无覆盖空洞：记入集合并从待下载清单中移除
              missingCoverage.add(key);
              failures.delete(key);
              pending.delete(key);
              if (required.has(key)) {
                missingRequired--;
              }
              retirePreviews();
              return;
            }
            elevationRange = [
              Math.min(elevationRange[0], grid.minHeight),
              Math.max(elevationRange[1], grid.maxHeight),
            ];
            putCachedTile(key, tile.z, tile.x, tile.y, grid);
            changes.record(tile.z, tile.x, tile.y, DEM_BLEND_SPAN);
            geometryChanges.record(tile.z, tile.x, tile.y, DEM_BLEND_SPAN);
            failures.delete(key);
            pending.delete(key);
            if (required.has(key)) {
              missingRequired--;
            }
            retirePreviews();

            // 超出内存或条数预算时按 LRU 淘汰未被引用的离屏 DEM 瓦片
            for (const [oldKey, oldGrid] of cache) {
              if (cacheBytes <= DEM_CACHE_MAX_BYTES && cache.size <= DEM_CACHE_LIMIT) {
                break;
              }
              if (wanted.has(oldKey)) {
                continue;
              }
              const parts = oldKey.split('/');
              const oz = Number(parts[0]);
              const ox = Number(parts[1]);
              const oy = Number(parts[2]);
              deleteCachedTile(oldKey, oz, ox, oy, oldGrid);
              changes.record(oz, ox, oy, DEM_BLEND_SPAN);
              geometryChanges.record(oz, ox, oy, DEM_BLEND_SPAN);
            }
          })
          .catch((error) => {
            // 主动取消不属于故障，清掉退避状态以便回到该视口时立即重试
            if (isAbortError(error) || controller.signal.aborted) {
              failures.delete(key);
              return;
            }
            if (mountGen === generation && wanted.has(key)) {
              const count = (failures.get(key)?.count ?? 0) + 1;
              const backoff = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (count - 1));
              const retryAt = performance.now() + backoff * (1 - Math.random() * RETRY_JITTER);
              failures.set(key, { count, retryAt });
              wakeAt(retryAt);
            }
          })
          .finally(() => {
            if (controllers.get(key) === controller) {
              controllers.delete(key);
            }
            if (wanted.has(key) || pending.size > 0) {
              requestRender();
            }
          });
      }
    },
    encode() {
      /* 仅提供高程表面采样，所有地面绘制调用由统一栅格地表负责。 */
    },
    sampleElevation(lng, lat, mode) {
      return sampleFromIndex(liveIndex, lng, lat, mode);
    },
    pendingAt(lon, lat) {
      if (!mounted || suspended || !Number.isFinite(lon + lat) || Math.abs(lat) > MAX_LATITUDE) {
        return false;
      }
      const wrappedLon = lon - 360 * Math.floor((lon + 180) / 360);
      const nx = (wrappedLon + 180) / 360;
      const ny = (1 - Math.asinh(Math.tan(lat * DEG_TO_RAD)) / Math.PI) * 0.5;
      let outstanding = false;
      for (let z = maxZoom; z >= minZoom; z--) {
        const n = 2 ** z;
        const x = Math.max(0, Math.min(n - 1, Math.floor(nx * n)));
        const y = Math.max(0, Math.min(n - 1, Math.floor(ny * n)));
        // 只要任意可用层级已驻留缓存，即可立即出图并在后台无缝细化
        if (getIndexedGrid(liveIndex, z, x, y) !== undefined) {
          return false;
        }
        if (pending.size === 0) {
          continue;
        }
        const key = `${z}/${x}/${y}`;
        if (!pending.has(key) || failures.has(key)) {
          continue;
        }
        if (z === foregroundLevel) {
          return true;
        }
        outstanding = true;
      }
      return outstanding;
    },
    captureSurface() {
      // RasterDemTileGrid 本身不可变，快照仅浅拷贝按层级分桶的 Map 引用
      const snapshotByZoom = new Map<number, Map<number, RasterDemTileGrid>>();
      for (const [z, level] of byZoom) {
        if (level.size > 0) {
          snapshotByZoom.set(z, new Map(level));
        }
      }
      const snapshotIndex: DemTileIndex = {
        byKey: new Map(cache),
        byZoom: snapshotByZoom,
        maxLoadedZoom,
        minLoadedZoom,
      };
      const mountGen = generation;
      return {
        revision: changes.revision,
        geometryRevision: geometryChanges.revision,
        elevationRange,
        exaggeration,
        hillshade,
        lightDirection,
        sampleElevation(lng, lat, mode) {
          return mountGen === generation ? sampleFromIndex(snapshotIndex, lng, lat, mode) : null;
        },
      };
    },
    setPaintProperty(name, value) {
      paint.set(name, value);
      let changed = false;
      if (typeof value === 'number' && Number.isFinite(value)) {
        if (name === 'terrain-exaggeration' && value >= 0 && value !== exaggeration) {
          exaggeration = value;
          changes.invalidateAll();
          changed = true;
        }
        if (name === 'terrain-ambient') {
          hillshade = Math.max(0, Math.min(1, value));
          changes.invalidateAll();
          changed = true;
        }
        if (name === 'terrain-opacity') {
          const clamped = Math.max(0, Math.min(1, value));
          if (!view && (layer.opacity > 0) !== (clamped > 0)) {
            changes.invalidateAll();
            geometryChanges.invalidateAll();
          }
          layer.opacity = clamped;
          changed = true;
        }
      }
      if (
        name === 'terrain-light-direction' &&
        Array.isArray(value) &&
        value.length === 3 &&
        value.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
        Math.hypot(value[0], value[1], value[2]) > 0
      ) {
        lightDirection = [value[0], value[1], value[2]];
        changes.invalidateAll();
        changed = true;
      }
      if (changed) {
        requestRender();
      }
    },
    getPaintProperty(name) {
      return paint.get(name);
    },
    setLayoutProperty(name, value) {
      layout.set(name, value);
      if (name === 'visibility' && layer.visible !== (value === 'visible')) {
        layer.visible = value === 'visible';
        if (!view) {
          changes.invalidateAll();
          geometryChanges.invalidateAll();
        }
      }
      if (
        name === 'terrain-max-screen-space-error' &&
        typeof value === 'number' &&
        value > 0 &&
        Number.isFinite(value)
      ) {
        sse = value;
        coverageKey = '';
        requestRender();
      }
    },
    getLayoutProperty(name) {
      return layout.get(name);
    },
    setData() {},
    getData() {
      return {
        cachedTiles: cache.size,
        cacheBytes,
        loadingCount: controllers.size,
        scheduledTiles: wanted.size,
        providerReady: true,
        encoding,
        surfaceOnly: true,
      };
    },
    setFeatureState() {},
    getFeatureState() {
      return undefined;
    },
  };

  return layer;
}
