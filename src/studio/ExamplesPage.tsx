/**
 * @file GIS-Forge 功能实验室（Sandcastle 交互示例中心）。
 * 提供目录检索、分类筛选、实时 WebGPU 舞台宿主、可编辑 TypeScript SDK 代码区与实时引擎日志；
 * 已验证通过的真实 WebGPU 工程案例注册在 `STUDIO_EXAMPLES` 中，支持一键试运行与跳转工作台。
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  Check,
  Code2,
  Compass,
  Copy,
  ExternalLink,
  FlaskConical,
  LoaderCircle,
  Play,
  RotateCcw,
  Search,
  Terminal,
} from 'lucide-react';
import { MapFull } from '../packages/preset-full/src/map-full.ts';
import {
  DamReservoirLayer,
  RESERVOIR_SITE_ORIGIN,
  type ReservoirScenarioPreset,
} from '../packages/scene/src/reservoir/index.ts';
import { addLocalEarth } from '../workbench-imagery.ts';
import { probeWebGPUAdapterInfo } from './telemetry-store.ts';
import type { StudioLocale, StudioSceneId } from './types.ts';

/** 功能实验室分类标签类型。 */
export type ExampleCategory = 'all' | 'view' | 'terrain' | 'vector' | 'analysis' | 'effects';

/** 控制台日志级别。 */
export type ExampleLogLevel = 'info' | 'ok' | 'warn';

/** 示例挂载上下文：向未来新增的真实 WebGPU 案例提供容器、日志和帧率回传接口。 */
export interface StudioExampleMountContext {
  /** WebGPU 画布挂载宿主容器。 */
  readonly container: HTMLDivElement;
  /** 向右侧控制台写入一行运行日志。 */
  readonly log: (level: ExampleLogLevel, text: string) => void;
  /** 更新舞台顶部实时 FPS 读数。 */
  readonly onFps: (fps: number) => void;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
}

/** 单个可运行示例标准契约（后续按需逐项新增并接入）。 */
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
  /** 引擎标识标签（如 `MapFull`、`Globe3D`、`Map2D`）。 */
  readonly engineBadge: string;
  /** 可选关联的工作台场景 ID（供“在工作台打开”跳转）。 */
  readonly workbenchScene?: StudioSceneId;
  /** 展示给开发者的 TypeScript 示例代码。 */
  readonly code: string;
  /** 挂载真实 WebGPU 示例并返回资源销毁清理函数。 */
  readonly mount: (ctx: StudioExampleMountContext) => Promise<() => void>;
}

/** 控制台单条日志记录。 */
interface ConsoleLogEntry {
  /** 日志序号。 */
  readonly id: number;
  /** 格式化时间戳（HH:MM:SS）。 */
  readonly time: string;
  /** 日志级别。 */
  readonly level: ExampleLogLevel;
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
  readonly onOpenInWorkbench: (sceneId?: StudioSceneId) => void;
}

/** 金沙峡谷水库大坝 Sandcastle 可复制 TypeScript SDK 示例代码。 */
const RESERVOIR_DAM_EXAMPLE_CODE = `// GIS-Forge Jinsha Gorge Reservoir & Dam (Native WebGPU + GPU Compute)
import { DamReservoirLayer, MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: document.getElementById('map')!,
  mode: '3d',
  center: [102.905, 27.223],
  zoom: 14.3,
  pitch: 56,
  bearing: 22,
});

// 100% realistic rainfall-driven impoundment + 5 rotating radial gates spillway discharge
const damLayer = new DamReservoirLayer({
  id: 'reservoir-dam-sim',
  initialPreset: 'rain-impound',
  initialLevelM: 526.0,
  hydroTimeScale: 120,
  onTelemetry: (snap) => {
    console.log(
      \`H=\${snap.reservoirLevelM.toFixed(2)}m | Rain=\${snap.rainIntensityMmH.toFixed(0)}mm/h | Qin=\${snap.totalInflowM3s.toFixed(0)} | Qout=\${snap.totalOutflowM3s.toFixed(0)} m3/s\`,
    );
  },
});

map.addCustomLayer(damLayer);
await map.ready();
await damLayer.whenReady();

// Switch to full 5-gate flip-bucket spillway flood release:
// damLayer.setPreset('flood-discharge');
// Or operate a single gate (#3) and move the crest gantry crane automatically:
// damLayer.setGateOpening(2, 0.85);`;

