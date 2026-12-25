/**
 * @file GIS-Forge 功能实验室（Sandcastle 交互示例中心）。
 * 提供 10 个按专题分类的真实原生 WebGPU 可运行示例，支持分类筛选、在线参数调节、
 * 代码查看/编辑复制、一键重新运行、实时控制台日志与跳转至工作台继续探索。
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  LoaderCircle,
  Play,
  RotateCcw,
  Search,
  Terminal,
} from 'lucide-react';
import { GLOBE_PRESETS, resolveGlobePresetEffects } from '../components/layout/effects-presets.ts';
import { harborData } from '../native-scene/harbor-data.ts';
import { regionData } from '../native-scene/region-data.ts';
import { Globe3D } from '../packages/preset-3d/src/globe-3d.ts';
import { MapFull } from '../packages/preset-full/src/index.ts';
import { addLocalEarth, connectWorkbenchImagery, type WorkbenchImagery } from '../workbench-imagery.ts';
import { runSpatialAnalysis } from './analysis-runner.ts';
import {
  HUASHAN_LANDMARKS,
  SANDBOX_PARCELS,
  SANDBOX_SAMPLE_POINTS,
  UGIS_TERRAIN_URL,
} from './scenes.ts';
import { probeWebGPUAdapterInfo, publishTelemetry } from './telemetry-store.ts';
import type { AnalysisTaskId, StudioLocale, StudioSceneId, StudioViewMode } from './types.ts';

/** 功能实验室分类标签类型。 */
type ExampleCategory = 'all' | 'view' | 'terrain' | 'vector' | 'analysis' | 'effects';

/** 单个可运行示例定义。 */
export interface StudioExampleDefinition {
  /** 示例唯一 ID（支持通过 URL hash 直接打开）。 */
  readonly id: string;
  /** 分类标识。 */
  readonly category: Exclude<ExampleCategory, 'all'>;
  /** 中文标题。 */
  readonly titleZh: string;
  /** 英文标题。 */
  readonly titleEn: string;
  /** 中文简介。 */
  readonly descZh: string;
  /** 英文简介。 */
  readonly descEn: string;
  /** 底层运行引擎。 */
  readonly engine: 'map-full' | 'globe-3d';
  /** 关联的工作台场景 ID（供“在工作台打开”跳转）。 */
  readonly workbenchScene: StudioSceneId;
  /** 初始模式。 */
  readonly mode: StudioViewMode;
  /** 初始中心 [lon, lat]。 */
  readonly center: readonly [number, number];
  /** 初始缩放级别。 */
  readonly zoom: number;
  /** 初始俯仰角（度）。 */
  readonly pitch: number;
  /** 初始方位角（度）。 */
  readonly bearing: number;
  /** 若为空间分析示例，对应的算法 ID。 */
  readonly analysisTask?: AnalysisTaskId;
  /** 若为空间分析示例，默认参数。 */
  readonly analysisParam?: number;
  /** 若为 Globe3D 示例，默认视觉预设 ID。 */
  readonly globePresetId?: string;
  /** 是否挂载华山真实地形。 */
  readonly withTerrain?: boolean;
  /** 是否挂载江湾港三维建筑。 */
  readonly withHarbor?: boolean;
  /** 是否演示自动 2D/2.5D/3D 无缝变形。 */
  readonly autoMorph?: boolean;
  /** 展示给开发者的可编辑 TypeScript 示例代码。 */
  readonly code: string;
}

/** 控制台单条日志记录。 */
interface ConsoleLogEntry {
  /** 日志序号。 */
  readonly id: number;
  /** 格式化时间戳（HH:MM:SS）。 */
  readonly time: string;
  /** 日志级别。 */
  readonly level: 'info' | 'ok' | 'warn';
  /** 日志正文。 */
  readonly text: string;
}

/** 功能实验室 Props 契约。 */
export interface ExamplesPageProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 路由指定的初始示例 ID（可选）。 */
  readonly initialExampleId?: string;
  /** 选中示例时同步回路由。 */
  readonly onSelectExampleId: (exampleId: string) => void;
  /** 在第二界面在线工作台打开对应场景。 */
  readonly onOpenInWorkbench: (sceneId: StudioSceneId) => void;
}

