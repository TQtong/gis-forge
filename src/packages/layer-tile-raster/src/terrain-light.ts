/** 2.5D 地表方向光。LightSpec 中的角度只在配置变更时换算。 */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { LightSpec } from '../../core/src/types/style-spec.ts';

/** 方向光的默认极坐标，与 L0 LightSpec 约定一致。 */
const DEFAULT_POSITION = [1.15, 210, 30] as const;
const DEG_TO_RAD = Math.PI / 180;
/** CSS 八位通道的最大值。 */
const CHANNEL_MAX = 255;
/** CSS RGB 百分数满量程。 */
const PERCENT = 100;

/** CSS 命名颜色，直接在 CPU 解析，避免依赖页面样式及 DOM。 */
const NAMED_COLORS: Readonly<Record<string, string>> = {
  aliceblue:'f0f8ff', antiquewhite:'faebd7', aqua:'00ffff', aquamarine:'7fffd4', azure:'f0ffff',
  beige:'f5f5dc', bisque:'ffe4c4', black:'000000', blanchedalmond:'ffebcd', blue:'0000ff',
  blueviolet:'8a2be2', brown:'a52a2a', burlywood:'deb887', cadetblue:'5f9ea0', chartreuse:'7fff00',
  chocolate:'d2691e', coral:'ff7f50', cornflowerblue:'6495ed', cornsilk:'fff8dc', crimson:'dc143c', cyan:'00ffff',
  darkblue:'00008b', darkcyan:'008b8b', darkgoldenrod:'b8860b', darkgray:'a9a9a9', darkgreen:'006400',
  darkkhaki:'bdb76b', darkmagenta:'8b008b', darkolivegreen:'556b2f', darkorange:'ff8c00', darkorchid:'9932cc',
  darkred:'8b0000', darksalmon:'e9967a', darkseagreen:'8fbc8f', darkslateblue:'483d8b', darkslategray:'2f4f4f',
  darkturquoise:'00ced1', darkviolet:'9400d3', deeppink:'ff1493', deepskyblue:'00bfff', dimgray:'696969',
  dodgerblue:'1e90ff', firebrick:'b22222', floralwhite:'fffaf0', forestgreen:'228b22', fuchsia:'ff00ff',
  gainsboro:'dcdcdc', ghostwhite:'f8f8ff', gold:'ffd700', goldenrod:'daa520', gray:'808080', green:'008000',
  greenyellow:'adff2f', honeydew:'f0fff0', hotpink:'ff69b4', indianred:'cd5c5c', indigo:'4b0082', ivory:'fffff0',
  khaki:'f0e68c', lavender:'e6e6fa', lavenderblush:'fff0f5', lawngreen:'7cfc00', lemonchiffon:'fffacd',
  lightblue:'add8e6', lightcoral:'f08080', lightcyan:'e0ffff', lightgoldenrodyellow:'fafad2', lightgray:'d3d3d3',
  lightgreen:'90ee90', lightpink:'ffb6c1', lightsalmon:'ffa07a', lightseagreen:'20b2aa', lightskyblue:'87cefa',
  lightslategray:'778899', lightsteelblue:'b0c4de', lightyellow:'ffffe0', lime:'00ff00', limegreen:'32cd32',
  linen:'faf0e6', magenta:'ff00ff', maroon:'800000', mediumaquamarine:'66cdaa', mediumblue:'0000cd',
  mediumorchid:'ba55d3', mediumpurple:'9370db', mediumseagreen:'3cb371', mediumslateblue:'7b68ee',
  mediumspringgreen:'00fa9a', mediumturquoise:'48d1cc', mediumvioletred:'c71585', midnightblue:'191970',
  mintcream:'f5fffa', mistyrose:'ffe4e1', moccasin:'ffe4b5', navajowhite:'ffdead', navy:'000080',
  oldlace:'fdf5e6', olive:'808000', olivedrab:'6b8e23', orange:'ffa500', orangered:'ff4500', orchid:'da70d6',
  palegoldenrod:'eee8aa', palegreen:'98fb98', paleturquoise:'afeeee', palevioletred:'db7093', papayawhip:'ffefd5',
  peachpuff:'ffdab9', peru:'cd853f', pink:'ffc0cb', plum:'dda0dd', powderblue:'b0e0e6', purple:'800080',
  rebeccapurple:'663399', red:'ff0000', rosybrown:'bc8f8f', royalblue:'4169e1', saddlebrown:'8b4513',
  salmon:'fa8072', sandybrown:'f4a460', seagreen:'2e8b57', seashell:'fff5ee', sienna:'a0522d', silver:'c0c0c0',
  skyblue:'87ceeb', slateblue:'6a5acd', slategray:'708090', snow:'fffafa', springgreen:'00ff7f', steelblue:'4682b4',
  tan:'d2b48c', teal:'008080', thistle:'d8bfd8', tomato:'ff6347', transparent:'00000000', turquoise:'40e0d0',
  violet:'ee82ee', wheat:'f5deb3', white:'ffffff', whitesmoke:'f5f5f5', yellow:'ffff00', yellowgreen:'9acd32',
};

/** 由宿主分发到各影像表面的不可变方向光。 */
export interface TerrainLight {
  /** 为 true 时在每帧将屏幕方位角旋转至地图方位角。 */
  readonly viewport: boolean;
  /** 顺时针方位角，弧度。 */
  readonly azimuth: number;
  /** 光源水平单位分量。 */
  readonly horizontal: number;
  /** 光源竖直单位分量。 */
  readonly up: number;
  /** sRGB 归一化颜色及与 alpha 合并的强度。 */
  readonly colorIntensity: readonly [number, number, number, number];
}

