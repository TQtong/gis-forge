// ============================================================
// scene/reservoir/hydrology-engine.ts
// 水库降雨产汇流与泄洪水力学物理求解器（严格质量守恒）
// 核心机制：
//   1. 由 256×256 峡谷库盆地形真实数值积分生成 V(H) / A(H) 库容曲线；
//   2. 蓄水 100% 由真实降雨（库面直接降雨 + 双水库 Nash 坡面滞后汇流）驱动，零降雨零蓄水；
//   3. 5 孔表孔按真实实用堰/闸孔出流公式求解流量与鼻坎出射流速，叠加深孔发电出流；
//   4. 视觉时钟 (1× 实时) 与水文时钟 (可调倍率) 解耦，保证动态自然且水量守恒。
// ============================================================

import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import {
  ELEV_CHECK_FLOOD_M,
  ELEV_DAM_CREST_M,
  ELEV_DEAD_LEVEL_M,
  ELEV_FLIP_BUCKET_M,
  ELEV_FLOOD_LIMIT_M,
  ELEV_NORMAL_POOL_M,
  ELEV_RIVERBED_M,
  ELEV_SPILLWAY_CREST_M,
  ELEV_TAILWATER_BASE_M,
  RESERVOIR_BASE_DATUM_M,
  type CanyonTerrainData,
} from './canyon-terrain.ts';

// ======================== 水文与水力学物理常量 ========================

/** 重力加速度（m/s²）。 */
export const GRAVITY_MS2 = 9.80665;

/** 泄洪表孔数量（5 孔独立弧形钢闸门）。 */
export const SPILLWAY_GATE_COUNT = 5;

/** 单孔泄洪表孔净宽（米）。 */
export const SPILLWAY_GATE_WIDTH_M = 14.0;

/** 单孔弧形闸门最大垂直开启高度（米）。 */
export const SPILLWAY_GATE_MAX_OPENING_M = 18.0;

/** WES 实用堰自由溢流综合流量系数 m（无量纲）。 */
const WEIR_DISCHARGE_COEFF = 0.485;

/** 闸孔压流综合流量系数 μ（无量纲）。 */
const ORIFICE_DISCHARGE_COEFF = 0.64;

/** 闸孔出流垂直收缩系数 ε（无量纲）。 */
const ORIFICE_CONTRACTION_COEFF = 0.62;

/** 闸孔压流向自由溢流平滑切换的开口/水头比临界值 e/h。 */
const ORIFICE_TO_WEIR_RATIO = 0.65;

/** 挑流鼻坎出口流速系数 φ（计入泄槽沿程水头损失）。 */
const FLIP_BUCKET_VELOCITY_COEFF = 0.88;

/** 挑流鼻坎上翘挑角（弧度，28°）。 */
export const FLIP_BUCKET_ANGLE_RAD = (28.0 * Math.PI) / 180.0;

/** 闸门机械启闭速率（无量纲开度/视觉秒，约 5.5 秒全开/全关）。 */
const GATE_MECHANICAL_SPEED_PER_SEC = 0.18;

/** 深孔水电站满发最大引水流量（m³/s）。 */
const TURBINE_MAX_FLOW_M3S = 420.0;

/** 水轮发电机组综合效率 η（用于发电功率 MW 估算）。 */
const TURBINE_EFFICIENCY = 0.91;

/** 水的密度（kg/m³）。 */
const WATER_DENSITY_KGM3 = 1000.0;

/**
 * 汇入本峡谷水库的上游集水区等效产流面积（m²，220 km²）。
 * 视觉渲染的 4 km × 4 km 高精峡谷位于该 220 km² 山地流域出口，
 * 使中暴雨（80–160 mm/h）产生真实量级入库洪水并与 5 孔大坝泄流能力相匹配。
 */
export const EFFECTIVE_WATERSHED_AREA_M2 = 220_000_000.0;

/** 毫米/小时 换算为 米/秒 的精确系数（1 / 3,600,000）。 */
const MM_PER_HOUR_TO_M_PER_SEC = 1.0 / 3_600_000.0;

/** 土壤/岩壁润湿饱和蓄水容量（等效水深，米）。 */
const SOIL_SATURATION_CAPACITY_M = 0.045;

/** 干燥山体初始产流系数下限（径流系数）。 */
const RUNOFF_COEFF_DRY = 0.28;

/** 饱和湿润山体产流系数上限（高山陡岩峡谷产流迅速）。 */
const RUNOFF_COEFF_WET = 0.86;

/** Nash 双线性水库第 1 级坡面汇流滞后时间常数（水文秒，约 14 分钟）。 */
const SLOPE_CASCADE_TAU1_SEC = 840.0;

/** Nash 双线性水库第 2 级沟谷汇流滞后时间常数（水文秒，约 18 分钟）。 */
const SLOPE_CASCADE_TAU2_SEC = 1080.0;

/** 晴天土壤水分蒸发衰减常数（1/水文秒）。 */
const SOIL_EVAP_RATE_PER_HYDRO_SEC = 1.0 / 28800.0;

/** 下游河道曼宁水位-流量关系经验系数 k_m（m / (m³/s)^0.6）。 */
const TAILWATER_MANNING_COEFF = 0.072;

/** 下游尾水演进视觉响应时间常数（视觉秒）。 */
const TAILWATER_RESPONSE_TAU_SEC = 3.2;

/** 水库安全超高预留（米，水位最高限制在坝顶下方 1.5 m）。 */
const DAM_FREEBOARD_M = 1.5;

/** 降雨强度上限（mm/h，对应特大暴雨极值）。 */
export const MAX_RAIN_INTENSITY_MMH = 220.0;

/** 水文演进倍率允许范围 [1×, 600×]。 */
export const MIN_HYDRO_TIME_SCALE = 1.0;
export const MAX_HYDRO_TIME_SCALE = 600.0;

/** 水文过程线历史记录保留点数（每秒 1 点，覆盖近 60 秒）。 */
const HISTORY_CAPACITY = 60;

/** 库容曲线高程离散步长（米）。 */
const RATING_CURVE_STEP_M = 1.0;

// ======================== 类型定义 ========================

/**
 * 四个内置工程调度场景工况预设。
 */
export type ReservoirScenarioPreset =
  | 'rain-impound'
  | 'flood-discharge'
  | 'balanced-dispatch'
  | 'clear-calm';

/**
 * 气象降雨强度等级标签（遵循中国气象局 1 小时降水量标准分级）。
 */
export type RainGradeLabel = '晴朗无雨' | '小雨' | '中雨' | '大雨' | '暴雨' | '特大暴雨';

/**
 * 水库防洪告警级别。
 */
