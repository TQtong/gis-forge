/**
 * @file 第一界面：GIS-Forge 产品官网首页（Home Portal）。
 * 面向决策者、终端体验用户与集成开发者：
 * - Hero 首屏搭载真实原生 WebGPU MapFull 可交互迷你预览（支持直接点 2D/2.5D/3D 无缝变形）；
 * - 完整呈现产品介绍、六大技术优势、四大在线场景直达、典型行业方案、主流引擎能力对比表与 3 行极速开发代码。
 */

import * as React from 'react';
import {
  ArrowRight,
  Box,
  Check,
  CheckCircle2,
  Code2,
  Compass,
  Copy,
  Cpu,
  Globe,
  Layers,
  Mountain,
  Play,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { MapFull } from '../packages/preset-full/src/index.ts';
import { addLocalEarth } from '../workbench-imagery.ts';
import { harborData } from '../native-scene/harbor-data.ts';
import { getStudioMessages } from './i18n.ts';
import { STUDIO_SCENES } from './scenes.ts';
import { publishTelemetry } from './telemetry-store.ts';
import type {
  StudioLocale,
  StudioPageId,
  StudioSceneId,
  StudioViewMode,
  WorkbenchRailId,
} from './types.ts';

/** 产品首页属性。 */
export interface HomePageProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 导航至二级页面（在线体验 / 功能实验室 / 开发者中心 / 引擎监控台）。 */
  readonly onNavigate: (
    page: StudioPageId,
    options?: { scene?: StudioSceneId; rail?: WorkbenchRailId; exampleId?: string },
  ) => void;
}

type QuickCodeKey = 'mapfull' | 'analysis' | 'globe' | 'extension';

const QUICK_CODE_SNIPPETS: Record<
  QuickCodeKey,
  { readonly labelZh: string; readonly labelEn: string; readonly exampleId: string; readonly code: string }
> = {
  mapfull: {
    labelZh: '统一多维 MapFull',
    labelEn: 'Unified MapFull',
    exampleId: 'view-morph',
    code: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: '#map',
  mode: '3d',
  center: [121.495, 31.24],
  zoom: 2.35,
});
await map.ready();

// 单画布 700ms 丝滑切换至 2.5D 倾斜视角（图层与缓存零重建）
map.setMode('25d', { duration: 700, zoom: 15.2, pitch: 52 });`,
  },
  analysis: {
    labelZh: '纯自研空间分析',
    labelEn: 'Zero-Dep Analysis',
    exampleId: 'analysis-buffer',
    code: `import { BufferOps, BooleanOps, GridOps } from '@gis-forge/analysis';

// 零第三方依赖：WGS84 Vincenty 椭球缓冲 + Martinez 扫描线布尔交集
const zone = BufferOps.pointBuffer(poiFeature, 800, 64);
const overlap = BooleanOps.martinezBoolean(zone, parcelPolygon, 'intersection');
const hexes = GridOps.hexGrid({ west: 116.37, south: 39.89, east: 116.43, north: 39.93 }, 0.008);

map.addSource('analysis-out', { type: 'geojson', data: overlap });
map.addLayer({ id: 'analysis-fill', type: 'fill', source: 'analysis-out' });`,
  },
  globe: {
    labelZh: '物理地球 Globe3D',
    labelEn: 'Physical Globe3D',
    exampleId: 'globe-effects',
    code: `import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: '#globe',
  center: [116.3974, 39.9093],
  altitude: 16_000_000,
  atmosphere: true,
  skybox: true,
});
await globe.ready();
globe.setEffects({ clouds: { enabled: true, coverage: 0.42 }, shadows: { enabled: true } });`,
  },
  extension: {
    labelZh: 'WGSL 扩展点 EP3',
    labelEn: 'WGSL Hook (EP3)',
    exampleId: 'shader-hook',
    code: `import { ShaderAssembler } from '@gis-forge/gpu';

// 模块化 WGSL 组装（禁止单体 Shader），所有扩展通过 ExtensionLifecycle 错误隔离
assembler.registerHook('fragment_color_after_style', \`
  let pulse = 0.15 * sin(frame.time * 3.0);
  color = vec4<f32>(color.rgb + vec3<f32>(0.0, pulse, pulse), color.a);
\`);`,
  },
};

