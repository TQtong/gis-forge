/**
 * @file 多源地图服务与三维地形数据源目录、自定义服务校验器及 SDK 代码生成器。
 * 供 Examples Lab 与 Live Studio Workbench 共享，保证服务预设、协议参数与生成代码完全一致。
 */

import { DEFAULT_TERRAIN_URL } from '../scenes.ts';
import type { StudioLocale, StudioViewMode } from '../types.ts';

// ===================== 常量定义 =====================

/** AWS 公开托管的全球 Terrarium RGB PNG 高程瓦片服务（CORS 开放，z0–z15）。 */
export const AWS_TERRARIUM_DEM_URL =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

/** 默认激活的在线卫星影像服务 ID。 */
export const DEFAULT_IMAGERY_SERVICE_ID = 'esri-imagery';

/** 默认激活的三维地形服务 ID。 */
export const DEFAULT_TERRAIN_SERVICE_ID = 'ugis-quantized-mesh';

/** 默认聚焦的山地地标 ID（华山）。 */
export const DEFAULT_LANDMARK_ID = 'huashan';

/** 合法栅格/地形最大缩放级别上限。 */
const MAX_ALLOWED_TILE_ZOOM = 22;

// ===================== 共享类型契约 =====================

/** 栅格底图服务的协议标签。 */
export type ImageryServiceProtocol = 'ArcGIS REST' | 'XYZ' | 'TMS' | 'Geographic TMS' | 'WMTS';

/** 单个可切换栅格地图服务的完整描述。 */
export interface ImageryServicePreset {
  /** 服务唯一标识。 */
  readonly id: string;
  /** 中文展示名称。 */
  readonly nameZh: string;
  /** 英文展示名称（严禁包含 CJK 字符）。 */
  readonly nameEn: string;
  /** 服务协议标识。 */
  readonly protocol: ImageryServiceProtocol;
  /** 瓦片 URL 模板；离线本地源可为空串，按部署 `baseUrl` 动态拼接。 */
  readonly url: string;
  /** 瓦片投影方案。 */
  readonly scheme: 'webmercator' | 'geographic';
  /** 是否启用 TMS 南起行号翻转。 */
  readonly tmsFlipY: boolean;
  /** 数据源支持的最大缩放级别（[0, 22]）。 */
  readonly maxzoom: number;
  /** 版权/数据归属文本。 */
  readonly attribution: string;
  /** 版权方主页链接（可选）。 */
  readonly attributionUrl?: string;
  /** 是否为随站点打包的离线本地底图（无需网络）。 */
  readonly offlineReady?: boolean;
  /** 中文简短说明。 */
  readonly descZh: string;
  /** 英文简短说明（严禁包含 CJK 字符）。 */
  readonly descEn: string;
}

/** 地形高程数据源协议类型。 */
export type TerrainServiceKind = 'cesium-terrain' | 'raster-dem' | 'none';

/** 单个可切换三维地形数据源的完整描述。 */
export interface TerrainServicePreset {
  /** 地形源唯一标识。 */
  readonly id: string;
  /** 底层引擎地形图层类型；`'none'` 表示关闭起伏使用平滑 WGS84 椭球面。 */
  readonly kind: TerrainServiceKind;
  /** 中文展示名称。 */
  readonly nameZh: string;
  /** 英文展示名称（严禁包含 CJK 字符）。 */
  readonly nameEn: string;
  /** 协议或格式标签。 */
  readonly protocol: string;
  /** 服务根地址（Quantized-Mesh）或 PNG 瓦片 URL 模板（Raster DEM）。 */
  readonly url: string;
  /** 仅 `raster-dem` 生效的 RGB 编码公式。 */
  readonly encoding?: 'terrarium' | 'mapbox';
  /** 数据源最小有效缩放级别。 */
  readonly minzoom?: number;
  /** 数据源最大有效缩放级别。 */
  readonly maxzoom?: number;
  /** 是否启用 TMS 行号翻转（仅 `raster-dem`）。 */
  readonly tmsFlipY?: boolean;
  /** 数据来源归属说明。 */
  readonly attribution: string;
  /** 中文简短说明。 */
  readonly descZh: string;
  /** 英文简短说明（严禁包含 CJK 字符）。 */
  readonly descEn: string;
}

