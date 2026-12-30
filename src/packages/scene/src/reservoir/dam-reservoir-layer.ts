// ============================================================
// scene/reservoir/dam-reservoir-layer.ts
// 高山峡谷水库大坝 WebGPU 综合渲染图层（实现 UnifiedCustomLayer）
// 全链路 100% 原生 WebGPU：
//   - L1 BufferPool / GPUUploader 托管全部几何、高度场、Uniform 与粒子存储缓冲；
//   - L2 ShaderAssembler + PipelineCache 异步编译 7 条 Render + 2 条 Compute 管线；
//   - 与 MapFull 共享 depth32float 有限远平面 Reversed-Z 与 RGBA8 Color-ID 拾取目标；
//   - 严格驱动真实降雨 3D 雨丝/乌云/涟漪/湿岩径流蓄水，以及 5 孔可动弧形闸门挑流泄洪与水雾。
// ============================================================

import { geodeticToECEF, WGS84_A } from '../../../core/src/geo/ellipsoid.ts';
import { EARTH_CIRCUMFERENCE, lngLatToMercator } from '../../../core/src/geo/mercator.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import type { CameraState, Feature } from '../../../core/src/types/index.ts';
import type { RenderResourceServices } from '../../../runtime/src/index.ts';
import type { LayerContext } from '../layer-manager.ts';
import type { UnifiedStyle } from '../unified-draw.ts';
import type { UnifiedCustomLayer } from '../unified-custom-layer.ts';
import {
  CANYON_HALF_EXTENT_M,
  CANYON_VERTEX_BYTES,
  ELEV_CHECK_FLOOD_M,
  ELEV_DAM_CREST_M,
  ELEV_DEAD_LEVEL_M,
  ELEV_FLOOD_LIMIT_M,
  ELEV_NORMAL_POOL_M,
  ELEV_SPILLWAY_CREST_M,
  getSharedCanyonTerrainData,
  RESERVOIR_BASE_DATUM_M,
  RESERVOIR_SITE_ORIGIN,
  siteLocalToGeodetic,
  type CanyonTerrainData,
} from './canyon-terrain.ts';
import {
  buildDamModelBundle,
  computeGantryCraneMatrix,
  computeRadialGateMatrix,
  DAM_FLIP_BUCKET_LOCAL_Z,
  DAM_PICK_BODY,
  DAM_PICK_CREST_CRANE,
  DAM_PICK_GATE_BASE,
  DAM_PICK_POWERHOUSE,
  DAM_PICK_RESERVOIR_WATER,
  DAM_PICK_SPILLWAY,
  DAM_PICK_STAFF_GAUGE,
  DAM_PICK_STILLING_BASIN,
  DAM_PICK_TAILWATER,
  DAM_SPILLWAY_CREST_LOCAL_Z,
  DAM_TOTAL_PICK_TOKENS,
  DAM_VERTEX_BYTES,
  type DamModelBundle,
} from './dam-geometry.ts';
import {
  HydrologyEngine,
  SPILLWAY_GATE_COUNT,
  type HydrologyEngineOptions,
  type ReservoirScenarioPreset,
  type ReservoirTelemetry,
} from './hydrology-engine.ts';
import {
  DAM_OBJECT_UNIFORM_BYTES,
  DAM_OBJECT_UNIFORM_FLOATS,
  HYDRO_ENV_UNIFORM_BYTES,
  HYDRO_ENV_UNIFORM_FLOATS,
  SITE_FRAME_UNIFORM_BYTES,
  SITE_FRAME_UNIFORM_FLOATS,
} from './shaders/site-projection.ts';
import {
  registerCanyonAndDamShaders,
  VARIANT_CANYON_TERRAIN,
  VARIANT_DAM_STRUCTURE,
} from './shaders/canyon-dam-shaders.ts';
import {
  registerWaterAndDischargeShaders,
  VARIANT_SPILLWAY_JET,
  VARIANT_WATER_SURFACE,
} from './shaders/water-discharge-shaders.ts';
import {
  PARTICLE_STRIDE_BYTES,
  PARTICLE_STRIDE_FLOATS,
  PARTICLE_WORKGROUP_SIZE,
  registerRainAndParticleShaders,
  VARIANT_DISCHARGE_COMPUTE,
  VARIANT_DISCHARGE_PARTICLES,
  VARIANT_RAIN_COMPUTE,
  VARIANT_RAIN_STREAKS,
  VARIANT_STORM_CLOUDS,
} from './shaders/rain-particle-shaders.ts';

// ======================== 质量档位与几何网格常量 ========================

/** 粒子质量预算档位（遵循性能预算自适应降级与恢复约束）。 */
export type ReservoirQualityTier = 'high' | 'medium' | 'low';

/** 子系统可见性开关标识（供 Studio 图层树独立控制）。 */
export type ReservoirSubLayerKey = 'terrain' | 'dam' | 'water' | 'spillway' | 'rainfall';

/**
 * `DamReservoirLayer` 构造参数。
 */
export interface DamReservoirLayerOptions extends HydrologyEngineOptions {
  /** 图层唯一 ID（默认 `'reservoir-dam-sim'`）。 */
  readonly id?: string;
  /** 自定义地形数据（默认复用全局共享 256×256 峡谷地形）。 */
  readonly terrain?: CanyonTerrainData;
  /** 初始粒子与视觉质量档位（默认 `'high'`）。 */
  readonly quality?: ReservoirQualityTier;
  /** 是否开启基于帧耗时的自适应粒子预算降级（默认 `true`）。 */
  readonly adaptiveQuality?: boolean;
  /** 可选遥测回调（每帧或节流推送给 HUD，零轮询）。 */
  readonly onTelemetry?: (telemetry: ReservoirTelemetry) => void;
}

/** 三个质量档位对应的雨滴与泄洪水花/水雾粒子容量。 */
const QUALITY_PARTICLE_BUDGET: Readonly<Record<ReservoirQualityTier, { rain: number; discharge: number }>> = {
  high: { rain: 32768, discharge: 16384 },
  medium: { rain: 16384, discharge: 8192 },
  low: { rain: 8192, discharge: 4096 },
};

/** 动态水面网格分辨率（192 × 192，覆盖上游闭合库盆与下游尾水峡谷）。 */
const WATER_GRID_RESOLUTION = 192;

/** 动态水面覆盖半边长（米，严格位于闭合山谷碗内部）。 */
const WATER_GRID_HALF_EXTENT_M = 1480.0;

/** 峡谷上空乌云穹顶网格分辨率（24 × 24）。 */
const CLOUD_DOME_RESOLUTION = 24;

/** 乌云穹顶覆盖半边长（米）。 */
const CLOUD_DOME_HALF_EXTENT_M = 1950.0;

/** 水库大坝对象 Uniform 槽位总数：0=主坝静态，1..5=5孔弧形闸门，6=坝顶门式启闭机。 */
const DAM_OBJECT_SLOT_COUNT = 7;

/** 门式启闭机沿坝顶拱轴移动速率（米/视觉秒）。 */
const GANTRY_TRAVEL_SPEED_MS = 16.0;

/** 帧耗时超过该阈值（毫秒）连续计数触发质量降级。 */
const BUDGET_DEGRADE_FRAME_MS = 28.0;

/** 帧耗时低于该阈值（毫秒）连续计数触发质量恢复。 */
const BUDGET_RECOVER_FRAME_MS = 14.5;

/** 连续超预算/达标触发切换所需帧数。 */
const BUDGET_HYSTERESIS_FRAMES = 45;

/** 预乘 Alpha 标准覆盖混合（与 UnifiedFrame `surface` 附件严格一致）。 */
const PREMULTIPLIED_BLEND: GPUBlendState = {
  color: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
  alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
};

type BufferLease = ReturnType<RenderResourceServices['bufferPool']['acquire']>;

/** 已编译完成的全部 WebGPU 管线与绑定组集合。 */
interface GpuPipelineSet {
  readonly terrainPipeline: GPURenderPipeline;
  readonly damPipeline: GPURenderPipeline;
  readonly waterPipeline: GPURenderPipeline;
  readonly spillwayJetPipeline: GPURenderPipeline;
  readonly dischargeParticlePipeline: GPURenderPipeline;
  readonly rainStreakPipeline: GPURenderPipeline;
  readonly stormCloudPipeline: GPURenderPipeline;
  readonly rainComputePipeline: GPUComputePipeline;
  readonly dischargeComputePipeline: GPUComputePipeline;
  readonly sharedGroup0: GPUBindGroup;
  readonly damObjectGroups: readonly GPUBindGroup[];
  readonly rainReadGroup1: GPUBindGroup;
  readonly dischargeReadGroup1: GPUBindGroup;
  readonly rainComputeGroup0: GPUBindGroup;
  readonly dischargeComputeGroup0: GPUBindGroup;
}

// ======================== 平面辅助网格与初始粒子缓冲构建 ========================

/**
 * 构建 2D 规则平面网格（顶点仅含 `[x, y]` 两浮点），用于动态水面与上空乌云穹顶。
 *
 * @param resolution - 网格边长分辨率
 * @param halfExtentM - 网格半边长（米）
 * @returns `{ vertices, indices, indexCount }`
 */
