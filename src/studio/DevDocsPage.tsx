/**
 * @file GIS-Forge 开发者中心（DevDocsPage）。
 * 提供交互式 L6 预设包选型向导（Map2D / Map25D / Globe3D / MapFull）、
 * 可点击探索的 L0–L6 七层严格架构图谱、EP1–EP6 扩展点接入指南与 20 条核心工程规范速查。
 */

import { useState, type ReactElement } from 'react';
import {
  ArrowRight,
  Blocks,
  Check,
  Copy,
  Cpu,
  Layers,
  Package,
  ShieldCheck,
} from 'lucide-react';
import type { StudioLocale, StudioSceneId } from './types.ts';
import { HighlightedCodeBlock } from './home/InteractiveBentoWidgets.tsx';

/** 开发者中心 Props 契约。 */
export interface DevDocsPageProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 点击快速体验按钮进入在线工作台。 */
  readonly onOpenWorkbench: (sceneId: StudioSceneId) => void;
  /** 点击进入功能实验室。 */
  readonly onOpenExamples: () => void;
}

/** L6 预设包选型配置项。 */
interface PresetOption {
  readonly id: '2d' | '25d' | '3d' | 'full';
  readonly pkg: string;
  readonly className: string;
  readonly gzipTarget: string;
  readonly summaryZh: string;
  readonly summaryEn: string;
  readonly bestForZh: string;
  readonly bestForEn: string;
  readonly sceneId: StudioSceneId;
  readonly snippet: string;
}

const PRESET_OPTIONS: readonly PresetOption[] = [
  {
    id: '2d',
    pkg: '@gis-forge/preset-2d',
    className: 'Map2D',
    gzipTarget: '~120 KB gzip',
    summaryZh: '正交平面投影（bearing/pitch 固定为 0），极速矢量/栅格瓦片渲染与轻量包体。',
    summaryEn: 'Orthographic 2D planar projection with minimal Tree-Shakable bundle footprint.',
    bestForZh: '行政区划大屏、专题制图、移动 H5 轻量地图',
    bestForEn: 'Dashboards, thematic choropleths, lightweight mobile maps',
    sceneId: 'analysis',
    snippet: `import { Map2D } from '@gis-forge/preset-2d';

const map = new Map2D({
  container: document.getElementById('map')!,
  center: [116.3974, 39.9093],
  zoom: 12,
});
await map.ready();
map.addSource('poi', { type: 'geojson', data: '/data/poi.geojson' });
map.addLayer({ id: 'poi-dots', type: 'circle', source: 'poi', paint: { 'circle-color': '#38bdf8', 'circle-radius': 6 } });`,
  },
  {
    id: '25d',
    pkg: '@gis-forge/preset-25d',
    className: 'Map25D',
    gzipTarget: '~155 KB gzip',
    summaryZh: '透视倾斜相机（pitch 0～85°）、建筑拉伸 fill-extrusion、3D 网格与 GPU 拾取。',
    summaryEn: 'Perspective tilted camera (0–85° pitch), 3D fill-extrusion buildings, and async GPU picking.',
    bestForZh: '智慧城市建筑群、园区数字孪生、倾斜交通态势',
    bestForEn: 'Smart cities, 3D extruded buildings, tilted urban twins',
    sceneId: 'harbor',
    snippet: `import { Map25D } from '@gis-forge/preset-25d';

const map = new Map25D({
  container: document.getElementById('map')!,
  center: [121.495, 31.24],
  zoom: 15.2,
  pitch: 52,
  bearing: 24,
});
await map.ready();
const hits = await map.queryRenderedFeatures([400, 300]); // 异步 GPU Color-ID 拾取`,
  },
  {
    id: '3d',
    pkg: '@gis-forge/preset-3d',
    className: 'Globe3D',
    gzipTarget: '~195 KB gzip',
    summaryZh: 'WGS84 真椭球体、物理大气散射、体积云、极区无缝渲染与星历太阳阴影。',
    summaryEn: 'WGS84 ellipsoid globe with physical atmosphere, volumetric clouds, polar caps, and solar shadows.',
    bestForZh: '航空航天态势、全球气象云图、全球尺度三维地球',
    bestForEn: 'Aerospace tracking, global weather clouds, planetary visualization',
    sceneId: 'globe',
    snippet: `import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: document.getElementById('map')!,
  center: [116.3974, 39.9093],
  altitude: 16_000_000,
  atmosphere: true,
  skybox: true,
});
await globe.ready();
globe.setEffects({ clouds: { enabled: true, coverage: 0.35 } });
globe.setDateTime(new Date('2026-06-21T08:00:00Z'));`,
  },
  {
    id: 'full',
    pkg: '@gis-forge/preset-full',
    className: 'MapFull',
    gzipTarget: '~350 KB gzip',
    summaryZh: '单画布无缝融合 2D / 2.5D / 3D 球体变形、Quantized-Mesh GPU 地形与全套图层。',
    summaryEn: 'Single-surface morphing across 2D, 2.5D, and 3D globe with Quantized-Mesh GPU terrain.',
    bestForZh: '全功能 GIS 平台、宏观全球到微观建筑无缝贯通应用',
    bestForEn: 'Full-featured GIS platforms seamlessly spanning globe to street level',
    sceneId: 'huashan',
    snippet: `import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: document.getElementById('map')!,
  mode: '3d',
  center: [110.08, 34.485],
  zoom: 13.6,
  pitch: 52,
});
await map.ready();
map.addSource('dem', { type: 'cesium-terrain', url: 'https://your-terrain-service/' });
map.addLayer({ id: 'terrain', type: 'cesium-terrain', source: 'dem' });
map.setMode('25d', { duration: 950 });`,
  },
];