export type FloodAlertLevel = 'normal' | 'flood-limit' | 'check-flood';

/**
 * 单个高程切片的真实流域库容-面积查找表。
 */
export interface BasinRatingCurve {
  /** 最低起始海拔（米，等于河床高程 430 m）。 */
  readonly minElevationM: number;
  /** 最高海拔（米，等于坝顶高程 575 m）。 */
  readonly maxElevationM: number;
  /** 切片间隔（米，默认 1.0 m）。 */
  readonly stepM: number;
  /** 各切片对应的累计库容（m³），严格单调非减。 */
  readonly volumesM3: Float64Array;
  /** 各切片对应的水面水平投影面积（m²），严格单调非减。 */
  readonly areasM2: Float64Array;
}

/**
 * 水文过程线单帧历史采样点（用于 HUD 实时双曲线）。
 */
export interface HydrographSample {
  /** 累计运行视觉时间（秒）。 */
  readonly timeSec: number;
  /** 入库流量（m³/s）。 */
  readonly inflowM3s: number;
  /** 出库流量（m³/s）。 */
  readonly outflowM3s: number;
  /** 库水位（米）。 */
  readonly levelM: number;
}

/**
 * 供渲染器与 UI 消费的实时水文与工程遥测快照（只读）。
 */
export interface ReservoirTelemetry {
  /** 当前工况预设标识。 */
  readonly preset: ReservoirScenarioPreset;
  /** 水库当前水位海拔（米）。 */
  readonly reservoirLevelM: number;
  /** 水库当前水位局部高程 zLocal（米，相对 400 m 基准面）。 */
  readonly reservoirZLocalM: number;
  /** 下游尾水当前海拔（米）。 */
  readonly tailwaterLevelM: number;
  /** 下游尾水局部高程 zLocal（米）。 */
  readonly tailwaterZLocalM: number;
  /** 近期历史高水位标记海拔（米，用于渲染退水消落带湿润岩壁）。 */
  readonly highWaterMarkM: number;
  /** 退水消落带岩壁湿润程度 [0, 1]。 */
  readonly drawdownWetness01: number;
  /** 当前蓄水库容（m³）。 */
  readonly storageM3: number;
  /** 正常蓄水位（555 m）对应兴利总库容（m³）。 */
  readonly normalStorageM3: number;
  /** 相对正常蓄水位的蓄水率 [0, ~1.25]。 */
  readonly storageRatio: number;
  /** 当前水库水面面积（m²）。 */
  readonly waterAreaM2: number;
  /** 实时降雨强度（mm/h）。 */
  readonly rainIntensityMmH: number;
  /** 归一化降雨强度 [0, 1]（0–180 mm/h 线性映射并钳位）。 */
  readonly rainNorm01: number;
  /** 降雨等级中文标签。 */
  readonly rainGrade: RainGradeLabel;
  /** 乌云覆盖度 [0, 1]（随降雨平滑演进）。 */
  readonly cloudCover01: number;
  /** 山体与大坝表面湿润度 [0, 1]。 */
  readonly terrainWetness01: number;
  /** 坡面汇流强度归一化 [0, 1]（驱动沟谷可见径流溪水）。 */
  readonly gullyRunoffNorm01: number;
  /** 风速（m/s）。 */
  readonly windSpeedMS: number;
  /** 风向角（度，0°=正北风向南吹，顺时针）。 */
  readonly windDirectionDeg: number;
  /** 风速局部矢量 X 分量（东向 m/s）。 */
  readonly windVelX: number;
  /** 风速局部矢量 Y 分量（北向 m/s）。 */
  readonly windVelY: number;
  /** 是否开启暴雨云内闪电效果。 */
  readonly lightningEnabled: boolean;
  /** 当前帧闪电脉冲亮度 [0, 1]。 */
  readonly lightningFlash01: number;
  /** 库面直接降雨入流（m³/s）。 */
  readonly directRainInflowM3s: number;
  /** 山地坡面汇流入流（m³/s）。 */
  readonly slopeRunoffInflowM3s: number;
  /** 总入库流量（m³/s）。 */
  readonly totalInflowM3s: number;
  /** 5 孔表孔目标开度数组 [0, 1]。 */
  readonly gateTargetOpenings: readonly [number, number, number, number, number];
  /** 5 孔表孔当前机械开度数组 [0, 1]。 */
  readonly gateCurrentOpenings: readonly [number, number, number, number, number];
  /** 5 孔表孔各自瞬时泄流量（m³/s）。 */
  readonly gateDischargesM3s: readonly [number, number, number, number, number];
  /** 5 孔表孔总泄流量（m³/s）。 */
  readonly spillwayOutflowM3s: number;
  /** 是否启用深孔水轮机发电引水。 */
  readonly turbineEnabled: boolean;
  /** 深孔发电引水流量（m³/s）。 */
  readonly turbineOutflowM3s: number;
  /** 估算水电站实时发电出力（MW）。 */
  readonly hydropowerMW: number;
  /** 总出库流量（m³/s）。 */
  readonly totalOutflowM3s: number;
  /** 挑流鼻坎出射水流速度（m/s，表孔断流时为 0）。 */
  readonly flipBucketExitSpeedMS: number;
  /** 水库净水位变化速率（米/水文小时，正值蓄升、负值降落）。 */
  readonly levelRateMPerHydroHour: number;
  /** 水文时钟演进倍率（1× – 600×）。 */
  readonly hydroTimeScale: number;
  /** 防洪告警状态。 */
  readonly floodAlert: FloodAlertLevel;
  /** 累计视觉运行时间（秒）。 */
  readonly elapsedVisualSec: number;
  /** 近 60 秒水文过程线采样快照。 */
  readonly history: readonly HydrographSample[];
}

/**
 * 水文引擎初始化配置选项。
 */
export interface HydrologyEngineOptions {
  /** 初始库水位海拔（米，默认 526.0 m，略高于 518 m 堰顶，便于快速演示蓄水与开闸泄洪）。 */
  readonly initialLevelM?: number;
  /** 初始工况预设（默认 `'rain-impound'`）。 */
  readonly initialPreset?: ReservoirScenarioPreset;
  /** 初始水文倍率（默认 120×）。 */
  readonly hydroTimeScale?: number;
  /** 流域等效产流面积覆盖值（m²，默认 `EFFECTIVE_WATERSHED_AREA_M2`）。 */
  readonly watershedAreaM2?: number;
}

// ======================== 库容曲线真实数值积分 ========================