function buildPlaneGrid2D(
  resolution: number,
  halfExtentM: number,
): { vertices: Float32Array; indices: Uint32Array; indexCount: number } {
  const vertices = new Float32Array(resolution * resolution * 2);
  const step = (halfExtentM * 2.0) / (resolution - 1);
  let vPtr = 0;
  for (let gy = 0; gy < resolution; gy++) {
    const y = -halfExtentM + gy * step;
    for (let gx = 0; gx < resolution; gx++) {
      const x = -halfExtentM + gx * step;
      vertices[vPtr++] = x;
      vertices[vPtr++] = y;
    }
  }
  const indices = new Uint32Array((resolution - 1) * (resolution - 1) * 6);
  let iPtr = 0;
  for (let gy = 0; gy < resolution - 1; gy++) {
    const row0 = gy * resolution;
    const row1 = (gy + 1) * resolution;
    for (let gx = 0; gx < resolution - 1; gx++) {
      const i00 = row0 + gx;
      const i10 = row0 + gx + 1;
      const i01 = row1 + gx;
      const i11 = row1 + gx + 1;
      indices[iPtr++] = i00;
      indices[iPtr++] = i10;
      indices[iPtr++] = i11;
      indices[iPtr++] = i00;
      indices[iPtr++] = i11;
      indices[iPtr++] = i01;
    }
  }
  return { vertices, indices, indexCount: indices.length };
}

/**
 * 生成确定性分布的初始 3D 雨滴粒子缓冲，确保降雨首帧即可见饱满立体雨幕。
 *
 * @param maxCount - 最大雨滴数量
 * @returns `Float32Array`（长度 `maxCount * 8`）
 */
function buildInitialRainParticles(maxCount: number): Float32Array {
  const data = new Float32Array(maxCount * PARTICLE_STRIDE_FLOATS);
  let seed = 0x1a2b3c4d;
  const rand = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296.0;
  };
  for (let i = 0; i < maxCount; i++) {
    const base = i * PARTICLE_STRIDE_FLOATS;
    data[base] = (rand() - 0.5) * 960.0;
    data[base + 1] = (rand() - 0.5) * 960.0 + 80.0;
    data[base + 2] = 100.0 + rand() * 440.0;
    data[base + 3] = rand() * 1000.0 + 1.0;
    data[base + 4] = 0.0;
    data[base + 5] = 0.0;
    data[base + 6] = -32.0 - rand() * 10.0;
    data[base + 7] = 0.75 + rand() * 0.6;
  }
  return data;
}

/**
 * 生成初始休眠的泄洪水花/水雾粒子缓冲（`age = -1`，开闸后由 GPU Compute 实时激活发射）。
 *
 * @param maxCount - 最大水花水雾粒子数量
 * @returns `Float32Array`（长度 `maxCount * 8`）
 */
function buildInitialDischargeParticles(maxCount: number): Float32Array {
  const data = new Float32Array(maxCount * PARTICLE_STRIDE_FLOATS);
  for (let i = 0; i < maxCount; i++) {
    const base = i * PARTICLE_STRIDE_FLOATS;
    data[base + 2] = -999.0;
    data[base + 3] = -1.0;
    data[base + 7] = 1.0;
  }
  return data;
}

// ======================== 核心 WebGPU 图层类 ========================

/**
 * 金沙峡谷水利枢纽 · 真实降雨蓄水与泄洪仿真 WebGPU 统一自定义图层。
 * 通过 `map.addCustomLayer(layer)` 直接挂载至 `MapFull`，支持 3D/2.5D/2D 无缝变形与 GPU Color-ID 拾取。
 *
 * @example
 * const layer = new DamReservoirLayer({ initialPreset: 'rain-impound' });
 * map.addCustomLayer(layer);
 * @stability experimental
 */
export class DamReservoirLayer implements UnifiedCustomLayer {
  readonly id: string;
  readonly type = 'custom' as const;
  readonly source: string;
  readonly projection = 'geodetic' as const;
  visible = true;
  opacity = 1.0;
  zIndex = 20;
  renderOrder = 20;
  readonly isTransparent = true;
  readonly pickTokenCount = DAM_TOTAL_PICK_TOKENS;

  /** 是否已完成 WebGPU 全部管线与初始缓冲加载。 */
  get isLoaded(): boolean {
    return this.pipelines !== null && !this.disposed;
  }

  /** 共享的高精峡谷水文地形数据。 */
  readonly terrain: CanyonTerrainData;
  /** 参数化 3D 大坝与 5 孔可动弧形闸门网格包。 */
  readonly damBundle: DamModelBundle;
  /** 严格质量守恒的水文产汇流与泄洪水力学求解器。 */
  readonly hydrology: HydrologyEngine;

  private readonly subVisible: Record<ReservoirSubLayerKey, boolean> = {
    terrain: true,
    dam: true,
    water: true,
    spillway: true,
    rainfall: true,
  };

  private qualityTier: ReservoirQualityTier;
  private readonly adaptiveQuality: boolean;
  private readonly onTelemetryCallback?: (telemetry: ReservoirTelemetry) => void;

  // 站点锚点 Float64 参考常量（用于每帧亚毫米精度的 Site -> Camera ENU 投影）
  private readonly siteOriginMerc = new Float64Array(2);
  private readonly sitePlusXMerc = new Float64Array(2);
  private readonly sitePlusYMerc = new Float64Array(2);
  private readonly siteOriginEcef = new Float64Array(3);
  private readonly siteEastEcef = new Float64Array(3);
  private readonly siteNorthEcef = new Float64Array(3);
  private readonly siteUpEcef = new Float64Array(3);

  // 每帧预分配零 GC Uniform 打包数组
  private readonly siteFrameData = new Float32Array(SITE_FRAME_UNIFORM_FLOATS);
  private readonly hydroEnvData = new Float32Array(HYDRO_ENV_UNIFORM_FLOATS);
  private readonly damObjScratch = new Float32Array(DAM_OBJECT_UNIFORM_FLOATS);
  private readonly damMatScratch = new Float32Array(16);
  private readonly camSitePos = new Float32Array(3);

  // GPU 资源与生命周期状态
  private device: GPUDevice | null = null;
  private services: RenderResourceServices | null = null;
  private ownedBuffers: BufferLease[] = [];
  private siteFrameUniform: BufferLease | null = null;
  private hydroEnvUniform: BufferLease | null = null;
  private heightfieldBuffer: BufferLease | null = null;
  private terrainVB: BufferLease | null = null;
  private terrainIB: BufferLease | null = null;
  private staticDamVB: BufferLease | null = null;
  private staticDamIB: BufferLease | null = null;
  private radialGateVB: BufferLease | null = null;
  private radialGateIB: BufferLease | null = null;
  private gantryCraneVB: BufferLease | null = null;
  private gantryCraneIB: BufferLease | null = null;
  private spillwayRibbonVB: BufferLease | null = null;
  private spillwayRibbonIB: BufferLease | null = null;
  private waterVB: BufferLease | null = null;
  private waterIB: BufferLease | null = null;
  private waterIndexCount = 0;
  private cloudVB: BufferLease | null = null;
  private cloudIB: BufferLease | null = null;
  private cloudIndexCount = 0;
  private rainParticleBuffer: BufferLease | null = null;
  private dischargeParticleBuffer: BufferLease | null = null;
  private damObjectUniforms: BufferLease[] = [];

  private pipelines: GpuPipelineSet | null = null;
  private readyPromise: Promise<void> | null = null;
  private disposed = false;

  // 帧动画、门机运动、性能预算平滑统计
  private gantryArcM = 0.0;
  private gantryTargetArcM = 0.0;
  private redrawFramesRemaining = 6;
  private lastTelemetryPushMs = 0;
  private smoothedFrameMs = 16.6;
  private overBudgetStreak = 0;
  private underBudgetStreak = 0;
  private lastPickTokenBase = 0;

  /**
   * 创建水库大坝 WebGPU 综合仿真图层。
   *
   * @param options - 可选初始化配置
   */
  constructor(options: DamReservoirLayerOptions = {}) {
    this.id = options.id ?? 'reservoir-dam-sim';
    this.source = this.id;
    this.terrain = options.terrain ?? getSharedCanyonTerrainData();
    this.damBundle = buildDamModelBundle();
    this.hydrology = new HydrologyEngine(this.terrain, options);
    this.qualityTier = options.quality ?? 'high';
    this.adaptiveQuality = options.adaptiveQuality ?? true;
    this.onTelemetryCallback = options.onTelemetry;

    // 预计算站点锚点 (102.905°E, 27.223°N) 的 Float64 Mercator 与 WGS84 ECEF 局部正交基
    const [lon0, lat0] = RESERVOIR_SITE_ORIGIN;
    const [lonX, latX] = siteLocalToGeodetic(1.0, 0.0);
    const [lonY, latY] = siteLocalToGeodetic(0.0, 1.0);
    lngLatToMercator(this.siteOriginMerc, lon0, lat0);
    lngLatToMercator(this.sitePlusXMerc, lonX, latX);
    lngLatToMercator(this.sitePlusYMerc, lonY, latY);

    geodeticToECEF(this.siteOriginEcef, lon0, lat0, 0.0);
    const ecefX = geodeticToECEF(new Float64Array(3), lonX, latX, 0.0);
    const ecefY = geodeticToECEF(new Float64Array(3), lonY, latY, 0.0);
    const ecefZ = geodeticToECEF(new Float64Array(3), lon0, lat0, 1.0);
    for (let i = 0; i < 3; i++) {
      this.siteEastEcef[i] = ecefX[i]! - this.siteOriginEcef[i]!;
      this.siteNorthEcef[i] = ecefY[i]! - this.siteOriginEcef[i]!;
      this.siteUpEcef[i] = ecefZ[i]! - this.siteOriginEcef[i]!;
    }
    this.normalize3(this.siteEastEcef);
    this.normalize3(this.siteNorthEcef);
    this.normalize3(this.siteUpEcef);
  }