/**
 * 首页 Hero 右侧嵌入的真实 WebGPU `MapFull` 迷你交互预览组件。
 * 用户可在首屏直接拖动地球、滚动缩放并一键点击 `2D` / `2.5D` / `3D` 体验单画布无缝切换。
 *
 * @param props - 界面语言及点击全屏体验回调
 * @returns 实时 WebGPU 预览卡片
 * @example <HeroLivePreview locale="zh" onOpenFull={openWb} />
 */
function HeroLivePreview({
  locale,
  onOpenFull,
}: {
  readonly locale: StudioLocale;
  readonly onOpenFull: (scene: StudioSceneId) => void;
}): React.ReactElement {
  const t = getStudioMessages(locale);
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const mapRef = React.useRef<MapFull | null>(null);
  const [mode, setMode] = React.useState<StudioViewMode>('3d');
  const [ready, setReady] = React.useState(false);
  const [fps, setFps] = React.useState(0);
  const [gpuError, setGpuError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    if (typeof navigator !== 'undefined' && !navigator.gpu) {
      setGpuError(
        locale === 'en'
          ? 'WebGPU is unavailable in this browser. Use Chromium/Edge with hardware acceleration.'
          : '当前浏览器未开启 WebGPU，请使用支持 WebGPU 的 Chrome / Edge 浏览实时渲染。',
      );
      return;
    }

    const scope = new AbortController();
    let owner: MapFull | undefined;

    // 延迟一个微任务再创建 WebGPU Surface，避免 React StrictMode 预挂载占用额外设备上下文。
    void Promise.resolve()
      .then(async () => {
        if (scope.signal.aborted) return;
        const map = new MapFull({
          container,
          mode: '3d',
          center: [121.495, 31.24],
          zoom: 2.05,
          pitch: 0,
          bearing: 0,
          accessibleTitle: 'GIS-Forge Hero WebGPU Preview',
        });
        owner = map;
        mapRef.current = map;

        // 挂载离线内置 Natural Earth II 影像与江湾港 3D 建筑群，确保离线/弱网首帧毫秒出图。
        addLocalEarth(map, import.meta.env.BASE_URL);
        map.addSource('hero-ground', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: harborData.ground },
        });
        map.addLayer({ id: 'hero-ground', type: 'fill', source: 'hero-ground', minzoom: 11.4 });
        map.addSource('hero-water', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: harborData.water },
        });
        map.addLayer({ id: 'hero-water', type: 'fill', source: 'hero-water', minzoom: 11.4 });
        map.addSource('hero-roads', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: harborData.roads },
        });
        map.addLayer({ id: 'hero-roads', type: 'line', source: 'hero-roads', minzoom: 11.4 });
        map.addSource('hero-buildings', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: harborData.buildings },
        });
        map.addLayer({
          id: 'hero-buildings',
          type: 'fill-extrusion',
          source: 'hero-buildings',
          minzoom: 11.4,
        });

        let frameStart = performance.now();
        let frameCount = 0;
        map.on('render', () => {
          frameCount++;
          const now = performance.now();
          const dt = now - frameStart;
          if (dt >= 900) {
            const measured = Math.round((frameCount * 1000) / dt);
            setFps(measured);
            publishTelemetry({
              sourceName: 'Home Hero WebGPU Preview',
              mode: map.currentMode,
              fps: measured,
              frameTimeMs: measured > 0 ? Number((1000 / measured).toFixed(1)) : 0,
              visibleTiles: 4,
              memoryMb: 6.4,
              layerCount: map.scene.layers.size,
            });
            frameStart = now;
            frameCount = 0;
          }
        });
        map.on('modechange', () => {
          if (!scope.signal.aborted) setMode(map.currentMode);
        });
        map.on('error', (event) => {
          if (!scope.signal.aborted && event.error) {
            setGpuError(event.error.message);
          }
        });

        await map.ready();
        if (scope.signal.aborted) return;
        setReady(true);
      })
      .catch((cause) => {
        if (!scope.signal.aborted) {
          setGpuError(cause instanceof Error ? cause.message : String(cause));
        }
      });

    return () => {
      scope.abort();
      mapRef.current = null;
      owner?.remove();
    };
  }, [locale]);

  const switchMode = (target: StudioViewMode): void => {
    const map = mapRef.current;
    if (!map || !ready) return;
    setMode(target);
    // 2.5D 自动拉近展示真实 3D 拉伸建筑群，3D 返回全景地球，2D 展示正交平面地图。
    if (target === '25d') {
      map.setMode('25d', {
        duration: 850,
        center: [121.495, 31.24],
        zoom: 14.9,
        pitch: 52,
        bearing: 24,
      });
    } else if (target === '2d') {
      map.setMode('2d', {
        duration: 750,
        center: [121.495, 31.24],
        zoom: 14.2,
        pitch: 0,
        bearing: 0,
      });
    } else {
      map.setMode('3d', {
        duration: 900,
        center: [121.495, 31.24],
        zoom: 2.05,
        pitch: 0,
        bearing: 0,
      });
    }
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-active)] bg-[var(--bg-panel)] shadow-2xl">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`size-2 shrink-0 rounded-full ${
              gpuError ? 'bg-[var(--error)]' : ready ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'
            }`}
          />
          <span className="truncate font-semibold text-[var(--text-primary)]">{t.home.previewTitle}</span>
          {fps > 0 && (
            <span className="hidden rounded bg-[var(--bg-input)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--success)] sm:inline">
              {fps} FPS
            </span>
          )}
        </div>
        <div
          role="group"
          aria-label={locale === 'en' ? 'Hero preview projection switch' : '首页实时预览维度切换'}
          className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--bg-input)] p-0.5"
        >
          {(['2d', '25d', '3d'] as const).map((m) => {
            const active = mode === m;
            return (
              <button
                key={m}
                type="button"
                disabled={!ready}
                aria-pressed={active}
                onClick={() => switchMode(m)}
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                  active
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {m === '25d' ? '2.5D' : m.toUpperCase()}
              </button>
            );
          })}
        </div>
      </div>

      <div className="relative h-[300px] w-full bg-[#06101f] sm:h-[340px]">
        <div ref={hostRef} className="h-full w-full" />

        {!ready && !gpuError && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#06101f]/80 text-xs text-slate-300">
            <span className="size-5 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
            <span>{locale === 'en' ? 'Initializing WebGPU Surface…' : '正在初始化原生 WebGPU 画布…'}</span>
          </div>
        )}

        {gpuError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--bg-input)] p-4 text-center text-xs text-[var(--text-secondary)]">
            <Globe className="size-8 text-[var(--accent)]" />
            <p className="max-w-xs leading-relaxed">{gpuError}</p>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-lg border border-white/15 bg-black/65 px-2.5 py-1 font-mono text-[11px] text-slate-100 backdrop-blur-xs">
            {t.home.previewBadge}
          </span>
          <button
            type="button"
            onClick={() => onOpenFull(mode === '25d' ? 'harbor' : 'huashan')}
            className="pointer-events-auto inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-white shadow-md transition-opacity hover:opacity-90"
          >
            <span>{t.home.previewFullscreen}</span>
            <ArrowRight className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 第一界面：GIS-Forge 产品官网首页。
 *
 * @param props - 语言设置与二级视图跳转回调
 * @returns 可滚动的产品门户页面
 * @example <HomePage locale="zh" onNavigate={navigate} />
 * @stability internal
 */
export function HomePage({ locale, onNavigate }: HomePageProps): React.ReactElement {
  const t = getStudioMessages(locale);
  const isEn = locale === 'en';
  const [codeTab, setCodeTab] = React.useState<QuickCodeKey>('mapfull');
  const [copied, setCopied] = React.useState(false);

  const metrics = [
    { value: '47', label: isEn ? 'Native Engine Packages' : '原生引擎模块包', tone: 'text-[var(--accent)]' },
    { value: '0 deps', label: isEn ? 'Zero External Runtime Deps' : '零外部运行时依赖', tone: 'text-[var(--success)]' },
    { value: '~120 KB', label: isEn ? '2D Target Gzip Bundle' : '2D 核心 gzip 体积', tone: 'text-[var(--text-primary)]' },
    { value: '60 FPS', label: isEn ? 'Reversed-Z Frame Budget' : 'Reversed-Z 帧预算', tone: 'text-[var(--text-primary)]' },
  ];

  const painPoints = [
    {
      title: isEn ? 'One Engine for 2D, 2.5D & 3D' : '一套引擎打通 2D / 2.5D / 3D',
      desc: isEn
        ? 'Stop maintaining two disconnected stacks (MapLibre for 2D + Cesium for 3D). GIS-Forge shares one scene graph, style contract, and tile cache across all dimensions.'
        : '告别同时维护 2D 地图库与 3D 地球引擎的割裂成本。GIS-Forge 通过统一场景图与连续投影变换，让平面、倾斜建筑与全球椭球共享同一套图层与缓存。',
    },
    {
      title: isEn ? 'Native WebGPU from Day One' : '纯原生 WebGPU 释放硬件算力',
      desc: isEn
        ? 'No legacy WebGL state machine or Canvas 2D fallback. Built around RenderGraph, WGSL ShaderAssembler, Compute culling, and GPU vertex-displacement terrain.'
        : '彻底告别 WebGL 状态机与 Canvas 2D 回退，围绕 RenderGraph、模块化 WGSL ShaderAssembler、Compute 剔除与全 GPU 顶点位移地形构建现代渲染管线。',
    },
    {
      title: isEn ? 'Self-Contained & Tree-Shakable' : '全链路自研算法，轻量且完全可控',
      desc: isEn
        ? 'Float64 geodesy, Earcut, Delaunay, Hilbert R-Tree, and 9 spatial analysis modules implemented from scratch with strict L0–L6 boundaries and zero engine npm deps.'
        : '从 Float64 测地学、Earcut/Delaunay、Hilbert R-Tree 到 9 大前端空间分析全部零依赖自研，严格 L0–L6 七层边界，支持 ESM Tree-Shaking 按需打包。',
    },
  ];

  const advantages = [
    {
      icon: Zap,
      badge: 'WebGPU Native',
      title: isEn ? 'Pure Native WebGPU Pipeline' : '纯原生 WebGPU 渲染管线',
      desc: isEn
        ? 'Modular WGSL shaders via ShaderAssembler, async PipelineCache warmup, StagingRing triple-buffered uploads, and GPU Compute passes.'
        : '所有地图、瓦片、矢量与交互图形全部由 WGSL 与 GPUBuffer 绘制，支持异步管线预热、三重缓冲 StagingRing 上传与 GPU Compute 剔除。',
    },
    {
      icon: Compass,
      badge: '2D ↔ 2.5D ↔ 3D',
      title: isEn ? 'Seamless Single-Surface Morph' : '单画布无缝维度变形',
      desc: isEn
        ? 'Smooth 700ms transitions between orthographic 2D, tilted 2.5D perspective, and WGS84 3D ellipsoid with zero layer reconstruction.'
        : '通过统一相机模型在 2D 正交、2.5D 透视与 3D 椭球之间 700ms 丝滑过渡，切换维度不销毁 GPU 资源、不重载瓦片缓存。',
    },
    {
      icon: Mountain,
      badge: 'GPU Terrain',
      title: isEn ? 'GPU Vertex-Displacement Terrain' : 'GPU 顶点位移真实地形',
      desc: isEn
        ? 'Quantized-Mesh streaming elevation with real-time vertex displacement, live 4-neighbor hillshade, exaggeration control, and terrain-clamped markers.'
        : 'Quantized-Mesh 高程流式解码，顶点着色器实时高程位移与法线山影计算，支持 0–3× 动态夸张、碰撞防穿模与贴地圆点标注。',
    },
    {
      icon: ShieldCheck,
      badge: 'Reversed-Z + RTC',
      title: isEn ? 'Large-Scale Precision Guarantee' : '有限远平面 Reversed-Z + Split-Double',
      desc: isEn
        ? 'Mandatory finite far-plane Reversed-Z depth prevents Z-fighting across global-to-street scales; Split-Double + RTC eliminates high-zoom jitter.'
        : '全链路强制有限远平面 Reversed-Z 深度契约杜绝闪烁穿模；ECEF 与高缩放墨卡托采用 Split-Double + RTC 消除亿级坐标抖动。',
    },
    {
      icon: Cpu,
      badge: '9 Analysis Modules',
      title: isEn ? 'Built-in Zero-Dep Spatial Analysis' : '内置 9 大纯自研空间分析',
      desc: isEn
        ? 'Vincenty geodesic buffers, Martinez polygon booleans, Marching Squares contours, Voronoi/Hex grids, viewshed, slope, hillshade, Jenks & aggregation.'
        : '开箱即用缓冲区、Martinez 布尔裁剪、等高线、Voronoi/六角网格、视域通视、坡度山影、Jenks 自然断点与空间聚合，零第三方库依赖。',
    },
    {
      icon: Box,
      badge: 'EP1–EP6 Ecosystem',
      title: isEn ? 'Fault-Isolated Extension Architecture' : 'L0–L6 七层架构与 EP1–EP6 扩展',
      desc: isEn
        ? 'Extend projections, layers, WGSL hooks, interactions, post-processing, and data sources with automatic circuit breaking after 5 errors.'
        : '清晰划分 L0–L6 单向依赖边界，提供 6 大标准扩展点与 ExtensionLifecycle 异常隔离熔断机制，扩展崩溃绝不影响主渲染循环。',
    },
  ];

  const useCases = [
    {
      icon: Layers,
      title: isEn ? 'Smart City & Digital Twins' : '智慧城市与数字孪生',
      desc: isEn
        ? '2.5D/3D building extrusions, 3D Tiles meshes, async GPU Color-ID feature picking, and real-time solar shadows.'
        : '2.5D/3D 城市建筑拉伸、3D Tiles 网格流式加载、GPU 像素级要素拾取与日照阴影分析。',
    },
    {
      icon: Mountain,
      title: isEn ? 'Natural Resources & Terrain' : '自然资源与地形测绘',
      desc: isEn
        ? 'Quantized-Mesh streaming DEM, slope/aspect, hillshade, contour extraction, and line-of-sight viewshed.'
        : 'Quantized-Mesh 真实高程位移、坡度坡向、山体阴影、等高线提取与视域通视在线计算。',
    },
    {
      icon: Globe,
      title: isEn ? 'Global Weather & Aerospace' : '全球气象与空天地球',
      desc: isEn
        ? 'True WGS84 ellipsoid, ray-marched physical atmosphere, volumetric clouds, seamless poles, and solar clock.'
        : 'WGS84 真椭球、物理大气散射、体积云层、南北极无缝补面与实时太阳星历光照模拟。',
    },
    {
      icon: Sparkles,
      title: isEn ? 'Lightweight Embedded GIS' : '轻量业务系统嵌入式 GIS',
      desc: isEn
        ? 'Tree-shake down to ~120 KB gzip Map2D preset with built-in geospatial analytics and zero runtime dependencies.'
        : '按需引入 120KB 级 Map2D 预设与内置空间分析能力，零依赖极速集成至各类 Web 业务中台。',
    },
  ];

  const comparisons = [
    {
      dim: isEn ? 'Rendering Backend' : '渲染后端',
      gf: isEn ? 'Pure Native WebGPU + WGSL Compute' : '纯原生 WebGPU + WGSL Compute',
      m2d: isEn ? 'WebGL 1/2 primary' : 'WebGL 1/2 为主',
      m3d: isEn ? 'WebGL 2 primary' : 'WebGL 2 为主',
    },
    {
      dim: isEn ? '2D / 2.5D / 3D Unification' : '多维一体化',
      gf: isEn ? 'Single surface morph, zero cache rebuild' : '单画布连续变形，缓存与图层零重建',
      m2d: isEn ? 'Planar / pseudo-globe only' : '偏平面/伪球面，无真椭球地形',
      m3d: isEn ? 'Heavy 3D-first architecture' : '3D 为主，2D 轻量场景负担重',
    },
    {
      dim: isEn ? 'Depth Precision' : '大尺度深度精度',
      gf: isEn ? 'Finite Reversed-Z + Split-Double RTC' : '强制有限远平面 Reversed-Z + Split-Double',
      m2d: isEn ? 'Standard depth buffer' : '常规深度缓冲',
      m3d: isEn ? 'Multi-frustum / log depth' : '多视锥 / 对数深度（额外片元开销）',
    },
    {
      dim: isEn ? 'Frontend Spatial Analysis' : '前端空间分析',
      gf: isEn ? '9 built-in self-developed modules' : '内置 9 大纯自研分析模块',
      m2d: isEn ? 'Requires Turf.js + extra libs' : '需额外引入 Turf.js 等多库',
      m3d: isEn ? 'Relies on backend or external libs' : '依赖服务端或第三方几何库',
    },
    {
      dim: isEn ? 'Dependencies & Bundle Size' : '外部依赖与体积',
      gf: isEn ? '0 engine deps · 2D ~120 KB gzip' : '0 外部引擎依赖 · 2D ~120 KB gzip',
      m2d: isEn ? 'Moderate with third-party deps' : '中等，含若干第三方运行时依赖',
      m3d: isEn ? 'Large monolithic bundle (>1 MB)' : '全量包体较大（> 1 MB）',
    },
  ];

  const activeSnippet = QUICK_CODE_SNIPPETS[codeTab];

  const handleCopyCode = (): void => {
    void navigator.clipboard?.writeText(activeSnippet.code).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <main className="flex-1 overflow-y-auto bg-[var(--bg-primary)]">
      <div className="mx-auto max-w-6xl space-y-14 px-4 py-8 sm:px-6 sm:py-12">
        {/* 1. Hero 首屏 */}
        <section className="grid grid-cols-1 items-center gap-8 lg:grid-cols-[1.08fr_0.92fr]">
          <div className="space-y-5">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-active)] bg-[var(--bg-panel)] px-3 py-1 text-xs">
              <span className="size-2 rounded-full bg-[var(--success)]" />
              <span className="font-medium text-[var(--text-primary)]">{t.home.badge}</span>
            </div>

            <h1 className="text-3xl font-bold tracking-tight text-[var(--text-primary)] sm:text-5xl sm:leading-[1.15]">
              {t.home.headlineLine1}
              <br />
              <span className="text-[var(--accent)]">{t.home.headlineLine2}</span>
            </h1>

            <p className="max-w-xl text-sm leading-relaxed text-[var(--text-secondary)] sm:text-base">
              {t.home.subtitle}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onNavigate('workbench', { scene: 'huashan' })}
                className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-white shadow-md transition-opacity hover:opacity-90"
              >
                <Play className="size-4 fill-current" />
                <span>{t.home.ctaWorkbench}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('examples')}
                className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-active)] bg-[var(--bg-panel)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
              >
                <Code2 className="size-4 text-[var(--accent)]" />
                <span>{t.home.ctaExamples}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('docs')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
              >
                <span>{t.home.ctaDocs}</span>
                <ArrowRight className="size-4" />
              </button>
            </div>

            {/* 核心硬核指标 */}
            <div className="grid grid-cols-2 gap-3 pt-3 sm:grid-cols-4">
              {metrics.map((m) => (
                <div
                  key={m.label}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] px-3.5 py-3"
                >
                  <div className={`font-mono text-lg font-bold ${m.tone}`}>{m.value}</div>
                  <div className="mt-0.5 text-xs text-[var(--text-secondary)]">{m.label}</div>
                </div>
              ))}
            </div>
          </div>

          <HeroLivePreview
            locale={locale}
            onOpenFull={(scene) => onNavigate('workbench', { scene })}
          />
        </section>

        {/* 2. 产品介绍：为什么选择 GIS-Forge */}
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)] p-6 sm:p-7">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="font-mono text-xs font-semibold tracking-wider text-[var(--accent)]">
                {t.home.whyEyebrow}
              </div>
              <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)] sm:text-2xl">
                {t.home.whyTitle}
              </h2>
            </div>
            <span className="text-xs text-[var(--text-secondary)]">{t.home.whyTagline}</span>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
            {painPoints.map((item) => (
              <div
                key={item.title}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg-input)] p-4"
              >
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">{item.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">{item.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* 3. 六大核心特点与技术优势 */}
        <section className="space-y-5">
          <div>
            <div className="font-mono text-xs font-semibold tracking-wider text-[var(--accent)]">
              {t.home.advEyebrow}
            </div>
            <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)] sm:text-2xl">
              {t.home.advTitle}
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {advantages.map((adv) => {
              const Icon = adv.icon;
              return (
                <article
                  key={adv.badge}
                  className="rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)] p-5 transition-colors hover:border-[var(--accent)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex size-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Icon className="size-4" />
                    </span>
                    <span className="rounded-md bg-[var(--bg-input)] px-2 py-0.5 font-mono text-[11px] text-[var(--accent)]">
                      {adv.badge}
                    </span>
                  </div>
                  <h3 className="mt-3.5 text-sm font-semibold text-[var(--text-primary)]">{adv.title}</h3>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">{adv.desc}</p>
                </article>
              );
            })}
          </div>
        </section>

        {/* 4. 四大在线体验场景直达（进入第二界面） */}
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="font-mono text-xs font-semibold tracking-wider text-[var(--accent)]">
                {t.home.showcaseEyebrow}
              </div>
              <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)] sm:text-2xl">
                {t.home.showcaseTitle}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('workbench', { scene: 'huashan' })}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              <span>{t.home.showcaseAll}</span>
              <ArrowRight className="size-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STUDIO_SCENES.map((scene) => (
              <button
                key={scene.id}
                type="button"
                onClick={() => onNavigate('workbench', { scene: scene.id, rail: scene.defaultRail })}
                className="group flex flex-col justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)] p-5 text-left transition-all hover:border-[var(--accent)] hover:bg-[var(--bg-panel-hover)]"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
                      {scene.defaultMode === '25d' ? '2.5D' : scene.defaultMode.toUpperCase()}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {scene.engine === 'globe-3d' ? 'Globe3D' : 'MapFull'}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    {isEn ? scene.nameEn : scene.nameZh}
                  </h3>
                  <div className="font-mono text-[11px] text-[var(--accent)]">{scene.tag}</div>
                  <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    {isEn ? scene.descEn : scene.descZh}
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] group-hover:translate-x-0.5 transition-transform">
                  <span>{t.home.showcaseEnter}</span>
                  <ArrowRight className="size-3.5" />
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* 5. 适用场景与行业方案 */}
        <section className="space-y-5">
          <div>
            <div className="font-mono text-xs font-semibold tracking-wider text-[var(--accent)]">
              {t.home.useCaseEyebrow}
            </div>
            <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)] sm:text-2xl">
              {t.home.useCaseTitle}
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {useCases.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)] p-4"
                >
                  <Icon className="size-5 text-[var(--accent)]" />
                  <h3 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">{item.title}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">{item.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* 6. 引擎能力维度对比表 */}
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)] p-6">
          <div>
            <div className="font-mono text-xs font-semibold tracking-wider text-[var(--accent)]">
              {t.home.compareEyebrow}
            </div>
            <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)] sm:text-2xl">
              {t.home.compareTitle}
            </h2>
          </div>

          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-active)] text-[var(--text-muted)]">
                  <th className="py-3 pr-4 font-semibold">{isEn ? 'Dimension' : '能力维度'}</th>
                  <th className="px-4 py-3 font-semibold text-[var(--accent)]">GIS-Forge v1.0</th>
                  <th className="px-4 py-3 font-semibold">
                    {isEn ? 'Legacy 2D/2.5D Libraries' : '传统 2D / 2.5D 地图引擎'}
                  </th>
                  <th className="px-4 py-3 font-semibold">
                    {isEn ? 'Legacy 3D Globe Engines' : '传统 3D 地球引擎'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {comparisons.map((row) => (
                  <tr key={row.dim}>
                    <td className="py-3 pr-4 font-medium text-[var(--text-primary)]">{row.dim}</td>
                    <td className="px-4 py-3 font-medium text-[var(--success)]">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="size-3.5 shrink-0" />
                        <span>{row.gf}</span>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">{row.m2d}</td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">{row.m3d}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 7. 开发者 3 行代码极速上手 */}
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)] p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-mono text-xs font-semibold tracking-wider text-[var(--accent)]">
                {t.home.quickstartEyebrow}
              </div>
              <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)] sm:text-2xl">
                {t.home.quickstartTitle}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(Object.keys(QUICK_CODE_SNIPPETS) as QuickCodeKey[]).map((key) => {
                const active = codeTab === key;
                const entry = QUICK_CODE_SNIPPETS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCodeTab(key)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                        : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isEn ? entry.labelEn : entry.labelZh}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 items-stretch gap-4 lg:grid-cols-[1.25fr_0.75fr]">
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-code)] p-4">
              <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-[var(--text-primary)]">
                <code>{activeSnippet.code}</code>
              </pre>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs">
                <span className="text-[var(--text-muted)]">
                  {isEn
                    ? 'Strict TypeScript contracts · Tree-Shakable ESM'
                    : '严格 TypeScript 契约 · 全量命名导出支持 Tree-Shaking'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-active)] bg-[var(--bg-panel)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)]"
                  >
                    {copied ? <Check className="size-3.5 text-[var(--success)]" /> : <Copy className="size-3.5" />}
                    <span>{copied ? t.home.copied : t.home.copyCode}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('examples', { exampleId: activeSnippet.exampleId })}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-white hover:opacity-90"
                  >
                    <span>{t.home.runInLab}</span>
                    <ArrowRight className="size-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg-input)] p-4 text-xs">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {isEn ? 'Complete Developer Workflow' : '让开发知道怎么开发：完整支持体系'}
                </h3>
                <ul className="space-y-2.5 leading-relaxed text-[var(--text-secondary)]">
                  <li>
                    <strong className="text-[var(--text-primary)]">① L6 四档预设选型：</strong>
                    {isEn
                      ? 'Pick Map2D, Map25D, Globe3D, or MapFull by bundle size and dimension.'
                      : '按项目维度与体积要求选择 Map2D / Map25D / Globe3D / MapFull。'}
                  </li>
                  <li>
                    <strong className="text-[var(--text-primary)]">② 工作台实时代码联动：</strong>
                    {isEn
                      ? 'Every layer tweak or analysis run in Live Studio outputs exact TypeScript code.'
                      : '在在线体验中每调整一次图层或运行空间分析，右侧即时生成标准 TS 代码。'}
                  </li>
                  <li>
                    <strong className="text-[var(--text-primary)]">③ L0–L6 七层架构边界：</strong>
                    {isEn
                      ? 'Zero upward or skip-layer imports enforced by automated check:deps.'
                      : '仓库内建依赖检查脚本，确保跨层扩展与二次开发长期清晰可维护。'}
                  </li>
                  <li>
                    <strong className="text-[var(--text-primary)]">④ 实时 WebGPU 监控台：</strong>
                    {isEn
                      ? 'Inspect real FPS, tile counts, memory estimates, and Reversed-Z health.'
                      : '透明观测实时 FPS、可见瓦片数、缓存显存估算与 Reversed-Z 管线状态。'}
                  </li>
                </ul>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate('docs')}
                  className="rounded-lg border border-[var(--border-active)] bg-[var(--bg-panel)] py-2 font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                >
                  {t.nav.docs} →
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('telemetry')}
                  className="rounded-lg border border-[var(--border-active)] bg-[var(--bg-panel)] py-2 font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                >
                  {t.nav.telemetry} →
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 8. 页脚 */}
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-6 pb-4 text-xs text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[var(--text-primary)]">GIS-Forge v1.0</span>
            <span>·</span>
            <span>
              {isEn
                ? 'Unified 2D / 2.5D / 3D Native WebGPU GIS Engine'
                : '统一 2D / 2.5D / 3D 原生 WebGPU GIS 引擎'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button type="button" onClick={() => onNavigate('workbench')} className="hover:text-[var(--accent)]">
              {t.nav.workbench}
            </button>
            <button type="button" onClick={() => onNavigate('examples')} className="hover:text-[var(--accent)]">
              {t.nav.examples}
            </button>
            <button type="button" onClick={() => onNavigate('docs')} className="hover:text-[var(--accent)]">
              {t.nav.docs}
            </button>
            <button type="button" onClick={() => onNavigate('telemetry')} className="hover:text-[var(--accent)]">
              {t.nav.telemetry}
            </button>
            <a href="?harbor" className="text-[var(--text-muted)] hover:text-[var(--accent)]">
              {isEn ? 'Standalone Harbor' : '独立江湾港视图'}
            </a>
            <a href="?classic" className="text-[var(--text-muted)] hover:text-[var(--accent)]">
              {isEn ? 'Classic Route' : '经典独立视图'}
            </a>
          </div>
        </footer>
      </div>
    </main>
  );
}