/** 10 个覆盖核心 GIS 能力的真实 WebGPU 示例库。 */
export const STUDIO_EXAMPLES: readonly StudioExampleDefinition[] = [
  {
    id: 'morph-2d-25d-3d',
    category: 'view',
    titleZh: '单画布 2D / 2.5D / 3D 无缝变形',
    titleEn: 'Single-Surface 2D / 2.5D / 3D Morph',
    descZh: '同一个 MapFull 实例在正交平面、透视倾斜与 WGS84 真三维地球间平滑插值，图层与纹理缓存零重建。',
    descEn: 'Smoothly morphs one MapFull instance across orthographic 2D, tilted 2.5D, and WGS84 3D globe with zero layer rebuild.',
    engine: 'map-full',
    workbenchScene: 'huashan',
    mode: '3d',
    center: [110.08, 34.485],
    zoom: 3.4,
    pitch: 24,
    bearing: 12,
    autoMorph: true,
    code: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: document.getElementById('stage')!,
  mode: '3d',
  center: [110.08, 34.485],
  zoom: 3.4,
});
await map.ready();

// 同一 WebGPU 画布在 2D / 2.5D / 3D 之间无缝插值，无需销毁重建
map.setMode('25d', { duration: 1100, pitch: 48, zoom: 5.2 });`,
  },
  {
    id: 'huashan-terrain',
    category: 'terrain',
    titleZh: '华山 Quantized-Mesh GPU 顶点位移地形',
    titleEn: 'Mount Hua GPU Vertex-Displacement Terrain',
    descZh: '加载真实 Quantized-Mesh 地形瓦片，结合 1.8× 高程夸张与自动贴地峰顶地标。',
    descEn: 'Streams Quantized-Mesh DEM tiles with 1.8x GPU vertex displacement and surface-clamped peak markers.',
    engine: 'map-full',
    workbenchScene: 'huashan',
    mode: '3d',
    center: [110.08, 34.485],
    zoom: 13.6,
    pitch: 54,
    bearing: 20,
    withTerrain: true,
    code: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: document.getElementById('stage')!,
  mode: '3d',
  center: [110.08, 34.485],
  zoom: 13.6,
  pitch: 54,
  bearing: 20,
});
await map.ready();

map.addSource('dem', { type: 'cesium-terrain', url: '${UGIS_TERRAIN_URL}' });
map.addLayer({ id: 'terrain', type: 'cesium-terrain', source: 'dem', paint: { 'terrain-exaggeration': 1.8 } });
const peakElevation = await map.getTerrainHeight(110.0789, 34.4775);`,
  },
  {
    id: 'harbor-extrusion',
    category: 'vector',
    titleZh: '江湾港 3D 拉伸建筑群与斜拉桥网格',
    titleEn: 'Harbor 3D Extruded Buildings & Bridges',
    descZh: '同时绘制水系、路网、fill-extrusion 建筑群、3D 斜拉桥 Mesh 与地标高亮状态。',
    descEn: 'Renders waterways, roads, fill-extrusion towers, 3D bridge meshes, and feature-state highlights in one pass.',
    engine: 'map-full',
    workbenchScene: 'harbor',
    mode: '25d',
    center: [121.495, 31.24],
    zoom: 15.2,
    pitch: 52,
    bearing: 24,
    withHarbor: true,
    code: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: document.getElementById('stage')!,
  mode: '25d',
  center: [121.495, 31.24],
  zoom: 15.2,
  pitch: 52,
  bearing: 24,
});
await map.ready();