/**
 * 在功能实验室舞台内挂载金沙峡谷水库大坝原生 WebGPU 实时示例与轻量工况切换条。
 *
 * @param ctx - 功能实验室舞台挂载上下文
 * @returns 清理地图实例与工具条 DOM 的销毁函数
 */
async function mountReservoirDamExample(ctx: StudioExampleMountContext): Promise<() => void> {
  const isEn = ctx.locale === 'en';
  const map = new MapFull({
    container: ctx.container,
    mode: '3d',
    center: [RESERVOIR_SITE_ORIGIN[0], RESERVOIR_SITE_ORIGIN[1]],
    zoom: 14.3,
    pitch: 56,
    bearing: 22,
    maxPixelRatio: 2,
    accessibleTitle: isEn
      ? 'GIS-Forge Jinsha Gorge Reservoir & Dam Example'
      : 'GIS-Forge 金沙峡谷水库大坝交互示例',
  });
  addLocalEarth(map, import.meta.env.BASE_URL ?? '/');

  // 舞台左下角轻量工况切换控制条（纯 UI 按钮控件，不承担地图几何渲染）
  const controlsBar = document.createElement('div');
  controlsBar.style.cssText =
    'position:absolute;left:12px;bottom:12px;z-index:15;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;border-radius:10px;border:1px solid rgba(0,229,255,0.34);background:rgba(7,11,21,0.88);backdrop-filter:blur(12px);font-family:var(--font-mono,monospace);font-size:11px;color:#e2e8f0;';

  const readout = document.createElement('span');
  readout.style.cssText = 'margin-right:4px;color:#38bdf8;font-variant-numeric:tabular-nums;';
  readout.textContent = '526.0m';
  controlsBar.appendChild(readout);

  const presetButtons: { id: ReservoirScenarioPreset; btn: HTMLButtonElement }[] = [];
  const presetDefs: readonly { readonly id: ReservoirScenarioPreset; readonly zh: string; readonly en: string }[] = [
    { id: 'rain-impound', zh: '降雨蓄水', en: 'Rain Impound' },
    { id: 'flood-discharge', zh: '开闸泄洪', en: 'Spillway Flood' },
    { id: 'balanced-dispatch', zh: '蓄泄调度', en: 'Flood Shaving' },
    { id: 'clear-calm', zh: '晴天静蓄', en: 'Clear Calm' },
  ];

  const syncPresetStyles = (active: ReservoirScenarioPreset): void => {
    for (const entry of presetButtons) {
      const isAct = entry.id === active;
      entry.btn.style.background = isAct
        ? active === 'flood-discharge'
          ? 'rgba(245,158,11,0.25)'
          : 'rgba(0,229,255,0.2)'
        : 'rgba(14,22,39,0.9)';
      entry.btn.style.borderColor = isAct
        ? active === 'flood-discharge'
          ? 'rgba(251,191,36,0.75)'
          : 'rgba(0,229,255,0.75)'
        : 'rgba(148,179,219,0.22)';
      entry.btn.style.color = isAct ? '#f8fafc' : '#94a3b8';
    }
  };

  let lastLogSec = -5;
  const damLayer = new DamReservoirLayer({
    id: 'reservoir-dam-sim',
    initialPreset: 'rain-impound',
    initialLevelM: 526.0,
    hydroTimeScale: 120,
    onTelemetry: (snap) => {
      readout.textContent = `${snap.reservoirLevelM.toFixed(1)}m | R${Math.round(snap.rainIntensityMmH)} | Q${Math.round(snap.totalInflowM3s)}/${Math.round(snap.totalOutflowM3s)}`;
      if (snap.elapsedVisualSec - lastLogSec >= 4.0) {
        lastLogSec = snap.elapsedVisualSec;
        ctx.log(
          'info',
          isEn
            ? `H=${snap.reservoirLevelM.toFixed(2)} m | Rain=${Math.round(snap.rainIntensityMmH)} mm/h | Qin=${Math.round(snap.totalInflowM3s)} | Qout=${Math.round(snap.totalOutflowM3s)} m³/s`
            : `水位 ${snap.reservoirLevelM.toFixed(2)} m | 降雨 ${Math.round(snap.rainIntensityMmH)} mm/h | 入库 ${Math.round(snap.totalInflowM3s)} | 出库 ${Math.round(snap.totalOutflowM3s)} m³/s`,
        );
      }
    },
  });

  for (const def of presetDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = isEn ? def.en : def.zh;
    btn.style.cssText =
      'padding:4px 8px;border-radius:6px;border:1px solid rgba(148,179,219,0.22);background:rgba(14,22,39,0.9);color:#94a3b8;cursor:pointer;font-size:11px;font-weight:600;';
    btn.addEventListener('click', () => {
      damLayer.setPreset(def.id);
      syncPresetStyles(def.id);
      map.triggerRepaint();
      ctx.log(
        'ok',
        isEn ? `Switched dispatch mode to [${def.en}].` : `已切换水库调度工况为「${def.zh}」。`,
      );
    });
    presetButtons.push({ id: def.id, btn });
    controlsBar.appendChild(btn);
  }
  syncPresetStyles('rain-impound');
  ctx.container.appendChild(controlsBar);

  let frameCount = 0;
  let fpsEpoch = performance.now();
  const onRender = (): void => {
    frameCount += 1;
    const now = performance.now();
    if (now - fpsEpoch >= 700) {
      const fps = Math.round((frameCount * 1000) / (now - fpsEpoch));
      frameCount = 0;
      fpsEpoch = now;
      ctx.onFps(fps);
    }
  };
  map.on('render', onRender);

  map.addCustomLayer(damLayer);
  await map.ready();
  await damLayer.whenReady();
  ctx.log(
    'ok',
    isEn
      ? 'DamReservoirLayer compiled 7 Render + 2 Compute WebGPU pipelines.'
      : 'DamReservoirLayer 已完成 7 条 Render + 2 条 Compute WebGPU 管线编译。',
  );

  return () => {
    controlsBar.remove();
    try {
      map.remove();
    } catch {
      // 忽略已销毁实例清理异常
    }
  };
}

