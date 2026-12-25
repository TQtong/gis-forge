/**
 * @file GIS-Forge 在线空间分析执行器。
 * 将 `@gis-forge/analysis` 的 9 大纯自研算法（缓冲、布尔叠加、等高线、Voronoi、六角网格、
 * 视域分析、坡度分级、Jenks 自然断裂、空间聚合）封装为可直接驱动 WebGPU 矢量图层渲染的执行管线。
 */

import {
  AggregationOps,
  BooleanOps,
  BufferOps,
  ClassificationOps,
  GridOps,
  InterpolationOps,
  RasterOps,
} from '../packages/analysis/src/index.ts';
import type { DEMData, WeightedPoint } from '../packages/analysis/src/index.ts';
import type {
  BBox2D,
  Feature,
  FeatureCollection,
  LineStringGeometry,
  PointGeometry,
  PolygonGeometry,
  Position,
} from '../packages/core/src/types/index.ts';
import type { AnalysisRunRecord, AnalysisTaskId } from './types.ts';

/** 空间分析工具默认参考样本点集（执行时按当前视口中心实时平移，不绑定特定预置案例）。 */
const DEFAULT_ANALYSIS_POINTS: FeatureCollection<PointGeometry> = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', id: 'poi-1', geometry: { type: 'Point', coordinates: [116.3974, 39.9093] }, properties: { name: '中心采样点', value: 92, elevation: 54, population: 18500, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-2', geometry: { type: 'Point', coordinates: [116.379, 39.918] }, properties: { name: '西北采样点', value: 68, elevation: 62, population: 12400, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-3', geometry: { type: 'Point', coordinates: [116.418, 39.916] }, properties: { name: '东北采样点', value: 86, elevation: 48, population: 22100, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-4', geometry: { type: 'Point', coordinates: [116.412, 39.896] }, properties: { name: '东南采样点', value: 54, elevation: 44, population: 9800, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-5', geometry: { type: 'Point', coordinates: [116.382, 39.898] }, properties: { name: '西南采样点', value: 41, elevation: 58, population: 6200, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-6', geometry: { type: 'Point', coordinates: [116.396, 39.927] }, properties: { name: '北侧采样点', value: 77, elevation: 67, population: 14900, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-7', geometry: { type: 'Point', coordinates: [116.426, 39.905] }, properties: { name: '东侧采样点', value: 63, elevation: 45, population: 11200, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-8', geometry: { type: 'Point', coordinates: [116.372, 39.907] }, properties: { name: '西侧采样点', value: 95, elevation: 56, population: 24300, color: '#38bdf8' } },
  ],
};

/** 布尔叠加分析默认参考多边形对（执行时按当前视口中心实时平移）。 */
const DEFAULT_ANALYSIS_PARCELS: FeatureCollection<PolygonGeometry> = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'parcel-a',
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [116.381, 39.898],
          [116.408, 39.898],
          [116.408, 39.920],
          [116.381, 39.920],
          [116.381, 39.898],
        ]],
      },
      properties: { name: '分析多边形 A', zone: 'ZoneA', color: '#38bdf8' },
    },
    {
      type: 'Feature',
      id: 'parcel-b',
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [116.394, 39.903],
          [116.422, 39.903],
          [116.422, 39.925],
          [116.394, 39.925],
          [116.394, 39.903],
        ]],
      },
      properties: { name: '分析多边形 B', zone: 'ZoneB', color: '#22c55e' },
    },
  ],
};

/** 单个空间分析任务的界面配置与参数约束元数据。 */
export interface AnalysisTaskSpec {
  /** 分析算法唯一标识。 */
  readonly id: AnalysisTaskId;
  /** 中文标题。 */
  readonly nameZh: string;
  /** 英文标题。 */
  readonly nameEn: string;
  /** 所属算法分组标签。 */
  readonly moduleName: string;
  /** 中文简介。 */
  readonly descZh: string;
  /** 英文简介。 */
  readonly descEn: string;
  /** 核心参数中文标签。 */
  readonly paramLabelZh: string;
  /** 核心参数英文标签。 */
  readonly paramLabelEn: string;
  /** 参数单位后缀（如 m / ° / 级）。 */
  readonly paramUnit: string;
  /** 参数默认值。 */
  readonly defaultParam: number;
  /** 参数最小值。 */
  readonly minParam: number;
  /** 参数最大值。 */
  readonly maxParam: number;
  /** 参数步进。 */
  readonly stepParam: number;
  /** 分析结果主填充色（十六进制）。 */
  readonly fillColor: string;
  /** 分析结果主描边色（十六进制）。 */
  readonly strokeColor: string;
}

/** 运行空间分析时的输入上下文。 */
export interface AnalysisRunInput {
  /** 要执行的算法标识。 */
  readonly taskId: AnalysisTaskId;
  /** 当前地图视口中心 [lon, lat]（度）。 */
  readonly center: readonly [number, number];
  /** 用户调整的核心参数值（具体含义见 ANALYSIS_CATALOG）。 */
  readonly paramValue: number;
  /** 用户在地图上标绘或点击的点位（可选，优先用于缓冲中心与观察点）。 */
  readonly customPoints?: readonly (readonly [number, number])[];
  /** 可选真实地形高程采样回调（由 MapFull.getTerrainHeight 提供）。 */
  readonly sampleElevation?: (lon: number, lat: number) => number | null;
}

