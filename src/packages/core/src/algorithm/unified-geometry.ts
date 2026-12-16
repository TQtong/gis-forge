/**
 * Worker 端共享的三角形打包器。一个顶点同时携带平面与球面位置，
 * 投影变化只更新帧参数，无须重新访问源数据或重新剖分图层。
 */
import { ecefToGeodetic, geodeticToECEF, WGS84_A } from '../geo/ellipsoid.ts';
import { lngLatToMercator } from '../geo/mercator.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';
import type { Feature, Geometry, Position } from '../types/index.ts';
import { earcut } from './earcut.ts';

/** 统一绘制批次。要素自身的同名样式属性优先于图层默认值。 */
export interface UnifiedMeshOptions {
  /** mesh 接受独立三角面片，保留垂直面和每个顶点的高程。 */
  readonly kind: 'circle' | 'line' | 'fill' | 'fill-extrusion' | 'mesh';
  /** 十六进制 CSS 颜色，可选 alpha 通道。 */
  readonly color: string;
  /** 地表线宽，米，默认 1。 */
  readonly width?: number;
  /** 圆点半径，CSS 像素，默认 5。 */
  readonly radius?: number;
  /** 拉伸顶面高程，米，默认与底面相同。 */
  readonly height?: number;
  /** 拉伸底面高程，米，默认 0。 */
  readonly base?: number;
  /** 首个要素的拾取编号，RGB8 存储 1～16777215。 */
  readonly firstId: number;
  /** When enabled, emit a screen marker for the same ID at overview scales. */
  readonly selectionMarker?: boolean;
}

/** 每顶点 80 字节，与渲染管线的 arrayStride 一致。 */
export const UNIFIED_VERTEX_FLOATS = 20;
/** RGB8 最大编号，保留零作为无命中值。 */
const MAX_PICK_ID = 0xff_ffff;
/** 经纬度转弧度。 */
const RAD = Math.PI / 180;
/** 斜接长度超过半宽的四倍时改用平切，避免尖刺。 */
const MITER_LIMIT = 4;
/** SDF 四角顺序，正反面剔除关闭，可在各投影下保持屏幕朝向。 */
const CORNERS = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1] as const;
/** 通道按直通 alpha 编码，最终混合由图层管线完成。 */
type Color = [number, number, number, number];

/** 每次 Worker 任务持有的缓存，不跨请求共享可变状态。 */
interface Batch {
  /** 可扩展的三角形缓冲。 */
  data: Float32Array;
  /** 已用浮点数。 */
  size: number;
  /** 平面计算暂存。 */
  xy: Float64Array;
  /** 椭球计算暂存。 */
  xyz: Float64Array;
  /** 当前要素拾取 ID。 */
  id: number;
  /** 当前要素颜色。 */
  color: Color;
  /** 当前要素半径或半宽。 */
  half: number;
  /** 当前拉伸顶高。 */
  height: number;
  /** 当前拉伸底高。 */
  base: number;
  /** 图层类型。 */
  kind: UnifiedMeshOptions['kind'];
}

/**
 * 归一化 3/4/6/8 位十六进制颜色。
 * @param value CSS 颜色。
 * @returns 四个 0～1 通道。
 * @example colorOf('#f808')
 */
function colorOf(value: unknown): Color {
  if (typeof value !== 'string' || !/^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(value)) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Expected a hexadecimal color.', { color: value });
  }
  const digits = value.length <= 5 ? value.slice(1).replace(/./g, '$&$&') : value.slice(1);
  const rgba = Number.parseInt(digits.length === 6 ? digits + 'ff' : digits, 16);
  return [(rgba >>> 24) / 255, ((rgba >>> 16) & 255) / 255, ((rgba >>> 8) & 255) / 255, (rgba & 255) / 255];
}

/**
 * 阻止非有限和越界数值流入 GPU。
 * @param value 待校验样式。
 * @param name 属性名。
 * @param signed 是否接受负高程。
 * @returns 可表示的数值。
 * @example scalar(12, 'width')
 */
function scalar(value: unknown, name: string, signed = false): number {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || (!signed && value < 0)) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid numeric style.', { name, value });
  }
  return value;
}