/** 适合对比不同底图服务与 3D 地形数据的典型山地地标视点。 */
export interface TerrainLandmarkPreset {
  /** 地标唯一标识。 */
  readonly id: string;
  /** 中文名称。 */
  readonly nameZh: string;
  /** 英文名称。 */
  readonly nameEn: string;
  /** 中文所在区域。 */
  readonly regionZh: string;
  /** 英文所在区域。 */
  readonly regionEn: string;
  /** 中心经纬度 `[lon, lat]`（度）。 */
  readonly center: readonly [number, number];
  /** 推荐缩放级别。 */
  readonly zoom: number;
  /** 推荐俯仰角（度）。 */
  readonly pitch: number;
  /** 推荐方位角（度）。 */
  readonly bearing: number;
  /** 主峰参考海拔（米）。 */
  readonly peakElevationM: number;
}

/** 用户自定义栅格地图服务输入参数。 */
export interface CustomRasterServiceInput {
  /** 可选自定义名称。 */
  readonly name?: string;
  /** 瓦片 URL 模板（需包含 `{z}`、`{x}`、`{y}` 或 `{-y}`，或 `{quadkey}`）。 */
  readonly url: string;
  /** 瓦片投影方案，默认 `'webmercator'`。 */
  readonly scheme?: 'webmercator' | 'geographic';
  /** 是否启用 TMS 行号翻转，默认 `false`。 */
  readonly tmsFlipY?: boolean;
  /** 最大缩放级别，默认 `19`。 */
  readonly maxzoom?: number;
}

/** 用户自定义三维地形数据源输入参数。 */
export interface CustomTerrainServiceInput {
  /** 可选自定义名称。 */
  readonly name?: string;
  /** 地形协议类型。 */
  readonly kind: 'cesium-terrain' | 'raster-dem';
  /** 服务根地址或 DEM 瓦片 URL 模板。 */
  readonly url: string;
  /** 仅 `raster-dem` 生效的编码类型，默认 `'terrarium'`。 */
  readonly encoding?: 'terrarium' | 'mapbox';
  /** 最大缩放级别，默认 `15`（raster-dem）或 `14`（cesium-terrain）。 */
  readonly maxzoom?: number;
  /** 是否启用 TMS 行号翻转（仅 `raster-dem`）。 */
  readonly tmsFlipY?: boolean;
}

/** 校验结果辨识联合类型。 */
export type ServiceValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errorZh: string; readonly errorEn: string };

// ===================== 预置服务目录 =====================

/**
 * 内置多源栅格地图服务列表。
 * 所有在线模板均使用具体 CORS 开放域名，不依赖 `{s}` 子域展开，确保 `UnifiedRaster` 零配置直连。
 */
