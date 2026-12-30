/**
 * @file GIS-Forge 在线空间分析任务元数据目录（轻量无重算法依赖）。
 * 供工作台抽屉与属性面板在冷启动阶段展示 9 大空间分析任务配置，
 * 避免在用户尚未执行分析前静态引入 `@gis-forge/analysis` 与外部几何计算模块。
 */

import type { AnalysisTaskId } from './types.ts';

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
  /** 参数中文单位后缀（如 m / ° / 类）。 */
  readonly paramUnit: string;
  /** 参数英文单位后缀（可选，未提供时回退至 `paramUnit`）。 */
  readonly paramUnitEn?: string;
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
    paramUnitEn: ' classes',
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