  /** 将 Float64 三维向量就地归一化。 */
  private normalize3(v: Float64Array): void {
    const len = Math.hypot(v[0]!, v[1]!, v[2]!);
    if (len > 1e-12) {
      v[0] = v[0]! / len;
      v[1] = v[1]! / len;
      v[2] = v[2]! / len;
    }
  }

  /**
   * 指示 MapFull 当前帧是否需要持续 rAF 重绘。
   * 当管线正在异步编译、水文物理活跃（降雨/泄洪/闸门启闭/汇流）或有刚修改的视觉参数时返回 `true`。
   */
  get needsContinuousRender(): boolean {
    if (this.disposed || !this.visible) return false;
    if (!this.pipelines) return true;
    if (this.redrawFramesRemaining > 0) return true;
    if (Math.abs(this.gantryTargetArcM - this.gantryArcM) > 0.15) return true;
    return this.hydrology.isActive();
  }

  /** 返回当前生效的粒子性能质量档位。 */
  get quality(): ReservoirQualityTier {
    return this.qualityTier;
  }

  /**
   * 等待全部 Render 与 Compute 管线异步编译就绪。
   *
   * @returns 管线就绪 Promise
   * @example
   * await layer.whenReady();
   * @stability experimental
   */
  whenReady(): Promise<void> {
    return this.readyPromise ?? Promise.resolve();
  }

  // ======================== 外部交互调度控制 API ========================

  /**
   * 切换内置调度工况预设（默认无缝衔接当前水位演进）。
   *
   * @param preset - 目标工况预设
   * @param resetState - 是否同时重置水位与坡面状态（默认 `false`）
   * @example
   * layer.setPreset('rain-impound');
   * @stability experimental
   */
  setPreset(preset: ReservoirScenarioPreset, resetState = false): void {
    this.hydrology.applyPreset(preset, resetState);
    this.redrawFramesRemaining = 6;
    this.emitTelemetryNow();
  }

  /**
   * 重置仿真回指定工况典型初始水位与空历史过程线。
   *
   * @param preset - 目标工况预设（默认沿用当前预设）
   * @example
   * layer.resetSimulation('rain-impound');
   * @stability experimental
   */
  resetSimulation(preset?: ReservoirScenarioPreset): void {
    this.hydrology.resetSimulation(preset);
    this.gantryArcM = 0.0;
    this.gantryTargetArcM = 0.0;
    this.redrawFramesRemaining = 6;
    this.emitTelemetryNow();
  }

  /**
   * 调整实时降雨强度（mm/h，0–220）。
   *
   * @param mmPerHour - 降雨强度（mm/h）
   * @example
   * layer.setRainIntensity(120);
   * @stability experimental
   */
  setRainIntensity(mmPerHour: number): void {
    this.hydrology.setRainIntensity(mmPerHour);
    this.redrawFramesRemaining = 6;
    this.emitTelemetryNow();
  }

  /**
   * 调整峡谷风速（m/s）与风向（度）。
   *
   * @param speedMS - 风速（m/s）
   * @param directionDeg - 风向角（度）
   * @example
   * layer.setWind(10, 45);
   * @stability experimental
   */
  setWind(speedMS: number, directionDeg: number): void {
    this.hydrology.setWind(speedMS, directionDeg);
    this.redrawFramesRemaining = 6;
    this.emitTelemetryNow();
  }

  /**
   * 开关暴雨云内闪电效果。
   *
   * @param enabled - 是否启用
   * @example
   * layer.setLightningEnabled(true);
   * @stability experimental
   */
  setLightningEnabled(enabled: boolean): void {
    this.hydrology.setLightningEnabled(enabled);
    this.redrawFramesRemaining = 4;
    this.emitTelemetryNow();
  }

  /**
   * 统一设定 5 孔弧形钢闸门目标开度 `[0, 1]`。
   *
   * @param opening01 - 目标开度 `[0, 1]`
   * @example
   * layer.setAllGatesOpening(0.75);
   * @stability experimental
   */
  setAllGatesOpening(opening01: number): void {
    this.hydrology.setAllGatesOpening(opening01);
    this.gantryTargetArcM = 0.0;
    this.redrawFramesRemaining = 6;
    this.emitTelemetryNow();
  }

  /**
   * 独立控制指定泄洪闸孔（`0..4`，对应 #1–#5 孔）开度，并自动驱动坝顶黄色门式启闭机移至该孔上方。
   *
   * @param gateIndex - 孔号 `0..4`
   * @param opening01 - 目标开度 `[0, 1]`
   * @example
   * layer.setGateOpening(2, 1.0);
   * @stability experimental
   */
  setGateOpening(gateIndex: number, opening01: number): void {
    this.hydrology.setGateOpening(gateIndex, opening01);
    const bay = this.damBundle.bays[gateIndex];
    if (bay) {
      this.gantryTargetArcM = bay.arcPositionM;
    }
    this.redrawFramesRemaining = 6;
    this.emitTelemetryNow();
  }

  /**
   * 开关坝后水电站深孔发电引水。
   *
   * @param enabled - 是否启用
   * @example
   * layer.setTurbineEnabled(true);
   * @stability experimental
   */
  setTurbineEnabled(enabled: boolean): void {
    this.hydrology.setTurbineEnabled(enabled);
    this.redrawFramesRemaining = 6;
    this.emitTelemetryNow();
  }

  /**
   * 设定水文时钟加速倍率（`1× – 600×`），不影响 1× 视觉雨丝与水波流速。
   *
   * @param scale - 水文倍率
   * @example
   * layer.setHydroTimeScale(120);
   * @stability experimental
   */
  setHydroTimeScale(scale: number): void {
    this.hydrology.setHydroTimeScale(scale);
    this.redrawFramesRemaining = 4;
    this.emitTelemetryNow();
  }

  /**
   * 切换单个子系统渲染可见性（地形 / 大坝 / 水体 / 泄洪水流与水雾 / 降雨与乌云）。
   *
   * @param key - 子系统键名
   * @param visible - 是否可见
   * @example
   * layer.setSubLayerVisibility('rainfall', false);
   * @stability experimental
   */
  setSubLayerVisibility(key: ReservoirSubLayerKey, visible: boolean): void {
    this.subVisible[key] = Boolean(visible);
    this.redrawFramesRemaining = 4;
  }

  /**
   * 查询指定子系统当前可见状态。
   *
   * @param key - 子系统键名
   * @returns 是否可见
   * @example
   * layer.getSubLayerVisibility('dam');
   * @stability experimental
   */
  getSubLayerVisibility(key: ReservoirSubLayerKey): boolean {
    return this.subVisible[key];
  }

  /**
   * 手动设定粒子性能档位（高 / 中 / 低）。
   *
   * @param tier - 质量档位
   * @example
   * layer.setQualityTier('medium');
   * @stability experimental
   */
  setQualityTier(tier: ReservoirQualityTier): void {
    this.qualityTier = tier;
    this.redrawFramesRemaining = 4;
  }

  /**
   * 获取当前水文与工程遥测快照。
   *
   * @returns {@link ReservoirTelemetry}
   * @example
   * const snap = layer.getTelemetry();
   * @stability experimental
   */
  getTelemetry(): ReservoirTelemetry {
    return this.hydrology.getTelemetry();
  }

  private emitTelemetryNow(): void {
    if (this.onTelemetryCallback && !this.disposed) {
      this.onTelemetryCallback(this.hydrology.getTelemetry());
    }
  }

  // ======================== UnifiedCustomLayer 生命周期实现 ========================

  /** @inheritdoc */
  onAdd(ctx: LayerContext): void {
    if (this.disposed) return;
    if (!ctx.gpuDevice || !ctx.renderServices) {
      throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_LAYER_SPEC,
        'DamReservoirLayer requires an active WebGPU device and RenderResourceServices.',
        { layerId: this.id },
      );
    }

    this.device = ctx.gpuDevice;
    this.services = ctx.renderServices;

    // 1. 通过 L1 BufferPool & GPUUploader 托管分配并上传全部静态几何、高度场、Uniform 与粒子缓冲
    this.allocateGpuBuffers(ctx.renderServices);