export const IMAGERY_SERVICE_PRESETS: readonly ImageryServicePreset[] = [
  {
    id: 'esri-imagery',
    nameZh: 'Esri 全球卫星影像',
    nameEn: 'Esri World Imagery',
    protocol: 'ArcGIS REST',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    scheme: 'webmercator',
    tmsFlipY: false,
    maxzoom: 19,
    attribution: 'Esri World Imagery',
    attributionUrl: 'https://www.esri.com/',
    descZh: '高分辨率全球航拍与卫星正射影像（ArcGIS REST `{z}/{y}/{x}`）',
    descEn: 'High-resolution global satellite and aerial imagery (ArcGIS REST `{z}/{y}/{x}`)',
  },
  {
    id: 'osm-standard',
    nameZh: 'OpenStreetMap 路网',
    nameEn: 'OpenStreetMap Standard',
    protocol: 'XYZ',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    scheme: 'webmercator',
    tmsFlipY: false,
    maxzoom: 19,
    attribution: 'OpenStreetMap',
    attributionUrl: 'https://www.openstreetmap.org/copyright',
    descZh: '标准 OSM 开放街道栅格瓦片（XYZ `{z}/{x}/{y}.png`）',
    descEn: 'Standard OpenStreetMap cartographic tiles (XYZ `{z}/{x}/{y}.png`)',
  },
  {
    id: 'esri-topo',
    nameZh: 'Esri 全球地形图',
    nameEn: 'Esri World Topo',
    protocol: 'ArcGIS REST',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    scheme: 'webmercator',
    tmsFlipY: false,
    maxzoom: 19,
    attribution: 'Esri World Topo Map',
    attributionUrl: 'https://www.esri.com/',
    descZh: '含等高线、水系与地貌晕渲的多尺度地形专题底图',
    descEn: 'Multi-scale topographic basemap with contours, hydrology, and land cover',
  },
  {
    id: 'carto-dark',
    nameZh: 'CARTO 暗色政务',
    nameEn: 'CARTO Dark Matter',
    protocol: 'XYZ',
    url: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
    scheme: 'webmercator',
    tmsFlipY: false,
    maxzoom: 19,
    attribution: 'CARTO / OSM',
    attributionUrl: 'https://carto.com/attributions',
    descZh: '低饱和度深色底图，突出山体光影与叠加专题数据',
    descEn: 'Low-contrast dark basemap tailored for relief shading and data overlays',
  },
  {
    id: 'carto-voyager',
    nameZh: 'CARTO 清爽浅色',
    nameEn: 'CARTO Voyager',
    protocol: 'XYZ',
    url: 'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
    scheme: 'webmercator',
    tmsFlipY: false,
    maxzoom: 19,
    attribution: 'CARTO / OSM',
    attributionUrl: 'https://carto.com/attributions',
    descZh: '高可读性浅色综合地图服务，适合城市与山地地名核对',
    descEn: 'Crisp light-theme reference map for readable place names and elevation checks',
  },
  {
    id: 'esri-hillshade',
    nameZh: 'Esri 全球山影底图',
    nameEn: 'Esri World Hillshade',
    protocol: 'ArcGIS REST',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
    scheme: 'webmercator',
    tmsFlipY: false,
    maxzoom: 16,
    attribution: 'Esri World Hillshade',
    attributionUrl: 'https://www.esri.com/',
    descZh: '纯灰阶地貌渲染底图，直观检视三维地形网格起伏精度',
    descEn: 'Monochrome shaded-relief service ideal for inspecting 3D terrain geometry accuracy',
  },
  {
    id: 'natural-earth-offline',
    nameZh: 'Natural Earth II 离线本地',
    nameEn: 'Natural Earth II (Local)',
    protocol: 'Geographic TMS',
    url: '',
    scheme: 'geographic',
    tmsFlipY: true,
    maxzoom: 2,
    attribution: 'Natural Earth II',
    attributionUrl: 'https://www.naturalearthdata.com/',
    offlineReady: true,
    descZh: '随站点打包的本地 WGS84 Geographic TMS 底图，完全断网也可秒开',
    descEn: 'Bundled offline WGS84 Geographic TMS imagery for instant zero-network display',
  },
];

/**
 * 内置三维地形高程数据源列表。
 * 支持在同一 WebGPU GPU 顶点位移管线上实时热切换不同协议的高程服务与平滑椭球对照态。
 */