/** 单次空间分析执行输出（包含 WebGPU 可渲染的矢量图层数据与统计摘要）。 */
export interface AnalysisExecutionOutput {
  /** 标准化分析记录（用于展示在面板与实时代码生成器中）。 */
  readonly record: AnalysisRunRecord;
  /** 生成的面状结果要素集合（用于 WebGPU fill / fill-extrusion 图层）。 */
  readonly polygons: FeatureCollection<PolygonGeometry>;
  /** 生成的线状结果要素集合（用于 WebGPU line 图层，如等高线、轮廓）。 */
  readonly lines: FeatureCollection<LineStringGeometry>;
  /** 生成的点状辅助要素集合（用于 WebGPU circle 图层，如观察点或分类中心）。 */
  readonly points: FeatureCollection<PointGeometry>;
  /** 建议的主填充颜色。 */
  readonly fillColor: string;
  /** 建议的主描边颜色。 */
  readonly strokeColor: string;
}

/** 空间分析默认覆盖半宽（经纬度，约 2.6 km 跨度，便于中尺度城市与山地可视化）。 */
const ANALYSIS_SPAN_LON = 0.032;

/** 空间分析默认覆盖半高（经纬度，约 2.4 km 跨度）。 */
const ANALYSIS_SPAN_LAT = 0.022;

/** DEM 栅格默认行列分辨率（保证交互执行 < 15 ms，同时保持清晰坡度/视域纹理）。 */
const DEM_GRID_SIZE = 21;

/** 默认的布尔运算映射表：0=交集，1=并集，2=差集，3=异或。 */
const BOOLEAN_OP_MODES = ['intersection', 'union', 'difference', 'xor'] as const;

/** 空间分级色带（5 阶蓝青绿橙红，用于坡度、Jenks 与空间聚合视觉区分）。 */
const CHOROPLETH_PALETTE = ['#38bdf8', '#2dd4bf', '#22c55e', '#f59e0b', '#ef4444'] as const;

