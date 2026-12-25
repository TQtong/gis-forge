/**
 * @module preset-3d/globe-3d
 * @description
 * **Globe3D**（L6 预设）：在浏览器中挂载全屏 Canvas，初始化 WebGPU，驱动 {@link Camera3D}、
 * 瓦片调度与渲染（`globe-render` / `globe-tiles`）、天穹与大气（`globe-shaders` / `globe-atmosphere`）。
 *
 * 实现已拆分为同目录 `globe-*.ts` 子模块；本文件保留类与对外 API，**子模块禁止反向 import 本文件**。
 *
 * @stability experimental
 */

declare const __DEV__: boolean | undefined;

import type { BBox2D } from '../../core/src/types/math-types.ts';
import type { Feature } from '../../core/src/types/feature.ts';
import type { CameraState, Viewport, GlobeEffectsFrameInput, DeviceRecoveryStatus, GlobeEffectsStats, PerformanceSample, GlobeEffectsOptions, GlobeEffectsUpdate } from '../../core/src/index.ts';
import { createInternalBus } from '../../core/src/infra/internal-bus.ts';
import { uniqueId } from '../../core/src/infra/id.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../preset-2d/src/map-2d.ts';
import {
    geodeticToECEF,
    ecefToGeodetic,
    WGS84_A,
} from '../../core/src/geo/ellipsoid.ts';
import type { Vec3d } from '../../core/src/geo/ellipsoid.ts';
import { vec3d, hasGeometryDepth } from '../../core/src/math/index.ts';
import { GeoForgeError as CoreError, GeoForgeErrorCode as CoreErrorCode } from '../../core/src/infra/errors.ts';
import {
    altitudeFromZoom,
    createCamera3D,
    type Camera3D,
} from '../../camera-3d/src/index.ts';
import {
    createGlobeTileCover,
    GlobeEntityPoints,
    type GlobeTileID,
    globeToScreen,
    screenToGlobe,
} from '../../globe/src/index.ts';
import type {
    GlobeCamera,
} from '../../globe/src/index.ts';
import type { TilingScheme } from '../../core/src/geo/tiling-scheme.ts';
import { createTileSource, type TileSource, Geographic, WebMercator, createGlobeCelestialState,
    updateGlobeCelestialState, type GlobeCelestialState } from '../../core/src/geo/index.ts';

import { GlobeFrameRenderer, computeCSMCascades, type CSMCascades, type ShadowCaster } from '../../gpu/src/index.ts';
import { createRenderResourceScope, createSimulationClock, readSimulationDate, DeviceRecovery, GlobePerformanceController, GlobeMoonTexture, GlobeStarCatalog, GlobeAtmosphere,
    type GlobePerformanceControls, type SimulationClock } from '../../runtime/src/index.ts';
import { GlobeEffectsState, collectGlobeEffectsStats } from '../../scene/src/index.ts';
import { createExtensionRegistry, createExtensionLifecycle, PostProcessChain, createGlobeCloudPass, createGlobeOpticsPass, createGlobeTAAPass, createGlobeContactShadowPass, createGlobeCSMPass,
    type ExtensionRegistry, type PostProcessTarget } from '../../extensions/src/index.ts';
import {
    DEFAULT_ALTITUDE,
    DEFAULT_CLOCK_MULTIPLIER,
    DEFAULT_FLIGHT_DURATION_MS,
    DEFAULT_FOV,
    DEG2RAD,
    MAX_DEFAULT_PIXEL_RATIO,
    MIN_CANVAS_DIM,
    MORPH_DEFAULT_DURATION_MS,
    RAD2DEG,
    TILE_URL_TEMPLATE_DEFAULT,
} from './globe-constants.ts';
import {
    computeGlobeCamera,
    computeGlobeTAAJitter,
    createGlobeFrameCamera,
    updateGlobeCameraUniforms,
} from './globe-camera.ts';
import {
    createGlobeGPUResources,
    destroyGlobeGPUResources, createGlobeShadowPipeline,
} from './globe-gpu.ts';
import { createGlobeMouseHandlers, runMorph } from './globe-interaction.ts';
import {
    renderGlobeTiles,
    renderSkyDome,
    flushPendingDestroys,
} from './globe-render.ts';
import {
    clearMeshCache,
    clearTileCache,
} from './globe-tiles.ts';
import type {
    EntitySpec,
    Globe3DOptions,
    GlobeGPURefs,
    GlobeImageryTileEvent,
    GlobeImageryTileErrorEvent,
    GlobeInteractionState,
    GlobeRendererStats,
    ImageryLayerRecord,
    MorphState,
    PolarCapState,
    TileManagerState,
} from './globe-types.ts';
import { createEmptyGlobeGPURefs, createEmptyPolarCapState } from './globe-types.ts';
import { devError, requestGpuAdapterWithFallback } from './globe-utils.ts';
import {
    createPolarCapResources,
    destroyPolarCapResources,
    loadPolarCapTextureFromUrl,
    renderPolarCaps,
} from './globe-polar-cap.ts';
import { createGlobeDemoState, destroyGlobeDemo, ensureGlobeDemoResources, prepareGlobeDemoFrame,
    renderGlobeDemo, renderGlobeDemoShadow, type GlobeDemoState } from './globe-demo.ts';

/** 保留既有事件的 unknown 载荷，仅为新增的两个影像事件约束监听与发布参数。 */
type GlobeEventPayload<T extends string> = T extends 'imageryTile:loaded' ? GlobeImageryTileEvent
    : T extends 'imageryTile:error' ? GlobeImageryTileErrorEvent : unknown;

const GLOBE_CSM_CASCADE_COUNT = 4;
const GLOBE_CSM_RESOLUTION = 1024;
const GLOBE_CSM_SHADOW_DISTANCE = 2_000_000;

function normalizeImageryMaximumLevel(value: number | undefined): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(24, Math.floor(value!))) : 24;
}

function normalizeImageryOpacity(value: number | undefined): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value!)) : 1;
}

/**
 * Validate the optional URL row convention before mutating imagery state.
 * @param value - Public flag; omitted means north-origin XYZ rows.
 * @returns The resolved boolean.
 * @example normalizeImageryTmsFlipY(true); // true
 */
function normalizeImageryTmsFlipY(value: boolean | undefined): boolean {
    if (value !== undefined && typeof value !== 'boolean') {
        throw new CoreError(CoreErrorCode.INVALID_LAYER_SPEC, 'imagery.tmsFlipY must be a boolean.', {value});
    }
    return value ?? false;
}

/**
 * 对构造、添加和栈回退使用同一套影像矩阵规则。四叉树键由 L0 严格校验首级和原生上限。
 * @param options 影像层描述。
 * @returns 冻结的请求源。
 * @example createGlobeImagerySource({ url: '/{z}/{x}/{y}.jpg' })
 */
function createGlobeImagerySource(options: NonNullable<Globe3DOptions['imagery']>): TileSource {
    const url = options.url;
    if (typeof url !== 'string' || !url.trim()) {
        throw new CoreError(CoreErrorCode.INVALID_LAYER_SPEC, 'Expected a non-empty imagery URL.');
    }
    const quadkey = url.includes('{quadkey}');
    if (quadkey && ((options.scheme !== undefined && options.scheme !== 'webmercator') || options.subdomains?.length)) {
        throw new CoreError(CoreErrorCode.INVALID_LAYER_SPEC, 'Quadkey imagery requires Web Mercator and a fixed tile host.');
    }

    // 普通图源保留旧的 0～24 级归一化。四叉树键不能将越界值静默截断到合法层级。
    return createTileSource({
        urlTemplate: url,
        scheme: options.scheme === 'geographic' ? Geographic : WebMercator,
        tmsFlipY: normalizeImageryTmsFlipY(options.tmsFlipY),
        maxZoom: quadkey ? options.maximumLevel : normalizeImageryMaximumLevel(options.maximumLevel),
    });
}

/** Fail explicitly for facade capabilities that do not yet have a render path. */
export function throwUnsupportedGlobeFeature(api: string, feature: string): never {
    throw new GeoForgeError(
        GeoForgeErrorCode.FEATURE_NOT_IMPLEMENTED,
        `${api} is not implemented in the stable Globe3D render path.`,
        { api, feature },
    );
}

/** Reject explicitly requested constructor features that would otherwise be silently ignored. */
export function assertSupportedGlobeOptions(options: Globe3DOptions): void {
    if (options.terrain !== undefined) {
        throwUnsupportedGlobeFeature('Globe3D constructor option "terrain"', '3d-terrain');
    }
    if (options.targetFrameRate !== undefined) {
        throwUnsupportedGlobeFeature(
            'Globe3D constructor option "targetFrameRate"',
            'frame-rate-limiting',
        );
    }
    if (options.antialias === true) {
        throwUnsupportedGlobeFeature('Globe3D constructor option "antialias"', 'msaa');
    }
    if (options.baseColor !== undefined) {
        throwUnsupportedGlobeFeature('Globe3D constructor option "baseColor"', 'custom-base-color');
    }
    if (options.imagery?.type !== undefined && options.imagery.type !== 'xyz') {
        throwUnsupportedGlobeFeature(
            'Globe3D constructor option "imagery.type"',
            `imagery-${options.imagery.type}`,
        );
    }
    if ((options.imagery?.subdomains?.length ?? 0) > 0) {
        throwUnsupportedGlobeFeature(
            'Globe3D constructor option "imagery.subdomains"',
            'imagery-subdomains',
        );
    }
    normalizeImageryTmsFlipY(options.imagery?.tmsFlipY);
}

export type { EntitySpec, Globe3DOptions, GlobeRendererStats } from './globe-types.ts';
export { computeLogDepthBufFC } from './globe-utils.ts';
export { LOG_DEPTH_WGSL } from './globe-shaders.ts';

/**
 * 3D 数字地球宿主：DOM + WebGPU + 相机、影像瓦片、天空与大气。
 * 生命周期：`constructor` → 异步 `_bootstrapAsync` → `ready()`；`remove()` 释放 GPU 与监听。
 */
export class Globe3D {
    // ─── DOM ─────────────────────────────────────────────────

    /** 用户指定的挂载容器（已解析为 `HTMLElement`） */
    private readonly _container: HTMLElement;

    /** 全尺寸 WebGPU 画布，交互事件绑定于此 */
    private readonly _canvas: HTMLCanvasElement;

    // ─── 相机与帧快照 ────────────────────────────────────────

    /** L3 `Camera3D`：经纬高 + bearing/pitch + 交互句柄 */
    private _camera3D: Camera3D;

    /** 当前 CSS 像素尺寸、物理像素与 `devicePixelRatio`；每帧 `_resizeCanvas` 可能更新 */
    private _viewport: Viewport;

    /** 上一帧 `Camera3D.update` 返回的 `CameraState`，供 `getZoom` / 坐标转换 */
    private _lastCamState: CameraState | null = null;

    /** 上一帧 `computeGlobeCamera` 结果，供 `pickGlobe` 与异步查询 */
    private _lastGlobeCam: GlobeCamera | null = null;
    /** Two reusable slots keep failed or unsubmitted cameras out of picking. */
    private readonly _globeCameraSlots = [createGlobeFrameCamera(), createGlobeFrameCamera()] as const;
    /** Stable CPU envelope; filled before each uniform upload. */
    private _effectsFrameInput: { -readonly [K in keyof GlobeEffectsFrameInput]: GlobeEffectsFrameInput[K] } | null = null;
    /** Reused physical-pixel Halton offset; zero whenever TAA is unavailable or disabled. */
    private readonly _projectionJitter = new Float64Array(2);

    // ─── WebGPU 聚合（见 globe-types / globe-gpu）────────────

    /** 设备、管线、缓冲、深度等句柄的单对象聚合 */
    private readonly _gpuRefs: GlobeGPURefs = createEmptyGlobeGPURefs();
    /** CPU 位置快照独立于设备代，可在 ready 前注册并在恢复后重新上传。 */
    private readonly _entityPoints = new GlobeEntityPoints();
    /** Registry exists before ready so callers can register asynchronous EP5 factories immediately. */
    private readonly _extensions = createExtensionRegistry();
    /** Error budgets are scoped to this Globe, not shared between modes or instances. */
    private _extensionLifecycle = createExtensionLifecycle(this._extensions);
    /** Device-generation EP5 owner; the base scene can render while its passes initialize. */
    private _postprocessing: PostProcessChain | null = null;
    /** Successful EP5 controls survive device replacement; no GPU handles are retained. */
    private _postProcessTargets: readonly PostProcessTarget[] = [];
    /** Forward real extension failures through the existing public error event. */
    private readonly _onExtensionError = (id: string, cause: Error): void => {
        if (!this._destroyed) this._emit('error', new CoreError(CoreErrorCode.EXTENSION_RENDER_FAILED,
            'Globe postprocess callback failed.', { id }, cause));
    };
    /** Stop forwarding retired-generation callbacks before a new lifecycle subscribes. */
    private _stopExtensionErrors = this._extensionLifecycle.onError(this._onExtensionError);
    /** Synchronous graph callbacks borrow these inputs only during the current encoding. */
    private _frameGlobeCam: ReturnType<typeof computeGlobeCamera> | null = null;
    /** This scene owns the tile pool. No graph callback retains it across frames. */
    private readonly _coverGlobeTiles = createGlobeTileCover();
    private _frameGlobeTiles: GlobeTileID[] = [];
    /** Stable cancellation predicate shared by tile requests. */
    private readonly _isDestroyed = (): boolean => this._destroyed;

