/** GeoJSON 源、样式与渲染命中共享过滤语义。 */
import type { Feature } from '../../core/src/types/feature.ts';
import type { FilterExpression } from '../../core/src/types/style-spec.ts';
import { createStyleEngine, type StyleEngine } from '../../scene/src/style-engine.ts';

/** 对应 MapLibre 默认半径，单位为 CSS 像素。 */
const DEFAULT_RADIUS = 5;
/** 旧版颜色与 CSS 颜色通道使用的 8 位满量程。 */
const BYTE = 255;
let engine: StyleEngine | undefined;

/**
 * 求值属性、缩放级别及文字量，复用场景样式引擎。
 * @param node 表达式或常量
 * @param feature 原要素
 * @param zoom 连续缩放级别
 * @returns 样式值
 * @example valueOf(['zoom'], feature, 8)
 */
function valueOf(node: unknown, feature: Feature, zoom: number): unknown {
  if (!Array.isArray(node) || typeof node[0] !== 'string') return node;
  if (node[0] === 'id') return feature.id;
  if (node[0] === 'geometry-type') return feature.geometry?.type.replace(/^Multi/, '');
  if (node[0] === 'step') {
    const input = valueOf(node[1], feature, zoom);
    if (typeof input !== 'number') return undefined;
    let output = node[2];
    for (let i = 3; i + 1 < node.length && input >= node[i]; i += 2) output = node[i + 1];
    return valueOf(output, feature, zoom);
  }
  engine ??= createStyleEngine();
  return engine.evaluate(node, { feature, zoom });
}

/**
 * 在同一语义下处理旧版属性过滤和表达式过滤，保留布尔短路。
 * @param feature 源对象中的要素
 * @param filter 样式过滤条件，未设置时全选
 * @param zoom 查询或绘制时的连续缩放级别
 * @returns 是否匹配
 * @example matchesGeoJSONFilter(feature, ['==', ['get', 'kind'], 'park'], 10)
 * @stability experimental
 */
export function matchesGeoJSONFilter(feature: Feature, filter: FilterExpression | null | undefined, zoom: number): boolean {
  if (filter == null) return true;
  if (!Array.isArray(filter)) return filter === true;
  // 运行时也接收从 JSON 解码的旧版操作符。
  const op: string = filter[0];
  const [, key, rhs] = filter;
  if (op === 'all' || op === 'any' || op === 'none') {
    for (let i = 1; i < filter.length; i++) {
      const match = matchesGeoJSONFilter(feature, filter[i] as FilterExpression, zoom);
      if (op === 'all' ? !match : match) return op === 'any';
    }
    return op !== 'any';
  }
  if (op === '!') return !matchesGeoJSONFilter(feature, key as FilterExpression, zoom);

  // 旧版操作数是属性名，表达式版用 get、id、geometry-type 或 zoom。
  const left = typeof key !== 'string' ? valueOf(key, feature, zoom)
    : key === '$id' ? feature.id : key === '$type' ? feature.geometry?.type.replace(/^Multi/, '')
    : feature.properties?.[key];
  if (op === 'has' || op === '!has') return (left !== undefined) === (op === 'has');
  const right = valueOf(rhs, feature, zoom);
  if (op === 'in' || op === '!in') {
    const found = Array.isArray(right) ? right.includes(left) : (filter as unknown[]).includes(left, 2);
    return found === (op === 'in');
  }

  if (op === '==') return left === right;
  if (op === '!=') return left !== right;
  if ((typeof left === 'number' && typeof right === 'number') || (typeof left === 'string' && typeof right === 'string')) {
    if (op === '<') return left < right;
    if (op === '<=') return left <= right;
    if (op === '>') return left > right;
    if (op === '>=') return left >= right;
  }
  return valueOf(filter, feature, zoom) === true;
}

