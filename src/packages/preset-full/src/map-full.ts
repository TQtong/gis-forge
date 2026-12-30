import {
  GeoForgeError,
  GeoForgeErrorCode,
  type LayerSpec,
  type MapMouseEvent,
} from '../../preset-2d/src/index.ts';
import { Map25D, type Map25DOptions } from '../../preset-25d/src/index.ts';
import { GeoForgeError as CoreError } from '../../core/src/index.ts';
import type { Feature, FilterExpression, CameraState } from '../../core/src/types/index.ts';
import { UnifiedFrame } from '../../gpu/src/index.ts';
import {
  createSceneGraph,
  isUnifiedCustomLayer,
  UnifiedLayer,
  UnifiedRaster,
  type UnifiedCustomLayer,
  type UnifiedStyle,
  type WorldLayerOptions,
} from '../../scene/src/index.ts';
import {
  UnifiedAnchorSolver,
  UnifiedOrbit,
  WorldCamera,
  type UnifiedEye,
  type UnifiedTerrainConstraint,
  type WorldMode,
  type WorldTarget,
} from '../../view-morph/src/index.ts';
import { computeSunDirectionECEF } from '../../globe/src/index.ts';
import { UnifiedTileset } from '../../layer-3dtiles/src/index.ts';
import { createTerrainElevationLayer, type TerrainElevationLayer } from '../../layer-cesium-terrain/src/index.ts';
import { UnifiedVectorTiles } from '../../layer-tile-vector/src/index.ts';
import { matchesGeoJSONFilter } from '../../layer-geojson/src/index.ts';

const RAD = Math.PI / 180;
const MAX_TOKEN = 0xffffff;
/** A planar horizon becomes singular near 90°. WGS84 sunsets use a shallower line of sight. */
const PLANAR_PITCH = 85,
  ORBIT_PITCH = 89;
/** 统一 3D/2.5D 地图的地形瓦片并发请求上限，匹配 HTTP/2 多路复用并加速山体首帧成型。 */
const TERRAIN_MAX_CONCURRENT_REQUESTS = 16;
/** 默认 3D 拖拽旋转惯性系数，对标 CesiumJS `ScreenSpaceCameraController.inertiaSpin = 0.9`。 */
const DEFAULT_INERTIA_SPIN = 0.9;
/** 惯性系数允许的最大值，防止阻尼过小导致地球永不停止。 */
const MAX_INERTIA_SPIN = 0.98;
/** 将 Cesium 风格 `inertiaSpin ∈ [0, 0.98]` 映射为每秒指数衰减速率的比例因子（`0.9 -> 4.5 s⁻¹`）。 */
const INERTIA_DECAY_SCALE = 45;
/** 触发惯性滑行的最小有效采样间隔（ms），过滤同步合成测试事件与极端时钟抖动。 */
const INERTIA_MIN_SAMPLE_DT_MS = 4;
/** 触发惯性滑行的最大有效采样间隔（ms），超过此间隔视为停顿而非连续滑动。 */
const INERTIA_MAX_SAMPLE_DT_MS = 100;
/** 松手前最后一次移动距松手时刻的最大允许静默时间（ms）；用户先停稳再松手不触发滑行。 */
const INERTIA_MAX_RELEASE_IDLE_MS = 60;
/** 触发松手惯性的最小屏幕速度阈值（CSS px/s），避免慢速精确定位产生额外漂移。 */
const INERTIA_MIN_START_SPEED_PX_S = 80;
/** 触发松手惯性的最小角速度阈值（度/秒），防止贴极锁墙原地拖拽触发无效滑行。 */
const INERTIA_MIN_ANGULAR_SPEED_DEG_S = 1e-3;
/** 惯性滑行终止阈值（单帧等效屏幕位移 CSS px），低于四分之一像素即平稳停靠。 */
const INERTIA_STOP_STEP_PX = 0.25;
/** 惯性滑行终止角位移阈值（度/帧），避免高纬度极锁后产生亚微度空转。 */
const INERTIA_STOP_ANGLE_DEG = 1e-5;
/** 单帧最大惯性角步长（度），避免后台切回或极端帧间隔造成画面突跳。 */
const INERTIA_MAX_STEP_DEG = 25;
/** 拖拽速度指数滑动平均权重（新样本权重），抑制高频鼠标抖动。 */
const INERTIA_VELOCITY_BLEND = 0.45;
/** 与 UnifiedAnchorSolver / CesiumJS `EPSILON2 = 1e-2 rad` 对齐的极轴最大安全纬度（度）。 */
const MAX_CONSTRAINED_POLAR_LAT = 90 - (1e-2 * 180) / Math.PI;
/** 无约束模式惯性纬度安全上界（度），防止极点精确奇异。 */
const MAX_UNCONSTRAINED_INERTIA_LAT = 89.99;
/** 传递给自定义 WebGPU 图层与 Compute Pass 的最大单帧物理时间步长（秒），避免后台切回造成粒子爆飞。 */
const MAX_CUSTOM_FRAME_DT_S = 0.1;

/** 统一主通道可渲染图层联合类型（内置 UnifiedLayer 或自定义 WebGPU 图层）。 */
type RenderableWorldLayer = UnifiedLayer | UnifiedCustomLayer;

/** 单帧拾取快照条目：统一映射内置要素批次与自定义 WebGPU 图层的 Color-ID 区间。 */
type PickSnapshotEntry =
  | {
      /** 条目类型：内置 UnifiedLayer 批次。 */
      readonly kind: 'unified';
      /** 对应图层实例。 */
      readonly layer: UnifiedLayer;
      /** 当前帧绘制批次引用。 */
      readonly batch: UnifiedLayer['batch'];
      /** 1-based 起始全局 token。 */
      readonly first: number;
    }
  | {
      /** 条目类型：自定义 WebGPU 图层。 */
      readonly kind: 'custom';
      /** 对应自定义图层实例。 */
      readonly layer: UnifiedCustomLayer;
      /** 1-based 起始全局 token。 */
      readonly first: number;
      /** 本帧分配的局部 token 数量。 */
      readonly count: number;
    };

/**
 * 将经度差或绝对经度规范化至 `[-180, 180)` 区间。
 * @param lonDeg 经度或经度差（度）。
 * @returns 规范化后的经度（度）。
 * @example wrapLongitudeDeg(185)
 */
function wrapLongitudeDeg(lonDeg: number): number {
  return ((((lonDeg + 180) % 360) + 360) % 360) - 180;
}

const KINDS = ['raster', 'fill', 'line', 'circle', 'fill-extrusion', 'mesh'] as const;

/** Full map configuration. A single geographic scene survives all view changes. */
export interface MapFullOptions extends Map25DOptions {
  /** Initial world projection. */ readonly mode: WorldMode;
  /** Optional synchronous height cache in WGS84 metres. */ readonly elevation?: (
    lon: number,
    lat: number,
  ) => number | null;
  /**
   * Lock 3D globe left-drag rotation to Earth's North-South polar axis (`UNIT_Z`),
   * matching CesiumJS's default `camera.constrainedAxis = Cartesian3.UNIT_Z`.
   * Defaults to `true` so dragging stops cleanly at the North and South Poles without flipping upside down.
   */
  readonly constrainPolarAxis?: boolean;
  /**
   * 3D globe spin inertia decay factor in `[0, 0.98]`, matching CesiumJS `ScreenSpaceCameraController.inertiaSpin`.
   * Defaults to `0.9` for smooth coast-to-stop deceleration after a drag flick; set `0` to disable inertia.
   */
  readonly inertiaSpin?: number;
}

/**
 * Validate before allocating a DOM surface.
 * @param mode Requested preset.
 * @example checkMode('3d')
 */
function checkMode(mode: WorldMode): void {
  if (!['2d', '25d', '3d'].includes(mode))
    throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Unknown projection.', { mode });
}

/** Persistent geodetic map. Device, sources, interaction bindings and scene graph share one lifetime.
 * @example const map=new MapFull({container:'#map',mode:'2d',center:[121.495,31.24],zoom:15})
 * @stability experimental
 */
