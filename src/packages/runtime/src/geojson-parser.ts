// L3 Worker 任务。解析时同时建立点到要素的映射，图层无需再遍历坐标树。
// 直接按子模块导入 L0 错误与共享类型，避免 Worker 启动加载整棵 core 桶文件。
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { Feature, FeatureCollection } from '../../core/src/types/feature.ts';
import type { Geometry, LinearRing, Position } from '../../core/src/types/geometry.ts';

/** 可由 Worker 传回的标准要素集合及圆点图层的双精度点索引。 */
export interface ParsedGeoJSON extends FeatureCollection {
  /** 每三项依次为 features 零基下标、经度（度）、纬度（度）。 */
  readonly circlePoints: Float64Array;
}

/** 限制集合与属性的递归层数，避免内联循环引用或深层 JSON 耗尽调用栈。 */
const MAX_DEPTH = 64;
/** L0 Position 的经纬度范围，单位为度。 */
const MAX_LONGITUDE = 180;
/** 南北极坐标合法，投影裁剪交由渲染端执行。 */
const MAX_LATITUDE = 90;
/** 折线至少有两个端点。 */
const MIN_LINE_POINTS = 2;
/** 线性环至少有三个顶点和一个闭合点。 */
const MIN_RING_POINTS = 4;

/**
 * 在消息和上下文中都记录出错路径，便于 Worker 消息接收方定位数据。
 * @param path 从根节点开始的字段路径。
 * @param reason 输入不合法的原因。
 * @param cause 底层解码异常。
 * @returns 总是抛出结构化解析错误。
 * @example invalid('$.coordinates', '位置无效')
 */
function invalid(path: string, reason: string, cause?: Error): never {
  throw new GeoForgeError(GeoForgeErrorCode.GEOJSON_PARSE_FAILED, `GeoJSON ${path}: ${reason}`, { path }, cause);
}

/**
 * 检查 JSON 对象，排除数组、时间对象和其他自定义实例。
 * @param value 未校验的值。
 * @param path 字段路径。
 * @returns 可按字段读取的对象。
 * @example readObject({ type: 'Point' }, '$')
 */
function readObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, '应为对象');
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) invalid(path, '应为普通 JSON 对象');
  return value as Record<string, unknown>;
}

/**
 * 逐项解码数组。索引循环也会访问稀疏数组的空位，避免无效坐标漏检。
 * @param value 原始数组。
 * @param path 数组路径。
 * @param minLength 允许的最小元素数。
 * @param read 单个元素的解码器。
 * @returns 已校验的独立数组。
 * @example readArray([[0, 0]], '$.coordinates', 0, readPosition)
 */
function readArray<T>(value: unknown, path: string, minLength: number, read: (item: unknown, location: string) => T): T[] {
  if (!Array.isArray(value) || value.length < minLength) invalid(path, `应为至少包含 ${minLength} 项的数组`);
  const result: T[] = [];
  for (let i = 0; i < value.length; i++) result.push(read(value[i], `${path}[${i}]`));
  return result;
}

/**
 * 复制并验证内联属性，使本地执行与 Worker 返回数据具有相同的值语义。
 * @param value 属性值。
 * @param path 字段路径。
 * @param depth 当前嵌套深度。
 * @returns 仅含 JSON 数据的副本。
 * @example copyProperty([1, null], '$.properties.values', 1)
 */
function copyProperty(value: unknown, path: string, depth: number): unknown {
  if (depth > MAX_DEPTH) invalid(path, '属性嵌套过深或存在循环引用');
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    return readArray(value, path, 0, (item, location) => copyProperty(item, location, depth + 1));
  }

  // fromEntries 把 "__proto__" 当普通数据键，避免改变返回对象的原型。
  const record = readObject(value, path);
  return Object.fromEntries(Object.entries(record).map(([key, item]) =>
    [key, copyProperty(item, `${path}.${key}`, depth + 1)],
  ));
}

/**
 * 读取二维或三维位置，保留原始双精度与负海拔。
 * @param value 坐标元组。
 * @param path 位置路径。
 * @returns L0 经纬度及可选海拔。
 * @example readPosition([180, 90, -1], '$.coordinates')
 */
function readPosition(value: unknown, path: string): Position {
  if (!Array.isArray(value) || (value.length !== 2 && value.length !== 3)) invalid(path, '位置必须为二维或三维');
  const [lon, lat, altitude] = value;
  if (!Number.isFinite(lon) || Math.abs(lon) > MAX_LONGITUDE) invalid(`${path}[0]`, '经度超出范围或非有限数');
  if (!Number.isFinite(lat) || Math.abs(lat) > MAX_LATITUDE) invalid(`${path}[1]`, '纬度超出范围或非有限数');
  if (value.length === 2) return [lon, lat];
  if (!Number.isFinite(altitude)) invalid(`${path}[2]`, '海拔应为有限数');
  return [lon, lat, altitude];
}

/**
 * 验证折线的最小长度和每个顶点。
 * @param value 原始折线。
 * @param path 折线路径。
 * @returns 保持顺序的折线顶点。
 * @example readLine([[0, 0], [1, 1]], '$.coordinates')
 */
function readLine(value: unknown, path: string): Position[] {
  return readArray(value, path, MIN_LINE_POINTS, readPosition);
}

/**
 * 验证外环和所有内环，闭合要求包括可选海拔。
 * @param value 原始多边形。
 * @param path 多边形路径。
 * @returns 保留原始方向的线性环。
 * @example readPolygon([[[0, 0], [1, 0], [0, 1], [0, 0]]], '$.coordinates')
 */
