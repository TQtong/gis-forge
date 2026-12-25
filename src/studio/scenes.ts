/**
 * @file 门户与工作台共享的四大精选在线场景配置与示例空间数据集。
 * 供首页展示卡片、第二界面在线体验工作台、⌘K 命令面板及实时代码生成器共同消费。
 */

import type { Feature, FeatureCollection, PointGeometry, PolygonGeometry } from '../packages/core/src/types/index.ts';
import type { StudioSceneId, StudioViewMode } from './types.ts';

/** 单个内置在线精选场景的完整描述。 */
export interface StudioSceneDefinition {
  /** 场景唯一标识。 */
  readonly id: StudioSceneId;
  /** 底层引擎预设类型：MapFull 统一多维场景或 Globe3D 物理特效地球。 */
  readonly engine: 'map-full' | 'globe-3d';
  /** 中文标题。 */
  readonly nameZh: string;
  /** 英文标题。 */
  readonly nameEn: string;
  /** 核心技术标签。 */
  readonly tag: string;
  /** 中文场景简介。 */
  readonly descZh: string;
  /** 英文场景简介。 */
  readonly descEn: string;
  /** 默认视图模式。 */
  readonly defaultMode: StudioViewMode;
  /** 初始中心经纬度 [lon, lat]（度）。 */
  readonly center: readonly [number, number];
  /** 初始缩放级别。 */
  readonly zoom: number;
  /** 初始俯仰角（度）。 */
  readonly pitch: number;
  /** 初始方位角（度）。 */
  readonly bearing: number;
  /** 场景是否挂载 Quantized-Mesh 真实地形。 */
  readonly hasTerrain: boolean;
  /** 场景是否挂载江湾港/陆家嘴三维建筑与水系数据。 */
  readonly hasHarborBuildings: boolean;
  /** 场景是否挂载城市空间分析示范要素。 */
  readonly hasAnalysisSandbox: boolean;
  /** 进入工作台时默认展开的左侧功能抽屉。 */
  readonly defaultRail: 'scenes' | 'layers' | 'tools' | 'analysis' | 'effects';
}

/** 自建 Quantized-Mesh 真实地形服务地址（供华山地形等场景使用）。 */
export const UGIS_TERRAIN_URL =
  'https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/';

/** 全部 4 个内置在线精选场景定义。 */
export const STUDIO_SCENES: readonly StudioSceneDefinition[] = [
  {
    id: 'huashan',
    engine: 'map-full',
    nameZh: '华山 3D 真实地形',
    nameEn: 'Mount Hua 3D Terrain',
    tag: 'Quantized-Mesh · GPU 位移 · 1.8×',
    descZh: '全 GPU 顶点位移高程地形、实时四邻域山影、自动贴地标注与 2D/2.5D/3D 单画布无缝切换。',
    descEn: 'GPU vertex-displacement Quantized-Mesh terrain, live hillshade, surface-clamped markers, and seamless 2D/2.5D/3D morph.',
    defaultMode: '3d',
    center: [110.08, 34.485],
    zoom: 13.6,
    pitch: 52,
    bearing: 18,
    hasTerrain: true,
    hasHarborBuildings: false,
    hasAnalysisSandbox: false,
    defaultRail: 'scenes',
  },
  {
    id: 'harbor',
    engine: 'map-full',
    nameZh: '江湾港 / 陆家嘴 3D 建筑群',
    nameEn: 'Harbor 3D Buildings & Picking',
    tag: 'Fill-Extrusion · GPU Color-ID Picking',
    descZh: '多图层三维拉伸建筑群、立体桥梁网格、建筑投影阴影与像素级异步 GPU 要素拾取高亮。',
    descEn: 'Multi-layer 3D extruded buildings, 3D bridge meshes, projected shadows, and async GPU Color-ID feature picking.',
    defaultMode: '25d',
    center: [121.495, 31.24],
    zoom: 15.2,
    pitch: 52,
    bearing: 24,
    hasTerrain: false,
    hasHarborBuildings: true,
    hasAnalysisSandbox: false,
    defaultRail: 'layers',
  },
  {
    id: 'globe',
    engine: 'globe-3d',
    nameZh: '全球极区无缝物理地球',
    nameEn: 'Global Seamless 3D Globe',
    tag: 'Globe3D · 物理大气 · 体积云 · 极区无缝',
    descZh: 'WGS84 真椭球体、物理大气散射、体积云层、极区无缝渲染与实时星历太阳光照控制。',
    descEn: 'True WGS84 ellipsoid with physical atmosphere, volumetric clouds, seamless polar coverage, and astronomical solar clock.',
    defaultMode: '3d',
    center: [116.3974, 39.9093],
    zoom: 2.25,
    pitch: 0,
    bearing: 0,
    hasTerrain: false,
    hasHarborBuildings: false,
    hasAnalysisSandbox: false,
    defaultRail: 'effects',
  },
  {
    id: 'analysis',
    engine: 'map-full',
    nameZh: '城市空间分析沙箱',
    nameEn: 'Spatial Analysis Sandbox',
    tag: '@gis-forge/analysis · 9 大纯自研算法',
    descZh: '预置城市传感器点阵与规划地块，在线一键运行缓冲、布尔叠加、等高线、Voronoi、视域与 Jenks 分级。',
    descEn: 'Preloaded urban sensors and planning parcels for one-click buffer, boolean, contour, Voronoi, viewshed, and Jenks runs.',
    defaultMode: '25d',
    center: [116.3974, 39.9093],
    zoom: 12.6,
    pitch: 32,
    bearing: 0,
    hasTerrain: false,
    hasHarborBuildings: false,
    hasAnalysisSandbox: true,
    defaultRail: 'analysis',
  },
];