    // ─── 瓦片与网格（见 globe-tiles）─────────────────────────

    /** 纹理 LRU、网格缓存、当前影像 URL 模板 */
    private readonly _tileState: TileManagerState = {
        tileCache: new Map(),
        tileLRU: [],
        meshCache: new Map(),
        // 默认 tileSource = null（imageryEnabled=false），用户没显式提供
        // imagery.url 时不发起任何网络请求——纯色地球 / 离线场景适用。
        tileSource: null,
        imageryEnabled: false,
        requestGeneration: 0,
        pendingDestroyTextures: [],
        pendingDestroyBuffers: [],
    };

    /** 当前影像源的瓦片矩阵；控制覆盖、网格经纬范围与缓存键。 */
    private _imageryScheme: TilingScheme = WebMercator;

    /** 当前单影像层不透明度。 */
    private _imageryOpacity = 1;

    // ─── 极地冰盖（见 globe-polar-cap）────────────────────

    /** 极地冰盖 GPU 状态（北极 + 南极的网格、纹理、缓冲） */
    private readonly _polarCapState: PolarCapState = createEmptyPolarCapState();

    /** 极地冰盖是否启用（由 Globe3DOptions.polarCaps.enabled 控制） */
    private _polarCapsEnabled: boolean;

    /** 北极自定义纹理 URL（可选，替代程序化纹理） */
    private readonly _northPolarTextureUrl: string | undefined;

    /** 南极自定义纹理 URL（可选） */
    private readonly _southPolarTextureUrl: string | undefined;

    // ─── 视图 morph（见 globe-interaction）──────────────────

    /** 2D/2.5D/3D 切换动画状态；与渲染管线耦合尚浅 */
    private readonly _morphState: MorphState = {
        morphing: false,
        morphStartTime: 0,
        morphDuration: 0,
        morphTarget: '3d',
        viewMode: '3d',
    };

    /** 鼠标拖拽键位与 pivot orbit 状态 */
    private readonly _interactionState: GlobeInteractionState = {
        isDragging: false,
        dragButton: -1,
        orbitPivot: null,
        orbitDistance: 0,
        orbitBearing: 0,
        orbitPitch: 0,
        orbitENU: null,
        orbitPivotLngRad: 0,
        orbitPivotLatRad: 0,
        spinStartScreenX: 0,
        spinStartScreenY: 0,
        spinLastScreenX: 0,
        spinLastScreenY: 0,
        spinStartECEF: null,
        spinning: false,
        rotating: false,
        looking: false,
        tiltLastScreenX: 0,
        tiltLastScreenY: 0,
        tiltStartScreenX: 0,
        tiltStartScreenY: 0,
        tiltCenter: null,
        tiltOnEllipsoid: false,
        // zoom（对标 Cesium SSCC handleZoom）
        zoomMouseStartX: -1,
        zoomMouseStartY: -1,
        zoomWorldPosition: null,
        useZoomWorldPosition: false,
        zoomingOnVector: false,
        rotatingZoom: false,
    };

    // ─── 影像图层 ────────────────────────────────────────────

    /** `addImageryLayer` 注册的底图列表 */
    private readonly _imageryLayers: Map<string, ImageryLayerRecord> = new Map();

    // ─── 生命周期与事件 ─────────────────────────────────────

    /** `on` / `off` 注册的监听器；`remove` 时清空 */
    private readonly _listeners: Map<string, Set<(e: unknown) => void>> = new Map();

    /** `remove()` 后一切公共 API 抛错 */
    private _destroyed = false;

    /** `requestAnimationFrame` 句柄，用于停止帧循环 */
    private _rafId = 0;

    /** 上一帧 `performance.now()`，用于 dt */
    private _lastFrameTime = 0;

    /** 已提交帧数；首帧 EggShape 诊断用 */
    private _frameCount = 0;

    /** `ready()` resolve；bootstrap 结束后置 `null` */
    private _readyResolve: (() => void) | null = null;

    /** `ready()` reject；WebGPU 初始化失败时向调用方传播原因。 */
    private _readyReject: ((reason?: unknown) => void) | null = null;

    /** 构造时创建，供 `ready()` 返回 */
    private readonly _readyPromise: Promise<void>;

    /** CPU lifetime owns recovery; GPU resources belong to cancellable generations. */
    private readonly _deviceBus = createInternalBus();
    /** L3 serializes initialization/recovery and stops submissions before releasing resources. */
    private readonly _deviceRecovery: DeviceRecovery;
    /** load is emitted once; subsequent successful builds emit device:restored. */
    private _loaded = false;

    // ─── 渲染与环境开关 ─────────────────────────────────────

    /** L4 owns the complete target; implemented environment passes consume its existing switches. */
    private readonly _effectsState: GlobeEffectsState;
    /** Optional deterministic ENU buildings used by effects validation and examples. */
    private readonly _demoScene: GlobeDemoState = createGlobeDemoState();
    /** Reused Float64 cascade fit; the matching Float32 array is uploaded to GPU consumers. */
    private readonly _csmCascades: CSMCascades = {
        splits: new Float64Array(GLOBE_CSM_CASCADE_COUNT),
        lightViewProj: new Float64Array(GLOBE_CSM_CASCADE_COUNT * 16),
    };
    /** Packed GPU matrices for shadow-map encoding and receiver uniforms. */
    private readonly _csmLightVP = new Float32Array(GLOBE_CSM_CASCADE_COUNT * 16);
    /** Stable caster object avoids allocating a layer adapter for every frame or cascade. */
    private readonly _demoShadowCaster: ShadowCaster = {
        id: 'globe-demo-scene',
        encodeShadow: (pass, cascadeVP) => renderGlobeDemoShadow(pass, cascadeVP, this._gpuRefs, this._demoScene),
    };
    /** Stable list consumed synchronously by ShadowMapArray. */
    private readonly _shadowCasters: readonly ShadowCaster[] = Object.freeze([this._demoShadowCaster]);
    /** Camera snapshot borrowed by the shadow callback during graph encoding only. */
    private _frameCameraState: CameraState | null = null;
    /** Actual host budget policy, preserved across GPU generations. */
    private readonly _performanceControl: GlobePerformanceController;
    /** Reused settled-frame input; avoids allocating public snapshots each RAF. */
    private readonly _performanceSample: PerformanceSample = { frameDurationMs: 0, drawCallCount: 0, triangleCount: 0 };

    /** Per-instance Sun/Moon/star solution; borrowed arrays survive ordinary frames and resize. */
    private readonly _celestial: GlobeCelestialState;
    /** Device-generation lunar asset; CPU targets remain in the shared effect state. */
    private _moonTexture: GlobeMoonTexture | null = null;
    /** Device-generation owner of the validated local stellar background. */
    private _starCatalog: GlobeStarCatalog | null = null;
    /** Physical atmosphere candidate and published device-generation owner. */
    private _physicalAtmosphere:GlobeAtmosphere|null=null;

    /** Per-instance UTC simulation clock; continuous advancement allocates no Date. */
    private readonly _clock: SimulationClock;

    /** `resize` 时 `devicePixelRatio` 上限 */
    private readonly _maxPixelRatio: number;

    // ─── 交互约束（构造时写入，只读）────────────────────────

    /** 允许左键拖拽旋转 */
    private readonly _enableRotate: boolean;

    /** 允许滚轮缩放 */
    private readonly _enableZoom: boolean;

    /** 允许中键调节姿态 */
    private readonly _enableTilt: boolean;

    /** `Camera3D` 最小离地距离（米） */
    private readonly _minimumZoomDistance: number;

    /** `Camera3D` 最大离地距离（米） */
    private readonly _maximumZoomDistance: number;

    /** 监听容器尺寸变化以自动 `resize` */
    private _resizeObserver: ResizeObserver | null = null;

    // ─── 上一帧统计（renderer getter）──────────────────────

    /** 上一帧 `renderGlobeTiles` 绘制的瓦片数 */
    private _statsTilesRendered = 0;

    /** 本次编码中的瓦片数；仅成功提交后发布到统计快照。 */
    private _frameTilesRendered = 0;

    /** 上一帧 `_renderFrame` 耗时（毫秒） */
    private _statsFrameTimeMs = 0;

    // ─── 同步球面拾取（中键 orbit 用）──────────────────────

    /**
     * 拾取输出缓冲——复用，不分配。
     * `_pickGlobeSync` 写入后调用方在同一同步回调中消费；下次调用会覆盖。
     */
    private readonly _pickECEFBuf = new Float64Array(3);

    // ─── 事件处理器引用（供 remove 时 removeEventListener）──

    /** 由 `createGlobeMouseHandlers` 返回，绑定在 canvas/window */
    private readonly _boundMouseDown: (e: MouseEvent) => void;
    private readonly _boundMouseMove: (e: MouseEvent) => void;
    private readonly _boundMouseUp: (e: MouseEvent) => void;
    private readonly _boundWheel: (e: WheelEvent) => void;
    private readonly _boundContextMenu: (e: Event) => void;