/**
 * 验证每个源坐标，允许经度位于相邻世界副本。
 * @param point 输入坐标。
 * @returns 已验证的坐标。
 * @example coordinate([180, -90])
 */
function coordinate(point: Position): Position {
  if (!Array.isArray(point) || point.length < 2 || point.length > 3 || !point.every(Number.isFinite)
    || Math.abs(point[1]) > 90 || Math.abs(point[0]) > 540 || !Number.isFinite(Math.fround(point[2] ?? 0))) {
    throw new GeoForgeError(GeoForgeErrorCode.GEOJSON_PARSE_FAILED, 'Invalid geographic position.', { point });
  }
  return point;
}

/**
 * 把一个顶点追加到输出。高位取实际 f32 舍入值，低位保留剩余尾数。
 * @param out 当前批次。
 * @param p 经纬度。
 * @param z 椭球高，米。
 * @param color 直通 RGBA。
 * @param u 圆点局部坐标或沿墙距离。
 * @param v 圆点局部坐标或距楼底高度。
 * @param radius 圆点半径，其余顶点为零。
 * @returns 原批次。
 * @example vertex(batch, p, 25)
 */
function vertex(out: Batch, p: Position, z = p[2] ?? 0, color = out.color, u = 0, v = 0, radius = 0): Batch {
  if (out.size === out.data.length) {
    const larger = new Float32Array(out.data.length * 2);
    larger.set(out.data);
    out.data = larger;
  }
  const data = out.data, i = out.size;
  const xy = lngLatToMercator(out.xy, p[0], p[1]);
  const xyz = geodeticToECEF(out.xyz, p[0] * RAD, p[1] * RAD, z);
  // 直接从输出缓冲读取舍入后的高位，避免把 double 尾数当作单精度余量。
  data[i] = xy[0]; data[i + 1] = xy[1];
  data[i + 2] = xy[0] - data[i]; data[i + 3] = xy[1] - data[i + 1];
  data[i + 4] = xyz[0]; data[i + 5] = xyz[1]; data[i + 6] = xyz[2];
  for (let j = 0; j < 3; j++) data[i + 7 + j] = xyz[j] - data[i + 4 + j];

  data[i + 10] = z;
  data.set(color, i + 11);
  data[i + 15] = out.id;
  data[i + 16] = u; data[i + 17] = v;
  data[i + 18] = radius > 0 ? 1 : 0; data[i + 19] = radius;
  out.size += UNIFIED_VERTEX_FLOATS;
  return out;
}

/**
 * 经度相对基准的最短差值，避免反经线附近产生横跨全球的面。
 * @param delta 经差，度。
 * @returns [-180,180] 范围的经差。
 * @example longitudeDelta(-358)
 */
function longitudeDelta(delta: number): number {
  return delta - Math.round(delta / 360) * 360;
}

/**
 * 在局部东西、南北方向按米偏移，再投回 WGS84。极点附近没有除以 cos(纬度) 的奇点。
 * @param out 输出位置。
 * @param xyz ECEF 暂存。
 * @param p 线中心。
 * @param east 向东米数。
 * @param north 向北米数。
 * @returns 输出位置。
 * @example offset(target, scratch, p, 4, 0)
 */
function offset(out: Position, xyz: Float64Array, p: Position, east: number, north: number): Position {
  const lon = p[0] * RAD, lat = p[1] * RAD;
  geodeticToECEF(xyz, lon, lat, p[2] ?? 0);
  ecefToGeodetic(xyz,
    xyz[0] - Math.sin(lon) * east - Math.sin(lat) * Math.cos(lon) * north,
    xyz[1] + Math.cos(lon) * east - Math.sin(lat) * Math.sin(lon) * north,
    xyz[2] + Math.cos(lat) * north);

  out[0] = p[0] + longitudeDelta(xyz[0] / RAD - p[0]);
  out[1] = xyz[1] / RAD;
  out[2] = p[2] ?? 0;
  return out;
}

/**
 * 展开宽线。每个折点共用前后两段的交线，尖角改用斜切补面。
 * @param out 绘制批次。
 * @param points 原始路径。
 * @returns 原批次。
 * @example stroke(batch, [[0,0], [0,1]])
 */