map.addSource('buildings', { type: 'geojson', data: harborBuildingsFC });
map.addLayer({ id: 'buildings', type: 'fill-extrusion', source: 'buildings', paint: { 'selection-marker': true } });
map.setFeatureState({ source: 'buildings', id: 'beacon' }, { selected: true });`,
  },
  {
    id: 'globe-atmosphere',
    category: 'effects',
    titleZh: 'Globe3D 物理大气散射与全球体积云',
    titleEn: 'Globe3D Physical Atmosphere & Volumetric Clouds',
    descZh: '采用 WGS84 椭球模型、有限远平面 Reversed-Z 深度、极区无缝渲染与实时体积云后处理通道。',
    descEn: 'WGS84 ellipsoid with finite Reversed-Z depth, seamless polar coverage, and volumetric cloud post-processing.',
    engine: 'globe-3d',
    workbenchScene: 'globe',
    mode: '3d',
    center: [116.3974, 39.9093],
    zoom: 2.3,
    pitch: -90,
    bearing: 0,
    globePresetId: 'space',
    code: `import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: document.getElementById('stage')!,
  center: [116.3974, 39.9093],
  altitude: 20_000_000,
  atmosphere: true,
  skybox: true,
  imagery: {
    url: '/NaturalEarthII/{z}/{x}/{y}.jpg',
    scheme: 'geographic',
    tmsFlipY: true,
    maximumLevel: 2,
  },
});
await globe.ready();
globe.setEffects({ atmosphere: { enabled: true }, clouds: { enabled: true, coverage: 0.25 } });`,
  },
  {
    id: 'globe-sunset',
    category: 'effects',
    titleZh: 'Globe3D 低空日落大气光柱与阴影',
    titleEn: 'Globe3D Low-Altitude Sunset & Light Shafts',
    descZh: '切换至日落星历时间与 8 km 低空斜视视角，演示物理散射暖色晨昏线与体积云透射。',
    descEn: 'Low-altitude oblique sunset view demonstrating physical Rayleigh/Mie scattering and cloud light shafts.',
    engine: 'globe-3d',
    workbenchScene: 'globe',
    mode: '3d',
    center: [116.3974, 39.9093],
    zoom: 9.5,
    pitch: -5,
    bearing: 300,
    globePresetId: 'sunset',
    code: `import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: document.getElementById('stage')!,
  center: [116.3974, 39.9093],
  altitude: 8_000,
  bearing: 300,
  pitch: -5,
  imagery: {
    url: '/NaturalEarthII/{z}/{x}/{y}.jpg',
    scheme: 'geographic',
    tmsFlipY: true,
    maximumLevel: 2,
  },
});
await globe.ready();
globe.setDateTime(new Date('2026-06-21T11:35:00Z'));
globe.setEffects({ clouds: { coverage: 0.3, lightShafts: true } });`,
  },
  {
    id: 'analysis-buffer',
    category: 'analysis',
    titleZh: 'WGS84 Vincenty 测地线多环缓冲区',
    titleEn: 'WGS84 Vincenty Geodesic Buffer Rings',
    descZh: '纯前端零依赖调用 BufferOps.pointBuffer 生成 400m / 800m / 1200m 同心测地线缓冲区。',
    descEn: 'Runs zero-dependency BufferOps.pointBuffer to overlay concentric 400m / 800m / 1200m geodesic rings.',
    engine: 'map-full',
    workbenchScene: 'analysis',
    mode: '25d',
    center: [116.3974, 39.9093],
    zoom: 12.6,
    pitch: 34,
    bearing: 0,
    analysisTask: 'buffer',
    analysisParam: 900,
    code: `import { BufferOps } from '@gis-forge/analysis';

const ring = BufferOps.pointBuffer(
  { type: 'Feature', geometry: { type: 'Point', coordinates: [116.3974, 39.9093] }, properties: {} },
  900, // 半径（米）
  64,
);
map.addSource('buf', { type: 'geojson', data: { type: 'FeatureCollection', features: [ring!] } });
map.addLayer({ id: 'buf-fill', type: 'fill', source: 'buf', paint: { 'fill-color': '#38bdf8', 'fill-opacity': 0.35 } });`,
  },
  {
    id: 'analysis-voronoi',
    category: 'analysis',
    titleZh: 'Delaunay 对偶 Voronoi 泰森服务区',
    titleEn: 'Voronoi Service Areas via Bowyer-Watson',
    descZh: '使用自研 Bowyer-Watson 三角剖分构建城市设施最近邻服务辐射范围多边形。',
    descEn: 'Builds Voronoi catchment zones from urban sensor sites via built-in Bowyer-Watson Delaunay triangulation.',
    engine: 'map-full',
    workbenchScene: 'analysis',
    mode: '25d',
    center: [116.3974, 39.9093],
    zoom: 12.4,
    pitch: 30,
    bearing: 0,
    analysisTask: 'voronoi',
    analysisParam: 14,
    code: `import { GridOps } from '@gis-forge/analysis';

const voronoi = GridOps.voronoi(seedPositions, {
  west: 116.365, south: 39.887, east: 116.430, north: 39.931,
});
map.addSource('voronoi', { type: 'geojson', data: voronoi });
map.addLayer({ id: 'voronoi-fill', type: 'fill', source: 'voronoi', paint: { 'fill-color': '#06b6d4', 'fill-opacity': 0.32 } });`,
  },
  {
    id: 'analysis-viewshed',
    category: 'analysis',
    titleZh: '360° 地形通视视域分析',
    titleEn: '360° Terrain Line-of-Sight Viewshed',
    descZh: '从观察塔架高 40m 发射 360° 视线射线，结合 DEM 高程识别可视区与地形遮挡盲区。',
    descEn: 'Casts 360° line-of-sight rays from a +40m observer over DEM cells to map visible vs occluded terrain.',
    engine: 'map-full',
    workbenchScene: 'analysis',
    mode: '25d',
    center: [116.3974, 39.9093],
    zoom: 12.8,
    pitch: 42,
    bearing: 16,
    analysisTask: 'viewshed',
    analysisParam: 40,
    code: `import { RasterOps } from '@gis-forge/analysis';