/**
 * 功能实验室示例注册表。
 * 每一项均为经过全链路验证的原生 WebGPU 可交互工程案例。
 */
export const STUDIO_EXAMPLES: readonly StudioExampleDefinition[] = [
  {
    id: 'reservoir-dam',
    category: 'effects',
    titleZh: '金沙峡谷水库大坝 · 降雨蓄水与泄洪',
    titleEn: 'Jinsha Gorge Dam · Rain Impoundment & Spillway',
    descZh:
      '参数化混凝土拱形重力坝、100% 真实降雨驱动 3D 雨丝/乌云/涟漪/坡面汇流蓄水，以及 5 孔可动弧形闸门挑流泄洪与水雾 WebGPU 实时仿真。',
    descEn:
      'Parametric concrete arch-gravity dam with rainfall-driven 3D rain streaks, storm clouds, water ripples, gully runoff impoundment, and 5 rotating radial gates with flip-bucket spillway jets and mist.',
    engineBadge: 'MapFull',
    workbenchScene: 'reservoir-dam',
    code: RESERVOIR_DAM_EXAMPLE_CODE,
    mount: mountReservoirDamExample,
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

/**
 * 从当前示例注册表中解析有效示例 ID；示例库为空时返回 `null`。
 *
 * @param id - 路由传入的示例 ID
 * @returns 匹配的示例 ID 或 `null`
 */
function resolveExampleId(id?: string): string | null {
  if (STUDIO_EXAMPLES.length === 0) return null;
  if (id && STUDIO_EXAMPLES.some((item) => item.id === id)) {
    return id;
  }
  return STUDIO_EXAMPLES[0]!.id;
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
  const isEn = locale === 'en';
  const stageRef = useRef<HTMLDivElement>(null);
  const logSeqRef = useRef(0);

  const [category, setCategory] = useState<ExampleCategory>('all');
  const [filterText, setFilterText] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    resolveExampleId(props.initialExampleId),
  );
  const [runNonce, setRunNonce] = useState(0);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [fps, setFps] = useState(0);
  const [copied, setCopied] = useState(false);
  const [logs, setLogs] = useState<ConsoleLogEntry[]>([]);

  const activeExample = useMemo<StudioExampleDefinition | null>(() => {
    if (!selectedId || STUDIO_EXAMPLES.length === 0) return null;
    return STUDIO_EXAMPLES.find((item) => item.id === selectedId) ?? STUDIO_EXAMPLES[0] ?? null;
  }, [selectedId]);

  const [editableCode, setEditableCode] = useState<string>(() => activeExample?.code ?? '');

  // 切换示例时同步更新代码区内容
  useEffect(() => {
    setEditableCode(activeExample?.code ?? '');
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
        item.descEn.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      );
    });
  }, [category, filterText]);

  const pushLog = (level: ExampleLogLevel, text: string): void => {
    logSeqRef.current += 1;
    setLogs((prev) => [
      ...prev.slice(-18),
      { id: logSeqRef.current, time: nowTimeLabel(), level, text },
    ]);
  };

  // 运行当前选中的注册示例；无示例时保持空载待命状态，零多余 GPU 资源占用
  useEffect(() => {
    const host = stageRef.current;
    if (!activeExample || !host) {
      setStatus('idle');
      setErrorMsg('');
      setFps(0);
      setLogs([]);
      return;
    }

    void probeWebGPUAdapterInfo();
    setStatus('loading');
    setErrorMsg('');
    setFps(0);
    setLogs([]);

    let mounted = true;
    let dispose: (() => void) | null = null;

    const bootTimer = window.setTimeout(() => {
      if (!mounted) return;
      if (typeof navigator === 'undefined' || !navigator.gpu) {
        setStatus('error');
        setErrorMsg(isEn ? 'WebGPU is unavailable in this browser.' : '当前环境不支持 WebGPU。');
        pushLog('warn', 'WebGPU adapter unavailable in current browser.');
        return;
      }

      pushLog(
        'info',
        isEn ? `Starting example [${activeExample.id}]…` : `启动示例 [${activeExample.id}]…`,
      );
      void activeExample
        .mount({
          container: host,
          locale,
          log: (level, text) => {
            if (mounted) pushLog(level, text);
          },
          onFps: (nextFps) => {
            if (mounted) setFps(nextFps);
          },
        })
        .then((cleanup) => {
          if (!mounted) {
            cleanup();
            return;
          }
          dispose = cleanup;
          setStatus('ready');
          pushLog(
            'ok',
            isEn ? `Example [${activeExample.id}] initialized.` : `示例 [${activeExample.id}] 初始化完成。`,
          );
        })
        .catch((err) => {
          if (!mounted) return;
          const msg = err instanceof Error ? err.message : String(err);
          setStatus('error');
          setErrorMsg(msg);
          pushLog('warn', isEn ? `Runtime error: ${msg}` : `运行异常: ${msg}`);
        });
    }, 30);

    return () => {
      mounted = false;
      window.clearTimeout(bootTimer);
      try {
        dispose?.();
      } catch {
        // 忽略清理阶段异常
      }
    };
  }, [activeExample, isEn, locale, runNonce]);

  const handleCopy = async (): Promise<void> => {
    if (!editableCode) return;
    try {
      await navigator.clipboard.writeText(editableCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const hasExamples = STUDIO_EXAMPLES.length > 0;

  return (
    <div className="orbital-mesh-bg flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] lg:flex-row">
      {/* 左侧示例目录 */}
      <aside
        aria-label={isEn ? 'Examples directory' : '示例目录'}
        className="flex w-full shrink-0 flex-col border-b border-[var(--border)] bg-[var(--bg-panel)]/90 backdrop-blur-md lg:h-full lg:w-[300px] lg:border-b-0 lg:border-r"
      >
        <div className="space-y-2.5 border-b border-[var(--border)] p-3">
          <div>
            <h1 className="font-display text-[14px] font-bold text-[var(--text-primary)]">
              {isEn ? 'Interactive WebGPU Examples Lab' : '功能实验室（Sandcastle）'}
            </h1>
            <p className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
              {isEn
                ? `${STUDIO_EXAMPLES.length} live WebGPU examples`
                : `共 ${STUDIO_EXAMPLES.length} 个在线示例`}
            </p>
          </div>

          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--text-muted)]"
            />
            <label htmlFor="examples-filter" className="sr-only">
              {isEn ? 'Filter examples' : '筛选示例'}
            </label>
            <input
              id="examples-filter"
              name="examples-filter"
              type="search"
              autoComplete="off"
              spellCheck={false}
              disabled={!hasExamples}
              value={filterText}
              onChange={(ev) => setFilterText(ev.target.value)}
              placeholder={isEn ? 'Filter examples…' : '筛选示例名称或关键词…'}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-55"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                aria-pressed={category === cat.id}
                onClick={() => setCategory(cat.id)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  category === cat.id
                    ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isEn ? cat.en : cat.zh}
              </button>
            ))}
          </div>
        </div>

        <div className="flex max-h-[210px] gap-2 overflow-x-auto overscroll-contain p-2.5 lg:max-h-none lg:flex-1 lg:flex-col lg:overflow-y-auto lg:overflow-x-hidden">
          {!hasExamples ? (
            <div
              aria-live="polite"
              className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg-elevated)]/60 px-4 py-8 text-center"
            >
              <span className="inline-flex size-9 items-center justify-center rounded-xl border border-[var(--border-active)] bg-[var(--accent-soft)] text-[var(--accent)]">
                <FlaskConical aria-hidden="true" className="size-4" />
              </span>
              <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                {isEn ? 'No examples yet (0)' : '暂无案例（0）'}
              </span>
              <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                {isEn
                  ? 'All preset cases have been cleared. New WebGPU cases will be built and added here on demand.'
                  : '预置案例已全部清空，后续将按需求逐项实现并接入真实 WebGPU 案例。'}
              </p>
            </div>
          ) : filteredExamples.length === 0 ? (
            <div
              aria-live="polite"
              className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--border)] px-3 py-6 text-center text-[12px] text-[var(--text-secondary)]"
            >
              <span>{isEn ? 'No matching examples found.' : '未找到匹配的示例。'}</span>
              <button
                type="button"
                onClick={() => {
                  setCategory('all');
                  setFilterText('');
                }}
                className="rounded-md border border-[var(--border-active)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
              >
                {isEn ? 'Reset filters' : '清空筛选条件'}
              </button>
            </div>
          ) : (
            filteredExamples.map((item) => {
              const active = activeExample?.id === item.id;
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
                      {isEn ? item.titleEn : item.titleZh}
                    </span>
                    <span
                      translate="no"
                      className="shrink-0 rounded bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent)]"
                    >
                      {item.engineBadge}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {isEn ? item.descEn : item.descZh}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* 右侧：实时 WebGPU 预览舞台 + 代码与控制台 */}
      <main
        aria-label={isEn ? 'Live example runner and code editor' : '实时示例舞台与代码编辑器'}
        className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12"
      >
        {/* 实时 WebGPU 舞台 */}
        <div className="relative flex min-h-[300px] flex-col bg-[#06090f] lg:col-span-7">
          <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-toolbar)]/90 px-3.5 py-2 backdrop-blur-md">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                {activeExample
                  ? isEn
                    ? activeExample.titleEn
                    : activeExample.titleZh
                  : isEn
                    ? 'WebGPU Example Stage'
                    : 'WebGPU 示例运行舞台'}
              </div>
              <div className="truncate text-[11px] text-[var(--text-muted)]">
                {activeExample
                  ? isEn
                    ? activeExample.descEn
                    : activeExample.descZh
                  : isEn
                    ? '0 cases registered — ready for upcoming examples'
                    : '当前已注册 0 个案例，等待按需新增示例'}
              </div>
            </div>
            <div className="ml-2 flex shrink-0 items-center gap-1.5">
              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--accent)] tabular-nums">
                {activeExample
                  ? fps > 0
                    ? `${fps}\u00A0FPS`
                    : 'WebGPU'
                  : isEn
                    ? '0 Cases'
                    : '0 案例'}
              </span>
              {activeExample?.workbenchScene && (
                <button
                  type="button"
                  onClick={() => props.onOpenInWorkbench(activeExample.workbenchScene!)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                >
                  <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>{isEn ? 'Open in Studio' : '在工作台打开'}</span>
                </button>
              )}
            </div>
          </div>

          <div ref={stageRef} className="relative flex-1 w-full">
            {!activeExample && (
              <div className="flex h-full w-full flex-col items-center justify-center gap-4 px-6 text-center">
                <span className="inline-flex size-14 items-center justify-center rounded-2xl border border-[var(--border-active)] bg-[var(--accent-soft)] text-[var(--accent)] shadow-[0_0_32px_-8px_var(--accent-glow)]">
                  <FlaskConical aria-hidden="true" className="size-6" />
                </span>
                <div className="max-w-sm space-y-1.5">
                  <h2 className="font-display text-base font-bold text-slate-100">
                    {isEn ? 'Examples Lab is Clean (0 Cases)' : '功能实验室当前案例数为 0'}
                  </h2>
                  <p className="text-xs leading-relaxed text-slate-400">
                    {isEn
                      ? 'All previous demo cases have been removed. Add new verified WebGPU cases whenever you are ready.'
                      : '原有预置案例已全部移除，后续按你的具体需求逐一构建并挂载至本实验室。'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => props.onOpenInWorkbench()}
                  className="btn-photonic inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold"
                >
                  <Compass aria-hidden="true" className="size-3.5" />
                  <span>{isEn ? 'Go to Live Studio' : '前往在线体验工作台'}</span>
                </button>
              </div>
            )}
          </div>

          {status === 'loading' && (
            <div
              aria-live="polite"
              className="absolute inset-0 top-12 z-10 flex flex-col items-center justify-center gap-2 bg-[#06090f]/85"
            >
              <LoaderCircle aria-hidden="true" className="h-7 w-7 animate-spin text-[#00e5ff]" />
              <span className="text-[12px] text-slate-200">
                {isEn ? 'Compiling WebGPU pipeline…' : '正在初始化 WebGPU 示例场景…'}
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
                disabled={!activeExample}
                onClick={() => setRunNonce((n) => n + 1)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-92 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Play aria-hidden="true" className="h-3 w-3" />
                <span>{isEn ? 'Re-run' : '重新运行'}</span>
              </button>
              <button
                type="button"
                disabled={!activeExample}
                onClick={() => setEditableCode(activeExample?.code ?? '')}
                title={isEn ? 'Reset code' : '重置示例代码'}
                aria-label={isEn ? 'Reset code' : '重置示例代码'}
                className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!editableCode}
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {copied ? (
                  <Check aria-hidden="true" className="h-3.5 w-3.5 text-[var(--success)]" />
                ) : (
                  <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                )}
                <span aria-live="polite">
                  {copied ? (isEn ? 'Copied' : '已复制') : isEn ? 'Copy' : '复制'}
                </span>
              </button>
            </div>
          </div>

          <textarea
            aria-label={isEn ? 'Example TypeScript source code' : '示例 TypeScript 源代码'}
            value={editableCode}
            disabled={!activeExample}
            onChange={(ev) => setEditableCode(ev.target.value)}
            placeholder={
              isEn
                ? '// 0 examples registered. Source code will appear here once new cases are added.'
                : '// 当前案例数为 0，新增案例后将在此展示对应 TypeScript 源码。'
            }
            spellCheck={false}
            className="flex-1 resize-none bg-[var(--bg-code)] p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed"
          />

          {/* 实时控制台输出 */}
          <div className="flex h-[170px] shrink-0 flex-col border-t border-[var(--border)] bg-[var(--bg-toolbar)]">
            <div className="flex items-center gap-1.5 border-b border-[var(--border)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
              <Terminal aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{isEn ? 'Live Engine Console' : '实时引擎运行日志'}</span>
            </div>
            <div
              aria-live="polite"
              className="flex-1 space-y-1 overflow-y-auto overscroll-contain px-3 py-2 font-mono text-[11px] tabular-nums"
            >
              {logs.length === 0 ? (
                <div className="text-[var(--text-muted)]">
                  {hasExamples
                    ? isEn
                      ? 'Waiting for engine output…'
                      : '等待运行输出…'
                    : isEn
                      ? 'Console idle (0 registered examples).'
                      : '控制台待命中（当前案例数为 0）。'}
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