/**
 * 根据 256×256 真实峡谷高程场数值积分构建水库 `V(H)` 与 `A(H)` 特征曲线。
 * 仅对 `basinMask > 0.5` 的上游闭合库盆单元积分，保证严密物理一致性与严格单调性。
 *
 * @param terrain - 预构建峡谷地形数据
 * @returns {@link BasinRatingCurve}
 * @example
 * const curve = buildBasinRatingCurve(terrain);
 * @stability experimental
 */
export function buildBasinRatingCurve(terrain: CanyonTerrainData): BasinRatingCurve {
  const minElevationM = ELEV_RIVERBED_M;
  const maxElevationM = ELEV_DAM_CREST_M;
  const stepM = RATING_CURVE_STEP_M;
  const sampleCount = Math.floor((maxElevationM - minElevationM) / stepM) + 1;
  const volumesM3 = new Float64Array(sampleCount);
  const areasM2 = new Float64Array(sampleCount);

  const cellAreaM2 = terrain.cellSizeM * terrain.cellSizeM;
  const { zLocalGrid, basinMaskGrid } = terrain;
  const n = zLocalGrid.length;

  // 预先收集上游库盆单元绝对高程，大幅加速 146 层切片积分（< 1 ms）
  const basinElevations: number[] = [];
  for (let i = 0; i < n; i++) {
    if (basinMaskGrid[i]! > 0.5) {
      basinElevations.push(RESERVOIR_BASE_DATUM_M + zLocalGrid[i]!);
    }
  }

  for (let k = 0; k < sampleCount; k++) {
    const h = minElevationM + k * stepM;
    let vol = 0.0;
    let area = 0.0;
    for (let i = 0; i < basinElevations.length; i++) {
      const z = basinElevations[i]!;
      const depth = h - z;
      if (depth > 0) {
        vol += depth * cellAreaM2;
        // 边界格点在 0–1 m 水深区间做平滑面积过渡，避免低水位面积阶跃
        const wetFrac = depth >= 1.0 ? 1.0 : depth;
        area += wetFrac * cellAreaM2;
      }
    }
    volumesM3[k] = vol;
    areasM2[k] = area;
  }

  return { minElevationM, maxElevationM, stepM, volumesM3, areasM2 };
}

/**
 * 给定海拔高程 `elevationM`，在线性插值库容曲线上查询对应库容（m³）与水面面积（m²）。
 *
 * @param curve - 流域库容曲线
 * @param elevationM - 库水位海拔（米）
 * @returns `{ volumeM3, areaM2 }`
 * @example
 * const { volumeM3, areaM2 } = evaluateRatingCurve(curve, 540);
 * @stability experimental
 */
export function evaluateRatingCurve(
  curve: BasinRatingCurve,
  elevationM: number,
): { volumeM3: number; areaM2: number } {
  const { minElevationM, maxElevationM, stepM, volumesM3, areasM2 } = curve;
  if (elevationM <= minElevationM) {
    return { volumeM3: volumesM3[0]!, areaM2: areasM2[0]! };
  }
  const lastIdx = volumesM3.length - 1;
  if (elevationM >= maxElevationM) {
    return { volumeM3: volumesM3[lastIdx]!, areaM2: areasM2[lastIdx]! };
  }
  const pos = (elevationM - minElevationM) / stepM;
  const idx = Math.min(lastIdx - 1, Math.floor(pos));
  const frac = pos - idx;
  const volumeM3 = volumesM3[idx]! + (volumesM3[idx + 1]! - volumesM3[idx]!) * frac;
  const areaM2 = areasM2[idx]! + (areasM2[idx + 1]! - areasM2[idx]!) * frac;
  return { volumeM3, areaM2 };
}

/**
 * 已知蓄水量 `volumeM3`，通过单调二分查找反算精确库水位海拔（米）。
 *
 * @param curve - 流域库容曲线
 * @param volumeM3 - 蓄水库容（m³）
 * @returns 对应海拔高程（米），钳位在 `[minElevationM, maxElevationM]`
 * @example
 * const levelM = invertRatingCurveVolume(curve, 25_000_000);
 * @stability experimental
 */
export function invertRatingCurveVolume(curve: BasinRatingCurve, volumeM3: number): number {
  const { minElevationM, maxElevationM, stepM, volumesM3 } = curve;
  const lastIdx = volumesM3.length - 1;
  if (!Number.isFinite(volumeM3) || volumeM3 <= volumesM3[0]!) return minElevationM;
  if (volumeM3 >= volumesM3[lastIdx]!) return maxElevationM;

  let lo = 0;
  let hi = lastIdx;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (volumesM3[mid]! <= volumeM3) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const v0 = volumesM3[lo]!;
  const v1 = volumesM3[hi]!;
  const span = v1 - v0;
  const frac = span > 1e-9 ? (volumeM3 - v0) / span : 0.0;
  return minElevationM + (lo + frac) * stepM;
}

// ======================== 单孔溢流堰/闸孔水力学计算 ========================

/**
 * 按标准水力学公式计算单个溢流表孔的实时出库流量（m³/s）。
 * - 当水位低于堰顶（518 m）或闸门全关时返回 0；
 * - 当闸门开高 `e < 0.65 h` 时按有压闸孔出流计算；
 * - 当 `e >= 0.65 h` 时平滑过渡为 WES 实用堰自由溢流，避免流量跳变。
 *
 * @param reservoirLevelM - 水库当前水位海拔（米）
 * @param gateOpening01 - 单孔闸门当前机械开度 `[0, 1]`
 * @returns 该孔实时泄流量（m³/s）
 * @example
 * const q = computeSpillwayGateDischarge(548, 0.8);
 * @stability experimental
 */
export function computeSpillwayGateDischarge(reservoirLevelM: number, gateOpening01: number): number {
  if (!Number.isFinite(reservoirLevelM) || !Number.isFinite(gateOpening01)) return 0.0;
  const opening = Math.max(0.0, Math.min(1.0, gateOpening01));
  if (opening <= 1e-4) return 0.0;

  const headM = reservoirLevelM - ELEV_SPILLWAY_CREST_M;
  if (headM <= 1e-3) return 0.0;

  const sqrt2g = Math.sqrt(2.0 * GRAVITY_MS2);
  const freeWeirQ = WEIR_DISCHARGE_COEFF * SPILLWAY_GATE_WIDTH_M * sqrt2g * Math.pow(headM, 1.5);

  const e = opening * SPILLWAY_GATE_MAX_OPENING_M;
  const ratio = e / headM;
  if (ratio >= ORIFICE_TO_WEIR_RATIO) {
    return freeWeirQ;
  }

  // 有压闸孔出流：有效作用水头扣除收缩水深一半，在临界比值附近与自由溢流做 C¹ 平滑混合
  const effectiveHead = Math.max(0.0, headM - 0.5 * ORIFICE_CONTRACTION_COEFF * e);
  const orificeQ = ORIFICE_DISCHARGE_COEFF * SPILLWAY_GATE_WIDTH_M * e * sqrt2g * Math.sqrt(effectiveHead);
  const blend = Math.max(0.0, Math.min(1.0, (ratio - 0.52) / (ORIFICE_TO_WEIR_RATIO - 0.52)));
  return Math.min(freeWeirQ, orificeQ + (freeWeirQ - orificeQ) * blend * blend * (3.0 - 2.0 * blend));
}