function stroke(out: Batch, points: Position[]): Batch {
  if (!out.half || points.length < 2) return out;
  const path: Position[] = [];
  for (const p of points) {
    coordinate(p);
    const prev = path.at(-1);
    if (!prev || p[0] !== prev[0] || p[1] !== prev[1]) path.push(p);
  }
  if (path.length < 2) return out;
  // 闭环按首尾相邻的方式计算连接，避免轮廓接缝。
  const a = path[0], b = path.at(-1)!;
  const loop = path.length > 2 && a[0] === b[0] && a[1] === b[1];
  const n = path.length - 1;
  const normals = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const from = path[i], to = path[i + 1];
    const dx = longitudeDelta(to[0] - from[0]) * Math.cos((from[1] + to[1]) * RAD / 2);
    const dy = to[1] - from[1], length = Math.hypot(dx, dy);
    if (!length) continue;
    normals[i * 2] = -dy / length;
    normals[i * 2 + 1] = dx / length;
  }

  const left: Position = [0, 0, 0], right: Position = [0, 0, 0];
  const prevL: Position = [0, 0, 0], prevR: Position = [0, 0, 0];
  for (let i = 0; i <= n; i++) {
    const before = i ? i - 1 : loop ? n - 1 : 0, after = i < n ? i : loop ? 0 : n - 1;
    const x0 = normals[2 * before], y0 = normals[2 * before + 1];
    const x1 = normals[2 * after], y1 = normals[2 * after + 1];
    // 两单位法线之和除以 (1 + dot) 刚好得到投影到两法线长度均为 1 的交点。
    const dot = 1 + x0 * x1 + y0 * y1;
    const bevel = dot < 2 / (MITER_LIMIT ** 2);
    const dx = out.half * (bevel ? x0 : (x0 + x1) / dot);
    const dy = out.half * (bevel ? y0 : (y0 + y1) / dot);
    const p = path[i];
    offset(left, out.xyz, p, dx, dy);
    offset(right, out.xyz, p, -dx, -dy);
    if (i) {
      vertex(out, prevL); vertex(out, prevR); vertex(out, left);
      vertex(out, left); vertex(out, prevR); vertex(out, right);
    }
    if (i === n) break;
    // 斜切外侧单独补一片三角形，内侧由两段条带重叠覆盖。
    if (bevel) {
      offset(prevL, out.xyz, p, x1 * out.half, y1 * out.half);
      offset(prevR, out.xyz, p, -x1 * out.half, -y1 * out.half);
      const rightSide = x0 * y1 > y0 * x1;
      vertex(out, rightSide ? right : prevL); vertex(out, rightSide ? prevR : left); vertex(out, p);
    } else {
      for (let j = 0; j < 3; j++) {
        prevL[j] = left[j]; prevR[j] = right[j];
      }
    }
  }
  return out;
}

/**
 * 沿闭合环拉伸墙体。光线来自西南，朝北及靠近基座的墙面偏冷。
 * @param out 绘制批次。
 * @param ring 已去掉重复终点的环。
 * @param direction 外法线方向系数，孔洞取反。
 * @returns 原批次。
 * @example walls(batch, exterior, 1)
 */
function walls(out: Batch, ring: Position[], direction: number): Batch {
  const [r, g, b, a] = out.color;
  const rise = out.height - out.base;
  const top: Color = [0, 0, 0, a], bottom: Color = [0, 0, 0, a];
  for (let i = 0; i < ring.length; i++) {
    const start = ring[i], end = ring[(i + 1) % ring.length];
    const x = longitudeDelta(end[0] - start[0]) * Math.cos((start[1] + end[1]) * RAD / 2);
    const y = end[1] - start[1], length = Math.hypot(x, y);
    if (!length) continue;
    const width = length * RAD * WGS84_A;
    const light = (0.56 * x - 0.82 * y) * direction / length;
    // 顶部接收更多天空散射光，底部通过渐暗产生街谷的间接阴影。
    top[0] = r * (0.59 + 0.24 * light);
    top[1] = g * (0.71 + 0.18 * light);
    top[2] = b * (0.83 + 0.09 * light);
    bottom[0] = top[0] * 0.53; bottom[1] = top[1] * 0.64; bottom[2] = top[2] * 0.76;

    const p = direction > 0 ? start : end, q = direction > 0 ? end : start;
    vertex(out, p, out.base, bottom); vertex(out, q, out.base, bottom, width);
    vertex(out, q, out.height, top, width, rise);
    vertex(out, p, out.base, bottom); vertex(out, q, out.height, top, width, rise);
    vertex(out, p, out.height, top, 0, rise);
  }
  return out;
}

