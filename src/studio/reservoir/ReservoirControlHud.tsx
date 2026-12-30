/**
 * @file 金沙峡谷水库大坝实时水文调度控制台（ReservoirControlHud）。
 * 采用水电工程中控仪表台风格：顶部工况切换、中段校准水位标尺与 60 s 入/出库双曲线水文过程线、
 * 下段真实降雨气象控制（唯一蓄水驱动）及 5 孔独立弧形钢闸门与水电站启停调度。
 * 全部控件均为纯 React DOM/SVG UI 覆盖层，零地图几何绘制；严格支持中/英双语与深浅双主题。
 */

import { useState, type ReactElement } from 'react';
import {
  ChevronDown,
  ChevronUp,
  CloudLightning,
  CloudRain,
  Droplets,
  Gauge,
  RotateCcw,
  Waves,
  Wind,
  Zap,
} from 'lucide-react';
import {
  ELEV_CHECK_FLOOD_M,
  ELEV_DAM_CREST_M,
  ELEV_DEAD_LEVEL_M,
  ELEV_FLOOD_LIMIT_M,
  ELEV_NORMAL_POOL_M,
  ELEV_RIVERBED_M,
  ELEV_SPILLWAY_CREST_M,
  MAX_RAIN_INTENSITY_MMH,
  type FloodAlertLevel,
  type HydrographSample,
  type RainGradeLabel,
  type ReservoirScenarioPreset,
  type ReservoirTelemetry,
} from '../../packages/scene/src/reservoir/index.ts';
import type { StudioLocale } from '../types.ts';

/** 调度控制台回调接口。 */
export interface ReservoirControlHudProps {
  /** 当前界面语言（`'zh'` | `'en'`）。 */
  readonly locale: StudioLocale;
  /** 实时水文与水力学遥测快照。 */
  readonly telemetry: ReservoirTelemetry;
  /** 切换内置调度工况预设。 */
  readonly onSelectPreset: (preset: ReservoirScenarioPreset) => void;
  /** 重置仿真至当前工况初始水位与清空过程线。 */
  readonly onReset: () => void;
  /** 调整降雨强度（mm/h，0–220）。 */
  readonly onChangeRain: (mmPerHour: number) => void;
  /** 调整风速与风向。 */
  readonly onChangeWind: (speedMS: number, directionDeg: number) => void;
  /** 开关暴雨闪电特效。 */
  readonly onToggleLightning: (enabled: boolean) => void;
  /** 调整水文演进倍率（1×–600×）。 */
  readonly onChangeHydroTimeScale: (scale: number) => void;
  /** 统调全部 5 孔弧形钢闸门开度 `[0, 1]`。 */
  readonly onChangeAllGates: (opening01: number) => void;
  /** 独立调整单个泄洪闸孔开度 `[0, 1]`（同时驱动坝顶黄色门式启闭机移动至该孔）。 */
  readonly onChangeSingleGate: (gateIndex: number, opening01: number) => void;
  /** 开关坝后水电站深孔发电引水。 */
  readonly onToggleTurbine: (enabled: boolean) => void;
}

/** 四个内置工程调度工况预设的本地化文案定义。 */
const SCENARIO_PRESETS: readonly {
  readonly id: ReservoirScenarioPreset;
  readonly zh: string;
  readonly en: string;
  readonly hintZh: string;
  readonly hintEn: string;
}[] = [
  {
    id: 'rain-impound',
    zh: '降雨蓄水',
    en: 'Rain Impound',
    hintZh: '关闸拦截真实暴雨产汇流，水位库容稳步抬升',
    hintEn: 'Gates closed; realistic storm rainfall and runoff raise storage',
  },
  {
    id: 'flood-discharge',
    zh: '开闸泄洪',
    en: 'Spillway Flood',
    hintZh: '5 孔弧门大开挑流泄洪，消力池翻涌且尾水上涨',
    hintEn: 'All 5 radial gates open with flip-bucket jets and plunge-pool mist',
  },
  {
    id: 'balanced-dispatch',
    zh: '蓄泄调度',
    en: 'Flood Shaving',
    hintZh: '暴雨入库与中度泄洪发电协同削峰控位',
    hintEn: 'Storm inflow balanced against partial spillway and turbine release',
  },
  {
    id: 'clear-calm',
    zh: '晴天静蓄',
    en: 'Clear Calm',
    hintZh: '零降雨零入库、闸门全关，验证严格水量守恒',
    hintEn: 'Zero rain and zero inflow with closed gates to verify mass balance',
  },
];