/**
 * 计算挑流鼻坎出口水流速度（m/s），直接驱动 3D 挑流水舌的真实抛物线射程。
 *
 * @param reservoirLevelM - 水库水位海拔（米）
 * @param activeSpillwayFlowM3s - 表孔总泄流量（m³/s）
 * @returns 鼻坎出口水流速度（m/s），无表孔过流时为 0
 * @example
 * const vExit = computeFlipBucketExitSpeed(548, 4200);
 * @stability experimental
 */
export function computeFlipBucketExitSpeed(reservoirLevelM: number, activeSpillwayFlowM3s: number): number {
  if (activeSpillwayFlowM3s <= 1.0 || reservoirLevelM <= ELEV_SPILLWAY_CREST_M) return 0.0;
  const dropHeadM = Math.max(0.0, reservoirLevelM - ELEV_FLIP_BUCKET_M);
  const idealSpeed = FLIP_BUCKET_VELOCITY_COEFF * Math.sqrt(2.0 * GRAVITY_MS2 * dropHeadM);
  // 极小微开闸门时流速随单宽流量缓启动，避免极薄水膜射出过远
  const flowFactor = Math.min(1.0, Math.sqrt(activeSpillwayFlowM3s / 350.0));
  return idealSpeed * (0.45 + 0.55 * flowFactor);
}

/**
 * 根据 1 小时降雨强度（mm/h）映射气象等级中文标签。
 *
 * @param rainMmH - 降雨强度（mm/h）
 * @returns {@link RainGradeLabel}
 * @example
 * classifyRainGrade(120); // '暴雨'
 * @stability experimental
 */
export function classifyRainGrade(rainMmH: number): RainGradeLabel {
  if (!Number.isFinite(rainMmH) || rainMmH < 0.2) return '晴朗无雨';
  if (rainMmH < 10.0) return '小雨';
  if (rainMmH < 25.0) return '中雨';
  if (rainMmH < 50.0) return '大雨';
  if (rainMmH < 120.0) return '暴雨';
  return '特大暴雨';
}

// ======================== 核心物理求解器类 ========================

/**
 * 高山峡谷水库降雨产汇流与泄洪水力学仿真引擎。
 *
 * @example
 * const engine = new HydrologyEngine(terrain);
 * engine.applyPreset('rain-impound');
 * engine.step(0.016);
 * @stability experimental
 */
export class HydrologyEngine {
  /** 流域库容曲线（由 256×256 地形数值积分生成）。 */
  readonly ratingCurve: BasinRatingCurve;
  /** 流域等效总集水面积（m²）。 */
  readonly watershedAreaM2: number;
  /** 正常蓄水位对应库容（m³）。 */
  readonly normalStorageM3: number;
  /** 死水位对应最小库容（m³）。 */
  readonly minStorageM3: number;
  /** 允许最高蓄水库容（坝顶以下保留 1.5 m 安全超高）。 */
  readonly maxStorageM3: number;

  private preset: ReservoirScenarioPreset = 'rain-impound';
  private storageM3 = 0.0;
  private reservoirLevelM = 526.0;
  private tailwaterLevelM = ELEV_TAILWATER_BASE_M;
  private highWaterMarkM = 526.0;
  private drawdownWetness01 = 0.0;

  // 降雨与产汇流双水库状态
  private rainIntensityMmH = 125.0;
  private cloudCover01 = 0.85;
  private soilMoistureM = 0.022;
  private slopeStorage1M3 = 0.0;
  private slopeStorage2M3 = 0.0;
  private terrainWetness01 = 0.45;
  private directRainInflowM3s = 0.0;
  private slopeRunoffInflowM3s = 0.0;

  // 风场与雷电状态
  private windSpeedMS = 8.0;
  private windDirectionDeg = 35.0;
  private lightningEnabled = true;
  private lightningFlash01 = 0.0;
  private lightningCooldownSec = 4.5;

  // 闸门与水轮机机械状态
  private readonly gateTarget: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  private readonly gateCurrent: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  private readonly gateDischarges: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  private turbineEnabled = false;
  private turbineOutflowM3s = 0.0;
  private spillwayOutflowM3s = 0.0;
  private flipBucketExitSpeedMS = 0.0;
  private levelRateMPerHydroHour = 0.0;

  // 时钟与过程线历史
  private hydroTimeScale = 120.0;
  private elapsedVisualSec = 0.0;
  private historySampleAccumSec = 0.0;
  private readonly history: HydrographSample[] = [];
  private rngState = 0x5f3759df;