    /**
     * 窗口失焦时结束拖拽（中键/左键），避免「鼠标已在别处松开但 isDragging 仍为 true」
     * （CesiumJS #1855：拖出 iframe 松手；MapLibre #5083：中断后状态残留）。
     */
    private readonly _onWindowBlurEndDrag = (): void => {
        if (this._destroyed || !this._interactionState.isDragging) { return; }
        this._boundMouseUp(
            new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }),
        );
    };

    /**
     * 页签隐藏或系统锁屏时结束拖拽，与 blur 互补（部分浏览器 blur 不触发）。
     */
    private readonly _onDocumentVisibilityEndDrag = (): void => {
        if (document.visibilityState !== 'hidden') { return; }
        this._gpuRefs.frameRenderer?.invalidateHistory('hidden');
        this._onWindowBlurEndDrag();
    };

    // ════════════════════════════════════════════════════════════
    // 构造函数
    // ════════════════════════════════════════════════════════════

    /**
     * 创建 Globe3D 实例。
     * 同步解析容器/创建 Canvas/初始化 Camera3D，异步启动 WebGPU。
     *
     * @param options - 数字地球构造选项
     * @throws {GeoForgeError} 容器无效时抛出 CONFIG_INVALID_CONTAINER
     *
     * @example
     * const globe = new Globe3D({ container: '#globe' });
     * await globe.ready();
     */
    constructor(options: Globe3DOptions) {
        assertSupportedGlobeOptions(options);
        // 无效图源必须在挂载画布或注册事件之前失败。
        const initialImagery = options.imagery?.url ? createGlobeImagerySource(options.imagery) : null;
        // Validate legacy environment inputs before mounting a canvas; undefined keeps the documented defaults.
        this._effectsState = new GlobeEffectsState({
            atmosphere: { enabled: options.atmosphere },
            sky: { enabled: options.skybox },
            fog: { enabled: options.fog },
            shadows: options.shadows === undefined ? undefined : { enabled: options.shadows },
        });
        if (options.effects !== undefined) this._effectsState.update(options.effects);
        this._performanceControl = new GlobePerformanceController({
            canDisablePostprocess: () => this._postprocessing?.hasEnabledPasses ?? false,
            setPostprocessBudgetEnabled: enabled => this._postprocessing?.setBudgetEnabled(enabled),
            canDisableAtmosphere:()=>this._physicalAtmosphere?.canDisable??false,
            setAtmosphereBudgetEnabled:enabled=>this._physicalAtmosphere?.setBudgetEnabled(enabled),
        }, options.performanceBudget);
        if (options.adaptivePerformance !== undefined) this._performanceControl.setAdaptiveEnabled(options.adaptivePerformance);
        // Validate time before mounting a canvas or starting asynchronous GPU initialization.
        this._clock = createSimulationClock(options.dateTime === undefined ? Date.now() : readSimulationDate(options.dateTime),
            options.clockMultiplier === undefined ? DEFAULT_CLOCK_MULTIPLIER : options.clockMultiplier);
        this._celestial = createGlobeCelestialState(this._clock.timeMs);

        // ── 解析容器 DOM ──
        this._container = this._resolveContainer(options.container);

        // ── 创建全尺寸 Canvas ──
        this._canvas = document.createElement('canvas');
        this._canvas.style.display = 'block';
        this._canvas.style.width = '100%';
        this._canvas.style.height = '100%';
        this._canvas.style.touchAction = 'none';

        // 无障碍标题
        if (options.accessibleTitle) {
            this._canvas.setAttribute('aria-label', options.accessibleTitle);
        } else {
            this._canvas.setAttribute('aria-label', 'GIS-Forge 3D Globe');
        }

        // 容器必须是定位元素，才能让 Canvas 的 100% 尺寸生效
        if (getComputedStyle(this._container).position === 'static') {
            this._container.style.position = 'relative';
        }
        this._container.style.overflow = 'hidden';

        // 将 Canvas 挂到容器
        this._container.appendChild(this._canvas);

        // ── 最大像素比 ──
        this._maxPixelRatio = options.maxPixelRatio ?? MAX_DEFAULT_PIXEL_RATIO;

        // ── 初始化 Canvas 尺寸 ──
        this._viewport = this._resizeCanvas(this._maxPixelRatio);

        // ── 极地冰盖选项 ──
        // 默认关闭：瓦片网格已延伸到 ±90°（UV clamp 拉伸边缘像素），无需独立极地纹理。
        // 仅当用户提供自定义极地纹理 URL 时才需启用独立极地冰盖层。
        this._polarCapsEnabled = options.polarCaps?.enabled === true;
        this._northPolarTextureUrl = options.polarCaps?.northTextureUrl;
        this._southPolarTextureUrl = options.polarCaps?.southTextureUrl;

        // ── 影像 URL ──
        // 仅当用户显式提供 imagery.url 时才启用瓦片加载；否则保持纯色地球（fallback 白纹理 + lighting）。
        // 这避免了"用户什么都没设置就给 OSM 发请求 → CORS 失败 → 重试洪水 → CPU 100%"的问题。
        this._tileState.tileSource = initialImagery;
        this._tileState.imageryEnabled = initialImagery !== null;
        this._imageryScheme = options.imagery?.scheme === 'geographic' ? Geographic : WebMercator;
        this._imageryOpacity = normalizeImageryOpacity(options.imagery?.alpha);

        // ── 交互选项 ──
        this._enableRotate = options.enableRotate !== false;
        this._enableZoom = options.enableZoom !== false;
        this._enableTilt = options.enableTilt !== false;
        this._minimumZoomDistance = options.minimumZoomDistance ?? 100;
        this._maximumZoomDistance = options.maximumZoomDistance ?? 5e7;

        // ── 初始相机参数 ──
        const initCenter = options.center ?? [104, 35];
        const initAlt = options.altitude ?? DEFAULT_ALTITUDE;
        const initBearingRad = (options.bearing ?? 0) * DEG2RAD;
        const initPitchRad = (options.pitch ?? -90) * DEG2RAD;

        // ── 创建 Camera3D ──
        this._camera3D = createCamera3D({
            position: { lon: initCenter[0], lat: initCenter[1], alt: initAlt },
            bearing: initBearingRad,
            pitch: initPitchRad,
            fov: DEFAULT_FOV,
            minimumZoomDistance: this._minimumZoomDistance,
            maximumZoomDistance: this._maximumZoomDistance,
        });

        // ── 绑定交互事件处理器（globe-interaction） ──
        const _handlers = createGlobeMouseHandlers(
            this._camera3D,
            {
                enableRotate: this._enableRotate,
                enableZoom: this._enableZoom,
                enableTilt: this._enableTilt,
                minimumZoomDistance: this._minimumZoomDistance,
            },
            this._interactionState,
            { isDestroyed: () => this._destroyed },
            (sx, sy) => this._pickGlobeSync(sx, sy),
            () => ({ width: this._viewport.width, height: this._viewport.height }),
            this._canvas
        );
        this._boundMouseDown = _handlers.onMouseDown;
        this._boundMouseMove = _handlers.onMouseMove;
        this._boundMouseUp = _handlers.onMouseUp;
        this._boundWheel = _handlers.onWheel;
        this._boundContextMenu = _handlers.onContextMenu;

        // ── 安装交互监听 ──
        this._installInteractions();

        // ── ResizeObserver 监听容器尺寸变化 ──
        this._resizeObserver = new ResizeObserver(() => {
            if (!this._destroyed) { this.resize(); }
        });
        this._resizeObserver.observe(this._container);

        // ── ready promise ──
        this._readyPromise = new Promise<void>((resolve, reject) => {
            this._readyResolve = resolve;
            this._readyReject = reject;
        });

        this._bindImageryEvents();
        this._deviceBus.on('device:lost', event => this._emit('device:lost', { message: event.reason }));
        this._deviceBus.on('device:restored', () => this._emit('device:restored', this._deviceRecovery.status));
        this._deviceRecovery = new DeviceRecovery({
            build: signal => this._bootstrapAsync(signal),
            release: () => {
                if (this._rafId !== 0) cancelAnimationFrame(this._rafId);
                this._rafId = 0; this._lastGlobeCam = null; this._frameGlobeCam = null;
                this._destroyGPUResources();
            },
            ready: () => {
                this._startFrameLoop();
                this._readyResolve?.(); this._readyResolve = null; this._readyReject = null;
                if (!this._loaded) { this._loaded = true; this._emit('load', undefined); }
            },
            error: (error, fatal) => {
                if (this._destroyed) return;
                if (fatal) { this._readyReject?.(error); this._readyResolve = null; this._readyReject = null; }
                this._emit('error', error);
            },
        }, this._deviceBus);
        void this._deviceRecovery.start();
    }

    // ════════════════════════════════════════════════════════════
    // Public Getters
    // ════════════════════════════════════════════════════════════

    /**
     * 获取 Camera3D 控制器实例（逃生舱口）。
     *
     * @returns Camera3D 实例
     *
     * @example
     * const cam = globe.camera;
     * cam.setPosition(121.47, 31.23, 500_000);
     */
    get camera(): Camera3D {
        return this._camera3D;
    }

    /** Register EP5 factories before or after ready. @returns Borrowed registry. @stability experimental @example globe.extensions.registerPostProcess('color', factory); */
    get extensions(): ExtensionRegistry {
        this._ensureAlive();
        return this._extensions;
    }

    /** Inspect or control EP5 after base initialization. @returns Chain or null while bootstrapping. @stability experimental @example await globe.ready(); globe.postprocessing?.getStatus(); */
    get postprocessing(): PostProcessChain | null {
        this._ensureAlive();
        return this._postprocessing;
    }

    /** Actual budget limits, output scale and reversible adaptive controls. @stability experimental */
    get performance(): GlobePerformanceControls { this._ensureAlive(); return this._performanceControl; }

    /** Query current registered effect owners and the last submitted frame. @returns Independent actual statistics. @stability experimental @example globe.getEffectsStats(); */
    getEffectsStats(): GlobeEffectsStats {
        this._ensureAlive();
        return collectGlobeEffectsStats({ device: this._deviceRecovery.status,
            requestedQuality: this._effectsState.current.quality, effectiveQuality: this._physicalAtmosphere?.effectiveQuality??null,
            renderScale: this._performanceControl.renderScale, states: [...(this._postprocessing?.getStatus() ?? []),
                ...(this._physicalAtmosphere?[this._physicalAtmosphere.status]:[])],
            assets: [...(this._moonTexture ? [this._moonTexture.status] : []), ...(this._starCatalog ? [this._starCatalog.status] : [])],
            frame: this._gpuRefs.frameRenderer?.renderStats.currentFrame,
            graphMemoryBytes: this._gpuRefs.frameRenderer?.effectsGpuMemoryBytes ?? 0 });
    }

    /** Actual base-device readiness and retry reason. @returns Independent immutable snapshot. @stability experimental @example globe.deviceStatus.state; */
    get deviceStatus(): DeviceRecoveryStatus { return this._deviceRecovery.status; }

    /**
     * 检查地球最近一次地表绘制的纹理来源，父图视为有效影像。
     * @returns 是否至少有一个地表网格实际使用了图源纹理。
     * @example globe.on('render', () => showCoverage(globe.hasVisibleImagery))
     * @stability experimental
     */
    get hasVisibleImagery(): boolean { return this._tileState.hasVisibleImagery === true; }

    /** Retry exhausted device initialization/recovery without recreating CPU state. @returns Current build completion. @stability experimental @example await globe.retryDevice(); */
    retryDevice(): Promise<void> { this._ensureAlive(); return this._deviceRecovery.start(); }

    /**
     * 获取渲染器统计信息。
     *
     * @returns 只读的渲染性能指标
     *
     * @example
     * const stats = globe.renderer;
     * console.log(`Tiles: ${stats.tilesRendered}, DrawCalls: ${stats.drawCalls}`);
     */
    get renderer(): GlobeRendererStats {
        const frame = this._gpuRefs.frameRenderer?.renderStats.currentFrame;
        // 统计已就绪影像瓦片纹理的 RGBA8 显存占用，避免把未解码或失败条目算入缓存体积。
        const RGBA8_BYTES_PER_PIXEL = 4;
        let tileCacheBytes = 0;
        for (const entry of this._tileState.tileCache.values()) {
            const handle = entry.textureHandle;
            if (entry.textureReady && handle) {
                tileCacheBytes += handle.width * handle.height * RGBA8_BYTES_PER_PIXEL;
            }
        }
        return {
            tilesRendered: this._statsTilesRendered,
            tilesCached: this._tileState.tileCache.size,
            tileCacheBytes,
            drawCalls: frame?.drawCallCount ?? 0,
            drawCallsComplete: frame?.drawCallsComplete ?? true,
            effectDrawCalls: frame?.passes.reduce((count, pass) => count +
                (pass.id.startsWith('globe-postprocess:') || pass.id === 'globe-atmosphere' ? pass.drawCallCount : 0), 0) ?? 0,
            cpuEncodingTimeMs: frame?.frameDurationMs ?? 0,
            gpuFrameTimeMs: frame?.gpuDurationMs ?? null,
            gpuTimingStatus: frame?.gpuTimingStatus ?? 'unavailable',
            gpuTimingError: frame?.gpuTimingError ?? null,
            frameIndex: frame?.frameIndex ?? -1,
            passes: frame?.passes ?? [],
            frameTimeMs: this._statsFrameTimeMs,
        };
    }

    /**
     * 获取当前视图模式。
     *
     * @returns '2d' | '25d' | '3d'
     *
     * @example
     * if (globe.currentViewMode === '3d') { ... }
     */
    get currentViewMode(): '2d' | '25d' | '3d' {
        return this._morphState.viewMode;
    }

    // ════════════════════════════════════════════════════════════
    // 生命周期
    // ════════════════════════════════════════════════════════════

    /**
     * 等待 Globe3D 完成异步初始化（WebGPU 设备创建、管线编译）。
     *
     * @returns 初始化完成后 resolve 的 Promise
     *
     * @example
     * await globe.ready();
     * globe.flyTo({ center: [121.47, 31.23], altitude: 1_000_000 });
     */
    public ready(): Promise<void> {
        return this._readyPromise;
    }

    /**
     * 获取主绘制画布元素。
     *
     * @returns Canvas HTMLElement
     *
     * @example
     * const canvas = globe.getCanvas();
     * canvas.style.cursor = 'crosshair';
     */
    public getCanvas(): HTMLCanvasElement {
        this._ensureAlive();
        return this._canvas;
    }

    /**
     * 获取挂载容器元素。
     *
     * @returns 容器 HTMLElement
     *
     * @example
     * const container = globe.getContainer();
     */
    public getContainer(): HTMLElement {
        this._ensureAlive();
        return this._container;
    }

    /**
     * 响应容器尺寸变化，重新计算 Canvas 大小和视口参数。
     *
     * @example
     * window.addEventListener('resize', () => globe.resize());
     */
    public resize(): void {
        this._ensureAlive();

        // The frame graph compares actual target dimensions; cached depth dimensions describe the last attachment.
        const viewport = this._resizeCanvas(this._maxPixelRatio);
        if (viewport !== this._viewport) this._gpuRefs.frameRenderer?.invalidateHistory('surface');
        this._viewport = viewport;
    }

    /**
     * 销毁 Globe3D 实例，释放所有 GPU 资源和 DOM 元素。
     * 调用后实例不可再使用。
     *
     * @example
     * globe.remove();
     */
    public remove(): void {
        if (this._destroyed) { return; }
        this._destroyed = true;

        // Settle initialization cancellation instead of retaining callbacks forever after an early return.
        if (this._readyReject) {
            this._readyReject(new GeoForgeError(GeoForgeErrorCode.MAP_DESTROYED,
                'Globe3D was removed before initialization completed.'));
            this._readyReject = null;
            this._readyResolve = null;
        }

        // 停止帧循环
        if (this._rafId !== 0) {
            cancelAnimationFrame(this._rafId);
            this._rafId = 0;
        }

        // 移除交互监听
        this._canvas.removeEventListener('mousedown', this._boundMouseDown);
        window.removeEventListener('mousemove', this._boundMouseMove);
        window.removeEventListener('mouseup', this._boundMouseUp);
        window.removeEventListener('blur', this._onWindowBlurEndDrag);
        document.removeEventListener('visibilitychange', this._onDocumentVisibilityEndDrag);
        this._canvas.removeEventListener('wheel', this._boundWheel);
        this._canvas.removeEventListener('contextmenu', this._boundContextMenu);

        // 停止 ResizeObserver
        if (this._resizeObserver) {
            this._resizeObserver.disconnect();
            this._resizeObserver = null;
        }

        // 销毁 Camera3D
        this._camera3D.destroy();

        // 销毁 GPU 资源
        this._deviceRecovery.destroy();
        this._entityPoints.destroy();
        this._deviceBus.removeAllListeners();
        this._postProcessTargets = [];
        this._stopExtensionErrors();
        this._extensions.unregisterAll();
        this._extensionLifecycle.destroyAll();

        // 移除 Canvas
        if (this._canvas.parentNode) {
            this._canvas.parentNode.removeChild(this._canvas);
        }

        // 清空事件监听
        this._listeners.clear();

        // 发出销毁事件
        this._emit('remove', undefined);
    }

    // ════════════════════════════════════════════════════════════
    // 相机视图 API
    // ════════════════════════════════════════════════════════════

    /**
     * 获取当前连续 zoom 级别。
     * zoom=0 为全球视图，每增加 1 级分辨率翻倍。
     *
     * @returns zoom 浮点值
     *
     * @example
     * const z = globe.getZoom(); // 5.3
     */
    public getZoom(): number {
        this._ensureAlive();
        // 直接从实时 Camera3D 计算，避免 _render() 先发 move 后写 _lastCamState 或同步改相机时读到上一帧的滞后缩放值。
        const height = this._viewport.height > 1 ? this._viewport.height : undefined;
        return this._camera3D.getZoom(height);
    }

    /**
     * 获取当前方位角（度）。
     *
     * @returns bearing 度值
     *
     * @example
     * const bearing = globe.getBearing(); // 45.0
     */
    public getBearing(): number {
        this._ensureAlive();
        const orient = this._camera3D.getOrientation();
        return orient.bearing * RAD2DEG;
    }

    /**
     * 获取当前俯仰角（度）。
     *
     * @returns pitch 度值
     *
     * @example
     * const pitch = globe.getPitch(); // -45.0
     */
    public getPitch(): number {
        this._ensureAlive();
        const orient = this._camera3D.getOrientation();
        return orient.pitch * RAD2DEG;
    }

    /**
     * 获取完整相机位置和姿态。
     *
     * @returns 包含 lon/lat/alt/bearing/pitch/roll 的对象
     *
     * @example
     * const pos = globe.getCameraPosition();
     * console.log(`${pos.lon}°, ${pos.lat}°, ${pos.alt}m`);
     */
    public getCameraPosition(): {
        lon: number; lat: number; alt: number;
        bearing: number; pitch: number; roll: number;
    } {
        this._ensureAlive();
        const pos = this._camera3D.getPosition();
        const orient = this._camera3D.getOrientation();
        return {
            lon: pos.lon,
            lat: pos.lat,
            alt: pos.alt,
            bearing: orient.bearing * RAD2DEG,
            pitch: orient.pitch * RAD2DEG,
            roll: orient.roll * RAD2DEG,
        };
    }

    /**
     * 设置相机位置和姿态。
     * 所有参数以度/米为单位，bearing/pitch/roll 为度。
     *
     * @param pos - 位置和姿态对象
     *
     * @example
     * globe.setCameraPosition({ lon: 116.39, lat: 39.91, alt: 500_000, bearing: 45, pitch: -30, roll: 0 });
     */
    public setCameraPosition(pos: {
        lon?: number; lat?: number; alt?: number;
        bearing?: number; pitch?: number; roll?: number;
    }): void {
        this._ensureAlive();

        // 获取当前值作为默认
        const curPos = this._camera3D.getPosition();
        const curOrient = this._camera3D.getOrientation();

        const lon = pos.lon ?? curPos.lon;
        const lat = pos.lat ?? curPos.lat;
        const alt = pos.alt ?? curPos.alt;

        // 设置位置
        this._camera3D.setPosition(lon, lat, alt);

        // 设置姿态（入参为度，Camera3D 需要弧度）
        const bearing = (pos.bearing !== undefined) ? pos.bearing * DEG2RAD : curOrient.bearing;
        const pitch = (pos.pitch !== undefined) ? pos.pitch * DEG2RAD : curOrient.pitch;
        const roll = (pos.roll !== undefined) ? pos.roll * DEG2RAD : curOrient.roll;
        this._camera3D.setOrientation(bearing, pitch, roll);
        // An explicit pose assignment is a camera cut, unlike continuous input during frame updates.
        this._gpuRefs.frameRenderer?.invalidateHistory();
        // Programmatic camera changes must update the same public event stream as pointer input;
        // otherwise consumers such as the status bar retain the previous pose.
        this._emit('move', this.getCameraPosition());
    }

    /**
     * 飞行到指定位置/姿态，沿大圆弧平滑过渡。
     *
     * @param options - 目标参数（center=[lng,lat]度, altitude米, bearing/pitch度, duration毫秒）
     *
     * @example
     * globe.flyTo({ center: [121.47, 31.23], altitude: 500_000, bearing: 0, pitch: -45, duration: 3000 });
     */
    public flyTo(options: {
        center?: [number, number];
        altitude?: number;
        zoom?: number;
        bearing?: number;
        pitch?: number;
        duration?: number;
    }): void {
        this._ensureAlive();

        const curPos = this._camera3D.getPosition();
        const curOrient = this._camera3D.getOrientation();
        const targetLat = options.center ? options.center[1] : curPos.lat;

        // 计算目标高度：优先使用 altitude，其次按当前视口高度与 FOV 从 zoom 换算
        let alt = options.altitude;
        if (alt === undefined && options.zoom !== undefined) {
            const height = this._viewport.height > 1 ? this._viewport.height : undefined;
            alt = altitudeFromZoom(options.zoom, targetLat, height, this._camera3D.state.fov);
        }

        // Camera3D.flyToPosition 需要弧度角度
        this._camera3D.flyToPosition({
            lon: options.center ? options.center[0] : curPos.lon,
            lat: options.center ? options.center[1] : curPos.lat,
            alt: alt ?? curPos.alt,
            bearing: options.bearing !== undefined ? options.bearing * DEG2RAD : curOrient.bearing,
            pitch: options.pitch !== undefined ? options.pitch * DEG2RAD : curOrient.pitch,
            duration: options.duration ?? DEFAULT_FLIGHT_DURATION_MS,
        });
    }

    /**
     * 将相机朝向指定目标点，可选偏移。
     *
     * @param target - 目标点 [lon(度), lat(度), alt(米)]
     * @param offset - 可选偏移：{ bearing(度), pitch(度), range(米) }
     *
     * @example
     * globe.lookAt([116.39, 39.91, 0], { bearing: 45, pitch: -30, range: 100_000 });
     */
    public lookAt(
        target: [number, number, number],
        offset?: { bearing?: number; pitch?: number; range?: number },
    ): void {
        this._ensureAlive();

        // Camera3D.lookAt 接受弧度角度
        this._camera3D.lookAt(target, offset ? {
            bearing: offset.bearing !== undefined ? offset.bearing * DEG2RAD : undefined,
            pitch: offset.pitch !== undefined ? offset.pitch * DEG2RAD : undefined,
            range: offset.range,
        } : undefined);
    }

    /**
     * 飞行到适配指定地理范围的视角。
     *
     * @param bounds - 地理包围盒 { west, south, east, north } 度
     * @param options - 附加选项 { padding?, duration? }
     *
     * @example
     * globe.flyToBounds({ west: 73, south: 18, east: 135, north: 53 }, { duration: 2000 });
     */
    public flyToBounds(
        bounds: BBox2D,
        options?: { padding?: number; duration?: number },
    ): void {
        this._ensureAlive();

        // 计算中心经纬度
        const centerLng = (bounds.west + bounds.east) / 2;
        const centerLat = (bounds.south + bounds.north) / 2;

        // 估算需要的高度：使用经度跨度和视口宽高比
        const lngSpan = Math.abs(bounds.east - bounds.west);
        const latSpan = Math.abs(bounds.north - bounds.south);
        const maxSpan = Math.max(lngSpan, latSpan);

        // 近似：将角度跨度换算为地面距离，然后根据 FOV 计算高度
        const groundDist = maxSpan * DEG2RAD * WGS84_A;
        const fov = DEFAULT_FOV;
        const alt = (groundDist / 2) / Math.tan(fov / 2);

        // 加上 padding 余量
        const padding = options?.padding ?? 0;
        const paddedAlt = alt * (1 + padding / 100);

        this.flyTo({
            center: [centerLng, centerLat],
            altitude: paddedAlt,
            duration: options?.duration ?? DEFAULT_FLIGHT_DURATION_MS,
        });
    }

    // ════════════════════════════════════════════════════════════
    // 图层管理 API
    // ════════════════════════════════════════════════════════════

    /**
     * 添加影像底图图层。
     *
     * @param options - 图层配置 { url, type?, alpha? }
     * @returns 图层 id
     *
     * @example
     * const id = globe.addImageryLayer({ url: 'https://tiles.example.com/{z}/{x}/{y}.png' });
     */
    public addImageryLayer(options: {
        /** XYZ 模板，或 Web Mercator 专用的单一 {quadkey} 模板（1～21 级，不翻转行号）。 */
        url: string;
        type?: string;
        alpha?: number;
        id?: string;
        scheme?: 'webmercator' | 'geographic';
        maximumLevel?: number;
        /** Flip URL rows for south-origin TMS; defaults to false. Explicit {-y} is always flipped once. */
        tmsFlipY?: boolean;
    }): string {
        this._ensureAlive();

        if (options.type !== undefined && options.type !== 'xyz') {
            return throwUnsupportedGlobeFeature(
                'Globe3D.addImageryLayer option "type"',
                `imagery-${options.type}`,
            );
        }

        const id = options.id ?? uniqueId('imagery');

        // 防止重复 id
        if (this._imageryLayers.has(id)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_ID,
                `Imagery layer id "${id}" already exists`,
                { id },
            );
        }

        // 先完整创建数据源，配置错误时不修改原有活动图层、缓存和请求代次。
        const source = createGlobeImagerySource(options);
        this._imageryLayers.set(id, {
            id,
            url: options.url,
            type: options.type ?? 'xyz',
            scheme: options.scheme ?? 'webmercator',
            maximumLevel: source.maxZoom,
            tmsFlipY: source.tmsFlipY,
            alpha: normalizeImageryOpacity(options.alpha),
        });

        // 切换瓦片 URL 模板为最新添加的图层 + 启用影像加载
        this._tileState.layerId = id;
        this._tileState.tileSource = source;
        this._tileState.imageryEnabled = true;
        this._imageryScheme = options.scheme === 'geographic' ? Geographic : WebMercator;
        this._imageryOpacity = normalizeImageryOpacity(options.alpha);

        // 清空缓存以加载新瓦片
        this._gpuRefs.sceneVersion++; this._gpuRefs.frameRenderer?.invalidateHistory('scene');
        clearTileCache(this._tileState, this._gpuRefs.resources);

        this._emit('imageryLayer:added', { id });
        return id;
    }

    /**
     * 移除影像底图图层。
     *
     * @param id - 图层 id
     *
     * @example
     * globe.removeImageryLayer('imagery_1');
     */
    public removeImageryLayer(id: string): void {
        this._ensureAlive();

        if (!this._imageryLayers.has(id)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                `Imagery layer "${id}" not found`,
                { id },
            );
        }

        this._imageryLayers.delete(id);
        // 删除非活动层不改变图像来源。避免取消当前请求或把重试计数重置到另一代。
        if (this._tileState.layerId !== id) {
            this._emit('imageryLayer:removed', { id });
            return;
        }

        // 回退到最后一个图层；如果没有图层，关闭瓦片加载（不再用 OSM 默认）
        if (this._imageryLayers.size > 0) {
            const last = Array.from(this._imageryLayers.values()).pop()!;
            this._tileState.layerId = last.id;
            this._tileState.tileSource = createGlobeImagerySource(last);
            this._tileState.imageryEnabled = true;
            this._imageryScheme = last.scheme === 'geographic' ? Geographic : WebMercator;
            this._imageryOpacity = last.alpha;
        } else {
            this._tileState.layerId = null;
            this._tileState.tileSource = null;
            this._tileState.imageryEnabled = false;
            this._imageryOpacity = 1;
        }

        this._gpuRefs.sceneVersion++; this._gpuRefs.frameRenderer?.invalidateHistory('scene');
        clearTileCache(this._tileState, this._gpuRefs.resources);
        this._emit('imageryLayer:removed', { id });
    }

    /**
     * 添加 3D Tiles 数据集。
     *
     * @param options - 数据集配置
     * @returns 记录 id
     *
     * @example
     * const id = globe.add3DTileset({ url: 'https://example.com/tileset.json' });
     */
    public add3DTileset(options: {
        url: string;
        maximumScreenSpaceError?: number;
        show?: boolean;
        id?: string;
    }): string {
        this._ensureAlive();
        return throwUnsupportedGlobeFeature('Globe3D.add3DTileset', '3d-tiles');
    }

    /**
     * 移除 3D Tiles 数据集。
     *
     * @param id - 数据集 id
     *
     * @example
     * globe.remove3DTileset('tileset_1');
     */
    public remove3DTileset(id: string): void {
        this._ensureAlive();
        throwUnsupportedGlobeFeature('Globe3D.remove3DTileset', '3d-tiles');
    }

    /**
     * 添加 GeoJSON 数据图层。
     *
     * @param data - GeoJSON 数据对象或 URL
     * @param options - 样式选项
     * @returns 图层 id
     *
     * @example
     * const id = globe.addGeoJSON(geojsonData, { color: 'red', lineWidth: 2 });
     */
    public addGeoJSON(data: unknown, options?: { id?: string; [key: string]: unknown }): string {
        this._ensureAlive();
        return throwUnsupportedGlobeFeature('Globe3D.addGeoJSON', 'globe-geojson');
    }

    /**
     * 移除 GeoJSON 图层。
     *
     * @param id - 图层 id
     *
     * @example
     * globe.removeGeoJSON('geojson_1');
     */
    public removeGeoJSON(id: string): void {
        this._ensureAlive();
        throwUnsupportedGlobeFeature('Globe3D.removeGeoJSON', 'globe-geojson');
    }

    /**
     * 添加 WGS84 点实体。渲染循环在下一可用帧显示，不改变场景的时间抗锯齿历史。
     * @param entity 经纬度、椭球高和可选的屏幕圆点样式。
     * @returns 唯一 ID，可用于 removeEntity。
     * @example const id = globe.addEntity({ position: [116.39, 39.91, 0], point: { pixelSize: 16 } });
     * @stability experimental
     */
    public addEntity(entity: EntitySpec): string {
        this._ensureAlive();
        if (!entity || typeof entity !== 'object' || Array.isArray(entity)) {
            throw new CoreError(CoreErrorCode.INVALID_LAYER_SPEC, 'Expected an entity descriptor.');
        }
        // 混合传入点和未实现图形时拒绝整个实体，避免无声丢失模型、标牌或标签。
        const unsupported = Object.keys(entity).find(key => key !== 'id' && key !== 'position' && key !== 'point')
            ?? (['model', 'billboard', 'label'] as const).find(key => entity[key] !== undefined);
        if (unsupported !== undefined) {
            throw new GeoForgeError(GeoForgeErrorCode.FEATURE_NOT_IMPLEMENTED,
                `Globe3D.addEntity does not support "${unsupported}". Only point entities are supported.`,
                { api: 'Globe3D.addEntity', feature: 'globe-entities', field: unsupported });
        }

        // 业务 ID 可能恰好与下一枚自动 ID 相同。只为未指定 ID 的请求探测可用值。
        let id = entity.id;
        if (id === undefined) {
            do { id = uniqueId('entity'); } while (this._entityPoints.has(id));
        } else if (typeof id !== 'string' || !id.trim() || this._entityPoints.has(id)) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_ID, 'Expected a unique, non-empty entity ID.', { id });
        }
        this._entityPoints.add(id, entity.position, entity.point);
        return id;
    }

    /**
     * 移除点实体并释放 ID。未知 ID 抛出与影像图层一致的 CONFIG_NOT_FOUND。
     * @param id 添加实体时返回的 ID。
     * @example globe.removeEntity('entity_1');
     * @stability experimental
     */
    public removeEntity(id: string): void {
        this._ensureAlive();
        if (typeof id !== 'string' || !id.trim()) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_ID, 'Expected a non-empty entity ID.', { id });
        }
        if (!this._entityPoints.remove(id)) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_NOT_FOUND, `Entity "${id}" not found`, { id });
        }
    }

    // ════════════════════════════════════════════════════════════
    // 查询 API
    // ════════════════════════════════════════════════════════════

    /**
     * 查询屏幕坐标处已渲染的要素（异步，需要 GPU readback）。
     *
     * @param point - 屏幕坐标 [x, y]（CSS 像素），省略则查询全视口
     * @param options - 过滤选项 { layers? }
     * @returns 命中的要素数组
     *
     * @example
     * const features = await globe.queryRenderedFeatures([400, 300]);
     */
    public async queryRenderedFeatures(
        point?: [number, number],
        options?: { layers?: string[] },
    ): Promise<Feature[]> {
        this._ensureAlive();
        return throwUnsupportedGlobeFeature(
            'Globe3D.queryRenderedFeatures',
            'feature-picking',
        );
    }

    // ════════════════════════════════════════════════════════════
    // 地形/环境 API
    // ════════════════════════════════════════════════════════════

    /**
     * 设置地形高程夸大系数。
     *
     * @param value - 夸大系数（>= 0），1.0 = 真实高度
     *
     * @example
     * globe.setTerrainExaggeration(2.5);
     */
    public setTerrainExaggeration(value: number): void {
        this._ensureAlive();
        throwUnsupportedGlobeFeature('Globe3D.setTerrainExaggeration', '3d-terrain');
    }

    /**
     * 查询指定经纬度处的地形高程（异步）。
     *
     * @param lon - 经度（度）
     * @param lat - 纬度（度）
     * @returns 地形高度（米），无数据时返回 0
     *
     * @example
     * const h = await globe.getTerrainHeight(86.92, 27.99); // 珠峰
     */
    public async getTerrainHeight(lon: number, lat: number): Promise<number> {
        this._ensureAlive();
        return throwUnsupportedGlobeFeature('Globe3D.getTerrainHeight', '3d-terrain');
    }

    /**
     * 启用/禁用大气层渲染。
     *
     * @param enabled - 是否启用
     *
     * @example
     * globe.setAtmosphereEnabled(false);
     */
    public setAtmosphereEnabled(enabled: boolean): void {
        this._ensureAlive();
        if (this._effectsState.setEnvironmentEnabled('atmosphere', enabled)) this._gpuRefs.frameRenderer?.invalidateHistory('scene');
        this._physicalAtmosphere?.configure(this._effectsState.current);
        if(enabled)this._physicalAtmosphere?.retry();
    }

    /**
     * 启用/禁用极地冰盖（Polar Cap）渲染。
     * 关闭后 ±85.05°→±90° 区域不渲染冰盖纹理，恢复为深色空白（或 fallback 瓦片拉伸）。
     *
     * @param enabled - 是否启用
     *
     * @stability experimental
     *
     * @example
     * globe.setPolarCapsEnabled(false); // 关闭冰盖
     * globe.setPolarCapsEnabled(true);  // 重新开启
     */
    public setPolarCapsEnabled(enabled: boolean): void {
        this._ensureAlive();
        if (this._polarCapsEnabled !== enabled) {
            this._gpuRefs.sceneVersion++; this._gpuRefs.frameRenderer?.invalidateHistory('scene');
        }
        this._polarCapsEnabled = enabled;

        // 如果首次启用且资源尚未创建，补充创建
        if (enabled && !this._polarCapState.northReady && this._gpuRefs.device) {
            createPolarCapResources(this._gpuRefs.device, this._gpuRefs, this._polarCapState);
            this._loadPolarCapTextures();
        }
    }

    /**
     * Enable or disable the deterministic ENU building sample used by effects scenes.
     * @param enabled Whether to render sample buildings with real depth.
     * @returns No value.
     * @stability experimental
     * @example globe.setDemoScene(true);
     */
    public setDemoScene(enabled: boolean): void {
        this._ensureAlive();
        if (typeof enabled !== 'boolean') throw new CoreError(CoreErrorCode.INVALID_EFFECTS_CONFIG,
            'Demo scene enabled state must be boolean.', { enabled });
        if (this._demoScene.enabled === enabled) return;
        this._demoScene.enabled = enabled;
        this._gpuRefs.sceneVersion++;
        this._gpuRefs.frameRenderer?.invalidateHistory('scene');
    }

    /**
     * Apply a validated partial effects target without rebuilding the engine.
     * @param update Recursive effects patch; arrays replace complete layer lists.
     * @returns No value.
     * @stability experimental
     * @example globe.setEffects({ clouds: { coverage: 0.6 } });
     */
    public setEffects(update: GlobeEffectsUpdate): void {
        this._ensureAlive();
        if (this._effectsState.update(update)) {
            this._gpuRefs.frameRenderer?.invalidateHistory('scene');
            this._physicalAtmosphere?.configure(this._effectsState.current);
            const effects = this._effectsState.current;
            this._moonTexture?.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.moon);
            this._starCatalog?.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.stars);
        }
    }

    /** Return a deeply independent effects target snapshot.
     * @returns Complete normalized effects configuration.
     * @stability experimental
     * @example const effects = globe.getEffects();
     */
    public getEffects(): GlobeEffectsOptions { this._ensureAlive(); return this._effectsState.snapshot(); }

    /**
     * 启动自定义极区纹理加载，供首次初始化及延迟启用共享。
     * 完整上传后才替换程序纹理，失败保留已可用的绘制资源。
     * @returns 无返回值；异步加载故障由原有诊断入口报告
     * @example this._loadPolarCapTextures();
     */
    private _loadPolarCapTextures(): void {
        const device = this._gpuRefs.device;
        if (!device || this._destroyed) return;
        if (this._northPolarTextureUrl) {
            loadPolarCapTextureFromUrl(this._northPolarTextureUrl, true,
                device, this._gpuRefs, this._polarCapState, () => this._destroyed)
                .catch((err) => devError('[Globe3D] North polar texture load failed:', err));
        }
        if (this._southPolarTextureUrl) {
            loadPolarCapTextureFromUrl(this._southPolarTextureUrl, false,
                device, this._gpuRefs, this._polarCapState, () => this._destroyed)
                .catch((err) => devError('[Globe3D] South polar texture load failed:', err));
        }
    }

    /**
     * 启用/禁用阴影。
     *
     * @param enabled - 是否启用
     *
     * @example
     * globe.setShadowsEnabled(true);
     */
    public setShadowsEnabled(enabled: boolean): void {
        this._ensureAlive();
        if (typeof enabled !== 'boolean') throw new CoreError(CoreErrorCode.INVALID_EFFECTS_CONFIG,
            'Shadows enabled state must be boolean.', { enabled });
        if (this._effectsState.update({ shadows: { enabled } })) this._gpuRefs.frameRenderer?.invalidateHistory('scene');
    }

    /**
     * 启用/禁用天空盒渲染。
     *
     * @param enabled - 是否启用
     *
     * @example
     * globe.setSkyboxEnabled(false);
     */
    public setSkyboxEnabled(enabled: boolean): void {
        this._ensureAlive();
        if (this._effectsState.setEnvironmentEnabled('sky', enabled)) this._gpuRefs.frameRenderer?.invalidateHistory('scene');
        const effects = this._effectsState.current;
        this._moonTexture?.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.moon);
        this._starCatalog?.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.stars);
        if (enabled) { this._moonTexture?.retry(); this._starCatalog?.retry(); }
    }

    /**
     * 启用/禁用雾效。
     *
     * @param enabled - 是否启用
     *
     * @example
     * globe.setFogEnabled(false);
     */
    public setFogEnabled(enabled: boolean): void {
        this._ensureAlive();
        if (this._effectsState.update({ fog: { enabled } })) {
            this._gpuRefs.frameRenderer?.invalidateHistory('scene');
            this._physicalAtmosphere?.configure(this._effectsState.current);
        }
    }

    /**
     * 设置仿真日期时间（影响太阳位置和阴影方向）。
     *
     * @param date - 目标时间
     * @stability experimental
     *
     * @example
     * globe.setDateTime(new Date('2025-06-21T12:00:00Z'));
     */
    public setDateTime(date: Date): void {
        this._ensureAlive();
        if (this._clock.setTime(readSimulationDate(date))) this._gpuRefs.frameRenderer?.invalidateHistory('time-jump');
    }

    /**
     * 获取当前仿真日期时间。
     *
     * @returns 仿真时间
     * @stability experimental
     *
     * @example
     * const dt = globe.getDateTime();
     */
    public getDateTime(): Date {
        this._ensureAlive();
        return new Date(this._clock.timeMs);
    }

    /**
     * 设置时钟倍速（加速/减速仿真时间流逝）。
     *
     * @param multiplier - 倍速值（>= 0），1.0 = 实时
     * @stability experimental
     *
     * @example
     * globe.setClockMultiplier(60); // 1分钟=1秒
     */
    public setClockMultiplier(multiplier: number): void {
        this._ensureAlive();
        this._clock.setMultiplier(multiplier);
    }

    /**
     * Read the actual simulation rate; zero means paused.
     * @returns Nonnegative clock multiplier.
     * @stability experimental
     * @example globe.getClockMultiplier();
     */
    public getClockMultiplier(): number {
        this._ensureAlive();
        return this._clock.multiplier;
    }

    // ════════════════════════════════════════════════════════════
    // 坐标转换 API
    // ════════════════════════════════════════════════════════════

    /**
     * 地理坐标 → 屏幕像素坐标。
     * 如果点不在视口内（被地球遮挡或裁剪），返回 null。
     *
     * @param lon - 经度（度）
     * @param lat - 纬度（度）
     * @param alt - 海拔（米），默认 0
     * @returns [screenX, screenY] CSS 像素坐标，或 null
     * @stability experimental
     *
     * @example
     * const px = globe.cartographicToScreen(116.39, 39.91);
     * if (px) { tooltip.style.left = px[0] + 'px'; tooltip.style.top = px[1] + 'px'; }
     */
    public cartographicToScreen(lon: number, lat: number, alt?: number): [number, number] | null {
        this._ensureAlive();

        // 与反投影共用最后一次成功提交的相机快照，保持帧内可见性和像素位置一致。
        const frame = this._lastGlobeCam;
        return frame ? globeToScreen(lon, lat, alt === undefined ? 0 : alt, frame) : null;
    }

    /**
     * 屏幕像素坐标 → 地理坐标。
     * 通过 ray-ellipsoid intersection 求交。
     *
     * @param x - 屏幕 X（CSS 像素）
     * @param y - 屏幕 Y（CSS 像素）
     * @returns [lng, lat, alt] 度/米，或 null（射线不与地球相交）
     *
     * @example
     * const geo = globe.screenToCartographic(400, 300);
     * if (geo) { console.log(`${geo[0]}°, ${geo[1]}°`); }
     */
    public screenToCartographic(x: number, y: number): [number, number, number] | null {
        this._ensureAlive();

        const globeCam = this._lastGlobeCam;
        if (!globeCam) { return null; }

        // 使用最后绘制帧，不能把新相机姿态与旧帧裁剪面混合。
        const hit = screenToGlobe(
            x, y,
            globeCam.inverseVP_ECEF,
            globeCam.viewportWidth,
            globeCam.viewportHeight,
        );

        if (!hit) { return null; }

        // screenToGlobe 返回地表交点，alt=0
        return [hit[0], hit[1], 0];
    }

    // ════════════════════════════════════════════════════════════
    // 同步球面拾取（中键 Pivot Orbit 用）
    // ════════════════════════════════════════════════════════════

    /**
     * 同步球面拾取——返回 ECEF 坐标的**预分配缓冲引用**。
     * 调用方必须在同一同步回调中消费值（下次调用会覆盖 `_pickECEFBuf`）。
     *
     * 流程：`screenToGlobe` 射线-椭球求交 → [lng°, lat°] → `geodeticToECEF` → ECEF [x,y,z]。
     *
     * @param screenX - 屏幕 X（CSS 像素）
     * @param screenY - 屏幕 Y（CSS 像素）
     * @returns `Float64Array(3)` 引用（ECEF 米），或 `null`（未命中球面 / 首帧无 GlobeCamera）
     *
     * @stability internal
     */
    private _pickGlobeSync(screenX: number, screenY: number): Float64Array | null {
        // 首帧尚未渲染时无 GlobeCamera，无法计算射线
        if (!this._lastGlobeCam) { return null; }

        const gc = this._lastGlobeCam;

        // 射线-椭球求交（返回 [lng°, lat°] 或 null）
        const hit = screenToGlobe(
            screenX, screenY,
            gc.inverseVP_ECEF,
            gc.viewportWidth, gc.viewportHeight,
        );
        if (!hit) { return null; }

        // 经纬度 → ECEF（地表交点，alt=0）
        const lonRad = hit[0] * DEG2RAD;
        const latRad = hit[1] * DEG2RAD;
        geodeticToECEF(this._pickECEFBuf as unknown as Vec3d, lonRad, latRad, 0);

        return this._pickECEFBuf;
    }

    // ════════════════════════════════════════════════════════════
    // GPU Picking（深度读回 + 射线求交）
    // ════════════════════════════════════════════════════════════

    /**
     * 异步拾取最后绘制帧的真实几何位置，返回经纬度与高程。
     * 使用像素中心的反向深度，包括地球网格的实际曲面逼近误差。
     * 同步球面交互仍使用 screenToCartographic，不等待 GPU。
     * @param screenX - CSS 像素 X
     * @param screenY - CSS 像素 Y
     * @returns [经度, 纬度, 米制高程]，背景或越界返回 null；读取失败抛结构化错误
     * @example const hit = await globe.pickGlobe(400, 300);
     * @stability experimental
     */
    public async pickGlobe(screenX: number, screenY: number): Promise<[number, number, number] | null> {
        this._ensureAlive();
        const frame = this._lastGlobeCam;
        const texture = this._gpuRefs.depthTexture;
        if (!frame || !texture) return null;
        // 异步任务只复制小型 CPU 快照，不能持有会在后续帧复用的矩阵。
        const inverseVP = new Float64Array(frame.inverseVP_RTE);
        const origin = new Float64Array(frame.cameraECEF);
        const width = texture.width, height = texture.height;
        // Resize/DPR 变化后、下一帧绘制前仍按源附件和其帧的 CSS 尺寸定位。
        const px = Math.floor(screenX * width / frame.viewportWidth);
        const py = Math.floor(screenY * height / frame.viewportHeight);
        const depth = await this._readDepthAtPixel(screenX, screenY);
        if (depth === null) return null;

        // 反投影来自同一 GPU 帧与像素中心；全部 ECEF 运算保持 Float64 精度。
        const position = vec3d.create(2 * (px + 0.5) / width - 1, 1 - 2 * (py + 0.5) / height, depth);
        vec3d.transformMat4(position, position, inverseVP);
        vec3d.add(position, position, origin);
        if (!position.every(Number.isFinite)) {
            throw new CoreError(CoreErrorCode.READBACK_FAILED, 'Depth unprojection produced an invalid position.');
        }
        ecefToGeodetic(position as Vec3d, position[0], position[1], position[2]);
        return [position[0] * RAD2DEG, position[1] * RAD2DEG, position[2]];
    }

    /**
     * 经 L1 读取当前帧深度；只把严格的清屏零值判定为背景。
     * @param x - CSS 像素 X
     * @param y - CSS 像素 Y
     * @returns 有效深度或 null；失败与销毁取消以结构化错误拒绝
     * @example const depth = await this._readDepthAtPixel(400, 300);
     * @stability internal
     */
    private async _readDepthAtPixel(x: number, y: number): Promise<number | null> {
        const { resources, depthHandle } = this._gpuRefs;
        const frame = this._lastGlobeCam;
        if (!resources || !depthHandle || !frame || !Number.isFinite(x) || !Number.isFinite(y)) return null;
        const px = Math.floor(x * depthHandle.width / frame.viewportWidth);
        const py = Math.floor(y * depthHandle.height / frame.viewportHeight);
        if (px < 0 || py < 0 || px >= depthHandle.width || py >= depthHandle.height) return null;
        const bytes = await resources.uploader.readbackTexture(depthHandle, px, py, 1, 1, resources.readbackAbort.signal);
        const depth = new Float32Array(bytes)[0];
        if (!Number.isFinite(depth) || depth < 0 || depth > 1) {
            throw new CoreError(CoreErrorCode.READBACK_FAILED, 'GPU depth is outside the reversed depth range.', { depth });
        }
        return hasGeometryDepth(depth) ? depth : null;
    }

    // ════════════════════════════════════════════════════════════
    // Morph API（2D↔3D 视图过渡）
    // ════════════════════════════════════════════════════════════

    /**
     * 从当前视图过渡到 2D 模式。
     *
     * @param options - { duration? }（毫秒）
     *
     * @example
     * globe.morphTo2D({ duration: 2000 });
     */
    public morphTo2D(options?: { duration?: number }): void {
        this._ensureAlive();
        throwUnsupportedGlobeFeature('Globe3D.morphTo2D', '2d-3d-morph');
    }

    /**
     * 从当前视图过渡到 2.5D 模式。
     *
     * @param options - { duration? }（毫秒）
     *
     * @example
     * globe.morphTo25D({ duration: 1500 });
     */
    public morphTo25D(options?: { duration?: number }): void {
        this._ensureAlive();
        throwUnsupportedGlobeFeature('Globe3D.morphTo25D', '25d-3d-morph');
    }

    /**
     * 从当前视图过渡到 3D 球体模式。
     *
     * @param options - { duration? }（毫秒）
     *
     * @example
     * globe.morphTo3D({ duration: 1000 });
     */
    public morphTo3D(options?: { duration?: number }): void {
        this._ensureAlive();
        runMorph(this._morphState, '3d', options?.duration ?? MORPH_DEFAULT_DURATION_MS, (t, p) => this._emit(t, p), () => this._destroyed);
    }

    // ════════════════════════════════════════════════════════════
    // 事件 API
    // ════════════════════════════════════════════════════════════

    /**
     * 将当前 GPU 代次的瓦片通知转为预设事件。只传坐标与元数据，禁止把纹理所有权交给监听器。
     * @returns 内部监听器随实例总线销毁。
     * @example this._bindImageryEvents()
     */
    private _bindImageryEvents(): void {
        const state = this._tileState;
        state.bus = this._deviceBus;
        this._deviceBus.on('tile:loaded', event => {
            if (this._destroyed || event.sourceId !== (state.layerId ?? '')) return;
            this._emit('imageryTile:loaded', {
                ...event.coord, layerId: state.layerId ?? null, generation: state.requestGeneration,
            });
        });
        this._deviceBus.on('tile:error', event => {
            if (this._destroyed || event.sourceId !== (state.layerId ?? '')) return;
            const error = event.error instanceof CoreError ? event.error : new CoreError(
                CoreErrorCode.TILE_LOAD_FAILED, 'Globe imagery tile could not be loaded.', event.coord, event.error,
            );
            this._emit('imageryTile:error', {
                ...event.coord, layerId: state.layerId ?? null, generation: state.requestGeneration, error,
            });
        });
    }

    /**
     * 注册事件监听器。
     *
     * @param type - 事件类型（'click' | 'move' | 'remove' | 'load' 等）
     * @param callback - 回调函数
     *
     * @returns 无返回值，使用同一回调调用 off 解除监听。
     * @stability experimental
     * @example globe.on('imageryTile:loaded', event => console.log(event.layerId, event.z));
     */
    public on<T extends string>(type: T, callback: (e: GlobeEventPayload<T>) => void): void {
        this._ensureAlive();

        if (!this._listeners.has(type)) {
            this._listeners.set(type, new Set());
        }

        // 事件名是注册和发布时的同一索引，只有存入异构集合时才擦除具体载荷类型。
        this._listeners.get(type)!.add(callback as (e: unknown) => void);
    }

    /**
     * 移除事件监听器。
     *
     * @param type - 事件类型
     * @param callback - 之前注册的回调函数引用
     *
     * @returns 无返回值。重复解除监听不会抛错。
     * @stability experimental
     * @example globe.off('imageryTile:loaded', handler);
     */
    public off<T extends string>(type: T, callback: (e: GlobeEventPayload<T>) => void): void {
        const set = this._listeners.get(type);
        if (set) {
            set.delete(callback as (e: unknown) => void);
            // 空集合清除
            if (set.size === 0) { this._listeners.delete(type); }
        }
    }

    // ════════════════════════════════════════════════════════════
    // Private — 容器和 Canvas
    // ════════════════════════════════════════════════════════════

    /**
     * 解析容器参数为 HTMLElement。
     * 支持 CSS 选择器字符串或直接传入 HTMLElement。
     *
     * @param container - CSS 选择器或 HTMLElement
     * @returns 解析后的容器元素
     * @throws {GeoForgeError} 选择器未匹配或传入无效元素时抛出
     *
     * @example
     * const el = this._resolveContainer('#globe');
     */
    private _resolveContainer(container: string | HTMLElement): HTMLElement {
        if (typeof container === 'string') {
            // CSS 选择器查询
            const el = document.querySelector(container);
            if (!el || !(el instanceof HTMLElement)) {
                throw new GeoForgeError(
                    GeoForgeErrorCode.CONFIG_INVALID_CONTAINER,
                    `Container selector "${container}" did not match any HTMLElement`,
                    { selector: container },
                );
            }
            return el;
        }

        // 直接传入的元素需要验证
        if (!(container instanceof HTMLElement)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_CONTAINER,
                'container must be an HTMLElement or a CSS selector string',
            );
        }

        return container;
    }

    /**
     * 计算并设置 Canvas 的物理像素尺寸，返回 Viewport 描述。
     *
     * @param maxPR - 最大 devicePixelRatio
     * @returns 视口描述
     *
     * @example
     * const vp = this._resizeCanvas(2.0);
     */
    private _resizeCanvas(maxPR: number): Viewport {
        // 容器的 CSS 逻辑尺寸
        const w = Math.max(this._container.clientWidth, MIN_CANVAS_DIM);
        const h = Math.max(this._container.clientHeight, MIN_CANVAS_DIM);

        // 设备像素比（钳制到上限）
        const dpr = Math.min(window.devicePixelRatio || 1, maxPR) * this._performanceControl.renderScale;

        // 物理像素尺寸
        const pw = Math.max(1, Math.round(w * dpr));
        const ph = Math.max(1, Math.round(h * dpr));

        // 尺寸未变时复用上一帧 Viewport 对象，避免每帧分配
        if (this._canvas.width === pw && this._canvas.height === ph && this._viewport?.width === w &&
            this._viewport.height === h && this._viewport.pixelRatio === dpr) {
            return this._viewport;
        }

        // 设置 Canvas 物理尺寸（触发 WebGPU surface texture 重新分配）
        this._canvas.width = pw;
        this._canvas.height = ph;

        return {
            width: w,
            height: h,
            physicalWidth: pw,
            physicalHeight: ph,
            pixelRatio: dpr,
        };
    }

    // ════════════════════════════════════════════════════════════
    // Private — WebGPU 初始化
    // ════════════════════════════════════════════════════════════

    /**
     * 异步引导 WebGPU：请求适配器/设备 → 创建资源 → 创建管线 → 启动帧循环。
     *
     * @param signal Device-generation cancellation; checked before publishing asynchronous results.
     * @example
     * await this._bootstrapAsync(signal);
     */
    private async _bootstrapAsync(signal: AbortSignal): Promise<void> {
        signal.throwIfAborted();
        // ── 检查 WebGPU 可用性 ──
        if (typeof navigator === 'undefined' || !navigator.gpu) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_CONTAINER,
                'WebGPU is not supported in this browser',
            );
        }

        // ── 请求 GPU 适配器 ──
        const adapter = await requestGpuAdapterWithFallback(navigator.gpu);
        signal.throwIfAborted();
        if (!adapter) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_CONTAINER,
                'Failed to obtain a WebGPU adapter',
            );
        }

        // ── 请求 GPU 设备 ──
        const device = await adapter.requestDevice({
            requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
        });
        if (signal.aborted) { device.destroy(); signal.throwIfAborted(); }
        this._gpuRefs.device = device;

        // Ownership, rather than the browser's reason string, distinguishes removal from external loss.
        device.addEventListener('uncapturederror', event => {
            if (!signal.aborted) this._emit('error', new CoreError(CoreErrorCode.SUBMISSION_FAILED,
                event.error.message, { generation: this._deviceRecovery.status.generation }));
        });
        void device.lost.then(info => {
            if (signal.aborted || this._destroyed || this._gpuRefs.device !== device) return;
            this._deviceRecovery.lost(info.message || `GPU device lost (${info.reason}).`);
        });

        // ── 配置 Canvas 上下文 ──
        const ctx = this._canvas.getContext('webgpu');
        if (!ctx) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_CONTAINER,
                'Failed to get WebGPU canvas context',
            );
        }
        this._gpuRefs.gpuContext = ctx;

        // 获取推荐的纹理格式
        this._gpuRefs.surfaceFormat = navigator.gpu.getPreferredCanvasFormat();

        ctx.configure({
            device,
            format: this._gpuRefs.surfaceFormat,
            alphaMode: 'opaque',
        });

        // ── 创建 GPU 资源 ──
        createGlobeGPUResources(device, this._gpuRefs);

        // L2 owns the persistent attachments and encodes the same graph for each frame.
        const pipelineCache = this._gpuRefs.pipelineCache!;
        const frameRenderer = new GlobeFrameRenderer(device, this._gpuRefs.resources!, pipelineCache,
            this._canvas, this._gpuRefs.surfaceFormat, this._gpuRefs.cameraBindGroup!, {
                shadow: encoder => {
                    const effects = this._effectsState.current;
                    if (!effects.enabled || !effects.shadows.enabled || !effects.shadows.objects || !this._demoScene.enabled) return;
                    this._gpuRefs.shadowMap!.encodeCascades(encoder, {
                        cascadeVPs: this._csmLightVP,
                        casters: this._shadowCasters,
                        camera: this._frameCameraState!,
                    });
                },
                geometry: pass => {
                    const camera = this._frameGlobeCam!;
                    // 局部效果场景自带解析地表，避免同时绘制第二个重叠地表。
                    if (this._demoScene.enabled) {
                        this._frameTilesRendered = 0;
                    } else {
                        const result = renderGlobeTiles(device, pass, camera, this._frameGlobeTiles,
                            this._gpuRefs, this._tileState, this._imageryScheme, this._imageryOpacity, this._isDestroyed);
                        this._frameTilesRendered = result.tilesRendered;
                    }
                    if (this._polarCapsEnabled) renderPolarCaps(pass, camera, this._gpuRefs, this._polarCapState);
                    renderGlobeDemo(pass, camera, this._gpuRefs, this._demoScene);
                },
                overlay: pass => {
                    if (this._frameGlobeCam) this._entityPoints.encode(pass, this._frameGlobeCam);
                },
                sky: pass => {
                    const effects = this._effectsState.current;
                    if (effects.enabled && effects.sky.enabled) {
                        renderSkyDome(device, pass, this._frameGlobeCam!, this._gpuRefs,
                            this._celestial, effects.sky.sun, this._moonTexture?.view ?? null,false,
                            this._frameGlobeCam!.inverseVP_RTE);
                        const target = this._gpuRefs.frameRenderer!.targets!.hdr;
                        this._starCatalog?.renderer?.render(pass, this._frameGlobeCam!.renderVPMatrix, this._celestial, target.width, target.height);
                    }
                },
            });
        this._gpuRefs.frameRenderer = frameRenderer;
        const pipelines = await frameRenderer.warmup();
        signal.throwIfAborted();
        this._gpuRefs.globePipeline = pipelines.gbuffer;
        this._gpuRefs.skyPipeline = pipelines.sky;
        this._gpuRefs.skyTextureLayout = pipelines.sky.getBindGroupLayout(3);
        this._gpuRefs.skyTextureSampler = device.createSampler({ label: 'Globe3D:moon-sampler',
            minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' });
        this._gpuRefs.atmoPipeline = pipelines.atmosphere;
        // 主帧图预热后并发编译附加管线，首帧之前完成。中止的设备代不得发布旧管线。
        const [shadowPipeline] = await Promise.all([
            createGlobeShadowPipeline(device, this._gpuRefs),
            this._entityPoints.prepare(device, {
                ...this._gpuRefs.resources!, shaderAssembler: this._gpuRefs.shaderAssembler!, pipelineCache,
            }, this._gpuRefs.surfaceFormat, signal),
        ]);
        signal.throwIfAborted();
        this._gpuRefs.shadowPipeline = shadowPipeline;
        this._gpuRefs.shadowBindGroup = device.createBindGroup({
            layout: this._gpuRefs.shadowPipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: this._gpuRefs.shadowUniformHandle!.buffer } }],
            label: 'Globe3D:csmCasterBG',
        });

        const resources = this._gpuRefs.resources!;
        ensureGlobeDemoResources(this._gpuRefs, this._demoScene);
        const assembler = this._gpuRefs.shaderAssembler!;
        this._stopExtensionErrors();
        this._extensionLifecycle = createExtensionLifecycle(this._extensions);
        this._stopExtensionErrors = this._extensionLifecycle.onError(this._onExtensionError);
        const cloudAssetBase = `${import.meta.env.BASE_URL}3d-effects/clouds/`;
        const cloudAssets = {
            localWeather: new URL(`${cloudAssetBase}local_weather.png`, window.location.href).href,
            shape: new URL(`${cloudAssetBase}shape.bin`, window.location.href).href,
            shapeDetail: new URL(`${cloudAssetBase}shape_detail.bin`, window.location.href).href,
            turbulence: new URL(`${cloudAssetBase}turbulence.png`, window.location.href).href,
            orbitalWeather: new URL(`${cloudAssetBase}orbital_clouds.webp`, window.location.href).href,
        } as const;
        // Built-in clouds use the same EP5 lifecycle as user passes, so recovery rebuilds
        // their generation-scoped pipeline without duplicating the registry entry.
        if (!this._extensions.has('postProcess', 'globe-clouds')) {
            this._extensions.registerPostProcess('globe-clouds', () => createGlobeCloudPass(() => this._effectsState.current, cloudAssets), {
                version: '1.0.0', description: 'Reference-asset volumetric Globe clouds',
            });
        }
        if (!this._extensions.has('postProcess', 'globe-optics')) {
            this._extensions.registerPostProcess('globe-optics', () => createGlobeOpticsPass(() => this._effectsState.current), {
                version: '1.0.0', description: 'Linear HDR bloom and lens optics',
            });
        }
        if (!this._extensions.has('postProcess', 'globe-taa')) {
            this._extensions.registerPostProcess('globe-taa', () => createGlobeTAAPass(), {
                version: '1.0.0', description: 'Velocity-reprojected temporal antialiasing',
            });
        }
        if (!this._extensions.has('postProcess', 'globe-contact-shadow')) {
            this._extensions.registerPostProcess('globe-contact-shadow', () => createGlobeContactShadowPass(), {
                version: '1.0.0', description: 'Depth-based contact shadow for the deterministic effects scene',
            });
        }
        if (!this._extensions.has('postProcess', 'globe-csm')) {
            this._extensions.registerPostProcess('globe-csm', () => createGlobeCSMPass(() => ({
                shadowMapView: () => this._gpuRefs.shadowMap?.view() ?? null,
                lightVP: this._csmLightVP,
                splits: this._csmCascades.splits,
            })), { version: '1.0.0', description: 'Cascaded object shadows for the deterministic Globe scene' });
        }
        const postprocessing = new PostProcessChain(this._extensions, this._extensionLifecycle,
            { device: this._gpuRefs.frameRenderer!.renderStats.instrumentDevice(device), format: 'rgba16float', depthFormat: 'depth32float' },
            () => createRenderResourceScope(device, resources.memoryTracker, assembler, pipelineCache), this._postProcessTargets);
        if (signal.aborted) { postprocessing.destroy(); signal.throwIfAborted(); }
        this._postprocessing = postprocessing;
        this._moonTexture = new GlobeMoonTexture(device,
            () => createRenderResourceScope(device, resources.memoryTracker, assembler, pipelineCache),
            new URL(`${import.meta.env.BASE_URL}3d-effects/moon-color.webp`, window.location.href).href,
            () => { this._gpuRefs.sceneVersion++; }, error => this._emit('error', error));
        const effects = this._effectsState.current;
        this._moonTexture.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.moon);
        this._starCatalog = new GlobeStarCatalog(device,
            () => createRenderResourceScope(device, resources.memoryTracker, assembler, pipelineCache),
            new URL(`${import.meta.env.BASE_URL}3d-effects/stars.bin`, window.location.href).href,
            this._gpuRefs.skyUniformHandle!, () => { this._gpuRefs.sceneVersion++; }, error => this._emit('error', error));
        this._starCatalog.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.stars);
        this._physicalAtmosphere=new GlobeAtmosphere(device,
            ()=>createRenderResourceScope(device,resources.memoryTracker,assembler,pipelineCache),
            ()=>{this._gpuRefs.sceneVersion++;},error=>this._emit('error',error));
        this._physicalAtmosphere.configure(effects);

        // ── 创建极地冰盖 GPU 资源（程序化 Natural Earth 纹理）──
        if (this._polarCapsEnabled) {
            createPolarCapResources(device, this._gpuRefs, this._polarCapState);

            this._loadPolarCapTextures();
        }

        signal.throwIfAborted();
    }

    // ════════════════════════════════════════════════════════════
    // Private — 帧循环
    // ════════════════════════════════════════════════════════════

    /**
     * 启动 requestAnimationFrame 帧循环。
     *
     * @example
     * this._startFrameLoop();
     */
    private _startFrameLoop(): void {
        this._lastFrameTime = performance.now();

        const loop = (now: number) => {
            if (this._destroyed || !this._deviceRecovery.isReady) { return; }

            // 请求下一帧（确保即使当前帧出错也能继续）
            this._rafId = requestAnimationFrame(loop);

            try {
                // A RAF batch timestamp may precede initialization's performance.now().
                // Such a first frame has zero elapsed time and must not rewind the baseline or pause the clock.
                const dt = Math.max(0, Math.min((now - this._lastFrameTime) / 1000, 0.1));
                this._lastFrameTime = Math.max(now, this._lastFrameTime);

                // 推进仿真时钟
                try { this._clock.advance(dt); }
                catch (error) {
                    // A finite but extreme rate can overflow Date's range. Pause once and keep the last valid scene.
                    this._clock.setMultiplier(0);
                    this._gpuRefs.frameRenderer?.invalidateHistory('time-jump');
                    this._emit('error', error instanceof Error ? error : new CoreError(CoreErrorCode.INVALID_SIMULATION_TIME,
                        'Simulation time advancement failed.'));
                }

                // 渲染一帧
                this._renderFrame(dt);
            } catch (err) {
                devError('[Globe3D] frame error:', err);
            }
        };

        this._rafId = requestAnimationFrame(loop);
    }

    /**
     * 渲染单帧：更新相机 → 计算可见瓦片 → 提交 GPU 命令。
     *
     * @param dt - 帧间隔（秒）
     *
     * @example
     * this._renderFrame(0.016); // ~60fps
     */
    private _renderFrame(dt: number): void {
        const device = this._gpuRefs.device;
        const ctx = this._gpuRefs.gpuContext;

        // GPU 未初始化则跳过
        const frameRenderer = this._gpuRefs.frameRenderer;
        if (!device || !ctx || !frameRenderer) { return; }
        if (this._container.clientWidth === 0 || this._container.clientHeight === 0) {
            frameRenderer.invalidateHistory('hidden'); this._lastGlobeCam = null; return;
        }

        const frameStart = performance.now();

        if (frameRenderer.renderStats.readPerformanceSample(this._performanceSample))
            this._performanceControl.evaluate(this._performanceSample);

        // ── 每帧刷新 Canvas 尺寸（容器可能因布局变化而改变大小） ──
        // 同时更新 viewport，保证投影矩阵 aspect 与实际渲染目标一致
        this._viewport = this._resizeCanvas(this._maxPixelRatio);

        // ── 更新相机 ──
        const camState = this._camera3D.update(dt, this._viewport);
        // Camera3D owns the canonical snapshot. Publish it after update so UI and integrations
        // observe the actual ECEF pose, including changes made through preset APIs.
        this._emit('move', camState);

        // TAA jitter is enabled only after its history-owning pass is ready; the frame
        // context and tile scheduler continue to receive the canonical unjittered matrices.
        const effectsTarget = this._effectsState.current;
        const jitterEnabled = effectsTarget.enabled && effectsTarget.postprocessing.taa &&
            (this._postprocessing?.isReadyAndEnabled('globe-taa') ?? false);
        computeGlobeTAAJitter(this._projectionJitter, this._frameCount,
            this._viewport.physicalWidth, this._viewport.physicalHeight, jitterEnabled);

        // ── 计算 Globe 相机（自定义投影） ──
        const cameraSlot = this._lastGlobeCam === this._globeCameraSlots[0] ? this._globeCameraSlots[1] : this._globeCameraSlots[0];
        const globeCam = computeGlobeCamera(this._camera3D, camState, this._viewport, cameraSlot, this._projectionJitter);

        // Acquire before mutating targets or encoding geometry. A lost surface keeps the last submitted pick frame.
        // WebGPU returns the same current texture again when the graph resolves its screen output below.
        try { ctx.getCurrentTexture(); } catch { frameRenderer.invalidateHistory('failure'); return; }

        // A replacement is published only when all G-buffer/HDR resources are prepared.
        this._postprocessing?.setEnabled('globe-clouds', effectsTarget.enabled && effectsTarget.clouds.enabled);
        this._postprocessing?.setEnabled('globe-csm', effectsTarget.enabled && effectsTarget.shadows.enabled && effectsTarget.shadows.objects && this._demoScene.enabled);
        this._postprocessing?.setEnabled('globe-contact-shadow', effectsTarget.enabled && effectsTarget.shadows.enabled && effectsTarget.shadows.contact && this._demoScene.enabled);
        this._postprocessing?.setEnabled('globe-taa', effectsTarget.enabled && effectsTarget.postprocessing.taa);
        this._postprocessing?.setEnabled('globe-optics', effectsTarget.enabled && (
            effectsTarget.postprocessing.bloom.enabled || effectsTarget.postprocessing.lensFlare.enabled ||
            effectsTarget.postprocessing.exposureEV !== 0 || effectsTarget.postprocessing.toneMapping !== 'none' ||
            effectsTarget.postprocessing.colorGrading.enabled || effectsTarget.postprocessing.dithering ||
            effectsTarget.postprocessing.filter.mode !== 'none' || effectsTarget.debug.view !== 'none'));
        const postProcesses = this._postprocessing?.prepare(this._viewport.physicalWidth, this._viewport.physicalHeight);
        this._physicalAtmosphere?.configure(this._effectsState.current);
        // The atmosphere toggle controls graph topology as well as shader parameters. Keeping
        // the physical pass in the graph while disabled still replaces the lit G-buffer with
        // solar-radiance output, which makes the local demo look uniformly gray.
        const physicalAtmosphere = effectsTarget.enabled && effectsTarget.atmosphere.enabled
            ? this._physicalAtmosphere?.renderer ?? null
            : null;
        if (frameRenderer.prepare(camState, this._viewport, postProcesses, physicalAtmosphere)) this._lastGlobeCam = null;
        const targets = frameRenderer.targets!;
        this._gpuRefs.depthHandle = targets.depth;
        this._gpuRefs.depthTexture = targets.depth.texture;
        this._gpuRefs.depthW = targets.depth.width;
        this._gpuRefs.depthH = targets.depth.height;

        // 四叉树键没有可请求的空根。仅改变网格的起始层，后续 SSE 细分和相机净空仍与原生上限独立。
        const rootLevel = this._tileState.tileSource?.minZoom === 1 ? 1 : 0;
        const tiles = this._coverGlobeTiles(globeCam, this._imageryScheme, rootLevel);

        // ── 更新相机 uniforms ──
        updateGlobeCelestialState(this._celestial, this._clock.timeMs, globeCam.cameraECEF);
        const effects = this._effectsState.current;
        this._moonTexture?.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.moon);
        this._starCatalog?.setEnabled(effects.enabled && effects.sky.enabled && effects.sky.stars);
        const sceneVersion = this._gpuRefs.sceneVersion + this._effectsState.version + (this._postprocessing?.version ?? 0);
        if (!this._effectsFrameInput) this._effectsFrameInput = {
            deltaTimeSeconds: dt, simulationTimeMs: this._clock.timeMs, clockMultiplier: this._clock.multiplier,
            sceneVersion, projectionMatrix: globeCam.projectionMatrix, inverseVPMatrix: globeCam.inverseVP_RTE,
            nearPlane: globeCam.nearPlane, farPlane: globeCam.farPlane, jitter: this._projectionJitter, celestial: this._celestial,
        };
        const input = this._effectsFrameInput;
        input.deltaTimeSeconds = dt; input.simulationTimeMs = this._clock.timeMs; input.clockMultiplier = this._clock.multiplier;
        input.sceneVersion = sceneVersion; input.projectionMatrix = globeCam.projectionMatrix; input.inverseVPMatrix = globeCam.inverseVP_RTE;
        input.nearPlane = globeCam.nearPlane; input.farPlane = globeCam.farPlane;
        frameRenderer.prepareEffectsFrame(camState, this._viewport, this._frameCount, input);
        updateGlobeCameraUniforms(device, globeCam, this._gpuRefs, this._celestial.sunDirectionECEF, globeCam.renderVPMatrix);

        const objectShadows = effects.enabled && effects.shadows.enabled && effects.shadows.objects && this._demoScene.enabled;
        if (objectShadows) {
            const shadowDistance = Math.min(globeCam.farPlane, Math.max(globeCam.nearPlane * 1.01, GLOBE_CSM_SHADOW_DISTANCE));
            computeCSMCascades({ numCascades: GLOBE_CSM_CASCADE_COUNT, near: globeCam.nearPlane, far: globeCam.farPlane,
                shadowDistance, lambda: 0.65, resolution: GLOBE_CSM_RESOLUTION, depthPadding: 4_000 },
                globeCam.inverseVP_RTE, this._celestial.sunDirectionECEF, this._csmCascades);
            for (let i = 0; i < this._csmLightVP.length; i++) this._csmLightVP[i] = this._csmCascades.lightViewProj[i]!;
        }
        prepareGlobeDemoFrame(globeCam, this._gpuRefs, this._demoScene);

        this._frameGlobeCam = globeCam;
        this._frameCameraState = camState;
        this._frameGlobeTiles = tiles;
        this._frameTilesRendered = 0;
        const completion = frameRenderer.execute(camState, this._viewport, this._frameCount);
        this._statsTilesRendered = this._frameTilesRendered;
        void completion.then(() => {
            if (!this._destroyed && this._gpuRefs.frameRenderer === frameRenderer) {
                this._emit('render', { frameIndex: this._frameCount });
            }
        }, error => {
            if (this._destroyed || this._gpuRefs.frameRenderer !== frameRenderer) return;
            this._lastGlobeCam = null;
            this._emit('error', new CoreError(CoreErrorCode.INVALID_RENDER_GRAPH,
                'Globe frame submission failed.', undefined, error instanceof Error ? error : undefined));
        });
        // 只有已经提交的几何和相机才能对外查询，取不到 Surface 的帧保留旧快照。
        this._lastCamState = camState;
        this._lastGlobeCam = globeCam;

        // ── 两阶段淘汰：submit 之后才真销毁本帧推入的待销毁 mesh 缓冲 / 纹理 ──
        // 必须放在 submit 之后；放在 submit 之前会复现
        // "Buffer used in submit while destroyed" 错误，导致整帧被丢弃 → 黑屏。
        flushPendingDestroys(this._tileState, this._gpuRefs.resources);

        // ── 更新统计 ──
        this._statsFrameTimeMs = performance.now() - frameStart;
        this._frameCount++;
    }

    // 相机矩阵、天穹/瓦片/大气绘制、瓦片加载与 LRU 已迁至 globe-camera / globe-render / globe-tiles 模块。

    // ════════════════════════════════════════════════════════════
    // Private — 交互安装（处理器由 createGlobeMouseHandlers 生成）
    // ════════════════════════════════════════════════════════════

    /**
     * 安装所有鼠标/滚轮交互监听器。
     *
     * @example
     * this._installInteractions();
     */
    private _installInteractions(): void {
        // mousedown 在 Canvas 上监听
        this._canvas.addEventListener('mousedown', this._boundMouseDown);

        // mousemove/mouseup 在 window 上监听（拖拽可能溢出 Canvas）
        window.addEventListener('mousemove', this._boundMouseMove);
        window.addEventListener('mouseup', this._boundMouseUp);
        window.addEventListener('blur', this._onWindowBlurEndDrag);
        document.addEventListener('visibilitychange', this._onDocumentVisibilityEndDrag);

        // 滚轮缩放
        this._canvas.addEventListener('wheel', this._boundWheel, { passive: false });

        // 禁止右键菜单
        this._canvas.addEventListener('contextmenu', this._boundContextMenu);
    }

    // morph 逻辑见 globe-interaction.runMorph；此处无单独私有方法块。

    // ════════════════════════════════════════════════════════════
    // Private — 验证和安全
    // ════════════════════════════════════════════════════════════

    /**
     * 检查实例是否已被销毁，销毁后抛出错误。
     *
     * @throws {GeoForgeError} 实例已销毁时抛出 MAP_DESTROYED
     *
     * @example
     * this._ensureAlive();
     */
    private _ensureAlive(): void {
        if (this._destroyed) {
            throw new GeoForgeError(
                GeoForgeErrorCode.MAP_DESTROYED,
                'Globe3D instance has been destroyed. Cannot perform operations on a removed instance.',
            );
        }
    }

    /**
     * 验证数值为非负有限数。
     *
     * @param v - 待验证数值
     * @param label - 参数名称（用于错误消息）
     * @throws {GeoForgeError} 无效值时抛出 CONFIG_INVALID_VIEW
     *
     * @example
     * this._validatePositive(exaggeration, 'terrainExaggeration');
     */
    private _validatePositive(v: number, label: string): void {
        if (!Number.isFinite(v) || v < 0) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                `${label} must be a non-negative finite number, got: ${v}`,
                { value: v },
            );
        }
    }

    /**
     * 发射事件到所有注册的监听器。
     *
     * @param type - 事件类型
     * @param payload - 事件数据
     *
     * @example
     * this._emit('load', undefined);
     */
    private _emit<T extends string>(type: T, payload: GlobeEventPayload<T>): void {
        const set = this._listeners.get(type);
        if (!set || set.size === 0) { return; }

        // 遍历监听器并安全调用
        for (const cb of set) {
            try {
                cb(payload);
            } catch (err) {
                devError(`[Globe3D] Event handler error for "${type}":`, err);
            }
        }
    }

    /**
     * 销毁所有 GPU 资源。
     */
    private _destroyGPUResources(): void {
        // The Globe owns requestDevice; the reusable resource helper may receive a shared device.
        const device = this._gpuRefs.device;
        const context = this._gpuRefs.gpuContext;
        let failure: unknown;
        // Every owner must receive teardown even if another owner fails; keep the original failure visible.
        const release = (action: () => void): void => { try { action(); } catch (error) { failure ??= error; } };
        release(() => this._performanceControl.reset());
        release(() => { if (this._postprocessing && !this._destroyed) this._postProcessTargets = this._postprocessing.captureTargets(); });
        this._stopExtensionErrors();
        release(() => this._postprocessing?.destroy()); this._postprocessing = null;
        release(() => this._extensionLifecycle.destroyAll());
        release(() => this._moonTexture?.destroy()); this._moonTexture = null;
        release(() => this._starCatalog?.destroy()); this._starCatalog = null;
        release(() => this._physicalAtmosphere?.destroy()); this._physicalAtmosphere=null;
        release(() => this._entityPoints.releaseGPU());
        release(() => destroyGlobeDemo(this._gpuRefs, this._demoScene));
        release(() => destroyPolarCapResources(this._polarCapState, this._gpuRefs.resources));
        release(() => clearTileCache(this._tileState, this._gpuRefs.resources));
        release(() => clearMeshCache(this._tileState.meshCache, this._gpuRefs.resources));
        release(() => destroyGlobeGPUResources(this._gpuRefs));
        release(() => context?.unconfigure()); release(() => device?.destroy());
        if (failure !== undefined) throw new CoreError(CoreErrorCode.DEVICE_LOST,
            'GPU generation cleanup failed.', {}, failure instanceof Error ? failure : undefined);
    }
}
