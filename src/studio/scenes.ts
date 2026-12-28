/**
 * @file 门户与工作台共享的场景注册表与默认纯净工作台配置。
 * 当前在线体验预置案例已按需求清空（`STUDIO_SCENES.length === 0`），工作台默认启动纯净原生 WebGPU
 * `MapFull` 基础地球画布；后续按需逐项实现的场景只需追加注册至 `STUDIO_SCENES` 即可自动接入。
 */

import type { StudioSceneId, StudioViewMode, WorkbenchRailId } from './types.ts';

/** 单个在线工作台场景的完整描述。 */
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
  /** 场景是否挂载真实高程地形图层。 */
  readonly hasTerrain: boolean;
  /** 场景是否包含三维拉伸建筑图层。 */
  readonly hasExtrusionBuildings: boolean;
  /** 进入工作台时默认展开的左侧功能抽屉。 */
  readonly defaultRail: WorkbenchRailId;
}

/**
 * 在线工作台基础地球默认挂载的全球 Quantized-Mesh 真实高程地形服务地址。
 * 在 `map.ready()` 之后异步挂载，保证首屏秒开零阻塞并在首帧后平滑升级为 GPU 顶点位移 3D 地形。
 */
export const DEFAULT_TERRAIN_URL =
  'https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/';

/**
 * 无预置案例时的默认纯净工作台配置。
 * 启动基础原生 WebGPU `MapFull` 地球画布、默认全球 Quantized-Mesh 真实地形与通用交互工具，
 * 不预挂载任何演示案例资产（`STUDIO_SCENES.length === 0`）。
 */
export const DEFAULT_WORKBENCH_SCENE: StudioSceneDefinition = {
  id: 'default',
  engine: 'map-full',
  nameZh: '在线工作台',
  nameEn: 'Live Workbench',
  tag: 'MapFull · 2D / 2.5D / 3D · Terrain',
  descZh: '纯净原生 WebGPU 基础地球画布，默认挂载全球 Quantized-Mesh 3D 地形，支持 2D/2.5D/3D 单画布无缝切换、底图切换、本地 GeoJSON 拖拽叠加与实时代码同步。',
  descEn: 'Clean native WebGPU base Earth canvas with default global Quantized-Mesh 3D terrain, seamless 2D/2.5D/3D morphing, basemap switching, local GeoJSON drag-and-drop, and live SDK code sync.',
  defaultMode: '3d',
  center: [108.0, 34.0],
  zoom: 2.6,
  pitch: 0,
  bearing: 0,
  hasTerrain: true,
  hasExtrusionBuildings: false,
  defaultRail: 'scenes',
};

/**
 * 在线体验预置场景注册表。
 * 当前按需求清零（0 个预置案例），等待后续按用户具体需求逐一构建并注册。
 */
export const STUDIO_SCENES: readonly StudioSceneDefinition[] = [];

/**
 * 按 ID 查找已注册的在线体验场景定义；未匹配或场景库为空时返回默认纯净工作台配置。
 *
 * @param id - 场景标识（可选）
 * @returns 匹配的场景定义或 {@link DEFAULT_WORKBENCH_SCENE}
 * @example const scene = getStudioScene('default')
 * @stability internal
 */
export function getStudioScene(id?: StudioSceneId): StudioSceneDefinition {
  if (id) {
    const matched = STUDIO_SCENES.find((s) => s.id === id);
    if (matched) return matched;
  }
  return DEFAULT_WORKBENCH_SCENE;
}
