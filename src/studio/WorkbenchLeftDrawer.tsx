/**
 * @file 在线体验工作台左侧活动栏（Activity Rail）与 5 大语境抽屉面板。
 * 包含：精选场景与相机书签、图层与本地 GeoJSON 导入、标绘与测地线量测、9 大空间分析、三维物理特效。
 */

import { useRef, type ChangeEvent, type ReactElement } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  Globe2,
  Layers,
  MapPin,
  MousePointerClick,
  PenTool,
  Play,
  Ruler,
  Sparkles,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { GLOBE_PRESETS } from '../components/layout/effects-presets.ts';
import { ANALYSIS_CATALOG, getAnalysisSpec } from './analysis-catalog.ts';
import { getStudioMessages } from './i18n.ts';
import {
  DEFAULT_WORKBENCH_SCENE,
  STUDIO_SCENES,
  type StudioSceneDefinition,
} from './scenes.ts';
import type {
  AnalysisRunRecord,
  AnalysisTaskId,
  BasemapPresetId,
  EnvironmentEffectsState,
  ManagedLayerItem,
  StudioLocale,
  StudioSceneId,
  WorkbenchRailId,
  WorkbenchToolId,
} from './types.ts';
import { formatArea, formatDistance, type SketchSessionState } from './workbench-tools.ts';

/** 快速视点书签项定义。 */
export interface CameraBookmarkItem {
  /** 唯一标识。 */
  readonly id: string;
  /** 中文名。 */
  readonly labelZh: string;
  /** 英文名。 */
  readonly labelEn: string;
  /** 所属场景 ID。 */
  readonly sceneId: StudioSceneId;
  /** 目标中心 [lon, lat]。 */
  readonly center: readonly [number, number];
  /** 目标缩放级别。 */
  readonly zoom: number;
  /** 目标俯仰角（度）。 */
  readonly pitch: number;
  /** 目标方位角（度）。 */
  readonly bearing: number;
}

/** 工作台左侧抽屉 Props 契约。 */
export interface WorkbenchLeftDrawerProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 当前激活场景。 */
  readonly scene: StudioSceneDefinition;
  /** 当前激活抽屉 ID。 */
  readonly activeRail: WorkbenchRailId;
  /** 左侧抽屉是否展开。 */
  readonly open: boolean;
  /** 切换抽屉展开状态。 */
  readonly onToggleOpen: () => void;
  /** 选择活动栏抽屉。 */
  readonly onSelectRail: (rail: WorkbenchRailId) => void;
  /** 切换内置场景。 */
  readonly onSelectScene: (sceneId: StudioSceneId) => void;
  /** 飞行至指定视点书签。 */
  readonly onJumpBookmark: (bookmark: CameraBookmarkItem) => void;
  /** 当前底图预设（在线/离线）。 */
  readonly basemap: BasemapPresetId;
  /** 切换底图预设。 */
  readonly onChangeBasemap: (basemap: BasemapPresetId) => void;
  /** 底图来源状态提示。 */
  readonly basemapNotice: string;
  /** 当前受管图层列表。 */
  readonly layers: readonly ManagedLayerItem[];
  /** 切换图层可见性。 */
  readonly onToggleLayerVisible: (layerId: string) => void;
  /** 调整图层透明度。 */
  readonly onChangeLayerOpacity: (layerId: string, opacity: number) => void;
  /** 移除自定义或分析图层。 */
  readonly onRemoveLayer: (layerId: string) => void;
  /** 当前地形夸张倍数。 */
  readonly terrainExaggeration: number;
  /** 调整地形夸张倍数。 */
  readonly onChangeTerrainExaggeration: (value: number) => void;
  /** 上传本地 GeoJSON 文件。 */
  readonly onUploadGeoJSONFile: (file: File) => void;
  /** GeoJSON 上传状态提示。 */
  readonly uploadMessage: string | null;
  /** 当前激活标绘/量测工具。 */
  readonly activeTool: WorkbenchToolId;
  /** 切换交互工具。 */
  readonly onSelectTool: (tool: WorkbenchToolId) => void;
  /** 当前标绘与量测会话状态。 */
  readonly sketch: SketchSessionState;
  /** 完成当前折线/多边形绘制。 */
  readonly onFinishActiveSketch: () => void;
  /** 导出当前标绘为 GeoJSON 文件。 */
  readonly onExportSketch: () => void;
  /** 清空全部标绘与量测图形。 */
  readonly onClearSketch: () => void;
  /** 当前选中的分析任务 ID。 */
  readonly selectedAnalysis: AnalysisTaskId;
  /** 切换分析任务。 */
  readonly onSelectAnalysis: (taskId: AnalysisTaskId) => void;
  /** 当前分析参数值。 */
  readonly analysisParam: number;
  /** 修改分析参数值。 */
  readonly onChangeAnalysisParam: (value: number) => void;
  /** 执行选中的空间分析并叠加至 WebGPU 图层。 */
  readonly onRunAnalysis: () => void;
  /** 清除分析结果图层。 */
  readonly onClearAnalysis: () => void;
  /** 最近一次分析执行记录。 */
  readonly lastAnalysis: AnalysisRunRecord | null;
  /** 当前三维环境特效配置。 */
  readonly effects: EnvironmentEffectsState;
  /** 更新三维环境特效配置。 */
  readonly onChangeEffects: (patch: Partial<EnvironmentEffectsState>) => void;
  /** 应用 Globe3D 官方视觉预设。 */
  readonly onApplyGlobePreset: (presetId: string) => void;
  /** 当前激活的 Globe3D 预设 ID。 */
  readonly activeGlobePreset: string;
  /** Globe3D 演示建筑场景开关。 */
  readonly globeDemoScene: boolean;
  /** 切换 Globe3D 演示建筑场景。 */
  readonly onToggleGlobeDemoScene: (enabled: boolean) => void;
}

