/**
 * @file GIS-Forge 门户与 Studio 全局共享类型定义。
 * 统一规范首页门户、在线体验工作台、功能实验室、API 文档与引擎监控台的状态契约。
 */

import type { Feature } from '../packages/core/src/types/feature.ts';

/** 顶栏 5 大一级页面标识。 */
export type StudioPageId = 'home' | 'workbench' | 'examples' | 'api' | 'telemetry';

/** 工作台场景标识（`'default'` 表示无预置案例时的纯净基础工作台）。 */
export type StudioSceneId = string;

/** 工作台左侧 5 组功能抽屉标识。 */
export type WorkbenchRailId = 'scenes' | 'layers' | 'tools' | 'analysis' | 'effects';

/** 工作台右侧检查器 3 个页签标识。 */
export type InspectorTabId = 'attributes' | 'style' | 'code';

/** 统一视图维度模式（与 MapFull 的 WorldMode 对齐）。 */
export type StudioViewMode = '2d' | '25d' | '3d';

/** 界面配色主题模式。 */
export type ThemeMode = 'dark' | 'light';

/** 界面语言代码。 */
export type StudioLocale = 'zh' | 'en';

/** 在线体验工作台的交互工具标识。 */
export type WorkbenchToolId =
  | 'pan'
  | 'draw-point'
  | 'draw-line'
  | 'draw-polygon'
  | 'measure-distance'
  | 'measure-area'
  | 'select-pick';

/** 在线空间分析算法标识（对应 @gis-forge/analysis 9 大模块）。 */
export type AnalysisTaskId =
  | 'buffer'
  | 'boolean'
  | 'contour'
  | 'voronoi'
  | 'hexgrid'
  | 'viewshed'
  | 'slope'
  | 'jenks'
  | 'aggregate';

/** 工作台底图数据源预设标识。 */
export type BasemapPresetId = 'online' | 'natural-earth';

/** 单个受管图层的 UI 状态快照。 */
export interface ManagedLayerItem {
  /** 图层唯一 ID（与 MapFull / Globe3D 图层 ID 一致）。 */
  readonly id: string;
  /** 图层展示名称。 */
  readonly name: string;
  /** 图层英文名称。 */
  readonly nameEn: string;
  /** 图层渲染类型（raster / cesium-terrain / fill / line / circle / fill-extrusion / mesh）。 */
  readonly kind: string;
  /** 是否可见。 */
  readonly visible: boolean;
  /** 图层透明度，范围 [0, 1]。 */
  readonly opacity: number;
  /** 是否允许用户直接删除（如拖拽导入的 GeoJSON 或分析结果图层）。 */
  readonly removable?: boolean;
  /** 关联数据源 ID。 */
  readonly sourceId?: string;
}

/** 工作台三维环境与光照参数状态。 */
export interface EnvironmentEffectsState {
  /** 是否启用物理大气渲染。 */
  readonly atmosphere: boolean;
  /** 是否启用体积云（Globe3D 模式生效）。 */
  readonly clouds: boolean;
  /** 云覆盖率 [0, 1]（Globe3D 模式生效）。 */
  readonly cloudCoverage: number;
  /** 是否启用建筑/地形阴影。 */
  readonly shadows: boolean;
  /** 模拟太阳当地时间（UTC+8 小时，范围 [0, 24]）。 */
  readonly sunHour: number;
}

/** 工作台可编辑样式参数快照（同步至图层 paint 属性和实时代码生成）。 */
export interface ActiveStyleState {
  /** 主填充 / 描边 / 建筑主题色（十六进制）。 */
  readonly primaryColor: string;
  /** 图层主透明度 [0.1, 1]。 */
  readonly opacity: number;
  /** 建筑或分析区域高度缩放因子（米）。 */
  readonly extrusionHeight: number;
  /** 地形高程夸张倍数 [0, 3]。 */
  readonly terrainExaggeration: number;
}

/** 相机与视口实时状态读数。 */
export interface CameraTelemetry {
  /** 当前中心经纬度 [lon, lat]（度）。 */
  readonly center: readonly [number, number];
  /** 当前缩放级别。 */
  readonly zoom: number;
  /** 俯仰角（度）。 */
  readonly pitch: number;
  /** 方位角（度）。 */
  readonly bearing: number;
  /** 3D 视距或高度（米，可选）。 */
  readonly altitude?: number;
}

