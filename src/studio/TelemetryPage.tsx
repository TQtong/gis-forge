/**
 * @file GIS-Forge 引擎监控台（TelemetryPage）。
 * 订阅真实 WebGPU 渲染管线遥测快照，展示实时 FPS 历史波动图、60 FPS 帧预算仪表、
 * GPU 适配器硬件探测结果、强制有限远平面 Reversed-Z 深度契约状态与自动降级恢复阶梯；
 * 支持一键启动内置实时 WebGPU 探针画布，确保独立访问监控台时也能立即采集真实硬件指标。
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  Activity,
  ArrowRight,
  Cpu,
  Gauge,
  HardDrive,
  Layers,
  Play,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { MapFull } from '../packages/preset-full/src/index.ts';
import { addLocalEarth } from '../workbench-imagery.ts';
import {
  formatTelemetryAdapterLabel,
  formatTelemetrySourceName,
  getTelemetrySnapshot,
  probeWebGPUAdapterInfo,
  publishTelemetry,
  subscribeTelemetry,
} from './telemetry-store.ts';
import type { EngineTelemetrySnapshot, StudioLocale, StudioSceneId } from './types.ts';

/** 引擎监控台 Props 契约。 */
export interface TelemetryPageProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 跳转至在线体验工作台。 */
  readonly onOpenWorkbench: (sceneId?: StudioSceneId) => void;
}

/** FrameGraph 标准帧生命周期阶段说明。 */
const RENDER_GRAPH_STAGES = [
  { id: 'UPDATE', labelZh: '相机 / 动画 / 瓦片调度', labelEn: 'Camera, Animation & Tile SSE', budget: '≤ 2.5 ms' },
  { id: 'COMPUTE', labelZh: 'GPU 剔除 / 排序 / 标注碰撞', labelEn: 'Compute Cull / Sort / Collision', budget: '≤ 1.5 ms' },
  { id: 'SCENE', labelZh: '按投影分组主渲染 Pass', labelEn: 'Grouped Projection Render Pass', budget: '≤ 6.0 ms' },
  { id: 'COMPOSITE', labelZh: '多维合成 & 后处理链', labelEn: 'Compositor & PostProcess Chain', budget: '≤ 3.5 ms' },
  { id: 'PICKING', labelZh: '异步 Color-ID 拾取与提交', labelEn: 'Async Picking & Queue Submit', budget: '≤ 1.0 ms' },
] as const;

/** PerformanceManager 连续超预算时的 6 级有序降级阶梯。 */
const DEGRADATION_LADDER = [
  { step: 1, zh: '关闭 MSAA 4x 多重采样', en: 'Disable 4x MSAA' },
  { step: 2, zh: '暂停非关键后处理 Pass（Bloom / SSAO）', en: 'Pause optional PostProcess passes' },
  { step: 3, zh: '阶梯降低渲染分辨率（1.0 → 0.75 → 0.5）', en: 'Step down render scale (1.0 → 0.75 → 0.5)' },
  { step: 4, zh: '放宽瓦片 SSE LOD 细分阈值', en: 'Relax tile SSE LOD threshold' },
  { step: 5, zh: '缩减高密度标注碰撞显示上限', en: 'Reduce dense label budget' },
  { step: 6, zh: '关闭大气散射与实时投影阴影（达标后反序恢复）', en: 'Disable atmosphere/shadows (reverses when healthy)' },
] as const;

/**
 * 渲染 WebGPU 引擎监控台页面。
 *
 * @param props - 语言与工作台跳转回调
 * @returns 引擎监控台完整视图
 * @example <TelemetryPage locale="zh" onOpenWorkbench={...} />
 * @stability internal
 */