/** 水文时钟加速倍率快捷档位。 */
const HYDRO_TIME_SCALES = [1, 60, 120, 300] as const;

/** 降雨等级标签中译英映射，保证英文模式零中文残留。 */
const RAIN_GRADE_EN: Readonly<Record<RainGradeLabel, string>> = {
  晴朗无雨: 'Clear',
  小雨: 'Light Rain',
  中雨: 'Moderate',
  大雨: 'Heavy Rain',
  暴雨: 'Storm',
  特大暴雨: 'Cloudburst',
};

/** 水位标尺关键工程特征高程刻度定义（m）。 */
const ELEVATION_MARKS: readonly {
  readonly elevM: number;
  readonly shortZh: string;
  readonly shortEn: string;
  readonly tone: 'muted' | 'cyan' | 'amber' | 'rose';
}[] = [
  { elevM: ELEV_DEAD_LEVEL_M, shortZh: '死', shortEn: 'Dead', tone: 'muted' },
  { elevM: ELEV_SPILLWAY_CREST_M, shortZh: '堰', shortEn: 'Crest', tone: 'cyan' },
  { elevM: ELEV_FLOOD_LIMIT_M, shortZh: '汛', shortEn: 'Limit', tone: 'amber' },
  { elevM: ELEV_NORMAL_POOL_M, shortZh: '正', shortEn: 'Norm', tone: 'cyan' },
  { elevM: ELEV_CHECK_FLOOD_M, shortZh: '校', shortEn: 'Check', tone: 'rose' },
];

/** SVG 实时水文过程线画布逻辑尺寸常量（仅 UI 仪表组件，非地图渲染）。 */
const HYDROGRAPH_W = 148;
const HYDROGRAPH_H = 44;

/**
 * 将高程海拔（m）归一化为标尺水平百分比 `[0, 100]`。
 *
 * @param elevM - 海拔高度（米）
 * @returns 百分比 `[0, 100]`
 */
function elevToPercent(elevM: number): number {
  const span = ELEV_DAM_CREST_M - ELEV_RIVERBED_M;
  if (span <= 0) return 0;
  return Math.max(0, Math.min(100, ((elevM - ELEV_RIVERBED_M) / span) * 100));
}

/**
 * 将防洪告警等级映射为双语徽章文本与色阶样式。
 *
 * @param alert - 防洪告警级别
 * @param locale - 当前语言
 * @returns 文本与样式类名
 */
function formatFloodAlert(
  alert: FloodAlertLevel,
  locale: StudioLocale,
): { readonly label: string; readonly className: string } {
  const isEn = locale === 'en';
  if (alert === 'check-flood') {
    return {
      label: isEn ? 'Check Flood' : '超校核水位',
      className: 'border-rose-400/50 bg-rose-500/20 text-rose-300',
    };
  }
  if (alert === 'flood-limit') {
    return {
      label: isEn ? 'Flood Limit' : '超汛限预警',
      className: 'border-amber-400/50 bg-amber-500/20 text-amber-300',
    };
  }
  return {
    label: isEn ? 'Normal' : '正常运行',
    className: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
  };
}

/**
 * 将 60 秒水文历史采样构造为双折线 SVG 路径（入库蓝色曲线 + 出库琥珀色曲线）。
 *
 * @param history - 历史水文采样序列
 * @returns 入库路径、出库路径与纵轴量程上限
 */