/**
 * 按 ID 查找精选场景定义；未知 ID 自动回退至默认首场景（华山地形）。
 *
 * @param id - 场景标识
 * @returns 匹配的场景定义
 * @example const scene = getStudioScene('harbor')
 * @stability internal
 */
export function getStudioScene(id: StudioSceneId): StudioSceneDefinition {
  return STUDIO_SCENES.find((s) => s.id === id) ?? STUDIO_SCENES[0]!;
}

/** 华山主峰及核心观测点示例要素（自动贴合真实高程表面）。 */
export const HUASHAN_LANDMARKS: FeatureCollection<PointGeometry> = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'huashan-south',
      geometry: { type: 'Point', coordinates: [110.0789, 34.4775] },
      properties: { name: '华山南峰（落雁峰）', height: 2154.9, category: '主峰', color: '#38bdf8' },
    },
    {
      type: 'Feature',
      id: 'huashan-west',
      geometry: { type: 'Point', coordinates: [110.0748, 34.4814] },
      properties: { name: '华山西峰（莲花峰）', height: 2082.6, category: '主峰', color: '#22c55e' },
    },
    {
      type: 'Feature',
      id: 'huashan-east',
      geometry: { type: 'Point', coordinates: [110.0842, 34.4822] },
      properties: { name: '华山东峰（朝阳峰）', height: 2096.2, category: '主峰', color: '#f59e0b' },
    },
    {
      type: 'Feature',
      id: 'huashan-north',
      geometry: { type: 'Point', coordinates: [110.0808, 34.4968] },
      properties: { name: '华山北峰（云台峰）', height: 1614.9, category: '峰峦', color: '#a855f7' },
    },
  ],
};

/** 空间分析沙箱预置的城市观测站/POI 点阵（含温度与客流观测值，供插值/聚类/聚合/缓冲使用）。 */
export const SANDBOX_SAMPLE_POINTS: FeatureCollection<PointGeometry> = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', id: 'poi-1', geometry: { type: 'Point', coordinates: [116.3974, 39.9093] }, properties: { name: '中心枢纽站', value: 92, elevation: 54, population: 18500, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-2', geometry: { type: 'Point', coordinates: [116.379, 39.918] }, properties: { name: '西城观测点', value: 68, elevation: 62, population: 12400, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-3', geometry: { type: 'Point', coordinates: [116.418, 39.916] }, properties: { name: '东贸商务节点', value: 86, elevation: 48, population: 22100, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-4', geometry: { type: 'Point', coordinates: [116.412, 39.896] }, properties: { name: '南城交通站', value: 54, elevation: 44, population: 9800, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-5', geometry: { type: 'Point', coordinates: [116.382, 39.898] }, properties: { name: '西南生态园', value: 41, elevation: 58, population: 6200, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-6', geometry: { type: 'Point', coordinates: [116.396, 39.927] }, properties: { name: '北环监测塔', value: 77, elevation: 67, population: 14900, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-7', geometry: { type: 'Point', coordinates: [116.426, 39.905] }, properties: { name: '东郊科创港', value: 63, elevation: 45, population: 11200, color: '#38bdf8' } },
    { type: 'Feature', id: 'poi-8', geometry: { type: 'Point', coordinates: [116.372, 39.907] }, properties: { name: '金融服务核', value: 95, elevation: 56, population: 24300, color: '#38bdf8' } },
  ],
};

/** 空间分析沙箱预置的两块相交城市规划地块（用于布尔叠加、拓扑与空间聚合演示）。 */
export const SANDBOX_PARCELS: FeatureCollection<PolygonGeometry> = {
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
      properties: { name: '核心更新片区 A', zone: 'CBD', color: '#38bdf8' },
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
      properties: { name: '生态廊道规划区 B', zone: 'Eco', color: '#22c55e' },
    },
  ],
};

/** 导出给分析模块使用的单个示例点要素（沙箱中心）。 */
export const SANDBOX_FOCUS_POINT: Feature<PointGeometry> = SANDBOX_SAMPLE_POINTS.features[0]!;