export class MapFull extends Map25D {
  private mode: WorldMode;
  /** Whether 3D globe dragging enforces Cesium-style UNIT_Z polar axis locking. */
  private constrainPolarAxis: boolean;
  /** Cesium-aligned 3D drag spin inertia factor (`0` disables, `0.9` default). */
  private readonly inertiaSpinFactor: number;
  /** Active 3D drag spin inertia state in angular velocity space (deg/s) for zero-reversal polar coasting. */
  private inertiaActive = false;
  private inertiaScreenSpeed = 0;
  private inertiaOmegaLon = 0;
  private inertiaOmegaLat = 0;
  private inertiaAccumDx = 0;
  private inertiaAccumDy = 0;
  private inertiaAccumDLon = 0;
  private inertiaAccumDLat = 0;
  private inertiaWindowStartMs = 0;
  private dragSampleCount = 0;
  private lastDragMoveMs = 0;
  private lastDragLon = 0;
  private lastDragLat = 0;
  private readonly world = new WorldCamera();
  private readonly anchorSolver = new UnifiedAnchorSolver();
  /** Reusable `[lon, lat, bearingDeg]` output tuple for zero-allocation 3D globe drags. */
  private readonly dragPose: [number, number, number] = [0, 0, 0];
  private readonly graph = createSceneGraph();
  private readonly sharedScene: Map25D['scene'] = { layers: this._layerInstances };
  /** Only explicit requests may produce a modechange event. */
  private settledMode: WorldMode;
  private pickSnapshot: readonly PickSnapshotEntry[] = [];
  private pickZoom = 0;
  private readonly viewport = { width: 1, height: 1, physicalWidth: 1, physicalHeight: 1, pixelRatio: 1 };
  private readonly pose: UnifiedStyle = {
    perspective: 0,
    curvature: 0,
    atmosphere: true,
    shadows: true,
    sun: new Float32Array([0.6, 0.78, 0.2]),
    width: 1,
    height: 1,
    viewport: this.viewport,
    view: this.world.view,
  };
  private readonly clips = { near: 1, far: 1e7, orthographic: true };
  private readonly lifetime = new AbortController();
  private readonly sample?: MapFullOptions['elevation'];
  private terrainScale = 1;
  /** Last finite exaggerated focus elevation retained while streaming DEM tiles arrive. */
  private lastTargetElevation = 0;
  /** Reusable exaggerated `[min, max]` terrain bounds in metres for far-plane calculation. */
  private readonly terrainBounds: [number, number] = [0, 0];
  /** Zero-allocation terrain collision descriptor reused across synchronize() calls. */
  private readonly terrainConstraint: {
    /** Conservative exaggerated ground sampler in WGS84 metres. */
    sample: (lon: number, lat: number) => number | null;
    /** Vertical shift already subtracted from rendered relief vertices, metres. */
    targetShift: number;
    /** Exaggerated terrain elevation bounds `[min, max]` in metres. */
    elevationRange: [number, number];
  } = {
    sample: (lon, lat) => this.collisionElevation(lon, lat),
    targetShift: 0,
    elevationRange: this.terrainBounds,
  };
  private readonly terrainLayers = new Map<string, TerrainElevationLayer>();
  /** 正在经由 `addCustomLayer` 挂入主场景的自定义 WebGPU 图层临时暂存表。 */
  private readonly pendingCustomLayers = new Map<string, UnifiedCustomLayer>();
  /** 当前已注册的自定义 WebGPU 图层集合（按图层 ID 索引）。 */
  private readonly customLayers = new Map<string, UnifiedCustomLayer>();
  /** 本帧分配给各自定义 WebGPU 图层的 Color-ID 拾取基址偏移。 */
  private readonly customPickOffsets = new Map<string, number>();
  /** 最近一帧传入 Compute Pass 的安全时间步长（秒）。 */
  private lastRenderDt = 0;
  private frame?: UnifiedFrame;
  private readonly orbit = new UnifiedOrbit();

  private serial = 0;
  private index = 0;
  private redraw = true;
  private last: readonly RenderableWorldLayer[] = [];
  private readonly invalidate = (): void => {
    this.redraw = true;
  };
  private readonly report = (cause: unknown): void => {
    if (this._destroyed || this.lifetime.signal.aborted || !this.loaded()) return;
    // Core and the public preset have different error constructors. Preserve
    // tile context so a recoverable request is not reported as device failure.
    if (cause instanceof CoreError && cause.code === GeoForgeErrorCode.SOURCE_LOAD_FAILED) {
      cause = new GeoForgeError(GeoForgeErrorCode.SOURCE_LOAD_FAILED, cause.message, cause.context, cause);
    }
    const error =
      cause instanceof GeoForgeError
        ? cause
        : new GeoForgeError(
            GeoForgeErrorCode.GPU_INIT_FAILED,
            cause instanceof Error ? cause.message : 'Scene rendering failed.',
            {},
            cause,
          );
    this._emitBase('error', { type: 'error', target: this, error });
  };

  /** Construct exactly one map surface. @param options Initial view. @example new MapFull(options) @stability experimental */
  constructor(options: MapFullOptions) {
    checkMode(options?.mode);
    super({
      ...options,
      maxPitch: Math.min(ORBIT_PITCH, options.maxPitch ?? ORBIT_PITCH),
      pitch: options.mode === '2d' ? 0 : (options.pitch ?? (options.mode === '25d' ? 45 : 0)),
      bearing: options.mode === '2d' ? 0 : options.bearing,
    });
    this.mode = this.settledMode = options.mode;
    this.constrainPolarAxis = options.constrainPolarAxis !== false;
    const rawInertia = options.inertiaSpin ?? DEFAULT_INERTIA_SPIN;
    this.inertiaSpinFactor = Number.isFinite(rawInertia)
      ? Math.max(0, Math.min(MAX_INERTIA_SPIN, rawInertia))
      : DEFAULT_INERTIA_SPIN;
    this._pitch = Math.min(this._pitch, this._maxPitchRadians);
    this.sample = options.elevation;
    this.world.values[5] = Number(this.mode !== '2d');
    this.world.values[6] = Number(this.mode === '3d');
    // Map25D applies its Mercator limit before the derived camera exists. Restore
    // a polar starting point only when the caller did not request bounds fitting.
    if (this.mode === '3d' && options.center && !options.bounds) super.setCenter(options.center);
    this.synchronize();
    this._encodeScene = (dt, now) => this.renderWorld(dt, now);
    this._releaseFrameOwner = () => {
      this.lifetime.abort();
      this.cancelInertia();
      this.world.stop();
      this.frame?.destroy();
      this.frame = undefined;
      for (const layer of this._layerInstances.values()) this.graph.removeLayer(layer.id);
      this.terrainLayers.clear();
      this.pendingCustomLayers.clear();
      this.customLayers.clear();
      this.customPickOffsets.clear();
      this.lastTargetElevation = 0;
      this.last = [];
      this.pickSnapshot = [];
    };
    this._pickLayerEvent = (event) => this.dispatchPick(event);
    for (const event of ['move', 'zoom', 'resize', 'data'] as const) this.on(event, this.invalidate);
    const interrupt = (): void => {
      if (this.isMoving()) this.stop();
    };
    if (options.interactive !== false) {
      for (const type of ['pointerdown', 'wheel'])
        this._canvas.addEventListener(type, interrupt, { capture: true, signal: this.lifetime.signal });
      this.installTouch(options.dragPan !== false, options.scrollZoom !== false);
    }
  }

  /** @inheritdoc */
  protected override get _maxPitchRadians(): number {
    if (this.mode === '2d' && this.world?.values[5] === 0) return 0;
    // The base constructor runs before the mode is set. Preserve its validated
    // observer angle until the actual endpoint is known.
    if (!this.mode || this.mode === '3d' || this.world?.values[6] > 0) return super._maxPitchRadians;
    return Math.min(PLANAR_PITCH * RAD, super._maxPitchRadians);
  }
  /** @inheritdoc */
  override get scene(): Map25D['scene'] {
    this._ensureAlive();
    return this.sharedScene;
  }
  /** @inheritdoc */
  override get camera(): Map25D['camera'] {
    return { ...super.camera, getPitch: () => (this.world ? this.synchronize().pitch : this._pitch) };
  }

  /**
   * Retain the full WGS84 latitude range while the surface is curved.
   * @param center Validated longitude and latitude in degrees.
   * @returns A canonical centre in the active projection.
   * @example this._normalizeCenter([185, 88])
   * @stability internal
   */
  protected override _normalizeCenter(center: [number, number]): [number, number] {
    const canonical = super._normalizeCenter(center);
    if (this.mode === '3d' || this.world?.values[6] > 0) canonical[1] = center[1];
    return canonical;
  }

  /**
   * Query whether 3D globe dragging locks rotation to Earth's North-South polar axis (`UNIT_Z`).
   * @returns `true` when polar gimbal-lock clamping is active (CesiumJS default).
   * @example map.getConstrainPolarAxis()
   * @stability experimental
   */
  public getConstrainPolarAxis(): boolean {
    this._ensureAlive();
    return this.constrainPolarAxis;
  }

