/**
 * @file GIS-Forge 第二界面：完整在线体验工作台（WorkbenchPage）。
 * 默认启动纯净原生 WebGPU `MapFull` 基础地球画布（所有预置案例已按需求清空），
 * 完整打通：单画布 2D/2.5D/3D 无缝切换、底图与图层管理、本地 GeoJSON 拖拽叠加、WGS84 标绘与测地线量测、
 * 9 大 `@gis-forge/analysis` 算法在线运行、异步 GPU Color-ID 要素拾取、样式实时编辑与 TypeScript 代码同步生成。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactElement,
} from 'react';
import {
  Code2,
  Compass,
  LoaderCircle,
  Minus,
  PanelRightOpen,
  Plus,
  RotateCw,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { GLOBE_PRESETS, resolveGlobePresetEffects } from '../components/layout/effects-presets.ts';
import type { Feature, FeatureCollection } from '../packages/core/src/types/index.ts';
import type { Globe3D } from '../packages/preset-3d/src/globe-3d.ts';
// 直接导入 MapFull 实现入口，避免通过 preset-full 桶文件把未启用的 Globe3D / extensions / camera-3d 一并拉入工作台首屏。
import { MapFull } from '../packages/preset-full/src/map-full.ts';
import {
  createCanyonElevationSampler,
  DamReservoirLayer,
  getSharedCanyonTerrainData,
  RESERVOIR_BASE_DATUM_M,
  type ReservoirScenarioPreset,
  type ReservoirSubLayerKey,
  type ReservoirTelemetry,
} from '../packages/scene/src/reservoir/index.ts';
import {
  addLocalEarth,
  connectWorkbenchImagery,
  EARTH_LAYER,
  isRecoverableImageryError,
  type WorkbenchImagery,
} from '../workbench-imagery.ts';
import { getAnalysisSpec } from './analysis-catalog.ts';
import { generateLiveWorkbenchCode } from './codegen.ts';
import { getStudioMessages } from './i18n.ts';
import { ReservoirControlHud } from './reservoir/ReservoirControlHud.tsx';
import { DEFAULT_TERRAIN_URL, DEFAULT_WORKBENCH_SCENE, getStudioScene } from './scenes.ts';
import { probeWebGPUAdapterInfo, publishTelemetry } from './telemetry-store.ts';
import type {
  ActiveStyleState,
  AnalysisRunRecord,
  AnalysisTaskId,
  BasemapPresetId,
  CameraTelemetry,
  EnvironmentEffectsState,
  InspectorTabId,
  ManagedLayerItem,
  SelectedFeatureInfo,
  StudioLocale,
  StudioSceneId,
  StudioViewMode,
  WorkbenchRailId,
  WorkbenchToolId,
} from './types.ts';
import {
  WorkbenchLeftDrawer,
  type CameraBookmarkItem,
} from './WorkbenchLeftDrawer.tsx';
import { WorkbenchRightInspector } from './WorkbenchRightInspector.tsx';
import {
  buildSketchOverlayCollections,
  computeGeodesicAreaM2,
  computeGeodesicDistanceM,
  EMPTY_SKETCH_STATE,
  exportSketchAsGeoJSON,
  parseUploadedGeoJSON,
  type SketchSessionState,
} from './workbench-tools.ts';

/** 视点跳转目标（供 ⌘K 地名搜索跨页面传入）。 */
export interface PendingFlyTarget {
  /** 目标经度（度）。 */
  readonly lon: number;
  /** 目标纬度（度）。 */
  readonly lat: number;
  /** 建议缩放级别。 */
  readonly zoom: number;
  /** 地点展示名称。 */
  readonly label: string;
}

/** 在线体验工作台 Props 契约。 */
export interface WorkbenchPageProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 当前精选场景 ID（与路由同步）。 */
  readonly sceneId: StudioSceneId;
  /** 当前左侧活动栏抽屉 ID（与路由同步）。 */
  readonly rail: WorkbenchRailId;
  /** 外部请求切换场景。 */
  readonly onChangeScene: (sceneId: StudioSceneId) => void;
  /** 外部请求切换左侧抽屉。 */
  readonly onChangeRail: (rail: WorkbenchRailId) => void;
  /** 跳转至功能实验室。 */
  readonly onOpenExamples: () => void;
  /** 可选来自顶栏搜索框的待定位地点。 */
  readonly pendingFlyTarget: PendingFlyTarget | null;
  /** 消费完待定位地点后的清理回调。 */
  readonly onConsumeFlyTarget: () => void;
}

/** 分析结果图层统一前缀，清除分析时按前缀安全移除。 */
const ANALYSIS_LAYER_IDS = [
  'studio-analysis-fill',
  'studio-analysis-line',
  'studio-analysis-points',
] as const;

/** 标绘草图图层统一 ID 列表。 */
const SKETCH_LAYER_IDS = [
  'studio-sketch-fill',
  'studio-sketch-line',
  'studio-sketch-points',
] as const;

/** 工作台默认全局三维地形数据源 ID。 */
const TERRAIN_SOURCE_ID = 'ugis-terrain';

/** 工作台默认全局三维地形图层 ID。 */
const TERRAIN_LAYER_ID = 'terrain-3d';

/** 金沙峡谷水库大坝案例的 5 组独立可开关 WebGPU 子系统图层定义。 */
const RESERVOIR_SUBLAYER_ITEMS: readonly {
  readonly id: string;
  readonly subKey: ReservoirSubLayerKey;
  readonly name: string;
  readonly nameEn: string;
}[] = [
  {
    id: 'reservoir-sub-terrain',
    subKey: 'terrain',
    name: '峡谷三维地形与湿岩径流',
    nameEn: 'Canyon Terrain & Gully Runoff',
  },
  {
    id: 'reservoir-sub-dam',
    subKey: 'dam',
    name: '混凝土拱形重力坝与 5 孔闸门',
    nameEn: 'Arch-Gravity Dam & 5 Radial Gates',
  },
  {
    id: 'reservoir-sub-water',
    subKey: 'water',
    name: '水库动态水面与降雨涟漪',
    nameEn: 'Reservoir Water & Rain Ripples',
  },
  {
    id: 'reservoir-sub-spillway',
    subKey: 'spillway',
    name: '挑流泄洪水流与消力池水雾',
    nameEn: 'Spillway Jets & Plunge-Pool Mist',
  },
  {
    id: 'reservoir-sub-rainfall',
    subKey: 'rainfall',
    name: '3D 降雨雨丝与暴雨乌云',
    nameEn: '3D Rain Streaks & Storm Clouds',
  },
];

/** 相机 HUD 交互期间节流刷新间隔（毫秒），兼顾实时反馈与低 React 开销。 */
const CAMERA_HUD_THROTTLE_MS = 100;

/**
 * 汇总 MapFull 场景全部受管图层的真实可见瓦片数与缓存占用字节数。
 * 栅格图层上报 `visibleTiles`，高程地形与影像层共同上报 `cacheBytes`。
 *
 * @param map - 当前活跃的 MapFull 实例
 * @returns 实际可见瓦片数量与总缓存体积（MB）
 */
function readMapLayerTelemetry(map: MapFull): {
  readonly visibleTiles: number;
  readonly memoryMb: number;
  readonly layerCount: number;
} {
  let visibleTiles = 0;
  let cacheBytes = 0;
  for (const layer of map.scene.layers.values()) {
    const data = layer.getData?.();
    if (!data || typeof data !== 'object') continue;
    if ('visibleTiles' in data) {
      visibleTiles += Number((data as { visibleTiles?: unknown }).visibleTiles) || 0;
    }
    if ('cacheBytes' in data) {
      cacheBytes += Number((data as { cacheBytes?: unknown }).cacheBytes) || 0;
    }
  }
  return {
    visibleTiles,
    memoryMb: Number((cacheBytes / (1024 * 1024)).toFixed(1)),
    layerCount: map.scene.layers.size,
  };
}

/** 角度转弧度系数（Globe3D 姿态接口使用弧度）。 */
const DEG2RAD = Math.PI / 180;

/**
 * 根据当地时间小时（UTC+8）构造用于太阳光照计算的 Date 对象。
 *
 * @param sunHour - 当地小时 [0, 24)
 * @returns 对应 UTC+8 时刻的 Date 实例
 */
function buildSolarDate(sunHour: number): Date {
  const clamped = Math.max(0, Math.min(23.99, sunHour));
  const hh = Math.floor(clamped).toString().padStart(2, '0');
  const mm = Math.floor((clamped % 1) * 60)
    .toString()
    .padStart(2, '0');
  return new Date(`2026-06-21T${hh}:${mm}:00+08:00`);
}

/**
 * 返回随应用打包的本地 Natural Earth II 地理坐标系影像配置（支持离线与无 CORS 零延迟出图）。
 *
 * @returns Globe3D 可直接消费的本地影像层参数
 */
function resolveLocalGlobeImagery(): {
  readonly url: string;
  readonly scheme: 'geographic';
  readonly tmsFlipY: true;
  readonly maximumLevel: 2;
} {
  const rawBase = import.meta.env.BASE_URL ?? '/';
  const basePrefix = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  return {
    url: `${basePrefix}NaturalEarthII/{z}/{x}/{y}.jpg`,
    scheme: 'geographic',
    tmsFlipY: true,
    maximumLevel: 2,
  };
}