export const TERRAIN_SERVICE_PRESETS: readonly TerrainServicePreset[] = [
  {
    id: 'ugis-quantized-mesh',
    kind: 'cesium-terrain',
    nameZh: 'UGIS 全球 Quantized-Mesh 1.0',
    nameEn: 'UGIS Quantized-Mesh 1.0',
    protocol: 'Quantized-Mesh 1.0',
    url: DEFAULT_TERRAIN_URL,
    minzoom: 0,
    maxzoom: 14,
    attribution: 'UGIS Quantized-Mesh Terrain',
    descZh: 'Cesium 量化三角网流式地形协议（EPSG:4326 TMS，含高精度山脊线）',
    descEn: 'Streaming Quantized-Mesh 1.0 terrain tiles (EPSG:4326 TMS with ridge fidelity)',
  },
  {
    id: 'aws-terrarium-dem',
    kind: 'raster-dem',
    nameZh: 'AWS Terrarium 全球 RGB DEM',
    nameEn: 'AWS Terrarium Global DEM',
    protocol: 'Terrarium RGB PNG',
    url: AWS_TERRARIUM_DEM_URL,
    encoding: 'terrarium',
    minzoom: 0,
    maxzoom: 15,
    tmsFlipY: false,
    attribution: 'Mapzen / AWS Terrain Tiles',
    descZh: '公开全球 Terrarium PNG 栅格高程服务（纯 TS 解码，Web Mercator z0–z15）',
    descEn: 'Open global Terrarium RGB PNG elevation tiles (pure TS decode, Web Mercator z0–z15)',
  },
  {
    id: 'flat-ellipsoid',
    kind: 'none',
    nameZh: '关闭地形（平滑 WGS84 椭球）',
    nameEn: 'Terrain Off (Flat Ellipsoid)',
    protocol: 'WGS84 Ellipsoid',
    url: '',
    attribution: 'WGS84 Reference Ellipsoid',
    descZh: '卸载高程图层以对比纯平 WGS84 椭球面与三维地形起伏差异',
    descEn: 'Disable elevation displacement to compare the flat WGS84 ellipsoid against 3D relief',
  },
];

/**
 * 典型起伏地形观测点目录（华山、富士山、马特洪峰、科罗拉多大峡谷）。
 */
export const TERRAIN_LANDMARKS: readonly TerrainLandmarkPreset[] = [
  {
    id: 'huashan',
    nameZh: '华山险峰',
    nameEn: 'Mount Hua',
    regionZh: '中国 · 陕西秦岭',
    regionEn: 'Shaanxi, China',
    center: [110.08, 34.485],
    zoom: 12.2,
    pitch: 58,
    bearing: 18,
    peakElevationM: 2155,
  },
  {
    id: 'fuji',
    nameZh: '富士山火山锥',
    nameEn: 'Mount Fuji',
    regionZh: '日本 · 本州中部',
    regionEn: 'Honshu, Japan',
    center: [138.7274, 35.3606],
    zoom: 11.8,
    pitch: 60,
    bearing: -25,
    peakElevationM: 3776,
  },
  {
    id: 'matterhorn',
    nameZh: '马特洪峰冰川谷',
    nameEn: 'Matterhorn',
    regionZh: '瑞士 · 阿尔卑斯山',
    regionEn: 'Valais Alps, Switzerland',
    center: [7.6586, 45.9763],
    zoom: 12.4,
    pitch: 62,
    bearing: 35,
    peakElevationM: 4478,
  },
  {
    id: 'grand-canyon',
    nameZh: '科罗拉多大峡谷',
    nameEn: 'Grand Canyon',
    regionZh: '美国 · 亚利桑那州',
    regionEn: 'Arizona, USA',
    center: [-112.1129, 36.1069],
    zoom: 12.0,
    pitch: 58,
    bearing: -40,
    peakElevationM: 2400,
  },
];

// ===================== 查找与 URL 解析 =====================

/**
 * 按 ID 获取预置栅格地图服务，未匹配时回退至默认 Esri 卫星影像。
 *
 * @param id - 服务 ID
 * @returns 匹配的预置服务
 * @example getImageryServicePreset('osm-standard')
 * @stability internal
 */
export function getImageryServicePreset(id: string): ImageryServicePreset {
  return (
    IMAGERY_SERVICE_PRESETS.find((item) => item.id === id) ??
    IMAGERY_SERVICE_PRESETS[0]!
  );
}

/**
 * 按 ID 获取预置三维地形数据源，未匹配时回退至默认 UGIS Quantized-Mesh 1.0。
 *
 * @param id - 地形源 ID
 * @returns 匹配的预置地形数据源
 * @example getTerrainServicePreset('aws-terrarium-dem')
 * @stability internal
 */
export function getTerrainServicePreset(id: string): TerrainServicePreset {
  return (
    TERRAIN_SERVICE_PRESETS.find((item) => item.id === id) ??
    TERRAIN_SERVICE_PRESETS[0]!
  );
}

/**
 * 按 ID 获取典型地形地标，未匹配时回退至华山。
 *
 * @param id - 地标 ID
 * @returns 匹配的地标视点
 * @example getTerrainLandmarkPreset('fuji')
 * @stability internal
 */