function buildHydrographPaths(history: readonly HydrographSample[]): {
  readonly inflowPath: string;
  readonly outflowPath: string;
  readonly yMaxM3s: number;
} {
  let maxFlow = 600;
  for (let i = 0; i < history.length; i++) {
    const s = history[i]!;
    if (s.inflowM3s > maxFlow) maxFlow = s.inflowM3s;
    if (s.outflowM3s > maxFlow) maxFlow = s.outflowM3s;
  }
  // 留出 12% 顶部余量，避免曲线顶贴上边框
  const yMax = Math.ceil((maxFlow * 1.12) / 100) * 100;
  const n = history.length;
  if (n === 0) {
    return { inflowPath: '', outflowPath: '', yMaxM3s: yMax };
  }

  const toPoint = (idx: number, val: number): string => {
    const x = n === 1 ? HYDROGRAPH_W : (idx / (n - 1)) * HYDROGRAPH_W;
    const y = HYDROGRAPH_H - 3 - (Math.max(0, val) / yMax) * (HYDROGRAPH_H - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  };

  const inPts: string[] = [];
  const outPts: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = history[i]!;
    inPts.push(toPoint(i, s.inflowM3s));
    outPts.push(toPoint(i, s.outflowM3s));
  }

  return {
    inflowPath: `M${inPts.join(' L')}`,
    outflowPath: `M${outPts.join(' L')}`,
    yMaxM3s: yMax,
  };
}

/**
 * 格式化库容体积：中文用“万 m³”，英文用“M m³”（百万立方米），避免中英混杂。
 *
 * @param storageM3 - 库容体积（m³）
 * @param locale - 当前语言
 * @returns 可读库容文本
 */
function formatStorageText(storageM3: number, locale: StudioLocale): string {
  if (locale === 'en') {
    return `${(storageM3 / 1_000_000).toFixed(2)} M m³`;
  }
  return `${Math.round(storageM3 / 10_000).toLocaleString('zh-CN')} 万 m³`;
}

/**
 * 渲染悬浮于工作台主视口左下角的水库大坝水文调度控制台。
 *
 * @param props - 实时水文遥测数据与调度控制回调
 * @returns 可折叠的水电调度仪表盘覆盖层
 * @example
 * <ReservoirControlHud locale="zh" telemetry={telemetry} ... />
 * @stability internal
 */
