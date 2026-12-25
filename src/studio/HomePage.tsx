/**
 * @file 第一界面：GIS-Forge 产品官网首页（Home Portal）。
 * 遵循测绘仪器与编辑排版美学（frontend-design + web-design-guidelines）：
 * - Hero 首屏采用全幅真实原生 WebGPU `MapFull` 实时画布作为核心视觉舞台，支持直接拖拽旋转与 3D/2.5D/2D 无缝变形；
 * - 首屏之下采用克制的细线分隔、非对称编辑双栏与定制测绘图形板，完整呈现架构动机、核心技术能力、四大在线场景、行业方案、对比矩阵与开发代码。
 */

import * as React from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Box,
  Check,
  Code2,
  Compass,
  Copy,
  Cpu,
  Globe,
  Layers,
  Mountain,
  ShieldCheck,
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
  {
    readonly labelZh: string;
    readonly labelEn: string;
    readonly exampleId: string;
    readonly code: string;
  }
> = {
  mapfull: {
    labelZh: '多维 MapFull',
    labelEn: 'MapFull Morph',
    exampleId: 'view-morph',
    code: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: '#map',
  mode: '3d',
  center: [121.495, 31.24],
  zoom: 2.35,
});
await map.ready();

// 单画布 700ms 丝滑变形至 2.5D 倾斜视角，图层与瓦片缓存零重建
map.setMode('25d', { duration: 700, zoom: 15.2, pitch: 52 });`,
  },
  analysis: {
    labelZh: '自研空间分析',
    labelEn: 'Spatial Analysis',
    exampleId: 'analysis-buffer',
    code: `import { BufferOps, BooleanOps, GridOps } from '@gis-forge/analysis';

// 零外部依赖：WGS84 Vincenty 缓冲 + Martinez 多边形布尔交集
const zone = BufferOps.pointBuffer(poiFeature, 800, 64);
const overlap = BooleanOps.martinezBoolean(zone, parcelPolygon, 'intersection');
const hexes = GridOps.hexGrid({ west: 116.37, south: 39.89, east: 116.43, north: 39.93 }, 0.008);

map.addSource('analysis-out', { type: 'geojson', data: overlap });
map.addLayer({ id: 'analysis-fill', type: 'fill', source: 'analysis-out' });`,
  },
  globe: {
    labelZh: '物理地球 Globe3D',
    labelEn: 'Globe3D',
    exampleId: 'globe-atmosphere',
    code: `import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: '#globe',
  center: [116.3974, 39.9093],
  altitude: 16_000_000,
  atmosphere: true,
  skybox: true,
  imagery: { url: '/NaturalEarthII/{z}/{x}/{y}.jpg', scheme: 'geographic', tmsFlipY: true, maximumLevel: 2 },
});
await globe.ready();
globe.setEffects({ clouds: { enabled: true, coverage: 0.35 }, shadows: { enabled: true } });`,
  },
  extension: {
    labelZh: 'WGSL 扩展点',
    labelEn: 'WGSL Hook',
    exampleId: 'view-morph',
    code: `import { ShaderAssembler } from '@gis-forge/gpu';

// 模块化 WGSL 注入，所有扩展回调经 ExtensionLifecycle 自动熔断隔离
assembler.registerHook('fragment_color_after_style', \`
  let pulse = 0.14 * sin(frame.time * 3.0);
  color = vec4<f32>(color.rgb + vec3<f32>(0.0, pulse, pulse * 0.8), color.a);
\`);`,
  },
};

/**
 * 判断点击是否携带修饰键（Cmd/Ctrl/Shift/Alt 或非主按键），以便保留浏览器新开标签行为。
 *
 * @param event - 链接点击事件
 * @returns 是否放行浏览器原生导航
 */
function isModifiedClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

/**
 * 为四大在线场景渲染专属测绘线描示意图（装饰性 SVG，对辅助技术隐藏）。
 *
 * @param props - 场景 ID
 * @returns 极简测绘图形板
 */