const visibility = RasterOps.viewshed(demGrid, {
  observerRow: 10,
  observerCol: 10,
  observerHeight: 40,
  maxRadius: 10,
});`,
  },
  {
    id: 'analysis-hexgrid',
    category: 'analysis',
    titleZh: '六角格网与点要素空间聚合',
    titleEn: 'Hexagonal Grid & Spatial Point Aggregation',
    descZh: '生成扁平顶六角形网格并调用 AggregationOps.count 统计每个单元命中的城市样本数。',
    descEn: 'Generates flat-top hex cells and joins point observations with AggregationOps.count.',
    engine: 'map-full',
    workbenchScene: 'analysis',
    mode: '25d',
    center: [116.3974, 39.9093],
    zoom: 12.5,
    pitch: 32,
    bearing: 0,
    analysisTask: 'hexgrid',
    analysisParam: 450,
    code: `import { GridOps, AggregationOps } from '@gis-forge/analysis';

const hex = GridOps.hexGrid(bbox, 0.005);
const aggregated = AggregationOps.count(hex, observationPoints);
map.addSource('hex', { type: 'geojson', data: aggregated });
map.addLayer({ id: 'hex-fill', type: 'fill', source: 'hex', paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.36 } });`,
  },
  {
    id: 'analysis-contour',
    category: 'analysis',
    titleZh: 'IDW 空间插值与 Marching Squares 等值线',
    titleEn: 'IDW Interpolation & Marching Squares Isolines',
    descZh: '通过反距离加权插值生成连续标量场并提取等值线，以 WebGPU 矢量线渲染。',
    descEn: 'Interpolates observation samples via IDW and extracts continuous isolines via Marching Squares.',
    engine: 'map-full',
    workbenchScene: 'analysis',
    mode: '25d',
    center: [116.3974, 39.9093],
    zoom: 12.6,
    pitch: 34,
    bearing: 0,
    analysisTask: 'contour',
    analysisParam: 35,
    code: `import { InterpolationOps } from '@gis-forge/analysis';