/**
 * 快捷视点书签注册表。
 * 为已注册案例场景提供一键工程观测视角与 2D 平面切换。
 */
export const WORKBENCH_BOOKMARKS: readonly CameraBookmarkItem[] = [
  {
    id: 'reservoir-overview',
    labelZh: '峡谷大坝全景俯瞰',
    labelEn: 'Gorge & Dam Overview',
    sceneId: 'reservoir-dam',
    center: [102.905, 27.2235],
    zoom: 14.2,
    pitch: 54,
    bearing: 24,
  },
  {
    id: 'reservoir-spillway-front',
    labelZh: '正面挑流泄洪仰视',
    labelEn: 'Spillway Front View',
    sceneId: 'reservoir-dam',
    center: [102.905, 27.2212],
    zoom: 15.4,
    pitch: 66,
    bearing: 4,
  },
  {
    id: 'reservoir-upstream-basin',
    labelZh: '上游库区降雨蓄水',
    labelEn: 'Upstream Impoundment',
    sceneId: 'reservoir-dam',
    center: [102.905, 27.2275],
    zoom: 14.7,
    pitch: 52,
    bearing: 168,
  },
  {
    id: 'reservoir-gates-closeup',
    labelZh: '坝顶 5 孔闸门近景',
    labelEn: 'Radial Gates Close-Up',
    sceneId: 'reservoir-dam',
    center: [102.9052, 27.2226],
    zoom: 16.2,
    pitch: 58,
    bearing: 32,
  },
  {
    id: 'reservoir-plan-2d',
    labelZh: '2D 水文平面总览',
    labelEn: '2D Hydro Plan View',
    sceneId: 'reservoir-dam',
    center: [102.905, 27.225],
    zoom: 13.9,
    pitch: 0,
    bearing: 0,
  },
];