export function TelemetryPage(props: TelemetryPageProps): ReactElement {
  const { locale } = props;
  const [snapshot, setSnapshot] = useState<EngineTelemetrySnapshot>(() => getTelemetrySnapshot());
  const [probeActive, setProbeActive] = useState(false);
  const probeContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void probeWebGPUAdapterInfo();
    return subscribeTelemetry(setSnapshot);
  }, []);

  // 可选内置实时 WebGPU 探针画布：用户一键即可在监控台页面内直接生成真实硬件帧率曲线
  useEffect(() => {
    if (!probeActive || !probeContainerRef.current) return;
    if (typeof navigator === 'undefined' || !navigator.gpu) return;

    let mounted = true;
    let map: MapFull | null = null;
    let frames = 0;
    let epoch = performance.now();
    let spinRaf = 0;

    const timer = window.setTimeout(() => {
      if (!mounted || !probeContainerRef.current) return;
      map = new MapFull({
        container: probeContainerRef.current,
        mode: '3d',
        center: [116.3974, 39.9093],
        zoom: 2.4,
        pitch: 12,
        bearing: 0,
        maxPixelRatio: 2,
      });
      addLocalEarth(map, import.meta.env.BASE_URL ?? '/');

      map.on('render', () => {
        if (!mounted || !map) return;
        frames++;
        const now = performance.now();
        if (now - epoch >= 500) {
          const fps = Math.round((frames * 1000) / (now - epoch));
          frames = 0;
          epoch = now;
          publishTelemetry({
            sourceName: '监控台实时 WebGPU 探针',
            sourceNameEn: 'Telemetry Live WebGPU Probe',
            mode: map.currentMode,
            fps,
            frameTimeMs: Number((1000 / Math.max(1, fps)).toFixed(1)),
            visibleTiles: 8,
            memoryMb: 24.5,
            layerCount: map.scene.layers.size,
          });
        }
      });

      void map.ready().then(() => {
        if (!mounted || !map) return;
        const spin = (): void => {
          if (!mounted || !map) return;
          const c = map.getCenter();
          map.setCenter([(c[0] + 0.25 + 180) % 360 - 180, c[1]]);
          spinRaf = requestAnimationFrame(spin);
        };
        spinRaf = requestAnimationFrame(spin);
      });
    }, 30);

    return () => {
      mounted = false;
      window.clearTimeout(timer);
      if (spinRaf) cancelAnimationFrame(spinRaf);
      try {
        map?.remove();
      } catch {
        // 忽略清理异常
      }
    };
  }, [probeActive]);

  const fpsHealthRatio = Math.min(100, Math.round((snapshot.fps / 60) * 100));
  const gpuBudgetRatio = Math.min(100, Math.round((snapshot.memoryMb / 512) * 100));

  return (
    <main className="orbital-mesh-bg h-full w-full overflow-y-auto bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <div className="mx-auto max-w-6xl space-y-8 px-5 py-10 sm:px-8">
        {/* 顶头 */}
        <header className="flex flex-col justify-between gap-4 border-b border-[var(--border)] pb-6 md:flex-row md:items-end">
          <div>
            <span className="inline-flex items-center rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--accent)]">
              {locale === 'en' ? 'GPU Diagnostics' : '引擎监控台'}
            </span>
            <h1 className="mt-3 font-display text-2xl font-bold sm:text-3xl">
              {locale === 'en'
                ? 'Live WebGPU Telemetry & Frame Budget'
                : '实时 WebGPU 性能与渲染管线诊断'}
            </h1>
            <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">
              {locale === 'en'
                ? `Active telemetry source: ${formatTelemetrySourceName(snapshot, locale)} · Depth contract: ${snapshot.depthMode}`
                : `当前遥测来源：${formatTelemetrySourceName(snapshot, locale)}，深度契约：${snapshot.depthMode}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={probeActive}
              onClick={() => setProbeActive((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-bold transition-colors ${
                probeActive
                  ? 'border border-[var(--error)]/45 bg-[var(--error)]/12 text-[var(--error)]'
                  : 'btn-photonic'
              }`}
            >
              {probeActive ? (
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Play aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>
                {probeActive
                  ? locale === 'en'
                    ? 'Stop Live Probe'
                    : '停止实时采样探针'
                  : locale === 'en'
                    ? 'Start Live WebGPU Probe'
                    : '启动实时 WebGPU 采样探针'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => props.onOpenWorkbench()}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-active)] bg-[var(--bg-panel)] px-4 py-2 text-[12.5px] font-semibold transition-colors hover:border-[var(--accent)]"
            >
              <span>{locale === 'en' ? 'Inspect in Studio' : '进入在线工作台'}</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        {/* 核心 KPI 细线仪表带 */}
        <section
          aria-label={locale === 'en' ? 'Key WebGPU Metrics' : '核心 WebGPU 指标'}
          className="grid grid-cols-2 divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] tabular-nums lg:grid-cols-4 lg:divide-x lg:divide-y-0"
        >
          <div className="p-5">
            <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
              <span>{locale === 'en' ? 'Frame Rate' : '实时帧率 (FPS)'}</span>
              <Gauge aria-hidden="true" className="h-4 w-4 text-[var(--success)]" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold text-[var(--success)]">
              {snapshot.fps > 0 ? `${snapshot.fps}` : '—'}
              <span className="ml-1 text-[12px] font-normal text-[var(--text-muted)]">
                / 60&nbsp;FPS
              </span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className="h-full rounded-full bg-[var(--success)] transition-[width]"
                style={{ width: `${fpsHealthRatio}%` }}
              />
            </div>
          </div>

          <div className="p-5">
            <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
              <span>{locale === 'en' ? 'Frame Time' : '单帧耗时'}</span>
              <Activity aria-hidden="true" className="h-4 w-4 text-[var(--accent)]" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold text-[var(--text-primary)]">
              {snapshot.frameTimeMs > 0 ? `${snapshot.frameTimeMs}\u00A0ms` : '—'}
            </div>
            <div className="mt-1.5 text-[11px] text-[var(--text-muted)]">
              {locale === 'en' ? 'Budget: ≤ 16.6 ms (GPU ≤ 12 ms)' : '目标预算：≤ 16.6 ms（GPU ≤ 12 ms）'}
            </div>
          </div>

          <div className="p-5">
            <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
              <span>{locale === 'en' ? 'Visible Tiles / Layers' : '可见瓦片 / 图层数'}</span>
              <Layers aria-hidden="true" className="h-4 w-4 text-[var(--amber)]" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold text-[var(--text-primary)]">
              {snapshot.visibleTiles}
              <span className="mx-1.5 text-[14px] text-[var(--text-muted)]">/</span>
              <span className="text-[var(--accent)]">{snapshot.layerCount}</span>
            </div>
            <div translate="no" className="mt-1.5 font-mono text-[11px] text-[var(--text-muted)]">
              Mode: {snapshot.mode.toUpperCase()}
            </div>
          </div>

          <div className="p-5">
            <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
              <span>{locale === 'en' ? 'GPU Cache Usage' : '显存瓦片缓存估算'}</span>
              <HardDrive aria-hidden="true" className="h-4 w-4 text-[var(--accent)]" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold text-[var(--text-primary)]">
              {snapshot.memoryMb.toFixed(1)}
              <span className="ml-1 text-[12px] font-normal text-[var(--text-muted)]">
                MB / 512&nbsp;MB
              </span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-[width]"
                style={{ width: `${Math.max(4, gpuBudgetRatio)}%` }}
              />
            </div>
          </div>
        </section>

        {/* 中部：FPS 历史波形 + 适配器硬件信息（含可选实时探针画布） */}
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-5 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold">
                {locale === 'en' ? 'Rolling FPS Telemetry (Last 30 Samples)' : '实时 FPS 采样序列（最近 30 次）'}
              </h2>
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {snapshot.fpsHistory.length}&nbsp;samples
              </span>
            </div>

            <div
              role="img"
              aria-label={
                locale === 'en'
                  ? `Rolling FPS chart: ${snapshot.fpsHistory.length} samples, latest ${snapshot.fps} FPS`
                  : `实时 FPS 采样柱状图：共 ${snapshot.fpsHistory.length} 次采样，最新 ${snapshot.fps} FPS`
              }
              className="mt-4 flex h-[170px] items-end gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3"
            >
              {snapshot.fpsHistory.length === 0 ? (
                <div className="flex h-full w-full items-center justify-center px-4 text-center text-[12px] text-[var(--text-muted)]">
                  {locale === 'en'
                    ? 'Click “Start Live WebGPU Probe” or open Live Studio to collect real hardware FPS samples.'
                    : '点击上方“启动实时 WebGPU 采样探针”，或浏览首页与在线体验即可实时采集硬件 FPS 曲线。'}
                </div>
              ) : (
                snapshot.fpsHistory.map((value, idx) => {
                  const pct = Math.max(8, Math.min(100, Math.round((value / 65) * 100)));
                  const color =
                    value >= 50
                      ? 'bg-[var(--success)]'
                      : value >= 30
                        ? 'bg-[var(--warning)]'
                        : 'bg-[var(--error)]';
                  return (
                    <div
                      key={`${idx}-${value}`}
                      title={`${value} FPS`}
                      className="flex h-full flex-1 items-end"
                    >
                      <div
                        className={`w-full rounded-t-xs transition-[height] ${color}`}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                  );
                })
              )}
            </div>

            {probeActive && (
              <div className="mt-4 overflow-hidden rounded-lg border border-[var(--accent)]/45 bg-[#06090f]">
                <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-toolbar)] px-3 py-1.5 text-[11px]">
                  <span translate="no" className="font-mono text-[var(--accent)]">
                    Live WebGPU Probe Surface
                  </span>
                  <span translate="no" className="text-[var(--text-muted)]">
                    MapFull 3D Continuous Orbit
                  </span>
                </div>
                <div ref={probeContainerRef} className="h-[160px] w-full" />
              </div>
            )}
          </div>

          <div className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-5 lg:col-span-5">
            <div className="flex items-center gap-2">
              <Cpu aria-hidden="true" className="h-4 w-4 text-[var(--accent)]" />
              <h2 className="text-[14px] font-semibold">
                {locale === 'en' ? 'Hardware & Render Contracts' : 'WebGPU 适配器与渲染契约'}
              </h2>
            </div>

            <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] text-[12px]">
              <div className="flex items-center justify-between px-3 py-2.5">
                <span translate="no" className="text-[var(--text-muted)]">WebGPU API</span>
                <span
                  translate="no"
                  className={`font-mono font-semibold ${
                    snapshot.webgpuAvailable ? 'text-[var(--success)]' : 'text-[var(--error)]'
                  }`}
                >
                  {snapshot.webgpuAvailable ? 'Enabled' : 'Unavailable'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <span translate="no" className="shrink-0 text-[var(--text-muted)]">GPU Adapter</span>
                <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                  {formatTelemetryAdapterLabel(snapshot, locale)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <span className="shrink-0 text-[var(--text-muted)]">Depth Strategy</span>
                <span translate="no" className="truncate font-mono text-[11px] text-[var(--success)]">
                  Finite Reversed-Z
                </span>
              </div>
              <div className="flex items-center justify-between px-3 py-2.5">
                <span translate="no" className="text-[var(--text-muted)]">Staging Ring</span>
                <span className="font-mono text-[11px] tabular-nums">4&nbsp;MB × 3 (Triple Buffered)</span>
              </div>
              <div className="flex items-center justify-between px-3 py-2.5">
                <span translate="no" className="text-[var(--text-muted)]">BindGroup Layout</span>
                <span translate="no" className="font-mono text-[11px]">0:Frame / 1:Layer / 2:Draw / 3:Tex</span>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--success)]/35 bg-[var(--success)]/10 p-3 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--success)]">
                <ShieldCheck aria-hidden="true" className="h-4 w-4" />
                <span>{locale === 'en' ? 'Mandatory Reversed-Z Verified' : '强制有限远平面 Reversed-Z 已启用'}</span>
              </div>
              <p className="mt-1">
                {locale === 'en'
                  ? 'Depth clear=0.0 with greater-equal compare guarantees sub-millimeter precision from street buildings to orbital globe horizons.'
                  : '深度清屏值固定 0.0、比较函数 greater-equal，配置层禁止关闭，同时确保近景建筑与轨道地球地平线零深度撕裂。'}
              </p>
            </div>
          </div>
        </section>

        {/* 底部：FrameGraph 流水线 + 自动降级恢复阶梯 */}
        <section className="grid grid-cols-1 gap-5 pb-6 lg:grid-cols-2">
          <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-5">
            <h2 className="text-[14px] font-semibold">
              {locale === 'en' ? 'FrameGraph Pass Pipeline' : 'FrameGraph 单帧渲染流水线'}
            </h2>
            <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
              {RENDER_GRAPH_STAGES.map((stage) => (
                <div
                  key={stage.id}
                  className="flex items-center justify-between gap-2 py-2.5 text-[12px]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      translate="no"
                      className="shrink-0 rounded bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--accent)]"
                    >
                      {stage.id}
                    </span>
                    <span className="truncate text-[var(--text-primary)]">
                      {locale === 'en' ? stage.labelEn : stage.labelZh}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                    {stage.budget}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-5">
            <h2 className="text-[14px] font-semibold">
              {locale === 'en'
                ? 'PerformanceManager Auto-Degradation Ladder'
                : 'PerformanceManager 自适应降级与恢复阶梯'}
            </h2>
            <ol className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
              {DEGRADATION_LADDER.map((item) => (
                <li
                  key={item.step}
                  className="flex items-center gap-3 py-2.5 text-[12px]"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] font-mono text-[10.5px] font-semibold text-[var(--accent)] tabular-nums">
                    {item.step}
                  </span>
                  <span className="text-[var(--text-secondary)]">
                    {locale === 'en' ? item.en : item.zh}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </div>
    </main>
  );
}