/** 常见 CSS 颜色别名，透明通道与独立的 opacity 相乘。 */
const NAMES: Readonly<Record<string, string>> = {
  transparent: '#0000', black: '#000', white: '#fff', red: '#f00', green: '#008000', blue: '#00f',
  lime: '#0f0', yellow: '#ff0', cyan: '#0ff', aqua: '#0ff', magenta: '#f0f', fuchsia: '#f0f',
  orange: '#ffa500', purple: '#800080', navy: '#000080', pink: '#ffc0cb', gray: '#808080',
  grey: '#808080', silver: '#c0c0c0', teal: '#008080', maroon: '#800000', olive: '#808000',
};

/**
 * 保证颜色和透明度分量可送入预乘混合管线。
 * @param value 归一化通道
 * @returns 有限的 [0,1] 通道
 * @example unit(1.2)
 */
function unit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/**
 * 将 CSS hex、rgb(a) 或数值颜色数组写成 RGBA，缺省黑色。
 * @param out 实例数组
 * @param offset 颜色首分量下标
 * @param value 样式值
 * @param opacity 独立透明度
 * @returns 原实例数组
 * @example writeColor(out, 8, '#ff000080', 0.5)
 */
function writeColor(out: Float32Array, offset: number, value: unknown, opacity: number): Float32Array {
  let r = 0, g = 0, b = 0, a = 1;
  if (Array.isArray(value) && value.length >= 3) {
    const scale = Math.max(value[0], value[1], value[2]) > 1 ? BYTE : 1;
    r = value[0] / scale; g = value[1] / scale; b = value[2] / scale;
    a = value[3] ?? 1;
  } else if (typeof value === 'string') {
    const key = value.trim().toLowerCase();
    const color = Object.hasOwn(NAMES, key) ? NAMES[key] : key;
    if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(color)) {
      const digits = color.length <= 5 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1);
      r = parseInt(digits.slice(0, 2), 16) / BYTE;
      g = parseInt(digits.slice(2, 4), 16) / BYTE;
      b = parseInt(digits.slice(4, 6), 16) / BYTE;
      if (digits.length === 8) a = parseInt(digits.slice(6), 16) / BYTE;
    } else if (/^rgba?\(.*\)$/.test(color)) {
      const parts = color.slice(color.indexOf('(') + 1, -1).trim().split(/[,\s/]+/);
      const channels = parts.map((s, i) => parseFloat(s) / (s.endsWith('%') ? 100 : i === 3 ? 1 : BYTE));
      [r, g, b, a = 1] = channels;
    }
  }
  out[offset] = unit(r); out[offset + 1] = unit(g); out[offset + 2] = unit(b);
  out[offset + 3] = unit(a) * unit(opacity);
  return out;
}

/**
 * 一次求值写入圆点半径、描边、填充色和描边色。透明成分由命中测试直接复用。
 * @param out 实例数组
 * @param offset 实例起始浮点下标
 * @param paint 图层属性
 * @param feature 当前要素
 * @param zoom 连续缩放级别
 * @returns 原实例数组
 * @example writeCircleStyle(out, 0, paint, feature, 8)
 * @stability internal
 */
export function writeCircleStyle(out: Float32Array, offset: number, paint: ReadonlyMap<string, unknown>, feature: Feature, zoom: number): Float32Array {
  const radius = valueOf(paint.get('circle-radius'), feature, zoom) ?? DEFAULT_RADIUS;
  const stroke = valueOf(paint.get('circle-stroke-width'), feature, zoom) ?? 0;
  out[offset + 4] = typeof radius === 'number' && Number.isFinite(Math.fround(radius)) ? Math.max(0, radius) : 0;
  out[offset + 5] = typeof stroke === 'number' && Number.isFinite(Math.fround(stroke)) ? Math.max(0, stroke) : 0;

  const fillOpacity = valueOf(paint.get('circle-opacity'), feature, zoom) ?? 1;
  const strokeOpacity = valueOf(paint.get('circle-stroke-opacity'), feature, zoom) ?? 1;
  writeColor(out, offset + 8, valueOf(paint.get('circle-color'), feature, zoom), Number(fillOpacity));
  return writeColor(out, offset + 12, valueOf(paint.get('circle-stroke-color'), feature, zoom), Number(strokeOpacity));
}
