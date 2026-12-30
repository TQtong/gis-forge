/**
 * @file 在线体验工作台的交互标绘、测地线量测与本地 GeoJSON 导入校验工具。
 * 全部测地线长度与面积均调用 `@gis-forge/core/geo/measure.ts` 纯自研算法，零外部依赖。
 */

import { geodesicArea, geodesicLength } from '../packages/core/src/geo/measure.ts';
import type {
  Feature,
  FeatureCollection,
  Geometry,
  LineStringGeometry,
  PointGeometry,
  PolygonGeometry,
  Position,
} from '../packages/core/src/types/index.ts';
import type { StudioLocale } from './types.ts';

/** 标绘与量测草图状态快照。 */
export interface SketchSessionState {
  /** 已完成的点要素集合。 */
  readonly points: readonly Feature<PointGeometry>[];
  /** 已完成的线要素集合。 */
  readonly lines: readonly Feature<LineStringGeometry>[];
  /** 已完成的面要素集合。 */
  readonly polygons: readonly Feature<PolygonGeometry>[];
  /** 当前正在点击绘制的活跃折线/多边形顶点序列。 */
  readonly activeCoords: readonly (readonly [number, number])[];
  /** 最新一次测距结果（米，未量测为 null）。 */
  readonly measuredDistanceM: number | null;
  /** 最新一次测面结果（平方米，未量测为 null）。 */
  readonly measuredAreaM2: number | null;
}

/** 本地 GeoJSON 文件解析与按几何类型拆分结果。 */
export interface ParsedGeoJSONUpload {
  /** 合法面要素集合。 */
  readonly polygons: FeatureCollection<PolygonGeometry>;
  /** 合法线要素集合。 */
  readonly lines: FeatureCollection<LineStringGeometry>;
  /** 合法点要素集合。 */
  readonly points: FeatureCollection<PointGeometry>;
  /** 导入的有效要素总数。 */
  readonly totalFeatures: number;
  /** 所有几何坐标的中心点 [lon, lat]，用于地图自动飞抵展示。 */
  readonly center: readonly [number, number] | null;
  /** 估算的推荐缩放级别。 */
  readonly suggestedZoom: number;
}

/** 初始空的标绘草图状态。 */
export const EMPTY_SKETCH_STATE: SketchSessionState = {
  points: [],
  lines: [],
  polygons: [],
  activeCoords: [],
  measuredDistanceM: null,
  measuredAreaM2: null,
};

/**
 * 使用 WGS84 球面测地线公式计算折线总长度（米）。
 *
 * @param coords - 经纬度顶点序列 [[lon, lat], ...]
 * @returns 长度（米），少于 2 点返回 0
 * @example computeGeodesicDistanceM([[116.39, 39.90], [116.40, 39.91]])
 * @stability internal
 */
export function computeGeodesicDistanceM(
  coords: readonly (readonly [number, number])[],
): number {
  if (coords.length < 2) return 0;
  const tupleCoords: [number, number][] = coords.map((pt) => [pt[0], pt[1]]);
  return geodesicLength(tupleCoords);
}

/**
 * 使用 WGS84 球面超量（Spherical Excess）计算多边形面积（平方米）。
 *
 * @param ring - 经纬度环顶点 [[lon, lat], ...]，无需首尾重复闭合
 * @returns 面积（平方米），少于 3 点返回 0
 * @example computeGeodesicAreaM2([[116.39, 39.90], [116.40, 39.90], [116.40, 39.91]])
 * @stability internal
 */
export function computeGeodesicAreaM2(
  ring: readonly (readonly [number, number])[],
): number {
  if (ring.length < 3) return 0;
  const tupleRing: [number, number][] = ring.map((pt) => [pt[0], pt[1]]);
  return geodesicArea(tupleRing);
}