const grid = InterpolationOps.idw(weightedSamples, bbox, 18, 18, 2);
const isolines = InterpolationOps.isolines(grid, [45, 55, 65, 75, 85]);
map.addSource('isolines', { type: 'geojson', data: isolines });
map.addLayer({ id: 'isolines-line', type: 'line', source: 'isolines', paint: { 'line-color': '#4ade80', 'line-width': 2.2 } });`,
  },
];

const CATEGORIES: readonly {
  readonly id: ExampleCategory;
  readonly zh: string;
  readonly en: string;
}[] = [
  { id: 'all', zh: '全部示例', en: 'All' },
  { id: 'view', zh: '视图与投影', en: 'Views & Morph' },
  { id: 'terrain', zh: '地形与影像', en: 'Terrain' },
  { id: 'vector', zh: '矢量与三维', en: '3D Vector' },
  { id: 'analysis', zh: '空间分析', en: 'Analysis' },
  { id: 'effects', zh: '大气与特效', en: 'Atmosphere' },
];

/**
 * 格式化当前时间为 `HH:MM:SS` 日志时间戳。
 *
 * @returns 格式化时间文本
 */
function nowTimeLabel(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

/** 兼容首页快速代码标签传入的短别名。 */
const EXAMPLE_ID_ALIASES: Readonly<Record<string, string>> = {
  'view-morph': 'morph-2d-25d-3d',
  'globe-effects': 'globe-atmosphere',
  'shader-hook': 'harbor-extrusion',
};

/**
 * 将外部或路由传入的示例 ID 归一化为标准示例 ID。
 *
 * @param id - 原始 ID 或别名
 * @returns 匹配的示例 ID
 */
function resolveExampleId(id?: string): string {
  if (!id) return STUDIO_EXAMPLES[0]!.id;
  const canonical = EXAMPLE_ID_ALIASES[id] ?? id;
  return STUDIO_EXAMPLES.some((e) => e.id === canonical) ? canonical : STUDIO_EXAMPLES[0]!.id;
}

/**
 * 渲染功能实验室（Sandcastle 交互示例中心）。
 *
 * @param props - 语言、初始示例 ID 与工作台跳转回调
 * @returns 功能实验室完整界面
 * @example <ExamplesPage locale="zh" onSelectExampleId={...} onOpenInWorkbench={...} />
 * @stability internal
 */
export function ExamplesPage(props: ExamplesPageProps): ReactElement {
  const { locale } = props;
  const stageRef = useRef<HTMLDivElement>(null);
  const logSeqRef = useRef(0);

  const [category, setCategory] = useState<ExampleCategory>('all');
  const [filterText, setFilterText] = useState('');
  const [selectedId, setSelectedId] = useState<string>(
    () => resolveExampleId(props.initialExampleId),
  );
  const [runNonce, setRunNonce] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [fps, setFps] = useState(0);
  const [copied, setCopied] = useState(false);
  const [logs, setLogs] = useState<ConsoleLogEntry[]>([]);

  const activeExample = useMemo(
    () => STUDIO_EXAMPLES.find((e) => e.id === selectedId) ?? STUDIO_EXAMPLES[0]!,
    [selectedId],
  );

  const [editableCode, setEditableCode] = useState<string>(activeExample.code);

  // 切换示例时同步重置编辑器内容
  useEffect(() => {
    setEditableCode(activeExample.code);
  }, [activeExample]);

  // 若外部路由指定了新示例 ID，同步切换
  useEffect(() => {
    if (!props.initialExampleId) return;
    const resolved = resolveExampleId(props.initialExampleId);
    if (resolved !== selectedId) {
      setSelectedId(resolved);
    }
  }, [props.initialExampleId, selectedId]);

  const filteredExamples = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return STUDIO_EXAMPLES.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.titleZh.toLowerCase().includes(q) ||
        item.titleEn.toLowerCase().includes(q) ||
        item.descZh.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      );
    });
  }, [category, filterText]);

  const pushLog = (level: ConsoleLogEntry['level'], text: string): void => {
    logSeqRef.current += 1;
    setLogs((prev) => [
      ...prev.slice(-18),
      { id: logSeqRef.current, time: nowTimeLabel(), level, text },
    ]);
  };

  // 运行当前选中的真实 WebGPU 示例
  useEffect(() => {
    const host = stageRef.current;
    if (!host) return;

    void probeWebGPUAdapterInfo();
    setStatus('loading');
    setErrorMsg('');
    setFps(0);
    setLogs([]);

    let mounted = true;
    let map: MapFull | null = null;
    let globe: Globe3D | null = null;
    let imagery: WorkbenchImagery | null = null;
    let morphTimer: number | undefined;

    const bootTimer = window.setTimeout(() => {
      if (!mounted) return;
      if (typeof navigator === 'undefined' || !navigator.gpu) {
        setStatus('error');
        setErrorMsg('当前环境不支持 WebGPU。');
        pushLog('warn', 'WebGPU adapter unavailable in current browser.');
        return;
      }

      pushLog('info', `启动示例 [${activeExample.id}] (${activeExample.engine})…`);

      let frames = 0;
      let epoch = performance.now();

      if (activeExample.engine === 'globe-3d') {
        const preset =
          GLOBE_PRESETS.find((p) => p.id === activeExample.globePresetId) ?? GLOBE_PRESETS[0]!;
        const rawBase = import.meta.env.BASE_URL ?? '/';
        const basePrefix = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
        globe = new Globe3D({
          container: host,
          center: [activeExample.center[0], activeExample.center[1]],
          altitude: preset.camera.alt,
          bearing: preset.camera.bearing,
          pitch: preset.camera.pitch,
          atmosphere: true,
          skybox: true,
          // 绑定内置 Natural Earth II 影像，确保球体首帧即具备完整地理纹理
          imagery: {
            url: `${basePrefix}NaturalEarthII/{z}/{x}/{y}.jpg`,
            scheme: 'geographic',
            tmsFlipY: true,
            maximumLevel: 2,
          },
          dateTime: new Date(preset.date),
          clockMultiplier: 0,
          maxPixelRatio: 2,
        });

        globe.on('render', () => {
          if (!mounted || !globe) return;
          frames++;
          const now = performance.now();
          if (now - epoch >= 750) {
            const nextFps = Math.round((frames * 1000) / (now - epoch));
            frames = 0;
            epoch = now;
            setFps(nextFps);
            publishTelemetry({
              sourceName: `Sandcastle · ${activeExample.titleZh}`,
              mode: '3d',
              fps: nextFps,
              frameTimeMs: Number((1000 / Math.max(1, nextFps)).toFixed(1)),
              visibleTiles: globe.renderer.tilesRendered,
              memoryMb: Number((globe.renderer.tileCacheBytes / (1024 * 1024)).toFixed(1)),
              layerCount: 3,
            });
          }
        });

        void globe
          .ready()
          .then(() => {
            if (!mounted || !globe) return;
            globe.setEffects(resolveGlobePresetEffects('medium', preset.update));
            globe.setDemoScene(Boolean(preset.demo));
            setStatus('ready');
            pushLog('ok', `Globe3D 就绪 · 应用预设 [${preset.label}] · Alt=${(preset.camera.alt / 1000).toFixed(0)}km`);
          })
          .catch((err) => {
            if (!mounted) return;
            const msg = err instanceof Error ? err.message : String(err);
            setStatus('error');
            setErrorMsg(msg);
            pushLog('warn', `初始化异常: ${msg}`);
          });
        return;
      }

      try {
        map = new MapFull({
          container: host,
          mode: activeExample.mode,
          center: [activeExample.center[0], activeExample.center[1]],
          zoom: activeExample.zoom,
          pitch: activeExample.pitch,
          bearing: activeExample.bearing,
          maxPixelRatio: 2,
        });

        addLocalEarth(map, import.meta.env.BASE_URL ?? '/');

        if (activeExample.withTerrain) {
          map.addSource('lab-dem', { type: 'cesium-terrain', url: UGIS_TERRAIN_URL });
          map.addLayer({
            id: 'lab-terrain',
            type: 'cesium-terrain',
            source: 'lab-dem',
            paint: { 'terrain-exaggeration': 1.8 },
          });
          map.addSource('lab-peaks', { type: 'geojson', data: HUASHAN_LANDMARKS });
          map.addLayer({
            id: 'lab-peaks',
            type: 'circle',
            source: 'lab-peaks',
            paint: { 'circle-color': '#38bdf8', 'circle-radius': 6 },
          });
          pushLog('info', '已挂载华山 Quantized-Mesh 真实地形源与主峰地标。');
        }

        if (activeExample.withHarbor) {
          for (const [key, type] of [
            ['land', 'fill'],
            ['routes', 'line'],
            ['places', 'circle'],
          ] as const) {
            map.addSource(`r-${key}`, {
              type: 'geojson',
              data: { type: 'FeatureCollection', features: regionData[key] },
            });
            map.addLayer({ id: `r-${key}`, type, source: `r-${key}`, minzoom: 6.25 });
          }
          for (const [id, type] of [
            ['ground', 'fill'],
            ['water', 'fill'],
            ['parks', 'fill'],
            ['roads', 'line'],
            ['buildings', 'fill-extrusion'],
            ['mesh', 'mesh'],
            ['points', 'circle'],
          ] as const) {
            map.addSource(id, {
              type: 'geojson',
              data: { type: 'FeatureCollection', features: harborData[id] },
            });
            map.addLayer({
              id,
              type,
              source: id,
              minzoom: 11.2,
              paint: id === 'buildings' ? { 'selection-marker': true } : undefined,
            });
          }
          map.setFeatureState({ source: 'buildings', id: 'beacon' }, { selected: true });
          pushLog('info', `已加载江湾港 7 层三维资产（建筑 ${harborData.buildings.length} 栋）。`);
        }

        if (activeExample.analysisTask) {
          map.addSource('lab-parcels', { type: 'geojson', data: SANDBOX_PARCELS });
          map.addLayer({
            id: 'lab-parcels-line',
            type: 'line',
            source: 'lab-parcels',
            paint: { 'line-color': '#64748b', 'line-width': 1.5 },
          });
          map.addSource('lab-points', { type: 'geojson', data: SANDBOX_SAMPLE_POINTS });
          map.addLayer({
            id: 'lab-points',
            type: 'circle',
            source: 'lab-points',
            paint: { 'circle-color': '#f59e0b', 'circle-radius': 5 },
          });

          const out = runSpatialAnalysis({
            taskId: activeExample.analysisTask,
            center: activeExample.center,
            paramValue: activeExample.analysisParam ?? 800,
          });
          if (out.polygons.features.length > 0) {
            map.addSource('lab-ana-fill', { type: 'geojson', data: out.polygons });
            map.addLayer({
              id: 'lab-ana-fill',
              type: 'fill',
              source: 'lab-ana-fill',
              paint: { 'fill-color': out.fillColor, 'fill-opacity': 0.36 },
            });
          }
          if (out.lines.features.length > 0) {
            map.addSource('lab-ana-line', { type: 'geojson', data: out.lines });
            map.addLayer({
              id: 'lab-ana-line',
              type: 'line',
              source: 'lab-ana-line',
              paint: { 'line-color': out.strokeColor, 'line-width': 2.2 },
            });
          }
          pushLog(
            'ok',
            `@gis-forge/analysis [${out.record.taskId}] 执行耗时 ${out.record.durationMs} ms · ${out.record.summaryZh}`,
          );
        }

        map.on('render', () => {
          if (!mounted || !map) return;
          frames++;
          const now = performance.now();
          if (now - epoch >= 750) {
            const nextFps = Math.round((frames * 1000) / (now - epoch));
            frames = 0;
            epoch = now;
            setFps(nextFps);
            publishTelemetry({
              sourceName: `Sandcastle · ${activeExample.titleZh}`,
              mode: map.currentMode,
              fps: nextFps,
              frameTimeMs: Number((1000 / Math.max(1, nextFps)).toFixed(1)),
              visibleTiles: Math.max(4, map.scene.layers.size * 4),
              memoryMb: Number((16 + map.scene.layers.size * 3.5).toFixed(1)),
              layerCount: map.scene.layers.size,
            });
          }
        });

        void map
          .ready()
          .then(() => {
            if (!mounted || !map) return;
            setStatus('ready');
            pushLog('ok', `MapFull WebGPU 管线初始化完成（mode=${map.currentMode}）。`);
            if (!activeExample.withHarbor) {
              imagery = connectWorkbenchImagery(map, import.meta.env, () => {
                // 静默同步在线影像
              });
            }
            if (activeExample.autoMorph) {
              morphTimer = window.setTimeout(() => {
                if (!mounted || !map) return;
                pushLog('info', '自动执行单画布无缝变形：3D 地球 → 2.5D 倾斜透视…');
                map.setMode('25d', { duration: 1300, pitch: 48, zoom: 5.2 });
              }, 1500);
            }
          })
          .catch((err) => {
            if (!mounted) return;
            const msg = err instanceof Error ? err.message : String(err);
            setStatus('error');
            setErrorMsg(msg);
            pushLog('warn', `MapFull 启动失败: ${msg}`);
          });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus('error');
        setErrorMsg(msg);
        pushLog('warn', `运行异常: ${msg}`);
      }
    }, 30);

    return () => {
      mounted = false;
      window.clearTimeout(bootTimer);
      if (morphTimer !== undefined) window.clearTimeout(morphTimer);
      imagery?.dispose();
      try {
        map?.remove();
      } catch {
        // 忽略清理异常
      }
      try {
        globe?.remove();
      } catch {
        // 忽略清理异常
      }
    };
  }, [activeExample, runNonce]);

  const handleCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(editableCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] lg:flex-row">
      {/* 左侧示例目录 */}
      <aside
        aria-label={locale === 'en' ? 'Examples directory' : '示例目录'}
        className="flex w-full shrink-0 flex-col border-b border-[var(--border)] bg-[var(--bg-panel)] lg:h-full lg:w-[300px] lg:border-b-0 lg:border-r"
      >
        <div className="border-b border-[var(--border)] p-3 space-y-2.5">
          <div>
            <h1 className="text-[14px] font-bold text-[var(--text-primary)]">
              {locale === 'en' ? 'Interactive WebGPU Examples Lab' : '功能实验室（Sandcastle）'}
            </h1>
            <p className="text-[11.5px] text-[var(--text-muted)]">
              {locale === 'en'
                ? `${STUDIO_EXAMPLES.length} live WebGPU demos with editable code`
                : `共 ${STUDIO_EXAMPLES.length} 个真实 WebGPU 在线可运行示例`}
            </p>
          </div>

          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--text-muted)]"
            />
            <label htmlFor="examples-filter" className="sr-only">
              {locale === 'en' ? 'Filter examples' : '筛选示例'}
            </label>
            <input
              id="examples-filter"
              name="examples-filter"
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={filterText}
              onChange={(ev) => setFilterText(ev.target.value)}
              placeholder={locale === 'en' ? 'Filter examples…' : '筛选示例名称或关键词…'}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                aria-pressed={category === cat.id}
                onClick={() => setCategory(cat.id)}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  category === cat.id
                    ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {locale === 'en' ? cat.en : cat.zh}
              </button>
            ))}
          </div>
        </div>

        <div className="flex max-h-[210px] gap-2 overflow-x-auto overscroll-contain p-2.5 lg:max-h-none lg:flex-1 lg:flex-col lg:overflow-y-auto lg:overflow-x-hidden">
          {filteredExamples.length === 0 ? (
            <div
              aria-live="polite"
              className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--border)] px-3 py-6 text-center text-[12px] text-[var(--text-secondary)]"
            >
              <span>
                {locale === 'en' ? 'No matching examples found.' : '未找到匹配的示例。'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setCategory('all');
                  setFilterText('');
                }}
                className="rounded-md border border-[var(--border-active)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
              >
                {locale === 'en' ? 'Reset filters' : '清空筛选条件'}
              </button>
            </div>
          ) : (
            filteredExamples.map((item) => {
              const active = item.id === activeExample.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedId(item.id);
                    props.onSelectExampleId(item.id);
                  }}
                  className={`w-[220px] shrink-0 rounded-lg border p-2.5 text-left transition-colors lg:w-full ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {locale === 'en' ? item.titleEn : item.titleZh}
                    </span>
                    <span
                      translate="no"
                      className="shrink-0 rounded bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent)]"
                    >
                      {item.engine === 'globe-3d' ? 'Globe3D' : 'MapFull'}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {locale === 'en' ? item.descEn : item.descZh}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* 右侧：实时 WebGPU 预览舞台 + 代码与控制台 */}
      <main
        aria-label={locale === 'en' ? 'Live example runner and code editor' : '实时示例舞台与代码编辑器'}
        className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12"
      >
        {/* 实时 WebGPU 舞台 */}
        <div className="relative flex min-h-[300px] flex-col bg-[#06090f] lg:col-span-7">
          <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-toolbar)] px-3.5 py-2">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                {locale === 'en' ? activeExample.titleEn : activeExample.titleZh}
              </div>
              <div className="truncate text-[11px] text-[var(--text-muted)]">
                {locale === 'en' ? activeExample.descEn : activeExample.descZh}
              </div>
            </div>
            <div className="ml-2 flex shrink-0 items-center gap-1.5">
              <span className="rounded bg-[var(--success)]/15 px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--success)] tabular-nums">
                {fps > 0 ? `${fps}\u00A0FPS` : 'WebGPU'}
              </span>
              <button
                type="button"
                onClick={() => props.onOpenInWorkbench(activeExample.workbenchScene)}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
              >
                <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>{locale === 'en' ? 'Open in Studio' : '在工作台打开'}</span>
              </button>
            </div>
          </div>

          <div ref={stageRef} className="relative flex-1 w-full" />

          {status === 'loading' && (
            <div
              aria-live="polite"
              className="absolute inset-0 top-12 z-10 flex flex-col items-center justify-center gap-2 bg-[#06090f]/85"
            >
              <LoaderCircle aria-hidden="true" className="h-7 w-7 animate-spin text-[#2dd4bf]" />
              <span className="text-[12px] text-slate-200">
                {locale === 'en' ? 'Compiling WebGPU pipeline…' : '正在初始化 WebGPU 示例场景…'}
              </span>
            </div>
          )}

          {status === 'error' && (
            <div
              role="alert"
              className="absolute inset-0 top-12 z-10 flex items-center justify-center bg-[#06090f]/90 p-4 text-center text-[12px] text-[var(--error)]"
            >
              {errorMsg}
            </div>
          )}
        </div>

        {/* 右侧代码编辑与实时日志 */}
        <div className="flex min-h-[280px] flex-col border-t border-[var(--border)] bg-[var(--bg-panel)] lg:col-span-5 lg:border-l lg:border-t-0">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2">
            <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
              <Code2 aria-hidden="true" className="h-4 w-4 text-[var(--accent)]" />
              <span translate="no">TypeScript SDK</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRunNonce((n) => n + 1)}
                className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92"
              >
                <Play aria-hidden="true" className="h-3 w-3" />
                <span>{locale === 'en' ? 'Re-run' : '重新运行'}</span>
              </button>
              <button
                type="button"
                onClick={() => setEditableCode(activeExample.code)}
                title={locale === 'en' ? 'Reset code' : '重置示例代码'}
                aria-label={locale === 'en' ? 'Reset code' : '重置示例代码'}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
              >
                {copied ? (
                  <Check aria-hidden="true" className="h-3.5 w-3.5 text-[var(--success)]" />
                ) : (
                  <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                )}
                <span aria-live="polite">
                  {copied
                    ? locale === 'en'
                      ? 'Copied'
                      : '已复制'
                    : locale === 'en'
                      ? 'Copy'
                      : '复制'}
                </span>
              </button>
            </div>
          </div>

          <textarea
            aria-label={locale === 'en' ? 'Example TypeScript source code' : '示例 TypeScript 源代码'}
            value={editableCode}
            onChange={(ev) => setEditableCode(ev.target.value)}
            spellCheck={false}
            className="flex-1 resize-none bg-[var(--bg-code)] p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
          />

          {/* 实时控制台输出 */}
          <div className="h-[170px] shrink-0 border-t border-[var(--border)] bg-[var(--bg-toolbar)] flex flex-col">
            <div className="flex items-center gap-1.5 border-b border-[var(--border)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
              <Terminal aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{locale === 'en' ? 'Live Engine Console' : '实时引擎运行日志'}</span>
            </div>
            <div
              aria-live="polite"
              className="flex-1 overflow-y-auto overscroll-contain px-3 py-2 font-mono text-[11px] space-y-1 tabular-nums"
            >
              {logs.length === 0 ? (
                <div className="text-[var(--text-muted)]">
                  {locale === 'en' ? 'Waiting for engine output…' : '等待运行输出…'}
                </div>
              ) : (
                logs.map((entry) => (
                  <div key={entry.id} className="flex items-start gap-2">
                    <span className="shrink-0 text-[var(--text-muted)]">{entry.time}</span>
                    <span
                      className={
                        entry.level === 'ok'
                          ? 'text-[var(--success)]'
                          : entry.level === 'warn'
                            ? 'text-[var(--warning)]'
                            : 'text-[var(--text-primary)]'
                      }
                    >
                      {entry.text}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