/**
 * 平面三角剖分保留所有孔洞，三维原生三角面则直接写入以免垂直面被当成退化环。
 * @param out 绘制批次。
 * @param rings 外环与内环。
 * @returns 原批次。
 * @example polygon(batch, [[[0,0],[1,0],[0,1],[0,0]]])
 */
function polygon(out: Batch, rings: Position[][]): Batch {
  if (!rings.length || !rings[0]?.length) return out;
  if (out.kind === 'line') {
    for (const ring of rings) stroke(out, ring);
    return out;
  }
  if (out.kind === 'mesh') {
    const face = rings[0];
    if (rings.length !== 1 || !(face.length === 3 || (face.length === 4 && face[0].every((v, j) => v === face[3][j])))) {
      throw new GeoForgeError(GeoForgeErrorCode.GEOJSON_PARSE_FAILED, 'Expected a triangular mesh face.', { id: out.id });
    }
    for (let i = 0; i < 3; i++) vertex(out, coordinate(face[i]));
    return out;
  }
  if (out.kind !== 'fill' && out.kind !== 'fill-extrusion') return out;
  const extrude = out.kind === 'fill-extrusion';
  const origin = coordinate(rings[0][0]), points: Position[] = [], holes: number[] = [];
  const xy: number[] = [];
  // 以首点为局部原点，防止大坐标相减带来的有符号面积损失。
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i].slice();
    if (!ring.length) continue;
    const first = coordinate(ring[0]), last = coordinate(ring.at(-1)!);
    if (first[0] === last[0] && first[1] === last[1]) ring.pop();
    if (ring.length < 3) {
      if (i === 0) return out;
      continue;
    }
    const start = points.length;
    let area = 0;
    for (const p of ring) {
      coordinate(p);
      const x = longitudeDelta(p[0] - origin[0]), y = p[1] - origin[1];
      if (points.length > start) area += xy[xy.length - 2] * y - xy[xy.length - 1] * x;
      points.push(p);
      xy.push(x, y);
    }
    area += xy[xy.length - 2] * xy[2 * start + 1] - xy[xy.length - 1] * xy[2 * start];
    if (area === 0) {
      if (!i) return out;
      points.length = start; xy.length = 2 * start;
      continue;
    }
    if (i) holes.push(start);
    if (extrude && out.height > out.base) walls(out, ring, Math.sign(area) * (i ? -1 : 1));
  }
  // 最后写屋顶。俯视正交端深度相同时，顶部覆盖退化到轮廓的侧面。
  const indices = earcut(xy, holes);
  for (const index of indices) {
    const point = points[index];
    vertex(out, point, extrude ? out.height : point[2]);
  }
  return out;
}

/**
 * 递归分派同一要素的各个几何部件，保留其共同的拾取编号。
 * @param out 当前批次。
 * @param geometry GeoJSON 几何。
 * @param depth 集合嵌套层数，限制非法循环引用。
 * @returns 原批次。
 * @example appendGeometry(batch, feature.geometry)
 */
function appendGeometry(out: Batch, geometry: Geometry, depth = 0): Batch {
  if (depth > 64) {
    throw new GeoForgeError(GeoForgeErrorCode.GEOJSON_PARSE_FAILED, 'Too many nested collections.', { id: out.id });
  }
  switch (geometry.type) {
    case 'GeometryCollection':
      for (const part of geometry.geometries) appendGeometry(out, part, depth + 1);
      break;
    case 'Point':
    case 'MultiPoint':
      if (out.kind === 'circle' && out.half > 0) {
        const points = geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates;
        for (const point of points) {
          coordinate(point);
          for (let i = 0; i < CORNERS.length; i += 2) {
            vertex(out, point, point[2], out.color, CORNERS[i], CORNERS[i + 1], out.half);
          }
        }
      }
      break;
    case 'LineString':
      if (out.kind === 'line') stroke(out, geometry.coordinates);
      break;
    case 'MultiLineString':
      if (out.kind === 'line') for (const line of geometry.coordinates) stroke(out, line);
      break;
    case 'Polygon':
      polygon(out, geometry.coordinates);
      break;
    case 'MultiPolygon':
      for (const rings of geometry.coordinates) polygon(out, rings);
      break;
    default:
      throw new GeoForgeError(GeoForgeErrorCode.GEOJSON_PARSE_FAILED, 'Unknown geometry.', { id: out.id });
  }
  return out;
}