  /**
   * Toggle Cesium-style `UNIT_Z` polar axis locking for 3D globe dragging.
   * @param enabled `true` locks North/South pole clamping; `false` allows free over-the-pole trackball rotation.
   * @returns Current MapFull instance for chaining.
   * @example map.setConstrainPolarAxis(true)
   * @stability experimental
   */
  public setConstrainPolarAxis(enabled: boolean): this {
    this._ensureAlive();
    this.constrainPolarAxis = Boolean(enabled);
    return this;
  }

  /**
   * Keep the same visible ellipsoid point below the pointer. Rays beyond the
   * horizon and unreachable positions use a bounded, orientation-preserving pan.
   * @param anchor Geodetic location before the gesture, or null for sky.
   * @param point New pointer, in CSS pixels.
   * @param previous Previous pointer, in CSS pixels.
   * @returns The solved centre, or null if only the zoom should change.
   * @example this._alignGround([121, 31], [450, 380], [453, 372])
   * @stability internal
   */
  protected override _alignGround(
    anchor: [number, number] | null,
    point: [number, number],
    previous: [number, number],
  ): [number, number] | null {
    if (this.mode !== '3d') return super._alignGround(anchor, point, previous);
    const center = this.getCenter(),
      zoom = this.getZoom();
    const bearing = this.getBearing(),
      pitch = this.getPitch();
    const { width, height } = this.pose;
    const pose = this.dragPose;
    if (
      !this.anchorSolver.drag(
        pose,
        anchor,
        point,
        previous,
        center,
        zoom,
        bearing,
        pitch,
        width,
        height,
        this.constrainPolarAxis,
      )
    ) {
      return null;
    }
    if (pose[2] !== bearing) {
      // Maintain Map25D's [0, 360) bearing convention in radians when unconstrained over-the-pole rotation updates bearing.
      const normalized = ((pose[2] % 360) + 360) % 360;
      this._bearing = normalized * RAD;
    }
    center[0] = pose[0];
    center[1] = pose[1];
    return center;
  }

  /**
   * Immediately halt any active 3D drag spin inertia without emitting spurious camera jumps.
   * @example this.cancelInertia()
   */
  private cancelInertia(): void {
    this.inertiaActive = false;
    this.inertiaScreenSpeed = 0;
    this.inertiaOmegaLon = 0;
    this.inertiaOmegaLat = 0;
    this.inertiaAccumDx = 0;
    this.inertiaAccumDy = 0;
    this.inertiaAccumDLon = 0;
    this.inertiaAccumDLat = 0;
    this.inertiaWindowStartMs = 0;
    this.dragSampleCount = 0;
    this.lastDragMoveMs = 0;
  }

  /** @inheritdoc */
  protected override _onDragPanStart(): void {
    this.cancelInertia();
    const now = performance.now();
    this.lastDragMoveMs = now;
    this.inertiaWindowStartMs = now;
    this.lastDragLon = this._center[0];
    this.lastDragLat = this._center[1];
  }

  /** @inheritdoc */
  protected override _onDragPanMove(
    previous: readonly [number, number],
    point: readonly [number, number],
    timestampMs: number,
  ): void {
    const curLon = this._center[0];
    const curLat = this._center[1];
    const dLon = wrapLongitudeDeg(curLon - this.lastDragLon);
    const dLat = curLat - this.lastDragLat;
    this.lastDragLon = curLon;
    this.lastDragLat = curLat;

    if (this.mode !== '3d' || this.inertiaSpinFactor <= 0) return;
    if (timestampMs - this.lastDragMoveMs > INERTIA_MAX_SAMPLE_DT_MS) {
      // Mid-drag pause longer than 100 ms resets velocity so pausing before release never coasts.
      this.inertiaScreenSpeed = 0;
      this.inertiaOmegaLon = 0;
      this.inertiaOmegaLat = 0;
      this.inertiaAccumDx = 0;
      this.inertiaAccumDy = 0;
      this.inertiaAccumDLon = 0;
      this.inertiaAccumDLat = 0;
      this.dragSampleCount = 0;
      this.inertiaWindowStartMs = timestampMs;
    }
    this.lastDragMoveMs = timestampMs;
    this.inertiaAccumDx += point[0] - previous[0];
    this.inertiaAccumDy += point[1] - previous[1];
    this.inertiaAccumDLon += dLon;
    this.inertiaAccumDLat += dLat;

    const windowMs = timestampMs - this.inertiaWindowStartMs;
    // Accumulate displacement over >= 4 ms so 250–1000 Hz high-polling mice produce smooth
    // angular velocity samples while synchronous 0 ms unit tests never arm inertia.
    if (windowMs < INERTIA_MIN_SAMPLE_DT_MS) {
      return;
    }
    const windowSec = windowMs / 1000;
    const screenSpeed = Math.hypot(this.inertiaAccumDx, this.inertiaAccumDy) / windowSec;
    const omegaLon = this.inertiaAccumDLon / windowSec;
    const omegaLat = this.inertiaAccumDLat / windowSec;
    if (this.dragSampleCount === 0) {
      this.inertiaScreenSpeed = screenSpeed;
      this.inertiaOmegaLon = omegaLon;
      this.inertiaOmegaLat = omegaLat;
    } else {
      const a = INERTIA_VELOCITY_BLEND;
      this.inertiaScreenSpeed = this.inertiaScreenSpeed * (1 - a) + screenSpeed * a;
      this.inertiaOmegaLon = this.inertiaOmegaLon * (1 - a) + omegaLon * a;
      this.inertiaOmegaLat = this.inertiaOmegaLat * (1 - a) + omegaLat * a;
    }
    this.inertiaAccumDx = 0;
    this.inertiaAccumDy = 0;
    this.inertiaAccumDLon = 0;
    this.inertiaAccumDLat = 0;
    this.inertiaWindowStartMs = timestampMs;
    this.dragSampleCount++;
  }

  /** @inheritdoc */
  protected override _onDragPanEnd(_point: readonly [number, number], timestampMs: number): void {
    if (this.mode !== '3d' || this.inertiaSpinFactor <= 0 || this.dragSampleCount < 1) {
      this.cancelInertia();
      return;
    }
    const idleMs = timestampMs - this.lastDragMoveMs;
    const angularSpeed = Math.hypot(this.inertiaOmegaLon, this.inertiaOmegaLat);
    if (
      idleMs > INERTIA_MAX_RELEASE_IDLE_MS ||
      this.inertiaScreenSpeed < INERTIA_MIN_START_SPEED_PX_S ||
      angularSpeed < INERTIA_MIN_ANGULAR_SPEED_DEG_S
    ) {
      this.cancelInertia();
      return;
    }
    this.inertiaActive = true;
    this.redraw = true;
  }

  /**
   * Advance Cesium-style exponential spin inertia by one render frame in spherical angular
   * velocity space `(omegaLon, omegaLat)`. Integrating angular velocity directly instead of
   * replaying a fixed screen pixel avoids polar sign reversal when coasting near ±90° and
   * avoids limb misses near the horizon, in O(1) time per frame.
   * @param dt Frame delta in seconds.
   * @example this.advanceInertia(0.016)
   */
  private advanceInertia(dt: number): void {
    if (!this.inertiaActive || this.mode !== '3d' || this.world.running || !(dt > 0)) {
      if (this.inertiaActive && (this.mode !== '3d' || this.world.running)) {
        this.cancelInertia();
      }
      return;
    }
    const decayRate = (1 - this.inertiaSpinFactor) * INERTIA_DECAY_SCALE;
    const decay = Math.exp(-decayRate * dt);
    this.inertiaScreenSpeed *= decay;
    this.inertiaOmegaLon *= decay;
    this.inertiaOmegaLat *= decay;

    let stepLon = this.inertiaOmegaLon * dt;
    let stepLat = this.inertiaOmegaLat * dt;
    const stepPx = this.inertiaScreenSpeed * dt;
    const angStep = Math.hypot(stepLon, stepLat);
    if (
      !Number.isFinite(stepPx) ||
      !Number.isFinite(angStep) ||
      stepPx < INERTIA_STOP_STEP_PX ||
      angStep < INERTIA_STOP_ANGLE_DEG
    ) {
      this.cancelInertia();
      this._emitBase('moveend', { type: 'moveend', target: this });
      return;
    }
    if (angStep > INERTIA_MAX_STEP_DEG) {
      const scale = INERTIA_MAX_STEP_DEG / angStep;
      stepLon *= scale;
      stepLat *= scale;
    }

    const curLat = this._center[1];
    const rawLat = curLat + stepLat;
    let nextLat = rawLat;
    if (this.constrainPolarAxis) {
      if (rawLat > MAX_CONSTRAINED_POLAR_LAT) {
        nextLat = Math.max(MAX_CONSTRAINED_POLAR_LAT, curLat);
        this.inertiaOmegaLat = 0;
      } else if (rawLat < -MAX_CONSTRAINED_POLAR_LAT) {
        nextLat = Math.min(-MAX_CONSTRAINED_POLAR_LAT, curLat);
        this.inertiaOmegaLat = 0;
      }
    } else {
      nextLat = Math.max(-MAX_UNCONSTRAINED_INERTIA_LAT, Math.min(MAX_UNCONSTRAINED_INERTIA_LAT, rawLat));
    }

    const nextLon = wrapLongitudeDeg(this._center[0] + stepLon);
    this._center[0] = nextLon;
    this._center[1] = nextLat;
    this._emitBase('move', { type: 'move', target: this });
    this.redraw = true;
  }