/** 全部 9 大在线空间分析任务的元数据目录。 */
export const ANALYSIS_CATALOG: readonly AnalysisTaskSpec[] = [
  {
    id: 'buffer',
    nameZh: '测地线多环缓冲区',
    nameEn: 'Geodesic Multi-Ring Buffer',
    moduleName: 'BufferOps.pointBuffer',
    descZh: '基于 WGS84 Vincenty 椭球测地线生成中心点或标绘点的高精度等距缓冲环。',
    descEn: 'Generates WGS84 Vincenty geodesic buffer rings around the focus or drawn points.',
    paramLabelZh: '缓冲半径',
    paramLabelEn: 'Buffer Radius',
    paramUnit: 'm',
    defaultParam: 800,
    minParam: 150,
    maxParam: 3000,
    stepParam: 50,
    fillColor: '#38bdf8',
    strokeColor: '#7dd3fc',
  },
  {
    id: 'boolean',
    nameZh: '多边形布尔叠加',
    nameEn: 'Polygon Boolean Overlay',
    moduleName: 'BooleanOps.martinezBoolean',
    descZh: '基于 Martinez-Rueda 扫描线算法执行相交（0）、并集（1）、差集（2）与异或（3）。',
    descEn: 'Runs Martinez-Rueda sweep-line intersection (0), union (1), difference (2), or xor (3).',
    paramLabelZh: '运算模式 (0交/1并/2差/3异或)',
    paramLabelEn: 'Op Mode (0:Int 1:Uni 2:Dif 3:Xor)',
    paramUnit: '',
    defaultParam: 0,
    minParam: 0,
    maxParam: 3,
    stepParam: 1,
    fillColor: '#a855f7',
    strokeColor: '#d8b4fe',
  },
  {
    id: 'contour',
    nameZh: 'IDW 插值与等高线提取',
    nameEn: 'IDW & Marching Squares Contours',
    moduleName: 'InterpolationOps + RasterOps.contour',
    descZh: '结合真实高程采样或 IDW 空间插值栅格，使用 Marching Squares 自动生成等值线。',
    descEn: 'Interpolates scalar surface via IDW/DEM and extracts isolines via Marching Squares.',
    paramLabelZh: '等值线间距',
    paramLabelEn: 'Contour Interval',
    paramUnit: 'm',
    defaultParam: 40,
    minParam: 10,
    maxParam: 150,
    stepParam: 10,
    fillColor: '#22c55e',
    strokeColor: '#4ade80',
  },
  {
    id: 'voronoi',
    nameZh: 'Voronoi 泰森多边形',
    nameEn: 'Voronoi Service Areas',
    moduleName: 'GridOps.voronoi',
    descZh: '由 Bowyer-Watson Delaunay 三角网构造对偶 Voronoi 服务覆盖多边形。',
    descEn: 'Builds dual Voronoi service polygons from Bowyer-Watson Delaunay triangulation.',
    paramLabelZh: '采样点密度',
    paramLabelEn: 'Seed Point Count',
    paramUnit: 'pts',
    defaultParam: 12,
    minParam: 6,
    maxParam: 24,
    stepParam: 2,
    fillColor: '#06b6d4',
    strokeColor: '#67e8f9',
  },
  {
    id: 'hexgrid',
    nameZh: '六角格网空间聚合',
    nameEn: 'Hexagonal Spatial Grid',
    moduleName: 'GridOps.hexGrid + AggregationOps',
    descZh: '生成扁平顶六角网格并对落入格网内的城市观测点执行空间计数与密度分级。',
    descEn: 'Generates flat-top hexagonal cells and aggregates spatial point counts per cell.',
    paramLabelZh: '六角边长',
    paramLabelEn: 'Hex Radius',
    paramUnit: 'm',
    defaultParam: 450,
    minParam: 200,
    maxParam: 1200,
    stepParam: 50,
    fillColor: '#f59e0b',
    strokeColor: '#fcd34d',
  },
  {
    id: 'viewshed',
    nameZh: '360° 地形通视视域分析',
    nameEn: '360° Terrain Viewshed',
    moduleName: 'RasterOps.viewshed',
    descZh: '从视口中心或标绘观察点发射 360° 视线射线，结合地形起伏识别可视区与盲区。',
    descEn: 'Casts 360° line-of-sight rays from observer height over DEM to map visible zones.',
    paramLabelZh: '观察者架高',
    paramLabelEn: 'Observer Height',
    paramUnit: 'm',
    defaultParam: 35,
    minParam: 5,
    maxParam: 150,
    stepParam: 5,
    fillColor: '#22c55e',
    strokeColor: '#86efac',
  },
  {
    id: 'slope',
    nameZh: 'DEM 坡度梯度分析',
    nameEn: 'Horn 3×3 DEM Slope',
    moduleName: 'RasterOps.slope',
    descZh: '基于 Horn 3×3 卷积梯度核计算地形坡度，并高亮超出坡度阈值的陡坡风险单元。',
    descEn: 'Computes terrain slope via Horn 3×3 kernel and highlights cells exceeding slope threshold.',
    paramLabelZh: '陡坡阈值',
    paramLabelEn: 'Steep Threshold',
    paramUnit: '°',
    defaultParam: 18,
    minParam: 5,
    maxParam: 45,
    stepParam: 1,
    fillColor: '#ef4444',
    strokeColor: '#fca5a5',
  },
  {
    id: 'jenks',
    nameZh: 'Jenks 自然断裂专题分级',
    nameEn: 'Fisher-Jenks Classification',
    moduleName: 'ClassificationOps.jenks',
    descZh: '通过 Fisher-Jenks 动态规划最小化组内方差，对城市网格指标进行最优分级设色。',
    descEn: 'Uses Fisher-Jenks DP to minimize within-class variance for thematic grid choropleths.',
    paramLabelZh: '分级档数',
    paramLabelEn: 'Class Count',
    paramUnit: '类',
    defaultParam: 4,
    minParam: 2,
    maxParam: 5,
    stepParam: 1,
    fillColor: '#3b82f6',
    strokeColor: '#93c5fd',
  },
  {
    id: 'aggregate',
    nameZh: '面内点要素空间统计',
    nameEn: 'Point-in-Polygon Aggregation',
    moduleName: 'AggregationOps.count / avg / sum',
    descZh: '执行射线法点在面内判断，汇总每个规划片区内的观测点数量、均值与总客流。',
    descEn: 'Runs ray-casting point-in-polygon joins to aggregate count, average, and sum per zone.',
    paramLabelZh: '分析片区数',
    paramLabelEn: 'Zone Grid Dim',
    paramUnit: '×',
    defaultParam: 3,
    minParam: 2,
    maxParam: 5,
    stepParam: 1,
    fillColor: '#14b8a6',
    strokeColor: '#5eead4',
  },
];

/**
 * 按 ID 查找分析任务元数据；未匹配时回退到第一个任务（缓冲区）。
 *
 * @param id - 分析任务标识
 * @returns 分析任务配置
 * @example const spec = getAnalysisSpec('viewshed')
 * @stability internal
 */
export function getAnalysisSpec(id: AnalysisTaskId): AnalysisTaskSpec {
  return ANALYSIS_CATALOG.find((item) => item.id === id) ?? ANALYSIS_CATALOG[0]!;
}

/**
 * 围绕中心点构建分析包围盒，并自动处理高纬度经度缩放。
 *
 * @param center - 中心点 [lon, lat]（度）
 * @param spanLon - 半宽（度）
 * @param spanLat - 半高（度）
 * @returns 合法的 BBox2D
 */
function buildCenterBBox(
  center: readonly [number, number],
  spanLon = ANALYSIS_SPAN_LON,
  spanLat = ANALYSIS_SPAN_LAT,
): BBox2D {
  const lon = clampFinite(center[0], -179, 179, 116.3974);
  const lat = clampFinite(center[1], -80, 80, 39.9093);
  return {
    west: lon - spanLon,
    south: lat - spanLat,
    east: lon + spanLon,
    north: lat + spanLat,
  };
}