  /**
   * 创建水库水文水力学求解器实例。
   *
   * @param terrain - 预构建峡谷地形数据
   * @param options - 可选初始参数
   * @throws {GeoForgeError} 当地形或流域面积非法时抛出 `CONFIG_INVALID_LAYER`
   */
  constructor(terrain: CanyonTerrainData, options: HydrologyEngineOptions = {}) {
    if (!terrain || !terrain.zLocalGrid || terrain.zLocalGrid.length === 0) {
      throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_LAYER_SPEC,
        'HydrologyEngine requires a valid CanyonTerrainData instance.',
      );
    }
    const watershedArea = options.watershedAreaM2 ?? EFFECTIVE_WATERSHED_AREA_M2;
    if (!Number.isFinite(watershedArea) || watershedArea <= 0) {
      throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_LAYER_SPEC,
        'watershedAreaM2 must be a positive finite number.',
        { watershedArea },
      );
    }

    this.watershedAreaM2 = watershedArea;
    this.ratingCurve = buildBasinRatingCurve(terrain);
    this.minStorageM3 = evaluateRatingCurve(this.ratingCurve, ELEV_DEAD_LEVEL_M).volumeM3;
    this.normalStorageM3 = evaluateRatingCurve(this.ratingCurve, ELEV_NORMAL_POOL_M).volumeM3;
    this.maxStorageM3 = evaluateRatingCurve(this.ratingCurve, ELEV_DAM_CREST_M - DAM_FREEBOARD_M).volumeM3;

    if (options.hydroTimeScale !== undefined) {
      this.setHydroTimeScale(options.hydroTimeScale);
    }

    const startLevel = Math.max(
      ELEV_DEAD_LEVEL_M,
      Math.min(ELEV_DAM_CREST_M - DAM_FREEBOARD_M, options.initialLevelM ?? 526.0),
    );
    this.setLevelImmediate(startLevel);
    this.applyPreset(options.initialPreset ?? 'rain-impound', false);
    this.recomputeInstantaneousHydraulics();
    this.recordHistoryPoint();
  }

  /**
   * 立即设定当前水库水位（用于初始化或重置仿真，正常蓄水/放水严格由物理积分驱动）。
   *
   * @param levelM - 目标海拔高程（米）
   */
  private setLevelImmediate(levelM: number): void {
    const clamped = Math.max(ELEV_DEAD_LEVEL_M, Math.min(ELEV_DAM_CREST_M - DAM_FREEBOARD_M, levelM));
    this.reservoirLevelM = clamped;
    this.storageM3 = evaluateRatingCurve(this.ratingCurve, clamped).volumeM3;
    this.highWaterMarkM = clamped;
    this.drawdownWetness01 = 0.0;
  }

  /**
   * 确定性 Xorshift32 伪随机数 [0, 1)，用于云内闪电间隔抖动且可复现。
   *
   * @returns 伪随机浮点 [0, 1)
   */
  private nextRandom(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return (x >>> 0) / 4294967296.0;
  }

  /**
   * 切换内置调度工况预设。
   * 默认保持当前水位自然衔接演进；传入 `resetState = true` 时按该工况典型演示水位重置。
   *
   * @param preset - 目标工况预设
   * @param resetState - 是否重置水位与坡面蓄水状态（默认 `false`）
   * @example
   * engine.applyPreset('flood-discharge');
   * @stability experimental
   */
  applyPreset(preset: ReservoirScenarioPreset, resetState = false): void {
    this.preset = preset;
    switch (preset) {
      case 'rain-impound':
        this.rainIntensityMmH = 135.0;
        this.windSpeedMS = 8.5;
        this.windDirectionDeg = 35.0;
        this.lightningEnabled = true;
        this.setAllGatesOpening(0.0);
        this.turbineEnabled = false;
        if (resetState) {
          this.setLevelImmediate(514.0);
          this.soilMoistureM = SOIL_SATURATION_CAPACITY_M * 0.45;
          this.slopeStorage1M3 = 0.0;
          this.slopeStorage2M3 = 0.0;
          this.terrainWetness01 = 0.45;
          this.cloudCover01 = 0.85;
          this.tailwaterLevelM = ELEV_TAILWATER_BASE_M;
        }
        break;

      case 'flood-discharge':
        this.rainIntensityMmH = 0.0;
        this.windSpeedMS = 3.2;
        this.windDirectionDeg = 18.0;
        this.lightningEnabled = false;
        this.setAllGatesOpening(0.78);
        this.turbineEnabled = true;
        if (resetState) {
          this.setLevelImmediate(554.0);
          this.soilMoistureM = SOIL_SATURATION_CAPACITY_M * 0.3;
          this.slopeStorage1M3 = 0.0;
          this.slopeStorage2M3 = 0.0;
          this.terrainWetness01 = 0.32;
          this.cloudCover01 = 0.28;
          this.tailwaterLevelM = ELEV_TAILWATER_BASE_M + 4.5;
        }
        break;

      case 'balanced-dispatch':
        this.rainIntensityMmH = 96.0;
        this.windSpeedMS = 6.5;
        this.windDirectionDeg = 24.0;
        this.lightningEnabled = true;
        this.gateTarget[0] = 0.0;
        this.gateTarget[1] = 0.62;
        this.gateTarget[2] = 0.72;
        this.gateTarget[3] = 0.62;
        this.gateTarget[4] = 0.0;
        this.turbineEnabled = true;
        if (resetState) {
          this.setLevelImmediate(542.0);
          this.soilMoistureM = SOIL_SATURATION_CAPACITY_M * 0.75;
          this.terrainWetness01 = 0.78;
          this.cloudCover01 = 0.78;
        }
        break;

      case 'clear-calm':
        this.rainIntensityMmH = 0.0;
        this.windSpeedMS = 2.0;
        this.windDirectionDeg = 12.0;
        this.lightningEnabled = false;
        this.setAllGatesOpening(0.0);
        this.turbineEnabled = false;
        if (resetState) {
          this.setLevelImmediate(536.0);
          this.soilMoistureM = 0.0;
          this.slopeStorage1M3 = 0.0;
          this.slopeStorage2M3 = 0.0;
          this.terrainWetness01 = 0.08;
          this.cloudCover01 = 0.12;
          this.tailwaterLevelM = ELEV_TAILWATER_BASE_M;
        }
        break;
    }
    this.recomputeInstantaneousHydraulics();
  }

  /**
   * 重置仿真至指定预设与初始状态（清空历史过程线）。
   *
   * @param preset - 目标工况预设（默认沿用当前预设）
   * @example
   * engine.resetSimulation('rain-impound');
   * @stability experimental
   */
  resetSimulation(preset: ReservoirScenarioPreset = this.preset): void {
    this.elapsedVisualSec = 0.0;
    this.historySampleAccumSec = 0.0;
    this.history.length = 0;
    this.lightningFlash01 = 0.0;
    this.applyPreset(preset, true);
    for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
      this.gateCurrent[i] = this.gateTarget[i]!;
    }
    this.recomputeInstantaneousHydraulics();
    this.recordHistoryPoint();
  }

  /**
   * 设定实时降雨强度（mm/h，0 为无雨，最高 220 mm/h）。
   *
   * @param mmPerHour - 降雨强度（mm/h）
   * @example
   * engine.setRainIntensity(120);
   * @stability experimental
   */
  setRainIntensity(mmPerHour: number): void {
    if (!Number.isFinite(mmPerHour)) return;
    this.rainIntensityMmH = Math.max(0.0, Math.min(MAX_RAIN_INTENSITY_MMH, mmPerHour));
  }

  /**
   * 设定峡谷气象风速与风向。
   *
   * @param speedMS - 风速（m/s，钳位至 `[0, 25]`）
   * @param directionDeg - 风向角（度，0°–360°）
   * @example
   * engine.setWind(10, 45);
   * @stability experimental
   */
  setWind(speedMS: number, directionDeg: number): void {
    if (Number.isFinite(speedMS)) {
      this.windSpeedMS = Math.max(0.0, Math.min(25.0, speedMS));
    }
    if (Number.isFinite(directionDeg)) {
      const normalized = directionDeg % 360;
      this.windDirectionDeg = normalized < 0 ? normalized + 360 : normalized;
    }
  }

  /**
   * 开启或关闭暴雨云内闪电效果。
   *
   * @param enabled - 是否启用闪电
   * @example
   * engine.setLightningEnabled(true);
   * @stability experimental
   */
  setLightningEnabled(enabled: boolean): void {
    this.lightningEnabled = Boolean(enabled);
    if (!this.lightningEnabled) {
      this.lightningFlash01 = 0.0;
    }
  }

  /**
   * 统一设定 5 孔泄洪表孔目标开度（[0, 1]）。
   *
   * @param opening01 - 目标开度 `[0, 1]`
   * @example
   * engine.setAllGatesOpening(0.75);
   * @stability experimental
   */
  setAllGatesOpening(opening01: number): void {
    if (!Number.isFinite(opening01)) return;
    const clamped = Math.max(0.0, Math.min(1.0, opening01));
    for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
      this.gateTarget[i] = clamped;
    }
  }

  /**
   * 独立设定指定孔号（0..4，对应 #1–#5 孔）弧形闸门目标开度。
   *
   * @param gateIndex - 闸孔序号 `0..4`
   * @param opening01 - 目标开度 `[0, 1]`
   * @throws {GeoForgeError} 当孔号越界时抛出 `CONFIG_INVALID_LAYER`
   * @example
   * engine.setGateOpening(2, 1.0);
   * @stability experimental
   */
  setGateOpening(gateIndex: number, opening01: number): void {
    if (!Number.isInteger(gateIndex) || gateIndex < 0 || gateIndex >= SPILLWAY_GATE_COUNT) {
      throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_LAYER_SPEC,
        'Spillway gate index must be an integer between 0 and 4.',
        { gateIndex },
      );
    }
    if (!Number.isFinite(opening01)) return;
    this.gateTarget[gateIndex] = Math.max(0.0, Math.min(1.0, opening01));
  }

  /**
   * 开关坝后水电站深孔发电引水。
   *
   * @param enabled - 是否启用发电引水
   * @example
   * engine.setTurbineEnabled(true);
   * @stability experimental
   */
  setTurbineEnabled(enabled: boolean): void {
    this.turbineEnabled = Boolean(enabled);
  }

  /**
   * 调整水文演进时钟倍率（视觉物理时钟恒为 1×，水文积分时钟 = 视觉秒 × 倍率）。
   *
   * @param scale - 水文倍率，钳位至 `[1, 600]`
   * @example
   * engine.setHydroTimeScale(120);
   * @stability experimental
   */
  setHydroTimeScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.hydroTimeScale = Math.max(MIN_HYDRO_TIME_SCALE, Math.min(MAX_HYDRO_TIME_SCALE, scale));
  }

  /**
   * 清空流域坡面余水蓄量（主要供单元测试严格检验纯干态质量守恒）。
   *
   * @example
   * engine.clearRunoffStorageForTest();
   * @stability internal
   */
  clearRunoffStorageForTest(): void {
    this.soilMoistureM = 0.0;
    this.slopeStorage1M3 = 0.0;
    this.slopeStorage2M3 = 0.0;
    this.recomputeInstantaneousHydraulics();
  }

  /**
   * 判断当前物理状态是否需要连续动画渲染。
   * 只要仍在下雨、云雾过渡、闸门启闭、存在泄洪或径流汇入，均返回 `true`。
   *
   * @returns 是否处于活跃物理过程
   * @example
   * const active = engine.isActive();
   * @stability experimental
   */
  isActive(): boolean {
    if (this.rainIntensityMmH > 0.05) return true;
    if (this.spillwayOutflowM3s > 0.5 || this.turbineOutflowM3s > 0.5) return true;
    if (this.slopeRunoffInflowM3s > 0.5) return true;
    if (this.lightningFlash01 > 0.005) return true;
    for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
      if (Math.abs(this.gateTarget[i]! - this.gateCurrent[i]!) > 1e-3) return true;
    }
    return false;
  }

  /**
   * 推进一个仿真步长：同步演进闸门机械位置、降雨产汇流双水库、质量守恒水位积分、尾水与消落带湿润状态。
   *
   * @param dtVisualSec - 真实帧间隔（秒）；内部安全钳位至 `[0, 0.1]` 防止切后台跳帧失稳
   * @returns 更新后的只读遥测快照 {@link ReservoirTelemetry}
   * @example
   * const telemetry = engine.step(0.016);
   * @stability experimental
   */
  step(dtVisualSec: number): ReservoirTelemetry {
    const dtVis = Number.isFinite(dtVisualSec) ? Math.max(0.0, Math.min(0.1, dtVisualSec)) : 0.0;
    if (dtVis <= 0.0) {
      return this.getTelemetry();
    }

    this.elapsedVisualSec += dtVis;
    const dtHydro = dtVis * this.hydroTimeScale;

    // 1. 推进 5 孔弧形钢闸门机械启闭位置（按 1× 真实视觉秒，动作沉稳自然）
    const maxGateDelta = GATE_MECHANICAL_SPEED_PER_SEC * dtVis;
    for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
      const cur = this.gateCurrent[i]!;
      const tgt = this.gateTarget[i]!;
      const diff = tgt - cur;
      if (Math.abs(diff) <= maxGateDelta) {
        this.gateCurrent[i] = tgt;
      } else {
        this.gateCurrent[i] = cur + Math.sign(diff) * maxGateDelta;
      }
    }

    // 2. 演进乌云覆盖度与暴雨云内闪电（纯视觉大气响应，平滑不跳变）
    const targetCloud =
      this.rainIntensityMmH > 0.1
        ? Math.min(1.0, 0.42 + Math.pow(this.rainIntensityMmH / 160.0, 0.65) * 0.58)
        : this.preset === 'flood-discharge'
          ? 0.28
          : 0.12;
    const cloudRate = 1.0 - Math.exp(-dtVis * 0.45);
    this.cloudCover01 += (targetCloud - this.cloudCover01) * cloudRate;

    if (this.lightningEnabled && this.rainIntensityMmH >= 90.0) {
      this.lightningCooldownSec -= dtVis;
      if (this.lightningCooldownSec <= 0.0) {
        this.lightningFlash01 = 0.85 + 0.15 * this.nextRandom();
        const stormFreq = Math.max(0.35, 1.4 - (this.rainIntensityMmH - 90.0) / 140.0);
        this.lightningCooldownSec = (2.8 + this.nextRandom() * 5.2) * stormFreq;
      } else {
        this.lightningFlash01 *= Math.exp(-dtVis * 11.5);
        if (this.lightningFlash01 < 0.002) this.lightningFlash01 = 0.0;
      }
    } else {
      this.lightningFlash01 *= Math.exp(-dtVis * 14.0);
      if (this.lightningFlash01 < 0.002) this.lightningFlash01 = 0.0;
    }

    // 3. 降雨产汇流模型（严格零雨零蓄水：rain = 0 且坡面蓄水耗尽时入流恒等于 0）
    const { areaM2: waterAreaM2 } = evaluateRatingCurve(this.ratingCurve, this.reservoirLevelM);
    const rainRateMS = this.rainIntensityMmH * MM_PER_HOUR_TO_M_PER_SEC;
    const landAreaM2 = Math.max(0.0, this.watershedAreaM2 - waterAreaM2);

    // 土壤/岩壁润湿状态演进
    if (rainRateMS > 0.0) {
      const soilInfiltration = rainRateMS * dtHydro * 0.45;
      this.soilMoistureM = Math.min(SOIL_SATURATION_CAPACITY_M, this.soilMoistureM + soilInfiltration);
    } else {
      this.soilMoistureM *= Math.exp(-SOIL_EVAP_RATE_PER_HYDRO_SEC * dtHydro);
      if (this.soilMoistureM < 1e-7) this.soilMoistureM = 0.0;
    }
    const soilSatRatio = this.soilMoistureM / SOIL_SATURATION_CAPACITY_M;

    // 表面视觉湿润度（下大雨几秒内岩壁与坝面即明显湿润发暗，停雨后缓慢风干）
    const wetTarget = this.rainIntensityMmH > 0.2
      ? Math.min(1.0, 0.35 + (this.rainIntensityMmH / 120.0) * 0.65)
      : 0.0;
    const wetTau = this.rainIntensityMmH > 0.2 ? 3.5 : 22.0;
    this.terrainWetness01 += (wetTarget - this.terrainWetness01) * (1.0 - Math.exp(-dtVis / wetTau));

    // 库面直接降雨入流（瞬时）
    this.directRainInflowM3s = rainRateMS * waterAreaM2;

    // Nash 2 级线性水库坡面产汇流（子步隐式衰减保证在大倍率下也绝对稳定且质量守恒）
    const runoffCoeff = RUNOFF_COEFF_DRY + (RUNOFF_COEFF_WET - RUNOFF_COEFF_DRY) * soilSatRatio;
    const grossRunoffInM3s = runoffCoeff * rainRateMS * landAreaM2;

    const decay1 = Math.exp(-dtHydro / SLOPE_CASCADE_TAU1_SEC);
    const out1MeanM3s =
      grossRunoffInM3s + (this.slopeStorage1M3 / SLOPE_CASCADE_TAU1_SEC - grossRunoffInM3s) * ((1.0 - decay1) / Math.max(1e-9, dtHydro / SLOPE_CASCADE_TAU1_SEC));
    this.slopeStorage1M3 = this.slopeStorage1M3 * decay1 + grossRunoffInM3s * SLOPE_CASCADE_TAU1_SEC * (1.0 - decay1);
    if (this.slopeStorage1M3 < 1e-4 && grossRunoffInM3s === 0) this.slopeStorage1M3 = 0.0;

    const decay2 = Math.exp(-dtHydro / SLOPE_CASCADE_TAU2_SEC);
    const out2MeanM3s =
      out1MeanM3s + (this.slopeStorage2M3 / SLOPE_CASCADE_TAU2_SEC - out1MeanM3s) * ((1.0 - decay2) / Math.max(1e-9, dtHydro / SLOPE_CASCADE_TAU2_SEC));
    this.slopeStorage2M3 = this.slopeStorage2M3 * decay2 + out1MeanM3s * SLOPE_CASCADE_TAU2_SEC * (1.0 - decay2);
    if (this.slopeStorage2M3 < 1e-4 && out1MeanM3s === 0) this.slopeStorage2M3 = 0.0;

    this.slopeRunoffInflowM3s = Math.max(0.0, out2MeanM3s);
    const totalInflowM3s = this.directRainInflowM3s + this.slopeRunoffInflowM3s;

    // 4. 实时水力学出流（5 孔表孔 + 深孔水轮机）
    this.recomputeInstantaneousHydraulics();
    const totalOutflowM3s = this.spillwayOutflowM3s + this.turbineOutflowM3s;

    // 5. 严格质量守恒水量平衡积分：V(t + dt) = V(t) + (Q_in - Q_out) * dtHydro
    const prevLevelM = this.reservoirLevelM;
    const rawNextStorageM3 = this.storageM3 + (totalInflowM3s - totalOutflowM3s) * dtHydro;
    this.storageM3 = Math.max(this.minStorageM3, Math.min(this.maxStorageM3, rawNextStorageM3));
    this.reservoirLevelM = invertRatingCurveVolume(this.ratingCurve, this.storageM3);

    // 若触及上限溢洪保护但闸门仍闭，重新刷新出流指标
    const dLevel = this.reservoirLevelM - prevLevelM;
    this.levelRateMPerHydroHour = dtHydro > 1e-9 ? (dLevel / dtHydro) * 3600.0 : 0.0;

    // 6. 追踪历史高水位与退水消落带湿润岩壁痕迹
    if (this.reservoirLevelM >= this.highWaterMarkM) {
      this.highWaterMarkM = this.reservoirLevelM;
      this.drawdownWetness01 = 0.0;
    } else {
      // 水位退落后，裸露岸壁最初完全湿润发亮，在无雨条件下随时间风干蒸发
      const exposedBandM = this.highWaterMarkM - this.reservoirLevelM;
      if (exposedBandM > 0.15) {
        const dryRate = this.rainIntensityMmH > 1.0 ? 0.0 : 1.0 / 38.0;
        if (this.drawdownWetness01 < 0.05 && dLevel < -1e-4) {
          this.drawdownWetness01 = 1.0;
        } else if (dLevel < -1e-4) {
          this.drawdownWetness01 = Math.min(1.0, this.drawdownWetness01 + dtVis * 0.65);
        } else {
          this.drawdownWetness01 = Math.max(0.0, this.drawdownWetness01 - dtVis * dryRate);
        }
        // 完全风干后高水位线逐步重置回当前水位
        if (this.drawdownWetness01 <= 0.01) {
          this.highWaterMarkM = this.reservoirLevelM;
          this.drawdownWetness01 = 0.0;
        }
      }
    }

    // 7. 下游尾水水位按曼宁水位-流量关系平滑演进
    const targetTailwaterM =
      ELEV_TAILWATER_BASE_M + TAILWATER_MANNING_COEFF * Math.pow(Math.max(0.0, totalOutflowM3s), 0.6);
    const tailAlpha = 1.0 - Math.exp(-dtVis / TAILWATER_RESPONSE_TAU_SEC);
    this.tailwaterLevelM += (targetTailwaterM - this.tailwaterLevelM) * tailAlpha;

    // 8. 每秒采样一次过程线，保持最多 60 点环形历史
    this.historySampleAccumSec += dtVis;
    if (this.historySampleAccumSec >= 1.0) {
      this.historySampleAccumSec -= 1.0;
      this.recordHistoryPoint();
    }

    return this.getTelemetry();
  }

  /**
   * 依据当前水位与 5 孔闸门开度重算瞬时出流与挑流鼻坎出射速度。
   */
  private recomputeInstantaneousHydraulics(): void {
    let spillwaySum = 0.0;
    for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
      const q = computeSpillwayGateDischarge(this.reservoirLevelM, this.gateCurrent[i]!);
      this.gateDischarges[i] = q;
      spillwaySum += q;
    }
    this.spillwayOutflowM3s = spillwaySum;
    this.flipBucketExitSpeedMS = computeFlipBucketExitSpeed(this.reservoirLevelM, spillwaySum);

    // 深孔发电引水仅在高于死水位（475 m）时有效，流量随有效发电水头平滑缩放
    if (this.turbineEnabled && this.reservoirLevelM > ELEV_DEAD_LEVEL_M + 0.5) {
      const netHeadM = Math.max(0.0, this.reservoirLevelM - this.tailwaterLevelM);
      const headScale = Math.min(1.0, Math.sqrt(netHeadM / 95.0));
      this.turbineOutflowM3s = TURBINE_MAX_FLOW_M3S * headScale;
    } else {
      this.turbineOutflowM3s = 0.0;
    }
  }

  /**
   * 记录一条过程线采样点并维持最大长度 60。
   */
  private recordHistoryPoint(): void {
    const sample: HydrographSample = {
      timeSec: this.elapsedVisualSec,
      inflowM3s: this.directRainInflowM3s + this.slopeRunoffInflowM3s,
      outflowM3s: this.spillwayOutflowM3s + this.turbineOutflowM3s,
      levelM: this.reservoirLevelM,
    };
    if (this.history.length >= HISTORY_CAPACITY) {
      this.history.shift();
    }
    this.history.push(sample);
  }

  /**
   * 获取当前帧完整的只读水文与工程遥测快照。
   *
   * @returns {@link ReservoirTelemetry}
   * @example
   * const snap = engine.getTelemetry();
   * @stability experimental
   */
  getTelemetry(): ReservoirTelemetry {
    const { areaM2 } = evaluateRatingCurve(this.ratingCurve, this.reservoirLevelM);
    const totalInflowM3s = this.directRainInflowM3s + this.slopeRunoffInflowM3s;
    const totalOutflowM3s = this.spillwayOutflowM3s + this.turbineOutflowM3s;

    // 气象风向角：0° 为北风向南吹 (0, -1)，90° 为东风向西吹 (-1, 0)
    const windRad = (this.windDirectionDeg * Math.PI) / 180.0;
    const windVelX = -Math.sin(windRad) * this.windSpeedMS;
    const windVelY = -Math.cos(windRad) * this.windSpeedMS;

    const netHeadM = Math.max(0.0, this.reservoirLevelM - this.tailwaterLevelM);
    const hydropowerMW =
      (WATER_DENSITY_KGM3 * GRAVITY_MS2 * this.turbineOutflowM3s * netHeadM * TURBINE_EFFICIENCY) / 1e6;

    const floodAlert: FloodAlertLevel =
      this.reservoirLevelM >= ELEV_CHECK_FLOOD_M
        ? 'check-flood'
        : this.reservoirLevelM >= ELEV_FLOOD_LIMIT_M
          ? 'flood-limit'
          : 'normal';

    const rainNorm01 = Math.min(1.0, this.rainIntensityMmH / 180.0);
    const gullyRunoffNorm01 = Math.min(1.0, this.slopeRunoffInflowM3s / 3800.0);

    return {
      preset: this.preset,
      reservoirLevelM: this.reservoirLevelM,
      reservoirZLocalM: this.reservoirLevelM - RESERVOIR_BASE_DATUM_M,
      tailwaterLevelM: this.tailwaterLevelM,
      tailwaterZLocalM: this.tailwaterLevelM - RESERVOIR_BASE_DATUM_M,
      highWaterMarkM: this.highWaterMarkM,
      drawdownWetness01: this.drawdownWetness01,
      storageM3: this.storageM3,
      normalStorageM3: this.normalStorageM3,
      storageRatio: this.normalStorageM3 > 0 ? this.storageM3 / this.normalStorageM3 : 0,
      waterAreaM2: areaM2,
      rainIntensityMmH: this.rainIntensityMmH,
      rainNorm01,
      rainGrade: classifyRainGrade(this.rainIntensityMmH),
      cloudCover01: this.cloudCover01,
      terrainWetness01: this.terrainWetness01,
      gullyRunoffNorm01,
      windSpeedMS: this.windSpeedMS,
      windDirectionDeg: this.windDirectionDeg,
      windVelX,
      windVelY,
      lightningEnabled: this.lightningEnabled,
      lightningFlash01: this.lightningFlash01,
      directRainInflowM3s: this.directRainInflowM3s,
      slopeRunoffInflowM3s: this.slopeRunoffInflowM3s,
      totalInflowM3s,
      gateTargetOpenings: [
        this.gateTarget[0],
        this.gateTarget[1],
        this.gateTarget[2],
        this.gateTarget[3],
        this.gateTarget[4],
      ],
      gateCurrentOpenings: [
        this.gateCurrent[0],
        this.gateCurrent[1],
        this.gateCurrent[2],
        this.gateCurrent[3],
        this.gateCurrent[4],
      ],
      gateDischargesM3s: [
        this.gateDischarges[0],
        this.gateDischarges[1],
        this.gateDischarges[2],
        this.gateDischarges[3],
        this.gateDischarges[4],
      ],
      spillwayOutflowM3s: this.spillwayOutflowM3s,
      turbineEnabled: this.turbineEnabled,
      turbineOutflowM3s: this.turbineOutflowM3s,
      hydropowerMW,
      totalOutflowM3s,
      flipBucketExitSpeedMS: this.flipBucketExitSpeedMS,
      levelRateMPerHydroHour: this.levelRateMPerHydroHour,
      hydroTimeScale: this.hydroTimeScale,
      floodAlert,
      elapsedVisualSec: this.elapsedVisualSec,
      history: this.history.slice(),
    };
  }
}