  /**
   * Bridge touch drags and pinches to the same inverse projection as mouse input.
   * @param pan Allow drag and translation of the pinch midpoint.
   * @param zoom Allow two-finger scaling.
   * @example this.installTouch(true, true)
   */
  private installTouch(pan: boolean, zoom: boolean): void {
    const fingers = new Map<number, [number, number]>();
    const canvas = this._canvas,
      signal = this.lifetime.signal;
    const point = (event: PointerEvent): [number, number] => {
      const r = canvas.getBoundingClientRect();
      return [event.clientX - r.left, event.clientY - r.top];
    };
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (event.pointerType !== 'touch' || fingers.size >= 2) return;
        canvas.setPointerCapture(event.pointerId);
        fingers.set(event.pointerId, point(event));
      },
      { signal },
    );
    canvas.addEventListener(
      'pointermove',
      (event) => {
        const previous = fingers.get(event.pointerId);
        if (!previous) return;
        const current = point(event),
          others = [...fingers.entries()].find(([id]) => id !== event.pointerId)?.[1];
        fingers.set(event.pointerId, current);
        if (others) {
          const d = Math.hypot(others[0] - previous[0], others[1] - previous[1]);
          const n = Math.hypot(others[0] - current[0], others[1] - current[1]);
          if (d <= 1 || n <= 1) return;
          // Include both midpoint translation and scale in one anchor solve.
          const midpoint: [number, number] = [(others[0] + previous[0]) / 2, (others[1] + previous[1]) / 2];
          const destination: [number, number] = pan
            ? [(others[0] + current[0]) / 2, (others[1] + current[1]) / 2]
            : midpoint;
          this._applyGesture(midpoint, destination, this.getZoom() + (zoom ? Math.log2(n / d) : 0));
        } else if (pan) this._applyGesture(previous, current);
      },
      { signal },
    );
    for (const type of ['pointercancel', 'pointerup', 'lostpointercapture'] as const) {
      canvas.addEventListener(type, (event) => fingers.delete(event.pointerId), { signal });
    }
  }

  /** Synchronize input and projection without waiting for RAF. @returns Current shared state. @example this.synchronize() */
  private synchronize(): CameraState {
    const v = this.world.values,
      center = this.getCenter();
    v[0] = center[0];
    v[1] = center[1];
    v[2] = this.getZoom();
    v[3] = this._bearing / RAD;
    v[4] = this._pitch / RAD;
    const w = Math.max(1, this._canvas.clientWidth || this.getContainer().clientWidth);
    const h = Math.max(1, this._canvas.clientHeight || this.getContainer().clientHeight);
    // All image layers use the frontmost visible terrain service. Do not
    // introduce a second depth-writing surface below negative elevations.
    const terrain = this.activeTerrain();
    // In 2.5D, a mounted DEM owns the surface even while its metadata loads.
    // Otherwise the first frames bypass terrain and submit a flat raster pass.
    this.pose.terrain = v[5] > 0 && (v[6] === 0 || terrain?.provider.ready) ? terrain : undefined;
    const active = this.pose.terrain;
    if (active) {
      // Prefer the currently drawn relief mesh at focus so GPU geometry and camera
      // share the exact same vertical anchor during async rebuilds or streaming gaps.
      const rendered = this.renderedSurfaceElevation(center[0], center[1]);
      const source = this.sourceSurfaceElevation(active, center[0], center[1]);
      if (rendered !== null) {
        this.pose.targetElevation = rendered;
        this.lastTargetElevation = rendered;
      } else if (source !== null) {
        this.pose.targetElevation = source;
        this.lastTargetElevation = source;
      } else if (active.pendingAt?.(center[0], center[1])) {
        this.pose.targetElevation = this.lastTargetElevation;
      } else {
        this.pose.targetElevation = 0;
        this.lastTargetElevation = 0;
      }
    } else {
      this.pose.targetElevation = 0;
      this.lastTargetElevation = 0;
    }

    let constraint: UnifiedTerrainConstraint | undefined;
    if (v[5] > 0 && (active || this.sample || v[6] > 0)) {
      // Relief meshes subtract targetElevation * perspective in UnifiedDraw; custom baked
      // options.elevation meshes and bare 3D ellipsoids use targetShift = 0.
      this.terrainConstraint.targetShift = active ? this.pose.targetElevation * v[5] : 0;
      if (active) {
        this.terrainBounds[0] = active.elevationRange[0] * active.exaggeration;
        this.terrainBounds[1] = active.elevationRange[1] * active.exaggeration;
      } else {
        this.terrainBounds[0] = 0;
        this.terrainBounds[1] = 0;
      }
      constraint = this.terrainConstraint;
    }

    const state = this.world.snapshot(w, h, this.pose.targetElevation * v[5], constraint);
    this.pose.width = w;
    this.pose.height = h;
    this.pose.perspective = v[5];
    this.pose.curvature = v[6];
    this.clips.near = this.world.view.near;
    this.clips.far = this.world.view.far;
    this.clips.orthographic = v[5] === 0;
    return state;
  }

  /** Advance both endpoints on the map's single animation clock. @param now Milliseconds. @example this.advance(performance.now()) */
  private advance(now: number): void {
    if (!this.world.running) return;
    const complete = this.world.step(now),
      v = this.world.values;
    super.jumpTo({
      center: [((v[0] + 540) % 360) - 180, v[1]],
      zoom: v[2],
      bearing: v[3] * RAD,
      pitch: v[4] * RAD,
    });
    this.redraw = true;
    if (complete) this.finishMove();
  }

  /** Notify observers after camera and mode agree. @example this.finishMove() */
  private finishMove(): void {
    if (this.settledMode !== this.mode) {
      this.settledMode = this.mode;
      this._emitBase('modechange', { type: 'modechange', target: this });
    }
    for (const type of ['morph-end', 'moveend'] as const) this._emitBase(type, { type, target: this });
  }

  /** Current destination. @returns Mode name. @example map.currentMode @stability experimental */
  get currentMode(): WorldMode {
    return this.mode;
  }
  /** True during continuous projection or camera motion. @returns Motion status. @example map.isMoving() @stability experimental */
  override isMoving(): boolean {
    return this.world.running || this.inertiaActive || super.isMoving();
  }
  /**
   * Stop camera travel at the current location, closing the requested projection.
   * A partly unrolled ellipsoid must never become a persistent 3D surface.
   * @returns This map.
   * @example map.stop()
   * @stability experimental
   */
  override stop(): this {
    this._ensureAlive();
    this.cancelInertia();
    if (!this.world?.running) return super.stop();
    this.world.settle(this.mode);
    if (this.mode === '2d') this._pitch = this._bearing = 0;
    this._pitch = Math.min(this._pitch, this._maxPitchRadians);
    if (this.mode !== '3d') super.setCenter(this.getCenter());
    this.synchronize();
    this.redraw = true;
    this.finishMove();
    return this;
  }

  /** @inheritdoc */
  override setZoom(...args: Parameters<Map25D['setZoom']>): this {
    this.cancelInertia();
    if (this.world?.running) this.stop();
    return super.setZoom(...args);
  }

  /** @inheritdoc */
  override setCenter(...args: Parameters<Map25D['setCenter']>): this {
    this.cancelInertia();
    if (this.world?.running) this.stop();
    return super.setCenter(...args);
  }

  /** @inheritdoc */
  override fitBounds(...args: Parameters<Map25D['fitBounds']>): this {
    this.cancelInertia();
    if (this.world?.running) this.stop();
    return super.fitBounds(...args);
  }

  /** @inheritdoc */
  override flyTo(...args: Parameters<Map25D['flyTo']>): this {
    this.cancelInertia();
    if (this.world?.running) this.stop();
    return super.flyTo(...args);
  }

  /**
   * Move between projections while retaining layer identity, selection and source caches.
   * @param mode Target projection.
   * @param options Optional destination camera, in degrees and milliseconds.
   * @returns Same instance.
   * @example map.setMode('3d',{duration:2000,zoom:2.25,pitch:0})
   * @stability experimental
   */
  setMode(mode: WorldMode, options: WorldTarget = {}): this {
    this._ensureAlive();
    checkMode(mode);
    const center = options.center ?? this.getCenter(),
      duration = options.duration ?? 0;
    const pitch = options.pitch ?? (mode === '25d' && this._pitch === 0 ? 45 : this._pitch / RAD);
    const bearing = options.bearing ?? this._bearing / RAD,
      zoom = options.zoom ?? this.getZoom();
    if (
      ![...center, duration, zoom, pitch, bearing].every(Number.isFinite) ||
      duration < 0 ||
      center.length !== 2 ||
      Math.abs(center[0]) > 180 ||
      Math.abs(center[1]) > 90
    )
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Invalid projection destination.');
    // A replacement button request can reverse smoothly from the current pose.
    // Only interruption by input or explicit stop() settles the previous endpoint.
    this.cancelInertia();
    this.world.stop();
    if (super.isMoving()) super.stop();
    this.synchronize();
    this.mode = mode;
    const to = {
      center: mode === '3d' ? center : super._normalizeCenter(center),
      duration,
      zoom: Math.min(this._maxZoom, Math.max(this._minZoom, zoom)),
      pitch:
        mode === '2d'
          ? 0
          : Math.min(mode === '3d' ? ORBIT_PITCH : PLANAR_PITCH, this._maxPitchRadians / RAD, Math.max(0, pitch)),
      bearing: mode === '2d' ? 0 : bearing,
    };
    this.world.begin(mode, to, performance.now());
    this._emitBase('morph-start', { type: 'morph-start', target: this });
    if (duration === 0) {
      super.jumpTo({ center: to.center, zoom: to.zoom, bearing: to.bearing * RAD, pitch: to.pitch * RAD });
      this.synchronize();
      this.finishMove();
    }
    this.redraw = true;
    return this;
  }

  /** @inheritdoc */
  override jumpTo(options: Parameters<Map25D['jumpTo']>[0]): this {
    this.cancelInertia();
    if (this.world?.running) this.stop();
    return super.jumpTo(options);
  }

  /**
   * Inspect the physical observer of a complete globe projection. Pitch follows
   * Globe3D's horizon convention, with −90° looking straight down.
   * @returns An independent longitude, latitude, altitude and orientation snapshot.
   * @example const eye = map.getCameraPosition()
   * @stability experimental
   */
  getCameraPosition(): Required<UnifiedEye> {
    this._ensureAlive();
    const camera = this.synchronize(),
      vp = this.viewport;
    if (this.mode !== '3d' || this.pose.curvature !== 1 || this.pose.perspective !== 1)
      throw new GeoForgeError(
        GeoForgeErrorCode.CONFIG_INVALID_VIEW,
        'The camera is not in a complete globe view.',
      );
    // Before the first RAF or after a resize the physical attachment may not
    // exist yet. Use an independent viewport so the resize cannot be skipped.
    const width = this.pose.width,
      height = this.pose.height;
    const physicalWidth = this._canvas.width || width;
    const viewport = {
      ...vp,
      width,
      height,
      physicalWidth,
      physicalHeight: this._canvas.height || height,
      pixelRatio: physicalWidth / width,
    };
    return { ...this.orbit.update(this.world.view, camera, viewport).eye };
  }

  /**
   * Focus a WGS84 eye on its surface intersection without changing projection.
   * An independent bank or ray entirely above the horizon has no orbit target.
   * @param position Eye in degrees and metres, with clockwise bearing.
   * @example map.setCameraPosition({lon:116.3974,lat:39.9093,alt:8000,bearing:270,pitch:-5})
   * @stability experimental
   */
  setCameraPosition(position: Partial<UnifiedEye>): void {
    this._ensureAlive();
    if (!position || this.mode !== '3d') {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Choose 3D before applying an observer.');
    }
    if (this.isMoving()) this.stop();
    const eye = { ...this.getCameraPosition(), roll: 0, ...position };
    const next = this.orbit.targetFromEye(eye, this.pose.width, this.pose.height);
    if (next.zoom < this._minZoom || next.zoom > this._maxZoom || next.pitch > this._maxPitchRadians / RAD)
      throw new GeoForgeError(
        GeoForgeErrorCode.CONFIG_INVALID_VIEW,
        'Observer outside the configured zoom or tilt range.',
      );
    this.jumpTo({ center: next.center, zoom: next.zoom, pitch: next.pitch * RAD, bearing: next.bearing * RAD });
  }

  /** @inheritdoc */
  override getPitch(): number {
    this._ensureAlive();
    return (this.world ? this.synchronize().pitch : this._pitch) / RAD;
  }

  /** Sample the viewport perimeter and bisect rays that miss the horizon.
   * @returns Visible geographic envelope unwrapped around the current centre.
   * @example map.getBounds()
   * @stability experimental
   */
  override getBounds(): ReturnType<Map25D['getBounds']> {
    const { center } = this.synchronize();
    const { width, height, view } = this.pose;
    const planar = view.planarBounds();
    if (planar) return planar;
    const cx = width / 2,
      cy = height / 2;
    let west = center[0],
      east = west,
      south = center[1],
      north = south;
    const steps = 32;
    for (let side = 0; side < 4; side++)
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        const dx = (side === 0 ? t : side === 1 ? 1 : side === 2 ? 1 - t : 0) * width - cx;
        const dy = (side === 0 ? 0 : side === 1 ? t : side === 2 ? 1 : 1 - t) * height - cy;
        let hit = view.unproject(cx + dx, cy + dy);
        if (!hit) {
          let inner = 0,
            outer = 1;
          for (let n = 0; n < 16; n++) {
            const mid = (inner + outer) / 2;
            const sample = view.unproject(cx + mid * dx, cy + mid * dy);
            if (sample) {
              inner = mid;
              hit = sample;
            } else outer = mid;
          }
        }
        if (!hit) continue;
        const lon = hit[0] + 360 * Math.round((center[0] - hit[0]) / 360);
        west = Math.min(west, lon);
        east = Math.max(east, lon);
        south = Math.min(south, hit[1]);
        north = Math.max(north, hit[1]);
      }
    for (const lat of [-90, 90]) {
      const pixel = view.project(center[0], lat);
      if (pixel && pixel[0] >= 0 && pixel[0] <= width && pixel[1] >= 0 && pixel[1] <= height) {
        west = center[0] - 180;
        east = center[0] + 180;
        if (lat < 0) south = -90;
        else north = 90;
      }
    }
    return { west, south, east, north };
  }
  /** @inheritdoc */
  override project(lngLat: [number, number]): [number, number] {
    this.synchronize();
    return this.world.view.project(...lngLat) ?? [NaN, NaN];
  }
  /** Project an elevated feature, returning null behind the world. @param lon Longitude. @param lat Latitude. @param height Metres. @returns CSS coordinates. @example map.cartographicToScreen(120,31,100) @stability experimental */
  cartographicToScreen(lon: number, lat: number, height = 0): [number, number] | null {
    this.synchronize();
    return this.world.view.project(lon, lat, height * this.pose.perspective);
  }
  /** @inheritdoc */
  protected override _unprojectGround(point: [number, number]): [number, number] | null {
    this.synchronize();
    return this.world.view.unproject(...point);
  }
  /**
   * Report empty space explicitly for coordinate readouts and click navigation.
   * @param x Canvas-relative horizontal coordinate in CSS pixels.
   * @param y Canvas-relative vertical coordinate in CSS pixels.
   * @returns WGS84 longitude and latitude in degrees, or null for a miss.
   * @example map.screenToCartographic(320, 180)
   * @stability experimental
   */
  screenToCartographic(x: number, y: number): [number, number] | null {
    this._ensureAlive();
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return this._unprojectGround([x, y]);
  }
  /** @inheritdoc */
  override unproject(point: [number, number]): [number, number] {
    return this._unprojectGround(point) ?? this.getCenter();
  }

  /** Choose the highest visible DEM provider in the actual scene order.
   * @returns Current elevation service, if enabled.
   * @example this.activeTerrain()
   */
  private activeTerrain(): TerrainElevationLayer | undefined {
    if (!this.terrainLayers.size) return undefined;
    for (let i = this._layerOrder.length - 1; i >= 0; i--) {
      const layer = this.terrainLayers.get(this._layerOrder[i]);
      if (layer?.visible && layer.opacity > 0) return layer;
    }
    return undefined;
  }

  /**
   * Sample the exaggerated height of the frontmost visible, non-preloading relief mesh.
   * @param lon Geodetic longitude in degrees.
   * @param lat Geodetic latitude in degrees.
   * @returns Rendered elevation in metres, or null when no published relief patch covers the point.
   * @example this.renderedSurfaceElevation(110.08, 34.485)
   */
  private renderedSurfaceElevation(lon: number, lat: number): number | null {
    for (let i = this._layerOrder.length - 1; i >= 0; i--) {
      const layer = this._layerInstances.get(this._layerOrder[i]);
      if (!(layer instanceof UnifiedLayer)) continue;
      const height = layer.querySurfaceElevation(lon, lat);
      if (height !== null && Number.isFinite(height)) return height;
    }
    return null;
  }

  /**
   * Sample the active DEM source using the same blended surface mode as UnifiedTerrain.
   * @param terrain Active elevation provider.
   * @param lon Geodetic longitude in degrees.
   * @param lat Geodetic latitude in degrees.
   * @returns Exaggerated elevation in metres, or null when the tile is not loaded.
   * @example this.sourceSurfaceElevation(terrain, 110.08, 34.485)
   */
  private sourceSurfaceElevation(terrain: NonNullable<UnifiedStyle['terrain']>, lon: number, lat: number): number | null {
    const raw = terrain.sampleElevation(lon, lat, 'surface');
    if (raw === null || !Number.isFinite(raw)) return null;
    return raw * terrain.exaggeration;
  }

  /**
   * Sample the exaggerated terrain height at a geographic point for surface-clamped
   * circle markers. Prefers the currently rendered relief mesh so markers match the
   * active depth buffer even while finer DEM tiles are still streaming in.
   * @param lon Geodetic longitude in degrees.
   * @param lat Geodetic latitude in degrees.
   * @returns Exaggerated elevation in metres, or null when terrain is inactive or unloaded.
   * @example this.sampleTerrainElevation(110.08, 34.485)
   */
  private sampleTerrainElevation(lon: number, lat: number): number | null {
    const active = this.pose.terrain;
    if (active) {
      const rendered = this.renderedSurfaceElevation(lon, lat);
      if (rendered !== null && Number.isFinite(rendered)) return rendered;
      return this.sourceSurfaceElevation(active, lon, lat);
    }
    if (this.sample) {
      const custom = this.sample(lon, lat);
      return custom !== null && Number.isFinite(custom) ? custom * this.terrainScale : null;
    }
    return null;
  }

  /**
   * Conservative collision floor combining the currently rendered relief mesh and the
   * live DEM source (or custom synchronous elevation callback) so the camera stays above both.
   * @param lon Geodetic longitude in degrees.
   * @param lat Geodetic latitude in degrees.
   * @returns Exaggerated terrain height in metres, or null when uncovered.
   * @example this.collisionElevation(110.08, 34.485)
   */
  private collisionElevation(lon: number, lat: number): number | null {
    const active = this.pose.terrain;
    if (active) {
      const rendered = this.renderedSurfaceElevation(lon, lat);
      const source = this.sourceSurfaceElevation(active, lon, lat);
      if (rendered !== null && source !== null) return Math.max(rendered, source);
      return rendered ?? source;
    }
    if (this.sample) {
      const custom = this.sample(lon, lat);
      return custom !== null && Number.isFinite(custom) ? custom * this.terrainScale : null;
    }
    return null;
  }

  /**
   * Bind a quantized-mesh source to the current ENU camera and service lifetime.
   * @param spec Elevation-only layer, registered alongside its imagery.
   * @param source Source key, including inline sources.
   * @example this.addTerrain(spec, 'terrain')
   */
  private addTerrain(spec: LayerSpec, source: string): void {
    const config = this.getSource(source);
    const paint = spec.paint,
      layout = spec.layout;
    const exaggeration = Number(paint?.['terrain-exaggeration'] ?? this.terrainScale);
    const opacity = Number(paint?.['terrain-opacity'] ?? 1);
    const ambient = Number(paint?.['terrain-ambient'] ?? 0.3);
    const sse = Number(layout?.['terrain-max-screen-space-error'] ?? 4);
    const light = paint?.['terrain-light-direction'] ?? [-0.5, -0.7, 1];
    const minZoom = spec.minzoom ?? 0,
      maxZoom = spec.maxzoom ?? config?.maxzoom ?? 14;
    if (
      config?.type !== 'cesium-terrain' ||
      !config.url?.trim() ||
      ![exaggeration, opacity, ambient, sse, minZoom, maxZoom].every(Number.isFinite) ||
      exaggeration < 0 ||
      opacity < 0 ||
      opacity > 1 ||
      ambient < 0 ||
      ambient > 1 ||
      sse <= 0 ||
      !Number.isInteger(minZoom) ||
      !Number.isInteger(maxZoom) ||
      minZoom < 0 ||
      minZoom > maxZoom ||
      maxZoom > 29 ||
      !Array.isArray(light) ||
      light.length !== 3 ||
      !light.every(Number.isFinite) ||
      Math.hypot(...light) === 0
    ) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Invalid terrain source, light or extent.', {
        source,
      });
    }
    const terrain = createTerrainElevationLayer(
      {
        id: spec.id,
        source,
        url: config.url,
        exaggeration,
        opacity,
        ambient,
        maxScreenSpaceError: sse,
        lightDirection: [light[0], light[1], light[2]],
        minZoom,
        maxZoom,
        maxConcurrentRequests: TERRAIN_MAX_CONCURRENT_REQUESTS,
        workers: this._workers,
        paint,
        layout,
      },
      this.world.view,
    );
    this.graph.addLayer(terrain);
    this._layerInstances.set(spec.id, terrain);
    this.terrainLayers.set(spec.id, terrain);
    if (this._depthManager) terrain.onAdd(this._buildLayerContext(spec.id));
    this.reorder();
  }

  /**
   * 挂载一个原生 WebGPU 统一多维自定义图层（可含前置 GPU Compute 通道）。
   * 该图层共享 `MapFull` 的 `UnifiedFrame` 渲染目标（颜色、Color-ID 拾取与有限 Reversed-Z 深度），
   * 并按 `zIndex` 与内置栅格/矢量/地形图层自然融合，随 2D / 2.5D / 3D 变形同步渲染。
   *
   * @param layer - 实现了 {@link UnifiedCustomLayer} 契约的自定义图层实例
   * @param beforeId - 可选插入位置（置于指定图层 ID 之前；省略则置顶）
   * @returns 当前 MapFull 实例（支持链式调用）
   * @example map.addCustomLayer(damReservoirLayer)
   * @stability experimental
   */
  public addCustomLayer(layer: UnifiedCustomLayer, beforeId?: string): this {
    this._ensureAlive();
    if (!isUnifiedCustomLayer(layer)) {
      throw new GeoForgeError(
        GeoForgeErrorCode.CONFIG_INVALID_VIEW,
        'Custom layer must implement UnifiedCustomLayer (type="custom" with encodeUnified/onAdd/onUpdate/onRemove).',
        { id: (layer as { id?: unknown } | null)?.id },
      );
    }
    // 将实例暂存后复用父类 addLayer 的完整校验、排序、启动等待与回滚机制。
    this.pendingCustomLayers.set(layer.id, layer);
    try {
      this.addLayer({
        id: layer.id,
        type: 'custom',
        layout: { visibility: layer.visible === false ? 'none' : 'visible' },
        ...(beforeId !== undefined ? { beforeId } : {}),
      });
    } finally {
      this.pendingCustomLayers.delete(layer.id);
    }
    return this;
  }

  /** @inheritdoc */
  protected override _createLayerInstance(spec: LayerSpec): void {
    if (spec.type === 'custom') {
      const custom = this.pendingCustomLayers.get(spec.id);
      if (!custom) {
        throw new GeoForgeError(
          GeoForgeErrorCode.CONFIG_INVALID_VIEW,
          'Custom layers on MapFull must be registered via map.addCustomLayer(layer).',
          { id: spec.id },
        );
      }
      this.customLayers.set(spec.id, custom);
      this.graph.addLayer(custom);
      this._layerInstances.set(spec.id, custom);
      if (this._depthManager) custom.onAdd(this._buildLayerContext(spec.id));
      this.reorder();
      return;
    }
    const source = typeof spec.source === 'string' ? spec.source : spec.id;
    if (spec.source && typeof spec.source === 'object') {
      this.addSource(source, spec.source);
      this._inlineSources.add(source);
    }
    if (spec.type === 'cesium-terrain') return this.addTerrain(spec, source);
    const config = this.getSource(source),
      kind = KINDS.find((k) => k === spec.type);
    if (!config || !kind)
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Unsupported world layer.', {
        type: spec.type,
      });
    const url = config.tiles?.[0] ?? config.url;
    const opts: WorldLayerOptions = {
      id: spec.id,
      kind,
      source,
      paint: spec.paint,
      layout: spec.layout,
      filter: spec.filter,
      minzoom: spec.minzoom,
      maxzoom: spec.maxzoom,
      style: this.pose,
      workers: this._workers,
      dirty: this.invalidate,
      report: this.report,
      state: (id) => this.getFeatureState({ source, id }),
      sampleTerrain: kind === 'circle' ? (lon, lat) => this.sampleTerrainElevation(lon, lat) : undefined,
    };
    const record = this._geoSources.get(source);
    if (kind === 'raster' && url && config.type === 'raster') {
      opts.raster = (device, services, pipeline, terrainPipeline) =>
        new UnifiedRaster({
          layerId: spec.id,
          device,
          services,
          pipeline,
          terrainPipeline,
          workers: this._workers,
          url,
          geographic: config.scheme === 'geographic',
          tms: config.tmsFlipY ?? false,
          maxzoom: config.maxzoom ?? 19,
          rootLevel: config.rootLevel,
          sample: this.sample ? (lon, lat) => (this.sample?.(lon, lat) ?? 0) * this.terrainScale : undefined,
          report: this.report,
          dirty: this.invalidate,
        });
    } else if (kind !== 'raster' && record) {
      opts.features = record.ready.then((data) => data.features);
      // The base source owns startup errors, including failure before device acquisition.
      void opts.features.catch(this.report);
    } else if (kind !== 'raster' && url && (config.type === 'vector' || config.type === '3dtiles')) {
      const tileOptions = {
        url,
        sourceLayer: spec['source-layer'],
        minzoom: config.minzoom,
        maxzoom: config.maxzoom,
        maximumScreenSpaceError: config.maximumScreenSpaceError,
      };
      opts.tiles = (change) =>
        config.type === 'vector'
          ? new UnifiedVectorTiles(tileOptions, change, this.report)
          : new UnifiedTileset(tileOptions, change, this.report);
    } else
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Source and geometry types do not match.', {
        source,
        kind,
      });
    const layer = new UnifiedLayer(opts);
    this.graph.addLayer(layer);
    this._layerInstances.set(spec.id, layer);
    if (this._depthManager) layer.onAdd(this._buildLayerContext(spec.id));
    this.reorder();
  }
  /** Match explicit insertion and movement order. @example this.reorder() */
  private reorder(): void {
    this._layerOrder.forEach((id, i) => {
      const layer = this._layerInstances.get(id);
      if (layer) layer.zIndex = i;
    });
    this.redraw = true;
  }
  /** @inheritdoc */
  override removeLayer(id: string): this {
    if (this._layerInstances.has(id)) this.graph.removeLayer(id);
    this.terrainLayers.delete(id);
    this.customLayers.delete(id);
    this.customPickOffsets.delete(id);
    super.removeLayer(id);
    this.reorder();
    return this;
  }
  /** @inheritdoc */
  override moveLayer(id: string, beforeId?: string): this {
    super.moveLayer(id, beforeId);
    this.reorder();
    return this;
  }
  /** Wake the next scheduled frame after asynchronous content or style changes.
   * @example map.triggerRepaint()
   * @stability stable
   */
  override triggerRepaint(): void {
    if (!this._destroyed) this.redraw = true;
  }

  /** @inheritdoc */
  override setFilter(id: string, filter: FilterExpression): this {
    super.setFilter(id, filter);
    const layer = this._layerInstances.get(id);
    if (layer instanceof UnifiedLayer) layer.filterBy(filter);
    return this;
  }
  /** @inheritdoc */
  override setFeatureState(
    feature: { source: string; id: string | number },
    state: Record<string, unknown>,
  ): void {
    super.setFeatureState(feature, state);
    this.repaintState(feature.source, 'color' in state);
  }
  /** @inheritdoc */
  override removeFeatureState(feature: { source: string; id: string | number }, key?: string): void {
    super.removeFeatureState(feature, key);
    this.repaintState(feature.source, !key || key === 'color');
  }
  /** Refresh affected draws only. @param source Source ID. @param rebuild Refresh per-vertex colors. @example this.repaintState('map',false) */
  private repaintState(source: string, rebuild: boolean): void {
    for (const layer of this._layerInstances.values()) {
      if (layer instanceof UnifiedLayer && layer.source === source) {
        layer.syncState();
        if (rebuild && layer.isLoaded) layer.refresh();
      }
    }
  }

  /**
   * Encode the complete scene only after an input, resize, animation or tile arrival.
   * @param dt Frame delta in seconds.
   * @param now Monotonic timestamp.
   * @example this.renderWorld(0.016,performance.now())
   */
  private renderWorld(dt: number, now: number): void {
    try {
      this.advance(now);
      this.advanceInertia(dt);
      if (this._destroyed || !this._depthManager) return;
      // 存在处于活跃动画期的自定义 WebGPU 图层（且页面在前台）时自动保持连续帧驱动。
      const pageHidden = typeof document !== 'undefined' && document.hidden === true;
      if (!this.redraw && !pageHidden) {
        for (const custom of this.customLayers.values()) {
          if (custom.visible && custom.needsContinuousRender) {
            this.redraw = true;
            break;
          }
        }
      }
      const vp = this.viewport;
      if (!this.redraw && vp.physicalWidth === this._canvas.width && vp.physicalHeight === this._canvas.height)
        return;
      this.redraw = false;
      const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_CUSTOM_FRAME_DT_S) : 0;
      this.lastRenderDt = safeDt;
      const camera = this.synchronize();
      this._cameraState = camera;
      // 3D/2.5D → 2D 变形过渡期间保留已有地形缓存用于平滑展平，避免无谓触发新 `.terrain` 请求；
      // 过渡结束进入 2D 正交态（this.world.running === false）后正常通知 terrain.onUpdate，由其检测正交投影并挂起在途请求。
      if (!(this.mode === '2d' && this.world.running)) {
        for (const terrain of this.terrainLayers.values()) terrain.onUpdate(dt, camera);
      }
      vp.width = this.pose.width;
      vp.height = this.pose.height;
      vp.physicalWidth = this._canvas.width;
      vp.physicalHeight = this._canvas.height;
      vp.pixelRatio = vp.physicalWidth / vp.width;
      if (!this.frame) {
        const ctx = this._buildLayerContext('world-frame');
        this.frame = new UnifiedFrame(
          ctx.gpuDevice!,
          this._canvas,
          this.renderer.format,
          ctx.renderServices!,
          this._depthManager,
          this.clips,
          (pass) => {
            for (const layer of this.last) {
              if (layer instanceof UnifiedLayer) {
                layer.encode(pass);
              } else {
                layer.encodeUnified(pass, this.pose, this.customPickOffsets.get(layer.id) ?? 0);
              }
            }
          },
          (encoder) => {
            for (const layer of this.last) {
              if (!(layer instanceof UnifiedLayer) && typeof layer.encodeCompute === 'function') {
                layer.encodeCompute(encoder, this.pose, this.lastRenderDt);
              }
            }
          },
        );
      }
      this.last = this.graph
        .getVisibleLayers()
        .filter((layer): layer is RenderableWorldLayer => layer instanceof UnifiedLayer || isUnifiedCustomLayer(layer));
      // Pack only current batches and custom pick ranges. Every upload keeps its own local IDs,
      // so scrolling or replacing a tileset cannot exhaust the token space over the map lifetime.
      this.customPickOffsets.clear();
      let offset = 0;
      for (const layer of this.last) {
        if (layer instanceof UnifiedLayer) {
          layer.onUpdate(dt, camera);
          layer.pickOffset = offset;
          offset += layer.batch?.features.length ?? 0;
        } else {
          layer.onUpdate(safeDt, camera);
          this.customPickOffsets.set(layer.id, offset);
          const count =
            typeof layer.pickTokenCount === 'number' && Number.isFinite(layer.pickTokenCount) && layer.pickTokenCount > 0
              ? Math.floor(layer.pickTokenCount)
              : 0;
          offset += count;
        }
        if (offset > MAX_TOKEN)
          throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_ID, 'Frame picking ID range exhausted.');
      }
      const frameIndex = ++this.index;
      const framePromise = this.frame.render(camera, vp, frameIndex);
      void framePromise;
      // A morphing frame still contains a partially unrolled Mercator camera.
      // The unified frame is the sole scene presenter for every projection.
      // No second globe graph may re-import these pixels after the layer draw.
      // Keep the source generation that produced these pixels, including when a
      // worker completes between two frames or an asynchronous read is in flight.
      this.pickZoom = camera.zoom;
      const snapshotDirty =
        this.last.length !== this.pickSnapshot.length ||
        this.last.some((layer, i) => {
          const entry = this.pickSnapshot[this.last.length - 1 - i];
          if (!entry || entry.layer !== layer) return true;
          if (layer instanceof UnifiedLayer) {
            return entry.kind !== 'unified' || entry.batch !== layer.batch || entry.first !== layer.pickOffset + 1;
          }
          const customOffset = this.customPickOffsets.get(layer.id) ?? 0;
          const customCount =
            typeof layer.pickTokenCount === 'number' && Number.isFinite(layer.pickTokenCount) && layer.pickTokenCount > 0
              ? Math.floor(layer.pickTokenCount)
              : 0;
          return entry.kind !== 'custom' || entry.first !== customOffset + 1 || entry.count !== customCount;
        });
      if (snapshotDirty) {
        this.pickSnapshot = this.last
          .map<PickSnapshotEntry>((layer) => {
            if (layer instanceof UnifiedLayer) {
              return { kind: 'unified', layer, batch: layer.batch, first: layer.pickOffset + 1 };
            }
            const customOffset = this.customPickOffsets.get(layer.id) ?? 0;
            const customCount =
              typeof layer.pickTokenCount === 'number' && Number.isFinite(layer.pickTokenCount) && layer.pickTokenCount > 0
                ? Math.floor(layer.pickTokenCount)
                : 0;
            return { kind: 'custom', layer, first: customOffset + 1, count: customCount };
          })
          .reverse();
      }
      this._emitBase('postrender', { type: 'postrender', target: this });
      this._emitBase('render', { type: 'render', target: this });
    } catch (error) {
      this.report(error);
    }
  }

  /** @inheritdoc */
  override async queryRenderedFeatures(
    area?: [number, number] | [[number, number], [number, number]],
    options?: { layers?: string[]; filter?: FilterExpression },
  ): Promise<Feature[]> {
    this._ensureAlive();
    if (!this.frame) return [];
    const box: [number, number, number, number] | undefined =
      area === undefined
        ? undefined
        : typeof area[0] === 'number'
          ? [area[0], Number(area[1]), area[0], Number(area[1])]
          : [area[0][0], area[0][1], (area[1] as number[])[0], (area[1] as number[])[1]];
    const candidates = this.pickSnapshot,
      zoom = this.pickZoom;
    const ids = await this.frame.pick(box),
      results: Feature[] = [];
    this._ensureAlive();
    for (const entry of candidates) {
      if (
        this._layerInstances.get(entry.layer.id) !== entry.layer ||
        (options?.layers && !options.layers.includes(entry.layer.id))
      )
        continue;
      if (entry.kind === 'unified') {
        if (!entry.batch) continue;
        for (const id of ids) {
          const feature = entry.batch.features[id - entry.first];
          if (feature && matchesGeoJSONFilter(feature, options?.filter, zoom))
            results.push(this._featureSnapshot(feature, entry.layer.source, entry.layer.id));
        }
      } else if (entry.count > 0 && typeof entry.layer.resolvePickedFeature === 'function') {
        // 自定义图层局部 token 范围为 [1, count]，映射到全局区间 [first, first + count - 1]。
        for (const id of ids) {
          const localToken = id - entry.first + 1;
          if (localToken < 1 || localToken > entry.count) continue;
          const feature = entry.layer.resolvePickedFeature(localToken);
          if (feature && matchesGeoJSONFilter(feature, options?.filter, zoom))
            results.push(this._featureSnapshot(feature, entry.layer.source, entry.layer.id));
        }
      }
    }
    return results;
  }

  /** Lookup a visible GPU token only if a layer actually subscribes. @param event Input event. @example this.dispatchPick(event) */
  private dispatchPick(event: MapMouseEvent): void {
    if (!this.frame || !this.last.some((layer) => this._emitter.has(event.type + ':' + layer.id))) return;
    void Promise.all([this.queryRenderedFeatures(event.point), this.frame.depthAt(...event.point)])
      .then(([hits, depth]) => {
        if (this._destroyed || depth === null) return;
        for (const feature of hits) {
          const layerId = feature._layerId!,
            sourceId = feature._sourceId!;
          this._emitter.emit(event.type + ':' + layerId, {
            ...event,
            features: [
              {
                featureId: feature.id ?? null,
                sourceId,
                layerId,
                coordinates: event.lngLat,
                screenPosition: event.point,
                depth,
                properties: feature.properties ?? undefined,
              },
            ],
          });
        }
      })
      .catch(this.report);
  }

  /**
   * Add a streamed tileset to the same depth and ID target as the ground.
   * @param options Manifest, maximum SSE, visibility and optional ID.
   * @returns Layer/source key.
   * @example map.add3DTileset({url:'/city/tileset.json'})
   * @stability experimental
   */
  add3DTileset(options: { url: string; maximumScreenSpaceError?: number; show?: boolean; id?: string }): string {
    const id = options.id ?? 'tileset-' + ++this.serial;
    this.addLayer({
      id,
      type: 'mesh',
      source: { type: '3dtiles', url: options.url, maximumScreenSpaceError: options.maximumScreenSpaceError },
      layout: { visibility: options.show === false ? 'none' : 'visible' },
    });
    return id;
  }
  /** Remove a tileset and release its inline source. @param id Tileset ID. @returns This map. @example map.remove3DTileset(id) @stability experimental */
  remove3DTileset(id: string): this {
    if (this.getLayer(id)?.type !== 'mesh')
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_NOT_FOUND, 'Unknown tileset.', { id });
    return this.removeLayer(id);
  }
  /** Update terrain mesh amplitude. @param value Nonnegative scale. @returns This map. @example map.setTerrainExaggeration(2) @stability experimental */
  setTerrainExaggeration(value: number): this {
    this._ensureAlive();
    if (!Number.isFinite(value) || value < 0)
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Invalid terrain scale.');
    this.terrainScale = value;
    for (const terrain of this.terrainLayers.values())
      this.setPaintProperty(terrain.id, 'terrain-exaggeration', value);
    for (const layer of this._layerInstances.values())
      if (layer instanceof UnifiedLayer && layer.raster) {
        void layer.raster.invalidateTerrain().catch((error) => {
          if (error?.name !== 'AbortError') this.report(error);
        });
      }
    return this;
  }
  /** Get the current terrain height. @param lon Longitude. @param lat Latitude. @returns Metres. @example await map.getTerrainHeight(121,31) @stability experimental */
  async getTerrainHeight(lon: number, lat: number): Promise<number> {
    this._ensureAlive();
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90)
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Invalid position.');
    const terrain = this.activeTerrain();
    const height = terrain?.sampleElevation(lon, lat);
    return terrain && height != null
      ? height * terrain.exaggeration
      : (this.sample?.(lon, lat) ?? 0) * this.terrainScale;
  }
  /** Control the rim of the ellipsoid. @param value Visibility. @returns This map. @example map.setAtmosphereEnabled(true) @stability experimental */
  setAtmosphereEnabled(value: boolean): this {
    this._ensureAlive();
    this.pose.atmosphere = value;
    this.redraw = true;
    return this;
  }
  /** Toggle projected building shadows. @param value Visibility. @returns This map. @example map.setShadowsEnabled(true) @stability experimental */
  setShadowsEnabled(value: boolean): this {
    this._ensureAlive();
    this.pose.shadows = value;
    this.redraw = true;
    return this;
  }
  /** Compute solar direction for a UTC instant. @param date Current instant. @returns This map. @example map.setDateTime(new Date()) @stability experimental */
  setDateTime(date: Date): this {
    this._ensureAlive();
    if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'Invalid simulation date.');
    this.pose.sun.set(computeSunDirectionECEF(date));
    this.redraw = true;
    return this;
  }

}