export function getTerrainLandmarkPreset(id: string): TerrainLandmarkPreset {
  return (
    TERRAIN_LANDMARKS.find((item) => item.id === id) ??
    TERRAIN_LANDMARKS[0]!
  );
}

/**
 * 将离线本地服务路径与站点 `baseUrl` 规范化拼接为完整瓦片模板。
 *
 * @param service - 栅格服务配置
 * @param baseUrl - 部署根路径（如 `import.meta.env.BASE_URL`）
 * @returns 可直接传给 `MapFull` 的瓦片 URL 模板
 * @example resolveImageryServiceUrl(getImageryServicePreset('natural-earth-offline'), '/')
 * @stability internal
 */
export function resolveImageryServiceUrl(
  service: ImageryServicePreset,
  baseUrl = '/',
): string {
  if (service.offlineReady) {
    const prefix = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    return `${prefix}NaturalEarthII/{z}/{x}/{y}.jpg`;
  }
  return service.url;
}

// ===================== 自定义服务校验 =====================

/**
 * 校验并规范化用于网络请求的 HTTP(S) 或站内相对路径 URL，拒绝嵌入式凭据。
 *
 * @param rawUrl - 用户输入的原始 URL 字符串
 * @returns 合法则返回规范化 URL 字符串，否则返回双语错误信息
 */
function validateHttpOrRelativeUrl(
  rawUrl: string,
): ServiceValidationResult<string> {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      errorZh: '请输入有效的服务地址（URL）。',
      errorEn: 'Please enter a valid service URL.',
    };
  }
  if (trimmed.startsWith('/')) {
    return { ok: true, value: trimmed };
  }
  // 将模板占位符替换为安全占位串再通过标准 URL 解析器验证协议与主机名
  const probe = trimmed.replace(/\{[^}]+\}/g, '0');
  let parsed: URL;
  try {
    parsed = new URL(probe);
  } catch {
    return {
      ok: false,
      errorZh: '服务地址格式无效，请使用完整的 http://、https:// 或站内 / 相对路径。',
      errorEn: 'Invalid URL syntax. Use a full http://, https://, or root-relative / path.',
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      errorZh: '仅支持 http:// 或 https:// 协议的地图与地形服务。',
      errorEn: 'Only http:// and https:// map and terrain service URLs are supported.',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorZh: '出于安全考虑，服务地址不得包含内联用户名或密码。',
      errorEn: 'Service URLs must not contain embedded credentials.',
    };
  }
  return { ok: true, value: trimmed };
}

/**
 * 校验用户自定义栅格地图服务模板（支持 XYZ、ArcGIS REST、TMS、OGC WMTS KVP/RESTful 与 Quadkey）。
 *
 * @param input - 用户输入的栅格服务参数
 * @returns 校验通过时返回可直接加载的 {@link ImageryServicePreset}，失败时返回双语提示
 * @example
 * const res = validateCustomRasterService({
 *   url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
 * });
 * @stability experimental
 */