/** GPU 拾取或选中的地理要素快照。 */
export interface SelectedFeatureInfo {
  /** 要素标题。 */
  readonly title: string;
  /** 所属图层 ID。 */
  readonly layerId: string;
  /** 所属数据源 ID。 */
  readonly sourceId: string;
  /** 拾取或要素中心经纬度 [lon, lat]（度）。 */
  readonly coordinates: readonly [number, number];
  /** 实时采样到的高程（米，未采样为 null）。 */
  readonly elevation: number | null;
  /** 要素属性键值对。 */
  readonly properties: Readonly<Record<string, unknown>>;
  /** 原始 GeoJSON Feature（若可用）。 */
  readonly raw?: Feature;
}

/** 单次空间分析的运行参数与结果摘要。 */
export interface AnalysisRunRecord {
  /** 执行的分析模块 ID。 */
  readonly taskId: AnalysisTaskId;
  /** 核心数值参数（如缓冲半径米、等高距米、分类数等）。 */
  readonly paramValue: number;
  /** 算法执行耗时（毫秒）。 */
  readonly durationMs: number;
  /** 生成的要素数量。 */
  readonly featureCount: number;
  /** 结果关键统计摘要（中文）。 */
  readonly summaryZh: string;
  /** 结果关键统计摘要（英文）。 */
  readonly summaryEn: string;
  /** 写入地图的结果图层 ID 列表。 */
  readonly layerIds: readonly string[];
}

/** 引擎监控台实时遥测快照（由真实 WebGPU 渲染循环写入）。 */
export interface EngineTelemetrySnapshot {
  /** 数据来源中文标识（如 首页预览 / MapFull 工作台 / Globe3D / Sandcastle）。 */
  readonly sourceName: string;
  /** 数据来源英文标识（可选，未提供时回退至 `sourceName`）。 */
  readonly sourceNameEn?: string;
  /** 当前活跃投影模式。 */
  readonly mode: StudioViewMode;
  /** 实时帧率（FPS）。 */
  readonly fps: number;
  /** 估算单帧耗时（毫秒）。 */
  readonly frameTimeMs: number;
  /** 当前可见瓦片数。 */
  readonly visibleTiles: number;
  /** 纹理/瓦片缓存估算显存占用（MB）。 */
  readonly memoryMb: number;
  /** 当前活跃图层数。 */
  readonly layerCount: number;
  /** 浏览器是否支持原生 WebGPU。 */
  readonly webgpuAvailable: boolean;
  /** WebGPU 适配器/渲染器中文摘要信息。 */
  readonly adapterLabel: string;
  /** WebGPU 适配器/渲染器英文摘要信息（可选，未提供时回退至 `adapterLabel`）。 */
  readonly adapterLabelEn?: string;
  /** 深度策略（GIS-Forge 强制有限远平面 Reversed-Z）。 */
  readonly depthMode: 'Finite Reversed-Z (clear=0.0, greater-equal)';
  /** 最近 30 次采样的 FPS 历史序列。 */
  readonly fpsHistory: readonly number[];
  /** 最近一次更新时间戳（ms）。 */
  readonly updatedAt: number;
}

/** 门户路由目标状态（与 URL hash 双向同步）。 */
export interface StudioRouteState {
  /** 当前激活的一级页面。 */
  readonly page: StudioPageId;
  /** 工作台精选场景 ID。 */
  readonly scene: StudioSceneId;
  /** 工作台左侧抽屉 ID。 */
  readonly rail: WorkbenchRailId;
  /** 可选预选的功能实验室示例 ID。 */
  readonly exampleId?: string;
  /** 可选 API 文档目标包 ID（如 `preset-full`）。 */
  readonly apiPkg?: string;
  /** 可选 API 文档目标导出符号名（如 `MapFull`）。 */
  readonly apiSymbol?: string;
  /** 可选 API 文档目标成员名（如 `setMode`）。 */
  readonly apiMember?: string;
}