/** L0–L6 七层架构说明目录。 */
const ARCHITECTURE_LAYERS = [
  {
    level: 'L6',
    nameZh: '预设组装层 (Presets)',
    nameEn: 'Presets Assembly',
    packages: '@gis-forge/preset-2d, preset-25d, preset-3d, preset-full',
    ruleZh: '唯一组合根，仅通过各层公开入口组装 L0–L5，对外提供开箱即用的 Map2D / Map25D / Globe3D / MapFull。',
    ruleEn: 'Composition root assembling L0–L5 via public entrypoints into Map2D, Map25D, Globe3D, and MapFull.',
    highlightsZh: ['按需 Tree-Shaking', '零破坏性公共 API', '2D/2.5D/3D 单画布融合'],
    highlightsEn: ['On-Demand Tree-Shaking', 'Stable Public API', 'Unified 2D/2.5D/3D Surface'],
  },
  {
    level: 'L5',
    nameZh: '扩展机制层 (Extensions)',
    nameEn: 'Extension System',
    packages: '@gis-forge/extensions, interaction-draw/measure/select, postprocess-bloom/ssao/shadow, source-wmts/wms/wfs/pmtiles',
    ruleZh: '提供 EP1～EP6 六大扩展点，所有回调经 ExtensionLifecycle.safeExecute() 隔离错误（连续 5 次自动熔断禁用）。',
    ruleEn: 'Hosts EP1–EP6 extension points with automatic 5-fault circuit breaker isolation via ExtensionLifecycle.',
    highlightsZh: ['EP1 自定义图层', 'EP5 后处理链', '故障自动熔断隔离'],
    highlightsEn: ['EP1 Custom Layers', 'EP5 Post-Process Chain', 'Auto Fault Circuit-Breaker'],
  },
  {
    level: 'L4',
    nameZh: '场景与图层层 (Scene & Layers)',
    nameEn: 'Scene Graph & Layers',
    packages: '@gis-forge/scene, layer-tile-raster/vector, layer-geojson/terrain/3dtiles/heatmap/pointcloud, globe',
    ruleZh: '管理 SceneGraph、LayerManager、StyleEngine、MSDF 标注、FeatureState、反子午线裁剪与空间查询。',
    ruleEn: 'Manages SceneGraph, StyleEngine, MSDF labels, FeatureState, anti-meridian handling, and spatial queries.',
    highlightsZh: ['UnifiedLayer 统一绘制', 'Quantized-Mesh GPU 地形', 'MapLibre v8 样式兼容'],
    highlightsEn: ['UnifiedLayer Pipeline', 'Quantized-Mesh GPU Terrain', 'MapLibre v8 Style Spec'],
  },
  {
    level: 'L3',
    nameZh: '调度与相机层 (Runtime & Camera)',
    nameEn: 'Scheduler & Camera Runtime',
    packages: '@gis-forge/runtime, camera-2d/25d/3d, view-morph',
    ruleZh: '驱动 60 FPS FrameScheduler、SSE LOD 瓦片调度、WorkerPool 并行解码、双轨显存/内存预算与设备丢失恢复。',
    ruleEn: 'Drives FrameScheduler, SSE LOD tile scheduling, WorkerPool parallel decode, dual memory budgets, and GPU recovery.',
    highlightsZh: ['WorkerPool 并行解码', '指数退避重试', 'ViewMorph 无缝投影插值'],
    highlightsEn: ['WorkerPool Parallel Decode', 'Exponential Backoff Retry', 'ViewMorph Smooth Morphing'],
  },
  {
    level: 'L2',
    nameZh: '渲染管线层 (Render Graph & WGSL)',
    nameEn: 'RenderGraph & Shader Assembler',
    packages: '@gis-forge/gpu/l2, wgsl/{projection,geometry,style,feature,compute}',
    ruleZh: '模块化 ShaderAssembler 组装投影/几何/样式 WGSL、强制有限远平面 Reversed-Z 深度、RenderGraph 与 GPU Color-ID Picking。',
    ruleEn: 'Assembles modular WGSL shaders, enforces finite Reversed-Z depth, compiles FrameGraph passes, and runs GPU picking.',
    highlightsZh: ['模块化 ShaderAssembler', '有限远平面 Reversed-Z', 'Compute 剔除/排序/碰撞'],
    highlightsEn: ['Modular ShaderAssembler', 'Finite Reversed-Z Depth', 'Compute Cull / Sort / Collide'],
  },
  {
    level: 'L1',
    nameZh: 'GPU 资源管理层 (WebGPU Core)',
    nameEn: 'GPU Resource Management',
    packages: '@gis-forge/gpu/l1 (DeviceManager, SurfaceManager, BufferPool, TextureManager, GPUUploader)',
    ruleZh: '统一托管全部 GPUBuffer / GPUTexture 生命周期与三重缓冲 StagingRing（4MB×3），上层禁止直接调用 device.createBuffer。',
    ruleEn: 'Centralizes all GPUBuffer/GPUTexture pools, 4MB×3 StagingRing uploads, and GPU memory tracking.',
    highlightsZh: ['BufferPool 零泄漏池化', '动态纹理图集', '驱动差异 Workaround 探测'],
    highlightsEn: ['Zero-Leak BufferPool', 'Dynamic Texture Atlases', 'Driver Workaround Probing'],
  },
  {
    level: 'L0',
    nameZh: '基础数学与算法层 (Core)',
    nameEn: 'Math, Geo, Spatial Index & Types',
    packages: '@gis-forge/core, @gis-forge/analysis',
    ruleZh: '零外部运行时依赖：Column-Major 矩阵、Split-Double + RTC 高精度、WGS84 椭球测地线、R-Tree/Quadtree/KD-Tree 与 9 大空间分析算法。',
    ruleEn: 'Zero runtime deps: Column-Major math, Split-Double + RTC, WGS84 geodesics, spatial trees, and 9 analysis ops.',
    highlightsZh: ['热路径 fn(out,a,b) 零分配', 'Split-Double + RTC 防抖动', '全套自研空间分析'],
    highlightsEn: ['Zero-Alloc fn(out,a,b) Math', 'Split-Double + RTC Precision', '9 Built-in Analysis Modules'],
  },
] as const;