export function validateCustomRasterService(
  input: CustomRasterServiceInput,
): ServiceValidationResult<ImageryServicePreset> {
  const urlCheck = validateHttpOrRelativeUrl(input.url);
  if (!urlCheck.ok) {
    return urlCheck;
  }
  const url = urlCheck.value;
  if (url.includes('{s}')) {
    return {
      ok: false,
      errorZh: '请将 {s} 替换为具体子域名（例如 a. 或 tile.），以保证跨域直连稳定。',
      errorEn: 'Replace {s} with a concrete subdomain host (e.g. a. or tile.) for reliable CORS loading.',
    };
  }
  const hasQuadkey = url.includes('{quadkey}');
  const hasZXY =
    url.includes('{z}') &&
    url.includes('{x}') &&
    (url.includes('{y}') || url.includes('{-y}'));
  if (!hasQuadkey && !hasZXY) {
    return {
      ok: false,
      errorZh: '栅格瓦片 URL 必须包含 {z}、{x} 和 {y}（或 {-y}）占位符，或包含 {quadkey}。',
      errorEn: 'Raster tile URL must contain {z}, {x}, and {y} (or {-y}) placeholders, or {quadkey}.',
    };
  }

  const maxzoom = input.maxzoom ?? 19;
  if (!Number.isInteger(maxzoom) || maxzoom < 0 || maxzoom > MAX_ALLOWED_TILE_ZOOM) {
    return {
      ok: false,
      errorZh: '最大缩放级别必须为 0 至 22 之间的整数。',
      errorEn: 'Max zoom must be an integer between 0 and 22.',
    };
  }

  const scheme = input.scheme ?? 'webmercator';
  const tmsFlipY = Boolean(input.tmsFlipY);
  const label = input.name?.trim();
  const isWmts = /SERVICE=WMTS|TILEMATRIX=/i.test(url);
  const protocol: ImageryServiceProtocol = isWmts
    ? 'WMTS'
    : scheme === 'geographic'
      ? 'Geographic TMS'
      : tmsFlipY || url.includes('{-y}')
        ? 'TMS'
        : 'XYZ';

  return {
    ok: true,
    value: {
      id: 'custom-raster',
      nameZh: label || '自定义栅格服务',
      nameEn: label || 'Custom Raster Service',
      protocol,
      url,
      scheme,
      tmsFlipY,
      maxzoom,
      attribution: label || 'Custom Raster Service',
      descZh: `用户自定义 ${protocol} 栅格瓦片服务`,
      descEn: `User-configured ${protocol} raster tile service`,
    },
  };
}

/**
 * 校验用户自定义三维地形数据源（Quantized-Mesh 1.0 或 RGB Raster DEM）。
 *
 * @param input - 用户输入的地形服务参数
 * @returns 校验通过时返回可直接加载的 {@link TerrainServicePreset}，失败时返回双语提示
 * @example
 * const res = validateCustomTerrainService({
 *   kind: 'raster-dem',
 *   url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
 *   encoding: 'terrarium',
 * });
 * @stability experimental
 */
export function validateCustomTerrainService(
  input: CustomTerrainServiceInput,
): ServiceValidationResult<TerrainServicePreset> {
  const urlCheck = validateHttpOrRelativeUrl(input.url);
  if (!urlCheck.ok) {
    return urlCheck;
  }
  let url = urlCheck.value;
  const label = input.name?.trim();

  if (input.kind === 'raster-dem') {
    if (url.includes('{s}')) {
      return {
        ok: false,
        errorZh: '请将 {s} 替换为具体子域名主机。',
        errorEn: 'Replace {s} with a concrete subdomain host.',
      };
    }
    const hasZXY =
      url.includes('{z}') &&
      url.includes('{x}') &&
      (url.includes('{y}') || url.includes('{-y}'));
    if (!hasZXY) {
      return {
        ok: false,
        errorZh: 'Raster DEM 瓦片 URL 必须包含 {z}、{x} 和 {y}（或 {-y}）占位符。',
        errorEn: 'Raster DEM tile URL must include {z}, {x}, and {y} (or {-y}) placeholders.',
      };
    }
    const encoding = input.encoding ?? 'terrarium';
    if (encoding !== 'terrarium' && encoding !== 'mapbox') {
      return {
        ok: false,
        errorZh: 'DEM 编码仅支持 terrarium 或 mapbox。',
        errorEn: 'DEM encoding must be either terrarium or mapbox.',
      };
    }
    const maxzoom = input.maxzoom ?? 15;
    if (!Number.isInteger(maxzoom) || maxzoom < 0 || maxzoom > MAX_ALLOWED_TILE_ZOOM) {
      return {
        ok: false,
        errorZh: '地形最大缩放级别必须为 0 至 22 之间的整数。',
        errorEn: 'Terrain max zoom must be an integer between 0 and 22.',
      };
    }
    const protocol = encoding === 'terrarium' ? 'Terrarium RGB PNG' : 'Mapbox Terrain-RGB';
    return {
      ok: true,
      value: {
        id: 'custom-terrain',
        kind: 'raster-dem',
        nameZh: label || '自定义 Raster DEM',
        nameEn: label || 'Custom Raster DEM',
        protocol,
        url,
        encoding,
        minzoom: 0,
        maxzoom,
        tmsFlipY: Boolean(input.tmsFlipY),
        attribution: label || 'Custom Raster DEM',
        descZh: `用户自定义 ${protocol} 高程服务`,
        descEn: `User-configured ${protocol} elevation tiles`,
      },
    };
  }

  // Quantized-Mesh 1.0：支持直接输入带或不带 layer.json 的服务根路径
  if (/\/layer\.json(?:\?.*)?$/i.test(url)) {
    url = url.replace(/\/layer\.json(\?.*)?$/i, '/$1');
  } else if (!url.includes('?') && !url.endsWith('/')) {
    url = `${url}/`;
  }
  const maxzoom = input.maxzoom ?? 14;
  if (!Number.isInteger(maxzoom) || maxzoom < 0 || maxzoom > MAX_ALLOWED_TILE_ZOOM) {
    return {
      ok: false,
      errorZh: '地形最大缩放级别必须为 0 至 22 之间的整数。',
      errorEn: 'Terrain max zoom must be an integer between 0 and 22.',
    };
  }
  return {
    ok: true,
    value: {
      id: 'custom-terrain',
      kind: 'cesium-terrain',
      nameZh: label || '自定义 Quantized-Mesh 地形',
      nameEn: label || 'Custom Quantized-Mesh Terrain',
      protocol: 'Quantized-Mesh 1.0',
      url,
      minzoom: 0,
      maxzoom,
      attribution: label || 'Custom Quantized-Mesh',
      descZh: '用户自定义 Quantized-Mesh 1.0 流式地形服务',
      descEn: 'User-configured Quantized-Mesh 1.0 streaming terrain service',
    },
  };
}