/**
 * 格式化测地线距离为人类可读字符串（< 1000 m 显示米，≥ 1000 m 显示公里）。
 *
 * @param meters - 距离（米）
 * @returns 格式化文本
 * @example formatDistance(1250) // "1.25 km"
 * @stability internal
 */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${meters.toFixed(1)} m`;
}

/**
 * 格式化测地线面积为人类可读字符串（自动在 m² / 公顷 / km² 间切换）。
 *
 * @param squareMeters - 面积（平方米）
 * @returns 格式化文本
 * @example formatArea(2500000) // "2.50 km²"
 * @stability internal
 */
export function formatArea(squareMeters: number): string {
  if (!Number.isFinite(squareMeters) || squareMeters <= 0) return '0 m²';
  if (squareMeters >= 1_000_000) return `${(squareMeters / 1_000_000).toFixed(2)} km²`;
  if (squareMeters >= 10_000) return `${(squareMeters / 10_000).toFixed(2)} ha`;
  return `${squareMeters.toFixed(0)} m²`;
}

/**
 * 将当前标绘草图与活跃绘制顶点组装为 WebGPU 渲染用的点/线/面 FeatureCollection。
 *
 * @param sketch - 当前标绘会话状态
 * @param closeActiveAsPolygon - 是否将当前活跃顶点预览为闭合多边形
 * @param locale - 要素名称语言（默认 `'zh'`）
 * @returns 拆分后的点/线/面 GeoJSON 集合
 * @example const fc = buildSketchOverlayCollections(sketch, false, 'en')
 * @stability internal
 */
export function buildSketchOverlayCollections(
  sketch: SketchSessionState,
  closeActiveAsPolygon: boolean,
  locale: StudioLocale = 'zh',
): {
  readonly points: FeatureCollection<PointGeometry>;
  readonly lines: FeatureCollection<LineStringGeometry>;
  readonly polygons: FeatureCollection<PolygonGeometry>;
} {
  const isEn = locale === 'en';
  const allPoints: Feature<PointGeometry>[] = [...sketch.points];
  const allLines: Feature<LineStringGeometry>[] = [...sketch.lines];
  const allPolygons: Feature<PolygonGeometry>[] = [...sketch.polygons];

  // 为当前活跃绘制路径添加顶点锚点与动态轮廓线，提供即时可视化反馈
  if (sketch.activeCoords.length > 0) {
    sketch.activeCoords.forEach((pt, idx) => {
      allPoints.push({
        type: 'Feature',
        id: `sketch-vertex-${idx}`,
        geometry: { type: 'Point', coordinates: [pt[0], pt[1]] },
        properties: { name: isEn ? `Vertex #${idx + 1}` : `顶点 #${idx + 1}`, vertexIndex: idx },
      });
    });

    if (sketch.activeCoords.length >= 2) {
      const lineCoords: Position[] = sketch.activeCoords.map((p) => [p[0], p[1]]);
      if (closeActiveAsPolygon && sketch.activeCoords.length >= 3) {
        const closedRing: Position[] = [...lineCoords, [lineCoords[0]![0]!, lineCoords[0]![1]!]];
        allPolygons.push({
          type: 'Feature',
          id: 'sketch-active-poly',
          geometry: { type: 'Polygon', coordinates: [closedRing] },
          properties: {
            name: isEn ? 'Active Sketch Polygon' : '实时量测/标绘面',
            areaM2: computeGeodesicAreaM2(sketch.activeCoords),
          },
        });
        allLines.push({
          type: 'Feature',
          id: 'sketch-active-ring',
          geometry: { type: 'LineString', coordinates: closedRing },
          properties: { name: isEn ? 'Active Boundary' : '实时边界' },
        });
      } else {
        allLines.push({
          type: 'Feature',
          id: 'sketch-active-line',
          geometry: { type: 'LineString', coordinates: lineCoords },
          properties: {
            name: isEn ? 'Active Distance Polyline' : '实时测距折线',
            lengthM: computeGeodesicDistanceM(sketch.activeCoords),
          },
        });
      }
    }
  }

  return {
    points: { type: 'FeatureCollection', features: allPoints },
    lines: { type: 'FeatureCollection', features: allLines },
    polygons: { type: 'FeatureCollection', features: allPolygons },
  };
}

/**
 * 将整个标绘会话导出为标准 RFC 7946 GeoJSON FeatureCollection 字符串。
 *
 * @param sketch - 标绘会话状态
 * @returns 格式化的 JSON 字符串
 * @example const json = exportSketchAsGeoJSON(sketch)
 * @stability internal
 */