export function ReservoirControlHud(props: ReservoirControlHudProps): ReactElement {
  const { locale, telemetry } = props;
  const isEn = locale === 'en';
  const [collapsed, setCollapsed] = useState(false);

  const alertBadge = formatFloodAlert(telemetry.floodAlert, locale);
  const rainGradeLabel = isEn ? RAIN_GRADE_EN[telemetry.rainGrade] : telemetry.rainGrade;
  const levelPct = elevToPercent(telemetry.reservoirLevelM);
  const highWaterPct = elevToPercent(telemetry.highWaterMarkM);
  const storagePct = Math.round(telemetry.storageRatio * 100);
  const avgTargetGatePct = Math.round(
    (telemetry.gateTargetOpenings.reduce((acc, g) => acc + g, 0) / 5) * 100,
  );
  const hydrograph = buildHydrographPaths(telemetry.history);

  // 水位变化速率带正负号格式化，直观指示正在蓄水还是退水
  const rateSign = telemetry.levelRateMPerHydroHour > 0.005 ? '+' : '';
  const rateText = `${rateSign}${telemetry.levelRateMPerHydroHour.toFixed(2)} m/h`;
  const rateToneClass =
    telemetry.levelRateMPerHydroHour > 0.02
      ? 'text-sky-400'
      : telemetry.levelRateMPerHydroHour < -0.02
        ? 'text-amber-400'
        : 'text-[var(--text-muted)]';

  // 折叠态：单行高信息密度水文仪表胶囊，将 3D 大坝视口完全让渡给用户
  if (collapsed) {
    return (
      <section
        aria-label={isEn ? 'Reservoir dispatch console (collapsed)' : '水库水文调度台（已折叠）'}
        className="pointer-events-auto absolute bottom-10 left-3 z-20 flex items-center gap-2.5 rounded-lg border border-[var(--border-active)] bg-[var(--bg-toolbar)]/92 px-3 py-1.5 shadow-2xl backdrop-blur-xl"
      >
        <Waves aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-400" />
        <div className="flex items-center gap-2 font-mono text-[11.5px] tabular-nums">
          <span className="font-semibold text-[var(--text-primary)]">
            {telemetry.reservoirLevelM.toFixed(1)}&nbsp;m
          </span>
          <span className="text-[var(--border-active)]">|</span>
          <span className="text-sky-400">
            {Math.round(telemetry.rainIntensityMmH)}&nbsp;mm/h
          </span>
          <span className="text-[var(--border-active)]">|</span>
          <span className="text-amber-400">
            Q{Math.round(telemetry.totalOutflowM3s)}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          title={isEn ? 'Expand dispatch console' : '展开水库调度控制台'}
          aria-label={isEn ? 'Expand dispatch console' : '展开水库调度控制台'}
          className="ml-1 flex h-6 w-6 items-center justify-center rounded border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
        >
          <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label={isEn ? 'Jinsha Gorge reservoir dispatch console' : '金沙峡谷水库调度控制台'}
      className="pointer-events-auto absolute bottom-10 left-3 z-20 flex max-h-[calc(100%-96px)] w-[328px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-[var(--border-active)] bg-[var(--bg-toolbar)]/90 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.75)] backdrop-blur-xl"
    >
      {/* 顶栏：水电站调度台标识 + 防洪警戒状态 + 重置与折叠 */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-sky-400/35 bg-sky-500/15 text-sky-400">
            <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-[12.5px] font-semibold leading-tight text-[var(--text-primary)]">
              {isEn ? 'Jinsha Gorge Dispatch' : '金沙峡谷水库调度台'}
            </h2>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${alertBadge.className}`}
          >
            {alertBadge.label}
          </span>
          <button
            type="button"
            onClick={props.onReset}
            title={isEn ? 'Reset water level and hydrograph' : '重置水位与过程线'}
            aria-label={isEn ? 'Reset water level and hydrograph' : '重置水位与过程线'}
            className="flex h-6 w-6 items-center justify-center rounded border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw aria-hidden="true" className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            title={isEn ? 'Collapse console' : '折叠调度台'}
            aria-label={isEn ? 'Collapse console' : '折叠调度台'}
            className="flex h-6 w-6 items-center justify-center rounded border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
          >
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* 可滚动仪器主体（使用细线分割而非重复套娃卡片） */}
      <div className="divide-y divide-[var(--border)] overflow-y-auto overscroll-contain">
        {/* 1. 四工况快捷调度切换 */}
        <div className="grid grid-cols-4 gap-1 px-2.5 py-2">
          {SCENARIO_PRESETS.map((preset) => {
            const active = telemetry.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                title={isEn ? preset.hintEn : preset.hintZh}
                onClick={() => props.onSelectPreset(preset.id)}
                className={`rounded-md border px-1.5 py-1.5 text-center text-[11px] font-medium leading-tight transition-colors ${
                  active
                    ? preset.id === 'flood-discharge'
                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                      : 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-active)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isEn ? preset.en : preset.zh}
              </button>
            );
          })}
        </div>

        {/* 2. 核心水文遥测区：主水位读数 + 校准高程标尺 + 60s 入/出库双曲线 */}
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex items-start justify-between gap-2">
            {/* 左：库水位与库容 */}
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5 tabular-nums">
                <span className="font-mono text-[20px] font-bold leading-none text-[var(--text-primary)]">
                  {telemetry.reservoirLevelM.toFixed(2)}
                </span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">m</span>
                <span className={`font-mono text-[10.5px] font-medium ${rateToneClass}`}>
                  {rateText}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                <span>{formatStorageText(telemetry.storageM3, locale)}</span>
                <span className="text-[var(--accent)]">{storagePct}%</span>
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                {isEn ? 'Tailwater' : '下游尾水'} {telemetry.tailwaterLevelM.toFixed(1)}&nbsp;m
              </div>
            </div>

            {/* 右：60 秒双曲线水文过程线（青蓝入库 Q_in vs 琥珀出库 Q_out） */}
            <div className="shrink-0">
              <div className="rounded-md border border-[var(--border)] bg-[var(--bg-code)]/80 px-1.5 py-1">
                <svg
                  width={HYDROGRAPH_W}
                  height={HYDROGRAPH_H}
                  viewBox={`0 0 ${HYDROGRAPH_W} ${HYDROGRAPH_H}`}
                  role="img"
                  aria-label={isEn ? 'Inflow and outflow hydrograph' : '入库与出库实时水文过程线'}
                  className="block overflow-visible"
                >
                  <line
                    x1={0}
                    y1={HYDROGRAPH_H * 0.5}
                    x2={HYDROGRAPH_W}
                    y2={HYDROGRAPH_H * 0.5}
                    stroke="rgba(148,179,219,0.16)"
                    strokeDasharray="2 2"
                  />
                  {hydrograph.inflowPath && (
                    <path
                      d={hydrograph.inflowPath}
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth={1.6}
                      strokeLinejoin="round"
                    />
                  )}
                  {hydrograph.outflowPath && (
                    <path
                      d={hydrograph.outflowPath}
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth={1.6}
                      strokeLinejoin="round"
                    />
                  )}
                </svg>
                <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[9.5px] tabular-nums">
                  <span className="text-sky-400">
                    {isEn ? 'In' : '入'} {Math.round(telemetry.totalInflowM3s)}
                  </span>
                  <span className="text-amber-400">
                    {isEn ? 'Out' : '出'} {Math.round(telemetry.totalOutflowM3s)}
                  </span>
                  <span className="text-[var(--text-muted)]">m³/s</span>
                </div>
              </div>
            </div>
          </div>

          {/* 校准工程水位标尺（430 m 河床 → 575 m 坝顶，标定五大特征高程） */}
          <div>
            <div className="relative h-2.5 w-full overflow-hidden rounded-full border border-[var(--border)] bg-[var(--bg-code)]">
              {/* 退水消落带历史高水位印痕 */}
              {telemetry.drawdownWetness01 > 0.05 && highWaterPct > levelPct && (
                <div
                  className="absolute inset-y-0 bg-sky-900/60"
                  style={{ left: `${levelPct}%`, width: `${highWaterPct - levelPct}%` }}
                />
              )}
              {/* 当前实时库水位填充 */}
              <div
                className={`absolute inset-y-0 left-0 transition-[width] duration-150 ${
                  telemetry.floodAlert === 'check-flood'
                    ? 'bg-gradient-to-r from-sky-500 via-amber-400 to-rose-500'
                    : telemetry.floodAlert === 'flood-limit'
                      ? 'bg-gradient-to-r from-sky-500 to-amber-400'
                      : 'bg-gradient-to-r from-sky-600 to-cyan-400'
                }`}
                style={{ width: `${levelPct}%` }}
              />
              {/* 特征高程刻度刻线 */}
              {ELEVATION_MARKS.map((mark) => (
                <span
                  key={mark.elevM}
                  title={`${isEn ? mark.shortEn : mark.shortZh} ${mark.elevM} m`}
                  className={`absolute inset-y-0 w-[1.5px] ${
                    mark.tone === 'rose'
                      ? 'bg-rose-400/90'
                      : mark.tone === 'amber'
                        ? 'bg-amber-300/90'
                        : mark.tone === 'cyan'
                          ? 'bg-cyan-200/70'
                          : 'bg-slate-400/60'
                  }`}
                  style={{ left: `${elevToPercent(mark.elevM)}%` }}
                />
              ))}
            </div>
            <div className="mt-1 flex items-center justify-between font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums">
              {ELEVATION_MARKS.map((mark) => (
                <span key={mark.elevM}>
                  {isEn ? mark.shortEn : mark.shortZh}&nbsp;{mark.elevM}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* 3. 真实降雨与气象控制（蓄水 100% 由降雨产汇流驱动） */}
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
              <CloudRain aria-hidden="true" className="h-3.5 w-3.5 text-sky-400" />
              <span>{isEn ? 'Rainfall Impoundment' : '真实降雨蓄水'}</span>
            </div>
            <span className="rounded border border-sky-400/30 bg-sky-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300 tabular-nums">
              {rainGradeLabel} · {Math.round(telemetry.rainIntensityMmH)}&nbsp;mm/h
            </span>
          </div>

          {/* 降雨强度主滑块 */}
          <div className="space-y-1">
            <input
              id="reservoir-rain-slider"
              type="range"
              aria-label={isEn ? 'Rainfall intensity (mm/h)' : '降雨强度（mm/h）'}
              min={0}
              max={MAX_RAIN_INTENSITY_MMH}
              step={5}
              value={Math.round(telemetry.rainIntensityMmH)}
              onChange={(ev) => props.onChangeRain(Number(ev.target.value))}
              className="w-full accent-sky-400"
            />
            <div className="flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
              <span>
                {isEn ? 'Direct' : '库面直降'} {Math.round(telemetry.directRainInflowM3s)}
              </span>
              <span>
                {isEn ? 'Slope runoff' : '坡面汇流'} {Math.round(telemetry.slopeRunoffInflowM3s)}&nbsp;m³/s
              </span>
            </div>
          </div>

          {/* 风速 / 风向 / 闪电一行紧凑控制 */}
          <div className="grid grid-cols-12 items-center gap-2">
            <div className="col-span-5">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <Wind aria-hidden="true" className="h-3 w-3 text-[var(--text-muted)]" />
                  {isEn ? 'Wind' : '风速'}
                </span>
                <span className="font-mono">{telemetry.windSpeedMS.toFixed(0)}&nbsp;m/s</span>
              </div>
              <input
                type="range"
                aria-label={isEn ? 'Wind speed (m/s)' : '风速（m/s）'}
                min={0}
                max={20}
                step={1}
                value={Math.round(telemetry.windSpeedMS)}
                onChange={(ev) =>
                  props.onChangeWind(Number(ev.target.value), telemetry.windDirectionDeg)
                }
                className="mt-0.5 w-full accent-sky-400"
              />
            </div>

            <div className="col-span-5">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                <span>{isEn ? 'Dir' : '风向'}</span>
                <span className="font-mono">{Math.round(telemetry.windDirectionDeg)}°</span>
              </div>
              <input
                type="range"
                aria-label={isEn ? 'Wind direction (degrees)' : '风向（度）'}
                min={0}
                max={355}
                step={5}
                value={Math.round(telemetry.windDirectionDeg)}
                onChange={(ev) =>
                  props.onChangeWind(telemetry.windSpeedMS, Number(ev.target.value))
                }
                className="mt-0.5 w-full accent-sky-400"
              />
            </div>

            <div className="col-span-2 flex justify-end">
              <button
                type="button"
                aria-pressed={telemetry.lightningEnabled}
                title={isEn ? 'Toggle storm lightning' : '开关暴雨闪电'}
                aria-label={isEn ? 'Toggle storm lightning' : '开关暴雨闪电'}
                onClick={() => props.onToggleLightning(!telemetry.lightningEnabled)}
                className={`flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
                  telemetry.lightningEnabled
                    ? 'border-sky-400/70 bg-sky-500/20 text-sky-300'
                    : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <CloudLightning aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 水文演进时钟倍率（不改变 1× 实时视觉雨滴与水波） */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-[10.5px] text-[var(--text-secondary)]">
              {isEn ? 'Hydro clock' : '水文演进倍率'}
            </span>
            <div className="flex items-center gap-1">
              {HYDRO_TIME_SCALES.map((scale) => {
                const active = Math.round(telemetry.hydroTimeScale) === scale;
                return (
                  <button
                    key={scale}
                    type="button"
                    aria-pressed={active}
                    onClick={() => props.onChangeHydroTimeScale(scale)}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {scale}×
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4. 5 孔弧形钢闸门与坝后发电泄洪控制 */}
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
              <Droplets aria-hidden="true" className="h-3.5 w-3.5 text-amber-400" />
              <span>{isEn ? '5 Radial Spillway Gates' : '5 孔弧形闸门泄洪'}</span>
            </div>
            <div className="flex items-center gap-1">
              {(
                [
                  { val: 0, zh: '关', en: '0%' },
                  { val: 0.5, zh: '半', en: '50%' },
                  { val: 1, zh: '全', en: '100%' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.val}
                  type="button"
                  onClick={() => props.onChangeAllGates(btn.val)}
                  className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] transition-colors hover:border-amber-400/60 hover:text-amber-300"
                >
                  {isEn ? btn.en : btn.zh}
                </button>
              ))}
            </div>
          </div>

          {/* 5 孔总开度统调滑块 */}
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
              {isEn ? 'Master' : '总开度'}
            </span>
            <input
              type="range"
              aria-label={isEn ? 'Master opening for all 5 spillway gates' : '5 孔闸门统调总开度'}
              min={0}
              max={100}
              step={5}
              value={avgTargetGatePct}
              onChange={(ev) => props.onChangeAllGates(Number(ev.target.value) / 100)}
              className="flex-1 accent-amber-400"
            />
            <span className="w-8 shrink-0 text-right font-mono text-[10.5px] font-semibold text-amber-400 tabular-nums">
              {avgTargetGatePct}%
            </span>
          </div>

          {/* 5 孔独立闸门控制列（显示真实机械开度 + 瞬时流量，点击启闭并联动坝顶门机） */}
          <div className="grid grid-cols-5 gap-1.5">
            {telemetry.gateCurrentOpenings.map((curOpen, idx) => {
              const targetOpen = telemetry.gateTargetOpenings[idx] ?? 0;
              const qGate = telemetry.gateDischargesM3s[idx] ?? 0;
              const curPct = Math.round(curOpen * 100);
              const targetPct = Math.round(targetOpen * 100);
              const isOpen = targetOpen > 0.05;

              return (
                <div
                  key={idx}
                  className="flex flex-col items-center rounded-md border border-[var(--border)] bg-[var(--bg-elevated)]/80 px-1 py-1.5"
                >
                  <button
                    type="button"
                    aria-pressed={isOpen}
                    title={
                      isEn
                        ? `Toggle radial gate #${idx + 1} (${curPct}%)`
                        : `点击启闭 #${idx + 1} 弧形闸门（当前 ${curPct}%）`
                    }
                    onClick={() => props.onChangeSingleGate(idx, isOpen ? 0 : 1)}
                    className="flex w-full flex-col items-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
                  >
                    <span className="font-mono text-[10px] font-semibold text-[var(--text-primary)]">
                      #{idx + 1}
                    </span>
                    {/* 闸孔机械开度竖向液柱 */}
                    <div className="relative my-1 h-8 w-3.5 overflow-hidden rounded-sm border border-[var(--border)] bg-[var(--bg-code)]">
                      <div
                        className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-amber-500 to-sky-300 transition-[height] duration-150"
                        style={{ height: `${curPct}%` }}
                      />
                      {Math.abs(targetPct - curPct) > 3 && (
                        <span
                          className="absolute inset-x-0 h-[1.5px] bg-white/90"
                          style={{ bottom: `${targetPct}%` }}
                        />
                      )}
                    </div>
                  </button>
                  <input
                    type="range"
                    aria-label={isEn ? `Gate #${idx + 1} opening` : `#${idx + 1} 闸门开度`}
                    min={0}
                    max={100}
                    step={10}
                    value={targetPct}
                    onChange={(ev) => props.onChangeSingleGate(idx, Number(ev.target.value) / 100)}
                    className="h-2.5 w-full accent-amber-400"
                  />
                  <span className="mt-0.5 font-mono text-[9.5px] text-[var(--text-secondary)] tabular-nums">
                    {curPct}%
                  </span>
                  <span className="font-mono text-[9px] text-[var(--text-muted)] tabular-nums">
                    {Math.round(qGate)}
                  </span>
                </div>
              );
            })}
          </div>

          {/* 坝后水电站深孔发电引水开关 */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              aria-pressed={telemetry.turbineEnabled}
              onClick={() => props.onToggleTurbine(!telemetry.turbineEnabled)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                telemetry.turbineEnabled
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Zap aria-hidden="true" className="h-3 w-3" />
              <span>{isEn ? 'Powerhouse Turbine' : '深孔发电引水'}</span>
            </button>
            <div className="font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
              <span>{Math.round(telemetry.turbineOutflowM3s)}&nbsp;m³/s</span>
              <span className="mx-1.5 text-[var(--border-active)]">·</span>
              <span className="font-semibold text-emerald-400">
                {telemetry.hydropowerMW.toFixed(0)}&nbsp;MW
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