/**
 * 拒绝无效光照，保留原配置和 GPU 参数。
 * @param field 字段名称
 * @param value 被拒绝的输入
 * @returns 不返回
 * @example invalid('position', [0, 1, 2])
 */
function invalid(field: string, value: unknown): never {
  throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid light.' + field, { value });
}

/**
 * 读取 CSS 数字或百分比，并按颜色通道范围裁切。
 * @param token CSS 分量
 * @param scale 数字满量程
 * @returns [0, 1] 内的浮点数
 * @example channel('50%', 255)
 */
function channel(token: string, scale: number): number {
  if (!/^[+-]?(?:\d*\.?\d+)(?:e[+-]?\d+)?%?$/.test(token)) invalid('color', token);
  const value = parseFloat(token) / (token.endsWith('%') ? PERCENT : scale);
  if (!Number.isFinite(value)) invalid('color', token);
  return Math.min(1, Math.max(0, value));
}

/**
 * 处理命名颜色、hex、rgb(a) 和 hsl(a)，保留独立的透明度。
 * @param value 绝对 CSS 颜色
 * @returns 归一化 RGBA
 * @example parseColor('rgb(255 128 0 / 50%)')
 */
function parseColor(value: string): [number, number, number, number] {
  if (typeof value !== 'string') invalid('color', value);
  const name = value.trim().toLowerCase().replace('grey', 'gray');
  const color = Object.hasOwn(NAMED_COLORS, name) ? '#' + NAMED_COLORS[name] : name;
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(color)) {
    const hex = color.length <= 5 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1);
    return [parseInt(hex.slice(0, 2), 16) / CHANNEL_MAX, parseInt(hex.slice(2, 4), 16) / CHANNEL_MAX,
      parseInt(hex.slice(4, 6), 16) / CHANNEL_MAX, hex.length === 8 ? parseInt(hex.slice(6), 16) / CHANNEL_MAX : 1];
  }
  const match = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(color);
  if (!match) invalid('color', value);
  const body = match[2].trim();
  const [components, alpha, extra] = body.split('/');
  const comma = components.includes(',');
  const parts = comma ? components.split(',').map(part => part.trim()) : components.trim().split(/\s+/);
  if (extra !== undefined || (comma && alpha !== undefined) || (!comma && parts.length !== 3)) invalid('color', value);
  const alphaText = comma && parts.length === 4 ? parts.pop() : alpha?.trim();
  if (parts.length !== 3) invalid('color', value);
  const a = alphaText === undefined ? 1 : channel(alphaText, 1);
  if (match[1] === 'rgb') return [channel(parts[0], CHANNEL_MAX), channel(parts[1], CHANNEL_MAX), channel(parts[2], CHANNEL_MAX), a];

  const angle = /^([+-]?(?:\d*\.?\d+)(?:e[+-]?\d+)?)(deg|rad|turn|grad)?$/.exec(parts[0]);
  if (!angle || !parts[1].endsWith('%') || !parts[2].endsWith('%')) invalid('color', value);
  const degrees = Number(angle[1]) * (angle[2] === 'turn' ? 360 : angle[2] === 'rad' ? 1 / DEG_TO_RAD : angle[2] === 'grad' ? 0.9 : 1);
  if (!Number.isFinite(degrees)) invalid('color', value);
  // HSL 色相周期拆成 12 段，三个通道依次偏移 0、8、4 段。
  const hue = ((degrees % 360) + 360) % 360 / 30;
  const s = channel(parts[1], 1), l = channel(parts[2], 1);
  const amplitude = s * Math.min(l, 1 - l);
  const rgb = [0, 8, 4].map(offset => {
    const k = (hue + offset) % 12;
    return l - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
  return [rgb[0], rgb[1], rgb[2], a];
}

/**
 * 在地图修改状态前验证方向光并转换为统一地表的参数。
 * @param light 包含全部或部分字段的光照规格
 * @returns 可供各影像层共享的只读光照快照
 * @example resolveTerrainLight({ anchor: 'viewport', position: [1.15, 90, 45] })
 * @stability internal
 */
export function resolveTerrainLight(light: LightSpec): TerrainLight {
  if (!light || typeof light !== 'object' || Array.isArray(light)) invalid('spec', light);
  const { anchor = 'viewport', position = DEFAULT_POSITION, intensity = 0.5, color = '#ffffff' } = light;
  if (anchor !== 'map' && anchor !== 'viewport') invalid('anchor', anchor);
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) invalid('intensity', intensity);
  if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)
    || !(position[0] >= 1 && position[1] >= 0 && position[1] < 360 && position[2] >= 0 && position[2] <= 90)) {
    invalid('position', position);
  }

  // LightSpec 是方向光，径向距离在单位化后抵消，不做点光源距离衰减。
  const polar = position[2] * DEG_TO_RAD;
  const rgba = parseColor(color);
  rgba[3] *= intensity;
  return Object.freeze({ viewport: anchor === 'viewport', azimuth: position[1] * DEG_TO_RAD,
    horizontal: Math.sin(polar), up: Math.cos(polar), colorIntensity: Object.freeze(rgba) });
}