const TOOL_LIST: readonly {
  readonly id: WorkbenchToolId;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly hintZh: string;
  readonly hintEn: string;
}[] = [
  { id: 'pan', labelZh: '自由漫游', labelEn: 'Pan / Orbit', hintZh: '拖拽浏览与滚轮缩放', hintEn: 'Drag pan & scroll zoom' },
  { id: 'select-pick', labelZh: 'GPU 拾取', labelEn: 'GPU Pick', hintZh: '点击要素读取属性与高程', hintEn: 'Click feature for GPU ID pick' },
  { id: 'draw-point', labelZh: '标绘点位', labelEn: 'Draw Point', hintZh: '点击画布放置地理点标记', hintEn: 'Click canvas to drop point' },
  { id: 'draw-line', labelZh: '标绘折线', labelEn: 'Draw Line', hintZh: '连续点击折线，双击结束', hintEn: 'Click vertices, double-click finish' },
  { id: 'draw-polygon', labelZh: '标绘面域', labelEn: 'Draw Polygon', hintZh: '点击多边形，双击闭合', hintEn: 'Click ring, double-click close' },
  { id: 'measure-distance', labelZh: '测地线测距', labelEn: 'Measure Dist', hintZh: 'WGS84 椭球球面距离', hintEn: 'WGS84 geodesic length' },
  { id: 'measure-area', labelZh: '球面测面', labelEn: 'Measure Area', hintZh: 'WGS84 球面超量面积', hintEn: 'Spherical excess area' },
];

/**
 * 渲染工作台左侧 5 组垂直活动栏图标和可折叠的语境功能抽屉。
 *
 * @param props - 工作台左侧抽屉受控状态与回调
 * @returns 左侧工作台导航与工具面板
 * @example <WorkbenchLeftDrawer {...props} />
 * @stability internal
 */