function readPolygon(value: unknown, path: string): LinearRing[] {
  return readArray(value, path, 1, (item, location) => {
    const ring = readArray(item, location, MIN_RING_POINTS, readPosition);
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1] || first[2] !== last[2]) invalid(location, '线性环未闭合');
    return ring;
  });
}

/**
 * 读取七种 L0 几何，集合内的所有点均关联顶层要素。
 * @param value 几何对象。
 * @param path 几何路径。
 * @param featureIndex 输出要素下标。
 * @param points 接收所有 Point 和 MultiPoint 的三元组。
 * @param depth 当前集合嵌套深度。
 * @returns 独立的 L0 几何对象。
 * @example readGeometry({ type: 'Point', coordinates: [1, 2] }, '$', 0, [])
 */
function readGeometry(value: unknown, path: string, featureIndex: number, points: number[], depth = 0): Geometry {
  if (depth > MAX_DEPTH) invalid(path, '几何集合嵌套过深或存在循环引用');
  const { type, coordinates, geometries } = readObject(value, path);
  const coordsPath = `${path}.coordinates`;
  switch (type) {
    case 'Point': {
      const point = readPosition(coordinates, coordsPath);
      points.push(featureIndex, point[0], point[1]);
      return { type, coordinates: point };
    }
    case 'MultiPoint': {
      const positions = readArray(coordinates, coordsPath, 0, readPosition);
      for (const point of positions) points.push(featureIndex, point[0], point[1]);
      return { type, coordinates: positions };
    }
    // 折线和面顶点仅构成边界，不能混入圆点索引。
    case 'LineString':
      return { type, coordinates: readLine(coordinates, coordsPath) };
    case 'MultiLineString':
      return { type, coordinates: readArray(coordinates, coordsPath, 0, readLine) };
    case 'Polygon':
      return { type, coordinates: readPolygon(coordinates, coordsPath) };
    case 'MultiPolygon':
      return { type, coordinates: readArray(coordinates, coordsPath, 0, readPolygon) };
    case 'GeometryCollection':
      return {
        type,
        geometries: readArray(geometries, `${path}.geometries`, 0, (item, location) =>
          readGeometry(item, location, featureIndex, points, depth + 1)),
      };
    default:
      return invalid(`${path}.type`, '不支持的几何类型');
  }
}

/**
 * 追加有空间位置的要素，空几何不占用结果下标。
 * @param value 原始要素。
 * @param path 要素路径。
 * @param features 接收已校验的要素。
 * @param points 接收点索引。
 * @returns 无返回值。
 * @example appendFeature({ type: 'Feature', properties: null, geometry: null }, '$', [], [])
 */
function appendFeature(value: unknown, path: string, features: Feature[], points: number[]): void {
  const { type, id, properties, geometry } = readObject(value, path);
  if (type !== 'Feature') invalid(`${path}.type`, '应为 Feature');
  if (id !== undefined && typeof id !== 'string' && (typeof id !== 'number' || !Number.isFinite(id))) {
    invalid(`${path}.id`, '标识应为字符串或有限数');
  }

  // 与图层原有行为一致，缺省或 null 属性归一为空对象。
  const propertyPath = `${path}.properties`;
  const data = properties == null ? {} : readObject(copyProperty(properties, propertyPath, 0), propertyPath);
  if (geometry === null) return;
  const shape = readGeometry(geometry, `${path}.geometry`, features.length, points);
  const feature = { type, geometry: shape, properties: data } as const;
  features.push(id === undefined ? feature : { ...feature, id });
}

/**
 * 从 UTF-8 字节、JSON 文本或内联对象解析要素并建立圆点索引。
 * @param input FeatureCollection、Feature 或任一 L0 Geometry 的数据。
 * @returns 可直接传回图层的要素与 Float64 三元组索引。
 * @throws GeoForgeError 遇到不合法数据时以 GEOJSON_PARSE_FAILED 终止整批解析。
 * @stability internal
 * @example parseGeoJSON({ type: 'Point', coordinates: [116.4, 39.9] })
 */
export function parseGeoJSON(input: unknown): ParsedGeoJSON {
  try {
    // 禁止用替换字符掩盖非法 UTF-8。文本入口同样接受文件开头的 BOM。
    const decoded = input instanceof ArrayBuffer ? new TextDecoder('utf-8', { fatal: true }).decode(input) : input;
    const value: unknown = typeof decoded === 'string' ? JSON.parse(decoded.replace(/^\uFEFF/, '')) : decoded;
    const root = readObject(value, '$');
    const features: Feature[] = [];
    const points: number[] = [];

    if (root.type === 'FeatureCollection') {
      if (!Array.isArray(root.features)) invalid('$.features', '应为要素数组');
      for (let i = 0; i < root.features.length; i++) {
        appendFeature(root.features[i], `$.features[${i}]`, features, points);
      }
    } else if (root.type === 'Feature') {
      appendFeature(root, '$', features, points);
    } else {
      // 裸几何也保留一个要素槽，嵌套多点仍可回查同一份原始几何。
      features.push({ type: 'Feature', geometry: readGeometry(root, '$', 0, points), properties: {} });
    }
    return { type: 'FeatureCollection', features, circlePoints: new Float64Array(points) };
  } catch (error) {
    if (error instanceof GeoForgeError && error.code === GeoForgeErrorCode.GEOJSON_PARSE_FAILED) throw error;
    return invalid('$', '输入解码或解析失败', error instanceof Error ? error : undefined);
  }
}