export function exportSketchAsGeoJSON(sketch: SketchSessionState): string {
  const fc: FeatureCollection = {
    type: 'FeatureCollection',
    features: [...sketch.points, ...sketch.lines, ...sketch.polygons],
  };
  return JSON.stringify(fc, null, 2);
}

/**
 * 严格校验单个坐标点 `[lon, lat]` 是否为合法有限经纬度。
 *
 * @param raw - 原始未知值
 * @returns 合法 Position 或 null
 */
function parsePosition(raw: unknown): Position | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const lon = Number(raw[0]);
  const lat = Number(raw[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
  return [lon, lat];
}

/**
 * 解析并校验用户拖拽或选择的本地 `.geojson` / `.json` 文本内容。
 * 自动拆分为点/线/面三类集合（兼容 MultiPoint / MultiLineString / MultiPolygon），
 * 并计算包围盒中心与推荐缩放级别，便于地图一键定位。
 *
 * @param rawText - 文件原始 JSON 文本
 * @param locale - 错误提示语言（默认 `'zh'`）
 * @returns 解析拆分结果
 * @throws 当 JSON 语法非法或不包含任何有效 GeoJSON 要素时抛出描述性错误
 * @example const parsed = parseUploadedGeoJSON(fileText, 'en')
 * @stability internal
 */
export function parseUploadedGeoJSON(
  rawText: string,
  locale: StudioLocale = 'zh',
): ParsedGeoJSONUpload {
  const isEn = locale === 'en';
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(isEn ? `Invalid GeoJSON JSON syntax: ${detail}` : `GeoJSON JSON 解析失败: ${detail}`);
  }

  if (!json || typeof json !== 'object') {
    throw new Error(isEn ? 'GeoJSON root must be a JSON object' : 'GeoJSON 根节点必须为对象');
  }

  const root = json as Record<string, unknown>;
  const rawFeatures: Array<{ readonly geometry: unknown; readonly properties: Record<string, unknown>; readonly id?: string | number }> = [];

  if (root.type === 'FeatureCollection' && Array.isArray(root.features)) {
    for (const item of root.features) {
      if (item && typeof item === 'object') {
        const f = item as Record<string, unknown>;
        rawFeatures.push({
          geometry: f.geometry,
          properties: (f.properties && typeof f.properties === 'object'
            ? (f.properties as Record<string, unknown>)
            : {}),
          id: typeof f.id === 'string' || typeof f.id === 'number' ? f.id : undefined,
        });
      }
    }
  } else if (root.type === 'Feature') {
    rawFeatures.push({
      geometry: root.geometry,
      properties: (root.properties && typeof root.properties === 'object'
        ? (root.properties as Record<string, unknown>)
        : {}),
      id: typeof root.id === 'string' || typeof root.id === 'number' ? root.id : undefined,
    });
  } else if (typeof root.type === 'string') {
    // 兼容裸 Geometry 对象
    rawFeatures.push({ geometry: root, properties: {} });
  } else {
    throw new Error(
      isEn
        ? 'Unsupported GeoJSON type: expected FeatureCollection, Feature, or Geometry'
        : '不支持的 GeoJSON 类型，需为 FeatureCollection、Feature 或 Geometry',
    );
  }

  const points: Feature<PointGeometry>[] = [];
  const lines: Feature<LineStringGeometry>[] = [];
  const polygons: Feature<PolygonGeometry>[] = [];

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const trackCoord = (pt: Position): void => {
    if (pt[0] < minLon) minLon = pt[0];
    if (pt[0] > maxLon) maxLon = pt[0];
    if (pt[1] < minLat) minLat = pt[1];
    if (pt[1] > maxLat) maxLat = pt[1];
  };

  const ingestGeometry = (
    geomRaw: unknown,
    props: Record<string, unknown>,
    idBase: string,
  ): void => {
    if (!geomRaw || typeof geomRaw !== 'object') return;
    const geom = geomRaw as Partial<Geometry> & { geometries?: unknown[] };

    if (geom.type === 'Point') {
      const p = parsePosition(geom.coordinates);
      if (p) {
        trackCoord(p);
        points.push({
          type: 'Feature',
          id: idBase,
          geometry: { type: 'Point', coordinates: p },
          properties: props,
        });
      }
    } else if (geom.type === 'MultiPoint' && Array.isArray(geom.coordinates)) {
      geom.coordinates.forEach((c, idx) => {
        const p = parsePosition(c);
        if (p) {
          trackCoord(p);
          points.push({
            type: 'Feature',
            id: `${idBase}-p${idx}`,
            geometry: { type: 'Point', coordinates: p },
            properties: props,
          });
        }
      });
    } else if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      const coords = geom.coordinates.map(parsePosition).filter((p): p is Position => p !== null);
      if (coords.length >= 2) {
        coords.forEach(trackCoord);
        lines.push({
          type: 'Feature',
          id: idBase,
          geometry: { type: 'LineString', coordinates: coords },
          properties: props,
        });
      }
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      geom.coordinates.forEach((part, idx) => {
        if (!Array.isArray(part)) return;
        const coords = part.map(parsePosition).filter((p): p is Position => p !== null);
        if (coords.length >= 2) {
          coords.forEach(trackCoord);
          lines.push({
            type: 'Feature',
            id: `${idBase}-l${idx}`,
            geometry: { type: 'LineString', coordinates: coords },
            properties: props,
          });
        }
      });
    } else if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      const rings: Position[][] = [];
      for (const ringRaw of geom.coordinates) {
        if (!Array.isArray(ringRaw)) continue;
        const ring = ringRaw.map(parsePosition).filter((p): p is Position => p !== null);
        if (ring.length >= 4) {
          ring.forEach(trackCoord);
          rings.push(ring);
        }
      }
      if (rings.length > 0) {
        polygons.push({
          type: 'Feature',
          id: idBase,
          geometry: { type: 'Polygon', coordinates: rings },
          properties: props,
        });
      }
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      geom.coordinates.forEach((polyRaw, idx) => {
        if (!Array.isArray(polyRaw)) return;
        const rings: Position[][] = [];
        for (const ringRaw of polyRaw) {
          if (!Array.isArray(ringRaw)) continue;
          const ring = ringRaw.map(parsePosition).filter((p): p is Position => p !== null);
          if (ring.length >= 4) {
            ring.forEach(trackCoord);
            rings.push(ring);
          }
        }
        if (rings.length > 0) {
          polygons.push({
            type: 'Feature',
            id: `${idBase}-pg${idx}`,
            geometry: { type: 'Polygon', coordinates: rings },
            properties: props,
          });
        }
      });
    } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach((sub, idx) => ingestGeometry(sub, props, `${idBase}-g${idx}`));
    }
  };

  rawFeatures.forEach((item, idx) => {
    ingestGeometry(item.geometry, item.properties, String(item.id ?? `upload-${idx}`));
  });

  const totalFeatures = points.length + lines.length + polygons.length;
  if (totalFeatures === 0) {
    throw new Error(
      isEn
        ? 'No valid Point, LineString, or Polygon geometries found in file'
        : '未在文件中找到合法的 Point / LineString / Polygon 几何要素',
    );
  }

  const center: readonly [number, number] | null =
    Number.isFinite(minLon) && Number.isFinite(maxLon)
      ? [(minLon + maxLon) * 0.5, (minLat + maxLat) * 0.5]
      : null;

  // 根据要素跨度估算合适的初始缩放级别
  const span = Math.max(maxLon - minLon, maxLat - minLat);
  let suggestedZoom = 13.5;
  if (span > 60) suggestedZoom = 3;
  else if (span > 15) suggestedZoom = 5.5;
  else if (span > 3) suggestedZoom = 8;
  else if (span > 0.5) suggestedZoom = 10.5;
  else if (span > 0.08) suggestedZoom = 12.5;
  else if (span > 0.01) suggestedZoom = 14.2;
  else if (span > 0) suggestedZoom = 15.5;

  return {
    polygons: { type: 'FeatureCollection', features: polygons },
    lines: { type: 'FeatureCollection', features: lines },
    points: { type: 'FeatureCollection', features: points },
    totalFeatures,
    center,
    suggestedZoom,
  };
}