// ===================== 实时 TypeScript SDK 代码生成 =====================

/** 代码生成上下文参数。 */
export interface ServiceTerrainCodegenInput {
  /** 当前激活的栅格底图服务。 */
  readonly imagery: ImageryServicePreset;
  /** 当前激活的三维地形数据源。 */
  readonly terrain: TerrainServicePreset;
  /** 当前地形垂直夸张系数。 */
  readonly exaggeration: number;
  /** 当前视图维度模式。 */
  readonly mode: StudioViewMode;
  /** 当前中心经纬度 `[lon, lat]`（度）。 */
  readonly center: readonly [number, number];
  /** 当前缩放级别。 */
  readonly zoom: number;
  /** 当前俯仰角（度）。 */
  readonly pitch: number;
  /** 当前方位角（度）。 */
  readonly bearing: number;
  /** 输出注释语言（`'en'` 时严格不含任何中文字符）。 */
  readonly locale: StudioLocale;
}

/**
 * 根据当前选中的底图服务、地形协议与相机姿态生成可直接运行的 GIS-Forge TypeScript 代码。
 *
 * @param input - 当前服务、地形和视口状态
 * @returns 完整 TypeScript 示例代码
 * @example
 * const code = generateServiceTerrainExampleCode({
 *   imagery: getImageryServicePreset('esri-imagery'),
 *   terrain: getTerrainServicePreset('aws-terrarium-dem'),
 *   exaggeration: 1.5,
 *   mode: '3d',
 *   center: [110.08, 34.485],
 *   zoom: 12.2,
 *   pitch: 58,
 *   bearing: 18,
 *   locale: 'en',
 * });
 * @stability experimental
 */
