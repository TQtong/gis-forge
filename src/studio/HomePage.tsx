/**
 * @file 第一界面：GIS-Forge 交互式产品官网首页（Home Portal）。
 * 与第二屏真实 WebGPU GIS 业务引擎解耦，围绕“全宽动感交互式 Web 体验”构建六幕结构：
 * 1. 全宽原生 WebGPU+WGSL 10 种三维形态 × 10 套光谱随机自动演变首屏（全宽星尘与极光背景、拖拽旋转、点击冲击波、双击切换，无笨重底部切换栏）；
 * 2. 动态技术跑马灯与滚动触发的数字跳动工程指标带（覆盖于全页流动星云与地形光波动态背景之上）；
 * 3. 可亲手把玩的 Bento 微交互实验室（2D/2.5D/3D 变形器、Reversed-Z 精度对比滑块、FrameGraph 流水线、Split-Double 防抖、包体仪表）；
 * 4. 3D 视差倾斜的第二屏 GIS 工作台场景传送门；
 * 5. 交互式行业解决方案切换台与架构技术对照表；
 * 6. L0–L6 立体滑出架构栈 + 语法高亮 SDK 代码台 + 行动号召尾屏。
 */

import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Check,
  Code2,
  Compass,
  Copy,
  Globe2,
  Layers,
  Mountain,
  Sparkles,
  Zap,
} from 'lucide-react';
import { AmbientDynamicBg } from './home/AmbientDynamicBg.tsx';
import {
  ExplodedArchitectureStack,
  FrameGraphPipelineWidget,
  HighlightedCodeBlock,
  PresetFootprintGaugeWidget,
  ProjectionMorphWidget,
  ReversedZComparatorWidget,
  SpotlightCard,
  SplitDoubleZoomWidget,
  TiltPortalCard,
} from './home/InteractiveBentoWidgets.tsx';
import {
  WebGPUHeroFX,
  type HeroFxTelemetry,
} from './home/WebGPUHeroFX.tsx';
import { HERO_PALETTES, HERO_SHAPES, TOTAL_HERO_PARTICLES } from './home/hero-shapes.ts';
import { getStudioMessages } from './i18n.ts';
import { STUDIO_SCENES } from './scenes.ts';
import type {
  StudioLocale,
  StudioPageId,
  StudioSceneId,
  WorkbenchRailId,
} from './types.ts';

/** 产品首页属性。 */
export interface HomePageProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 导航至二级页面（在线体验 / 功能实验室 / API 文档 / 引擎监控台）。 */
  readonly onNavigate: (
    page: StudioPageId,
    options?: { scene?: StudioSceneId; rail?: WorkbenchRailId; exampleId?: string },
  ) => void;
}

type QuickCodeKey = 'mapfull' | 'analysis' | 'globe' | 'extension';
type IndustryKey = 'city' | 'terrain' | 'aerospace' | 'embedded';

const QUICK_CODE_SNIPPETS: Record<
  QuickCodeKey,
  {
    readonly labelZh: string;
    readonly labelEn: string;
    readonly fileName: string;
    readonly codeZh: string;
    readonly codeEn: string;
  }
> = {
  mapfull: {
    labelZh: '多维 MapFull',
    labelEn: 'MapFull Morph',
    fileName: 'morph-scene.ts',
    codeZh: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: '#map',
  mode: '3d',
  center: [121.495, 31.24],
  zoom: 2.35,
});
await map.ready();

// 单画布 700ms 丝滑变形至 2.5D 倾斜视角，图层与瓦片缓存零重建
map.setMode('25d', { duration: 700, zoom: 15.2, pitch: 52 });`,
    codeEn: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: '#map',
  mode: '3d',
  center: [121.495, 31.24],
  zoom: 2.35,
});
await map.ready();

// Morph smoothly to a tilted 2.5D view in 700ms without rebuilding layers or tile caches
map.setMode('25d', { duration: 700, zoom: 15.2, pitch: 52 });`,
  },
  analysis: {
    labelZh: '自研空间分析',
    labelEn: 'Spatial Analysis',
    fileName: 'spatial-ops.ts',
    codeZh: `import { BufferOps, BooleanOps, GridOps } from '@gis-forge/analysis';

// 零外部依赖：WGS84 Vincenty 缓冲 + Martinez 多边形布尔交集
const zone = BufferOps.pointBuffer(poiFeature, 800, 64);
const overlap = BooleanOps.martinezBoolean(
  zone, parcelPolygon, 'intersection',
);
const hexes = GridOps.hexGrid(
  { west: 116.37, south: 39.89, east: 116.43, north: 39.93 },
  0.008,
);

map.addSource('analysis-out', { type: 'geojson', data: overlap });
map.addLayer({ id: 'analysis-fill', type: 'fill', source: 'analysis-out' });`,
    codeEn: `import { BufferOps, BooleanOps, GridOps } from '@gis-forge/analysis';

// Zero external dependencies: WGS84 Vincenty buffer + Martinez polygon boolean intersection
const zone = BufferOps.pointBuffer(poiFeature, 800, 64);
const overlap = BooleanOps.martinezBoolean(
  zone, parcelPolygon, 'intersection',
);
const hexes = GridOps.hexGrid(
  { west: 116.37, south: 39.89, east: 116.43, north: 39.93 },
  0.008,
);

map.addSource('analysis-out', { type: 'geojson', data: overlap });
map.addLayer({ id: 'analysis-fill', type: 'fill', source: 'analysis-out' });`,
  },
  globe: {
    labelZh: '物理地球 Globe3D',
    labelEn: 'Globe3D',
    fileName: 'orbital-globe.ts',
    codeZh: `import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: '#globe',
  center: [116.3974, 39.9093],
  altitude: 16_000_000,
  atmosphere: true,
  skybox: true,
});
await globe.ready();
globe.setEffects({ clouds: { enabled: true, coverage: 0.35 }, shadows: { enabled: true } });`,
    codeEn: `import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: '#globe',
  center: [116.3974, 39.9093],
  altitude: 16_000_000,
  atmosphere: true,
  skybox: true,
});
await globe.ready();
globe.setEffects({ clouds: { enabled: true, coverage: 0.35 }, shadows: { enabled: true } });`,
  },
  extension: {
    labelZh: 'WGSL 着色器扩展',
    labelEn: 'WGSL Hook',
    fileName: 'custom-hook.ts',
    codeZh: `import { ShaderAssembler } from '@gis-forge/gpu';

// 模块化 WGSL 注入，所有扩展回调经 ExtensionLifecycle 自动熔断隔离
assembler.registerHook('fragment_color_after_style', \`
  let pulse = 0.14 * sin(frame.time * 3.0);
  color = vec4<f32>(color.rgb + vec3<f32>(0.0, pulse, pulse * 0.8), color.a);
\`);`,
    codeEn: `import { ShaderAssembler } from '@gis-forge/gpu';

// Modular WGSL hook injection with ExtensionLifecycle fault isolation
assembler.registerHook('fragment_color_after_style', \`
  let pulse = 0.14 * sin(frame.time * 3.0);
  color = vec4<f32>(color.rgb + vec3<f32>(0.0, pulse, pulse * 0.8), color.a);
\`);`,
  },
};