/** EP1–EP6 扩展点契约速查。 */
const EXTENSION_POINTS = [
  {
    id: 'EP1',
    name: 'Custom Layer',
    descZh: '通过 LayerPlugin 自描述协议向引擎注册自定义 WebGPU 渲染图层与自定义 Shader 模块。',
    descEn: 'Register custom WebGPU render layers and modular WGSL shaders via LayerPlugin.',
    snippet: `engine.registerPlugin({
  type: 'custom-wind-field',
  shaderModules: [windParticleWGSL],
  createLayer: (spec, ctx) => new WindFieldLayer(spec, ctx),
});`,
  },
  {
    id: 'EP2',
    name: 'Custom CRS / Projection',
    descZh: '向 L0 CoordinateSystem 注册自定义投影（如 GCJ-02、UTM、Lambert）及批量 Float64 转换管线。',
    descEn: 'Register custom CRS definitions (GCJ-02, UTM, Lambert) into L0 CoordinateSystem.',
    snippet: `coordinateSystem.register('EPSG:4490', {
  forward: (lon, lat, out) => { out[0] = lon; out[1] = lat; return out; },
  inverse: (x, y, out) => { out[0] = x; out[1] = y; return out; },
});`,
  },
  {
    id: 'EP3',
    name: 'Custom Style Expression',
    descZh: '扩展数据驱动样式求值表达式，供 StyleEngine 在 CPU 预编译并上传至 GPU Uniform。',
    descEn: 'Extend data-driven MapLibre-compatible style expressions compiled into GPU uniforms.',
    snippet: `styleEngine.registerExpression('aqi-color', (ctx, [aqi]) => {
  return aqi > 150 ? [0.94, 0.27, 0.27, 1] : [0.22, 0.74, 0.97, 1];
});`,
  },
  {
    id: 'EP4',
    name: 'Custom Interaction',
    descZh: '基于 InteractionManager 实现自定义手势、键盘快捷键与空间编辑状态机。',
    descEn: 'Implement custom pointer/keyboard spatial editing tools via InteractionManager.',
    snippet: `interactionManager.register('profile-tool', {
  onPointerDown: (ev, ctx) => ctx.screenToCartographic(ev.x, ev.y),
});`,
  },
  {
    id: 'EP5',
    name: 'Post-Process Pass',
    descZh: '通过 globe.extensions.registerPostProcess() 注册 HDR 后处理通道（Bloom / 体积云 / 阴影）。',
    descEn: 'Register HDR post-processing passes via globe.extensions.registerPostProcess().',
    snippet: `globe.extensions.registerPostProcess('custom-tone', () => ({
  id: 'custom-tone',
  execute: (encoder, target) => { /* WebGPU RenderPass */ },
}));`,
  },
  {
    id: 'EP6',
    name: 'Custom Data Source',
    descZh: '接入自定义瓦片/矢量/流式协议数据源，无缝复用 RequestScheduler 与 WorkerPool 解码。',
    descEn: 'Plug custom tile or streaming data sources directly into RequestScheduler and WorkerPool.',
    snippet: `sourceManager.registerType('custom-mvt', (spec, ctx) => new CustomTileSource(spec, ctx));`,
  },
] as const;