/**
 * 在数据发生变化时生成双投影三角形。返回数组可直接将所有权移交主线程。
 * @param features 来源要素，空几何和不匹配的图层类型保留编号但不生成三角形。
 * @param options 物理线宽、屏幕半径、颜色与 ID 起点。
 * @returns 紧密排布的 20 浮点顶点数组。
 * @stability experimental
 * @example buildUnifiedMesh(features, {kind: 'fill', color: '#aaccee', firstId: 1})
 */
export function buildUnifiedMesh(features: readonly Feature[], options: UnifiedMeshOptions): Float32Array {
  if (!Array.isArray(features) || !options || !['fill', 'fill-extrusion', 'circle', 'line', 'mesh'].includes(options.kind)
    || !Number.isInteger(options.firstId) || options.firstId < 1 || options.firstId > MAX_PICK_ID
    || options.firstId + features.length - 1 > MAX_PICK_ID) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid unified geometry batch.', {});
  }
  const color = colorOf(options.color);
  const initialSize = Math.max(1, Math.min(4096, features.length)) * 6 * UNIFIED_VERTEX_FLOATS;
  const out: Batch = {
    data: new Float32Array(initialSize), size: 0, xy: new Float64Array(2), xyz: new Float64Array(3),
    id: options.firstId, kind: options.kind, color, half: 0, base: 0, height: 0,
  };
  for (let i = 0; i < features.length; i++) {
    const feature = features[i];
    if (!feature?.geometry) continue;
    const style = feature.properties ?? {};
    out.id = options.firstId + i;
    out.color = style.color != null ? colorOf(style.color) : color;
    // 不读取其他图层的同名字段，避免道路名称、宽度污染点符号样式。
    if (out.kind === 'circle') out.half = scalar(style.radius ?? options.radius ?? 5, 'radius');
    if (out.kind === 'line') out.half = scalar(style.width ?? options.width ?? 1, 'width') / 2;
    if (out.kind === 'fill-extrusion') {
      out.base = scalar(style.base ?? options.base ?? 0, 'base', true);
      out.height = scalar(style.height ?? options.height ?? out.base, 'height', true);
      if (out.height < out.base) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Roof is below its base.', { id: out.id });
      }
    }
    try {
      appendGeometry(out, feature.geometry);
      if (options.selectionMarker && out.kind === 'fill-extrusion') {
        const g = feature.geometry;
        const ring = g.type === 'Polygon' ? g.coordinates[0] : g.type === 'MultiPolygon' ? g.coordinates[0]?.[0] : undefined;
        if (ring?.length) {
          // Centre the geographic footprint across the date line. Hide this symbol at building scales.
          let west = 0, east = 0, south = 90, north = -90;
          for (const p of ring) {
            const x = longitudeDelta(p[0] - ring[0][0]);
            east = Math.max(east, x); west = Math.min(west, x);
            south = Math.min(south, p[1]); north = Math.max(north, p[1]);
          }
          const centre: Position = [ring[0][0] + (west + east) / 2, (south + north) / 2];
          for (let k = 0; k < CORNERS.length; k += 2) {
            vertex(out, centre, out.height, out.color, CORNERS[k], CORNERS[k+1], 12);
            out.data[out.size - 2] = 3;
          }
        }
      }
    } catch (cause) {
      if (cause instanceof GeoForgeError) throw cause;
      throw new GeoForgeError(GeoForgeErrorCode.GEOJSON_PARSE_FAILED, 'Cannot build geometry.', { id: out.id },
        cause instanceof Error ? cause : undefined);
    }
  }
  return out.size === out.data.length ? out.data : out.data.slice(0, out.size);
}