/**
 * 幂等替换 MapFull 上的单个动态 GeoJSON 图层与同名数据源。
 * 通过先删旧图层与旧源、再挂载新源与新图层，确保标绘、分析与上传数据都能零泄漏刷新。
 *
 * @param map - 已就绪的 MapFull 实例
 * @param id - 图层及数据源唯一 ID
 * @param type - 图层几何渲染类型
 * @param data - GeoJSON FeatureCollection（为空时仅清理不创建）
 * @param paint - 渲染样式属性
 */
function replaceGeoJSONLayer(
  map: MapFull,
  id: string,
  type: 'fill' | 'line' | 'circle',
  data: FeatureCollection,
  paint: Record<string, unknown>,
): void {
  if (map.getLayer(id)) {
    map.removeLayer(id);
  }
  if (map.getSource(id)) {
    map.removeSource(id);
  }
  if (data.features.length === 0) return;

  map.addSource(id, { type: 'geojson', data });
  map.addLayer({ id, type, source: id, paint });
}

/**
 * 格式化 WebGPU 初始化或设备丢失错误，保留阶段、错误码与底层 cause，避免界面仅显示笼统提示。
 *
 * @param err - 捕获到的异常对象
 * @param locale - 当前界面语言
 * @returns 可直接展示在工作台提示卡中的可读诊断文案
 */
export function formatWebGPUInitError(err: unknown, locale: StudioLocale): string {
  const fallback =
    locale === 'en' ? 'WebGPU initialization failed.' : 'WebGPU 初始化失败';
  if (err === null || err === undefined) {
    return fallback;
  }

  const baseMessage =
    err instanceof Error
      ? err.message.trim()
      : typeof err === 'string'
        ? err.trim()
        : String(err).trim();

  const record = typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const code = typeof record?.code === 'string' && record.code.length > 0 ? record.code : undefined;
  const context =
    record?.context && typeof record.context === 'object'
      ? (record.context as Record<string, unknown>)
      : null;
  const stage = typeof context?.stage === 'string' && context.stage.length > 0 ? context.stage : undefined;
  const cause = record?.cause;
  const causeMessage =
    cause instanceof Error
      ? cause.message.trim()
      : typeof cause === 'string'
        ? cause.trim()
        : undefined;

  const extras: string[] = [];
  if (stage && !baseMessage.includes(stage)) {
    extras.push(locale === 'en' ? `stage: ${stage}` : `阶段: ${stage}`);
  }
  if (code && !baseMessage.includes(code)) {
    extras.push(locale === 'en' ? `code: ${code}` : `错误码: ${code}`);
  }
  if (causeMessage && !baseMessage.includes(causeMessage)) {
    extras.push(causeMessage);
  }

  if (!baseMessage) {
    return extras.length > 0 ? `${fallback} (${extras.join(', ')})` : fallback;
  }
  return extras.length > 0 ? `${baseMessage} (${extras.join(', ')})` : baseMessage;
}

/** 底图状态提示中英文映射表，确保英文模式下底栏与抽屉状态提示零中文残留。 */
const BASEMAP_NOTICE_EN: Readonly<Record<string, string>> = {
  '正在加载在线影像': 'Loading online imagery',
  '正在加载近景影像': 'Loading detail imagery',
  '当前离线': 'Offline',
  '在线底图不可用': 'Online basemap unavailable',
  '在线底图连接超时': 'Online basemap timed out',
  '在线地形影像加载超时': 'Online terrain imagery timed out',
  '部分影像加载失败，正在重试': 'Some imagery tiles failed, retrying',
  '在线影像缺失': 'Online imagery unavailable',
  '底图配置无效': 'Invalid basemap config',
  '在线底图配置无效': 'Invalid online basemap config',
  '影像图层初始化失败': 'Imagery layer init failed',
  '本地底图': 'Local basemap',
  'Cesium ion 影像暂不可用': 'Cesium ion imagery unavailable',
  'Cesium ion 影像加载超时': 'Cesium ion imagery timed out',
};

/**
 * 将底图影像控制器发布的状态文本按当前界面语言本地化。
 *
 * @param notice - 影像控制器返回的原始状态或署名文本
 * @param locale - 当前界面语言
 * @returns 适配目标语言的状态展示文本
 * @example localizeBasemapNotice('正在加载在线影像', 'en') // 'Loading online imagery'
 * @stability internal
 */
export function localizeBasemapNotice(notice: string, locale: StudioLocale): string {
  if (locale !== 'en') return notice;
  return BASEMAP_NOTICE_EN[notice] ?? notice;
}

/**
 * 渲染第二界面在线体验工作台。
 *
 * @param props - 路由驱动的场景、抽屉与搜索定位属性
 * @returns 完整交互式 WebGPU GIS 工作台
 * @example <WorkbenchPage locale="zh" sceneId="default" rail="scenes" ... />
 * @stability internal
 */