export function generateServiceTerrainExampleCode(
  input: ServiceTerrainCodegenInput,
): string {
  const { imagery, terrain, exaggeration, mode, center, zoom, pitch, bearing, locale } = input;
  const isZh = locale === 'zh';
  const imageryUrl = resolveImageryServiceUrl(imagery, '/');
  const imageryLabel = isZh ? imagery.nameZh : imagery.nameEn;
  const terrainLabel = isZh ? terrain.nameZh : terrain.nameEn;
  const lonStr = center[0].toFixed(4);
  const latStr = center[1].toFixed(4);
  const zoomStr = zoom.toFixed(2);
  const pitchStr = (mode === '2d' ? 0 : pitch).toFixed(1);
  const bearingStr = (mode === '2d' ? 0 : bearing).toFixed(1);
  const exagStr = exaggeration.toFixed(2);

  const lines: string[] = [
    `import { MapFull } from '@gis-forge/preset-full';`,
    ``,
    isZh
      ? `// 1. 初始化统一 WebGPU 地图（底图：${imageryLabel} | 地形：${terrainLabel}）`
      : `// 1. Initialize unified WebGPU map (Imagery: ${imageryLabel} | Terrain: ${terrainLabel})`,
    `const map = new MapFull({`,
    `  container: '#map',`,
    `  mode: '${mode}',`,
    `  center: [${lonStr}, ${latStr}],`,
    `  zoom: ${zoomStr},`,
    `  pitch: ${pitchStr},`,
    `  bearing: ${bearingStr},`,
    `});`,
    ``,
    `await map.ready();`,
    ``,
    isZh
      ? `// 2. 挂载栅格地图服务（协议：${imagery.protocol}）`
      : `// 2. Mount raster tile service (Protocol: ${imagery.protocol})`,
    `map.addLayer({`,
    `  id: 'active-imagery',`,
    `  type: 'raster',`,
    `  source: {`,
    `    type: 'raster',`,
    `    tiles: ['${imageryUrl}'],`,
  ];

  if (imagery.scheme === 'geographic') {
    lines.push(`    scheme: 'geographic',`);
  }
  if (imagery.tmsFlipY) {
    lines.push(`    tmsFlipY: true,`);
  }
  lines.push(
    `    maxzoom: ${imagery.maxzoom},`,
    `  },`,
    `});`,
    ``,
  );

  if (terrain.kind === 'cesium-terrain') {
    lines.push(
      isZh
        ? `// 3. 挂载 Quantized-Mesh 1.0 三维地形服务`
        : `// 3. Mount Quantized-Mesh 1.0 3D terrain elevation service`,
      `map.addSource('active-terrain', {`,
      `  type: 'cesium-terrain',`,
      `  url: '${terrain.url}',`,
      `  maxzoom: ${terrain.maxzoom ?? 14},`,
      `});`,
      `map.addLayer({`,
      `  id: 'terrain-relief',`,
      `  type: 'cesium-terrain',`,
      `  source: 'active-terrain',`,
      `  paint: {`,
      `    'terrain-exaggeration': ${exagStr},`,
      `    'terrain-ambient': 0.3,`,
      `  },`,
      `});`,
    );
  } else if (terrain.kind === 'raster-dem') {
    lines.push(
      isZh
        ? `// 3. 挂载原生 Raster DEM（${terrain.protocol}）三维地形服务`
        : `// 3. Mount native Raster DEM (${terrain.protocol}) 3D terrain service`,
      `map.addSource('active-terrain', {`,
      `  type: 'raster-dem',`,
      `  tiles: ['${terrain.url}'],`,
      `  encoding: '${terrain.encoding ?? 'terrarium'}',`,
      `  minzoom: ${terrain.minzoom ?? 0},`,
      `  maxzoom: ${terrain.maxzoom ?? 15},`,
    );
    if (terrain.tmsFlipY) {
      lines.push(`  tmsFlipY: true,`);
    }
    lines.push(
      `});`,
      `map.addLayer({`,
      `  id: 'terrain-relief',`,
      `  type: 'raster-dem',`,
      `  source: 'active-terrain',`,
      `  paint: {`,
      `    'terrain-exaggeration': ${exagStr},`,
      `    'terrain-ambient': 0.3,`,
      `  },`,
      `});`,
    );
  } else {
    lines.push(
      isZh
        ? `// 3. 地形已关闭：当前以零高程平滑 WGS84 椭球面渲染对照`
        : `// 3. Terrain disabled: rendering flat WGS84 reference ellipsoid for comparison`,
    );
  }

  lines.push(
    ``,
    isZh
      ? `// 4. 异步采样中心点真实高程（米）`
      : `// 4. Sample live exaggerated terrain height at map center (metres)`,
    `const elevationM = await map.getTerrainHeight(${lonStr}, ${latStr});`,
    `console.log('Elevation (m):', elevationM.toFixed(1));`,
  );

  return lines.join('\n');
}