/**
 * 渲染开发者中心页面。
 *
 * @param props - 语言与跳转回调
 * @returns 开发者中心完整界面
 * @example <DevDocsPage locale="zh" onOpenWorkbench={...} onOpenExamples={...} />
 * @stability internal
 */
export function DevDocsPage(props: DevDocsPageProps): ReactElement {
  const { locale } = props;
  const [selectedPresetId, setSelectedPresetId] = useState<PresetOption['id']>('full');
  const [selectedLayerIdx, setSelectedLayerIdx] = useState<number>(0);
  const [selectedEpIdx, setSelectedEpIdx] = useState<number>(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const selectedPreset =
    PRESET_OPTIONS.find((p) => p.id === selectedPresetId) ?? PRESET_OPTIONS[3]!;
  const selectedLayer = ARCHITECTURE_LAYERS[selectedLayerIdx] ?? ARCHITECTURE_LAYERS[0]!;
  const selectedEp = EXTENSION_POINTS[selectedEpIdx] ?? EXTENSION_POINTS[0]!;

  const handleCopy = async (id: string, text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <main className="orbital-mesh-bg h-full w-full overflow-y-auto bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <div className="mx-auto max-w-6xl space-y-14 px-5 py-10 sm:px-8">
        {/* 页头 */}
        <header className="flex flex-col justify-between gap-4 border-b border-[var(--border)] pb-7 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <span className="inline-flex items-center rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--accent)]">
              {locale === 'en' ? 'Developer Documentation' : '开发者中心'}
            </span>
            <h1 className="mt-3 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              {locale === 'en'
                ? 'Build Native WebGPU GIS Apps in Minutes'
                : '选型、架构边界与扩展接入指南'}
            </h1>
            <p className="mt-2.5 text-[14px] leading-relaxed text-[var(--text-secondary)]">
              {locale === 'en'
                ? 'Choose the smallest Tree-Shakable L6 preset for your workload, inspect the strict L0–L6 architecture, and extend rendering or data layers safely through EP1–EP6.'
                : '按业务维度挑选最轻量的 L6 预设包，深入理解受脚本强校验的 L0–L6 七层架构，并通过 EP1–EP6 安全扩展图层、后处理与数据源。'}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={props.onOpenExamples}
              className="btn-photonic inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-[13px] font-bold"
            >
              <span>{locale === 'en' ? 'Open Examples Lab' : '打开功能实验室'}</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* 模块 1：L6 预设选型向导 */}
        <section className="space-y-5">
          <div className="flex items-center gap-2">
            <Package aria-hidden="true" className="h-5 w-5 text-[var(--accent)]" />
            <h2 className="font-display text-xl font-semibold">
              {locale === 'en' ? 'L6 Preset Selection Wizard' : 'L6 预设包按需选型'}
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--border)] sm:grid-cols-2 lg:grid-cols-4">
            {PRESET_OPTIONS.map((opt) => {
              const active = opt.id === selectedPreset.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedPresetId(opt.id)}
                  className={`p-4 text-left transition-colors ${
                    active
                      ? 'bg-[var(--accent-soft)]'
                      : 'bg-[var(--bg-panel)] hover:bg-[var(--bg-panel-hover)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span translate="no" className="font-mono text-[14px] font-semibold text-[var(--text-primary)]">
                      {opt.className}
                    </span>
                    <span
                      translate="no"
                      className="font-mono text-[11px] font-medium text-[var(--success)] tabular-nums"
                    >
                      {opt.gzipTarget}
                    </span>
                  </div>
                  <div translate="no" className="mt-1 font-mono text-[11px] text-[var(--accent)]">
                    {opt.pkg}
                  </div>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                    {locale === 'en' ? opt.summaryEn : opt.summaryZh}
                  </p>
                </button>
              );
            })}
          </div>

          {/* 选中预设详情 + 一键复制代码 */}
          <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
            <div className="flex flex-col justify-between gap-3 border-b border-[var(--border)] px-5 py-4 sm:flex-row sm:items-center">
              <div>
                <div className="flex items-center gap-2.5">
                  <span translate="no" className="font-mono text-[14px] font-semibold text-[var(--accent)]">
                    {selectedPreset.pkg}
                  </span>
                  <span
                    translate="no"
                    className="rounded bg-[var(--success)]/12 px-2 py-0.5 font-mono text-[11px] text-[var(--success)] tabular-nums"
                  >
                    {selectedPreset.gzipTarget}
                  </span>
                </div>
                <p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">
                  {locale === 'en' ? 'Recommended for: ' : '推荐适用场景：'}
                  <span className="text-[var(--text-primary)]">
                    {locale === 'en' ? selectedPreset.bestForEn : selectedPreset.bestForZh}
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy('preset', selectedPreset.snippet)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-active)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium transition-colors hover:border-[var(--accent)]"
                >
                  {copiedId === 'preset' ? (
                    <Check aria-hidden="true" className="h-3.5 w-3.5 text-[var(--success)]" />
                  ) : (
                    <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                  <span aria-live="polite">
                    {copiedId === 'preset'
                      ? locale === 'en'
                        ? 'Copied'
                        : '已复制'
                      : locale === 'en'
                        ? 'Copy Code'
                        : '复制代码'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => props.onOpenWorkbench(selectedPreset.sceneId)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92"
                >
                  <span>{locale === 'en' ? 'Try Live Scene' : '在线体验对应场景'}</span>
                  <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="bg-[var(--bg-code)]">
              <HighlightedCodeBlock code={selectedPreset.snippet} />
            </div>
          </div>
        </section>

        {/* 模块 2：L0–L6 七层严格架构浏览器 */}
        <section className="space-y-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers aria-hidden="true" className="h-5 w-5 text-[var(--accent)]" />
              <h2 className="font-display text-xl font-semibold">
                {locale === 'en'
                  ? 'Strict L0–L6 Seven-Layer Architecture'
                  : '严格 L0–L6 七层解耦架构'}
              </h2>
            </div>
            <span
              translate="no"
              className="hidden rounded border border-[var(--success)]/35 bg-[var(--success)]/10 px-2.5 py-1 font-mono text-[11px] text-[var(--success)] sm:inline"
            >
              npm run check:deps · 0 violations
            </span>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] lg:col-span-5">
              {ARCHITECTURE_LAYERS.map((layer, idx) => {
                const active = idx === selectedLayerIdx;
                return (
                  <button
                    key={layer.level}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedLayerIdx(idx)}
                    className={`flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)]'
                        : 'bg-[var(--bg-panel)] hover:bg-[var(--bg-panel-hover)]'
                    }`}
                  >
                    <span
                      translate="no"
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded font-mono text-[12px] font-semibold ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'bg-[var(--bg-elevated)] text-[var(--accent)]'
                      }`}
                    >
                      {layer.level}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {locale === 'en' ? layer.nameEn : layer.nameZh}
                      </div>
                      <div translate="no" className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                        {layer.packages}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-6 lg:col-span-7">
              <div className="space-y-4">
                <div className="flex items-center gap-2.5">
                  <span
                    translate="no"
                    className="rounded bg-[var(--accent)] px-2.5 py-0.5 font-mono text-[13px] font-semibold text-[var(--accent-ink)]"
                  >
                    {selectedLayer.level}
                  </span>
                  <h3 className="font-display text-[17px] font-semibold">
                    {locale === 'en' ? selectedLayer.nameEn : selectedLayer.nameZh}
                  </h3>
                </div>
                <div
                  translate="no"
                  className="rounded-md bg-[var(--bg-elevated)] px-3 py-2 font-mono text-[11.5px] text-[var(--accent)]"
                >
                  {selectedLayer.packages}
                </div>
                <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                  {locale === 'en' ? selectedLayer.ruleEn : selectedLayer.ruleZh}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {(locale === 'en' ? selectedLayer.highlightsEn : selectedLayer.highlightsZh).map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)]"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>

              <div className="mt-6 border-t border-[var(--border)] pt-4 text-[12.5px] text-[var(--text-secondary)]">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <ShieldCheck aria-hidden="true" className="h-4 w-4 text-[var(--success)]" />
                  <span>{locale === 'en' ? 'Dependency Boundary Rule' : '层级依赖硬规则'}</span>
                </div>
                <p className="mt-1.5 leading-relaxed">
                  {locale === 'en'
                    ? 'L1–L5 may only import same-layer, immediate lower-layer, or L0 core modules. No upward or circular imports are permitted; L6 composes L0–L5 via public exports only.'
                    : 'L1～L5 仅允许引用同层、直接下一层或 L0 基础包，严禁向上依赖与循环依赖；L0 不依赖任何上层；L6 仅通过各包公开入口组装。'}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 模块 3：EP1–EP6 扩展点与硬约束 */}
        <section className="space-y-5 pb-6">
          <div className="flex items-center gap-2">
            <Blocks aria-hidden="true" className="h-5 w-5 text-[var(--accent)]" />
            <h2 className="font-display text-xl font-semibold">
              {locale === 'en'
                ? 'EP1–EP6 Extension Points & Core Contracts'
                : 'EP1–EP6 扩展体系与核心工程契约'}
            </h2>
          </div>

          <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
            <div
              role="tablist"
              aria-label={locale === 'en' ? 'Extension points' : '扩展点列表'}
              className="flex flex-wrap gap-1 border-b border-[var(--border)] bg-[var(--bg-toolbar)] p-2.5"
            >
              {EXTENSION_POINTS.map((ep, idx) => (
                <button
                  key={ep.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === selectedEpIdx}
                  translate="no"
                  onClick={() => setSelectedEpIdx(idx)}
                  className={`rounded-md px-3 py-1.5 font-mono text-[12px] font-medium transition-colors ${
                    idx === selectedEpIdx
                      ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {ep.id} {ep.name}
                </button>
              ))}
            </div>

            <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
              <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                {locale === 'en' ? selectedEp.descEn : selectedEp.descZh}
              </p>
              <button
                type="button"
                onClick={() => void handleCopy('ep', selectedEp.snippet)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-active)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] transition-colors hover:border-[var(--accent)]"
              >
                {copiedId === 'ep' ? (
                  <Check aria-hidden="true" className="h-3.5 w-3.5 text-[var(--success)]" />
                ) : (
                  <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                )}
                <span aria-live="polite">
                  {copiedId === 'ep'
                    ? locale === 'en'
                      ? 'Copied'
                      : '已复制'
                    : locale === 'en'
                      ? 'Copy'
                      : '复制'}
                </span>
              </button>
            </div>

            <div className="bg-[var(--bg-code)]">
              <HighlightedCodeBlock code={selectedEp.snippet} />
            </div>
          </div>

          {/* 引擎 4 大底层硬契约（细线分栏） */}
          <div className="grid grid-cols-1 gap-6 pt-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                title: 'Finite Reversed-Z',
                descZh: '全场景强制有限远平面反向深度（clear=0.0, greater-equal），彻底消除远景 Z-Fighting。',
                descEn: 'Mandatory finite Reversed-Z depth (clear=0.0, greater-equal) eliminating Z-fighting.',
              },
              {
                title: 'Split-Double + RTC',
                descZh: 'ECEF 及 zoom ≥ 18 墨卡托自动启用高位/低位双精度拆分与相对中心坐标，消除抖动。',
                descEn: 'Split-Double + Relative-to-Center coordinates prevent vertex jitter at street zoom.',
              },
              {
                title: 'Async GPU Picking',
                descZh: 'queryRenderedFeatures 恒返回 Promise<Feature[]>，避免同步 GPU readback 阻塞渲染线程。',
                descEn: 'queryRenderedFeatures always resolves asynchronously via Color-ID GPU readback.',
              },
              {
                title: 'Zero Runtime Deps',
                descZh: '矩阵、投影、earcut、R-Tree、9 大空间分析与 MVT/Quantized-Mesh 解码 100% 自研。',
                descEn: 'Math, spatial trees, 9 analysis ops, and tile decoders built with zero external engine deps.',
              },
            ].map((item) => (
              <div key={item.title} className="border-t border-[var(--border-active)] pt-4">
                <div
                  translate="no"
                  className="flex items-center gap-2 font-mono text-[12.5px] font-semibold text-[var(--accent)]"
                >
                  <Cpu aria-hidden="true" className="h-4 w-4" />
                  <span>{item.title}</span>
                </div>
                <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                  {locale === 'en' ? item.descEn : item.descZh}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