function SceneCartographicPlate({ sceneId }: { readonly sceneId: StudioSceneId }): React.ReactElement {
  if (sceneId === 'huashan') {
    // 等高线山脊地形示意图
    return (
      <svg
        viewBox="0 0 240 88"
        className="h-20 w-full text-[var(--accent)]"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M8 74 C44 62, 66 28, 108 32 C142 36, 166 14, 204 30 C218 36, 228 50, 236 62"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeOpacity="0.85"
        />
        <path
          d="M14 78 C54 68, 76 42, 112 46 C144 50, 170 28, 204 42 C216 48, 224 58, 232 68"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeOpacity="0.48"
        />
        <path
          d="M24 82 C62 74, 86 56, 118 58 C148 60, 174 44, 204 54 C214 58, 222 66, 228 74"
          stroke="currentColor"
          strokeWidth="1"
          strokeOpacity="0.26"
        />
        <circle cx="172" cy="24" r="3" fill="currentColor" />
        <line x1="172" y1="27" x2="172" y2="78" stroke="currentColor" strokeDasharray="2 3" strokeOpacity="0.4" />
      </svg>
    );
  }
  if (sceneId === 'harbor') {
    // 轴测城市建筑群与斜拉桥线描
    return (
      <svg
        viewBox="0 0 240 88"
        className="h-20 w-full text-[var(--accent)]"
        fill="none"
        aria-hidden="true"
      >
        <path d="M10 72 L230 72" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1" />
        <rect x="28" y="42" width="18" height="30" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.2" />
        <rect x="52" y="28" width="20" height="44" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.2" />
        <rect x="78" y="14" width="24" height="58" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.4" />
        <rect x="108" y="34" width="18" height="38" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.2" />
        <path d="M140 72 L168 24 L196 72" stroke="currentColor" strokeWidth="1.3" strokeOpacity="0.85" />
        <path d="M168 24 L152 72 M168 24 L184 72 M168 24 L216 72" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.38" />
      </svg>
    );
  }
  if (sceneId === 'globe') {
    // WGS84 椭球经纬格网与大气弧光
    return (
      <svg
        viewBox="0 0 240 88"
        className="h-20 w-full text-[var(--accent)]"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="120" cy="44" r="32" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.85" />
        <circle cx="120" cy="44" r="37" stroke="currentColor" strokeWidth="0.9" strokeDasharray="3 4" strokeOpacity="0.32" />
        <ellipse cx="120" cy="44" rx="14" ry="32" stroke="currentColor" strokeWidth="1" strokeOpacity="0.48" />
        <ellipse cx="120" cy="44" rx="32" ry="12" stroke="currentColor" strokeWidth="1" strokeOpacity="0.42" />
        <line x1="88" y1="44" x2="152" y2="44" stroke="currentColor" strokeWidth="1" strokeOpacity="0.35" />
      </svg>
    );
  }
  // 空间分析：同心缓冲与 Voronoi 划分
  return (
    <svg
      viewBox="0 0 240 88"
      className="h-20 w-full text-[var(--accent)]"
      fill="none"
      aria-hidden="true"
    >
      <polygon points="48,22 102,14 128,46 92,74 42,60" stroke="currentColor" strokeWidth="1.1" strokeOpacity="0.42" />
      <polygon points="102,14 176,18 196,58 128,46" stroke="currentColor" strokeWidth="1.1" strokeOpacity="0.58" />
      <polygon points="128,46 196,58 158,78 92,74" stroke="currentColor" strokeWidth="1.1" strokeOpacity="0.38" />
      <circle cx="128" cy="46" r="16" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="128" cy="46" r="28" stroke="currentColor" strokeDasharray="3 3" strokeWidth="1" strokeOpacity="0.5" />
      <circle cx="128" cy="46" r="3" fill="currentColor" />
    </svg>
  );
}

/**
 * 全幅原生 WebGPU Hero 舞台：完整铺展 `MapFull` 画布，左侧叠排编辑级主标题与操作按钮，
 * 底部悬浮 3D / 2.5D / 2D 无缝投影切换条，画布主体区域可直接鼠标拖拽与滚轮缩放。
 *
 * @param props - 语言设置与跳转回调
 * @returns 首屏全幅交互式 Hero 区块
 */