const MARQUEE_ITEMS = [
  'Native WebGPU Pipeline',
  'Modular WGSL Shaders',
  'Finite Reversed-Z Depth',
  'Split-Double + RTC Precision',
  '2D / 2.5D / 3D Single-Surface Morph',
  'Quantized-Mesh GPU Terrain',
  'Async GPU Color-ID Picking',
  '9 Zero-Dep Spatial Analyses',
  'Strict L0–L6 Dependency Boundaries',
  '60 FPS FrameGraph Scheduler',
] as const;

/**
 * 判断链接点击是否携带修饰键，保留浏览器原生新标签打开行为。
 *
 * @param event - 鼠标点击事件
 * @returns 是否放行原生导航
 */
function isModifiedClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

/**
 * 滚动入场显影包装容器（基于 IntersectionObserver，支持 prefers-reduced-motion）。
 *
 * @param props - 子内容与可选样式类
 * @returns 带入场过渡的区块容器
 */
function RevealSection({
  id,
  className = '',
  children,
}: {
  readonly id?: string;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.01, rootMargin: '120px 0px 120px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <section
      id={id}
      ref={ref}
      data-visible={visible}
      className={`reveal-section ${className}`}
    >
      {children}
    </section>
  );
}

/**
 * 进入视口时平滑递增的工程数字计数器（遵循 prefers-reduced-motion）。
 *
 * @param props - 目标值、前缀、后缀
 * @returns 等宽跳动数字文本
 */
function AnimatedCounter({
  target,
  prefix = '',
  suffix = '',
}: {
  readonly target: number;
  readonly prefix?: string;
  readonly suffix?: string;
}): ReactElement {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const [value, setValue] = useState(target);
  const startedRef = useRef(false);

  useEffect(() => {
    const el = spanRef.current;
    if (!el || startedRef.current) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduced || typeof IntersectionObserver === 'undefined' || target === 0) {
      setValue(target);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting) || startedRef.current) return;
        startedRef.current = true;
        observer.disconnect();

        const start = performance.now();
        const duration = 900;
        const tick = (now: number): void => {
          const p = Math.min(1, (now - start) / duration);
          const eased = 1 - Math.pow(1 - p, 3);
          setValue(Math.round(target * eased));
          if (p < 1) requestAnimationFrame(tick);
        };
        setValue(0);
        requestAnimationFrame(tick);
      },
      { threshold: 0.4 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [target]);

  return (
    <span ref={spanRef} translate="no" className="tabular-nums">
      {prefix}
      {value}
      {suffix}
    </span>
  );
}

/**
 * 第一界面：GIS-Forge 炫酷交互式产品官网首页。
 *
 * @param props - 语言设置与二级视图跳转回调
 * @returns 可滚动的交互式产品官网页面
 * @example <HomePage locale="zh" onNavigate={navigate} />
 * @stability internal
 */