/**
 * 将非有限数钳制到合理范围，防止 NaN / Infinity 导致算法退化。
 *
 * @param value - 输入数值
 * @param min - 下限
 * @param max - 上限
 * @param fallback - 无效时的默认值
 * @returns 安全的有限数值
 */
function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

/**
 * 构造围绕当前中心的 DEM 栅格：
 * 优先采样真实地形高度（`sampleElevation`），若场景未挂载地形则自动生成连续山地/丘陵高程场，
 * 确保 `viewshed`、`slope`、`contour` 在任何场景下都有真实几何意义与可读结果。
 *
 * @param center - 视口中心 [lon, lat]
 * @param sampleElevation - 可选真实地形采样器
 * @returns DEMData 与是否来自真实地形的标记
 */
function buildAnalysisDEM(
  center: readonly [number, number],
  sampleElevation?: (lon: number, lat: number) => number | null,
): { readonly dem: DEMData; readonly usedRealTerrain: boolean } {
  const bbox = buildCenterBBox(center, 0.022, 0.016);
  const rows = DEM_GRID_SIZE;
  const cols = DEM_GRID_SIZE;
  const values: number[][] = [];
  let realSamples = 0;

  // 计算每格对应的经纬度步长
  const dLon = (bbox.east - bbox.west) / (cols - 1);
  const dLat = (bbox.north - bbox.south) / (rows - 1);

  for (let r = 0; r < rows; r++) {
    const row: number[] = [];
    const lat = bbox.south + r * dLat;
    const ny = (r / (rows - 1)) * 2 - 1;
    for (let c = 0; c < cols; c++) {
      const lon = bbox.west + c * dLon;
      const nx = (c / (cols - 1)) * 2 - 1;

      const realH = sampleElevation ? sampleElevation(lon, lat) : null;
      if (realH !== null && Number.isFinite(realH) && realH > -450) {
        realSamples++;
        row.push(realH);
      } else {
        // 确定性合成双峰山脊高程（单位：米），保证有清晰陡坡、鞍部与通视遮挡
        const peak1 = 460 * Math.exp(-((nx - 0.35) ** 2 + (ny - 0.25) ** 2) * 3.8);
        const peak2 = 340 * Math.exp(-((nx + 0.42) ** 2 + (ny + 0.3) ** 2) * 4.4);
        const ridge = 110 * Math.sin(nx * Math.PI * 1.4) * Math.cos(ny * Math.PI * 1.1);
        const base = 180;
        row.push(Math.max(20, base + peak1 + peak2 + ridge));
      }
    }
    values.push(row);
  }

  return {
    dem: { values, rows, cols, bbox },
    usedRealTerrain: realSamples >= Math.floor((rows * cols) * 0.4),
  };
}

/**
 * 将栅格网格单元（按掩码或分级值）转换为 GeoJSON 多边形要素集合，用于 WebGPU 面图层渲染。
 *
 * @param dem - 源栅格对象
 * @param predicate - 决定哪些单元格纳入输出并返回分级索引（<0 表示跳过）
 * @param metricName - 写入 properties 的指标字段名
 * @returns Polygon FeatureCollection
 */