export function WorkbenchLeftDrawer(props: WorkbenchLeftDrawerProps): ReactElement {
  const { locale, scene, activeRail, open } = props;
  const t = getStudioMessages(locale);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const railItems: readonly {
    readonly id: WorkbenchRailId;
    readonly label: string;
    readonly icon: ReactElement;
  }[] = [
    { id: 'scenes', label: t.workbench.railScenes, icon: <Globe2 aria-hidden="true" className="h-4 w-4" /> },
    { id: 'layers', label: t.workbench.railLayers, icon: <Layers aria-hidden="true" className="h-4 w-4" /> },
    { id: 'tools', label: t.workbench.railTools, icon: <PenTool aria-hidden="true" className="h-4 w-4" /> },
    { id: 'analysis', label: t.workbench.railAnalysis, icon: <FlaskConical aria-hidden="true" className="h-4 w-4" /> },
    { id: 'effects', label: t.workbench.railEffects, icon: <Sparkles aria-hidden="true" className="h-4 w-4" /> },
  ];

  const sceneBookmarks = WORKBENCH_BOOKMARKS.filter((b) => b.sceneId === scene.id);
  const currentSpec = getAnalysisSpec(props.selectedAnalysis);

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>): void => {
    const file = ev.target.files?.[0];
    if (file) {
      props.onUploadGeoJSONFile(file);
    }
    ev.target.value = '';
  };

  return (
    <aside
      aria-label={locale === 'en' ? 'Workbench tool drawers' : '工作台工具抽屉'}
      className="relative z-20 flex h-full shrink-0 border-r border-[var(--border)] bg-[var(--bg-panel)]"
    >
      {/* 52px 垂直活动栏 */}
      <div className="flex w-[54px] flex-col items-center gap-1 border-r border-[var(--border)] bg-[var(--bg-toolbar)] py-2.5">
        {railItems.map((item) => {
          const active = open && activeRail === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (active) {
                  props.onToggleOpen();
                } else {
                  props.onSelectRail(item.id);
                  if (!open) props.onToggleOpen();
                }
              }}
              title={item.label}
              aria-label={item.label}
              aria-pressed={active}
              className={`group relative flex h-10 w-10 flex-col items-center justify-center rounded-md transition-colors ${
                active
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/40'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {item.icon}
              <span className="mt-0.5 text-[9px] font-medium leading-none">
                {item.label.slice(0, 2)}
              </span>
            </button>
          );
        })}

        <div className="mt-auto">
          <button
            type="button"
            onClick={props.onToggleOpen}
            title={open ? (locale === 'en' ? 'Collapse sidebar' : '收起左侧栏') : (locale === 'en' ? 'Expand sidebar' : '展开左侧栏')}
            aria-label={open ? (locale === 'en' ? 'Collapse sidebar' : '收起左侧栏') : (locale === 'en' ? 'Expand sidebar' : '展开左侧栏')}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {open ? <ChevronLeft aria-hidden="true" className="h-4 w-4" /> : <ChevronRight aria-hidden="true" className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* 可折叠的 296px 语境内容抽屉 */}
      {open && (
        <div className="flex h-full w-[296px] flex-col overflow-hidden bg-[var(--bg-panel)]">
          {/* 抽屉头 */}
          <div className="flex items-center justify-between border-b border-[var(--border)] px-3.5 py-2.5">
            <div className="min-w-0">
              <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                {railItems.find((r) => r.id === activeRail)?.label}
              </h2>
              <p className="truncate text-[11px] text-[var(--text-muted)] tabular-nums">
                {activeRail === 'scenes'
                  ? locale === 'en'
                    ? `${STUDIO_SCENES.length} preset scenes`
                    : `共 ${STUDIO_SCENES.length} 个在线体验案例`
                  : locale === 'en'
                    ? scene.nameEn
                    : scene.nameZh}
              </p>
            </div>
            <span
              translate="no"
              className="shrink-0 rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent)]"
            >
              {scene.engine === 'globe-3d' ? 'Globe3D' : 'MapFull'}
            </span>
          </div>

          {/* 抽屉滚动内容 */}
          <div className="flex-1 overflow-y-auto overscroll-contain px-3 py-3 space-y-3">
            {/* 1. 精选场景抽屉 */}
            {activeRail === 'scenes' && (
              <>
                {STUDIO_SCENES.length === 0 ? (
                  <div
                    aria-live="polite"
                    className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg-elevated)]/65 px-4 py-8 text-center"
                  >
                    <span className="inline-flex size-10 items-center justify-center rounded-xl border border-[var(--border-active)] bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Globe2 aria-hidden="true" className="size-4.5" />
                    </span>
                    <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {locale === 'en' ? 'No preset scenes (0)' : '暂无预置案例（0）'}
                    </span>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {locale === 'en'
                        ? 'All preset Workbench scenes have been cleared. You are viewing the clean WebGPU base Earth canvas; new scenes will be added on demand.'
                        : '在线体验预置案例已全部清空，当前展示纯净 WebGPU 基础地球画布，后续将按需求逐项实现并接入。'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {STUDIO_SCENES.map((item) => {
                      const isCurrent = item.id === scene.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={isCurrent}
                          onClick={() => props.onSelectScene(item.id)}
                          className={`w-full rounded-lg border p-3 text-left transition-colors ${
                            isCurrent
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                              {locale === 'en' ? item.nameEn : item.nameZh}
                            </span>
                            {isCurrent && (
                              <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            )}
                          </div>
                          <div className="mt-1 font-mono text-[10px] text-[var(--accent)]">{item.tag}</div>
                          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                            {locale === 'en' ? item.descEn : item.descZh}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}

                {sceneBookmarks.length > 0 && (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3">
                    <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>{locale === 'en' ? 'Camera Bookmarks' : '快捷视角书签'}</span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {sceneBookmarks.map((bm) => (
                        <button
                          key={bm.id}
                          type="button"
                          onClick={() => props.onJumpBookmark(bm)}
                          className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]/60"
                        >
                          <span className="min-w-0 truncate">{locale === 'en' ? bm.labelEn : bm.labelZh}</span>
                          <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                            Z{bm.zoom.toFixed(1)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* 2. 图层与数据抽屉 */}
            {activeRail === 'layers' && (
              <>
                {scene.engine === 'map-full' && (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {locale === 'en' ? 'Basemap Source' : '底图数据源'}
                      </span>
                      <span className="truncate text-[10px] text-[var(--text-muted)]">{props.basemapNotice}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          { id: 'online', zh: '在线高清影像', en: 'Online Aerial' },
                          { id: 'natural-earth', zh: '离线自然地球', en: 'Offline Earth' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={props.basemap === opt.id}
                          onClick={() => props.onChangeBasemap(opt.id)}
                          className={`rounded-md border px-2 py-1.5 text-[11.5px] font-medium transition-colors ${
                            props.basemap === opt.id
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {locale === 'en' ? opt.en : opt.zh}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {scene.hasTerrain && (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <label htmlFor="wb-terrain-exag" className="font-semibold text-[var(--text-primary)]">
                        {locale === 'en' ? 'Terrain Exaggeration' : '地形高程夸张'}
                      </label>
                      <span className="font-mono text-[var(--accent)] tabular-nums">
                        {props.terrainExaggeration.toFixed(1)}×
                      </span>
                    </div>
                    <input
                      id="wb-terrain-exag"
                      type="range"
                      min={0}
                      max={3}
                      step={0.1}
                      value={props.terrainExaggeration}
                      onChange={(ev) => props.onChangeTerrainExaggeration(Number(ev.target.value))}
                      className="mt-2 w-full accent-[var(--accent)]"
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-1 text-[11px] font-medium text-[var(--text-muted)]">
                    <span>{locale === 'en' ? 'Active Layers' : '当前受管图层'}</span>
                    <span className="font-mono tabular-nums">{props.layers.length}</span>
                  </div>
                  {props.layers.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--border)] p-3 text-center text-[11.5px] text-[var(--text-muted)]">
                      {scene.engine === 'globe-3d'
                        ? (locale === 'en'
                          ? 'Globe3D manages global imagery tiles and physical sky/cloud passes automatically.'
                          : 'Globe3D 由内置瓦片四叉树与物理大气/云层通道自动托管；请前往“三维特效”面板调节参数。')
                        : (locale === 'en' ? 'No active layers' : '暂无受管图层')}
                    </div>
                  ) : (
                    props.layers.map((layer) => (
                      <div
                        key={layer.id}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            aria-pressed={layer.visible}
                            onClick={() => props.onToggleLayerVisible(layer.id)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            {layer.visible ? (
                              <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            ) : (
                              <EyeOff aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                            )}
                            <span
                              className={`truncate text-[12px] font-medium ${
                                layer.visible ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)] line-through'
                              }`}
                            >
                              {locale === 'en' ? layer.nameEn : layer.name}
                            </span>
                          </button>
                          <span className="rounded bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-muted)]">
                            {layer.kind}
                          </span>
                          {layer.removable && (
                            <button
                              type="button"
                              onClick={() => props.onRemoveLayer(layer.id)}
                              title={locale === 'en' ? 'Remove layer' : '移除图层'}
                              aria-label={locale === 'en' ? `Remove ${layer.nameEn}` : `移除图层 ${layer.name}`}
                              className="text-[var(--text-muted)] transition-colors hover:text-[var(--error)]"
                            >
                              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        {layer.visible &&
                          layer.kind !== 'cesium-terrain' &&
                          layer.kind !== 'custom-sublayer' && (
                          <div className="mt-1.5 flex items-center gap-2">
                            <span className="text-[10px] text-[var(--text-muted)]">
                              {locale === 'en' ? 'Alpha' : '透明'}
                            </span>
                            <input
                              type="range"
                              aria-label={
                                locale === 'en'
                                  ? `${layer.nameEn} opacity`
                                  : `${layer.name} 不透明度`
                              }
                              min={0.1}
                              max={1}
                              step={0.05}
                              value={layer.opacity}
                              onChange={(ev) =>
                                props.onChangeLayerOpacity(layer.id, Number(ev.target.value))
                              }
                              className="flex-1 accent-[var(--accent)]"
                            />
                            <span className="w-8 text-right font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
                              {Math.round(layer.opacity * 100)}%
                            </span>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>

                {/* 本地 GeoJSON 上传卡片 */}
                {scene.engine === 'map-full' && (
                  <div className="rounded-lg border border-dashed border-[var(--accent)]/45 bg-[var(--accent-soft)]/45 p-3">
                    <input
                      ref={fileInputRef}
                      type="file"
                      aria-label={locale === 'en' ? 'Upload local GeoJSON file' : '上传本地 GeoJSON 文件'}
                      accept=".geojson,.json,application/geo+json,application/json"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <div className="flex items-start gap-2">
                      <Upload aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                          {locale === 'en' ? 'Import Local GeoJSON' : '导入本地 GeoJSON 数据'}
                        </div>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                          {t.workbench.dragDropHint}
                        </p>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92"
                        >
                          <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>{locale === 'en' ? 'Select .geojson File' : '选择本地 .geojson'}</span>
                        </button>
                        {props.uploadMessage && (
                          <div
                            aria-live="polite"
                            className="mt-2 rounded bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                          >
                            {props.uploadMessage}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* 3. 标绘与量测抽屉 */}
            {activeRail === 'tools' && (
              <>
                {scene.engine === 'globe-3d' ? (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    <p>
                      {locale === 'en'
                        ? 'Interactive vector drawing and geodesic overlays are hosted on the unified MapFull engine (supports 2D, 2.5D, and 3D Globe seamlessly).'
                        : '交互标绘、测地线量测与 GeoJSON 导出运行在统一多维 MapFull 引擎上（同样支持 2D / 2.5D / 3D 球面）。'}
                    </p>
                    <button
                      type="button"
                      onClick={() => props.onSelectScene(DEFAULT_WORKBENCH_SCENE.id)}
                      className="mt-2.5 inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92"
                    >
                      {locale === 'en' ? 'Switch to Default MapFull' : '切换至默认 MapFull 工作台'}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-1.5">
                      {TOOL_LIST.map((tool) => {
                        const selected = props.activeTool === tool.id;
                        return (
                          <button
                            key={tool.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => props.onSelectTool(tool.id)}
                            className={`rounded-lg border p-2.5 text-left transition-colors ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent)]/50'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                              {tool.id === 'select-pick' ? (
                                <MousePointerClick aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                              ) : tool.id.startsWith('measure') ? (
                                <Ruler aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <PenTool aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span className="truncate">{locale === 'en' ? tool.labelEn : tool.labelZh}</span>
                            </div>
                            <div className="mt-1 text-[10px] leading-snug text-[var(--text-muted)]">
                              {locale === 'en' ? tool.hintEn : tool.hintZh}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* 实时量测结果卡片 */}
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3 space-y-2">
                      <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                        {locale === 'en' ? 'WGS84 Geodesic Readout' : 'WGS84 测地线实时量测'}
                      </div>
                      <div className="grid grid-cols-2 gap-2 tabular-nums">
                        <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-2">
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {locale === 'en' ? 'Length' : '折线长度'}
                          </div>
                          <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--accent)]">
                            {props.sketch.measuredDistanceM !== null
                              ? formatDistance(props.sketch.measuredDistanceM)
                              : '—'}
                          </div>
                        </div>
                        <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-2">
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {locale === 'en' ? 'Area' : '多边形面积'}
                          </div>
                          <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--success)]">
                            {props.sketch.measuredAreaM2 !== null
                              ? formatArea(props.sketch.measuredAreaM2)
                              : '—'}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                        <span>
                          {locale === 'en'
                            ? `Saved: ${props.sketch.points.length}P · ${props.sketch.lines.length}L · ${props.sketch.polygons.length}A`
                            : `已保存：${props.sketch.points.length} 点 · ${props.sketch.lines.length} 线 · ${props.sketch.polygons.length} 面`}
                        </span>
                        <span>
                          {props.sketch.activeCoords.length > 0
                            ? `${props.sketch.activeCoords.length}\u00A0pts`
                            : ''}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {props.sketch.activeCoords.length >= 2 && (
                          <button
                            type="button"
                            onClick={props.onFinishActiveSketch}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-1.5 text-[11.5px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92"
                          >
                            <Check aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>{locale === 'en' ? 'Finish Shape' : '完成当前图形'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={props.onExportSketch}
                          disabled={
                            props.sketch.points.length +
                              props.sketch.lines.length +
                              props.sketch.polygons.length ===
                            0
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-active)] disabled:opacity-40"
                        >
                          <Download aria-hidden="true" className="h-3.5 w-3.5" />
                          <span translate="no">GeoJSON</span>
                        </button>
                        <button
                          type="button"
                          onClick={props.onClearSketch}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11.5px] text-[var(--error)] transition-colors hover:bg-[var(--error)]/10"
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>{t.workbench.clearOverlay}</span>
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}

            {/* 4. 9 大空间分析抽屉 */}
            {activeRail === 'analysis' && (
              <>
                {scene.engine === 'globe-3d' ? (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    <p>
                      {locale === 'en'
                        ? 'Run all 9 @gis-forge/analysis algorithms with live WebGPU vector overlays on MapFull.'
                        : '请在统一 MapFull 场景下在线运行全部 9 大 `@gis-forge/analysis` 纯自研算法并实时叠加结果图层。'}
                    </p>
                    <button
                      type="button"
                      onClick={() => props.onSelectScene(DEFAULT_WORKBENCH_SCENE.id)}
                      className="mt-2.5 inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92"
                    >
                      {locale === 'en' ? 'Switch to Default MapFull' : '切换至默认 MapFull 工作台'}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-1.5">
                      {ANALYSIS_CATALOG.map((spec) => {
                        const selected = spec.id === props.selectedAnalysis;
                        return (
                          <button
                            key={spec.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => props.onSelectAnalysis(spec.id)}
                            className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/40'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="min-w-0 truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                {locale === 'en' ? spec.nameEn : spec.nameZh}
                              </span>
                              <span
                                aria-hidden="true"
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: spec.fillColor }}
                              />
                            </div>
                            <div translate="no" className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                              {spec.moduleName}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* 参数配置与运行按钮 */}
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3 space-y-2.5">
                      <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {locale === 'en' ? currentSpec.descEn : currentSpec.descZh}
                      </p>
                      <div>
                        <div className="flex items-center justify-between text-[11.5px]">
                          <label htmlFor="wb-analysis-param" className="font-medium text-[var(--text-primary)]">
                            {locale === 'en' ? currentSpec.paramLabelEn : currentSpec.paramLabelZh}
                          </label>
                          <span className="font-mono font-semibold text-[var(--accent)] tabular-nums">
                            {props.analysisParam}
                            {locale === 'en'
                              ? (currentSpec.paramUnitEn ?? currentSpec.paramUnit)
                              : currentSpec.paramUnit}
                          </span>
                        </div>
                        <input
                          id="wb-analysis-param"
                          type="range"
                          min={currentSpec.minParam}
                          max={currentSpec.maxParam}
                          step={currentSpec.stepParam}
                          value={props.analysisParam}
                          onChange={(ev) => props.onChangeAnalysisParam(Number(ev.target.value))}
                          className="mt-1.5 w-full accent-[var(--accent)]"
                        />
                      </div>

                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={props.onRunAnalysis}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-2 text-[12px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92"
                        >
                          <Play aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>{t.workbench.runAnalysis}</span>
                        </button>
                        <button
                          type="button"
                          onClick={props.onClearAnalysis}
                          title={t.workbench.clearOverlay}
                          aria-label={t.workbench.clearOverlay}
                          className="inline-flex items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-panel)] px-2.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--error)]"
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {props.lastAnalysis && (
                        <div
                          aria-live="polite"
                          className="rounded-md border border-[var(--success)]/35 bg-[var(--success)]/10 p-2.5 text-[11px]"
                        >
                          <div className="flex items-center justify-between font-mono text-[10.5px] text-[var(--success)] tabular-nums">
                            <span>{props.lastAnalysis.taskId.toUpperCase()}</span>
                            <span>
                              {props.lastAnalysis.durationMs}&nbsp;ms / {props.lastAnalysis.featureCount}&nbsp;features
                            </span>
                          </div>
                          <p className="mt-1 leading-relaxed text-[var(--text-primary)]">
                            {locale === 'en'
                              ? props.lastAnalysis.summaryEn
                              : props.lastAnalysis.summaryZh}
                          </p>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            )}

            {/* 5. 三维特效抽屉 */}
            {activeRail === 'effects' && (
              <>
                {scene.engine === 'globe-3d' && (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3">
                    <div className="mb-2 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {locale === 'en' ? 'Globe3D Atmospheric Presets' : 'Globe3D 物理环境预设'}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {GLOBE_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={props.activeGlobePreset === preset.id}
                          onClick={() => props.onApplyGlobePreset(preset.id)}
                          className={`rounded-md border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
                            props.activeGlobePreset === preset.id
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {locale === 'en' ? preset.labelEn : preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3 space-y-3">
                  <label className="flex cursor-pointer items-center justify-between">
                    <span className="text-[12px] font-medium text-[var(--text-primary)]">
                      {locale === 'en' ? 'Physical Atmosphere' : '物理大气散射'}
                    </span>
                    <input
                      type="checkbox"
                      checked={props.effects.atmosphere}
                      onChange={(ev) => props.onChangeEffects({ atmosphere: ev.target.checked })}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between">
                    <span className="text-[12px] font-medium text-[var(--text-primary)]">
                      {locale === 'en' ? 'Projected Shadows' : '太阳投影阴影'}
                    </span>
                    <input
                      type="checkbox"
                      checked={props.effects.shadows}
                      onChange={(ev) => props.onChangeEffects({ shadows: ev.target.checked })}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                  </label>

                  {scene.engine === 'globe-3d' && (
                    <>
                      <label className="flex cursor-pointer items-center justify-between">
                        <span className="text-[12px] font-medium text-[var(--text-primary)]">
                          {locale === 'en' ? 'Volumetric Clouds' : '全球体积云层'}
                        </span>
                        <input
                          type="checkbox"
                          checked={props.effects.clouds}
                          onChange={(ev) => props.onChangeEffects({ clouds: ev.target.checked })}
                          className="h-4 w-4 accent-[var(--accent)]"
                        />
                      </label>

                      {props.effects.clouds && (
                        <div>
                          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                            <label htmlFor="wb-cloud-coverage">
                              {locale === 'en' ? 'Cloud Coverage' : '云层覆盖率'}
                            </label>
                            <span className="font-mono text-[var(--accent)] tabular-nums">
                              {Math.round(props.effects.cloudCoverage * 100)}%
                            </span>
                          </div>
                          <input
                            id="wb-cloud-coverage"
                            type="range"
                            min={0.05}
                            max={0.9}
                            step={0.05}
                            value={props.effects.cloudCoverage}
                            onChange={(ev) =>
                              props.onChangeEffects({ cloudCoverage: Number(ev.target.value) })
                            }
                            className="mt-1 w-full accent-[var(--accent)]"
                          />
                        </div>
                      )}

                      <label className="flex cursor-pointer items-center justify-between border-t border-[var(--border)] pt-2.5">
                        <span className="text-[12px] font-medium text-[var(--text-primary)]">
                          {locale === 'en' ? 'Shadow Demo Buildings' : 'ENU 阴影示例建筑'}
                        </span>
                        <input
                          type="checkbox"
                          checked={props.globeDemoScene}
                          onChange={(ev) => props.onToggleGlobeDemoScene(ev.target.checked)}
                          className="h-4 w-4 accent-[var(--accent)]"
                        />
                      </label>
                    </>
                  )}

                  {/* 太阳星历时钟滑块 */}
                  <div className="border-t border-[var(--border)] pt-2.5">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <label
                        htmlFor="wb-solar-time"
                        className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]"
                      >
                        <Sun aria-hidden="true" className="h-3.5 w-3.5 text-[var(--amber)]" />
                        <span>{locale === 'en' ? 'Solar Local Time' : '太阳星历时间 (UTC+8)'}</span>
                      </label>
                      <span className="font-mono text-[var(--accent)] tabular-nums">
                        {Math.floor(props.effects.sunHour).toString().padStart(2, '0')}:
                        {Math.round((props.effects.sunHour % 1) * 60)
                          .toString()
                          .padStart(2, '0')}
                      </span>
                    </div>
                    <input
                      id="wb-solar-time"
                      type="range"
                      min={0}
                      max={23.75}
                      step={0.25}
                      value={props.effects.sunHour}
                      onChange={(ev) => props.onChangeEffects({ sunHour: Number(ev.target.value) })}
                      className="mt-1.5 w-full accent-[var(--amber)]"
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