export function HomePage({ locale, onNavigate }: HomePageProps): ReactElement {
  const t = getStudioMessages(locale);
  const isEn = locale === 'en';
  const scrollRootRef = useRef<HTMLElement | null>(null);

  // 首屏 WebGPU 10 态自动轮播实时遥测
  const [fxTelemetry, setFxTelemetry] = useState<HeroFxTelemetry>(() => ({
    fps: 60,
    particles: TOTAL_HERO_PARTICLES,
    webgpu: true,
    shapeId: HERO_SHAPES[0]!.id,
    shapeZh: HERO_SHAPES[0]!.labelZh,
    shapeEn: HERO_SHAPES[0]!.labelEn,
    paletteId: HERO_PALETTES[0]!.id,
    paletteZh: HERO_PALETTES[0]!.labelZh,
    paletteEn: HERO_PALETTES[0]!.labelEn,
    accentHex: HERO_PALETTES[0]!.accentHex,
  }));

  // 行业方案交互页签 & 代码台状态
  const [industry, setIndustry] = useState<IndustryKey>('city');
  const [codeTab, setCodeTab] = useState<QuickCodeKey>('mapfull');
  const [copied, setCopied] = useState(false);

  const handleLink = (
    event: MouseEvent<HTMLAnchorElement>,
    page: StudioPageId,
    options?: { scene?: StudioSceneId; rail?: WorkbenchRailId; exampleId?: string },
  ): void => {
    if (isModifiedClick(event)) return;
    event.preventDefault();
    onNavigate(page, options);
  };

  const handleScrollToLab = (): void => {
    const target = document.getElementById('home-interactive-bento');
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const activeSnippet = QUICK_CODE_SNIPPETS[codeTab];
  const activeSnippetCode = isEn ? activeSnippet.codeEn : activeSnippet.codeZh;

  const handleCopyCode = (): void => {
    void navigator.clipboard?.writeText(activeSnippetCode).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const industries: Record<
    IndustryKey,
    {
      readonly icon: typeof Compass;
      readonly tabZh: string;
      readonly tabEn: string;
      readonly titleZh: string;
      readonly titleEn: string;
      readonly summaryZh: string;
      readonly summaryEn: string;
      readonly preset: string;
      readonly highlightsZh: readonly string[];
      readonly highlightsEn: readonly string[];
      readonly metricValue: string;
      readonly metricLabelZh: string;
      readonly metricLabelEn: string;
    }
  > = {
    city: {
      icon: Layers,
      tabZh: '智慧城市孪生',
      tabEn: 'Urban Digital Twins',
      titleZh: '大尺度城市建筑群与实时 GPU 要素拾取',
      titleEn: 'City-Scale Extrusions & Async GPU Feature Picking',
      summaryZh:
        '通过 Map25D / MapFull 同帧渲染水系、路网、拉伸建筑与立体桥梁网格，鼠标点选异步读回 Color-ID 属性并支持太阳日照投影。',
      summaryEn:
        'Render roads, waterways, extruded towers, and 3D bridge meshes in one WebGPU pass with async Color-ID picking and real-time shadows.',
      preset: '@gis-forge/preset-25d',
      highlightsZh: ['fill-extrusion 批量实例化', '异步 Color-ID 像素拾取', 'Split-Double 街道级零抖动'],
      highlightsEn: ['Instanced fill-extrusion', 'Async Color-ID picking', 'Split-Double zero jitter'],
      metricValue: '60 FPS',
      metricLabelZh: '万级建筑同屏帧率',
      metricLabelEn: '10k+ buildings frame rate',
    },
    terrain: {
      icon: Mountain,
      tabZh: '地形测绘与资源',
      tabEn: 'Terrain & Surveying',
      titleZh: 'Quantized-Mesh GPU 顶点位移地形与通视分析',
      titleEn: 'Quantized-Mesh GPU Vertex Terrain & Viewshed',
      summaryZh:
        '高程瓦片经 Worker 并行解码并直传顶点着色器实时位移，动态调节 0–3× 夸张倍数，无缝联动坡度、等高线与 360° 视域计算。',
      summaryEn:
        'Decode Quantized-Mesh tiles in workers, displace vertices directly on GPU with 0–3x exaggeration, and run slope, contour & viewshed online.',
      preset: '@gis-forge/preset-full',
      highlightsZh: ['GPU 实时法线与山影', '贴地地标自动采样高程', '内置坡度/等高线/视域分析'],
      highlightsEn: ['Real-time GPU hillshade', 'Surface-clamped markers', 'Built-in slope & viewshed'],
      metricValue: '0–3×',
      metricLabelZh: '零重建实时高程夸张',
      metricLabelEn: 'Live zero-rebuild exaggeration',
    },
    aerospace: {
      icon: Globe2,
      tabZh: '空天与全球态势',
      tabEn: 'Planetary & Aerospace',
      titleZh: 'WGS84 真三维椭球与物理大气渲染',
      titleEn: 'True WGS84 Ellipsoid & Physical Atmosphere',
      summaryZh:
        '强制有限远平面 Reversed-Z 深度彻底解决跨尺度深度撕裂，内置极区无缝覆盖、瑞利/米氏散射大气层与星历太阳时钟。',
      summaryEn:
        'Mandatory finite Reversed-Z eliminates orbital Z-fighting, paired with seamless polar caps, Rayleigh/Mie sky scattering, and solar ephemeris.',
      preset: '@gis-forge/preset-3d',
      highlightsZh: ['WGS84 椭球无极点接缝', '强制有限 Reversed-Z 深度', 'EP5 可编程 HDR 后处理链'],
      highlightsEn: ['Seamless polar caps', 'Finite Reversed-Z depth', 'Programmable EP5 HDR passes'],
      metricValue: '20,000 km',
      metricLabelZh: '轨道至地表连续精度',
      metricLabelEn: 'Continuous orbit-to-ground precision',
    },
    embedded: {
      icon: Zap,
      tabZh: '轻量业务嵌入式 GIS',
      tabEn: 'Embedded Web GIS',
      titleZh: '按需裁剪至 ~120 KB gzip 的零依赖二维引擎',
      titleEn: 'Zero-Dependency 2D Maps Down to ~120 KB Gzip',
      summaryZh:
        '所有引擎模块遵循严格命名导出与无副作用约束，兼容 MapLibre v8 样式表达式，无需再引入 Turf.js 等第三方分析包。',
      summaryEn:
        'Named exports with zero side effects keep bundle sizes lean while preserving MapLibre v8 style specs and 9 built-in analysis modules.',
      preset: '@gis-forge/preset-2d',
      highlightsZh: ['0 外部运行时引擎依赖', '兼容 MapLibre v8 样式', '内置 9 大纯前端空间分析'],
      highlightsEn: ['0 runtime engine deps', 'MapLibre v8 compatible', '9 built-in analysis modules'],
      metricValue: '~120 KB',
      metricLabelZh: '2D 预设包目标体积',
      metricLabelEn: '2D preset gzip target',
    },
  };

  const activeIndustry = industries[industry];
  const ActiveIndustryIcon = activeIndustry.icon;

  const comparisons = [
    {
      dim: isEn ? 'Graphics Backend' : '底层图形架构',
      gf: isEn ? 'Pure Native WebGPU + WGSL Compute' : '纯原生 WebGPU 与 WGSL Compute',
      m2d: 'WebGL 1 / 2',
      m3d: 'WebGL 2',
    },
    {
      dim: isEn ? '2D / 2.5D / 3D Continuity' : '多维度融合能力',
      gf: isEn ? 'Single surface morph, shared GPU cache' : '单画布无缝变形，图层与缓存零重建',
      m2d: isEn ? '2D-first, limited pseudo-globe' : '偏二维平面，缺少真实椭球与地形',
      m3d: isEn ? '3D-heavy, large overhead for 2D' : '重三维架构，轻量二维负担高',
    },
    {
      dim: isEn ? 'Depth & Coordinate Precision' : '大尺度深度与防抖精度',
      gf: isEn ? 'Finite Reversed-Z + Split-Double RTC' : '有限 Reversed-Z + Split-Double RTC',
      m2d: isEn ? 'Standard 24-bit depth' : '传统 24 位深度缓冲',
      m3d: isEn ? 'Multi-frustum / log depth overhead' : '多视锥或对数深度（额外片元开销）',
    },
    {
      dim: isEn ? 'Browser Spatial Analysis' : '浏览器端空间分析',
      gf: isEn ? '9 built-in zero-dep modules' : '内置 9 类纯自研算法模块',
      m2d: isEn ? 'External Turf.js required' : '需额外引入 Turf.js 等三方库',
      m3d: isEn ? 'Server or external geometry libs' : '依赖服务端或第三方几何库',
    },
    {
      dim: isEn ? 'Runtime Footprint' : '外部依赖与按需体积',
      gf: isEn ? '0 engine deps (~120 KB 2D gzip)' : '0 外部依赖（2D 约 120 KB gzip）',
      m2d: isEn ? 'Third-party dependency tree' : '含多套第三方运行时依赖',
      m3d: isEn ? 'Monolithic bundle (>1 MB)' : '单体体积较大（>1 MB）',
    },
  ];

  const heroCapabilityHighlights = isEn
    ? [
        { k: 'Unified Surface', v: '2D / 2.5D / 3D Morph' },
        { k: 'Depth Precision', v: 'Finite Reversed-Z' },
        { k: 'Engine Runtime', v: '0 External Deps' },
        { k: 'Client GIS', v: '9 Built-in Analyses' },
      ]
    : [
        { k: '单画布融合', v: '2D/2.5D/3D 无缝变形' },
        { k: '轨道级深度', v: '强制有限 Reversed-Z' },
        { k: '纯净内核', v: '0 外部运行时依赖' },
        { k: '内置空间分析', v: '9 类纯前端自研算法' },
      ];

  return (
    <main
      ref={scrollRootRef}
      className="orbital-mesh-bg relative flex-1 overflow-y-auto scroll-smooth bg-[var(--bg-primary)] text-[var(--text-primary)]"
    >
      {/* 全页滚动动态流光星云、流动地形光波与星尘底层（替代单调静态网格） */}
      <AmbientDynamicBg />

      {/* ════════════════════════════════════════════════════════════════
          第一幕：全宽原生 WebGPU 10 态自动变形交互首屏（无底部切换栏、全宽构图）
         ════════════════════════════════════════════════════════════════ */}
      <section
        aria-label={isEn ? 'GIS-Forge Interactive WebGPU Hero' : 'GIS-Forge WebGPU 交互式首屏'}
        className="relative z-10 flex min-h-[620px] h-[calc(100dvh-56px)] max-h-[940px] w-full flex-col justify-between overflow-hidden bg-[#03050a] text-slate-50"
      >
        {/* 原生 WebGPU WGSL 10 态随机定时变形画布（4,096 主体粒子 + 1,024 全宽星尘 + 28 条飞弧） */}
        <WebGPUHeroFX cycleIntervalMs={4800} onTelemetry={setFxTelemetry} />

        {/* 柔和局部文字可读渐变，放行左侧全宽极光星尘与整屏拖拽/冲击波交互 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_52%_68%_at_22%_50%,rgba(3,5,10,0.68),rgba(3,5,10,0.22)_58%,transparent_84%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[var(--bg-primary)]/90 via-[#03050a]/40 to-transparent"
        />

        {/* 全宽宽屏适配主体内容：锚定左侧视觉重心，右侧完整开放给 WebGPU 10 态粒子雕塑 */}
        <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-[1640px] flex-1 items-center px-6 py-10 sm:px-10 lg:px-14 xl:px-20">
          <div className="grid w-full grid-cols-1 items-center gap-8 lg:grid-cols-12">
            <div className="space-y-6 lg:col-span-7 xl:col-span-6">
              {/* 轻量实时 WebGPU 自动演变状态胶囊（跟随当前随机形态与色系同步微光） */}
              <div className="animate-hero-1 flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-[#07111f]/70 px-3.5 py-1.5 font-mono text-[11px] text-slate-100 backdrop-blur-md">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full animate-pulse"
                    style={{
                      backgroundColor: fxTelemetry.accentHex,
                      boxShadow: `0 0 12px ${fxTelemetry.accentHex}`,
                    }}
                  />
                  <span translate="no">
                    {fxTelemetry.webgpu
                      ? `WebGPU LIVE · ${fxTelemetry.particles.toLocaleString()} Particles`
                      : 'WebGPU Ready Engine'}
                  </span>
                </span>

                <span
                  aria-live="polite"
                  className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 font-mono text-[11px] text-slate-300 backdrop-blur-md tabular-nums"
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: fxTelemetry.accentHex }}
                  />
                  <span>{isEn ? fxTelemetry.shapeEn : fxTelemetry.shapeZh}</span>
                  <span className="text-white/25">·</span>
                  <span translate="no" className="text-emerald-400">
                    {fxTelemetry.fps || 60}&nbsp;FPS
                  </span>
                </span>
              </div>

              <h1 className="animate-hero-2 font-display text-[34px] font-bold leading-[1.08] tracking-[-0.03em] sm:text-[46px] lg:text-[50px] xl:text-[58px] 2xl:text-[66px]">
                <span className="text-white sm:whitespace-nowrap">
                  {isEn ? 'Next-Gen Native WebGPU' : '下一代原生 WebGPU'}
                </span>
                <br />
                <span className="text-photonic-gradient sm:whitespace-nowrap">
                  {isEn ? '2D / 2.5D / 3D GIS Engine' : '全维度地理空间引擎'}
                </span>
              </h1>

              <p className="animate-hero-3 max-w-[52ch] text-[15px] leading-[1.72] text-slate-300 sm:text-[16.5px]">
                {t.home.subtitle}
              </p>

              <div className="animate-hero-4 pointer-events-auto flex flex-wrap items-center gap-3 pt-1">
                <a
                  href="#workbench"
                  onClick={(ev) => handleLink(ev, 'workbench')}
                  className="btn-photonic inline-flex h-12 items-center gap-2 rounded-full px-6 text-[14px] font-bold"
                >
                  <span>{t.home.ctaWorkbench}</span>
                  <ArrowRight aria-hidden="true" className="size-4" />
                </a>
                <a
                  href="#examples"
                  onClick={(ev) => handleLink(ev, 'examples')}
                  className="inline-flex h-12 items-center gap-2 rounded-full border border-white/20 bg-white/7 px-5 text-[14px] font-semibold text-white backdrop-blur-md transition-colors hover:border-cyan-400/55 hover:bg-white/12"
                >
                  <span>{t.home.ctaExamples}</span>
                </a>
                <button
                  type="button"
                  onClick={handleScrollToLab}
                  className="inline-flex h-12 items-center gap-1.5 rounded-full px-3 text-[13.5px] font-medium text-slate-300 transition-colors hover:text-cyan-300"
                >
                  <span>{isEn ? 'Explore Capabilities' : '探索互动能力'}</span>
                  <ArrowDown aria-hidden="true" className="size-4 animate-bounce" />
                </button>
              </div>

              {/* 左侧轻量玻璃态架构锚点条：平衡超宽屏左侧视觉比重并直击核心差异 */}
              <div className="animate-hero-4 grid max-w-[44rem] grid-cols-2 gap-2.5 pt-3 sm:grid-cols-4">
                {heroCapabilityHighlights.map((item) => (
                  <div
                    key={item.k}
                    className="rounded-xl border border-white/10 bg-[#081020]/60 px-3 py-2.5 backdrop-blur-md"
                  >
                    <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                      {item.k}
                    </div>
                    <div className="mt-0.5 text-[11.5px] font-semibold text-slate-100 whitespace-nowrap">
                      {item.v}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* 极简底部互动微提示与下滑锚点（彻底移除笨重手动切换栏） */}
        <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-[1640px] items-center justify-between px-6 pb-5 sm:px-10 lg:px-14 xl:px-20">
          <span className="hidden font-mono text-[11px] text-slate-400/90 sm:inline">
            {isEn
              ? 'Drag to orbit · Click for shockwave · Double-click to morph · Auto-cycling 10 shapes × 10 spectra'
              : '拖拽旋转画布 · 点击释放冲击波 · 双击立即变形 · 10 种三维形态与光谱随机自动演变'}
          </span>

          <button
            type="button"
            onClick={handleScrollToLab}
            aria-label={isEn ? 'Scroll to interactive lab' : '向下滚动至互动能力实验室'}
            className="pointer-events-auto mx-auto inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#070d1a]/55 px-3.5 py-1.5 text-[11px] font-medium text-slate-300 backdrop-blur-md transition-colors hover:border-cyan-400/45 hover:text-cyan-200 sm:mx-0"
          >
            <span>{isEn ? 'Scroll to Explore' : '向下探索'}</span>
            <ArrowDown aria-hidden="true" className="size-3.5" />
          </button>
        </div>
      </section>

      {/* ════════════════════════════════════════════════════════════════
          第二幕：流动技术特性跑马灯 + 跳动工程指标带
         ════════════════════════════════════════════════════════════════ */}
      <div
        aria-hidden="true"
        className="relative z-10 overflow-hidden border-y border-[var(--border)] bg-[var(--bg-toolbar)]/75 py-3 backdrop-blur-md"
      >
        <div className="animate-orbital-marquee items-center gap-8">
          {[...MARQUEE_ITEMS, ...MARQUEE_ITEMS].map((label, idx) => (
            <span
              key={`${label}-${idx}`}
              translate="no"
              className="inline-flex items-center gap-3 font-mono text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap"
            >
              <span className="size-1.5 rounded-full bg-[var(--accent)]" />
              <span>{label}</span>
            </span>
          ))}
        </div>
      </div>

      <section
        aria-label={isEn ? 'Engine Benchmarks' : '核心工程指标'}
        className="relative z-10 border-b border-[var(--border)] bg-[var(--bg-panel)]/45 backdrop-blur-md"
      >
        <div className="mx-auto grid max-w-[1400px] grid-cols-2 divide-y divide-[var(--border)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          {[
            { target: 47, prefix: '', suffix: '', label: isEn ? 'Native Engine Packages' : '原生架构模块包' },
            { target: 0, prefix: '', suffix: '', label: isEn ? 'External Runtime Engine Deps' : '外部运行时引擎依赖' },
            { target: 120, prefix: '~', suffix: '\u00A0KB', label: isEn ? '2D Target Gzip Bundle' : '2D 目标 gzip 包体' },
            { target: 60, prefix: '', suffix: '\u00A0FPS', label: isEn ? 'Reversed-Z Frame Target' : '有限 Reversed-Z 帧率目标' },
          ].map((item) => (
            <div key={item.label} className="px-6 py-7">
              <div className="font-display text-3xl font-bold tracking-tight text-[var(--accent)] sm:text-4xl">
                <AnimatedCounter target={item.target} prefix={item.prefix} suffix={item.suffix} />
              </div>
              <div className="mt-1.5 text-xs font-medium text-[var(--text-secondary)]">{item.label}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="relative z-10 mx-auto max-w-[1400px] space-y-24 px-6 py-16 sm:px-10 sm:py-24 lg:px-12">
        {/* ════════════════════════════════════════════════════════════════
            第三幕：交互式核心能力 Bento 实验网格（每张卡片都可实时动手操作）
           ════════════════════════════════════════════════════════════════ */}
        <RevealSection id="home-interactive-bento" className="space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl space-y-2">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--accent)]">
                <Sparkles aria-hidden="true" className="size-3.5" />
                <span>{isEn ? 'Interactive Architecture Lab' : '核心架构 · 交互式演练'}</span>
              </div>
              <h2 className="font-display text-2xl font-bold tracking-tight sm:text-4xl">
                {isEn ? 'Test Engine Guarantees Directly on the Page' : '不靠口号，亲手交互验证每一项核心优势'}
              </h2>
            </div>
            <p className="max-w-sm text-sm text-[var(--text-secondary)]">
              {isEn
                ? 'Switch projections, scrub camera altitudes, inspect FrameGraph stages, and compare bundle footprints right here.'
                : '点击切换投影维度、拖动海拔与缩放滑块，直观感受 GIS-Forge 在渲染、精度与包体上的工程差异。'}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <ProjectionMorphWidget locale={locale} />
            <ReversedZComparatorWidget locale={locale} />
            <FrameGraphPipelineWidget locale={locale} />
            <SplitDoubleZoomWidget locale={locale} />
            <PresetFootprintGaugeWidget locale={locale} />
          </div>
        </RevealSection>

        {/* ════════════════════════════════════════════════════════════════
            第四幕：3D 透视倾斜传送门 —— 一键启动第二屏真实 WebGPU GIS 工作台
           ════════════════════════════════════════════════════════════════ */}
        <RevealSection className="space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl space-y-2">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--accent)]">
                <Compass aria-hidden="true" className="size-3.5" />
                <span>{isEn ? 'Second-Screen Live WebGPU Engine' : '第二界面 · 真实 WebGPU GIS 引擎工作台'}</span>
              </div>
              <h2 className="font-display text-2xl font-bold tracking-tight sm:text-4xl">
                {t.home.showcaseTitle}
              </h2>
            </div>
            <a
              href="#workbench"
              onClick={(ev) => handleLink(ev, 'workbench')}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-active)] bg-[var(--bg-panel)] px-4 py-2 text-xs font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
            >
              <span>{t.home.showcaseAll}</span>
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </a>
          </div>

          {STUDIO_SCENES.length > 0 ? (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {STUDIO_SCENES.map((scene) => (
                <TiltPortalCard
                  key={scene.id}
                  sceneId={scene.id}
                  href={`#workbench?scene=${scene.id}&rail=${scene.defaultRail}`}
                  onClick={(ev) =>
                    handleLink(ev, 'workbench', { scene: scene.id, rail: scene.defaultRail })
                  }
                  engineLabel={`${scene.engine === 'globe-3d' ? 'Globe3D' : 'MapFull'} · ${
                    scene.defaultMode === '25d' ? '2.5D' : scene.defaultMode.toUpperCase()
                  }`}
                  title={isEn ? scene.nameEn : scene.nameZh}
                  description={isEn ? scene.descEn : scene.descZh}
                  tag={scene.tag}
                  actionLabel={t.home.showcaseEnter}
                />
              ))}

              {/* 单案例时配对一张交互式代码示例入口卡片，保持双栏节奏并直达 Examples Lab 代码沙盒 */}
              {STUDIO_SCENES.length === 1 && (
                <SpotlightCard className="flex flex-col justify-between gap-5 p-6">
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        translate="no"
                        className="rounded-full border border-[var(--border-active)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-secondary)]"
                      >
                        Examples Lab · Live TypeScript
                      </span>
                      <span className="font-mono text-[11px] text-[var(--accent)]">
                        {isEn ? 'Interactive Code' : '交互代码沙盒'}
                      </span>
                    </div>

                    <div className="space-y-2">
                      <h3 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                        {isEn
                          ? 'Compare Protocols & Copy Live SDK Code'
                          : '边切换底图与地形协议，边查看可运行 SDK 代码'}
                      </h3>
                      <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                        {isEn
                          ? 'Switch between ArcGIS REST, OSM XYZ, CARTO, local offline TMS, Quantized-Mesh 1.0, and AWS Terrarium RGB DEM with instant elevation sampling and custom URL validation.'
                          : '在功能实验室中实时对照 ArcGIS REST、OSM XYZ、CARTO、离线本地瓦片与 Quantized-Mesh / AWS Terrarium DEM，支持输入任意自定义服务地址并复制同步代码。'}
                      </p>
                    </div>

                    <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)]/85 px-3 py-2">
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {isEn ? 'Imagery' : '地图服务'}
                        </div>
                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                          {isEn ? '7 + Custom' : '7 预设 + 自定义'}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)]/85 px-3 py-2">
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {isEn ? 'Terrain' : '三维地形'}
                        </div>
                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                          QM / DEM
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)]/85 px-3 py-2">
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {isEn ? 'Landmarks' : '山地地标'}
                        </div>
                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                          {isEn ? '4 Peaks' : '4 处险峰'}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 border-t border-[var(--border)] pt-4">
                    <a
                      href="#examples?example=service-terrain-switch"
                      onClick={(ev) =>
                        handleLink(ev, 'examples', { exampleId: 'service-terrain-switch' })
                      }
                      className="btn-photonic inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold"
                    >
                      <Code2 aria-hidden="true" className="size-3.5" />
                      <span>{isEn ? 'Open in Examples Lab' : '在功能实验室中打开'}</span>
                    </a>
                    <a
                      href="#workbench"
                      onClick={(ev) => handleLink(ev, 'workbench')}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-active)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                    >
                      <span>{isEn ? 'Clean Base Canvas' : '进入纯净基础画布'}</span>
                      <ArrowRight aria-hidden="true" className="size-3.5" />
                    </a>
                  </div>
                </SpotlightCard>
              )}
            </div>
          ) : (
            <SpotlightCard className="p-6 sm:p-8">
              <div className="flex flex-col items-start justify-between gap-6 lg:flex-row lg:items-center">
                <div className="max-w-2xl space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      translate="no"
                      className="rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]"
                    >
                      MapFull · 2D / 2.5D / 3D
                    </span>
                    <span className="rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                      {isEn ? '0 Preset Cases' : '当前预置案例：0'}
                    </span>
                  </div>
                  <h3 className="font-display text-xl font-bold text-[var(--text-primary)] sm:text-2xl">
                    {isEn
                      ? 'Clean Base WebGPU Workbench Ready for Custom Scenes'
                      : '纯净原生 WebGPU 基础工作台，按需扩展你的业务场景'}
                  </h3>
                  <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                    {isEn
                      ? 'Preset demo cases have been cleared. Launch the clean second-screen WebGPU workbench directly to explore 2D/2.5D/3D morphing, drop local GeoJSON files, run geodesic tools, and inspect synchronized SDK code.'
                      : '在线体验预置案例已清空。你可以直接进入第二屏纯净 WebGPU 工作台，体验单画布 2D/2.5D/3D 变形、拖入本地 GeoJSON 数据、测地线标绘量测与实时 TypeScript 代码同步。'}
                  </p>
                </div>

                <a
                  href="#workbench"
                  onClick={(ev) => handleLink(ev, 'workbench')}
                  className="btn-photonic inline-flex shrink-0 items-center gap-2 rounded-full px-6 py-3 text-sm font-bold"
                >
                  <span>{t.home.showcaseAll}</span>
                  <ArrowRight aria-hidden="true" className="size-4" />
                </a>
              </div>
            </SpotlightCard>
          )}
        </RevealSection>

        {/* ════════════════════════════════════════════════════════════════
            第五幕：交互式行业解决方案切换台 + 技术架构对照矩阵
           ════════════════════════════════════════════════════════════════ */}
        <RevealSection className="space-y-14">
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-2">
                <span className="font-mono text-xs font-semibold text-[var(--accent)]">
                  {t.home.useCaseEyebrow}
                </span>
                <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
                  {t.home.useCaseTitle}
                </h2>
              </div>

              <div
                role="tablist"
                aria-label={isEn ? 'Industry solutions' : '行业应用方案'}
                className="flex flex-wrap gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-panel)] p-1"
              >
                {(Object.keys(industries) as IndustryKey[]).map((key) => {
                  const item = industries[key];
                  const active = industry === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setIndustry(key)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {isEn ? item.tabEn : item.tabZh}
                    </button>
                  );
                })}
              </div>
            </div>

            <SpotlightCard className="p-6 sm:p-8">
              <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
                <div className="space-y-4 lg:col-span-8">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="inline-flex size-9 items-center justify-center rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]">
                      <ActiveIndustryIcon aria-hidden="true" className="size-4.5" />
                    </span>
                    <span
                      translate="no"
                      className="rounded-full border border-[var(--border-active)] bg-[var(--bg-elevated)] px-3 py-1 font-mono text-xs font-semibold text-[var(--accent)]"
                    >
                      {activeIndustry.preset}
                    </span>
                  </div>
                  <h3 className="font-display text-2xl font-bold text-[var(--text-primary)]">
                    {isEn ? activeIndustry.titleEn : activeIndustry.titleZh}
                  </h3>
                  <p className="max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
                    {isEn ? activeIndustry.summaryEn : activeIndustry.summaryZh}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {(isEn ? activeIndustry.highlightsEn : activeIndustry.highlightsZh).map((h) => (
                      <span
                        key={h}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                      >
                        <Check aria-hidden="true" className="size-3.5 text-[var(--success)]" />
                        <span>{h}</span>
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col justify-between gap-5 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)]/90 p-5 lg:col-span-4">
                  <div>
                    <div
                      translate="no"
                      className="font-display text-3xl font-bold text-[var(--accent)] tabular-nums"
                    >
                      {activeIndustry.metricValue}
                    </div>
                    <div className="mt-1 text-xs text-[var(--text-secondary)]">
                      {isEn ? activeIndustry.metricLabelEn : activeIndustry.metricLabelZh}
                    </div>
                  </div>

                  <a
                    href="#workbench"
                    onClick={(ev) => handleLink(ev, 'workbench')}
                    className="btn-photonic inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold"
                  >
                    <span>{isEn ? 'Open Live Workbench' : '在第二屏工作台立即体验'}</span>
                    <ArrowRight aria-hidden="true" className="size-3.5" />
                  </a>
                </div>
              </div>
            </SpotlightCard>
          </div>

          {/* 架构技术对照表 */}
          <div className="space-y-5">
            <div className="space-y-1.5">
              <span className="font-mono text-xs font-semibold text-[var(--accent)]">
                {t.home.compareEyebrow}
              </span>
              <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
                {t.home.compareTitle}
              </h2>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)]/85 backdrop-blur-md">
              <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--border)] text-xs text-[var(--text-muted)]">
                    <th className="px-5 py-4 font-semibold">{isEn ? 'Capability' : '技术维度'}</th>
                    <th
                      translate="no"
                      className="bg-[var(--accent-soft)] px-5 py-4 font-bold text-[var(--accent)]"
                    >
                      GIS-Forge 1.0
                    </th>
                    <th className="px-5 py-4 font-medium">
                      {isEn ? 'WebGL 2D / 2.5D Libraries' : '传统 WebGL 2D / 2.5D 地图库'}
                    </th>
                    <th className="px-5 py-4 font-medium">
                      {isEn ? 'WebGL 3D Globe Engines' : '传统 WebGL 3D 地球引擎'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {comparisons.map((row) => (
                    <tr key={row.dim} className="transition-colors hover:bg-[var(--bg-hover)]/60">
                      <td className="px-5 py-3.5 font-semibold text-[var(--text-primary)]">{row.dim}</td>
                      <td className="bg-[var(--accent-soft)]/45 px-5 py-3.5 font-semibold text-[var(--text-primary)]">
                        <span className="inline-flex items-center gap-2">
                          <Check aria-hidden="true" className="size-3.5 shrink-0 text-[var(--accent)]" />
                          <span>{row.gf}</span>
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-[var(--text-secondary)]">{row.m2d}</td>
                      <td className="px-5 py-3.5 text-[var(--text-secondary)]">{row.m3d}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </RevealSection>

        {/* ════════════════════════════════════════════════════════════════
            第六幕：L0–L6 立体滑出架构栈 + 语法高亮 SDK 代码台 + 光子号召尾屏
           ════════════════════════════════════════════════════════════════ */}
        <RevealSection className="space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl space-y-2">
              <span className="font-mono text-xs font-semibold text-[var(--accent)]">
                {t.home.quickstartEyebrow}
              </span>
              <h2 className="font-display text-2xl font-bold tracking-tight sm:text-4xl">
                {t.home.quickstartTitle}
              </h2>
            </div>

            <div className="flex flex-wrap gap-2">
              <a
                href="#api"
                onClick={(ev) => handleLink(ev, 'api')}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-active)] bg-[var(--bg-panel)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                <span>{t.nav.api}</span>
                <ArrowRight aria-hidden="true" className="size-3.5" />
              </a>
              <a
                href="#telemetry"
                onClick={(ev) => handleLink(ev, 'telemetry')}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-panel)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
              >
                <span>{t.nav.telemetry}</span>
              </a>
            </div>
          </div>

          <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
            {/* 左：L0–L6 交互式分层滑出堆叠 */}
            <div className="lg:col-span-5">
              <ExplodedArchitectureStack locale={locale} />
            </div>

            {/* 右：霓虹语法高亮 SDK 代码演练台 */}
            <div className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-active)] bg-[var(--bg-code)] shadow-[0_24px_60px_-28px_var(--accent-glow)] lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#090f1d] px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full bg-rose-500/80" />
                    <span className="size-2.5 rounded-full bg-amber-400/80" />
                    <span className="size-2.5 rounded-full bg-emerald-400/80" />
                  </span>
                  <span translate="no" className="ml-2 inline-flex items-center gap-1.5 font-mono text-xs text-slate-300">
                    <Code2 aria-hidden="true" className="size-3.5 text-[#00e5ff]" />
                    {activeSnippet.fileName}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/6 px-3 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-400/60 hover:text-white"
                  >
                    {copied ? (
                      <Check aria-hidden="true" className="size-3.5 text-emerald-400" />
                    ) : (
                      <Copy aria-hidden="true" className="size-3.5" />
                    )}
                    <span aria-live="polite">{copied ? t.home.copied : t.home.copyCode}</span>
                  </button>
                  <a
                    href="#examples"
                    onClick={(ev) => handleLink(ev, 'examples')}
                    className="inline-flex items-center gap-1 rounded-full bg-[#00e5ff] px-3 py-1 text-xs font-bold text-[#021318] transition-opacity hover:opacity-90"
                  >
                    <span>{t.home.runInLab}</span>
                    <ArrowUpRight aria-hidden="true" className="size-3.5" />
                  </a>
                </div>
              </div>

              <div
                role="tablist"
                aria-label={isEn ? 'SDK quickstart snippets' : 'SDK 代码示例切换'}
                className="flex flex-wrap gap-1 border-b border-white/10 bg-[#070c17] px-3 py-2"
              >
                {(Object.keys(QUICK_CODE_SNIPPETS) as QuickCodeKey[]).map((key) => {
                  const entry = QUICK_CODE_SNIPPETS[key];
                  const active = codeTab === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setCodeTab(key)}
                      className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-cyan-400/18 font-semibold text-cyan-300 ring-1 ring-cyan-400/45'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {isEn ? entry.labelEn : entry.labelZh}
                    </button>
                  );
                })}
              </div>

              <HighlightedCodeBlock code={activeSnippetCode} />
            </div>
          </div>
        </RevealSection>

        {/* 光子行动号召尾屏横幅 */}
        <RevealSection>
          <div className="relative overflow-hidden rounded-3xl border border-[var(--border-active)] bg-[#060b17] px-6 py-12 text-center text-white shadow-[0_24px_70px_-24px_var(--accent-glow)] sm:px-12 sm:py-16">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_75%_65%_at_50%_0%,rgba(0,229,255,0.26),transparent_68%),radial-gradient(ellipse_60%_50%_at_80%_100%,rgba(99,102,241,0.28),transparent_65%)]"
            />
            <div className="relative z-10 mx-auto max-w-2xl space-y-5">
              <h2 className="font-display text-2xl font-bold tracking-tight sm:text-4xl">
                {isEn
                  ? 'Ready to Experience the Native WebGPU GIS Engine?'
                  : '准备好体验真正的原生 WebGPU GIS 引擎了吗？'}
              </h2>
              <p className="text-sm leading-relaxed text-slate-300 sm:text-base">
                {isEn
                  ? 'Step into the second-screen Live Studio to experience seamless 2D/2.5D/3D morphing, drop local GeoJSON data, and run 9 browser-side spatial analysis algorithms.'
                  : '立即进入第二屏在线工作台，亲手体验单画布 2D/2.5D/3D 无缝变形、拖入本地 GeoJSON 数据，或运行全部 9 类浏览器端空间分析。'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <a
                  href="#workbench"
                  onClick={(ev) => handleLink(ev, 'workbench')}
                  className="btn-photonic inline-flex h-12 items-center gap-2 rounded-full px-7 text-sm font-bold"
                >
                  <span>{t.home.ctaWorkbench}</span>
                  <ArrowRight aria-hidden="true" className="size-4" />
                </a>
                <a
                  href="#examples"
                  onClick={(ev) => handleLink(ev, 'examples')}
                  className="inline-flex h-12 items-center gap-2 rounded-full border border-white/22 bg-white/8 px-6 text-sm font-semibold text-white transition-colors hover:border-cyan-300/60 hover:bg-white/14"
                >
                  <span>{t.home.ctaExamples}</span>
                </a>
              </div>
            </div>
          </div>
        </RevealSection>

        {/* 页脚 */}
        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-8 pb-6 text-xs text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-3">
            <span translate="no" className="font-display font-bold text-[var(--text-primary)]">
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
              href="#api"
              onClick={(ev) => handleLink(ev, 'api')}
              className="transition-colors hover:text-[var(--accent)]"
            >
              {t.nav.api}
            </a>
            <a
              href="#telemetry"
              onClick={(ev) => handleLink(ev, 'telemetry')}
              className="transition-colors hover:text-[var(--accent)]"
            >
              {t.nav.telemetry}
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