export function WorkbenchPage(props: WorkbenchPageProps): ReactElement {
  const { locale, sceneId, rail } = props;
  const t = getStudioMessages(locale);
  const scene = useMemo(() => getStudioScene(sceneId), [sceneId]);

  const containerRef = useRef<HTMLDivElement>(null);
  const cursorLabelRef = useRef<HTMLSpanElement>(null);
  const mapRef = useRef<MapFull | null>(null);
  const globeRef = useRef<Globe3D | null>(null);
  const damLayerRef = useRef<DamReservoirLayer | null>(null);
  const imageryRef = useRef<WorkbenchImagery | null>(null);
  const pointerDownPosRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const activeToolRef = useRef<WorkbenchToolId>('pan');
  const sketchRef = useRef<SketchSessionState>(EMPTY_SKETCH_STATE);
  // 通过 ref 持有最新语言设置，避免切换中/英文时触发整个 WebGPU 引擎重建与显存震荡。
  const localeRef = useRef<StudioLocale>(locale);
  localeRef.current = locale;

  // 窄屏默认折叠侧栏以保证 WebGPU 画布获得最大可视面积
  const [leftOpen, setLeftOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 960,
  );
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 1200,
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId>('attributes');

  const [engineStatus, setEngineStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [engineError, setEngineError] = useState<string>('');
  const [retryNonce, setRetryNonce] = useState<number>(0);
  const [viewMode, setViewMode] = useState<StudioViewMode>(scene.defaultMode);
  const [basemap, setBasemap] = useState<BasemapPresetId>('online');
  const [basemapNotice, setBasemapNotice] = useState<string>('Natural Earth II');
  const [layers, setLayers] = useState<ManagedLayerItem[]>([]);
  const [activeTool, setActiveTool] = useState<WorkbenchToolId>('pan');
  const [sketch, setSketch] = useState<SketchSessionState>(EMPTY_SKETCH_STATE);
  const [selectedAnalysis, setSelectedAnalysis] = useState<AnalysisTaskId>('buffer');
  const [analysisParam, setAnalysisParam] = useState<number>(
    getAnalysisSpec('buffer').defaultParam,
  );
  const [lastAnalysis, setLastAnalysis] = useState<AnalysisRunRecord | null>(null);
  const [selectedFeature, setSelectedFeature] = useState<SelectedFeatureInfo | null>(null);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [dragHover, setDragHover] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(true);
  const [activeGlobePreset, setActiveGlobePreset] = useState<string>('space');
  const [globeDemoScene, setGlobeDemoScene] = useState<boolean>(false);
  const [reservoirTelemetry, setReservoirTelemetry] = useState<ReservoirTelemetry | null>(null);

  const [effects, setEffects] = useState<EnvironmentEffectsState>({
    atmosphere: true,
    clouds: true,
    cloudCoverage: 0.25,
    shadows: true,
    sunHour: 13.5,
  });

  const [styleState, setStyleState] = useState<ActiveStyleState>({
    primaryColor: '#38bdf8',
    opacity: 0.85,
    extrusionHeight: 140,
    terrainExaggeration: 1.8,
  });
  // 通过 ref 持有最新地形高程夸张等样式值，供 map.ready() 回调安全读取且不触发引擎重建。
  const styleStateRef = useRef<ActiveStyleState>(styleState);
  styleStateRef.current = styleState;

  const [camera, setCamera] = useState<CameraTelemetry>({
    center: scene.center,
    zoom: scene.zoom,
    pitch: scene.pitch,
    bearing: scene.bearing,
  });

  const [hudStats, setHudStats] = useState({
    fps: 0,
    tiles: 0,
    memoryMb: 0,
  });

  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);

  useEffect(() => {
    sketchRef.current = sketch;
  }, [sketch]);

  // 同步标绘草图至 MapFull WebGPU 图层
  const syncSketchToMap = useCallback(
    (nextSketch: SketchSessionState, tool: WorkbenchToolId): void => {
      const map = mapRef.current;
      if (!map) return;
      const closeAsPolygon = tool === 'draw-polygon' || tool === 'measure-area';
      const overlays = buildSketchOverlayCollections(nextSketch, closeAsPolygon, localeRef.current);

      replaceGeoJSONLayer(map, 'studio-sketch-fill', 'fill', overlays.polygons, {
        'fill-color': '#38bdf8',
        'fill-opacity': 0.28,
      });
      replaceGeoJSONLayer(map, 'studio-sketch-line', 'line', overlays.lines, {
        'line-color': '#38bdf8',
        'line-width': 3,
      });
      replaceGeoJSONLayer(map, 'studio-sketch-points', 'circle', overlays.points, {
        'circle-color': '#f59e0b',
        'circle-radius': 5.5,
      });
      map.triggerRepaint();
    },
    [],
  );

  // 初始化与重建真实 WebGPU 引擎实例（按 scene.id 切换）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    void probeWebGPUAdapterInfo();
    setEngineStatus('loading');
    setEngineError('');
    setViewMode(scene.defaultMode);
    setSketch(EMPTY_SKETCH_STATE);
    setLastAnalysis(null);
    setUploadMessage(null);
    setSelectedFeature(null);
    damLayerRef.current = null;
    setReservoirTelemetry(null);
    setCamera({
      center: scene.center,
      zoom: scene.zoom,
      pitch: scene.pitch,
      bearing: scene.bearing,
    });

    const abort = new AbortController();
    let mounted = true;
    let frameCount = 0;
    let fpsEpoch = performance.now();
    let lastHudPublish = 0;
    let lastCameraSync = 0;
    let cameraSyncTimer: number | null = null;
    // 光标经纬度直接写入 DOM ref 并合帧到 rAF，彻底避免拖拽期间高频 React 整树重渲染。
    let cursorRafId: number | null = null;
    if (cursorLabelRef.current) {
      cursorLabelRef.current.textContent = '—';
    }

    // 通过微任务启动：React 19 StrictMode 开发期同步执行“挂载→卸载→重挂载”会先触发 cleanup
    // 将 mounted 置为 false，既避免双挂载竞争 WebGPU 设备，又消除旧实现 30 ms 的人为冷启动等待。
    queueMicrotask(() => {
      if (!mounted || abort.signal.aborted) return;

      if (typeof navigator === 'undefined' || !navigator.gpu) {
        setEngineStatus('error');
        setEngineError(
          localeRef.current === 'en'
            ? 'WebGPU is unavailable in this browser. Please enable Chromium / Edge hardware acceleration.'
            : '当前浏览器环境不支持原生 WebGPU，请使用支持 WebGPU 的 Chromium / Edge 浏览器。',
        );
        return;
      }

      // 分支 A：Globe3D 物理大气/体积云全球场景（按需动态拆分，避免默认 MapFull 工作台首屏拉入 preset-3d 整棵模块树）
      if (scene.engine === 'globe-3d') {
        void import('../packages/preset-3d/src/globe-3d.ts')
          .then(({ Globe3D }) => {
            if (!mounted || abort.signal.aborted) return;
            const globe = new Globe3D({
              container,
              center: [scene.center[0], scene.center[1]],
              altitude: 20_000_000,
              bearing: scene.bearing,
              pitch: -90,
              atmosphere: true,
              skybox: true,
              // 默认直接绑定内置 Natural Earth II 地理瓦片，确保首帧即有完整陆地/海洋与无缝极区纹理
              imagery: resolveLocalGlobeImagery(),
              dateTime: buildSolarDate(13.5),
              clockMultiplier: 0,
              enableRotate: true,
              enableZoom: true,
              enableTilt: true,
              maxPixelRatio: 2,
              accessibleTitle: 'GIS-Forge Studio Globe3D',
            });
            globeRef.current = globe;
            setLayers([
              {
                id: 'globe-natural-earth',
                name: 'Natural Earth II 全球影像',
                nameEn: 'Natural Earth II Imagery',
                kind: 'raster',
                visible: true,
                opacity: 1,
              },
            ]);
            setBasemap('natural-earth');
            setBasemapNotice('Natural Earth II');

            const onRender = (): void => {
              if (!mounted) return;
              frameCount++;
              const now = performance.now();
              if (now - fpsEpoch >= 700) {
                const fps = Math.round((frameCount * 1000) / (now - fpsEpoch));
                frameCount = 0;
                fpsEpoch = now;
                const stats = globe.renderer;
                const memoryMb = Number((stats.tileCacheBytes / (1024 * 1024)).toFixed(1));
                const pos = globe.getCameraPosition();
                const zoom = globe.getZoom();
                const pitch = globe.getPitch();
                const bearing = globe.getBearing();
                setCamera({
                  center: [pos.lon, pos.lat],
                  zoom,
                  pitch,
                  bearing,
                  altitude: pos.alt,
                });
                setHudStats((prev) => ({
                  ...prev,
                  fps,
                  tiles: stats.tilesRendered,
                  memoryMb,
                }));
                publishTelemetry({
                  sourceName: '在线工作台 · Globe3D',
                  sourceNameEn: 'Studio Workbench · Globe3D',
                  mode: '3d',
                  fps,
                  frameTimeMs: Number((1000 / Math.max(1, fps)).toFixed(1)),
                  visibleTiles: stats.tilesRendered,
                  memoryMb,
                  layerCount: 3,
                });
              }
            };

            const canvas = globe.getCanvas();
            let pendingClientX = 0;
            let pendingClientY = 0;
            const onMovePointer = (ev: MouseEvent): void => {
              // 鼠标按键按下拖动地球期间跳过光标经纬度采样，避免额外布局回流与主线程抖动。
              if (ev.buttons !== 0) return;
              pendingClientX = ev.clientX;
              pendingClientY = ev.clientY;
              if (cursorRafId !== null) return;
              cursorRafId = window.requestAnimationFrame(() => {
                cursorRafId = null;
                if (!mounted || !cursorLabelRef.current) return;
                const rect = canvas.getBoundingClientRect();
                const hit = globe.screenToCartographic(
                  pendingClientX - rect.left,
                  pendingClientY - rect.top,
                );
                if (hit && Number.isFinite(hit[0]) && Number.isFinite(hit[1])) {
                  cursorLabelRef.current.textContent = `${hit[0].toFixed(4)}°, ${hit[1].toFixed(4)}°`;
                }
              });
            };

            globe.on('render', onRender);
            canvas.addEventListener('mousemove', onMovePointer, { passive: true, signal: abort.signal });

            return globe.ready().then(() => {
              if (!mounted || abort.signal.aborted) return;
              globe.setEffects(resolveGlobePresetEffects('medium', GLOBE_PRESETS[0]!.update));
              setActiveGlobePreset('space');
              setEngineStatus('ready');
            });
          })
          .catch((err) => {
            if (!mounted || abort.signal.aborted) return;
            if (import.meta.env.DEV) {
              console.error('[WorkbenchPage] Globe3D WebGPU initialization failed:', err);
            }
            setEngineStatus('error');
            setEngineError(formatWebGPUInitError(err, localeRef.current));
          });

        return;
      }

      // 分支 B：MapFull 统一 2D / 2.5D / 3D 渲染管线
      try {
        const map = new MapFull({
          container,
          mode: scene.defaultMode,
          center: [scene.center[0], scene.center[1]],
          zoom: scene.zoom,
          pitch: scene.pitch,
          bearing: scene.bearing,
          maxPixelRatio: 2,
          accessibleTitle:
            localeRef.current === 'en'
              ? `GIS-Forge Workbench — ${scene.nameEn}`
              : `GIS-Forge Workbench — ${scene.nameZh}`,
        });
        mapRef.current = map;

        addLocalEarth(map, import.meta.env.BASE_URL ?? '/');

        const initialManaged: ManagedLayerItem[] = [
          {
            id: EARTH_LAYER,
            name: '全球基础底图',
            nameEn: 'Global Base Imagery',
            kind: 'raster',
            visible: true,
            opacity: 1,
          },
        ];

        // 金沙峡谷水库大坝场景：挂载原生 WebGPU DamReservoirLayer（含真实降雨蓄水与 5 孔挑流泄洪 Compute 粒子）
        const canyonSampler =
          scene.id === 'reservoir-dam'
            ? createCanyonElevationSampler(getSharedCanyonTerrainData())
            : null;
        if (scene.id === 'reservoir-dam') {
          const damLayer = new DamReservoirLayer({
            id: 'reservoir-dam-sim',
            initialPreset: 'rain-impound',
            initialLevelM: 526.0,
            onTelemetry: (snap) => {
              if (mounted) setReservoirTelemetry(snap);
            },
          });
          damLayerRef.current = damLayer;
          map.addCustomLayer(damLayer);
          setReservoirTelemetry(damLayer.getTelemetry());
          for (const sub of RESERVOIR_SUBLAYER_ITEMS) {
            initialManaged.push({
              id: sub.id,
              name: sub.name,
              nameEn: sub.nameEn,
              kind: 'custom-sublayer',
              visible: true,
              opacity: 1,
            });
          }
        }

        setLayers(initialManaged);

        // 同步真实相机姿态与图层瓦片/显存遥测（兼顾高频拖拽节流与停稳后尾部齐平，避免停帧后 HUD 冻结旧值）
        const syncCameraAndTiles = (fpsSample?: number): void => {
          if (!mounted) return;
          const center = map.getCenter();
          const zoom = map.getZoom();
          const pitch = map.getPitch();
          const bearing = map.getBearing();
          const stats = readMapLayerTelemetry(map);
          setCamera({
            center: [center[0], center[1]],
            zoom,
            pitch,
            bearing,
          });
          setHudStats((prev) => ({
            fps: fpsSample !== undefined ? fpsSample : prev.fps,
            tiles: stats.visibleTiles,
            memoryMb: stats.memoryMb,
          }));
          if (fpsSample !== undefined) {
            publishTelemetry({
              sourceName: `在线工作台 · ${scene.nameZh}`,
              sourceNameEn: `Studio Workbench · ${scene.nameEn}`,
              mode: map.currentMode,
              fps: fpsSample,
              frameTimeMs: Number((1000 / Math.max(1, fpsSample)).toFixed(1)),
              visibleTiles: stats.visibleTiles,
              memoryMb: stats.memoryMb,
              layerCount: stats.layerCount,
            });
          }
        };

        const scheduleCameraSync = (): void => {
          if (!mounted) return;
          const now = performance.now();
          const elapsed = now - lastCameraSync;
          if (elapsed >= CAMERA_HUD_THROTTLE_MS) {
            if (cameraSyncTimer !== null) {
              window.clearTimeout(cameraSyncTimer);
              cameraSyncTimer = null;
            }
            lastCameraSync = now;
            syncCameraAndTiles();
            return;
          }
          if (cameraSyncTimer === null) {
            cameraSyncTimer = window.setTimeout(() => {
              cameraSyncTimer = null;
              lastCameraSync = performance.now();
              syncCameraAndTiles();
            }, CAMERA_HUD_THROTTLE_MS - elapsed);
          }
        };

        const onMoveEnd = (): void => {
          if (cameraSyncTimer !== null) {
            window.clearTimeout(cameraSyncTimer);
            cameraSyncTimer = null;
          }
          lastCameraSync = performance.now();
          syncCameraAndTiles();
        };

        // 实时遥测采集与事件监听
        const onRender = (): void => {
          if (!mounted) return;
          frameCount++;
          const now = performance.now();
          if (now - fpsEpoch >= 650) {
            const fps = Math.round((frameCount * 1000) / (now - fpsEpoch));
            frameCount = 0;
            fpsEpoch = now;
            if (now - lastHudPublish >= 350) {
              lastHudPublish = now;
              lastCameraSync = now;
              syncCameraAndTiles(fps);
            }
          } else if (now - lastHudPublish >= 350) {
            // 按需渲染在瓦片加载完毕后可能不再进入 650 ms FPS 窗口，仍需刷新真实瓦片数与显存占用。
            lastHudPublish = now;
            const stats = readMapLayerTelemetry(map);
            setHudStats((prev) =>
              prev.tiles === stats.visibleTiles && prev.memoryMb === stats.memoryMb
                ? prev
                : { ...prev, tiles: stats.visibleTiles, memoryMb: stats.memoryMb },
            );
          }
        };

        const onError = (ev: { error?: unknown }): void => {
          if (isRecoverableImageryError(ev.error)) return;
          if (!mounted) return;
          const code = (ev.error as { code?: unknown } | undefined)?.code;
          const msg = ev.error instanceof Error ? ev.error.message : String(ev.error ?? '');
          if (code === 'GPU_DEVICE_LOST' || msg.includes('GPU_DEVICE_LOST')) {
            if (import.meta.env.DEV) {
              console.error('[WorkbenchPage] WebGPU device lost:', ev.error);
            }
            setEngineStatus('error');
            setEngineError(formatWebGPUInitError(ev.error, localeRef.current));
          }
        };

        map.on('render', onRender);
        map.on('move', scheduleCameraSync);
        map.on('zoom', scheduleCameraSync);
        map.on('moveend', onMoveEnd);
        map.on('error', onError);

        // 画布指针交互（区分点击拾取/标绘 vs 拖拽漫游）
        const canvas = map.getCanvas();
        const onPointerDown = (ev: PointerEvent): void => {
          if (ev.button !== 0) return;
          pointerDownPosRef.current = { x: ev.clientX, y: ev.clientY };
        };

        let pendingClientX = 0;
        let pendingClientY = 0;
        const onPointerMove = (ev: PointerEvent): void => {
          // 拖拽旋转/缩放/倾斜期间不采样悬浮坐标，并将悬浮读取合并至单帧 rAF 直接写 DOM。
          if (ev.buttons !== 0) return;
          pendingClientX = ev.clientX;
          pendingClientY = ev.clientY;
          if (cursorRafId !== null) return;
          cursorRafId = window.requestAnimationFrame(() => {
            cursorRafId = null;
            if (!mounted || !cursorLabelRef.current) return;
            const rect = canvas.getBoundingClientRect();
            const coord = map.screenToCartographic(
              pendingClientX - rect.left,
              pendingClientY - rect.top,
            );
            if (coord && Number.isFinite(coord[0]) && Number.isFinite(coord[1])) {
              cursorLabelRef.current.textContent = `${coord[0].toFixed(4)}°, ${coord[1].toFixed(4)}°`;
            }
          });
        };

        const onPointerUp = (ev: PointerEvent): void => {
          if (ev.button !== 0 || !pointerDownPosRef.current) return;
          const dist = Math.hypot(
            ev.clientX - pointerDownPosRef.current.x,
            ev.clientY - pointerDownPosRef.current.y,
          );
          pointerDownPosRef.current = null;
          // 超过 5px 视为拖拽旋转/平移，不误触发标绘或拾取
          if (dist > 5) return;

          const rect = canvas.getBoundingClientRect();
          const px = ev.clientX - rect.left;
          const py = ev.clientY - rect.top;
          const coord = map.screenToCartographic(px, py);
          if (!coord || !Number.isFinite(coord[0]) || !Number.isFinite(coord[1])) return;

          const tool = activeToolRef.current;

          // 模式 1：漫游或显式 GPU 要素拾取
          if (tool === 'pan' || tool === 'select-pick') {
            void Promise.all([
              map.queryRenderedFeatures([px, py]).catch(() => [] as Feature[]),
              map.getTerrainHeight(coord[0], coord[1]).catch(() => 0),
            ]).then(([hits, rawElev]) => {
              if (!mounted) return;
              // 峡谷水库案例优先采用 256×256 高精局部峡谷高程（换算为真实海拔 m）
              const localZ = canyonSampler ? canyonSampler(coord[0], coord[1]) : null;
              const elev = localZ !== null ? RESERVOIR_BASE_DATUM_M + localZ : rawElev;
              const top = hits[0];
              if (top) {
                const propsObj = (top.properties ?? {}) as Record<string, unknown>;
                setSelectedFeature({
                  title: String(
                    propsObj.name ??
                      top.id ??
                      (localeRef.current === 'en' ? 'Spatial Feature' : '空间要素'),
                  ),
                  layerId: top._layerId ?? 'vector-layer',
                  sourceId: top._sourceId ?? 'vector-source',
                  coordinates: [coord[0], coord[1]],
                  elevation: Number.isFinite(elev) ? elev : null,
                  properties: propsObj,
                  raw: top,
                });
                if (tool === 'select-pick' || top._layerId === 'reservoir-dam-sim') {
                  setRightOpen(true);
                  setInspectorTab('attributes');
                }
              } else if (tool === 'select-pick') {
                setSelectedFeature({
                  title: localeRef.current === 'en' ? 'Surface Coordinate Sample' : '地表坐标高程采样点',
                  layerId: EARTH_LAYER,
                  sourceId: EARTH_LAYER,
                  coordinates: [coord[0], coord[1]],
                  elevation: Number.isFinite(elev) ? elev : null,
                  properties: {
                    longitude: Number(coord[0].toFixed(5)),
                    latitude: Number(coord[1].toFixed(5)),
                    elevationM: Number(elev.toFixed(1)),
                  },
                });
                setRightOpen(true);
                setInspectorTab('attributes');
              }
            });
            return;
          }

          // 模式 2：标绘点位
          if (tool === 'draw-point') {
            const next: SketchSessionState = {
              ...sketchRef.current,
              points: [
                ...sketchRef.current.points,
                {
                  type: 'Feature',
                  id: `pt-${Date.now()}`,
                  geometry: { type: 'Point', coordinates: [coord[0], coord[1]] },
                  properties: {
                    name:
                      localeRef.current === 'en'
                        ? `Point #${sketchRef.current.points.length + 1}`
                        : `标绘点 #${sketchRef.current.points.length + 1}`,
                  },
                },
              ],
            };
            setSketch(next);
            syncSketchToMap(next, tool);
            return;
          }

          // 模式 3：画线 / 画面 / 测距 / 测面
          const nextCoords = [...sketchRef.current.activeCoords, [coord[0], coord[1]] as const];
          const isArea = tool === 'draw-polygon' || tool === 'measure-area';
          const next: SketchSessionState = {
            ...sketchRef.current,
            activeCoords: nextCoords,
            measuredDistanceM: !isArea
              ? computeGeodesicDistanceM(nextCoords)
              : sketchRef.current.measuredDistanceM,
            measuredAreaM2:
              isArea && nextCoords.length >= 3
                ? computeGeodesicAreaM2(nextCoords)
                : sketchRef.current.measuredAreaM2,
          };
          setSketch(next);
          syncSketchToMap(next, tool);
        };

        const onDoubleClick = (): void => {
          const tool = activeToolRef.current;
          const cur = sketchRef.current;
          if (cur.activeCoords.length < 2) return;
          if (tool === 'draw-line' || tool === 'measure-distance') {
            const distM = computeGeodesicDistanceM(cur.activeCoords);
            const next: SketchSessionState = {
              ...cur,
              lines: [
                ...cur.lines,
                {
                  type: 'Feature',
                  id: `line-${Date.now()}`,
                  geometry: {
                    type: 'LineString',
                    coordinates: cur.activeCoords.map((c) => [c[0], c[1]]),
                  },
                  properties: {
                    name:
                      localeRef.current === 'en'
                        ? `Polyline #${cur.lines.length + 1}`
                        : `折线 #${cur.lines.length + 1}`,
                    lengthM: Math.round(distM),
                  },
                },
              ],
              activeCoords: [],
              measuredDistanceM: distM,
            };
            setSketch(next);
            syncSketchToMap(next, tool);
          } else if ((tool === 'draw-polygon' || tool === 'measure-area') && cur.activeCoords.length >= 3) {
            const areaM2 = computeGeodesicAreaM2(cur.activeCoords);
            const ring = [
              ...cur.activeCoords.map((c) => [c[0], c[1]] as [number, number]),
              [cur.activeCoords[0]![0], cur.activeCoords[0]![1]] as [number, number],
            ];
            const next: SketchSessionState = {
              ...cur,
              polygons: [
                ...cur.polygons,
                {
                  type: 'Feature',
                  id: `poly-${Date.now()}`,
                  geometry: { type: 'Polygon', coordinates: [ring] },
                  properties: {
                    name:
                      localeRef.current === 'en'
                        ? `Polygon #${cur.polygons.length + 1}`
                        : `面域 #${cur.polygons.length + 1}`,
                    areaM2: Math.round(areaM2),
                  },
                },
              ],
              activeCoords: [],
              measuredAreaM2: areaM2,
            };
            setSketch(next);
            syncSketchToMap(next, tool);
          }
        };

        canvas.addEventListener('pointerdown', onPointerDown, { signal: abort.signal });
        canvas.addEventListener('pointermove', onPointerMove, { passive: true, signal: abort.signal });
        canvas.addEventListener('pointerup', onPointerUp, { signal: abort.signal });
        canvas.addEventListener('dblclick', onDoubleClick, { signal: abort.signal });

        void map
          .ready()
          .then(() => {
            if (!mounted || abort.signal.aborted) return;
            setEngineStatus('ready');
            imageryRef.current = connectWorkbenchImagery(map, import.meta.env, (credit) => {
              if (!mounted) return;
              setBasemap(credit.online ? 'online' : 'natural-earth');
              setBasemapNotice(credit.notice ?? credit.attribution);
            });

            // 首帧就绪后再异步挂载全球 Quantized-Mesh 真实高程地形：
            // 保持冷启动零网络等待，并借助 flatBridge + 懒编译地形管线平滑过渡到 GPU 顶点位移 3D 地形。
            if (scene.hasTerrain) {
              if (!map.getSource(TERRAIN_SOURCE_ID)) {
                map.addSource(TERRAIN_SOURCE_ID, {
                  type: 'cesium-terrain',
                  url: DEFAULT_TERRAIN_URL,
                });
              }
              if (!map.getLayer(TERRAIN_LAYER_ID)) {
                map.addLayer({
                  id: TERRAIN_LAYER_ID,
                  type: 'cesium-terrain',
                  source: TERRAIN_SOURCE_ID,
                  paint: {
                    'terrain-exaggeration': styleStateRef.current.terrainExaggeration,
                    'terrain-ambient': 0.3,
                    'terrain-light-direction': [-0.5, -0.7, 1],
                  },
                  layout: {
                    'terrain-max-screen-space-error': 4,
                  },
                });
              }
              setLayers((prev) =>
                prev.some((item) => item.id === TERRAIN_LAYER_ID)
                  ? prev
                  : [
                      ...prev,
                      {
                        id: TERRAIN_LAYER_ID,
                        name: '全球 3D 地形 (Quantized-Mesh)',
                        nameEn: 'Global 3D Terrain (Quantized-Mesh)',
                        kind: 'cesium-terrain',
                        visible: true,
                        opacity: 1,
                        sourceId: TERRAIN_SOURCE_ID,
                      },
                    ],
              );
            }

            // 首帧后立即刷新一次真实相机与瓦片遥测，防止空窗显示 0 tiles。
            syncCameraAndTiles();
          })
          .catch((err) => {
            if (!mounted || abort.signal.aborted) return;
            if (import.meta.env.DEV) {
              console.error('[WorkbenchPage] MapFull WebGPU initialization failed:', err);
            }
            setEngineStatus('error');
            setEngineError(formatWebGPUInitError(err, localeRef.current));
          });
      } catch (err) {
        if (import.meta.env.DEV) {
          console.error('[WorkbenchPage] MapFull bootstrap threw synchronously:', err);
        }
        setEngineStatus('error');
        setEngineError(formatWebGPUInitError(err, localeRef.current));
      }
    });

    return () => {
      mounted = false;
      abort.abort();
      if (cameraSyncTimer !== null) {
        window.clearTimeout(cameraSyncTimer);
        cameraSyncTimer = null;
      }
      if (cursorRafId !== null) {
        window.cancelAnimationFrame(cursorRafId);
        cursorRafId = null;
      }
      imageryRef.current?.dispose();
      imageryRef.current = null;
      damLayerRef.current = null;
      if (mapRef.current) {
        try {
          mapRef.current.remove();
        } catch {
          // 忽略已销毁实例清理错误
        }
        mapRef.current = null;
      }
      if (globeRef.current) {
        try {
          globeRef.current.remove();
        } catch {
          // 忽略已销毁实例清理错误
        }
        globeRef.current = null;
      }
    };
  }, [scene, retryNonce, syncSketchToMap]);

  // 响应来自顶栏 ⌘K 命令面板的地点定位请求
  useEffect(() => {
    const target = props.pendingFlyTarget;
    if (!target || engineStatus !== 'ready') return;
    if (mapRef.current) {
      mapRef.current.setMode(mapRef.current.currentMode, {
        duration: 1100,
        center: [target.lon, target.lat],
        zoom: target.zoom,
      });
    } else if (globeRef.current) {
      globeRef.current.camera.setPosition(target.lon, target.lat, 1_500_000);
    }
    props.onConsumeFlyTarget();
  }, [props, engineStatus]);

  // 2D / 2.5D / 3D 无缝维度切换
  const handleSwitchMode = (nextMode: StudioViewMode): void => {
    if (scene.engine === 'globe-3d') {
      if (nextMode !== '3d') {
        // Globe3D 仅支持真 3D 球体；用户点击 2D/2.5D 时自动切换至统一 MapFull 默认工作台
        props.onChangeScene(DEFAULT_WORKBENCH_SCENE.id);
      }
      return;
    }
    const map = mapRef.current;
    if (!map) return;
    setViewMode(nextMode);
    const targetPitch = nextMode === '2d' ? 0 : nextMode === '25d' ? 48 : 36;
    map.setMode(nextMode, {
      duration: 950,
      pitch: targetPitch,
      bearing: nextMode === '2d' ? 0 : map.getBearing(),
    });
  };

  const handleJumpBookmark = (bm: CameraBookmarkItem): void => {
    if (mapRef.current) {
      // 2D 平面书签自动切换至 2D 正交视图，其余三维书签若当前处于 2D 则自动恢复 3D 视图
      const targetMode: StudioViewMode =
        bm.id === 'reservoir-plan-2d'
          ? '2d'
          : bm.pitch > 0 && mapRef.current.currentMode === '2d'
            ? '3d'
            : mapRef.current.currentMode;
      setViewMode(targetMode);
      mapRef.current.setMode(targetMode, {
        duration: 1000,
        center: [bm.center[0], bm.center[1]],
        zoom: bm.zoom,
        pitch: bm.pitch,
        bearing: bm.bearing,
      });
    } else if (globeRef.current) {
      globeRef.current.camera.setPosition(bm.center[0], bm.center[1], 16_000_000);
      globeRef.current.camera.setOrientation(bm.bearing * DEG2RAD, bm.pitch * DEG2RAD, 0);
    }
  };

  const handleChangeBasemap = (next: BasemapPresetId): void => {
    setBasemap(next);
    if (globeRef.current) {
      const globe = globeRef.current;
      const layerId = `globe-basemap-${Date.now().toString(36)}`;
      if (next === 'online') {
        globe.addImageryLayer({
          id: layerId,
          url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
          scheme: 'webmercator',
          type: 'xyz',
          maximumLevel: 19,
        });
        setBasemapNotice('OpenStreetMap XYZ');
      } else {
        globe.addImageryLayer({
          id: layerId,
          ...resolveLocalGlobeImagery(),
          type: 'xyz',
        });
        setBasemapNotice('Natural Earth II');
      }
      return;
    }
    if (imageryRef.current) {
      imageryRef.current.setOnline(next === 'online');
    } else if (mapRef.current && next === 'online') {
      imageryRef.current = connectWorkbenchImagery(mapRef.current, import.meta.env, (credit) => {
        setBasemapNotice(credit.notice ?? credit.attribution);
      });
    }
  };

  const handleToggleLayerVisible = (layerId: string): void => {
    const map = mapRef.current;
    const damSub = RESERVOIR_SUBLAYER_ITEMS.find((item) => item.id === layerId);
    setLayers((prev) =>
      prev.map((layer) => {
        if (layer.id !== layerId) return layer;
        const nextVisible = !layer.visible;
        if (damSub && damLayerRef.current) {
          damLayerRef.current.setSubLayerVisibility(damSub.subKey, nextVisible);
          map?.triggerRepaint();
        } else if (map && map.getLayer(layerId)) {
          map.setLayoutProperty(layerId, 'visibility', nextVisible ? 'visible' : 'none');
          map.triggerRepaint();
        }
        return { ...layer, visible: nextVisible };
      }),
    );
  };

  const handleChangeLayerOpacity = (layerId: string, opacity: number): void => {
    const map = mapRef.current;
    setLayers((prev) =>
      prev.map((layer) => {
        if (layer.id !== layerId) return layer;
        if (map && map.getLayer(layerId)) {
          const prop = `${layer.kind}-opacity`;
          try {
            map.setPaintProperty(layerId, prop, opacity);
            map.triggerRepaint();
          } catch {
            // 部分图层类型不支持独立 opacity 键时静默保持状态一致
          }
        }
        return { ...layer, opacity };
      }),
    );
  };

  const handleRemoveLayer = (layerId: string): void => {
    const map = mapRef.current;
    if (map) {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(layerId)) map.removeSource(layerId);
      map.triggerRepaint();
    }
    setLayers((prev) => prev.filter((l) => l.id !== layerId));
  };

  const handleChangeTerrainExaggeration = (value: number): void => {
    setStyleState((prev) => ({ ...prev, terrainExaggeration: value }));
    if (mapRef.current) {
      mapRef.current.setTerrainExaggeration(value);
    }
  };

  // 解析并叠加本地 .geojson 文件至真实 WebGPU 矢量图层
  const handleUploadGeoJSONFile = useCallback(
    (file: File): void => {
      const map = mapRef.current;
      if (!map) {
        setUploadMessage(
          locale === 'en'
            ? 'Switch to a MapFull scene to overlay local GeoJSON.'
            : '请先切换至 MapFull 场景后再导入本地 GeoJSON。',
        );
        return;
      }

      void file
        .text()
        .then((text) => {
          const parsed = parseUploadedGeoJSON(text, locale);
          const stamp = Date.now().toString(36).slice(-4);
          const addedLayers: ManagedLayerItem[] = [];

          if (parsed.polygons.features.length > 0) {
            const id = `upload-fill-${stamp}`;
            replaceGeoJSONLayer(map, id, 'fill', parsed.polygons, {
              'fill-color': '#22c55e',
              'fill-opacity': 0.35,
            });
            addedLayers.push({
              id,
              name: `${file.name}（面）`,
              nameEn: `${file.name} (Fill)`,
              kind: 'fill',
              visible: true,
              opacity: 0.35,
              removable: true,
              sourceId: id,
            });
          }

          if (parsed.lines.features.length > 0) {
            const id = `upload-line-${stamp}`;
            replaceGeoJSONLayer(map, id, 'line', parsed.lines, {
              'line-color': '#38bdf8',
              'line-width': 2.5,
            });
            addedLayers.push({
              id,
              name: `${file.name}（线）`,
              nameEn: `${file.name} (Line)`,
              kind: 'line',
              visible: true,
              opacity: 1,
              removable: true,
              sourceId: id,
            });
          }

          if (parsed.points.features.length > 0) {
            const id = `upload-pts-${stamp}`;
            replaceGeoJSONLayer(map, id, 'circle', parsed.points, {
              'circle-color': '#f59e0b',
              'circle-radius': 6,
            });
            addedLayers.push({
              id,
              name: `${file.name}（点）`,
              nameEn: `${file.name} (Points)`,
              kind: 'circle',
              visible: true,
              opacity: 1,
              removable: true,
              sourceId: id,
            });
          }

          setLayers((prev) => [...prev, ...addedLayers]);
          setUploadMessage(
            locale === 'en'
              ? `Loaded ${parsed.totalFeatures} features from ${file.name}`
              : `已成功加载 ${file.name}，共 ${parsed.totalFeatures} 个地理要素`,
          );

          if (parsed.center) {
            map.setMode(map.currentMode, {
              duration: 950,
              center: [parsed.center[0], parsed.center[1]],
              zoom: parsed.suggestedZoom,
            });
          }
        })
        .catch((err) => {
          setUploadMessage(err instanceof Error ? err.message : String(err));
        });
    },
    [locale],
  );

  // 完成当前标绘图形
  const handleFinishActiveSketch = (): void => {
    const cur = sketchRef.current;
    if (cur.activeCoords.length < 2) return;
    const isArea = activeTool === 'draw-polygon' || activeTool === 'measure-area';
    let next: SketchSessionState = cur;
    if (isArea && cur.activeCoords.length >= 3) {
      const areaM2 = computeGeodesicAreaM2(cur.activeCoords);
      const ring = [
        ...cur.activeCoords.map((c) => [c[0], c[1]] as [number, number]),
        [cur.activeCoords[0]![0], cur.activeCoords[0]![1]] as [number, number],
      ];
      next = {
        ...cur,
        polygons: [
          ...cur.polygons,
          {
            type: 'Feature',
            id: `poly-${Date.now()}`,
            geometry: { type: 'Polygon', coordinates: [ring] },
            properties: {
              name:
                localeRef.current === 'en'
                  ? `Polygon #${cur.polygons.length + 1}`
                  : `面域 #${cur.polygons.length + 1}`,
              areaM2: Math.round(areaM2),
            },
          },
        ],
        activeCoords: [],
        measuredAreaM2: areaM2,
      };
    } else {
      const distM = computeGeodesicDistanceM(cur.activeCoords);
      next = {
        ...cur,
        lines: [
          ...cur.lines,
          {
            type: 'Feature',
            id: `line-${Date.now()}`,
            geometry: {
              type: 'LineString',
              coordinates: cur.activeCoords.map((c) => [c[0], c[1]]),
            },
            properties: {
              name:
                localeRef.current === 'en'
                  ? `Polyline #${cur.lines.length + 1}`
                  : `折线 #${cur.lines.length + 1}`,
              lengthM: Math.round(distM),
            },
          },
        ],
        activeCoords: [],
        measuredDistanceM: distM,
      };
    }
    setSketch(next);
    syncSketchToMap(next, activeTool);
  };

  const handleExportSketch = (): void => {
    const json = exportSketchAsGeoJSON(sketch);
    const blob = new Blob([json], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gis-forge-sketch-${scene.id}.geojson`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleClearSketch = (): void => {
    setSketch(EMPTY_SKETCH_STATE);
    const map = mapRef.current;
    if (!map) return;
    for (const id of SKETCH_LAYER_IDS) {
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    }
    map.triggerRepaint();
  };

  // 按需动态加载并执行 @gis-forge/analysis 空间分析，避免工作台首屏预载 9 大算法依赖
  const handleRunAnalysis = (): void => {
    const map = mapRef.current;
    if (!map) return;
    const center = map.getCenter();
    const taskId = selectedAnalysis;
    const paramValue = analysisParam;
    const customPoints = sketch.points.map(
      (p) => [p.geometry.coordinates[0]!, p.geometry.coordinates[1]!] as const,
    );

    void import('./analysis-runner.ts')
      .then(({ runSpatialAnalysis }) => {
        // 异步模块到达后确认地图实例未被卸载或切换，防止向已销毁实例写入图层
        if (mapRef.current !== map) return;
        const output = runSpatialAnalysis({
          taskId,
          center: [center[0], center[1]],
          paramValue,
          customPoints: customPoints.length > 0 ? customPoints : undefined,
          locale: localeRef.current,
        });

        replaceGeoJSONLayer(map, 'studio-analysis-fill', 'fill', output.polygons, {
          'fill-color': output.fillColor,
          'fill-opacity': 0.36,
        });
        replaceGeoJSONLayer(map, 'studio-analysis-line', 'line', output.lines, {
          'line-color': output.strokeColor,
          'line-width': 2.2,
        });
        replaceGeoJSONLayer(map, 'studio-analysis-points', 'circle', output.points, {
          'circle-color': '#f59e0b',
          'circle-radius': 5.5,
        });
        map.triggerRepaint();

        setLastAnalysis(output.record);

        // 将新生成的分析图层同步到受管图层面板
        const spec = getAnalysisSpec(taskId);
        setLayers((prev) => {
          const cleaned = prev.filter(
            (l) => !ANALYSIS_LAYER_IDS.includes(l.id as (typeof ANALYSIS_LAYER_IDS)[number]),
          );
          const nextAdded: ManagedLayerItem[] = [];
          if (output.polygons.features.length > 0) {
            nextAdded.push({
              id: 'studio-analysis-fill',
              name: `分析结果 · ${spec.nameZh}（面）`,
              nameEn: `Analysis · ${spec.nameEn}`,
              kind: 'fill',
              visible: true,
              opacity: 0.36,
              removable: true,
              sourceId: 'studio-analysis-fill',
            });
          }
          if (output.lines.features.length > 0) {
            nextAdded.push({
              id: 'studio-analysis-line',
              name: `分析结果 · ${spec.nameZh}（线）`,
              nameEn: `Analysis · ${spec.nameEn} (Line)`,
              kind: 'line',
              visible: true,
              opacity: 1,
              removable: true,
              sourceId: 'studio-analysis-line',
            });
          }
          return [...cleaned, ...nextAdded];
        });
      })
      .catch((err) => {
        setUploadMessage(err instanceof Error ? err.message : String(err));
      });
  };

  const handleClearAnalysis = (): void => {
    const map = mapRef.current;
    if (map) {
      for (const id of ANALYSIS_LAYER_IDS) {
        if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(id)) map.removeSource(id);
      }
      map.triggerRepaint();
    }
    setLastAnalysis(null);
    setLayers((prev) =>
      prev.filter((l) => !ANALYSIS_LAYER_IDS.includes(l.id as (typeof ANALYSIS_LAYER_IDS)[number])),
    );
  };

  // 更新三维特效（同时适配 MapFull 与 Globe3D）
  const handleChangeEffects = (patch: Partial<EnvironmentEffectsState>): void => {
    setEffects((prev) => {
      const next = { ...prev, ...patch };
      if (mapRef.current) {
        if (patch.atmosphere !== undefined) mapRef.current.setAtmosphereEnabled(next.atmosphere);
        if (patch.shadows !== undefined) mapRef.current.setShadowsEnabled(next.shadows);
        if (patch.sunHour !== undefined) mapRef.current.setDateTime(buildSolarDate(next.sunHour));
      } else if (globeRef.current) {
        globeRef.current.setEffects({
          atmosphere: { enabled: next.atmosphere },
          clouds: { enabled: next.clouds, coverage: next.cloudCoverage },
          shadows: { enabled: next.shadows },
        });
        if (patch.sunHour !== undefined) globeRef.current.setDateTime(buildSolarDate(next.sunHour));
      }
      return next;
    });
  };

  const handleApplyGlobePreset = (presetId: string): void => {
    const preset = GLOBE_PRESETS.find((p) => p.id === presetId);
    const globe = globeRef.current;
    if (!preset || !globe) return;
    setActiveGlobePreset(preset.id);
    globe.setEffects(resolveGlobePresetEffects('medium', preset.update));
    globe.setDateTime(new Date(preset.date));
    globe.setDemoScene(Boolean(preset.demo));
    setGlobeDemoScene(Boolean(preset.demo));
    globe.camera.setPosition(116.3974, 39.9093, preset.camera.alt);
    globe.camera.setOrientation(
      preset.camera.bearing * DEG2RAD,
      preset.camera.pitch * DEG2RAD,
      0,
    );
  };

  const handleToggleGlobeDemoScene = (enabled: boolean): void => {
    setGlobeDemoScene(enabled);
    if (globeRef.current) {
      globeRef.current.setDemoScene(enabled);
    }
  };

  // 更新样式面板并实时同步至活跃图层 Uniform
  const handleChangeStyle = (patch: Partial<ActiveStyleState>): void => {
    setStyleState((prev) => {
      const next = { ...prev, ...patch };
      const map = mapRef.current;
      if (map) {
        if (patch.terrainExaggeration !== undefined && scene.hasTerrain) {
          map.setTerrainExaggeration(next.terrainExaggeration);
        }
        const targetFill = map.getLayer('studio-analysis-fill')
          ? 'studio-analysis-fill'
          : null;
        if (targetFill) {
          if (patch.primaryColor !== undefined) {
            map.setPaintProperty(targetFill, 'fill-color', next.primaryColor);
          }
          if (patch.opacity !== undefined) {
            map.setPaintProperty(targetFill, 'fill-opacity', next.opacity);
          }
        }
        if (map.getLayer('buildings')) {
          if (patch.primaryColor !== undefined) {
            map.setPaintProperty('buildings', 'fill-extrusion-color', next.primaryColor);
          }
          if (patch.opacity !== undefined) {
            map.setPaintProperty('buildings', 'fill-extrusion-opacity', next.opacity);
          }
          if (patch.extrusionHeight !== undefined) {
            map.setPaintProperty('buildings', 'fill-extrusion-height', next.extrusionHeight);
          }
        }
        map.triggerRepaint();
      }
      return next;
    });
  };

  // 画布全局拖拽导入 .geojson 支持
  const handleDragOver = (ev: DragEvent<HTMLDivElement>): void => {
    ev.preventDefault();
    if (!dragHover) setDragHover(true);
  };

  const handleDragLeave = (ev: DragEvent<HTMLDivElement>): void => {
    if (ev.currentTarget.contains(ev.relatedTarget as Node | null)) return;
    setDragHover(false);
  };

  const handleDrop = (ev: DragEvent<HTMLDivElement>): void => {
    ev.preventDefault();
    setDragHover(false);
    const file = ev.dataTransfer.files?.[0];
    if (file) {
      handleUploadGeoJSONFile(file);
    }
  };

  // 实时生成 TypeScript 代码（随语言切换实时更新代码注释语言）
  const liveCode = useMemo(
    () =>
      generateLiveWorkbenchCode(
        {
          sceneId,
          mode: viewMode,
          camera,
          basemap,
          layers,
          style: styleState,
          effects,
          activeTool,
          lastAnalysis,
          reservoir: reservoirTelemetry
            ? {
                preset: reservoirTelemetry.preset,
                rainIntensityMmH: reservoirTelemetry.rainIntensityMmH,
                gateOpenings: reservoirTelemetry.gateTargetOpenings,
                turbineEnabled: reservoirTelemetry.turbineEnabled,
                hydroTimeScale: reservoirTelemetry.hydroTimeScale,
              }
            : null,
        },
        locale,
      ),
    [
      sceneId,
      viewMode,
      camera,
      basemap,
      layers,
      styleState,
      effects,
      activeTool,
      lastAnalysis,
      reservoirTelemetry?.preset,
      reservoirTelemetry?.rainIntensityMmH,
      reservoirTelemetry?.gateTargetOpenings,
      reservoirTelemetry?.turbineEnabled,
      reservoirTelemetry?.hydroTimeScale,
      locale,
    ],
  );

  // 水库大坝调度 HUD 回调（直接操作 DamReservoirLayer 真实水文与 WebGPU 渲染状态）
  const handleReservoirPreset = useCallback((preset: ReservoirScenarioPreset): void => {
    damLayerRef.current?.setPreset(preset);
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirReset = useCallback((): void => {
    damLayerRef.current?.resetSimulation();
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirRain = useCallback((mmPerHour: number): void => {
    damLayerRef.current?.setRainIntensity(mmPerHour);
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirWind = useCallback((speedMS: number, directionDeg: number): void => {
    damLayerRef.current?.setWind(speedMS, directionDeg);
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirLightning = useCallback((enabled: boolean): void => {
    damLayerRef.current?.setLightningEnabled(enabled);
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirTimeScale = useCallback((scale: number): void => {
    damLayerRef.current?.setHydroTimeScale(scale);
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirAllGates = useCallback((opening01: number): void => {
    damLayerRef.current?.setAllGatesOpening(opening01);
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirSingleGate = useCallback((gateIndex: number, opening01: number): void => {
    damLayerRef.current?.setGateOpening(gateIndex, opening01);
    mapRef.current?.triggerRepaint();
  }, []);

  const handleReservoirTurbine = useCallback((enabled: boolean): void => {
    damLayerRef.current?.setTurbineEnabled(enabled);
    mapRef.current?.triggerRepaint();
  }, []);

  const displayBasemapNotice = useMemo(
    () => localizeBasemapNotice(basemapNotice, locale),
    [basemapNotice, locale],
  );

  const handleZoomStep = (delta: number): void => {
    if (mapRef.current) {
      mapRef.current.setZoom(mapRef.current.getZoom() + delta);
    } else if (globeRef.current) {
      const pos = globeRef.current.getCameraPosition();
      const nextAlt = Math.max(2000, Math.min(35_000_000, pos.alt * (delta > 0 ? 0.65 : 1.45)));
      globeRef.current.camera.setPosition(pos.lon, pos.lat, nextAlt);
    }
  };

  const handleResetNorth = (): void => {
    if (mapRef.current) {
      mapRef.current.setMode(mapRef.current.currentMode, {
        duration: 600,
        bearing: 0,
      });
    } else if (globeRef.current) {
      globeRef.current.camera.setOrientation(0, -90 * DEG2RAD, 0);
    }
  };

  return (
    <div
      className="relative flex h-full w-full overflow-hidden bg-[var(--bg-canvas)]"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 左侧活动栏 + 5 语境抽屉 */}
      <WorkbenchLeftDrawer
        locale={locale}
        scene={scene}
        activeRail={rail}
        open={leftOpen}
        onToggleOpen={() => setLeftOpen((v) => !v)}
        onSelectRail={props.onChangeRail}
        onSelectScene={props.onChangeScene}
        onJumpBookmark={handleJumpBookmark}
        basemap={basemap}
        onChangeBasemap={handleChangeBasemap}
        basemapNotice={displayBasemapNotice}
        layers={layers}
        onToggleLayerVisible={handleToggleLayerVisible}
        onChangeLayerOpacity={handleChangeLayerOpacity}
        onRemoveLayer={handleRemoveLayer}
        terrainExaggeration={styleState.terrainExaggeration}
        onChangeTerrainExaggeration={handleChangeTerrainExaggeration}
        onUploadGeoJSONFile={handleUploadGeoJSONFile}
        uploadMessage={uploadMessage}
        activeTool={activeTool}
        onSelectTool={(tool) => {
          setActiveTool(tool);
          if (tool === 'pan') {
            setSketch((prev) => ({ ...prev, activeCoords: [] }));
          }
        }}
        sketch={sketch}
        onFinishActiveSketch={handleFinishActiveSketch}
        onExportSketch={handleExportSketch}
        onClearSketch={handleClearSketch}
        selectedAnalysis={selectedAnalysis}
        onSelectAnalysis={(id) => {
          setSelectedAnalysis(id);
          setAnalysisParam(getAnalysisSpec(id).defaultParam);
        }}
        analysisParam={analysisParam}
        onChangeAnalysisParam={setAnalysisParam}
        onRunAnalysis={handleRunAnalysis}
        onClearAnalysis={handleClearAnalysis}
        lastAnalysis={lastAnalysis}
        effects={effects}
        onChangeEffects={handleChangeEffects}
        onApplyGlobePreset={handleApplyGlobePreset}
        activeGlobePreset={activeGlobePreset}
        globeDemoScene={globeDemoScene}
        onToggleGlobeDemoScene={handleToggleGlobeDemoScene}
      />

      {/* 中央 WebGPU 主视口 */}
      <main
        aria-label={locale === 'en' ? 'WebGPU GIS Viewport' : 'WebGPU 地理空间主视口'}
        className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[#06090f]"
      >
        {/* 真实 WebGPU 画布宿主 */}
        <div
          ref={containerRef}
          className={`relative flex-1 w-full ${
            activeTool === 'pan' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'
          }`}
        />

        {/* 悬浮顶中 2D / 2.5D / 3D 无缝维度切换胶囊 */}
        <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex items-center justify-between px-3">
          {/* 左上场景标识 */}
          <div className="pointer-events-auto hidden items-center gap-2 rounded-full border border-[var(--border-active)] bg-[var(--bg-toolbar)]/88 px-3.5 py-1.5 shadow-lg backdrop-blur-xl sm:flex">
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
              {locale === 'en' ? scene.nameEn : scene.nameZh}
            </span>
          </div>

          {/* 居中维度胶囊 */}
          <div
            role="group"
            aria-label={locale === 'en' ? 'Switch projection mode' : '切换投影维度'}
            className="pointer-events-auto mx-auto flex items-center gap-0.5 rounded-full border border-[var(--border-active)] bg-[var(--bg-toolbar)]/88 p-1 shadow-[0_12px_32px_-12px_var(--accent-glow)] backdrop-blur-xl sm:mx-0"
          >
            {(['2d', '25d', '3d'] as const).map((m) => {
              const active = viewMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSwitchMode(m)}
                  className={`rounded-full px-3.5 py-1 font-mono text-[12px] font-semibold transition-colors ${
                    active
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)] shadow-[0_0_16px_-4px_var(--accent-glow)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {m === '25d' ? '2.5D' : m.toUpperCase()}
                </button>
              );
            })}
          </div>

          {/* 右上快捷操作：查看当前代码 + 右侧栏开关 */}
          <div className="pointer-events-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setRightOpen(true);
                setInspectorTab('code');
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-active)] bg-[var(--bg-toolbar)]/88 px-3.5 py-1.5 text-[12px] font-semibold text-[var(--text-primary)] shadow-lg backdrop-blur-xl transition-colors hover:border-[var(--accent)]"
            >
              <Code2 aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="hidden md:inline">{t.workbench.viewCode}</span>
            </button>
            {!rightOpen && (
              <button
                type="button"
                onClick={() => setRightOpen(true)}
                title={locale === 'en' ? 'Open inspector' : '展开右侧检查器'}
                aria-label={locale === 'en' ? 'Open inspector' : '展开右侧检查器'}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-active)] bg-[var(--bg-toolbar)]/88 text-[var(--text-secondary)] backdrop-blur-xl transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
              >
                <PanelRightOpen aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* 右下角迷你地图缩放与指北控件 */}
        <div className="absolute bottom-14 right-3 z-10 flex flex-col gap-1">
          <button
            type="button"
            onClick={() => handleZoomStep(1)}
            title={locale === 'en' ? 'Zoom in' : '放大'}
            aria-label={locale === 'en' ? 'Zoom in' : '放大'}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-active)] bg-[var(--bg-toolbar)]/92 text-[var(--text-primary)] backdrop-blur-md transition-colors hover:border-[var(--accent)]"
          >
            <Plus aria-hidden="true" className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => handleZoomStep(-1)}
            title={locale === 'en' ? 'Zoom out' : '缩小'}
            aria-label={locale === 'en' ? 'Zoom out' : '缩小'}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-active)] bg-[var(--bg-toolbar)]/92 text-[var(--text-primary)] backdrop-blur-md transition-colors hover:border-[var(--accent)]"
          >
            <Minus aria-hidden="true" className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleResetNorth}
            title={t.workbench.resetNorth}
            aria-label={t.workbench.resetNorth}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-active)] bg-[var(--bg-toolbar)]/92 text-[var(--accent)] backdrop-blur-md transition-colors hover:border-[var(--accent)]"
          >
            <Compass aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        {/* 水库大坝实时水文调度控制台（仅 reservoir-dam 场景展示） */}
        {scene.id === 'reservoir-dam' && reservoirTelemetry && engineStatus === 'ready' && (
          <ReservoirControlHud
            locale={locale}
            telemetry={reservoirTelemetry}
            onSelectPreset={handleReservoirPreset}
            onReset={handleReservoirReset}
            onChangeRain={handleReservoirRain}
            onChangeWind={handleReservoirWind}
            onToggleLightning={handleReservoirLightning}
            onChangeHydroTimeScale={handleReservoirTimeScale}
            onChangeAllGates={handleReservoirAllGates}
            onChangeSingleGate={handleReservoirSingleGate}
            onToggleTurbine={handleReservoirTurbine}
          />
        )}

        {/* 可关闭的轻量新手提示条（水库大坝场景由左下水文调度控制台承载引导） */}
        {showOnboarding && engineStatus === 'ready' && scene.id !== 'reservoir-dam' && (
          <div className="pointer-events-auto absolute bottom-10 left-3 z-10 hidden max-w-xl items-center gap-2 rounded-md border border-[var(--border-active)] bg-[var(--bg-toolbar)]/92 px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)] backdrop-blur-md md:flex">
            <span>{t.workbench.onboardingHint}</span>
            <button
              type="button"
              onClick={() => setShowOnboarding(false)}
              className="ml-1 inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <span>{t.workbench.dismiss}</span>
              <X aria-hidden="true" className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* 初始化加载遮罩 */}
        {engineStatus === 'loading' && (
          <div
            aria-live="polite"
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#06090f]/85 backdrop-blur-sm"
          >
            <LoaderCircle aria-hidden="true" className="h-7 w-7 animate-spin text-[#2dd4bf]" />
            <div className="text-[13px] font-medium text-slate-200">
              {locale === 'en'
                ? `Initializing WebGPU Surface (${scene.nameEn})…`
                : `正在初始化原生 WebGPU 引擎（${scene.nameZh}）…`}
            </div>
          </div>
        )}

        {/* 错误回退面板 */}
        {engineStatus === 'error' && (
          <div role="alert" className="absolute inset-0 z-20 flex items-center justify-center bg-[#06090f]/90 p-6">
            <div className="max-w-md rounded-xl border border-[var(--error)]/40 bg-[var(--bg-panel)] p-5 text-center shadow-2xl">
              <div className="text-[14px] font-semibold text-[var(--error)]">
                {locale === 'en' ? 'WebGPU Initialization Issue' : 'WebGPU 初始化提示'}
              </div>
              <p className="mt-2 break-words text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {engineError}
              </p>
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                {locale === 'en'
                  ? 'If multiple 3D/WebGPU tabs are open or the GPU driver just recovered, retry initialization directly.'
                  : '若浏览器同时打开了多个 3D/WebGPU 页面或显卡驱动刚完成恢复，可直接点击下方按钮重试初始化。'}
              </p>
              <button
                type="button"
                onClick={() => setRetryNonce((prev) => prev + 1)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)]/50 bg-[var(--accent)]/15 px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--accent)]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <RotateCw aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{locale === 'en' ? 'Retry Initialization' : '重新初始化'}</span>
              </button>
            </div>
          </div>
        )}

        {/* 拖拽上传 GeoJSON 视觉蒙层 */}
        {dragHover && (
          <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-panel)]/88 backdrop-blur-sm">
            <Upload aria-hidden="true" className="h-9 w-9 text-[var(--accent)]" />
            <div className="text-[15px] font-semibold text-[var(--text-primary)]">
              {locale === 'en' ? 'Drop .geojson file to render on WebGPU' : '松开鼠标即可将 .geojson 叠加渲染至 WebGPU 画布'}
            </div>
          </div>
        )}

        {/* 底部紧凑状态条（严格单行防换行，数字等宽 tabular-nums） */}
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 overflow-hidden whitespace-nowrap border-t border-[var(--border)] bg-[var(--bg-toolbar)] px-3 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
          <div className="flex min-w-0 items-center gap-2.5 overflow-hidden">
            <span ref={cursorLabelRef} className="truncate">—</span>
            <span aria-hidden="true" className="hidden shrink-0 text-[var(--border-active)] sm:inline">|</span>
            <span className="hidden shrink-0 sm:inline">
              Z{camera.zoom.toFixed(2)} P{camera.pitch.toFixed(0)}° B{camera.bearing.toFixed(0)}°
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden max-w-[140px] truncate text-[var(--text-muted)] 2xl:inline">
              {displayBasemapNotice}
            </span>
            <span className="shrink-0 font-medium text-[var(--success)]">
              {hudStats.fps > 0 ? `${hudStats.fps}\u00A0FPS` : 'WebGPU'}
            </span>
            <span className="shrink-0">{hudStats.tiles}&nbsp;tiles</span>
            <span className="hidden shrink-0 md:inline">{hudStats.memoryMb.toFixed(1)}&nbsp;MB</span>
          </div>
        </div>
      </main>

      {/* 右侧 3 页签检查器（属性 / 样式 / 实时代码） */}
      <WorkbenchRightInspector
        locale={locale}
        open={rightOpen}
        onClose={() => setRightOpen(false)}
        activeTab={inspectorTab}
        onSelectTab={setInspectorTab}
        viewMode={viewMode}
        supportsExtrusion={scene.hasExtrusionBuildings}
        supportsTerrain={scene.hasTerrain}
        camera={camera}
        selectedFeature={selectedFeature}
        styleState={styleState}
        onChangeStyle={handleChangeStyle}
        liveCode={liveCode}
        onOpenExamples={props.onOpenExamples}
      />
    </div>
  );
}