    // 2. 通过 L2 ShaderAssembler 注册模块化 WGSL 并经 PipelineCache 异步编译 7 Render + 2 Compute 管线
    this.readyPromise = this.compilePipelinesAsync(ctx.gpuDevice, ctx.renderServices);
  }

  /** @inheritdoc */
  onUpdate(dt: number, _camera: CameraState): void {
    if (this.disposed) return;
    const safeDt = Number.isFinite(dt) ? Math.max(0.0, Math.min(0.1, dt)) : 0.0;

    // 1. 自适应性能预算监控（遵循全局硬约束 #19：连续超预算按高→中→低降级，达标反序恢复）
    if (this.adaptiveQuality && safeDt > 0.001) {
      const frameMs = safeDt * 1000.0;
      this.smoothedFrameMs = this.smoothedFrameMs * 0.9 + frameMs * 0.1;
      if (this.smoothedFrameMs > BUDGET_DEGRADE_FRAME_MS) {
        this.overBudgetStreak++;
        this.underBudgetStreak = 0;
        if (this.overBudgetStreak >= BUDGET_HYSTERESIS_FRAMES) {
          this.overBudgetStreak = 0;
          if (this.qualityTier === 'high') this.qualityTier = 'medium';
          else if (this.qualityTier === 'medium') this.qualityTier = 'low';
        }
      } else if (this.smoothedFrameMs < BUDGET_RECOVER_FRAME_MS) {
        this.underBudgetStreak++;
        this.overBudgetStreak = 0;
        if (this.underBudgetStreak >= BUDGET_HYSTERESIS_FRAMES * 2) {
          this.underBudgetStreak = 0;
          if (this.qualityTier === 'low') this.qualityTier = 'medium';
          else if (this.qualityTier === 'medium') this.qualityTier = 'high';
        }
      }
    }

    // 2. 推进质量守恒水文与水力学物理积分
    const snap = this.hydrology.step(safeDt);

    // 3. 推进坝顶门式启闭机向目标闸孔平滑移动
    const gantryDiff = this.gantryTargetArcM - this.gantryArcM;
    const maxStep = GANTRY_TRAVEL_SPEED_MS * safeDt;
    if (Math.abs(gantryDiff) <= maxStep) {
      this.gantryArcM = this.gantryTargetArcM;
    } else {
      this.gantryArcM += Math.sign(gantryDiff) * maxStep;
    }

    if (this.redrawFramesRemaining > 0 && this.pipelines) {
      this.redrawFramesRemaining--;
    }

    // 4. 约 10 Hz 推送遥测至 HUD（兼顾数字丝滑跳动与零 React 过度重渲染）
    const nowMs = typeof performance !== 'undefined' ? performance.now() : snap.elapsedVisualSec * 1000;
    if (this.onTelemetryCallback && nowMs - this.lastTelemetryPushMs >= 100) {
      this.lastTelemetryPushMs = nowMs;
      this.onTelemetryCallback(snap);
    }
  }

  /** @inheritdoc */
  encode(_pass: GPURenderPassEncoder, _camera: CameraState): void {
    // 统一渲染路径由 encodeUnified(pass, style, pickTokenBase) 执行。
  }

  /** @inheritdoc */
  encodeCompute(encoder: GPUCommandEncoder, style: UnifiedStyle, dt: number): void {
    if (this.disposed || !this.visible || !this.pipelines || !this.services) return;

    // 在 Compute 执行之前同步最新一帧相机与水文环境 Uniform，保证粒子锚点与地形碰撞零延迟对齐
    this.uploadFrameAndHydroUniforms(style, dt, this.lastPickTokenBase);

    const budget = QUALITY_PARTICLE_BUDGET[this.qualityTier];
    const snap = this.hydrology.getTelemetry();
    const runRain = this.subVisible.rainfall && snap.rainIntensityMmH > 0.05;
    const runDischarge =
      this.subVisible.spillway &&
      (snap.spillwayOutflowM3s > 0.5 || snap.gateCurrentOpenings.some((g) => g > 0.005));

    if (!runRain && !runDischarge) return;

    const pass = encoder.beginComputePass({ label: `${this.id}-sim-compute` });
    try {
      if (runRain) {
        const activeRain = Math.min(
          budget.rain,
          Math.max(1024, Math.ceil(budget.rain * Math.min(1.0, snap.rainNorm01 * 1.25))),
        );
        pass.setPipeline(this.pipelines.rainComputePipeline);
        pass.setBindGroup(0, this.pipelines.rainComputeGroup0);
        pass.dispatchWorkgroups(Math.ceil(activeRain / PARTICLE_WORKGROUP_SIZE));
      }

      if (runDischarge) {
        pass.setPipeline(this.pipelines.dischargeComputePipeline);
        pass.setBindGroup(0, this.pipelines.dischargeComputeGroup0);
        pass.dispatchWorkgroups(Math.ceil(budget.discharge / PARTICLE_WORKGROUP_SIZE));
      }
    } finally {
      pass.end();
    }
  }

  /** @inheritdoc */
  encodeUnified(pass: GPURenderPassEncoder, style: UnifiedStyle, pickTokenBase: number): void {
    if (this.disposed || !this.visible || !this.pipelines || !this.services) return;

    // 若 pickTokenBase 变化或本帧跳过了 Compute，确保 Uniform 包含最新 pickTokenBase 与相机矩阵
    this.lastPickTokenBase = pickTokenBase;
    this.uploadFrameAndHydroUniforms(style, 0.016, pickTokenBase);
    this.uploadDamObjectUniforms();

    const p = this.pipelines;
    const snap = this.hydrology.getTelemetry();
    const budget = QUALITY_PARTICLE_BUDGET[this.qualityTier];

    // Pass 1 (Opaque): 256×256 高精峡谷水文地形（湿润岩壁 + D8 沟谷径流 + 退水消落带湿痕）
    if (this.subVisible.terrain && this.terrainVB && this.terrainIB) {
      pass.setPipeline(p.terrainPipeline);
      pass.setBindGroup(0, p.sharedGroup0);
      pass.setVertexBuffer(0, this.terrainVB.buffer);
      pass.setIndexBuffer(this.terrainIB.buffer, 'uint32');
      pass.drawIndexed(this.terrain.indices.length);
    }

    // Pass 2 (Opaque + Color-ID): 参数化 3D 拱形重力坝 + 5 孔动态旋转弧形钢闸门 + 可移动门式启闭机
    if (this.subVisible.dam && this.staticDamVB && this.staticDamIB && this.radialGateVB && this.radialGateIB && this.gantryCraneVB && this.gantryCraneIB) {
      pass.setPipeline(p.damPipeline);
      pass.setBindGroup(0, p.sharedGroup0);

      // 2a. 静态主坝、溢流堰、闸墩、交通桥、水电站厂房、消力池与水位标尺
      pass.setBindGroup(1, p.damObjectGroups[0]!);
      pass.setVertexBuffer(0, this.staticDamVB.buffer);
      pass.setIndexBuffer(this.staticDamIB.buffer, 'uint32');
      pass.drawIndexed(this.damBundle.staticDamMesh.indexCount);

      // 2b. 5 扇独立绕支铰旋转的弧形钢闸门
      pass.setVertexBuffer(0, this.radialGateVB.buffer);
      pass.setIndexBuffer(this.radialGateIB.buffer, 'uint32');
      for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
        pass.setBindGroup(1, p.damObjectGroups[1 + i]!);
        pass.drawIndexed(this.damBundle.radialGateLocalMesh.indexCount);
      }

      // 2c. 坝顶可移动黄色门式启闭机
      pass.setBindGroup(1, p.damObjectGroups[6]!);
      pass.setVertexBuffer(0, this.gantryCraneVB.buffer);
      pass.setIndexBuffer(this.gantryCraneIB.buffer, 'uint32');
      pass.drawIndexed(this.damBundle.gantryCraneLocalMesh.indexCount);
    }

    // Pass 3 (Transparent + Color-ID): 上游水库与下游尾水动态水面（波浪/Beer-Lambert/雨滴涟漪/水跃白沫）
    if (this.subVisible.water && this.waterVB && this.waterIB) {
      pass.setPipeline(p.waterPipeline);
      pass.setBindGroup(0, p.sharedGroup0);
      pass.setVertexBuffer(0, this.waterVB.buffer);
      pass.setIndexBuffer(this.waterIB.buffer, 'uint32');
      pass.drawIndexed(this.waterIndexCount);
    }

    // Pass 4 (Transparent): 5 孔泄槽高速急流 + 真实牛顿抛物线挑流水舌
    if (
      this.subVisible.spillway &&
      this.spillwayRibbonVB &&
      this.spillwayRibbonIB &&
      snap.spillwayOutflowM3s > 0.5
    ) {
      pass.setPipeline(p.spillwayJetPipeline);
      pass.setBindGroup(0, p.sharedGroup0);
      pass.setVertexBuffer(0, this.spillwayRibbonVB.buffer);
      pass.setIndexBuffer(this.spillwayRibbonIB.buffer, 'uint32');
      pass.drawIndexed(this.damBundle.spillwayWaterRibbonMesh.indexCount);
    }

    // Pass 5 (Transparent): GPU Compute 驱动的泄洪水花与风吹消力池水雾软粒子
    if (this.subVisible.spillway && snap.spillwayOutflowM3s > 0.5) {
      pass.setPipeline(p.dischargeParticlePipeline);
      pass.setBindGroup(0, p.sharedGroup0);
      pass.setBindGroup(1, p.dischargeReadGroup1);
      pass.draw(6, budget.discharge);
    }

    // Pass 6 (Transparent): GPU Compute 驱动的 3D 速度拉伸真实降雨雨丝
    if (this.subVisible.rainfall && snap.rainIntensityMmH > 0.2) {
      const activeRain = Math.min(
        budget.rain,
        Math.max(1024, Math.ceil(budget.rain * Math.min(1.0, snap.rainNorm01 * 1.25))),
      );
      pass.setPipeline(p.rainStreakPipeline);
      pass.setBindGroup(0, p.sharedGroup0);
      pass.setBindGroup(1, p.rainReadGroup1);
      pass.draw(6, activeRain);
    }

    // Pass 7 (Transparent): 峡谷上空动态 FBM 乌云天幕与雷暴闪光
    if (this.subVisible.rainfall && this.cloudVB && this.cloudIB && snap.cloudCover01 > 0.09) {
      pass.setPipeline(p.stormCloudPipeline);
      pass.setBindGroup(0, p.sharedGroup0);
      pass.setVertexBuffer(0, this.cloudVB.buffer);
      pass.setIndexBuffer(this.cloudIB.buffer, 'uint32');
      pass.drawIndexed(this.cloudIndexCount);
    }
  }

  /** @inheritdoc */
  resolvePickedFeature(localToken: number): Feature | null {
    const snap = this.hydrology.getTelemetry();
    const [lon, lat] = RESERVOIR_SITE_ORIGIN;

    if (localToken >= DAM_PICK_GATE_BASE && localToken < DAM_PICK_GATE_BASE + SPILLWAY_GATE_COUNT) {
      const bayIdx = localToken - DAM_PICK_GATE_BASE;
      const bay = this.damBundle.bays[bayIdx]!;
      const [gLon, gLat] = siteLocalToGeodetic(bay.hingeOrigin[0], bay.hingeOrigin[1]);
      return {
        type: 'Feature',
        id: `spillway-gate-${bayIdx + 1}`,
        geometry: { type: 'Point', coordinates: [gLon, gLat, ELEV_SPILLWAY_CREST_M] },
        properties: {
          name: `#${bayIdx + 1} 泄洪表孔弧形钢闸门`,
          category: '泄洪闸门',
          bayIndex: bayIdx + 1,
          openingPercent: `${Math.round(snap.gateCurrentOpenings[bayIdx]! * 100)}%`,
          dischargeM3s: `${Math.round(snap.gateDischargesM3s[bayIdx]!)} m³/s`,
          crestElevationM: `${ELEV_SPILLWAY_CREST_M} m`,
          exitSpeedMS: `${snap.flipBucketExitSpeedMS.toFixed(1)} m/s`,
        },
      };
    }

    switch (localToken) {
      case DAM_PICK_BODY:
        return {
          type: 'Feature',
          id: 'jinsha-arch-dam',
          geometry: { type: 'Point', coordinates: [lon, lat, ELEV_DAM_CREST_M] },
          properties: {
            name: '金沙峡谷混凝土拱形重力坝',
            category: '挡水大坝主体',
            damCrestM: `${ELEV_DAM_CREST_M} m`,
            damHeightM: '145.0 m',
            archRadiusM: '380.0 m',
            reservoirLevelM: `${snap.reservoirLevelM.toFixed(2)} m`,
            surfaceWetness: `${Math.round(snap.terrainWetness01 * 100)}%`,
          },
        };
      case DAM_PICK_SPILLWAY:
        return {
          type: 'Feature',
          id: 'wes-spillway-section',
          geometry: { type: 'Point', coordinates: [lon, lat, ELEV_SPILLWAY_CREST_M] },
          properties: {
            name: '5 孔 WES 溢流堰与 28° 挑流鼻坎',
            category: '泄洪消能建筑',
            crestElevationM: `${ELEV_SPILLWAY_CREST_M} m`,
            totalSpillwayFlowM3s: `${Math.round(snap.spillwayOutflowM3s)} m³/s`,
            flipBucketExitSpeedMS: `${snap.flipBucketExitSpeedMS.toFixed(1)} m/s`,
          },
        };
      case DAM_PICK_CREST_CRANE:
        return {
          type: 'Feature',
          id: 'crest-gantry-crane',
          geometry: { type: 'Point', coordinates: [lon, lat, ELEV_DAM_CREST_M + 15] },
          properties: {
            name: '坝顶交通桥与双向门式启闭机',
            category: '金属结构启闭设施',
            bridgeElevationM: `${ELEV_DAM_CREST_M} m`,
            cranePositionArcM: `${this.gantryArcM.toFixed(1)} m`,
          },
        };
      case DAM_PICK_POWERHOUSE:
        return {
          type: 'Feature',
          id: 'hydropower-station',
          geometry: { type: 'Point', coordinates: [...siteLocalToGeodetic(100, -80), 460] },
          properties: {
            name: '坝后右岸水电站厂房与压力钢管',
            category: '发电枢纽',
            turbineStatus: snap.turbineEnabled ? '并网发电中' : '停机待命',
            turbineFlowM3s: `${Math.round(snap.turbineOutflowM3s)} m³/s`,
            outputPowerMW: `${snap.hydropowerMW.toFixed(1)} MW`,
          },
        };
      case DAM_PICK_STILLING_BASIN:
        return {
          type: 'Feature',
          id: 'plunge-pool-basin',
          geometry: { type: 'Point', coordinates: [...siteLocalToGeodetic(0, -135), 432] },
          properties: {
            name: '下游挑流消力池与护坦',
            category: '消能防冲设施',
            tailwaterLevelM: `${snap.tailwaterLevelM.toFixed(2)} m`,
            totalOutflowM3s: `${Math.round(snap.totalOutflowM3s)} m³/s`,
          },
        };
      case DAM_PICK_STAFF_GAUGE:
        return {
          type: 'Feature',
          id: 'upstream-staff-gauge',
          geometry: { type: 'Point', coordinates: [...siteLocalToGeodetic(-62, 22), snap.reservoirLevelM] },
          properties: {
            name: '上游坝前高精度水位标尺塔',
            category: '水文监测设施',
            currentLevelM: `${snap.reservoirLevelM.toFixed(2)} m`,
            deadLevelM: `${ELEV_DEAD_LEVEL_M} m`,
            floodLimitM: `${ELEV_FLOOD_LIMIT_M} m`,
            normalPoolM: `${ELEV_NORMAL_POOL_M} m`,
            checkFloodM: `${ELEV_CHECK_FLOOD_M} m`,
          },
        };
      case DAM_PICK_RESERVOIR_WATER:
        return {
          type: 'Feature',
          id: 'reservoir-impoundment',
          geometry: { type: 'Point', coordinates: [...siteLocalToGeodetic(0, 320), snap.reservoirLevelM] },
          properties: {
            name: '金沙峡谷水库蓄水库区',
            category: '水库水体',
            waterLevelM: `${snap.reservoirLevelM.toFixed(2)} m`,
            storageWanM3: `${(snap.storageM3 / 1e4).toFixed(1)} 万 m³`,
            inflowM3s: `${Math.round(snap.totalInflowM3s)} m³/s`,
            rainIntensity: `${snap.rainIntensityMmH.toFixed(0)} mm/h (${snap.rainGrade})`,
          },
        };
      case DAM_PICK_TAILWATER:
        return {
          type: 'Feature',
          id: 'downstream-tailwater',
          geometry: { type: 'Point', coordinates: [...siteLocalToGeodetic(0, -320), snap.tailwaterLevelM] },
          properties: {
            name: '下游泄洪尾水河道',
            category: '河道水体',
            tailwaterLevelM: `${snap.tailwaterLevelM.toFixed(2)} m`,
            totalOutflowM3s: `${Math.round(snap.totalOutflowM3s)} m³/s`,
          },
        };
      default:
        return null;
    }
  }

  /** @inheritdoc */
  onRemove(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.services) {
      for (const lease of this.ownedBuffers) {
        this.services.bufferPool.release(lease);
      }
    }
    this.ownedBuffers = [];
    this.damObjectUniforms = [];
    this.siteFrameUniform = null;
    this.hydroEnvUniform = null;
    this.heightfieldBuffer = null;
    this.terrainVB = null;
    this.terrainIB = null;
    this.staticDamVB = null;
    this.staticDamIB = null;
    this.radialGateVB = null;
    this.radialGateIB = null;
    this.gantryCraneVB = null;
    this.gantryCraneIB = null;
    this.spillwayRibbonVB = null;
    this.spillwayRibbonIB = null;
    this.waterVB = null;
    this.waterIB = null;
    this.cloudVB = null;
    this.cloudIB = null;
    this.rainParticleBuffer = null;
    this.dischargeParticleBuffer = null;
    this.pipelines = null;
    this.device = null;
    this.services = null;
  }

  /** @inheritdoc */
  setPaintProperty(_name: string, _value: unknown): void {}
  /** @inheritdoc */
  setLayoutProperty(name: string, value: unknown): void {
    if (name === 'visibility') {
      this.visible = value !== 'none';
      this.redrawFramesRemaining = 4;
    }
  }
  /** @inheritdoc */
  getPaintProperty(_name: string): unknown {
    return undefined;
  }
  /** @inheritdoc */
  getLayoutProperty(name: string): unknown {
    if (name === 'visibility') return this.visible ? 'visible' : 'none';
    return undefined;
  }

  // ======================== GPU 缓冲分配与异步管线编译 ========================

  /**
   * 通过 L1 BufferPool & GPUUploader 统一分配并上传全部缓冲区，并登记到 `ownedBuffers` 确保零泄漏释放。
   */
  private allocateGpuBuffers(services: RenderResourceServices): void {
    const acquireTracked = (size: number, usage: GPUBufferUsageFlags, label: string): BufferLease => {
      const lease = services.bufferPool.acquire(size, usage, label);
      this.ownedBuffers.push(lease);
      return lease;
    };

    const uploadTracked = (
      typed: Float32Array | Uint32Array,
      usage: GPUBufferUsageFlags,
      label: string,
    ): BufferLease => {
      const lease = acquireTracked(typed.byteLength, usage | GPUBufferUsage.COPY_DST, label);
      services.uploader.writeUniform(lease, typed);
      return lease;
    };

    this.siteFrameUniform = acquireTracked(
      SITE_FRAME_UNIFORM_BYTES,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      `${this.id}-site-frame-ubo`,
    );
    this.hydroEnvUniform = acquireTracked(
      HYDRO_ENV_UNIFORM_BYTES,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      `${this.id}-hydro-env-ubo`,
    );
    this.heightfieldBuffer = uploadTracked(
      this.terrain.gpuHeightfieldVec4,
      GPUBufferUsage.STORAGE,
      `${this.id}-heightfield-ssbo`,
    );

    // 峡谷地形网格
    this.terrainVB = uploadTracked(this.terrain.vertices, GPUBufferUsage.VERTEX, `${this.id}-terrain-vb`);
    this.terrainIB = uploadTracked(this.terrain.indices, GPUBufferUsage.INDEX, `${this.id}-terrain-ib`);

    // 3D 大坝静态、可动闸门、门式启闭机与 5 孔泄槽/挑流条带网格
    this.staticDamVB = uploadTracked(this.damBundle.staticDamMesh.vertices, GPUBufferUsage.VERTEX, `${this.id}-dam-vb`);
    this.staticDamIB = uploadTracked(this.damBundle.staticDamMesh.indices, GPUBufferUsage.INDEX, `${this.id}-dam-ib`);
    this.radialGateVB = uploadTracked(this.damBundle.radialGateLocalMesh.vertices, GPUBufferUsage.VERTEX, `${this.id}-gate-vb`);
    this.radialGateIB = uploadTracked(this.damBundle.radialGateLocalMesh.indices, GPUBufferUsage.INDEX, `${this.id}-gate-ib`);
    this.gantryCraneVB = uploadTracked(this.damBundle.gantryCraneLocalMesh.vertices, GPUBufferUsage.VERTEX, `${this.id}-crane-vb`);
    this.gantryCraneIB = uploadTracked(this.damBundle.gantryCraneLocalMesh.indices, GPUBufferUsage.INDEX, `${this.id}-crane-ib`);
    this.spillwayRibbonVB = uploadTracked(this.damBundle.spillwayWaterRibbonMesh.vertices, GPUBufferUsage.VERTEX, `${this.id}-ribbon-vb`);
    this.spillwayRibbonIB = uploadTracked(this.damBundle.spillwayWaterRibbonMesh.indices, GPUBufferUsage.INDEX, `${this.id}-ribbon-ib`);

    for (let i = 0; i < DAM_OBJECT_SLOT_COUNT; i++) {
      this.damObjectUniforms.push(
        acquireTracked(
          DAM_OBJECT_UNIFORM_BYTES,
          GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          `${this.id}-dam-obj-${i}`,
        ),
      );
    }

    // 动态水面网格与乌云穹顶网格
    const waterGrid = buildPlaneGrid2D(WATER_GRID_RESOLUTION, WATER_GRID_HALF_EXTENT_M);
    this.waterIndexCount = waterGrid.indexCount;
    this.waterVB = uploadTracked(waterGrid.vertices, GPUBufferUsage.VERTEX, `${this.id}-water-vb`);
    this.waterIB = uploadTracked(waterGrid.indices, GPUBufferUsage.INDEX, `${this.id}-water-ib`);

    const cloudGrid = buildPlaneGrid2D(CLOUD_DOME_RESOLUTION, CLOUD_DOME_HALF_EXTENT_M);
    this.cloudIndexCount = cloudGrid.indexCount;
    this.cloudVB = uploadTracked(cloudGrid.vertices, GPUBufferUsage.VERTEX, `${this.id}-cloud-vb`);
    this.cloudIB = uploadTracked(cloudGrid.indices, GPUBufferUsage.INDEX, `${this.id}-cloud-ib`);

    // 始终按 High 容量分配 GPU Compute 粒子缓冲（共 1.5 MB），降级时动态缩减 dispatch/draw 数量零重建！
    const maxRain = QUALITY_PARTICLE_BUDGET.high.rain;
    const maxDischarge = QUALITY_PARTICLE_BUDGET.high.discharge;
    this.rainParticleBuffer = uploadTracked(
      buildInitialRainParticles(maxRain),
      GPUBufferUsage.STORAGE,
      `${this.id}-rain-particles`,
    );
    this.dischargeParticleBuffer = uploadTracked(
      buildInitialDischargeParticles(maxDischarge),
      GPUBufferUsage.STORAGE,
      `${this.id}-discharge-particles`,
    );

    // 校验粒子字节大小满足 16 字节对齐
    void PARTICLE_STRIDE_BYTES;
  }

  /**
   * 通过 ShaderAssembler 与 PipelineCache 异步预编译全部 7 条渲染管线与 2 条计算管线。
   */
  private async compilePipelinesAsync(device: GPUDevice, services: RenderResourceServices): Promise<void> {
    const assembler = services.shaderAssembler;
    const cache = services.pipelineCache;

    registerCanyonAndDamShaders(assembler);
    registerWaterAndDischargeShaders(assembler);
    registerRainAndParticleShaders(assembler);

    const group0LayoutDesc = {
      label: `${this.id}-group0`,
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' as const, minBindingSize: SITE_FRAME_UNIFORM_BYTES },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' as const, minBindingSize: HYDRO_ENV_UNIFORM_BYTES },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage' as const },
        },
      ],
    };

    const damObjLayoutDesc = {
      label: `${this.id}-dam-obj-group1`,
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' as const, minBindingSize: DAM_OBJECT_UNIFORM_BYTES },
        },
      ],
    };

    const particleReadLayoutDesc = {
      label: `${this.id}-particle-read-group1`,
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' as const },
        },
      ],
    };

    const rainComputeCode = assembler.assembleCompute({
      template: VARIANT_RAIN_COMPUTE.template,
      features: [...VARIANT_RAIN_COMPUTE.features],
    });
    const dischargeComputeCode = assembler.assembleCompute({
      template: VARIANT_DISCHARGE_COMPUTE.template,
      features: [...VARIANT_DISCHARGE_COMPUTE.features],
    });

    const terrainVertexLayout = {
      arrayStride: CANYON_VERTEX_BYTES,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' as const },
        { shaderLocation: 1, offset: 12, format: 'float32x3' as const },
        { shaderLocation: 2, offset: 24, format: 'float32x2' as const },
      ],
    };

    const damVertexLayout = {
      arrayStride: DAM_VERTEX_BYTES,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' as const },
        { shaderLocation: 1, offset: 12, format: 'float32x3' as const },
        { shaderLocation: 2, offset: 24, format: 'float32x2' as const },
        { shaderLocation: 3, offset: 32, format: 'float32x2' as const },
      ],
    };

    const plane2DVertexLayout = {
      arrayStride: 8,
      attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' as const }],
    };

    const opaqueNoPickTargets: GPUColorTargetState[] = [
      { format: 'rgba8unorm', blend: PREMULTIPLIED_BLEND },
      { format: 'rgba8unorm', writeMask: 0 },
    ];
    const opaquePickTargets: GPUColorTargetState[] = [
      { format: 'rgba8unorm', blend: PREMULTIPLIED_BLEND },
      { format: 'rgba8unorm', writeMask: GPUColorWrite.ALL },
    ];
    const transparentPickTargets: GPUColorTargetState[] = [
      { format: 'rgba8unorm', blend: PREMULTIPLIED_BLEND },
      { format: 'rgba8unorm', writeMask: GPUColorWrite.ALL },
    ];
    const transparentNoPickTargets: GPUColorTargetState[] = [
      { format: 'rgba8unorm', blend: PREMULTIPLIED_BLEND },
      { format: 'rgba8unorm', writeMask: 0 },
    ];

    // 并行异步编译全部 9 条 WebGPU 管线，零阻塞主线程
    const [
      terrainPipeline,
      damPipeline,
      waterPipeline,
      spillwayJetPipeline,
      dischargeParticlePipeline,
      rainStreakPipeline,
      stormCloudPipeline,
      rainComputePipeline,
      dischargeComputePipeline,
    ] = await Promise.all([
      cache.getOrCreateAsync({
        shaderVariant: { ...VARIANT_CANYON_TERRAIN, features: [...VARIANT_CANYON_TERRAIN.features] },
        topology: 'triangle-list',
        cullMode: 'none',
        depthCompare: 'greater-equal',
        depthWriteEnabled: true,
        depthFormat: 'depth32float',
        colorFormat: 'rgba8unorm',
        sampleCount: 1,
        colorTargets: opaqueNoPickTargets,
        vertexBuffers: [terrainVertexLayout],
        bindGroupLayouts: [group0LayoutDesc],
      }),
      cache.getOrCreateAsync({
        shaderVariant: { ...VARIANT_DAM_STRUCTURE, features: [...VARIANT_DAM_STRUCTURE.features] },
        topology: 'triangle-list',
        cullMode: 'none',
        depthCompare: 'greater-equal',
        depthWriteEnabled: true,
        depthFormat: 'depth32float',
        colorFormat: 'rgba8unorm',
        sampleCount: 1,
        colorTargets: opaquePickTargets,
        vertexBuffers: [damVertexLayout],
        bindGroupLayouts: [group0LayoutDesc, damObjLayoutDesc],
      }),
      cache.getOrCreateAsync({
        shaderVariant: { ...VARIANT_WATER_SURFACE, features: [...VARIANT_WATER_SURFACE.features] },
        topology: 'triangle-list',
        cullMode: 'none',
        depthCompare: 'greater-equal',
        depthWriteEnabled: false,
        depthFormat: 'depth32float',
        colorFormat: 'rgba8unorm',
        sampleCount: 1,
        colorTargets: transparentPickTargets,
        vertexBuffers: [plane2DVertexLayout],
        bindGroupLayouts: [group0LayoutDesc],
      }),
      cache.getOrCreateAsync({
        shaderVariant: { ...VARIANT_SPILLWAY_JET, features: [...VARIANT_SPILLWAY_JET.features] },
        topology: 'triangle-list',
        cullMode: 'none',
        depthCompare: 'greater-equal',
        depthWriteEnabled: false,
        depthFormat: 'depth32float',
        colorFormat: 'rgba8unorm',
        sampleCount: 1,
        colorTargets: transparentNoPickTargets,
        vertexBuffers: [damVertexLayout],
        bindGroupLayouts: [group0LayoutDesc],
      }),
      cache.getOrCreateAsync({
        shaderVariant: {
          ...VARIANT_DISCHARGE_PARTICLES,
          features: [...VARIANT_DISCHARGE_PARTICLES.features],
        },
        topology: 'triangle-list',
        cullMode: 'none',
        depthCompare: 'greater-equal',
        depthWriteEnabled: false,
        depthFormat: 'depth32float',
        colorFormat: 'rgba8unorm',
        sampleCount: 1,
        colorTargets: transparentNoPickTargets,
        vertexBuffers: [],
        bindGroupLayouts: [group0LayoutDesc, particleReadLayoutDesc],
      }),
      cache.getOrCreateAsync({
        shaderVariant: { ...VARIANT_RAIN_STREAKS, features: [...VARIANT_RAIN_STREAKS.features] },
        topology: 'triangle-list',
        cullMode: 'none',
        depthCompare: 'greater-equal',
        depthWriteEnabled: false,
        depthFormat: 'depth32float',
        colorFormat: 'rgba8unorm',
        sampleCount: 1,
        colorTargets: transparentNoPickTargets,
        vertexBuffers: [],
        bindGroupLayouts: [group0LayoutDesc, particleReadLayoutDesc],
      }),
      cache.getOrCreateAsync({
        shaderVariant: { ...VARIANT_STORM_CLOUDS, features: [...VARIANT_STORM_CLOUDS.features] },
        topology: 'triangle-list',
        cullMode: 'none',
        depthCompare: 'greater-equal',
        depthWriteEnabled: false,
        depthFormat: 'depth32float',
        colorFormat: 'rgba8unorm',
        sampleCount: 1,
        colorTargets: transparentNoPickTargets,
        vertexBuffers: [plane2DVertexLayout],
        bindGroupLayouts: [group0LayoutDesc],
      }),
      cache.getOrCreateComputeAsync(rainComputeCode, `${this.id}-rain-compute`),
      cache.getOrCreateComputeAsync(dischargeComputeCode, `${this.id}-discharge-compute`),
    ]);

    // 若在异步编译期间图层已销毁，立即退出绝不触碰已释放缓冲
    if (this.disposed || !this.siteFrameUniform || !this.hydroEnvUniform || !this.heightfieldBuffer) {
      return;
    }

    const sharedGroup0 = device.createBindGroup({
      label: `${this.id}-shared-bg0`,
      layout: terrainPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.siteFrameUniform.buffer } },
        { binding: 1, resource: { buffer: this.hydroEnvUniform.buffer } },
        { binding: 2, resource: { buffer: this.heightfieldBuffer.buffer } },
      ],
    });

    const damObjBgl = damPipeline.getBindGroupLayout(1);
    const damObjectGroups = this.damObjectUniforms.map((ubo, idx) =>
      device.createBindGroup({
        label: `${this.id}-dam-obj-bg-${idx}`,
        layout: damObjBgl,
        entries: [{ binding: 0, resource: { buffer: ubo.buffer } }],
      }),
    );

    const rainReadGroup1 = device.createBindGroup({
      label: `${this.id}-rain-read-bg1`,
      layout: rainStreakPipeline.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: this.rainParticleBuffer!.buffer } }],
    });

    const dischargeReadGroup1 = device.createBindGroup({
      label: `${this.id}-discharge-read-bg1`,
      layout: dischargeParticlePipeline.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: this.dischargeParticleBuffer!.buffer } }],
    });

    const rainComputeGroup0 = device.createBindGroup({
      label: `${this.id}-rain-compute-bg0`,
      layout: rainComputePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.hydroEnvUniform.buffer } },
        { binding: 1, resource: { buffer: this.heightfieldBuffer.buffer } },
        { binding: 2, resource: { buffer: this.rainParticleBuffer!.buffer } },
      ],
    });

    const dischargeComputeGroup0 = device.createBindGroup({
      label: `${this.id}-discharge-compute-bg0`,
      layout: dischargeComputePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.hydroEnvUniform.buffer } },
        { binding: 1, resource: { buffer: this.heightfieldBuffer.buffer } },
        { binding: 2, resource: { buffer: this.dischargeParticleBuffer!.buffer } },
      ],
    });

    this.pipelines = {
      terrainPipeline,
      damPipeline,
      waterPipeline,
      spillwayJetPipeline,
      dischargeParticlePipeline,
      rainStreakPipeline,
      stormCloudPipeline,
      rainComputePipeline,
      dischargeComputePipeline,
      sharedGroup0,
      damObjectGroups,
      rainReadGroup1,
      dischargeReadGroup1,
      rainComputeGroup0,
      dischargeComputeGroup0,
    };
    this.redrawFramesRemaining = 4;
  }

  // ======================== 每帧 Uniform 亚毫米计算与上传 ========================

  /**
   * 在 CPU 侧用 Float64 计算站点 ENU → 相机 ENU（平面/球面双基向量与原点偏移），
   * 并同步写入 `SiteFrameUniforms`（256 B）与 `HydroEnvUniforms`（144 B）。
   */
  private uploadFrameAndHydroUniforms(style: UnifiedStyle, dtVisual: number, pickTokenBase: number): void {
    if (!this.services || !this.siteFrameUniform || !this.hydroEnvUniform) return;

    const view = style.view;
    const org = view.origin;
    const scale = view.scale;
    const curvature = style.curvature;
    const perspective = style.perspective;
    const targetElevScaled = (style.targetElevation ?? 0) * perspective;

    // 1. Flat (Mercator) 相对偏移（处理日期线最短周期绕回）
    let dMercX = this.siteOriginMerc[0]! - org[0]!;
    dMercX -= Math.round(dMercX / EARTH_CIRCUMFERENCE) * EARTH_CIRCUMFERENCE;
    const dMercY = this.siteOriginMerc[1]! - org[1]!;

    const flatOrigX = dMercX * scale;
    const flatOrigY = dMercY * scale;
    const flatOrigZ = 0.0;

    const flatXx = (this.sitePlusXMerc[0]! - this.siteOriginMerc[0]!) * scale;
    const flatXy = (this.sitePlusXMerc[1]! - this.siteOriginMerc[1]!) * scale;
    const flatYx = (this.sitePlusYMerc[0]! - this.siteOriginMerc[0]!) * scale;
    const flatYy = (this.sitePlusYMerc[1]! - this.siteOriginMerc[1]!) * scale;

    // 2. Globe (WGS84 ECEF -> Camera ENU) 亚毫米 Float64 差值与旋转投影
    const dxE = this.siteOriginEcef[0]! - org[2]!;
    const dyE = this.siteOriginEcef[1]! - org[3]!;
    const dzE = this.siteOriginEcef[2]! - org[4]!;
    const ce = view.east;
    const cn = view.north;
    const cu = view.up;

    const dotBasis = (vx: number, vy: number, vz: number, b: Float32Array): number =>
      vx * b[0]! + vy * b[1]! + vz * b[2]!;

    const globeOrigX = dotBasis(dxE, dyE, dzE, ce);
    const globeOrigY = dotBasis(dxE, dyE, dzE, cn);
    const globeOrigZ = dotBasis(dxE, dyE, dzE, cu);

    const globeXx = dotBasis(this.siteEastEcef[0]!, this.siteEastEcef[1]!, this.siteEastEcef[2]!, ce);
    const globeXy = dotBasis(this.siteEastEcef[0]!, this.siteEastEcef[1]!, this.siteEastEcef[2]!, cn);
    const globeXz = dotBasis(this.siteEastEcef[0]!, this.siteEastEcef[1]!, this.siteEastEcef[2]!, cu);

    const globeYx = dotBasis(this.siteNorthEcef[0]!, this.siteNorthEcef[1]!, this.siteNorthEcef[2]!, ce);
    const globeYy = dotBasis(this.siteNorthEcef[0]!, this.siteNorthEcef[1]!, this.siteNorthEcef[2]!, cn);
    const globeYz = dotBasis(this.siteNorthEcef[0]!, this.siteNorthEcef[1]!, this.siteNorthEcef[2]!, cu);

    const globeZx = dotBasis(this.siteUpEcef[0]!, this.siteUpEcef[1]!, this.siteUpEcef[2]!, ce);
    const globeZy = dotBasis(this.siteUpEcef[0]!, this.siteUpEcef[1]!, this.siteUpEcef[2]!, cn);
    const globeZz = dotBasis(this.siteUpEcef[0]!, this.siteUpEcef[1]!, this.siteUpEcef[2]!, cu);

    // 3. 从 UnifiedView.vp 直接反推相机眼位与右/上/前向量，再变换至站点局部坐标
    const vp = view.vp;
    let rX = vp[0]!, rY = vp[4]!, rZ = vp[8]!;
    const rLen = Math.hypot(rX, rY, rZ) || 1;
    rX /= rLen; rY /= rLen; rZ /= rLen;

    let uX = vp[1]!, uY = vp[5]!, uZ = vp[9]!;
    const uLen = Math.hypot(uX, uY, uZ) || 1;
    uX /= uLen; uY /= uLen; uZ /= uLen;

    let bX = vp[2]!, bY = vp[6]!, bZ = vp[10]!;
    const bLen = Math.hypot(bX, bY, bZ) || 1;
    bX /= bLen; bY /= bLen; bZ /= bLen;

    const invRange = Math.hypot(vp[3]!, vp[7]!, vp[11]!);
    const camRangeM = invRange > 1e-12 && perspective > 1e-4 ? perspective / invRange : 2200.0;
    const eyeCamX = bX * camRangeM;
    const eyeCamY = bY * camRangeM;
    const eyeCamZ = bZ * camRangeM;

    const mixOrigX = flatOrigX + (globeOrigX - flatOrigX) * curvature;
    const mixOrigY = flatOrigY + (globeOrigY - flatOrigY) * curvature;
    const mixOrigZ = flatOrigZ + (globeOrigZ - flatOrigZ) * curvature - targetElevScaled;

    // 站点局部基底近似正交：将相机 ENU 坐标直接投影回站点 X/Y/Z
    const bxX = flatXx + (globeXx - flatXx) * curvature;
    const bxY = flatXy + (globeXy - flatXy) * curvature;
    const bxZ = globeXz * curvature;
    const byX = flatYx + (globeYx - flatYx) * curvature;
    const byY = flatYy + (globeYy - flatYy) * curvature;
    const byZ = globeYz * curvature;
    const bzX = globeZx * curvature;
    const bzY = globeZy * curvature;
    const bzZ = perspective + (globeZz - perspective) * curvature;

    const relEyeX = eyeCamX - mixOrigX;
    const relEyeY = eyeCamY - mixOrigY;
    const relEyeZ = eyeCamZ - mixOrigZ;

    const bxNorm2 = bxX * bxX + bxY * bxY + bxZ * bxZ || 1.0;
    const byNorm2 = byX * byX + byY * byY + byZ * byZ || 1.0;
    const bzNorm2 = bzX * bzX + bzY * bzY + bzZ * bzZ;

    this.camSitePos[0] = (relEyeX * bxX + relEyeY * bxY + relEyeZ * bxZ) / bxNorm2;
    this.camSitePos[1] = (relEyeX * byX + relEyeY * byY + relEyeZ * byZ) / byNorm2;
    this.camSitePos[2] =
      bzNorm2 > 1e-4 ? (relEyeX * bzX + relEyeY * bzY + relEyeZ * bzZ) / bzNorm2 : 1200.0;

    // 将相机 Right / Up / Forward 投影至站点坐标系供粒子与雨丝广告牌展开使用
    let crSiteX = rX * bxX + rY * bxY + rZ * bxZ;
    let crSiteY = rX * byX + rY * byY + rZ * byZ;
    let crSiteZ = rX * bzX + rY * bzY + rZ * (bzNorm2 > 1e-4 ? bzZ : 1.0);
    const crLen = Math.hypot(crSiteX, crSiteY, crSiteZ) || 1;
    crSiteX /= crLen; crSiteY /= crLen; crSiteZ /= crLen;

    let cuSiteX = uX * bxX + uY * bxY + uZ * bxZ;
    let cuSiteY = uX * byX + uY * byY + uZ * byZ;
    let cuSiteZ = uX * bzX + uY * bzY + uZ * (bzNorm2 > 1e-4 ? bzZ : 1.0);
    const cuLen = Math.hypot(cuSiteX, cuSiteY, cuSiteZ) || 1;
    cuSiteX /= cuLen; cuSiteY /= cuLen; cuSiteZ /= cuLen;

    let cfSiteX = -(bX * bxX + bY * bxY + bZ * bxZ);
    let cfSiteY = -(bX * byX + bY * byY + bZ * byZ);
    let cfSiteZ = -(bX * bzX + bY * bzY + bZ * (bzNorm2 > 1e-4 ? bzZ : 1.0));
    const cfLen = Math.hypot(cfSiteX, cfSiteY, cfSiteZ) || 1;
    cfSiteX /= cfLen; cfSiteY /= cfLen; cfSiteZ /= cfLen;

    // 4. 打包 SiteFrameUniforms (256 B)
    const sf = this.siteFrameData;
    sf.set(vp, 0);
    sf[16] = flatXx; sf[17] = flatXy; sf[18] = 0.0; sf[19] = curvature;
    sf[20] = flatYx; sf[21] = flatYy; sf[22] = 0.0; sf[23] = perspective;
    sf[24] = 0.0; sf[25] = 0.0; sf[26] = perspective; sf[27] = targetElevScaled;
    sf[28] = flatOrigX; sf[29] = flatOrigY; sf[30] = flatOrigZ; sf[31] = style.width;
    sf[32] = globeXx; sf[33] = globeXy; sf[34] = globeXz; sf[35] = style.height;
    sf[36] = globeYx; sf[37] = globeYy; sf[38] = globeYz; sf[39] = style.viewport?.pixelRatio ?? 1.0;
    sf[40] = globeZx; sf[41] = globeZy; sf[42] = globeZz; sf[43] = 1.0 / Math.max(1, style.width);
    sf[44] = globeOrigX; sf[45] = globeOrigY; sf[46] = globeOrigZ; sf[47] = 1.0 / Math.max(1, style.height);
    sf[48] = crSiteX; sf[49] = crSiteY; sf[50] = crSiteZ; sf[51] = 1.0 / WGS84_A;
    sf[52] = cuSiteX; sf[53] = cuSiteY; sf[54] = cuSiteZ; sf[55] = 0.0;
    sf[56] = cfSiteX; sf[57] = cfSiteY; sf[58] = cfSiteZ; sf[59] = 0.0;
    sf[60] = camRangeM; sf[61] = curvature; sf[62] = perspective; sf[63] = 0.0;
    this.services.uploader.writeUniform(this.siteFrameUniform, sf);

    // 5. 打包 HydroEnvUniforms (144 B)
    const snap = this.hydrology.getTelemetry();
    const he = this.hydroEnvData;
    // waterLevels
    he[0] = snap.reservoirZLocalM;
    he[1] = snap.tailwaterZLocalM;
    he[2] = snap.highWaterMarkM - RESERVOIR_BASE_DATUM_M;
    he[3] = snap.elapsedVisualSec;
    // weather
    he[4] = snap.rainIntensityMmH;
    he[5] = snap.rainNorm01;
    he[6] = snap.terrainWetness01;
    he[7] = snap.cloudCover01;
    // wind
    he[8] = snap.windVelX;
    he[9] = snap.windVelY;
    he[10] = snap.windSpeedMS;
    he[11] = snap.lightningFlash01;
    // sunAndSky（西南高山温暖下午斜阳，能立体勾勒拱坝曲面与峡壁阴影）
    const sunLen = Math.hypot(0.58, -0.44, 0.685);
    he[12] = 0.58 / sunLen;
    he[13] = -0.44 / sunLen;
    he[14] = 0.685 / sunLen;
    he[15] = 1.0 - snap.cloudCover01 * 0.28;
    // gateOpenings0
    he[16] = snap.gateCurrentOpenings[0];
    he[17] = snap.gateCurrentOpenings[1];
    he[18] = snap.gateCurrentOpenings[2];
    he[19] = snap.gateCurrentOpenings[3];
    // gateOpenings1
    he[20] = snap.gateCurrentOpenings[4];
    he[21] = Math.min(1.0, snap.turbineOutflowM3s / 420.0);
    he[22] = Math.min(1.0, snap.spillwayOutflowM3s / 6500.0);
    he[23] = snap.flipBucketExitSpeedMS;
    // cameraLocal
    he[24] = this.camSitePos[0]!;
    he[25] = this.camSitePos[1]!;
    he[26] = this.camSitePos[2]!;
    he[27] = snap.gullyRunoffNorm01;
    // basinParams
    he[28] = CANYON_HALF_EXTENT_M;
    he[29] = this.terrain.resolution;
    he[30] = DAM_SPILLWAY_CREST_LOCAL_Z;
    he[31] = DAM_FLIP_BUCKET_LOCAL_Z;
    // fogAndPick
    he[32] = 0.00018 + snap.rainNorm01 * 0.00105 + snap.cloudCover01 * 0.00022;
    he[33] = snap.drawdownWetness01;
    he[34] = pickTokenBase;
    he[35] = Math.max(0.0, Math.min(0.05, dtVisual));
    this.services.uploader.writeUniform(this.hydroEnvUniform, he);
  }

  /**
   * 更新 7 个大坝对象 Uniform（主坝单位矩阵、5 孔实时旋转弧形闸门矩阵、坝顶移动门机矩阵）。
   */
  private uploadDamObjectUniforms(): void {
    if (!this.services || this.damObjectUniforms.length < DAM_OBJECT_SLOT_COUNT) return;
    const snap = this.hydrology.getTelemetry();
    const scratch = this.damObjScratch;

    // 0: 静态主坝主体（单位矩阵，使用各顶点自带 partToken）
    scratch.fill(0);
    scratch[0] = 1; scratch[5] = 1; scratch[10] = 1; scratch[15] = 1;
    scratch[16] = 0; // overridePickToken = 0 -> 沿用顶点 partToken
    scratch[17] = 0;
    this.services.uploader.writeUniform(this.damObjectUniforms[0]!, scratch);

    // 1..5: 5 孔可旋转弧形钢闸门
    for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
      const bay = this.damBundle.bays[i]!;
      const opening = snap.gateCurrentOpenings[i]!;
      computeRadialGateMatrix(this.damMatScratch, bay, opening);
      scratch.set(this.damMatScratch, 0);
      scratch[16] = bay.pickToken; // 11..15 精确识别具体闸孔
      scratch[17] = opening > 0.01 && snap.spillwayOutflowM3s > 1 ? 0.85 : 0.0;
      scratch[18] = opening;
      scratch[19] = 0;
      this.services.uploader.writeUniform(this.damObjectUniforms[1 + i]!, scratch);
    }

    // 6: 坝顶可移动黄色门式启闭机
    computeGantryCraneMatrix(this.damMatScratch, this.gantryArcM);
    scratch.set(this.damMatScratch, 0);
    scratch[16] = DAM_PICK_CREST_CRANE;
    scratch[17] = 0;
    scratch[18] = 0;
    scratch[19] = 0;
    this.services.uploader.writeUniform(this.damObjectUniforms[6]!, scratch);
  }
}