function FullBleedWebGPUHero({
  locale,
  onNavigate,
}: HomePageProps): React.ReactElement {
  const t = getStudioMessages(locale);
  const isEn = locale === 'en';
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
        isEn
          ? 'WebGPU is unavailable in this browser. Enable hardware acceleration in Chromium or Edge to inspect the live viewport.'
          : '当前浏览器未开启 WebGPU，请使用支持 WebGPU 的 Chrome 或 Edge 浏览器查看实时渲染。',
      );
      return;
    }

    const scope = new AbortController();
    let owner: MapFull | undefined;

    // 延迟一个微任务再创建 WebGPU Surface，避免 StrictMode 预挂载阶段占用额外设备上下文
    void Promise.resolve()
      .then(async () => {
        if (scope.signal.aborted) return;
        const map = new MapFull({
          container,
          mode: '3d',
          // 经度略偏西，让旋转中的地球重心自然落在视口中右侧，与左侧大标题形成视觉平衡
          center: [88, 28],
          zoom: 2.15,
          pitch: 0,
          bearing: 0,
          accessibleTitle: 'GIS-Forge Live Native WebGPU Viewport',
        });
        owner = map;
        mapRef.current = map;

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
              sourceName: 'Home Hero WebGPU Stage',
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
  }, [isEn]);

  const switchMode = (target: StudioViewMode): void => {
    const map = mapRef.current;
    if (!map || !ready) return;
    setMode(target);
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
        center: [88, 28],
        zoom: 2.15,
        pitch: 0,
        bearing: 0,
      });
    }
  };

  const modeChoices: ReadonlyArray<{
    readonly id: StudioViewMode;
    readonly labelZh: string;
    readonly labelEn: string;
  }> = [
    { id: '3d', labelZh: '3D 真地球', labelEn: '3D Globe' },
    { id: '25d', labelZh: '2.5D 建筑群', labelEn: '2.5D Extrusion' },
    { id: '2d', labelZh: '2D 正交平面', labelEn: '2D Ortho' },
  ];

  const handleAnchor = (
    event: React.MouseEvent<HTMLAnchorElement>,
    page: StudioPageId,
    opts?: { scene?: StudioSceneId; rail?: WorkbenchRailId },
  ): void => {
    if (isModifiedClick(event)) return;
    event.preventDefault();
    onNavigate(page, opts);
  };

  return (
    <section
      aria-label={isEn ? 'GIS-Forge Live Hero Stage' : 'GIS-Forge 实时首屏舞台'}
      className="relative flex min-h-[560px] h-[calc(100dvh-52px)] max-h-[820px] w-full flex-col justify-between overflow-hidden bg-[#06090f] text-slate-50"
    >
      {/* 底层全幅原生 WebGPU 真实画布（完整响应拖拽旋转与滚轮缩放） */}
      <div
        ref={hostRef}
        className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing"
      />

      {/* 左侧定向阅读渐变遮罩（仅增强文字可读性，pointer-events-none 放行画布拖拽） */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#06090f]/92 via-[#06090f]/60 to-[#06090f]/10 lg:via-[#06090f]/45 lg:to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[#06090f]/95 via-[#06090f]/55 to-transparent"
      />

      {/* WebGPU 初始化过渡或无 GPU 提示 */}
      {!ready && !gpuError && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute right-6 top-6 z-10 inline-flex items-center gap-2 rounded-md border border-white/15 bg-[#070b12]/80 px-3 py-1.5 font-mono text-xs text-slate-200 backdrop-blur-sm"
        >
          <span
            aria-hidden="true"
            className="size-2 animate-pulse rounded-full bg-[#2dd4bf]"
          />
          <span>{isEn ? 'Initializing WebGPU…' : '正在初始化 WebGPU 画布…'}</span>
        </div>
      )}

      {gpuError && (
        <div className="pointer-events-none absolute inset-x-6 top-6 z-10 flex justify-end">
          <div className="pointer-events-auto flex max-w-sm items-start gap-2.5 rounded-lg border border-amber-400/35 bg-[#0a0f18]/90 px-3.5 py-2.5 text-xs text-slate-200 backdrop-blur-md">
            <Globe aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-400" />
            <p className="leading-relaxed">{gpuError}</p>
          </div>
        </div>
      )}

      {/* 中部前景：克制的编辑级左对齐主标题与行动入口 */}
      <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-6xl flex-1 items-center px-5 py-10 sm:px-8">
        <div className="max-w-[36rem] space-y-6">
          <h1 className="font-display text-[34px] font-semibold leading-[1.1] tracking-[-0.025em] text-white sm:text-[48px] lg:text-[54px]">
            {t.home.headlineLine1}
            <br />
            {t.home.headlineLine2}
          </h1>

          <p className="max-w-[50ch] text-[15px] leading-[1.7] text-slate-300 sm:text-[16px]">
            {t.home.subtitle}
          </p>

          <div className="pointer-events-auto flex flex-wrap items-center gap-3 pt-1">
            <a
              href="#workbench?scene=huashan"
              onClick={(ev) => handleAnchor(ev, 'workbench', { scene: 'huashan' })}
              className="inline-flex h-11 items-center gap-2 rounded-md bg-[#2dd4bf] px-5 text-[14px] font-semibold text-[#04211e] transition-opacity hover:opacity-92"
            >
              <span>{t.home.ctaWorkbench}</span>
              <ArrowRight aria-hidden="true" className="size-4" />
            </a>
            <a
              href="#examples"
              onClick={(ev) => handleAnchor(ev, 'examples')}
              className="inline-flex h-11 items-center gap-2 rounded-md border border-white/22 bg-[#0b1019]/70 px-4 text-[14px] font-medium text-white backdrop-blur-sm transition-colors hover:border-white/40 hover:bg-[#141d2b]/85"
            >
              <span>{t.home.ctaExamples}</span>
            </a>
            <a
              href="#docs"
              onClick={(ev) => handleAnchor(ev, 'docs')}
              className="inline-flex h-11 items-center px-2.5 text-[14px] font-medium text-slate-300 underline-offset-4 transition-colors hover:text-white hover:underline"
            >
              {t.home.ctaDocs}
            </a>
          </div>
        </div>
      </div>

      {/* 底部沉浸式维度控制台：直接操纵全幅 WebGPU 视口在 3D / 2.5D / 2D 间变形 */}
      <div className="pointer-events-none relative z-10 border-t border-white/10 bg-[#06090f]/75 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-8">
          <div className="flex items-center gap-3 text-xs text-slate-300">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${
                gpuError ? 'bg-rose-400' : ready ? 'bg-[#2dd4bf]' : 'bg-amber-400'
              }`}
            />
            <span>{t.home.previewBadge}</span>
            {fps > 0 && (
              <span
                translate="no"
                className="hidden rounded border border-white/12 bg-white/5 px-2 py-0.5 font-mono text-[11px] text-[#2dd4bf] tabular-nums sm:inline"
              >
                {fps}&nbsp;FPS
              </span>
            )}
          </div>

          <div className="pointer-events-auto flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label={isEn ? 'Switch Hero projection' : '切换首屏地图投影维度'}
              className="inline-flex items-center rounded-md border border-white/15 bg-[#0b111b]/90 p-0.5"
            >
              {modeChoices.map((choice) => {
                const active = mode === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    disabled={!ready}
                    aria-pressed={active}
                    onClick={() => switchMode(choice.id)}
                    className={`rounded px-3 py-1 text-xs font-medium transition-colors disabled:opacity-45 ${
                      active
                        ? 'bg-[#2dd4bf] font-semibold text-[#04211e]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {isEn ? choice.labelEn : choice.labelZh}
                  </button>
                );
              })}
            </div>

            <a
              href={mode === '25d' ? '#workbench?scene=harbor' : '#workbench?scene=huashan'}
              onClick={(ev) =>
                handleAnchor(ev, 'workbench', { scene: mode === '25d' ? 'harbor' : 'huashan' })
              }
              className="hidden items-center gap-1 rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-[#2dd4bf]/60 hover:text-white sm:inline-flex"
            >
              <span>{t.home.previewFullscreen}</span>
              <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </a>
          </div>
        </div>
      </div>
    </section>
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
    { value: '47', label: isEn ? 'Engine Workspace Packages' : '原生引擎模块包' },
    { value: '0', label: isEn ? 'External Runtime Engine Deps' : '外部运行时引擎依赖' },
    { value: '~120\u00A0KB', label: isEn ? '2D Target Gzip Bundle' : '2D 目标 gzip 包体积' },
    { value: '60\u00A0FPS', label: isEn ? 'Reversed-Z Frame Budget' : '有限 Reversed-Z 帧预算' },
  ];

  const capabilities = [
    {
      icon: Zap,
      title: isEn ? 'Pure Native WebGPU & WGSL' : '原生 WebGPU 与模块化 WGSL',
      desc: isEn
        ? 'Every tile, mesh, label, and overlay renders via GPUBuffer and ShaderAssembler with async pipeline warmup and triple-buffered StagingRing uploads.'
        : '所有瓦片、建筑网格、标注与交互辅助图形均由 GPUBuffer 与 ShaderAssembler 模块化装配绘制，无 WebGL 或 Canvas 2D 回退。',
    },
    {
      icon: Compass,
      title: isEn ? 'Continuous 2D, 2.5D & 3D Morph' : '单画布连续维度变形',
      desc: isEn
        ? 'Interpolate seamlessly between orthographic 2D, tilted perspective 2.5D, and a true WGS84 ellipsoid without recreating layers or dropping tile caches.'
        : '在同一相机与场景图内完成正交 2D、倾斜 2.5D 与 WGS84 椭球 3D 的丝滑过渡，切换维度无需销毁 GPU 资源或重载图层。',
    },
    {
      icon: Mountain,
      title: isEn ? 'GPU Vertex-Displacement Terrain' : 'GPU 顶点位移真实地形',
      desc: isEn
        ? 'Stream Quantized-Mesh elevation into vertex shaders for real-time height displacement, four-neighbor hillshade, dynamic exaggeration, and ground-clamped markers.'
        : 'Quantized-Mesh 高程流式解码并在顶点着色器实时位移与计算法线山影，支持 0–3× 动态夸张倍数与精准贴地标注。',
    },
    {
      icon: ShieldCheck,
      title: isEn ? 'Finite Reversed-Z & Split-Double RTC' : '有限远平面 Reversed-Z 与双精度坐标',
      desc: isEn
        ? 'Mandatory finite far-plane Reversed-Z prevents Z-fighting across planetary scales while Split-Double and relative-to-center coordinates eliminate street-level jitter.'
        : '全管线强制有限远平面 Reversed-Z 深度策略杜绝远景闪烁，结合 Split-Double 与相对中心坐标消除高倍率缩放抖动。',
    },
    {
      icon: Cpu,
      title: isEn ? 'Nine Self-Developed Spatial Analyses' : '内置九类纯自研空间分析',
      desc: isEn
        ? 'Run Vincenty geodesic buffers, Martinez polygon booleans, contours, Voronoi/hex grids, viewshed, Horn slope, Jenks breaks, and aggregation directly in the browser.'
        : '零第三方库内置测地线缓冲、Martinez 布尔裁剪、等高线、Voronoi 与六角网格、视域通视、坡度、Jenks 断点与空间聚合。',
    },
    {
      icon: Box,
      title: isEn ? 'Strict L0–L6 Layers & EP1–EP6 Isolation' : '严格 L0–L6 分层与扩展故障隔离',
      desc: isEn
        ? 'Automated dependency checks enforce unidirectional L0–L6 boundaries, while ExtensionLifecycle isolates extension faults with a five-error circuit breaker.'
        : '依赖脚本强约束单向 L0–L6 分层边界，六大扩展点回调均受异常隔离保护，单个扩展故障绝不拖垮主帧循环。',
    },
  ];

  const useCases = [
    {
      title: isEn ? 'Urban Digital Twins' : '智慧城市与建筑孪生',
      desc: isEn
        ? 'Tilted 2.5D building extrusions, 3D bridge meshes, asynchronous GPU Color-ID feature picking, and solar shadow simulation.'
        : '倾斜城市建筑拉伸、立体桥梁网格、异步 GPU Color-ID 像素级要素拾取与日照阴影分析。',
    },
    {
      title: isEn ? 'Terrain & Natural Resources' : '地形测绘与自然资源',
      desc: isEn
        ? 'Streaming Quantized-Mesh DEM, live exaggeration control, Horn slope risk cells, contour extraction, and 360° viewshed.'
        : 'Quantized-Mesh 真实高程位移、坡度风险识别、等高线提取与 360° 地形通视视域计算。',
    },
    {
      title: isEn ? 'Planetary & Weather Visualization' : '全球气象与空天地球',
      desc: isEn
        ? 'True WGS84 ellipsoid with ray-marched physical atmosphere, volumetric cloud coverage, seamless polar caps, and solar clock.'
        : 'WGS84 椭球体结合物理大气散射、体积云覆盖、无缝极区覆盖与星历太阳光照模拟。',
    },
    {
      title: isEn ? 'Embedded Web GIS Applications' : '轻量业务系统嵌入式地图',
      desc: isEn
        ? 'Tree-shake down to the ~120 KB gzip Map2D preset with zero runtime engine dependencies and MapLibre-compatible style specs.'
        : '按需裁切至 ~120 KB gzip 级 Map2D 预设，零外部运行时依赖并兼容 MapLibre 样式规范。',
    },
  ];

  const comparisons = [
    {
      dim: isEn ? 'Rendering Pipeline' : '底层渲染管线',
      gf: isEn ? 'Native WebGPU + WGSL Compute' : '纯原生 WebGPU 与 WGSL Compute',
      m2d: isEn ? 'WebGL 1 / 2' : 'WebGL 1 / 2',
      m3d: isEn ? 'WebGL 2' : 'WebGL 2',
    },
    {
      dim: isEn ? '2D / 2.5D / 3D Continuity' : '多维度统一性',
      gf: isEn ? 'Single surface morph, shared cache' : '单画布无缝变形，图层与缓存共享',
      m2d: isEn ? 'Planar or pseudo-globe only' : '偏平面或伪球面，缺少真椭球地形',
      m3d: isEn ? '3D-first, heavy for 2D apps' : '重 3D 架构，轻量 2D 业务负担较高',
    },
    {
      dim: isEn ? 'Large-Scale Depth Accuracy' : '大尺度深度精度',
      gf: isEn ? 'Finite Reversed-Z + Split-Double RTC' : '有限远平面 Reversed-Z + Split-Double',
      m2d: isEn ? 'Standard 24-bit depth' : '标准 24 位深度缓冲',
      m3d: isEn ? 'Multi-frustum or log depth' : '多视锥或对数深度（额外片元开销）',
    },
    {
      dim: isEn ? 'Client-Side Spatial Analysis' : '浏览器端空间分析',
      gf: isEn ? '9 built-in zero-dep modules' : '内置 9 类纯自研分析模块',
      m2d: isEn ? 'Requires Turf.js and add-ons' : '需外部组合 Turf.js 等多套依赖',
      m3d: isEn ? 'External geometry libraries' : '依赖服务端或第三方几何库',
    },
    {
      dim: isEn ? 'Runtime Dependencies' : '引擎外部依赖与体积',
      gf: isEn ? '0 engine deps (~120 KB 2D gzip)' : '0 外部依赖（2D 目标 ~120 KB gzip）',
      m2d: isEn ? 'Moderate third-party tree' : '含若干第三方运行时包',
      m3d: isEn ? 'Large monolithic bundle (>1 MB)' : '全量构建体积较大（>1 MB）',
    },
  ];

  const presets = [
    { name: 'Map2D', size: '~120\u00A0KB', note: isEn ? 'Orthographic 2D planar maps' : '正交二维平面与轻量专题制图' },
    { name: 'Map25D', size: '~155\u00A0KB', note: isEn ? 'Tilted 3D buildings & GPU picking' : '倾斜透视建筑拉伸与 GPU 拾取' },
    { name: 'Globe3D', size: '~195\u00A0KB', note: isEn ? 'WGS84 ellipsoid, atmosphere & clouds' : '真三维椭球、物理大气与体积云' },
    { name: 'MapFull', size: '~350\u00A0KB', note: isEn ? 'Unified 2D/2.5D/3D morph & terrain' : '全维度单画布融合与 GPU 地形' },
  ];

  const activeSnippet = QUICK_CODE_SNIPPETS[codeTab];

  const handleCopyCode = (): void => {
    void navigator.clipboard?.writeText(activeSnippet.code).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const handleLink = (
    event: React.MouseEvent<HTMLAnchorElement>,
    page: StudioPageId,
    options?: { scene?: StudioSceneId; rail?: WorkbenchRailId; exampleId?: string },
  ): void => {
    if (isModifiedClick(event)) return;
    event.preventDefault();
    onNavigate(page, options);
  };

  return (
    <main className="flex-1 overflow-y-auto bg-[var(--bg-primary)] text-[var(--text-primary)]">
      {/* 1. 首屏：全幅实时 WebGPU 地球与交互维度控制台 */}
      <FullBleedWebGPUHero locale={locale} onNavigate={onNavigate} />

      {/* 2. 紧贴首屏的精密工程指标带（细线分栏，非悬浮卡片） */}
      <section
        aria-label={isEn ? 'Key Engine Metrics' : '核心引擎指标'}
        className="border-b border-[var(--border)] bg-[var(--bg-toolbar)]"
      >
        <div className="mx-auto grid max-w-6xl grid-cols-2 divide-y divide-[var(--border)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          {metrics.map((m) => (
            <div key={m.label} className="px-5 py-6 sm:px-7">
              <div
                translate="no"
                className="font-display text-2xl font-semibold tracking-tight text-[var(--text-primary)] tabular-nums sm:text-[28px]"
              >
                {m.value}
              </div>
              <div className="mt-1 text-xs text-[var(--text-secondary)]">{m.label}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="mx-auto max-w-6xl space-y-24 px-5 py-16 sm:px-8 sm:py-24">
        {/* 3. 非对称编辑双栏：架构动机 + 六大核心能力矩阵 */}
        <section className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="space-y-4 lg:col-span-4">
            <p className="text-xs font-semibold text-[var(--accent)]">{t.home.whyEyebrow}</p>
            <h2 className="font-display text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">
              {t.home.whyTitle}
            </h2>
            <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
              {t.home.whyTagline}
            </p>
            <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
              {isEn
                ? 'Teams no longer split engineering effort between a 2D map library and a separate 3D globe engine. GIS-Forge compiles one scene graph and style layer onto native WebGPU.'
                : '团队不必再同时维护平面地图库与三维地球两套割裂架构。从底层的测地学数学、空间索引到着色器组装，全部在一个原生 WebGPU 工程中协同工作。'}
            </p>
          </div>

          <div className="grid grid-cols-1 border-t border-[var(--border)] sm:grid-cols-2 lg:col-span-8">
            {capabilities.map((cap, index) => {
              const Icon = cap.icon;
              return (
                <article
                  key={cap.title}
                  className={`border-b border-[var(--border)] py-6 ${
                    index % 2 === 0 ? 'sm:pr-7 sm:border-r' : 'sm:pl-7'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />
                    <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                      {cap.title}
                    </h3>
                  </div>
                  <p className="mt-2.5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                    {cap.desc}
                  </p>
                </article>
              );
            })}
          </div>
        </section>

        {/* 4. 四大在线体验实景板（定制测绘线描图形 + 直达第二屏工作台） */}
        <section className="space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-5">
            <div className="max-w-2xl space-y-2">
              <p className="text-xs font-semibold text-[var(--accent)]">{t.home.showcaseEyebrow}</p>
              <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                {t.home.showcaseTitle}
              </h2>
            </div>
            <a
              href="#workbench?scene=huashan"
              onClick={(ev) => handleLink(ev, 'workbench', { scene: 'huashan' })}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--accent)] underline-offset-4 hover:underline"
            >
              <span>{t.home.showcaseAll}</span>
              <ArrowRight aria-hidden="true" className="size-4" />
            </a>
          </div>

          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--border)] md:grid-cols-2">
            {STUDIO_SCENES.map((scene) => {
              const href = `#workbench?scene=${scene.id}&rail=${scene.defaultRail}`;
              return (
                <a
                  key={scene.id}
                  href={href}
                  onClick={(ev) =>
                    handleLink(ev, 'workbench', { scene: scene.id, rail: scene.defaultRail })
                  }
                  className="group flex flex-col justify-between gap-5 bg-[var(--bg-panel)] p-6 transition-colors hover:bg-[var(--bg-panel-hover)]"
                >
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <span
                        translate="no"
                        className="font-mono text-xs text-[var(--text-muted)]"
                      >
                        {scene.engine === 'globe-3d' ? 'Globe3D' : 'MapFull'} /{' '}
                        {scene.defaultMode === '25d' ? '2.5D' : scene.defaultMode.toUpperCase()}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)]">
                        <span>{t.home.showcaseEnter}</span>
                        <ArrowUpRight
                          aria-hidden="true"
                          className="size-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
                        />
                      </span>
                    </div>

                    <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-4 py-3">
                      <SceneCartographicPlate sceneId={scene.id} />
                    </div>

                    <div>
                      <h3 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                        {isEn ? scene.nameEn : scene.nameZh}
                      </h3>
                      <p className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                        {isEn ? scene.descEn : scene.descZh}
                      </p>
                    </div>
                  </div>

                  <div className="font-mono text-[11.5px] text-[var(--text-muted)]">
                    {scene.tag}
                  </div>
                </a>
              );
            })}
          </div>
        </section>

        {/* 5. 典型行业与适用场景（无盒化四列精密排版） */}
        <section className="space-y-8">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-semibold text-[var(--accent)]">{t.home.useCaseEyebrow}</p>
            <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
              {t.home.useCaseTitle}
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {useCases.map((item) => (
              <div key={item.title} className="border-t border-[var(--border-active)] pt-5">
                <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">{item.title}</h3>
                <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                  {item.desc}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* 6. 引擎技术对照矩阵（平铺专业规格表） */}
        <section className="space-y-6">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-semibold text-[var(--accent)]">{t.home.compareEyebrow}</p>
            <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
              {t.home.compareTitle}
            </h2>
          </div>

          <div className="overflow-x-auto border-y border-[var(--border)]">
            <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-[var(--border-active)] text-xs text-[var(--text-muted)]">
                  <th className="py-3.5 pr-4 font-medium">
                    {isEn ? 'Capability' : '技术维度'}
                  </th>
                  <th
                    translate="no"
                    className="bg-[var(--accent-soft)]/50 px-4 py-3.5 font-semibold text-[var(--accent)]"
                  >
                    GIS-Forge 1.0
                  </th>
                  <th className="px-4 py-3.5 font-medium">
                    {isEn ? 'WebGL 2D / 2.5D Libraries' : '传统 WebGL 2D / 2.5D 地图库'}
                  </th>
                  <th className="px-4 py-3.5 font-medium">
                    {isEn ? 'WebGL 3D Globe Engines' : '传统 WebGL 3D 地球引擎'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {comparisons.map((row) => (
                  <tr key={row.dim}>
                    <td className="py-3.5 pr-4 font-medium text-[var(--text-primary)]">{row.dim}</td>
                    <td className="bg-[var(--accent-soft)]/30 px-4 py-3.5 font-medium text-[var(--text-primary)]">
                      <span className="inline-flex items-center gap-2">
                        <Check aria-hidden="true" className="size-3.5 shrink-0 text-[var(--accent)]" />
                        <span>{row.gf}</span>
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[var(--text-secondary)]">{row.m2d}</td>
                    <td className="px-4 py-3.5 text-[var(--text-secondary)]">{row.m3d}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 7. 开发者极速上手与 L6 预设包阶梯 */}
        <section className="space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl space-y-2">
              <p className="text-xs font-semibold text-[var(--accent)]">{t.home.quickstartEyebrow}</p>
              <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                {t.home.quickstartTitle}
              </h2>
            </div>
            <div
              role="tablist"
              aria-label={isEn ? 'Code examples' : '开发代码示例'}
              className="flex flex-wrap items-center gap-1 border-b border-[var(--border)]"
            >
              {(Object.keys(QUICK_CODE_SNIPPETS) as QuickCodeKey[]).map((key) => {
                const active = codeTab === key;
                const entry = QUICK_CODE_SNIPPETS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setCodeTab(key)}
                    className={`relative px-3 py-2 text-xs font-medium transition-colors ${
                      active
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isEn ? entry.labelEn : entry.labelZh}
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-1 bottom-0 h-[2px] bg-[var(--accent)]"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12">
            {/* 代码控制台（深浅主题均保持深底高对比代码区） */}
            <div className="flex flex-col justify-between overflow-hidden rounded-xl border border-[var(--border-active)] bg-[var(--bg-code)] text-slate-100 lg:col-span-7">
              <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5 text-xs">
                <span className="inline-flex items-center gap-2 font-mono text-slate-300">
                  <Code2 aria-hidden="true" className="size-3.5 text-[#2dd4bf]" />
                  <span translate="no">TypeScript · ESM</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="inline-flex items-center gap-1.5 rounded border border-white/15 bg-white/5 px-2.5 py-1 text-xs text-slate-200 transition-colors hover:border-[#2dd4bf]/60 hover:text-white"
                  >
                    {copied ? (
                      <Check aria-hidden="true" className="size-3.5 text-[#34d399]" />
                    ) : (
                      <Copy aria-hidden="true" className="size-3.5" />
                    )}
                    <span aria-live="polite">{copied ? t.home.copied : t.home.copyCode}</span>
                  </button>
                  <a
                    href={`#examples?example=${activeSnippet.exampleId}`}
                    onClick={(ev) =>
                      handleLink(ev, 'examples', { exampleId: activeSnippet.exampleId })
                    }
                    className="inline-flex items-center gap-1 rounded bg-[#2dd4bf] px-3 py-1 text-xs font-semibold text-[#04211e] transition-opacity hover:opacity-90"
                  >
                    <span>{t.home.runInLab}</span>
                    <ArrowUpRight aria-hidden="true" className="size-3.5" />
                  </a>
                </div>
              </div>

              <pre className="flex-1 overflow-x-auto p-5 font-mono text-[12.5px] leading-[1.7] text-slate-100">
                <code>{activeSnippet.code}</code>
              </pre>
            </div>

            {/* L6 按需预设包阶梯与开发工具入口 */}
            <div className="flex flex-col justify-between gap-6 lg:col-span-5">
              <div>
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  {isEn ? 'Choose Your L6 Preset by Footprint' : '按业务维度挑选 L6 预设包'}
                </h3>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  {isEn
                    ? 'Every preset uses named exports with zero side effects so bundlers ship only the layers you import.'
                    : '全部模块采用命名导出且无顶层副作用，可随项目需求从 120 KB 二维平面平滑扩展至全维度平台。'}
                </p>

                <dl className="mt-5 divide-y divide-[var(--border)] border-y border-[var(--border)]">
                  {presets.map((preset) => (
                    <div
                      key={preset.name}
                      className="flex items-baseline justify-between gap-3 py-3 text-[13px]"
                    >
                      <div className="min-w-0">
                        <dt translate="no" className="font-mono font-semibold text-[var(--text-primary)]">
                          {preset.name}
                        </dt>
                        <dd className="mt-0.5 text-xs text-[var(--text-secondary)]">{preset.note}</dd>
                      </div>
                      <span
                        translate="no"
                        className="shrink-0 font-mono text-xs text-[var(--accent)] tabular-nums"
                      >
                        {preset.size}
                      </span>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <a
                  href="#docs"
                  onClick={(ev) => handleLink(ev, 'docs')}
                  className="inline-flex items-center justify-between rounded-md border border-[var(--border-active)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                >
                  <span>{t.nav.docs}</span>
                  <ArrowRight aria-hidden="true" className="size-3.5 text-[var(--accent)]" />
                </a>
                <a
                  href="#telemetry"
                  onClick={(ev) => handleLink(ev, 'telemetry')}
                  className="inline-flex items-center justify-between rounded-md border border-[var(--border-active)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                >
                  <span>{t.nav.telemetry}</span>
                  <Layers aria-hidden="true" className="size-3.5 text-[var(--accent)]" />
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* 8. 极简页脚 */}
        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-8 pb-6 text-xs text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-3">
            <span translate="no" className="font-display font-semibold text-[var(--text-primary)]">
              GIS-Forge 1.0
            </span>
            <span>
              {isEn
                ? 'Unified 2D / 2.5D / 3D Native WebGPU GIS Engine'
                : '统一 2D / 2.5D / 3D 原生 WebGPU 地理空间引擎'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <a
              href="#workbench"
              onClick={(ev) => handleLink(ev, 'workbench')}
              className="transition-colors hover:text-[var(--accent)]"
            >
              {t.nav.workbench}
            </a>
            <a
              href="#examples"
              onClick={(ev) => handleLink(ev, 'examples')}
              className="transition-colors hover:text-[var(--accent)]"
            >
              {t.nav.examples}
            </a>
            <a
              href="#docs"
              onClick={(ev) => handleLink(ev, 'docs')}
              className="transition-colors hover:text-[var(--accent)]"
            >
              {t.nav.docs}
            </a>
            <a
              href="#telemetry"
              onClick={(ev) => handleLink(ev, 'telemetry')}
              className="transition-colors hover:text-[var(--accent)]"
            >
              {t.nav.telemetry}
            </a>
            <a
              href="?harbor"
              className="text-[var(--text-muted)] transition-colors hover:text-[var(--accent)]"
            >
              {isEn ? 'Standalone Harbor' : '独立江湾港视图'}
            </a>
            <a
              href="?classic"
              className="text-[var(--text-muted)] transition-colors hover:text-[var(--accent)]"
            >
              {isEn ? 'Classic View' : '经典视图'}
            </a>
          </div>
        </footer>
      </div>
    </main>
  );
}