function rasterCellsToPolygons(
  dem: DEMData,
  predicate: (value: number, row: number, col: number) => number,
  metricName: string,
): FeatureCollection<PolygonGeometry> {
  const features: Feature<PolygonGeometry>[] = [];
  if (dem.rows < 2 || dem.cols < 2) {
    return { type: 'FeatureCollection', features };
  }

  const cellW = (dem.bbox.east - dem.bbox.west) / dem.cols;
  const cellH = (dem.bbox.north - dem.bbox.south) / dem.rows;

  for (let r = 0; r < dem.rows; r++) {
    for (let c = 0; c < dem.cols; c++) {
      const value = dem.values[r]?.[c] ?? NaN;
      const grade = predicate(value, r, c);
      if (grade < 0) continue;

      const x0 = dem.bbox.west + c * cellW;
      const y0 = dem.bbox.south + r * cellH;
      const x1 = x0 + cellW;
      const y1 = y0 + cellH;

      const color = CHOROPLETH_PALETTE[Math.min(CHOROPLETH_PALETTE.length - 1, grade)]!;
      const ring: Position[] = [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ];

      features.push({
        type: 'Feature',
        id: `${metricName}-${r}-${c}`,
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: {
          [metricName]: Number.isFinite(value) ? Number(value.toFixed(2)) : 0,
          classIndex: grade,
          color,
        },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

/**
 * 将多边形外环提取为描边 LineString 要素，便于 WebGPU 同时渲染半透明面与清晰高亮轮廓。
 *
 * @param polygons - 面要素集合
 * @returns 外环描边线要素集合
 */
function polygonsToOutlineLines(
  polygons: FeatureCollection<PolygonGeometry>,
): FeatureCollection<LineStringGeometry> {
  const features: Feature<LineStringGeometry>[] = [];
  for (let i = 0; i < polygons.features.length; i++) {
    const poly = polygons.features[i]!;
    const outer = poly.geometry.coordinates[0];
    if (!outer || outer.length < 2) continue;
    features.push({
      type: 'Feature',
      id: `outline-${i}`,
      geometry: { type: 'LineString', coordinates: outer },
      properties: { ...(poly.properties ?? {}) },
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * 根据当前中心生成平移后的示例观测点集合。
 * 在分析沙箱默认中心直接返回内置城市点阵；切换到华山/陆家嘴等场景时自动围绕视口平移，
 * 保证任何场景点击运行都能立即在视口内看到真实结果。
 *
 * @param center - 目标中心 [lon, lat]
 * @param count - 期望点数量（至少 6 个）
 * @returns 点要素集合
 */
function buildLocalizedPoints(
  center: readonly [number, number],
  count = 8,
): FeatureCollection<PointGeometry> {
  const baseCenter = [116.3974, 39.9093] as const;
  const dLon = center[0] - baseCenter[0];
  const dLat = center[1] - baseCenter[1];
  const shifted: Feature<PointGeometry>[] = DEFAULT_ANALYSIS_POINTS.features.map((f, idx) => ({
    type: 'Feature',
    id: f.id ?? `loc-poi-${idx}`,
    geometry: {
      type: 'Point',
      coordinates: [f.geometry.coordinates[0]! + dLon, f.geometry.coordinates[1]! + dLat],
    },
    properties: { ...(f.properties ?? {}) },
  }));

  // 若请求的密度大于内置 8 点，使用黄金角螺旋在视口内确定性补充均匀分布采样点
  for (let i = shifted.length; i < count; i++) {
    const angle = i * 2.399963229728653; // 黄金角（弧度）
    const radiusScale = Math.sqrt((i + 1) / (count + 1));
    const lon = center[0] + Math.cos(angle) * ANALYSIS_SPAN_LON * 0.78 * radiusScale;
    const lat = center[1] + Math.sin(angle) * ANALYSIS_SPAN_LAT * 0.78 * radiusScale;
    const score = Math.round(35 + ((i * 29) % 62));
    shifted.push({
      type: 'Feature',
      id: `gen-poi-${i + 1}`,
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        name: `观测节点 #${i + 1}`,
        value: score,
        population: 6000 + score * 210,
        color: '#38bdf8',
      },
    });
  }

  return { type: 'FeatureCollection', features: shifted.slice(0, Math.max(6, count)) };
}

/**
 * 根据当前中心生成两块相交的规划多边形，供布尔运算测试使用。
 *
 * @param center - 目标中心 [lon, lat]
 * @returns 两块相交多边形 [polyA, polyB]
 */
function buildLocalizedParcels(
  center: readonly [number, number],
): readonly [Feature<PolygonGeometry>, Feature<PolygonGeometry>] {
  const baseCenter = [116.3974, 39.9093] as const;
  const dLon = center[0] - baseCenter[0];
  const dLat = center[1] - baseCenter[1];

  const shiftPoly = (f: Feature<PolygonGeometry>): Feature<PolygonGeometry> => ({
    type: 'Feature',
    id: f.id,
    geometry: {
      type: 'Polygon',
      coordinates: f.geometry.coordinates.map((ring) =>
        ring.map((pt) => [pt[0]! + dLon, pt[1]! + dLat] as Position),
      ),
    },
    properties: { ...(f.properties ?? {}) },
  });

  return [
    shiftPoly(DEFAULT_ANALYSIS_PARCELS.features[0]!),
    shiftPoly(DEFAULT_ANALYSIS_PARCELS.features[1]!),
  ];
}

/**
 * 执行指定的 `@gis-forge/analysis` 在线空间分析任务，并返回可直接注入 WebGPU 图层的矢量结果与双语摘要。
 *
 * @param input - 分析任务 ID、中心坐标、参数及可选高程采样器
 * @returns 包含分析记录与点/线/面结果要素的完整输出对象
 * @example
 * const result = runSpatialAnalysis({ taskId: 'buffer', center: [116.3974, 39.9093], paramValue: 800 });
 * @stability internal
 */
export function runSpatialAnalysis(input: AnalysisRunInput): AnalysisExecutionOutput {
  const spec = getAnalysisSpec(input.taskId);
  const safeParam = clampFinite(input.paramValue, spec.minParam, spec.maxParam, spec.defaultParam);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  let polygons: FeatureCollection<PolygonGeometry> = { type: 'FeatureCollection', features: [] };
  let lines: FeatureCollection<LineStringGeometry> = { type: 'FeatureCollection', features: [] };
  let points: FeatureCollection<PointGeometry> = { type: 'FeatureCollection', features: [] };
  let summaryZh = '';
  let summaryEn = '';

  switch (input.taskId) {
    case 'buffer': {
      // 优先使用用户在地图上标绘的点；否则在视口中心生成 3 圈同心测地线缓冲区（0.5R / 1.0R / 1.5R）
      const seeds = input.customPoints && input.customPoints.length > 0
        ? input.customPoints
        : [input.center];
      const radii = seeds.length === 1
        ? [safeParam * 0.5, safeParam, safeParam * 1.5]
        : [safeParam];

      const ringFeatures: Feature<PolygonGeometry>[] = [];
      const seedFeatures: Feature<PointGeometry>[] = [];

      seeds.forEach((coord, sIdx) => {
        const ptFeature: Feature<PointGeometry> = {
          type: 'Feature',
          id: `buf-seed-${sIdx}`,
          geometry: { type: 'Point', coordinates: [coord[0], coord[1]] },
          properties: { name: `缓冲中心 #${sIdx + 1}`, radiusM: safeParam },
        };
        seedFeatures.push(ptFeature);

        radii.forEach((radiusM, rIdx) => {
          const poly = BufferOps.pointBuffer(ptFeature, radiusM, 64);
          if (poly) {
            ringFeatures.push({
              ...poly,
              id: `buf-ring-${sIdx}-${rIdx}`,
              properties: {
                name: `${Math.round(radiusM)}m 测地缓冲区`,
                radiusM: Math.round(radiusM),
                color: CHOROPLETH_PALETTE[rIdx % CHOROPLETH_PALETTE.length],
              },
            });
          }
        });
      });

      polygons = { type: 'FeatureCollection', features: ringFeatures };
      lines = polygonsToOutlineLines(polygons);
      points = { type: 'FeatureCollection', features: seedFeatures };
      summaryZh = `基于 WGS84 Vincenty 测地线生成 ${ringFeatures.length} 个缓冲环（主半径 ${Math.round(safeParam)} m，每环 64 顶点）。`;
      summaryEn = `Generated ${ringFeatures.length} WGS84 Vincenty geodesic rings (primary radius ${Math.round(safeParam)} m, 64 segments).`;
      break;
    }

    case 'boolean': {
      const opIdx = Math.round(safeParam) % BOOLEAN_OP_MODES.length;
      const op = BOOLEAN_OP_MODES[opIdx]!;
      const [polyA, polyB] = buildLocalizedParcels(input.center);
      const result = BooleanOps.martinezBoolean(polyA, polyB, op);
      polygons = {
        type: 'FeatureCollection',
        features: result.features.map((f, i) => ({
          ...f,
          id: `bool-${op}-${i}`,
          properties: {
            operation: op,
            name: `布尔运算结果 (${op}) #${i + 1}`,
            color: spec.fillColor,
          },
        })),
      };
      // 同时输出原始两块多边形的边界线，直观对照布尔结果
      lines = polygonsToOutlineLines({
        type: 'FeatureCollection',
        features: [polyA, polyB, ...polygons.features],
      });
      summaryZh = `Martinez-Rueda 扫描线布尔运算 [${op}] 完成，输出 ${polygons.features.length} 个合法拓扑多边形。`;
      summaryEn = `Martinez-Rueda sweep-line [${op}] produced ${polygons.features.length} valid output polygon(s).`;
      break;
    }

    case 'contour': {
      const { dem, usedRealTerrain } = buildAnalysisDEM(input.center, input.sampleElevation);
      // 同时调用 IDW 对局部观测点执行插值，验证空间插值与等高线双链路
      const localized = buildLocalizedPoints(input.center, 8);
      const weighted: WeightedPoint[] = localized.features.map((f) => ({
        x: f.geometry.coordinates[0]!,
        y: f.geometry.coordinates[1]!,
        value: Number(f.properties?.value ?? 60),
      }));
      const idwGrid = InterpolationOps.idw(weighted, dem.bbox, 18, 18, 2);
      const contours = usedRealTerrain
        ? RasterOps.contour(dem, safeParam)
        : InterpolationOps.isolines(idwGrid, [45, 55, 65, 75, 85]);
      // 若间距设置较大导致真实高程无等高线，自动用 DEM 提取保证有结果
      const finalContours = contours.features.length > 0
        ? contours
        : RasterOps.contour(dem, Math.max(15, safeParam));

      lines = finalContours;
      points = localized;
      summaryZh = `${usedRealTerrain ? '采样真实地形 DEM' : 'IDW 插值表面'}提取 ${finalContours.features.length} 条等值线（间距 ${Math.round(safeParam)}）。`;
      summaryEn = `Extracted ${finalContours.features.length} isolines from ${usedRealTerrain ? 'live terrain DEM' : 'IDW interpolated grid'} (step ${Math.round(safeParam)}).`;
      break;
    }

    case 'voronoi': {
      const pointCount = Math.round(safeParam);
      const bbox = buildCenterBBox(input.center, ANALYSIS_SPAN_LON, ANALYSIS_SPAN_LAT);
      const localized = buildLocalizedPoints(input.center, pointCount);
      // 补充 4 个外框辅助锚点，避免外围种子点因邻接三角形不足 3 个被跳过
      const positions: Position[] = [
        ...localized.features.map((f) => f.geometry.coordinates),
        [bbox.west - 0.01, bbox.south - 0.01],
        [bbox.east + 0.01, bbox.south - 0.01],
        [bbox.east + 0.01, bbox.north + 0.01],
        [bbox.west - 0.01, bbox.north + 0.01],
      ];
      const rawVoronoi = GridOps.voronoi(positions, bbox);
      // 仅保留对应真实种子点的多边形并附带索引着色
      const cells = rawVoronoi.features
        .filter((f) => Number(f.properties?.pointIndex ?? 999) < localized.features.length)
        .map((f, idx) => ({
          ...f,
          id: `voronoi-cell-${idx}`,
          properties: {
            ...(f.properties ?? {}),
            name: `泰森服务区 #${idx + 1}`,
            color: CHOROPLETH_PALETTE[idx % CHOROPLETH_PALETTE.length],
          },
        }));

      polygons = { type: 'FeatureCollection', features: cells };
      lines = polygonsToOutlineLines(polygons);
      points = localized;
      summaryZh = `由 ${localized.features.length} 个种子点构建 Delaunay 对偶 Voronoi，生成 ${cells.length} 个泰森服务区。`;
      summaryEn = `Built ${cells.length} Voronoi service areas from ${localized.features.length} seed sites.`;
      break;
    }

    case 'hexgrid': {
      const bbox = buildCenterBBox(input.center, ANALYSIS_SPAN_LON * 0.9, ANALYSIS_SPAN_LAT * 0.9);
      const cosLat = Math.max(0.25, Math.cos((input.center[1] * Math.PI) / 180));
      const cellDeg = safeParam / (111_320 * cosLat);
      const rawHex = GridOps.hexGrid(bbox, Math.max(0.0015, cellDeg));
      const localized = buildLocalizedPoints(input.center, 16);
      const counted = AggregationOps.count(rawHex, localized);

      const nonEmptyCount = counted.features.filter((f) => Number(f.properties?.count ?? 0) > 0).length;
      polygons = {
        type: 'FeatureCollection',
        features: counted.features.map((f, idx) => {
          const count = Number(f.properties?.count ?? 0);
          const grade = Math.min(CHOROPLETH_PALETTE.length - 1, count);
          return {
            ...f,
            id: `hex-${idx}`,
            properties: {
              ...(f.properties ?? {}),
              name: `六角单元 #${idx + 1}`,
              color: CHOROPLETH_PALETTE[grade],
            },
          };
        }),
      };
      lines = polygonsToOutlineLines(polygons);
      points = localized;
      summaryZh = `生成 ${polygons.features.length} 个六角格网（边长 ${Math.round(safeParam)} m），其中 ${nonEmptyCount} 格命中观测点。`;
      summaryEn = `Generated ${polygons.features.length} hexagonal cells (${Math.round(safeParam)} m radius); ${nonEmptyCount} cells contain observations.`;
      break;
    }

    case 'viewshed': {
      const { dem, usedRealTerrain } = buildAnalysisDEM(input.center, input.sampleElevation);
      const observerRow = Math.floor(dem.rows / 2);
      const observerCol = Math.floor(dem.cols / 2);
      const visGrid = RasterOps.viewshed(dem, {
        observerRow,
        observerCol,
        observerHeight: safeParam,
        maxRadius: Math.floor(DEM_GRID_SIZE * 0.5),
      });

      polygons = rasterCellsToPolygons(
        visGrid,
        (val) => (val >= 0.5 ? 2 : -1),
        'visible',
      );
      lines = polygonsToOutlineLines(polygons);
      points = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'viewshed-observer',
            geometry: { type: 'Point', coordinates: [input.center[0], input.center[1]] },
            properties: {
              name: `通视观察点 (+${Math.round(safeParam)} m)`,
              observerHeight: safeParam,
              color: '#f59e0b',
            },
          },
        ],
      };

      const totalCells = dem.rows * dem.cols;
      const ratio = totalCells > 0 ? Math.round((polygons.features.length / totalCells) * 100) : 0;
      summaryZh = `${usedRealTerrain ? '真实地形' : '合成山地 DEM'} 360° 视线分析完成：可视覆盖率 ${ratio}%（${polygons.features.length}/${totalCells} 格，架高 ${Math.round(safeParam)} m）。`;
      summaryEn = `360° ${usedRealTerrain ? 'live terrain' : 'synthetic DEM'} viewshed: ${ratio}% visible (${polygons.features.length}/${totalCells} cells at +${Math.round(safeParam)} m).`;
      break;
    }

    case 'slope': {
      const { dem, usedRealTerrain } = buildAnalysisDEM(input.center, input.sampleElevation);
      const slopeGrid = RasterOps.slope(dem, 1.0);
      let maxSlope = 0;

      polygons = rasterCellsToPolygons(
        slopeGrid,
        (val) => {
          if (!Number.isFinite(val)) return -1;
          if (val > maxSlope) maxSlope = val;
          if (val < safeParam) return -1;
          if (val >= safeParam + 20) return 4;
          if (val >= safeParam + 10) return 3;
          return 2;
        },
        'slopeDeg',
      );
      lines = polygonsToOutlineLines(polygons);
      summaryZh = `Horn 3×3 梯度核检出 ${polygons.features.length} 个坡度 ≥ ${Math.round(safeParam)}° 的陡坡单元（最大坡度 ${maxSlope.toFixed(1)}°${usedRealTerrain ? '，真实地形' : ''}）。`;
      summaryEn = `Horn 3×3 kernel found ${polygons.features.length} steep cells ≥ ${Math.round(safeParam)}° (max slope ${maxSlope.toFixed(1)}°).`;
      break;
    }

    case 'jenks': {
      const numClasses = Math.round(safeParam);
      const bbox = buildCenterBBox(input.center, ANALYSIS_SPAN_LON * 0.85, ANALYSIS_SPAN_LAT * 0.85);
      const grid = GridOps.squareGrid(bbox, 0.009);
      const localized = buildLocalizedPoints(input.center, 16);
      // 为每个网格单元计算与最近点的加权指标值，然后运行 Fisher-Jenks 断裂
      const scores: number[] = grid.features.map((poly, idx) => {
        const ring = poly.geometry.coordinates[0]!;
        const cx = (ring[0]![0]! + ring[2]![0]!) * 0.5;
        const cy = (ring[0]![1]! + ring[2]![1]!) * 0.5;
        let weightedSum = 0;
        let weightSum = 0;
        for (const pt of localized.features) {
          const dx = cx - pt.geometry.coordinates[0]!;
          const dy = cy - pt.geometry.coordinates[1]!;
          const w = 1 / (dx * dx + dy * dy + 1e-6);
          weightedSum += w * Number(pt.properties?.value ?? 50);
          weightSum += w;
        }
        return Number(((weightedSum / Math.max(weightSum, 1e-6)) + (idx % 5) * 1.5).toFixed(1));
      });

      const breaks = ClassificationOps.jenks(scores, numClasses);
      const classified = grid.features.map((poly, idx) => {
        const v = scores[idx] ?? 0;
        let cls = 0;
        for (let b = 1; b < breaks.length - 1; b++) {
          if (v > breaks[b]!) cls = b;
        }
        return {
          ...poly,
          id: `jenks-cell-${idx}`,
          properties: {
            ...(poly.properties ?? {}),
            score: v,
            jenksClass: cls + 1,
            color: CHOROPLETH_PALETTE[Math.min(CHOROPLETH_PALETTE.length - 1, cls)],
          },
        };
      });

      polygons = { type: 'FeatureCollection', features: classified };
      lines = polygonsToOutlineLines(polygons);
      const breakText = breaks.map((b) => b.toFixed(1)).join(' / ');
      summaryZh = `Fisher-Jenks ${numClasses} 级自然断裂完成，共分类 ${classified.length} 格；断点：[${breakText}]。`;
      summaryEn = `Fisher-Jenks ${numClasses}-class breaks computed across ${classified.length} cells: [${breakText}].`;
      break;
    }

    case 'aggregate': {
      const dim = Math.round(safeParam);
      const bbox = buildCenterBBox(input.center, ANALYSIS_SPAN_LON * 0.9, ANALYSIS_SPAN_LAT * 0.9);
      const cellSize = Math.max(
        (bbox.east - bbox.west) / dim,
        (bbox.north - bbox.south) / dim,
      );
      const zones = GridOps.squareGrid(bbox, cellSize);
      const localized = buildLocalizedPoints(input.center, 18);
      const withCount = AggregationOps.count(zones, localized);
      const withAvg = AggregationOps.avg(withCount, localized, 'value');
      const withSum = AggregationOps.sum(withAvg, localized, 'population');

      let totalMatched = 0;
      const styledZones = withSum.features.map((f, idx) => {
        const count = Number(f.properties?.count ?? 0);
        const avg = f.properties?.avg;
        const popSum = f.properties?.sum;
        totalMatched += count;
        return {
          ...f,
          id: `agg-zone-${idx}`,
          properties: {
            name: `统计片区 #${idx + 1}`,
            count,
            avgValue: typeof avg === 'number' ? Number(avg.toFixed(1)) : 0,
            totalPopulation: typeof popSum === 'number' ? Math.round(popSum) : 0,
            color: CHOROPLETH_PALETTE[Math.min(CHOROPLETH_PALETTE.length - 1, count)],
          },
        };
      });

      polygons = { type: 'FeatureCollection', features: styledZones };
      lines = polygonsToOutlineLines(polygons);
      points = localized;
      summaryZh = `完成 ${styledZones.length} 个片区的点面空间汇总，累计聚合 ${totalMatched} 个观测点（含 count/avg/sum）。`;
      summaryEn = `Aggregated ${totalMatched} observations across ${styledZones.length} zones (count, avg, sum).`;
      break;
    }
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const durationMs = Math.max(0.1, Number((t1 - t0).toFixed(2)));
  const featureCount = polygons.features.length + lines.features.length + points.features.length;

  const layerIds: string[] = [];
  if (polygons.features.length > 0) layerIds.push('studio-analysis-fill');
  if (lines.features.length > 0) layerIds.push('studio-analysis-line');
  if (points.features.length > 0) layerIds.push('studio-analysis-points');

  return {
    record: {
      taskId: input.taskId,
      paramValue: safeParam,
      durationMs,
      featureCount,
      summaryZh,
      summaryEn,
      layerIds,
    },
    polygons,
    lines,
    points,
    fillColor: spec.fillColor,
    strokeColor: spec.strokeColor,
  };
}
