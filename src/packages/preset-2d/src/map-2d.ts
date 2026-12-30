// ============================================================
// @gis-forge/preset-2d — Map2D（L6 最简 2D 地图入口）
// 原生 WebGPU 地图入口；深度附件由 L2 策略和 L1 资源服务管理。
// 零 npm 依赖；类型从 L0（@gis-forge/core）引用。
// ============================================================

import {
    GeoForgeError as CoreGeoForgeError,
    GeoForgeErrorCode as CoreErrors,
} from '../../core/src/infra/errors.ts';
import { clampLatitude } from '../../core/src/geo/mercator.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';
import { PlanarProjection } from '../../camera-2d/src/index.ts';
import type { BBox2D } from '../../core/src/math/bbox.ts';
import type { Feature } from '../../core/src/types/feature.ts';
import type { FilterExpression, StyleSpec } from '../../core/src/types/style-spec.ts';
import type { PickResult, CameraState } from '../../core/src/types/viewport.ts';
import { createGeoJSONSource, type GeoJSONSource, type LayerContext, type Layer } from '../../scene/src/index.ts';
import { createRenderResourceScope, type RenderResourceScope, createErrorRecovery, createRequestScheduler, createWorkerPool } from '../../runtime/src/index.ts';
import { createGeoJSONLayer, matchesGeoJSONFilter, type GeoJSONLayer } from '../../layer-geojson/src/index.ts';
import { createRasterTileLayer, type RasterTileLayer } from '../../layer-tile-raster/src/index.ts';
import { createTerrainElevationLayer } from '../../layer-cesium-terrain/src/TerrainElevationLayer.ts';
import { createCesiumTerrainLayer } from '../../layer-cesium-terrain/src/index.ts';
import { createTerrainDrapeLayer } from '../../layer-terrain-drape/src/index.ts';
import { createGPUMemoryTracker, createShaderAssembler, createUniformLayoutBuilder, createPipelineCache, createDepthManager, type DepthManager, type TextureHandle } from '../../gpu/src/index.ts';

// ===================== 常量（避免魔法数字）=====================

/** 默认 flyTo / easeTo 动画时长（毫秒）。 */
const DEFAULT_FLIGHT_DURATION_MS = 1500;

/** 默认缓动：ease-in-out cubic（t∈[0,1]）。 */
const DEFAULT_EASING_FN: (t: number) => number = (t: number) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

/** 合法缩放级别下界（含）。 */
const MIN_ZOOM_LEVEL = 0;

/** 合法缩放级别上界（含）。 */
const MAX_ZOOM_LEVEL = 22;

/**
 * 是否为开发模式（构建工具可注入 `globalThis.__DEV__`）。
 * 使用函数体避免直接引用未声明的全局标识符。
 *
 * @returns 是否开发模式
 */
function isDevMode(): boolean {
    return (
        typeof globalThis !== 'undefined' &&
        (globalThis as { __DEV__?: boolean }).__DEV__ === true
    );
}

/**
 * 开发模式下输出错误日志。
 *
 * @param args - 透传 console.error
 */
function devError(...args: unknown[]): void {
    if (isDevMode()) {
        // eslint-disable-next-line no-console
        console.error(...args);
    }
}

/** WebGPU 适配器请求降级顺序：高性能 → 低功耗 → 默认选项。 */
const GPU_ADAPTER_OPTION_SETS: readonly GPURequestAdapterOptions[] = [
    { powerPreference: 'high-performance' },
    { powerPreference: 'low-power' },
    {},
];

/**
 * WebGPU 设备请求结果：区分成功获取、实例已销毁、未找到适配器与设备申请失败四种状态。
 */
type GpuDeviceRequestResult =
    | { readonly status: 'ok'; readonly device: GPUDevice }
    | { readonly status: 'destroyed' }
    | { readonly status: 'no-adapter'; readonly cause?: unknown }
    | { readonly status: 'device-failed'; readonly cause: unknown };

/**
 * 按优先级请求 WebGPU 适配器并立即创建逻辑设备：高性能 → 低功耗 → 默认选项。
 * 双显卡切换、驱动短暂恢复或多标签页 WebGPU 并发压力下，高性能档可能返回适配器但
 * `requestDevice()` 失败，此时必须自动降级尝试低功耗与默认档，避免首帧误报初始化失败。
 *
 * @param gpu - `navigator.gpu`
 * @param isDestroyed - 检查宿主地图是否已销毁的断言函数
 * @returns 设备请求状态与已创建设备或最后失败原因
 */
async function requestGpuDeviceWithFallback(
    gpu: GPU,
    isDestroyed: () => boolean,
): Promise<GpuDeviceRequestResult> {
    let foundAdapter = false;
    let lastAdapterError: unknown;
    let lastDeviceError: unknown;
    const attemptedAdapters = new Set<GPUAdapter>();

    for (const opts of GPU_ADAPTER_OPTION_SETS) {
        if (isDestroyed()) {
            return { status: 'destroyed' };
        }

        let adapter: GPUAdapter | null = null;
        try {
            adapter = await gpu.requestAdapter(opts);
        } catch (cause) {
            // 个别驱动或策略下某一档 requestAdapter 可能抛错，记录原因后继续尝试下一档。
            lastAdapterError = cause;
            continue;
        }

        if (isDestroyed()) {
            return { status: 'destroyed' };
        }
        if (adapter === null) {
            continue;
        }

        foundAdapter = true;
        // 避免对完全相同的适配器引用重复调用 requestDevice（WebGPU 规范下已消费的适配器不可复用）。
        if (attemptedAdapters.has(adapter)) {
            continue;
        }
        attemptedAdapters.add(adapter);

        try {
            const device = await adapter.requestDevice();
            if (isDestroyed()) {
                // 等待期间实例已被销毁时必须立即释放刚创建的逻辑设备，防止显存泄漏。
                device.destroy();
                return { status: 'destroyed' };
            }
            return { status: 'ok', device };
        } catch (cause) {
            if (isDestroyed()) {
                return { status: 'destroyed' };
            }
            lastDeviceError = cause;
        }
    }

    if (!foundAdapter) {
        return { status: 'no-adapter', cause: lastAdapterError };
    }
    return { status: 'device-failed', cause: lastDeviceError };
}

/**
 * 提取启动异常的底层错误码与可读摘要，构造包含阶段与根因的诊断上下文。
 * 既保留 L6 `GPU_INIT_FAILED` 与 `context.stage` 契约，又避免吞掉 L0 错误码和底层 DOMException 原因。
 *
 * @param stage - 发生失败的初始化阶段标识
 * @param cause - 捕获到的原始异常
 * @returns 可读错误消息与附加诊断上下文
 */
function buildBootstrapErrorDetail(
    stage: string,
    cause: unknown,
): { readonly message: string; readonly context: Record<string, unknown> } {
    const context: Record<string, unknown> = { stage };
    let causeCode: string | undefined;
    let causeMessage: string | undefined;

    if (cause instanceof CoreGeoForgeError) {
        causeCode = cause.code;
        causeMessage = cause.message.trim();
        // L0 结构化错误若携带底层原因（如 HTTP 状态或解码异常），一并拼入摘要便于排查。
        const nested = cause.cause;
        if (nested instanceof Error) {
            const nestedMsg = nested.message.trim();
            if (nestedMsg.length > 0 && !causeMessage.includes(nestedMsg)) {
                causeMessage = causeMessage.length > 0 ? `${causeMessage}: ${nestedMsg}` : nestedMsg;
            }
        }
    } else if (cause instanceof Error) {
        if (cause.name && cause.name !== 'Error') {
            causeCode = cause.name;
        }
        causeMessage = cause.message.trim();
    } else if (typeof cause === 'string') {
        causeMessage = cause.trim();
    }

    const parts: string[] = [`阶段: ${stage}`];
    if (causeCode) {
        context.causeCode = causeCode;
        parts.push(`错误码: ${causeCode}`);
    }
    if (causeMessage) {
        context.causeMessage = causeMessage;
        parts.push(causeMessage);
    }

    return {
        message: `WebGPU 初始化失败（${parts.join('，')}）`,
        context,
    };
}

// ===================== 结构化错误（对齐 GIS-Forge 约定）=====================
// 使用 const 对象而非 enum，以符合 `erasableSyntaxOnly`（TS 5.8+）。

/**
 * GIS-Forge 错误码（L6 预设层子集）。
 * 用于 `instanceof GeoForgeError` 与 `code` 分支处理。
 */
export const GeoForgeErrorCode = {
    /** GeoJSON 网络请求失败。 */
    SOURCE_LOAD_FAILED: CoreErrors.TILE_LOAD_FAILED,
    /** 无法解析源数据。 */
    SOURCE_PARSE_FAILED: CoreErrors.GEOJSON_PARSE_FAILED,
    /** 设备、画布或首帧资源准备失败，与 L0 资源错误共用编码。 */
    GPU_INIT_FAILED: CoreErrors.RESOURCE_CREATE_FAILED,
    /** 已就绪设备意外丢失。 */
    GPU_DEVICE_LOST: CoreErrors.DEVICE_LOST,
    /** 容器选择器未匹配到任何元素，或传入非法 HTMLElement。 */
    CONFIG_INVALID_CONTAINER: 'CONFIG_INVALID_CONTAINER',
    /** center / zoom / bounds 等参数超出可接受范围或 NaN。 */
    CONFIG_INVALID_VIEW: 'CONFIG_INVALID_VIEW',
    /** addSource / addLayer 等操作的 id 非法（空串、重复）。 */
    CONFIG_INVALID_ID: 'CONFIG_INVALID_ID',
    /** 引用的 source / layer 不存在。 */
    CONFIG_NOT_FOUND: 'CONFIG_NOT_FOUND',
    /** 地图实例已销毁仍被调用。 */
    MAP_DESTROYED: 'MAP_DESTROYED',
    /** 调用了尚未接入稳定渲染链路的公开能力。 */
    FEATURE_NOT_IMPLEMENTED: 'FEATURE_NOT_IMPLEMENTED',
} as const;

/**
 * 错误码联合类型（与 {@link GeoForgeErrorCode} 常量值一致）。
 */
export type GeoForgeErrorCode = (typeof GeoForgeErrorCode)[keyof typeof GeoForgeErrorCode];

/**
 * 结构化错误：携带 `code` 与可选 `context`，便于日志与 DevTools。
 */
export class GeoForgeError extends Error {
    /** 机器可读错误码。 */
    public readonly code: GeoForgeErrorCode;

    /** 附加上下文（图层 id、source id 等），便于定位。 */
    public readonly context?: Record<string, unknown>;

    /**
     * @param code - 错误码枚举值
     * @param message - 可读说明
     * @param context - 可选上下文键值
     * @param cause - 可选底层原因（ES2022 cause）
     */
    constructor(
        code: GeoForgeErrorCode,
        message: string,
        context?: Record<string, unknown>,
        cause?: unknown,
    ) {
        super(message, cause !== undefined ? { cause } : undefined);
        this.name = 'GeoForgeError';
        this.code = code;
        this.context = context;
        Object.setPrototypeOf(this, GeoForgeError.prototype);
    }
}

// ===================== 动画 / 飞行选项 =====================

/**
 * 地图视口内边距（像素），用于 fitBounds / flyTo 等留空区域。
 */
export interface PaddingOptions {
    /** 上内边距，默认 0，范围 [0, +∞)。 */
    top?: number;
    /** 下内边距，默认 0，范围 [0, +∞)。 */
    bottom?: number;
    /** 左内边距，默认 0，范围 [0, +∞)。 */
    left?: number;
    /** 右内边距，默认 0，范围 [0, +∞)。 */
    right?: number;
}

/**
 * 通用相机动画选项（setCenter / setZoom 等）。
 */
export interface AnimationOptions {
    /** 动画时长（毫秒）；0 或 undefined 表示无动画瞬时切换。 */
    duration?: number;
    /** 缓动函数，参数 t∈[0,1]，返回插值系数。 */
    easing?: (t: number) => number;
}

/**
 * flyTo / easeTo 的完整选项（对标 MapLibre 子集）。
 */
export interface FlyToOptions {
    /** 目标中心 [lng, lat]（度）。 */
    center?: [number, number];
    /** 目标缩放级别。 */
    zoom?: number;
    /** 目标方位角（弧度，GIS-Forge 内部统一 bearing）。 */
    bearing?: number;
    /** 目标俯仰角（弧度）。 */
    pitch?: number;
    /** 动画时长（毫秒），默认 {@link DEFAULT_FLIGHT_DURATION_MS}。 */
    duration?: number;
    /** 缓动函数；默认 cubic ease-in-out。 */
    easing?: (t: number) => number;
    /** 飞行曲线参数（预留，MVP 不模拟弧高）。 */
    curve?: number;
    /** 视口内边距。 */
    padding?: PaddingOptions;
}

// ===================== 事件类型 =====================

/**
 * 地图事件名联合（对标 MapLibre 常用子集）。
 */
export type MapEventType =
    | 'click'
    | 'dblclick'
    | 'contextmenu'
    | 'mousedown'
    | 'mouseup'
    | 'mousemove'
    | 'mouseenter'
    | 'mouseleave'
    | 'touchstart'
    | 'touchend'
    | 'touchmove'
    | 'wheel'
    | 'movestart'
    | 'move'
    | 'moveend'
    | 'zoomstart'
    | 'zoom'
    | 'zoomend'
    | 'rotatestart'
    | 'rotate'
    | 'rotateend'
    | 'pitchstart'
    | 'pitch'
    | 'pitchend'
    | 'load'
    | 'idle'
    | 'resize'
    | 'remove'
    | 'data'
    | 'sourcedata'
    | 'tiledata'
    | 'error'
    | 'render'
    | 'prerender'
    | 'postrender'
    | 'morph-start'
    | 'morph-end'
    | 'modechange';

/**
 * 基础地图事件：携带事件类型与目标地图实例。
 */
export interface MapEvent {
    /** 事件类型字面量。 */
    readonly type: MapEventType;
    /** 事件目标（当前为 Map2D）。 */
    readonly target: Map2D;
    /** error 事件携带的结构化错误，ready 拒绝时传递同一实例。 */
    readonly error?: GeoForgeError;
    /** 数据或错误所属的源 ID。 */
    readonly sourceId?: string;
}

/**
 * 指针类地图事件：包含地理坐标与屏幕坐标。
 */
export interface MapMouseEvent extends MapEvent {
    /** 事件对应的经纬度（度）。 */
    readonly lngLat: [number, number];
    /** 相对地图容器的 CSS 像素坐标。 */
    readonly point: [number, number];
    /** 对当前图层的命中结果，保留多点要素实际命中的子点。 */
    readonly features?: PickResult[];
    /** 底层 DOM 指针事件（滚轮为 WheelEvent）。 */
    readonly originalEvent: MouseEvent | WheelEvent;

    /**
     * 阻止默认浏览器行为（委托给 originalEvent）。
     */
    preventDefault(): void;
}

// ===================== 图层 / 数据源（简化规格）=====================

/**
 * 简化图层规格：声明式描述数据来源与样式字段。
 */
export interface LayerSpec {
    /** 图层唯一 id。 */
    readonly id: string;
    /** 图层类型（raster / fill / line / symbol / background / custom 等）。 */
    readonly type: string;
    /** 数据源 id 或内联 SourceSpec。 */
    readonly source?: string | SourceSpec;
    /** 矢量切片 source-layer 名称。 */
    readonly 'source-layer'?: string;
    /** 最小可见缩放级别。 */
    readonly minzoom?: number;
    /** 最大可见缩放级别。 */
    readonly maxzoom?: number;
    /** 过滤器表达式（MapLibre 风格数组）。 */
    readonly filter?: FilterExpression;
    /** layout 属性键值。 */
    readonly layout?: Record<string, unknown>;
    /** paint 属性键值。 */
    readonly paint?: Record<string, unknown>;
    /** 插入到指定图层 id 之前。 */
    readonly beforeId?: string;
}

/**
 * 简化数据源规格。
 */
export interface SourceSpec {
    /** 数据源类型。 */
    readonly type: string;
    /** TileJSON 或 manifest URL。 */
    readonly url?: string;
    /** 瓦片 URL 模板列表。 */
    readonly tiles?: string[];
    /** Projection of raster tiles, default Web Mercator. */
    readonly scheme?: 'geographic' | 'webmercator';
    /** Reverse XYZ rows when requesting a TMS directory. */
    readonly tmsFlipY?: boolean;
    /** DEM elevation pixel encoding for `raster-dem` sources (`'mapbox'` or `'terrarium'`). */
    readonly encoding?: 'mapbox' | 'terrarium';
    /** Screen-space error threshold in CSS pixels for a 3D Tiles source. */
    readonly maximumScreenSpaceError?: number;
    /** 内联 GeoJSON 或任意负载。 */
    readonly data?: unknown;
    /** 栅格瓦片尺寸（像素），默认 512/256 依规范。 */
    readonly tileSize?: number;
    /** 最小缩放级别。 */
    readonly minzoom?: number;
    /** 最大缩放级别。 */
    readonly maxzoom?: number;
    /**
     * 可选的全球基础根瓦片层级（整数，范围 [0, maxzoom]）。
     * 用于在冷启动时优先加载低分辨率全球根层（如 NaturalEarthII z=0 两张瓦片），
     * 首帧出图后再在后台按视口渐进细化到更高层级。
     */
    readonly rootLevel?: number;
    /** 归属/版权显示字符串。 */
    readonly attribution?: string;
}

// ===================== 地图构造选项 / 控件协议 =====================

/**
 * Map2D 构造函数选项。
 */
export interface Map2DOptions {
    /** 容器：CSS 选择器或 HTMLElement。 */
    container: string | HTMLElement;
    /** 初始中心 [lng,lat]（度）。 */
    center?: [number, number];
    /** 初始缩放级别。 */
    zoom?: number;
    /** 最小缩放级别。 */
    minZoom?: number;
    /** 最大缩放级别。 */
    maxZoom?: number;
    /** 初始显示范围（与 center/zoom 二选一时优先生效）。 */
    bounds?: BBox2D;
    /** 样式 URL 或内联 StyleSpec。 */
    style?: string | StyleSpec;
    /** 投影名（MVP 仅占位）。 */
    projection?: string;
    /** 是否可交互（MVP 仅占位）。 */
    interactive?: boolean;
    /** 滚轮缩放（占位）。 */
    scrollZoom?: boolean;
    /** 框选缩放（占位）。 */
    boxZoom?: boolean;
    /** 拖拽旋转（占位）。 */
    dragRotate?: boolean;
    /** 拖拽平移（占位）。 */
    dragPan?: boolean;
    /** 键盘导航（占位）。 */
    keyboard?: boolean;
    /** 双击缩放（占位）。 */
    doubleClickZoom?: boolean;
    /** 触摸缩放旋转（占位）。 */
    touchZoomRotate?: boolean;
    /** 协作手势（占位）。 */
    cooperativeGestures?: boolean;
    /** 抗锯齿（占位）。 */
    antialias?: boolean;
    /** 最大 devicePixelRatio 上限。 */
    maxPixelRatio?: number;
    /** 保留绘制缓冲（占位）。 */
    preserveDrawingBuffer?: boolean;
    /** 请求渲染模式（占位）。 */
    requestRenderMode?: boolean;
    /** URL hash 同步。 */
    hash?: boolean | string;
    /** 国际化字符串表。 */
    locale?: Record<string, string>;
    /** Canvas 无障碍标题。 */
    accessibleTitle?: string;
}

/**
 * 控件停靠角位置。
 */
export type ControlPosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

/**
 * UI 控件接口：与 MapLibre IControl 对齐的 MVP 子集。
 */
export interface IControl {
    /**
     * 控件添加到地图时调用，返回根 DOM 元素。
     *
     * @param map - 宿主 Map2D 实例
     * @returns 控件根元素
     */
    onAdd(map: Map2D): HTMLElement;

    /**
     * 控件从地图移除时调用，负责解绑事件与清理。
     *
     * @param map - 宿主 Map2D 实例
     */
    onRemove(map: Map2D): void;

    /**
     * 默认建议停靠位置。
     *
     * @returns 四角之一
     */
    getDefaultPosition(): ControlPosition;
}

// ===================== 内部：图层运行时条目 =====================

/**
 * 图层运行时：在 LayerSpec 基础上保留可变 layout/paint/filter。
 */
interface LayerRuntimeEntry {
    /** 实际绑定的源 ID，内联 GeoJSON 也参与引用检查。 */
    readonly sourceId?: string;
    /** 原始规格（用于追溯 beforeId 等）。 */
    readonly base: LayerSpec;
    /** 当前 layout（可被 setLayoutProperty 修改）。 */
    layout: Record<string, unknown>;
    /** 当前 paint（可被 setPaintProperty 修改）。 */
    paint: Record<string, unknown>;
    /** 当前过滤器。 */
    filter: FilterExpression | null;
    /** 是否可见。 */
    visible: boolean;
}

// ===================== 内部：轻量事件发射器 =====================

/**
 * 字符串键事件发射器（零依赖），用于 Map2D 的 on/once/off。
 */
class MapInternalEmitter {
    /** 事件名 → 处理器集合。 */
    private readonly _listeners: Map<string, Set<(ev: MapEvent | MapMouseEvent) => void>> = new Map();

    /** 同一函数可分别在不同图层上注册一次性监听。 */
    private readonly _onceWrappers = new Map<string, Map<(ev: MapEvent | MapMouseEvent) => void,
        (ev: MapEvent | MapMouseEvent) => void>>();

    /**
     * 仅有订阅时才遍历该层的屏幕图形。
     * @param key - 事件及图层键
     * @returns 是否至少有一个监听器
     * @example emitter.has('click:places')
     * @stability internal
     */
    public has(key: string): boolean {
        return this._listeners.has(key);
    }

    /**
     * 检查是否存在指定事件或其图层级复合事件（`type:layerId`）的任意监听器。
     * 用于在无订阅者时跳过高频指针移动的布局读取与反投影开销。
     *
     * @param type - 基础事件名（如 `'mousemove'`）
     * @returns 是否至少有一个直接或图层级监听器
     * @example emitter.hasAnyForType('mousemove')
     * @stability internal
     */
    public hasAnyForType(type: string): boolean {
        if (this._listeners.has(type)) {
            return true;
        }
        const prefix = `${type}:`;
        for (const key of this._listeners.keys()) {
            if (key.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }

    /**
     * 注册事件。
     *
     * @param key - 事件键（含 `type:layerId` 约定）
     * @param handler - 回调
     */
    public on(key: string, handler: (ev: MapEvent | MapMouseEvent) => void): void {
        let set = this._listeners.get(key);
        if (set === undefined) {
            set = new Set();
            this._listeners.set(key, set);
        }
        set.add(handler);
    }

    /**
     * 注销事件；省略 handler 时移除该 key 下全部监听。
     *
     * @param key - 事件键
     * @param handler - 可选回调引用
     */
    public off(key: string, handler?: (ev: MapEvent | MapMouseEvent) => void): void {
        if (handler === undefined) {
            this._onceWrappers.delete(key);
            this._listeners.delete(key);
            return;
        }
        const set = this._listeners.get(key);
        if (set === undefined) {
            return;
        }
        set.delete(handler);
        const once = this._onceWrappers.get(key);
        const w = once?.get(handler);
        if (w !== undefined) {
            set.delete(w);
            once?.delete(handler);
            if (!once?.size) this._onceWrappers.delete(key);
        }
        if (set.size === 0) {
            this._listeners.delete(key);
        }
    }

    /**
     * 注册一次性监听。
     *
     * @param key - 事件键
     * @param handler - 回调
     */
    public once(key: string, handler: (ev: MapEvent | MapMouseEvent) => void): void {
        let once = this._onceWrappers.get(key);
        if (!once) {
            once = new Map();
            this._onceWrappers.set(key, once);
        }
        if (once.has(handler)) return;
        const wrapper: (ev: MapEvent | MapMouseEvent) => void = (ev) => {
            this.off(key, wrapper);
            once.delete(handler);
            if (!once.size) this._onceWrappers.delete(key);
            handler(ev);
        };
        once.set(handler, wrapper);
        this.on(key, wrapper);
    }

    /**
     * 同步派发事件；吞掉单个处理器异常，避免中断其余监听。
     *
     * @param key - 事件键
     * @param event - 事件对象
     */
    public emit(key: string, event: MapEvent | MapMouseEvent): void {
        const set = this._listeners.get(key);
        if (set === undefined) {
            return;
        }
        // 保留本轮监听快照，避免 once 中再次注册自身导致同一次点击无限派发。
        for (const fn of [...set]) {
            if (!this._listeners.get(key)?.has(fn)) continue;
            try {
                fn(event);
            } catch (err) {
                // 单个监听失败不影响其他监听；开发环境可打印
                devError('[Map2D] event handler error', err);
            }
        }
    }

    /**
     * 移除所有监听（用于 destroy）。
     */
    public removeAllListeners(): void {
        this._listeners.clear();
        this._onceWrappers.clear();
    }
}

// ===================== 纯函数：校验与地理辅助 =====================

/**
 * 校验相机中心。经度允许连续世界坐标，纬度仍限于地理范围。
 * @param c - 经纬度，单位为度
 * @returns 是否可规范化为有效地图中心
 * @example assertValidLngLat([183, 39])
 */
function assertValidLngLat(c: [number, number]): boolean {
    return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[1]) <= 90;
}

/**
 * 在相机入口统一规范化反投影的经度副本，并保留调用方原有坐标。
 * @param center - 已校验的连续经纬度，单位为度
 * @returns 当前墨卡托世界的相机中心
 * @example normalizedCenter([183, 0])
 */
function normalizedCenter(center: [number, number]): [number, number] {
    return [wrapLongitude(center[0]), clampLatitude(center[1])];
}

/**
 * 将 zoom 限制在 [minZ, maxZ]。
 *
 * @param z - 输入缩放
 * @param minZ - 下限
 * @param maxZ - 上限
 * @returns 裁剪后的缩放
 */
function clampZoom(z: number, minZ: number, maxZ: number): number {
    if (!Number.isFinite(z)) {
        return minZ;
    }
    if (z < minZ) {
        return minZ;
    }
    if (z > maxZ) {
        return maxZ;
    }
    return z;
}

/**
 * 解析 padding 四边为数值（默认 0）。
 *
 * @param p - 用户 padding
 * @returns 四边数值
 */
function normalizePadding(p?: PaddingOptions): { top: number; bottom: number; left: number; right: number } {
    return {
        top: p?.top ?? 0,
        bottom: p?.bottom ?? 0,
        left: p?.left ?? 0,
        right: p?.right ?? 0,
    };
}

/**
 * 生成要素状态复合键。
 *
 * @param source - 数据源 id
 * @param id - 要素 id
 * @returns 内部 Map 键
 */
function featureStateKey(source: string, id: string | number): string {
    return `${source.length}:${source}:${typeof id}:${id}`;
}

// ===================== Map2D 类 =====================

/**
 * Map2D：基于 WebGPU 的正交地图预设。
 *
 * @example
 * const map = new Map2D({ container: '#map', center: [116.39, 39.91], zoom: 10 });
 * await map.ready();
 */
export class Map2D {
    /** 异步初始化 Promise（构造时启动）。 */
    private readonly _ready: Promise<void>;

    /** 内部异步初始化是否已完成。 */
    private _initialized = false;
    /** 初始化等待期间的场景注册代次，区分同名数据源与图层被替换的情况。 */
    private _startupRevision = 0;
    /** 注册变化或销毁时立即唤醒就绪检查，不等待已卸载的异步管线。 */
    private _wakeStartup?: () => void;

    /** 实例是否已销毁。 */
    protected _destroyed = false;

    /** 防止 remove() 重入（监听器内再次 remove）。 */
    private _removing = false;

    /** 地图是否完成首次 load（MVP：ready 后即 true）。 */
    private _loaded = false;

    /** 每个地图独占投影工作区，避免事件之间共享可变向量。 */
    private readonly _projection = new PlanarProjection();

    /**
     * 透视子类提供自身上限。正交视图不允许俯仰或方位旋转。
     * @returns 最大俯仰角，弧度
     * @example this._maxPitchRadians
     * @stability internal
     */
    protected get _maxPitchRadians(): number {
        return 0;
    }

    /** 当前中心 [lng,lat]（允许 2.5D/3D 子类在零分配帧循环内读取与更新）。 */
    protected _center: [number, number];

    /** 当前缩放级别。 */
    private _zoom: number;

    /** 方位角（弧度）。 */
    protected _bearing: number;

    /** 俯仰角（弧度）。 */
    protected _pitch: number;

    /** 最小缩放。 */
    protected readonly _minZoom: number;

    /** 最大缩放。 */
    protected readonly _maxZoom: number;

    /** 主画布元素。子类（Map25D）需访问以计算 Viewport。 */
    protected readonly _canvas: HTMLCanvasElement;

    /** 容器元素。 */
    private readonly _container: HTMLElement;

    /** 控件根：四角定位容器。 */
    private readonly _controlRoot: HTMLElement;

    /** 已注册控件（用于 remove/has）。 */
    private readonly _controls: Map<IControl, { element: HTMLElement; position: ControlPosition }> = new Map();

    /** 数据源 id → 规格。 */
    private readonly _sources: Map<string, SourceSpec> = new Map();
    /** 由当前地图共享并销毁，工作线程延迟到第一项计算时创建。 */
    protected readonly _workers = createWorkerPool();
    /** 自动按硬件核心数裁剪并发槽位（最高 8 核），初始化仅分配槽位，首次计算才会创建原生线程。 */
    private readonly _workerReady = this._workers.initialize({ workerCount: 'auto', maxQueueSize: 256, taskTimeout: 30000 });
    /** 下载并发及取消均由 L3 处理。 */
    private readonly _requests = createRequestScheduler({}, createErrorRecovery());
    /** 本地图共享的缓冲、上传、纹理、着色器和管线服务。 */
    private _renderScope: RenderResourceScope | null = null;
    /** 仅保存已成功注册的圆点图层，屏幕查询按场景顺序读取。 */
    private readonly _circleLayers = new Map<string, GeoJSONLayer>();
    /** 内联源的 ID，最后一个引用图层移除后才注销。 */
    protected readonly _inlineSources = new Set<string>();
    /** 已完成或仍在加载的单份源数据。 */
    protected readonly _geoSources = new Map<string, GeoJSONSource>();
    /** 同名源重建也要分配新任务号。 */
    private _sourceSerial = 0;

    /** 图层 id → 运行时条目。 */
    private readonly _layers: Map<string, LayerRuntimeEntry> = new Map();

    /** 图层顺序（从底到顶）。 */
    protected readonly _layerOrder: string[] = [];

    /** 要素状态表。 */
    private readonly _featureStates: Map<string, Record<string, unknown>> = new Map();

    /** 内部事件发射器。 */
    protected readonly _emitter: MapInternalEmitter = new MapInternalEmitter();

    /** 当前相机动画 rAF id；无动画时为 null。 */
    private _animFrameId: number | null = null;

    /** 平移/飞行动画中。 */
    private _moving = false;

    /** 缩放动画中。 */
    private _zooming = false;

    /** 构造选项副本（只读字段快照）。 */
    private readonly _options: Readonly<Map2DOptions>;

    // ═══ WebGPU 运行时状态 ═══

    /** WebGPU 设备实例（初始化成功后非 null） */
    private _device: GPUDevice | null = null;

    /** WebGPU Canvas 上下文 */
    private _gpuContext: GPUCanvasContext | null = null;

    /** 首选纹理格式 */
    private _preferredFormat: GPUTextureFormat = 'bgra8unorm';

    /** 2D/2.5D 共用的有限反向深度策略及附件所有权。 */
    protected _depthManager: DepthManager | null = null;

    /** 当前物理视口深度附件，由 DepthManager 经 L1 创建/释放。 */
    private _depthTexture: TextureHandle | null = null;

    /** 帧循环 rAF ID */
    private _frameLoopId: number | null = null;

    /** 上一帧时间戳 (performance.now()) */
    private _lastFrameTime = 0;

    /** 当前帧相机状态快照 */
    protected _cameraState: CameraState | null = null;

    /** 实际 Layer 实例（由 addLayer 时根据类型创建） */
    protected readonly _layerInstances: Map<string, Layer> = new Map();

    /** 左键拖拽平移进行中。 */
    private _dragPanActive = false;

    /** 拖拽上一帧指针位置（画布 CSS 像素）。 */
    private _lastDragPoint: [number, number] | null = null;

    /** 解绑画布/窗口交互监听（remove 时调用）。 */
    private _interactionCleanup: (() => void) | null = null;

    /**
     * 创建 Map2D：挂载 canvas、解析视图参数并启动异步初始化。
     *
     * @param options - 地图选项
     *
     * @example
     * const m = new Map2D({ container: 'body', zoom: 3, center: [0, 0] });
     */
    constructor(options: Map2DOptions) {
        if (options === undefined || options === null) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'Map2DOptions 不能为空',
            );
        }
        this._options = { ...options };
        const maxPR = options.maxPixelRatio ?? 2;
        this._minZoom = clampZoom(options.minZoom ?? MIN_ZOOM_LEVEL, MIN_ZOOM_LEVEL, MAX_ZOOM_LEVEL);
        this._maxZoom = clampZoom(options.maxZoom ?? MAX_ZOOM_LEVEL, this._minZoom, MAX_ZOOM_LEVEL);
        this._container = this._resolveContainer(options.container);
        this._canvas = document.createElement('canvas');
        const title = options.accessibleTitle ?? 'GIS-Forge Map2D';
        this._canvas.setAttribute('role', 'application');
        this._canvas.setAttribute('aria-label', title);
        this._canvas.style.display = 'block';
        this._canvas.style.width = '100%';
        this._canvas.style.height = '100%';
        this._container.style.position = 'relative';
        this._container.appendChild(this._canvas);
        this._controlRoot = document.createElement('div');
        this._controlRoot.style.position = 'absolute';
        this._controlRoot.style.inset = '0';
        this._controlRoot.style.pointerEvents = 'none';
        this._container.appendChild(this._controlRoot);
        const initialCenter: [number, number] = options.center ?? [0, 0];
        if (!assertValidLngLat(initialCenter)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                '初始 center 经纬度非法',
                { center: initialCenter },
            );
        }
        this._center = normalizedCenter(initialCenter);
        this._zoom = clampZoom(options.zoom ?? 1, this._minZoom, this._maxZoom);
        this._bearing = 0;
        this._pitch = 0;
        if (options.bounds !== undefined) {
            this._applyInitialBounds(options.bounds);
        }
        this._resizeCanvasInternal(maxPR);
        // 将同步能力检查也放入微任务，保证构造后立即订阅 error 能收到故障。
        this._ready = Promise.resolve().then(() => this._bootstrapAsync());
        void this._ready.catch((error: GeoForgeError) => {
            if (!this._destroyed) this._emitBase('error', { type: 'error', target: this, error });
        });
    }

    /**
     * 设备、画布、图层、交互和首帧调度全部成功后才报告就绪。
     * @returns 失败时以包含阶段信息的结构化错误拒绝
     * @example await this._bootstrapAsync()
     */
    private async _bootstrapAsync(): Promise<void> {
        this._ensureAlive();
        let stage = 'webgpu';
        try {
            const gpu = typeof navigator !== 'undefined' ? navigator.gpu : undefined;
            if (!gpu) {
                throw new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED, '当前环境不支持 WebGPU', { stage });
            }

            // 适配器与设备联合按高性能 → 低功耗 → 默认选项降级；实例销毁后禁止继续申请设备或发出 load。
            stage = 'adapter';
            const deviceResult = await requestGpuDeviceWithFallback(gpu, () => this._destroyed);
            this._ensureAlive();
            if (deviceResult.status === 'no-adapter') {
                throw new GeoForgeError(
                    GeoForgeErrorCode.GPU_INIT_FAILED,
                    '未找到可用的 WebGPU 适配器',
                    { stage },
                    deviceResult.cause,
                );
            }
            if (deviceResult.status === 'device-failed') {
                stage = 'device';
                throw deviceResult.cause;
            }
            if (deviceResult.status !== 'ok') {
                this._ensureAlive();
                throw new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED, 'WebGPU 设备初始化被中断', { stage: 'device' });
            }
            stage = 'device';
            const device = deviceResult.device;
            if (this._destroyed) {
                device.destroy();
                this._ensureAlive();
            }
            this._device = device;

            // 监听设备丢失
            this._device.addEventListener('uncapturederror', (event) => {
                devError('[Map2D] uncaptured WebGPU error:', event.error.message);
            });
            this._device.lost.then((info) => {
                // 主动 remove() 会触发 reason=destroyed；这是正常生命周期，
                // 不应作为运行时故障上报。检查 _removing 还能覆盖 destroy()
                // 与最终 _destroyed=true 之间的微任务窗口。
                if (info.reason === 'destroyed' || this._destroyed || this._removing) {
                    return;
                }
                if (this._device !== device) return;
                // 启动期间的丢失由 ready 拒绝并统一通知，避免 error 重复派发。
                const announced = this._initialized;
                this._releaseRendering();
                if (!announced) return;
                const error = new GeoForgeError(GeoForgeErrorCode.GPU_DEVICE_LOST, 'WebGPU 设备已丢失',
                    { reason: info.reason, message: info.message });
                this._emitBase('error', { type: 'error', target: this, error });
            });

            stage = 'context';
            this._gpuContext = this._canvas.getContext('webgpu');
            if (!this._gpuContext) {
                throw new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED, '无法获取 WebGPU 画布上下文', { stage });
            }
            stage = 'configure';
            this._preferredFormat = gpu.getPreferredCanvasFormat();
            this._gpuContext.configure({
                device: this._device,
                format: this._preferredFormat,
                alphaMode: 'premultiplied',
            });

            stage = 'sources';
            await this._workerReady;
            this._ensureAlive();
            if (this._device !== device) {
                throw new GeoForgeError(GeoForgeErrorCode.GPU_DEVICE_LOST, '加载地图源时设备丢失', { stage });
            }
            stage = 'layers';
            this._depthManager = createDepthManager(device, { antialias: false, reversedZ: true });
            this._initializeExistingLayers();
            // sourcedata 回调可以异步添加图层。最后一次代次核对与开始帧循环之间不能再让出执行权。
            let revision: number;
            do {
                revision = this._startupRevision;
                await this._waitForScene(revision);
                this._ensureAlive();
                if (this._device !== device) {
                    throw new GeoForgeError(GeoForgeErrorCode.GPU_DEVICE_LOST, '准备图层时设备丢失', { stage });
                }
            } while (revision !== this._startupRevision);
            this._installInteractionHandlers();

            // 请求动画帧本身也可能失败，因此成功标记必须晚于调度。
            stage = 'frame';
            this._lastFrameTime = performance.now();
            this._startFrameLoop();
            this._initialized = true;
            this._loaded = true;
            this._emitBase('load', { type: 'load', target: this });
            if (!this._destroyed) this._emitBase('idle', { type: 'idle', target: this });
        } catch (cause) {
            this._releaseRendering();
            if (cause instanceof GeoForgeError) {
                if (cause.code !== GeoForgeErrorCode.MAP_DESTROYED) {
                    devError('[Map2D] WebGPU bootstrap failed:', cause.message, cause.context, cause.cause);
                }
                throw cause;
            }
            const { message, context } = buildBootstrapErrorDetail(stage, cause);
            devError('[Map2D] WebGPU bootstrap failed:', message, context, cause);
            throw new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED, message, context, cause);
        }
    }

    /**
     * 统一回收部分初始化、设备丢失和正常移除时的渲染资源。
     * @example this._releaseRendering()
     */
    private _releaseRendering(): void {
        this._initialized = false;
        this._invalidateStartup();
        this._loaded = false;
        this._stopFrameLoop();
        this._teardownInteractionHandlers();
        this._releaseFrameOwner?.();

        // 先让各图层归还其资源，再依次释放深度、表面和设备。
        for (const layer of this._layerInstances.values()) {
            try { layer.onRemove(); } catch (cause) { devError('[Map2D] layer release failed', cause); }
        }
        this._layerInstances.clear();
        this._circleLayers.clear();
        this._inlineSources.clear();
        const scope = this._renderScope;
        this._renderScope = null;
        try { scope?.services.pipelineCache.clear(); } catch (cause) { devError('[Map2D] pipeline release failed', cause); }
        try { scope?.dispose(); } catch (cause) { devError('[Map2D] render service release failed', cause); }
        for (const source of this._geoSources.values()) source.dispose();
        this._geoSources.clear();
        this._requests.cancelAll();
        this._workers.terminate();
        const depth = this._depthManager, context = this._gpuContext, device = this._device;
        this._depthManager = null;
        this._depthTexture = null;
        this._gpuContext = null;
        this._device = null;
        // 解绑失败不能妨碍其余资源的释放，也不能掩盖初始化的首个故障。
        try { depth?.destroy(); } catch (cause) { devError('[Map2D] depth release failed', cause); }
        try { context?.unconfigure(); } catch (cause) { devError('[Map2D] canvas release failed', cause); }
        try { device?.destroy(); } catch (cause) { devError('[Map2D] device release failed', cause); }
    }

    /**
     * 为设备初始化前创建的图层注入服务。后续图层在注册时直接挂载。
     * @returns 无返回值
     * @example this._initializeExistingLayers()
     */
    private _initializeExistingLayers(): void {
        for (const [id, layer] of this._layerInstances) {
            layer.onAdd(this._buildLayerContext(id));
        }
    }

    /**
     * 在增删源、图层或释放设备时唤醒就绪检查。
     * @returns 无返回值
     * @example this._invalidateStartup()
     */
    private _invalidateStartup(): void {
        if (this._initialized) return;
        this._startupRevision++;
        this._wakeStartup?.();
    }

    /**
     * 并行等待本次启动的源和管线。注册变更时只保留下一代的错误和加载结果。
     * @param revision 进入检查时的场景代次
     * @returns 当前代次就绪或注册关系变化
     * @example await this._waitForScene(this._startupRevision)
     */
    private async _waitForScene(revision: number): Promise<void> {
        const changed = new Promise<void>(resolve => { this._wakeStartup = resolve; });
        try {
            const tasks: Promise<void>[] = [];
            for (const [id, record] of this._geoSources) {
                tasks.push(record.ready.then(() => undefined, (cause: unknown) => {
                    if (this._geoSources.get(id) === record) throw this._sourceError(id, cause);
                }));
            }
            // Promise.all 也会接收已被替换的旧任务的延迟拒绝，避免产生未处理的异常。
            for (const layer of this._layerInstances.values()) {
                if (layer.whenReady) tasks.push(layer.whenReady());
            }
            await Promise.race([changed, Promise.all(tasks)]);
        } catch (cause) {
            if (this._startupRevision === revision) throw cause;
        } finally {
            this._wakeStartup = undefined;
        }
    }

    /**
     * 构建 LayerContext——向图层注入引擎能力。
     *
     * @param layerId - 图层 ID
     * @returns LayerContext
     */
    protected _buildLayerContext(layerId: string): LayerContext {
        const device = this._device;
        if (!device || !this._depthManager) {
            throw new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED, '图层缺少设备或深度服务', {layerId});
        }
        // 无图层的地图不分配 staging ring。每个设备代次的所有图层共用一个所有者。
        if (!this._renderScope) {
            const assembler = createShaderAssembler(createUniformLayoutBuilder());
            this._renderScope = createRenderResourceScope(device, createGPUMemoryTracker(),
                assembler, createPipelineCache(device, assembler));
        }
        const sourceId = this._layers.get(layerId)?.base.source;
        const sourceSpec = typeof sourceId === 'string' ? this._sources.get(sourceId) : undefined;
        const tiles = sourceSpec?.tiles ?? [];

        // 为 terrain 层注入 rasterTileCache service：委派给第一个有 raster
        // 实例的图层，让 terrain 可以借用其已下载的 GPU 纹理作为 drape。
        const rasterTileCache = {
            getTexture: (z: number, x: number, y: number): GPUTexture | null => {
                for (const inst of this._layerInstances.values()) {
                    const rl = inst as RasterTileLayer;
                    if (rl.type !== 'raster') { continue; }
                    const tex = rl.getTextureForTile?.(z, x, y);
                    if (tex != null) { return tex; }
                }
                return null;
            },
            require: (z: number, x: number, y: number): void => {
                for (const inst of this._layerInstances.values()) {
                    const rl = inst as RasterTileLayer;
                    if (rl.type !== 'raster') { continue; }
                    rl.requireTile?.(z, x, y);
                    return;
                }
            },
        };

        const canvas = this._canvas;
        const viewport = { width: 1, height: 1, physicalWidth: 1, physicalHeight: 1, pixelRatio: 1 };
        return {
            gpuDevice: this._device,
            get canvasSize(): readonly [number, number] {
                const current = canvas.getBoundingClientRect();
                return [Math.max(1, current.width), Math.max(1, current.height)];
            },
            renderServices: this._renderScope.services,
            services: {
                tiles, rasterTileCache, workerPool: this._workers,
                format: this._preferredFormat, depthFormat: this._depthManager.config.depthFormat,
                sampleTerrain: this._layerElevation(),
                getViewport: () => {
                    const rect = canvas.getBoundingClientRect();
                    viewport.width = Math.max(1, rect.width);
                    viewport.height = Math.max(1, rect.height);
                    viewport.physicalWidth = canvas.width;
                    viewport.physicalHeight = canvas.height;
                    viewport.pixelRatio = canvas.width / viewport.width;
                    return viewport;
                },
                requestRender: () => { if (this._initialized) this.triggerRepaint(); },
                reportError: (cause: unknown) => {
                    if (!this._initialized || this._device !== device) return;
                    const error = new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED,
                        cause instanceof Error ? cause.message : '图层绘制失败', {layerId}, cause);
                    this._emitBase('error', {type:'error', target:this, error});
                },
            },
            map: this,
        };
    }

    /**
     * 透视子类提供当前已绘制的地表高程，正交层无需采样。
     * @returns 高程采样器或 undefined
     * @example this._layerElevation()
     * @stability internal
     */
    protected _layerElevation(): ((lng: number, lat: number) => number | null) | undefined {
        return undefined;
    }

    /**
     * 启动渲染帧循环。每帧：更新相机→更新图层→编码渲染命令→提交 GPU。
     */
    private _startFrameLoop(): void {
        if (this._frameLoopId !== null) {
            return;
        }
        const loop = () => {
            if (this._destroyed) {
                return;
            }
            this._frameLoopId = requestAnimationFrame(loop);
            this._renderFrame();
        };
        this._frameLoopId = requestAnimationFrame(loop);
    }

    /**
     * 停止渲染帧循环。
     */
    private _stopFrameLoop(): void {
        if (this._frameLoopId !== null) {
            cancelAnimationFrame(this._frameLoopId);
            this._frameLoopId = null;
        }
    }

    /**
     * 将指针事件的 client 坐标转为相对主画布左上角的 CSS 像素（与 {@link Map2D.unproject} 一致）。
     *
     * @param ev - 鼠标或滚轮事件
     * @returns [x, y]
     */
    private _getPointerCanvasPoint(ev: MouseEvent | WheelEvent): [number, number] {
        const rect = this._canvas.getBoundingClientRect();
        return [ev.clientX - rect.left, ev.clientY - rect.top];
    }

    /**
     * 派发普通指针事件，并只对实际命中的图层派发复合事件。
     * 当既无顶层订阅也无 `type:layerId` 图层订阅时直接短路，避免高频拖拽期间
     * 触发冗余 `getBoundingClientRect()` 与 `unproject()`。
     *
     * @param type - 事件名
     * @param ev - 底层 DOM 事件
     * @param precomputedPoint - 调用方已换算好的画布 CSS 像素坐标（避免同事件重复回流）
     */
    private _emitPointerEvent(
        type: MapEventType,
        ev: MouseEvent | WheelEvent,
        precomputedPoint?: [number, number],
    ): void {
        if (this._destroyed || !this._emitter.hasAnyForType(type)) {
            return;
        }
        const point = precomputedPoint ?? this._getPointerCanvasPoint(ev);
        const lngLat = this.unproject(point);
        const mouseEv: MapMouseEvent = {
            type,
            target: this,
            lngLat,
            point,
            originalEvent: ev,
            preventDefault: () => ev.preventDefault(),
        };
        this._emitter.emit(type, mouseEv);
        if (!this._destroyed) this._pickLayerEvent?.(mouseEv);
        if (this._destroyed || !this._circleLayers.size) return;

        // 只读最近一次成功绘制的命中数据。遍历快照，允许监听器移除或重排图层。
        for (const id of this._layerOrder.slice().reverse()) {
            const key = `${type}:${id}`;
            const layer = this._circleLayers.get(id);
            if (!layer?.visible || !this._layers.get(id)?.visible || !this._emitter.has(key)) continue;
            const features = layer.pickCircles(point);
            if (features.length) this._emitter.emit(key, { ...mouseEv, features });
        }
    }

    /**
     * 控制平移、定位和动画终点的纬度范围。地球子类可放开墨卡托纬度限制。
     * @param center - 已验证的经纬度，单位为度
     * @returns 归一化后的新中心
     * @example this._normalizeCenter([181, 52])
     * @stability internal
     */
    protected _normalizeCenter(center: [number, number]): [number, number] {
        return normalizedCenter(center);
    }

    /**
     * 返回真实地面命中，透视子类允许射线落在天空。
     * @param point - 画布 CSS 像素坐标
     * @returns 经纬度（度）或无交点
     * @example this._unprojectGround([100, 80])
     * @stability internal
     */
    protected _unprojectGround(point: [number, number]): [number, number] | null {
        return this.unproject(point);
    }

    /**
     * 将地面交点对齐到移动后的指针。透视子类可按自己的地表模型求解。
     * @param anchor - 手势开始前的经纬度，天空为 null
     * @param point - 目标像素，单位 CSS px
     * @param _previous - 上一帧指针位置，供球外拖动使用
     * @returns 新中心，无法命中平面时不平移
     * @example this._alignGround([121, 31], [120, 40], [115, 45])
     * @stability internal
     */
    protected _alignGround(anchor: [number, number] | null, point: [number, number],
        _previous: [number, number]): [number, number] | null {
        const after = this._unprojectGround(point);
        return anchor && after ? this._projection.align(this._center, this._zoom, anchor, after) : null;
    }

    /**
     * 将缩放及平移作为一次手势处理，避免双指中点和缩放分别触发两次相机更新。
     * @param previous - 上一指针或触摸中点，单位 CSS px
     * @param point - 目标位置，单位 CSS px
     * @param requestedZoom - 未钳制的目标缩放，默认沿用当前级别
     * @example this._applyGesture([100, 80], [120, 80], 4)
     * @stability internal
     */
    protected _applyGesture(previous: [number, number], point: [number, number], requestedZoom = this._zoom): void {
        if (this._destroyed || !Number.isFinite(requestedZoom) ||
            !point.every(Number.isFinite) || !previous.every(Number.isFinite)) return;
        const zoom = clampZoom(requestedZoom, this._minZoom, this._maxZoom);
        const zoomed = zoom !== this._zoom;
        if (!zoomed && previous[0] === point[0] && previous[1] === point[1]) return;

        // 先从旧视图求交，再让投影实现按新缩放级别反求中心。只有最终姿态对外可见。
        const anchor = this._unprojectGround(previous);
        this._zoom = zoom;
        const aligned = this._alignGround(anchor, point, previous);
        if (aligned) this._center = aligned;
        if (zoomed) this._emitZoomEvents();
        else if (aligned) this._emitBase('move', { type: 'move', target: this });
    }

    /**
     * 子类可覆写此钩子，在组合键手势（如 2.5D/3D 中 Ctrl + 左键倾斜旋转）按下时
     * 抑制基类左键平移，避免同一次拖拽同时触发平移与倾斜。
     *
     * @param _event - 画布上按下的鼠标事件
     * @returns 返回 `true` 时基类不启动左键平移
     * @example protected override _shouldSuppressLeftDragPan(e: MouseEvent): boolean { return e.ctrlKey; }
     * @stability internal
     */
    protected _shouldSuppressLeftDragPan(_event: MouseEvent): boolean {
        return false;
    }

    /**
     * 左键拖拽开始生命周期钩子，供 3D 子类取消残留惯性并初始化速度采样。
     * @example protected override _onDragPanStart(): void { this.cancelInertia(); }
     * @stability internal
     */
    protected _onDragPanStart(): void {}

    /**
     * 左键拖拽移动生命周期钩子，供 3D 子类采样实时屏幕拖拽速度。
     * @param _previous - 上一次指针画布坐标（CSS px）
     * @param _point - 当前指针画布坐标（CSS px）
     * @param _timestampMs - 当前单调时间戳（ms）
     * @example protected override _onDragPanMove(prev, curr, now): void {}
     * @stability internal
     */
    protected _onDragPanMove(
        _previous: readonly [number, number],
        _point: readonly [number, number],
        _timestampMs: number,
    ): void {}

    /**
     * 左键拖拽结束生命周期钩子，供 3D 子类触发 Cesium 风格指数衰减惯性滑行。
     * @param _point - 松手时的最后指针画布坐标（CSS px）
     * @param _timestampMs - 松手单调时间戳（ms）
     * @example protected override _onDragPanEnd(last, now): void {}
     * @stability internal
     */
    protected _onDragPanEnd(_point: readonly [number, number], _timestampMs: number): void {}

    /**
     * 绑定画布与窗口上的指针/滚轮监听：拖拽平移、滚轮缩放、双击放大，并派发 MapMouseEvent。
     * 受 {@link Map2DOptions.interactive} / dragPan / scrollZoom / doubleClickZoom 控制。
     */
    private _installInteractionHandlers(): void {
        if (this._interactionCleanup !== null) {
            return;
        }
        const opts = this._options;
        if (opts.interactive === false) {
            return;
        }

        const canvas = this._canvas;
        const dragPan = opts.dragPan !== false;
        const scrollZoom = opts.scrollZoom !== false;
        const doubleClickZoom = opts.doubleClickZoom !== false;

        canvas.style.touchAction = 'none';

        const onWindowMouseMove = (e: MouseEvent): void => {
            if (!this._dragPanActive || this._lastDragPoint === null || this._destroyed) {
                return;
            }
            const previous = this._lastDragPoint;
            const p = this._getPointerCanvasPoint(e);
            this._applyGesture(previous, p);
            this._onDragPanMove(previous, p, performance.now());
            // 即便射线移出地面，也让下一次移动从最新位置开始。
            this._lastDragPoint = p;
            this._emitPointerEvent('mousemove', e, p);
        };

        const onWindowMouseUp = (e: MouseEvent): void => {
            window.removeEventListener('mousemove', onWindowMouseMove);
            window.removeEventListener('mouseup', onWindowMouseUp);
            if (this._destroyed) {
                return;
            }
            const lastPoint = this._lastDragPoint;
            const wasActive = this._dragPanActive;
            this._dragPanActive = false;
            this._lastDragPoint = null;
            if (wasActive) {
                if (lastPoint !== null) {
                    this._onDragPanEnd(lastPoint, performance.now());
                }
                this._emitPointerEvent('mouseup', e);
            }
        };

        const onCanvasMouseDown = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            if (e.button !== 0) {
                return;
            }
            const p = this._getPointerCanvasPoint(e);
            if (dragPan && !this._shouldSuppressLeftDragPan(e)) {
                this._dragPanActive = true;
                this._lastDragPoint = p;
                this._onDragPanStart();
                window.addEventListener('mousemove', onWindowMouseMove);
                window.addEventListener('mouseup', onWindowMouseUp);
            }
            this._emitPointerEvent('mousedown', e, p);
        };

        const onCanvasMouseMove = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            if (this._dragPanActive) {
                return;
            }
            this._emitPointerEvent('mousemove', e);
        };

        const onCanvasMouseUp = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            if (this._dragPanActive) {
                return;
            }
            this._emitPointerEvent('mouseup', e);
        };

        const onCanvasClick = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            this._emitPointerEvent('click', e);
        };

        const onCanvasDblClick = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            this._emitPointerEvent('dblclick', e);
            if (!doubleClickZoom) {
                return;
            }
            e.preventDefault();
            const p = this._getPointerCanvasPoint(e);
            this._applyGesture(p, p, this._zoom + 1);
        };

        const wheelOpts: AddEventListenerOptions = { passive: false };
        const onWheel = (e: WheelEvent): void => {
            if (this._destroyed) {
                return;
            }
            if (scrollZoom) {
                e.preventDefault();
                const levelsPerPixel = 0.001;
                const point = this._getPointerCanvasPoint(e);
                this._applyGesture(point, point, this._zoom - e.deltaY * levelsPerPixel);
            }
            this._emitPointerEvent('wheel', e);
        };

        const onContextMenu = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            this._emitPointerEvent('contextmenu', e);
        };

        const onMouseEnter = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            this._emitPointerEvent('mouseenter', e);
        };

        const onMouseLeave = (e: MouseEvent): void => {
            if (this._destroyed) {
                return;
            }
            if (this._dragPanActive) {
                return;
            }
            this._emitPointerEvent('mouseleave', e);
        };

        canvas.addEventListener('mousedown', onCanvasMouseDown);
        canvas.addEventListener('mousemove', onCanvasMouseMove);
        canvas.addEventListener('mouseup', onCanvasMouseUp);
        canvas.addEventListener('click', onCanvasClick);
        canvas.addEventListener('dblclick', onCanvasDblClick);
        canvas.addEventListener('wheel', onWheel, wheelOpts);
        canvas.addEventListener('contextmenu', onContextMenu);
        canvas.addEventListener('mouseenter', onMouseEnter);
        canvas.addEventListener('mouseleave', onMouseLeave);

        this._interactionCleanup = (): void => {
            canvas.removeEventListener('mousedown', onCanvasMouseDown);
            canvas.removeEventListener('mousemove', onCanvasMouseMove);
            canvas.removeEventListener('mouseup', onCanvasMouseUp);
            canvas.removeEventListener('click', onCanvasClick);
            canvas.removeEventListener('dblclick', onCanvasDblClick);
            canvas.removeEventListener('wheel', onWheel, wheelOpts);
            canvas.removeEventListener('contextmenu', onContextMenu);
            canvas.removeEventListener('mouseenter', onMouseEnter);
            canvas.removeEventListener('mouseleave', onMouseLeave);
            window.removeEventListener('mousemove', onWindowMouseMove);
            window.removeEventListener('mouseup', onWindowMouseUp);
            this._dragPanActive = false;
            this._lastDragPoint = null;
        };
    }

    /**
     * 解绑交互监听（在 {@link Map2D.remove} 中调用）。
     */
    private _teardownInteractionHandlers(): void {
        if (this._interactionCleanup !== null) {
            this._interactionCleanup();
            this._interactionCleanup = null;
        }
    }

    /**
     * 计算 2D 正交投影相机状态。
     * 使用相机相对坐标系——世界坐标减去相机中心，使顶点值趋近 0，
     * 保证 float32 在高缩放级别下的精度。
     * Map25D 子类覆盖此方法以生成透视投影矩阵。
     *
     * @param _forCoverage 是否用于初步调度。正交视图的覆盖相机与绘制相机相同。
     * @returns CameraState 快照
     * @example this._computeCameraState(true)
     * @stability internal
     */
    protected _computeCameraState(_forCoverage = false): CameraState {
        const rect = this._canvas.getBoundingClientRect();
        const w = Math.max(1, rect.width);
        const h = Math.max(1, rect.height);

        // 正交投影矩阵（相机相对坐标系）
        // X: [-w/2, w/2] → [-1, 1]
        // Y: [-h/2, h/2] → [1, -1]（Y 轴翻转：世界像素 Y↓，裁剪空间 Y↑）
        // Z: 常量 0.5（2D 无深度变化）
        const vpMatrix = new Float32Array(16);
        vpMatrix[0] = 2 / w;        // column 0, row 0
        vpMatrix[5] = -2 / h;       // column 1, row 1
        vpMatrix[10] = 0.5;         // column 2, row 2 (Z scale)
        vpMatrix[14] = 0.5;         // column 3, row 2 (Z translate)
        vpMatrix[15] = 1;           // column 3, row 3

        // 投影矩阵（与 vpMatrix 相同，因为视图矩阵是单位阵）
        const projectionMatrix = new Float32Array(vpMatrix);

        // 视图矩阵 = 单位矩阵（相机相对坐标系下相机在原点）
        const viewMatrix = new Float32Array(16);
        viewMatrix[0] = 1; viewMatrix[5] = 1; viewMatrix[10] = 1; viewMatrix[15] = 1;

        // 逆 VP 矩阵
        const inverseVPMatrix = new Float32Array(16);
        inverseVPMatrix[0] = w / 2;
        inverseVPMatrix[5] = -h / 2;
        inverseVPMatrix[10] = 2;
        inverseVPMatrix[14] = -1;
        inverseVPMatrix[15] = 1;

        // 相机位置（世界像素坐标——用于 LOD / fog 等）
        const worldSize = 512 * Math.pow(2, this._zoom);
        const cLat = clampLatitude(this._center[1]);
        const latRad = cLat * Math.PI / 180;
        const cpx = ((this._center[0] + 180) / 360) * worldSize;
        const cpy = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * worldSize;

        const position = new Float32Array([cpx, cpy, 0]);

        return {
            center: [this._center[0], this._center[1]],
            zoom: this._zoom,
            bearing: this._bearing,
            pitch: this._pitch,
            viewMatrix,
            projectionMatrix,
            vpMatrix,
            inverseVPMatrix,
            position,
            altitude: 40075016.686 / (Math.pow(2, this._zoom) * 512),
            fov: Math.PI / 4,
            roll: 0,
        };
    }

    /**
     * 单帧渲染：计算相机→更新图层→创建渲染通道→编码绘制命令→提交 GPU。
     */
    protected _encodeScene?: (dt: number, now: number) => void;
    /** Retire a derived scene graph before the underlying resource scope. */
    protected _releaseFrameOwner?: () => void;
    /** Forward layer events to a derived asynchronous feature picker. */
    protected _pickLayerEvent?: (event: MapMouseEvent) => void;

    private _renderFrame(): void {
        if (this._device === null || this._gpuContext === null || this._depthManager === null || this._destroyed) {
            return;
        }

        // 计算帧间隔
        const now = performance.now();
        const deltaTime = Math.min((now - this._lastFrameTime) / 1000, 0.1);
        this._lastFrameTime = now;

        // 更新画布尺寸
        const maxPR = this._options.maxPixelRatio ?? 2;
        this._resizeCanvasInternal(maxPR);

        // 重新配置 context（尺寸可能变了）
        const cw = this._canvas.width;
        const ch = this._canvas.height;
        if (cw === 0 || ch === 0) {
            return;
        }

        // prerender 可同步跳转或移除地图。回调完成后再取视角，保证调度与绘制覆盖同一中心。
        this._emitBase('prerender', { type: 'prerender', target: this });
        if (this._destroyed) { return; }
        if (this._encodeScene) {
            this._encodeScene(deltaTime, now);
            return;
        }
        this._cameraState = this._computeCameraState(true);

        // 更新所有图层
        for (const layerInstance of this._layerInstances.values()) {
            if (layerInstance.visible) {
                layerInstance.onUpdate(deltaTime, this._cameraState);
            }
        }

        // 获取当前帧的 swap chain 纹理
        let currentTexture: GPUTexture;
        try {
            currentTexture = this._gpuContext.getCurrentTexture();
        } catch {
            return;
        }
        const textureView = currentTexture.createView();

        // 创建命令编码器
        const encoder = this._device.createCommandEncoder();
        // 帧更新期提交的 staging 写入必须先于使用这些缓冲的绘制。
        const pool = this._renderScope?.services.bufferPool;
        const staged = pool && pool.stats.stagingUsed > 0;
        if (staged) pool.encodeStagingCopies(encoder);

        // 深度纹理：按 canvas 像素尺寸按需创建（供 2.5D 透视 reversed-Z 深度测试使用）
        const targetW = currentTexture.width;
        const targetH = currentTexture.height;
        if (
            this._depthTexture === null ||
            this._depthTexture.width !== targetW ||
            this._depthTexture.height !== targetH
        ) {
            // Prepare the replacement before releasing the previously submitted frame's target.
            const replacement = this._depthManager.createDepthTexture(targetW, targetH);
            if (this._depthTexture) this._depthManager.releaseDepthTexture(this._depthTexture);
            this._depthTexture = replacement;
        }

        // 开始渲染通道（清除为深色背景）
        // 注意：Camera25D 使用 reversed-Z，远平面 clip.z=0、近平面 clip.z=1；
        // 因此 depth 清除值为 0，CesiumTerrainLayer 使用 depthCompare='greater-equal'
        const pass = encoder.beginRenderPass({
            colorAttachments: [{
                view: textureView,
                loadOp: 'clear',
                storeOp: 'store',
                clearValue: { r: 0.06, g: 0.08, b: 0.12, a: 1.0 },
            }],
            depthStencilAttachment: {
                view: this._depthTexture.view,
                depthLoadOp: 'clear',
                depthClearValue: this._depthManager.clearDepthValue,
                depthStoreOp: 'store',
            },
        });

        // 所有图层已在 onUpdate 登记需求。先统一推进 2.5D 网格，再让整张地图
        // 使用同一帧的高度求最终 VP，避免相机抢先于渲染中的高程过渡。
        if (this._usesUnifiedTerrain()) {
            let prepared = false;
            for (const layer of this._layerInstances.values()) {
                if (layer.type !== 'raster' || !layer.visible) { continue; }
                if ((layer as RasterTileLayer).prepareTerrainFrame?.(pass, this._cameraState, now)) { prepared = true; }
            }
            if (prepared) { this._cameraState = this._computeCameraState(); }
        }

        // 编码所有可见图层的绘制命令
        for (const id of this._layerOrder) {
            const layerInstance = this._layerInstances.get(id);
            const layerEntry = this._layers.get(id);
            if (layerInstance !== undefined && layerEntry !== undefined && layerEntry.visible) {
                layerInstance.encode(pass, this._cameraState);
            }
        }

        pass.end();

        // 提交 GPU 命令
        this._device.queue.submit([encoder.finish()]);
        if (staged) pool.advanceStagingRing();

        this._emitBase('postrender', { type: 'postrender', target: this });
        this._emitBase('render', { type: 'render', target: this });
    }

    /**
     * 解析容器为 HTMLElement。
     *
     * @param container - 选择器或元素
     * @returns 容器元素
     */
    private _resolveContainer(container: string | HTMLElement): HTMLElement {
        if (typeof container === 'string') {
            const el = document.querySelector(container);
            if (el === null || !(el instanceof HTMLElement)) {
                throw new GeoForgeError(
                    GeoForgeErrorCode.CONFIG_INVALID_CONTAINER,
                    `容器选择器未匹配到 HTMLElement: ${container}`,
                    { selector: container },
                );
            }
            return el;
        }
        if (!(container instanceof HTMLElement)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_CONTAINER,
                'container 必须是 HTMLElement',
            );
        }
        return container;
    }

    /**
     * 使用初始 bounds 设置 center/zoom（瞬时）。
     *
     * @param bounds - 地理包围盒
     */
    private _applyInitialBounds(bounds: BBox2D): void {
        const { center, zoom } = this._fitView(bounds);
        this._center = center;
        this._zoom = zoom;
    }

    /**
     * 根据容器尺寸设置 canvas 像素尺寸与 CSS 尺寸。
     *
     * @param maxPixelRatio - DPR 上限
     */
    private _resizeCanvasInternal(maxPixelRatio: number): void {
        const rect = this._container.getBoundingClientRect();
        const cssW = Math.max(1, Math.floor(rect.width));
        const cssH = Math.max(1, Math.floor(rect.height));
        const dpr = Math.min(
            typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
                ? window.devicePixelRatio
                : 1,
            maxPixelRatio,
        );
        const bufW = Math.max(1, Math.floor(cssW * dpr));
        const bufH = Math.max(1, Math.floor(cssH * dpr));
        // Writing canvas.width also resets an unchanged presentation surface.
        // Preserve the last submitted image during request-render idle periods.
        if (this._canvas.width !== bufW) this._canvas.width = bufW;
        if (this._canvas.height !== bufH) this._canvas.height = bufH;
        if (this._canvas.style.width !== `${cssW}px`) this._canvas.style.width = `${cssW}px`;
        if (this._canvas.style.height !== `${cssH}px`) this._canvas.style.height = `${cssH}px`;
    }

    /**
     * 派发基础 MapEvent（无指针字段）。
     *
     * @param type - 事件类型
     * @param ev - 事件对象
     */
    protected _emitBase(type: MapEventType, ev: MapEvent): void {
        this._emitter.emit(type, ev);
        const layerKeys = this._layerEventKeys(type);
        for (const lk of layerKeys) {
            this._emitter.emit(lk, ev);
        }
    }

    /**
     * 枚举与图层绑定的内部事件键（`type:layerId`）。
     *
     * @param type - 事件类型
     * @returns 键列表
     */
    private _layerEventKeys(type: MapEventType): string[] {
        const keys: string[] = [];
        for (const id of this._layerOrder) {
            keys.push(`${type}:${id}`);
        }
        return keys;
    }

    /**
     * 取消进行中的相机动画。
     */
    private _cancelAnimations(): void {
        if (this._animFrameId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this._animFrameId);
        }
        this._animFrameId = null;
        this._moving = false;
        this._zooming = false;
    }

    /**
     * 返回初始化 Promise。
     *
     * @returns ready Promise
     *
     * @example
     * await map.ready();
     */
    public ready(): Promise<void> {
        return this._ready;
    }

    /**
     * 获取当前地图中心。
     *
     * @returns [lng, lat] 度
     *
     * @example
     * const c = map.getCenter();
     */
    public getCenter(): [number, number] {
        this._ensureAlive();
        return [this._center[0], this._center[1]];
    }

    /**
     * 设置地图中心；可选动画。
     *
     * @param center - 目标中心
     * @param options - 动画参数
     * @returns this
     *
     * @example
     * map.setCenter([10, 20], { duration: 300 });
     */
    public setCenter(center: [number, number], options?: AnimationOptions): this {
        this._ensureAlive();
        if (!assertValidLngLat(center)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'setCenter 收到非法经纬度',
                { center },
            );
        }
        const duration = options?.duration ?? 0;
        if (!Number.isFinite(duration) || duration < 0) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'duration 必须为非负有限数',
                { duration },
            );
        }
        if (duration === 0) {
            this._center = this._normalizeCenter(center);
            this._emitBase('move', { type: 'move', target: this });
            return this;
        }
        this._animateCameraTo(
            { center: this._normalizeCenter(center), zoom: this._zoom, bearing: this._bearing, pitch: this._pitch },
            duration,
            options?.easing ?? DEFAULT_EASING_FN,
            false,
        );
        return this;
    }

    /**
     * 获取当前缩放级别。
     *
     * @returns zoom
     */
    public getZoom(): number {
        this._ensureAlive();
        return this._zoom;
    }

    /**
     * 设置缩放级别；可选动画。
     *
     * @param zoom - 目标 zoom
     * @param options - 动画参数
     * @returns this
     */
    public setZoom(zoom: number, options?: AnimationOptions): this {
        this._ensureAlive();
        const z = clampZoom(zoom, this._minZoom, this._maxZoom);
        const duration = options?.duration ?? 0;
        if (!Number.isFinite(duration) || duration < 0) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'duration 必须为非负有限数',
                { duration },
            );
        }
        if (duration === 0) {
            this._zoom = z;
            this._emitZoomEvents();
            return this;
        }
        this._animateCameraTo(
            { center: this._center, zoom: z, bearing: this._bearing, pitch: this._pitch },
            duration,
            options?.easing ?? DEFAULT_EASING_FN,
            true,
        );
        return this;
    }

    /**
     * 派发缩放相关事件序列（start/zoom/end）。
     */
    private _emitZoomEvents(): void {
        this._emitBase('zoom', { type: 'zoom', target: this });
        this._emitBase('move', { type: 'move', target: this });
    }

    /**
     * 获取当前视口的地理包围盒。跨日期线时东界可大于 180°，西界可小于 -180°。
     * @stability stable
     * @example map.getBounds()
     *
     * @returns BBox2D
     */
    public getBounds(): BBox2D {
        this._ensureAlive();
        const rect = this._canvas.getBoundingClientRect();
        const cssW = Math.max(1, rect.width);
        const cssH = Math.max(1, rect.height);
        return this._projection.bounds(this._center, this._zoom, cssW, cssH);
    }

    /**
     * 将视图适配到给定 bounds（可选动画）。
     * @stability stable
     * @example map.setBounds(bounds)
     *
     * @param bounds - 目标范围
     * @param options - padding 与 duration
     * @returns this
     */
    public setBounds(bounds: BBox2D, options?: { padding?: PaddingOptions; duration?: number }): this {
        return this.fitBounds(bounds, options);
    }

    /**
     * 将画布尺寸及用户约束转换为相机包可用的布局参数。
     * @param bounds - 目标经纬度范围
     * @param padding - 四边 CSS 间距
     * @param maxZoom - 此次适配允许的最大缩放
     * @returns 可立即应用或作为动画终点的视图
     * @example this._fitView(bounds, { left: 100 })
     */
    protected _fitView(bounds: BBox2D, padding?: PaddingOptions, maxZoom = this._maxZoom):
        { center: [number, number]; zoom: number } {
        const pad = normalizePadding(padding);
        if (!Number.isFinite(maxZoom) || Object.values(pad).some(v => !Number.isFinite(v) || v < 0)) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '无效的视口边距或缩放上限', { padding, maxZoom });
        }

        // 使用与 project 相同的 CSS 坐标系，初始化阶段画布可能尚未获得布局尺寸。
        const rect = this._canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width || this._container.clientWidth);
        const height = Math.max(1, rect.height || this._container.clientHeight);
        const view = this._projection.fit(bounds, width - pad.left - pad.right, height - pad.top - pad.bottom,
            (pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2, this._minZoom,
            clampZoom(maxZoom, this._minZoom, this._maxZoom));
        if (!view) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '目标范围或可用视口无效', { bounds, padding });
        }
        return view;
    }

    /**
     * 飞行动画至目标视图（MVP：等价于平滑插值，忽略 curve 高度）。
     *
     * @param options - FlyToOptions
     * @returns this
     */
    public flyTo(options: FlyToOptions): this {
        this._ensureAlive();
        const duration = options.duration ?? DEFAULT_FLIGHT_DURATION_MS;
        if (!Number.isFinite(duration) || duration < 0) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'flyTo duration 非法',
                { duration },
            );
        }
        const targetCenter = options.center ?? this._center;
        if (!assertValidLngLat(targetCenter)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'flyTo center 非法',
                { center: targetCenter },
            );
        }
        const targetZoom = options.zoom !== undefined
            ? clampZoom(options.zoom, this._minZoom, this._maxZoom)
            : this._zoom;
        const targetBearing = options.bearing ?? this._bearing;
        const targetPitch = options.pitch ?? this._pitch;
        if (!Number.isFinite(targetBearing) || !Number.isFinite(targetPitch)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'bearing/pitch 必须为有限数',
                { targetBearing, targetPitch },
            );
        }
        this._animateCameraTo(
            {
                center: this._normalizeCenter(targetCenter),
                zoom: targetZoom,
                bearing: this._maxPitchRadians > 0 ? targetBearing : 0,
                pitch: Math.min(this._maxPitchRadians, Math.max(0, targetPitch)),
            },
            duration,
            options.easing ?? DEFAULT_EASING_FN,
            true,
        );
        return this;
    }

    /**
     * 与 flyTo 类似；MVP 实现相同。
     *
     * @param options - FlyToOptions
     * @returns this
     */
    public easeTo(options: FlyToOptions): this {
        return this.flyTo(options);
    }

    /**
     * 瞬时跳转至目标视图（无 duration）。
     *
     * @param options - 省略 duration/easing 的 FlyToOptions
     * @returns this
     */
    public jumpTo(options: Omit<FlyToOptions, 'duration' | 'easing'>): this {
        this._ensureAlive();
        const c = options.center ?? this._center;
        if (!assertValidLngLat(c)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'jumpTo center 非法',
                { center: c },
            );
        }
        // 所有输入必须在修改相机前验证，避免部分应用失败的跳转。
        const bearing = options.bearing ?? this._bearing;
        const pitch = options.pitch ?? this._pitch;
        if (!Number.isFinite(bearing) || !Number.isFinite(pitch)) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '相机方向必须为有限数', { bearing, pitch });
        }
        this._cancelAnimations();
        this._center = this._normalizeCenter(c);
        if (options.zoom !== undefined) {
            this._zoom = clampZoom(options.zoom, this._minZoom, this._maxZoom);
        }
        // 保持正交状态与投影一致，同时让透视子类的手势和编程入口遵守同一限制。
        this._bearing = this._maxPitchRadians > 0 ? bearing : 0;
        this._pitch = Math.min(this._maxPitchRadians, Math.max(0, pitch));
        this._emitBase('move', { type: 'move', target: this });
        return this;
    }

    /**
     * 将视图适配 bounds，可选最大 zoom 与动画。
     * @stability stable
     * @example map.fitBounds(bounds, { maxZoom: 14 })
     *
     * @param bounds - 数据范围
     * @param options - padding / duration / maxZoom
     * @returns this
     */
    public fitBounds(
        bounds: BBox2D,
        options?: { padding?: PaddingOptions; duration?: number; maxZoom?: number },
    ): this {
        this._ensureAlive();
        const { center, zoom } = this._fitView(bounds, options?.padding, options?.maxZoom);
        const duration = options?.duration ?? 0;
        if (!Number.isFinite(duration) || duration < 0) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                'duration 必须为非负有限数',
                { duration },
            );
        }
        if (duration === 0) {
            this._center = center;
            this._zoom = zoom;
            this._emitBase('move', { type: 'move', target: this });
            return this;
        }
        this._animateCameraTo(
            { center, zoom, bearing: this._bearing, pitch: this._pitch },
            duration,
            DEFAULT_EASING_FN,
            true,
        );
        return this;
    }

    /**
     * 停止当前相机动画。
     *
     * @returns this
     */
    public stop(): this {
        this._ensureAlive();
        this._cancelAnimations();
        this._emitBase('moveend', { type: 'moveend', target: this });
        this._emitBase('zoomend', { type: 'zoomend', target: this });
        return this;
    }

    /**
     * 是否处于平移/飞行动画中。
     *
     * @returns moving
     */
    public isMoving(): boolean {
        this._ensureAlive();
        return this._moving;
    }

    /**
     * 是否处于缩放动画中。
     *
     * @returns zooming
     */
    public isZooming(): boolean {
        this._ensureAlive();
        return this._zooming;
    }

    /**
     * 插值相机动画（单 rAF 时间线）。
     *
     * @param target - 目标状态
     * @param durationMs - 时长
     * @param easing - 缓动
     * @param zooming - 是否视为缩放动画（用于 isZooming）
     */
    private _animateCameraTo(
        target: {
            center: [number, number];
            zoom: number;
            bearing: number;
            pitch: number;
        },
        durationMs: number,
        easing: (t: number) => number,
        zooming: boolean,
    ): void {
        this._cancelAnimations();
        const startCenter: [number, number] = [this._center[0], this._center[1]];
        // 在距离起点最近的经度副本上插值，避免跨越日期线时绕行一整圈。
        const longitudeDelta = wrapLongitude(target.center[0] - startCenter[0]);
        const startZoom = this._zoom;
        const startBearing = this._bearing;
        const startPitch = this._pitch;
        const start = typeof performance !== 'undefined' && typeof performance.now === 'function'
            ? performance.now()
            : Date.now();
        this._moving = true;
        this._zooming = zooming;
        this._emitBase('movestart', { type: 'movestart', target: this });
        if (zooming) {
            this._emitBase('zoomstart', { type: 'zoomstart', target: this });
        }
        const step = (now: number) => {
            if (this._destroyed) {
                return;
            }
            const t = durationMs === 0 ? 1 : Math.max(0, Math.min(1, (now - start) / durationMs));
            const eased = t === 1 ? 1 : easing(t);
            const k = Number.isFinite(eased) ? Math.max(0, Math.min(1, eased)) : t;
            this._center = [
                wrapLongitude(startCenter[0] + longitudeDelta * k),
                startCenter[1] + (target.center[1] - startCenter[1]) * k,
            ];
            this._zoom = startZoom + (target.zoom - startZoom) * k;
            this._bearing = startBearing + (target.bearing - startBearing) * k;
            this._pitch = startPitch + (target.pitch - startPitch) * k;
            this._emitBase('move', { type: 'move', target: this });
            if (zooming) {
                this._emitBase('zoom', { type: 'zoom', target: this });
            }
            if (t < 1) {
                this._animFrameId = requestAnimationFrame(step);
            } else {
                this._animFrameId = null;
                this._moving = false;
                this._zooming = false;
                this._center = [target.center[0], target.center[1]];
                this._zoom = clampZoom(target.zoom, this._minZoom, this._maxZoom);
                this._bearing = target.bearing;
                this._pitch = target.pitch;
                this._emitBase('moveend', { type: 'moveend', target: this });
                if (zooming) {
                    this._emitBase('zoomend', { type: 'zoomend', target: this });
                }
                this._emitBase('idle', { type: 'idle', target: this });
            }
        };
        // 零时长在当前调用完成，避免等待下一帧并杜绝零除。
        if (durationMs === 0) step(start);
        else this._animFrameId = requestAnimationFrame(step);
    }

    /**
     * 添加数据源。
     *
     * @param id - 数据源 id
     * @param source - 规格
     * @returns this
     */
    public addSource(id: string, source: SourceSpec): this {
        this._ensureAlive();
        if (id === undefined || id === null || String(id).trim() === '') {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_ID,
                '数据源 id 不能为空',
            );
        }
        if (this._sources.has(id)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_ID,
                '数据源已存在',
                { id },
            );
        }
        if (source.type === 'geojson') {
            const input = source.data ?? source.url;
            if (!input || (typeof input !== 'object' && typeof input !== 'string') ||
                (typeof input === 'string' && !input.trim())) {
                throw new GeoForgeError(GeoForgeErrorCode.SOURCE_PARSE_FAILED, 'GeoJSON 源需要数据或 URL', { id });
            }
            const record = createGeoJSONSource('geo-' + ++this._sourceSerial, input, this._requests, this._workers);
            this._geoSources.set(id, record);
            this._invalidateStartup();
            void record.ready.then(() => {
                if (this._geoSources.get(id) !== record) return;
                // 每个源只解析一次，全部样式图层借用相同的点索引。
                if (record.data) {
                    for (const layer of this._circleLayers.values()) {
                        if (layer.source === id) layer.setData(record.data);
                    }
                }
                this._emitBase('sourcedata', { type: 'sourcedata', target: this, sourceId: id });
            }, cause => {
                // 启动前的失败由 ready 统一传播，动态源不影响已正常绘制的其他图层。
                if (this._initialized && this._geoSources.get(id) === record) {
                    this._emitBase('error', { type: 'error', target: this, sourceId: id,
                        error: this._sourceError(id, cause) });
                }
            });
        }
        this._sources.set(id, source);

        // 如果有图层已引用此 source，注入 URL 模板
        for (const [layerId, entry] of this._layers) {
            if (entry.base.source === id) {
                const inst = this._layerInstances.get(layerId);
                if (inst !== undefined && typeof inst.setData === 'function') {
                    inst.setData({ tiles: source.tiles ?? [] });
                }
            }
        }

        this._emitBase('data', { type: 'data', target: this });
        return this;
    }

    /**
     * 移除数据源。
     *
     * @param id - 数据源 id
     * @returns this
     */
    public removeSource(id: string): this {
        this._ensureAlive();
        if (!this._sources.has(id)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '数据源不存在',
                { id },
            );
        }
        for (const entry of this._layers.values()) {
            if (entry.sourceId === id) {
                throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_ID, '仍有图层引用该源', { id });
            }
        }
        this._geoSources.get(id)?.dispose();
        this._geoSources.delete(id);
        this._invalidateStartup();
        this._sources.delete(id);
        const prefix = `${id.length}:${id}:`;
        for (const key of this._featureStates.keys()) {
            if (key.startsWith(prefix)) this._featureStates.delete(key);
        }
        return this;
    }

    /**
     * 获取数据源规格。
     *
     * @param id - id
     * @returns 规格或 undefined
     */
    public getSource(id: string): SourceSpec | undefined {
        this._ensureAlive();
        return this._sources.get(id);
    }

    /**
     * 添加图层。
     *
     * @param layer - LayerSpec
     * @returns this
     */
    public addLayer(layer: LayerSpec): this {
        this._ensureAlive();
        const id = layer.id;
        if (id === undefined || String(id).trim() === '') {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_ID,
                '图层 id 不能为空',
            );
        }
        if (this._layers.has(id)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_ID,
                '图层已存在',
                { id },
            );
        }
        const src = layer.source;
        if (typeof src === 'string') {
            if (!this._sources.has(src)) {
                throw new GeoForgeError(
                    GeoForgeErrorCode.CONFIG_NOT_FOUND,
                    '图层引用的数据源不存在',
                    { layerId: id, sourceId: src },
                );
            }
        }
        const layout: Record<string, unknown> = layer.layout !== undefined
            ? { ...layer.layout }
            : {};
        const paint: Record<string, unknown> = layer.paint !== undefined ? { ...layer.paint } : {};
        const filterVal = layer.filter ?? null;
        const entry: LayerRuntimeEntry = {
            base: layer,
            sourceId: typeof src === 'string' ? src : src ? id : undefined,
            layout,
            paint,
            filter: filterVal,
            visible: layout.visibility !== 'none',
        };
        if (layer.beforeId !== undefined) {
            if (layer.beforeId === id) {
                throw new GeoForgeError(
                    GeoForgeErrorCode.CONFIG_INVALID_ID,
                    'beforeId 不能与当前图层 id 相同',
                    { id },
                );
            }
            if (!this._layers.has(layer.beforeId)) {
                throw new GeoForgeError(
                    GeoForgeErrorCode.CONFIG_NOT_FOUND,
                    'beforeId 引用的图层不存在',
                    { beforeId: layer.beforeId },
                );
            }
        }
        this._layers.set(id, entry);
        if (layer.beforeId !== undefined) {
            const idx = this._layerOrder.indexOf(layer.beforeId);
            if (idx >= 0) {
                this._layerOrder.splice(idx, 0, id);
            } else {
                this._layerOrder.push(id);
            }
        } else {
            this._layerOrder.push(id);
        }

        // 创建实际 Layer 实例
        try {
            this._createLayerInstance(layer);
            this._invalidateStartup();
        } catch (error) {
            // 设备服务或图层配置失败时撤销本次注册，保留已存在的其他图层。
            this.removeLayer(id);
            if (error instanceof GeoForgeError) throw error;
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                '无法创建地图图层', { layerId: id }, error);
        }

        this._emitBase('data', { type: 'data', target: this });
        return this;
    }

    /**
     * 移除图层。
     *
     * @param id - 图层 id
     * @returns this
     */
    public removeLayer(id: string): this {
        this._ensureAlive();
        if (!this._layers.has(id)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { id },
            );
        }
        // 清理 Layer 实例
        const layerInst = this._layerInstances.get(id);
        if (layerInst !== undefined) {
            layerInst.onRemove();
            this._layerInstances.delete(id);
            this._invalidateStartup();
        }

        this._circleLayers.delete(id);
        const source = this._layers.get(id)?.sourceId;
        this._layers.delete(id);
        // 内联源仍可被其他图层按 ID 引用，不能先释放后让其余图层悬空。
        if (source !== undefined && this._inlineSources.has(source) &&
            !Array.from(this._layers.values()).some(entry => entry.sourceId === source)) {
            this.removeSource(source);
            this._inlineSources.delete(source);
        }
        const ix = this._layerOrder.indexOf(id);
        if (ix >= 0) {
            this._layerOrder.splice(ix, 1);
        }
        return this;
    }

    /**
     * 获取图层合成规格（layout/paint 为运行时拷贝）。
     *
     * @param id - 图层 id
     * @returns LayerSpec 或 undefined
     */
    public getLayer(id: string): LayerSpec | undefined {
        this._ensureAlive();
        const e = this._layers.get(id);
        if (e === undefined) {
            return undefined;
        }
        return this._layerSpecFromRuntime(e);
    }

    /**
     * 将运行时条目转换为 LayerSpec 快照。
     *
     * @param e - 运行时
     * @returns LayerSpec
     */
    private _layerSpecFromRuntime(e: LayerRuntimeEntry): LayerSpec {
        const b = e.base;
        return {
            id: b.id,
            type: b.type,
            source: b.source,
            'source-layer': b['source-layer'],
            minzoom: b.minzoom,
            maxzoom: b.maxzoom,
            filter: e.filter ?? undefined,
            layout: { ...e.layout },
            paint: { ...e.paint },
            beforeId: b.beforeId,
        };
    }

    protected _usesUnifiedTerrain(): boolean { return false; }

    /**
     * 根据 LayerSpec 创建实际的 Layer 实例。
     *
     * @param spec - 图层规格
     */
    protected _createLayerInstance(spec: LayerSpec): void {
        if (spec.type === 'circle') {
            const input = spec.source;
            const source = typeof input === 'string' ? this._sources.get(input) : input;
            if (!source || source.type !== 'geojson') {
                throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                    '圆点图层需要 GeoJSON 源', { layerId: spec.id });
            }
            const id = typeof input === 'string' ? input : spec.id;
            if (typeof input !== 'string') {
                // 内联数据也交给同一条解析链，避免渲染线程同步遍历坐标。
                this.addSource(id, source);
                this._inlineSources.add(id);
            }
            const data = this._geoSources.get(id)?.data;
            const layer = createGeoJSONLayer({
                id: spec.id, source: id, renderType: 'circle', paint: spec.paint, layout: spec.layout,
                filter: spec.filter, minzoom: spec.minzoom, maxzoom: spec.maxzoom,
                data: data ?? { type: 'FeatureCollection', features: [] },
            });
            this._circleLayers.set(spec.id, layer);
            this._layerInstances.set(spec.id, layer);
            if (this._depthManager) layer.onAdd(this._buildLayerContext(spec.id));
            return;
        }

        if (spec.type === 'raster') {
            // 获取 source 的 tile URL 模板
            const sourceId = typeof spec.source === 'string' ? spec.source : undefined;
            const sourceSpec = sourceId !== undefined ? this._sources.get(sourceId) : undefined;
            const tiles = sourceSpec?.tiles ?? [];

            const rasterLayer = createRasterTileLayer({
                id: spec.id,
                source: sourceId ?? '',
                tiles,
                tileSize: sourceSpec?.tileSize ?? 256,
                opacity: (spec.paint?.['raster-opacity'] as number | undefined) ?? 1,
                minzoom: spec.minzoom ?? 0,
                maxzoom: sourceSpec?.maxzoom ?? spec.maxzoom ?? 22,
                fadeDuration: (spec.paint?.['raster-fade-duration'] as number | undefined) ?? 300,
                projection: 'mercator',
                paint: spec.paint,
                layout: spec.layout,
            });

            this._layerInstances.set(spec.id, rasterLayer);

            // 如果 GPU 已初始化，立即 onAdd
            if (this._depthManager !== null) {
                const ctx = this._buildLayerContext(spec.id);
                rasterLayer.onAdd(ctx);
            }
        } else if (spec.type === 'cesium-terrain') {
            // Cesium quantized-mesh 地形图层
            const sourceId = typeof spec.source === 'string' ? spec.source : '';
            const sourceSpec = this._sources.get(sourceId);
            const url = typeof sourceSpec?.url === 'string' ? sourceSpec.url : '';
            if (url === '') {
                devError('[Map2D] cesium-terrain 图层缺少 source.url', { id: spec.id });
                return;
            }
            // 找出一个 raster source 作为 drape 贴图来源：
            // 优先使用 paint['terrain-drape-source'] 指定的 source；
            // 否则取第一个 type==='raster' 的 source 的 tiles[0]。
            let drapeTemplate: string | undefined;
            let drapeSourceId: string | undefined;
            const explicitDrape = spec.paint?.['terrain-drape-source'];
            if (typeof explicitDrape === 'string') {
                const rs = this._sources.get(explicitDrape);
                if (rs?.tiles && rs.tiles.length > 0) {
                    drapeTemplate = rs.tiles[0];
                    drapeSourceId = explicitDrape;
                }
            }
            if (drapeTemplate === undefined) {
                for (const [sid, s] of this._sources) {
                    if (s.type === 'raster' && s.tiles && s.tiles.length > 0) {
                        drapeTemplate = s.tiles[0];
                        drapeSourceId = sid;
                        break;
                    }
                }
            }
            const terrainLayer = (this._usesUnifiedTerrain() ? createTerrainElevationLayer : createCesiumTerrainLayer)({
                id: spec.id,
                source: sourceId,
                url,
                drapeUrlTemplate: drapeTemplate,
                exaggeration: (spec.paint?.['terrain-exaggeration'] as number | undefined) ?? 1.5,
                opacity: (spec.paint?.['terrain-opacity'] as number | undefined) ?? 1,
                maxScreenSpaceError:
                    (spec.layout?.['terrain-max-screen-space-error'] as number | undefined) ?? 4,
                lightDirection:
                    spec.paint?.['terrain-light-direction'] as [number, number, number] | undefined,
                ambient: (spec.paint?.['terrain-ambient'] as number | undefined) ?? 0.3,
                minZoom: spec.minzoom ?? 0,
                maxZoom: spec.maxzoom ?? sourceSpec?.maxzoom ?? 14,
                paint: spec.paint,
                layout: spec.layout,
            });
            this._layerInstances.set(spec.id, terrainLayer);
            if (this._depthManager !== null) {
                const ctx = this._buildLayerContext(spec.id);
                terrainLayer.onAdd(ctx);
            }
            // 2.5D uses an elevation-only service; imagery is drawn by its unified surface.
            void drapeSourceId;
        } else if (spec.type === 'terrain-drape') {
            // ── 单层地形 (Mapbox GL v3 / MapLibre 风格) ──
            const sourceId = typeof spec.source === 'string' ? spec.source : '';
            const sourceSpec = this._sources.get(sourceId);
            const rasterUrl = sourceSpec?.tiles?.[0] ?? '';
            if (rasterUrl === '') {
                devError('[Map2D] terrain-drape 图层缺少 source.tiles', { id: spec.id });
                return;
            }
            const tdLayer = createTerrainDrapeLayer({
                id: spec.id,
                rasterUrlTemplate: rasterUrl,
                rasterMaxZoom: sourceSpec?.maxzoom ?? 19,
                elevationUrl: (sourceSpec as unknown as Record<string, unknown>)?.elevationUrl as string | undefined,
                elevationMaxZoom: (sourceSpec as unknown as Record<string, unknown>)?.elevationMaxZoom as number | undefined,
                exaggeration: (spec.paint?.['terrain-exaggeration'] as number | undefined) ?? 1.5,
                opacity: (spec.paint?.['terrain-opacity'] as number | undefined) ?? 1,
                hillshadeStrength: (spec.paint?.['terrain-hillshade'] as number | undefined) ?? 0.15,
                lightDirection:
                    spec.paint?.['terrain-light-direction'] as [number, number, number] | undefined,
                minZoom: spec.minzoom ?? 0,
                maxZoom: spec.maxzoom ?? sourceSpec?.maxzoom ?? 19,
            });
            this._layerInstances.set(spec.id, tdLayer);
            if (this._depthManager !== null) {
                const ctx = this._buildLayerContext(spec.id);
                tdLayer.onAdd(ctx);
            }
        }
    }

    /**
     * 移动图层顺序。
     *
     * @param id - 图层 id
     * @param beforeId - 插入到该 id 之前；省略则置顶
     * @returns this
     */
    public moveLayer(id: string, beforeId?: string): this {
        this._ensureAlive();
        if (!this._layers.has(id)) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { id },
            );
        }
        const cur = this._layerOrder.indexOf(id);
        if (cur < 0) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层顺序表损坏',
                { id },
            );
        }
        // 在原顺序上完成全部检查，失败时保留源图层的原位置。
        if (beforeId === id) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_ID,
                'moveLayer 的 beforeId 不能与自身相同', { id });
        }
        const target = beforeId === undefined ? this._layerOrder.length : this._layerOrder.indexOf(beforeId);
        if (target < 0 || (beforeId !== undefined && !this._layers.has(beforeId))) {
            throw new GeoForgeError(GeoForgeErrorCode.CONFIG_NOT_FOUND,
                'beforeId 引用的图层不存在', { beforeId });
        }

        // 从目标之前抽走一项后，目标下标也会向前移动一位。
        this._layerOrder.splice(cur, 1);
        this._layerOrder.splice(target > cur ? target - 1 : target, 0, id);
        return this;
    }

    /**
     * 设置 layout 属性。
     *
     * @param layerId - 图层
     * @param name - 属性名
     * @param value - 属性值
     * @returns this
     */
    public setLayoutProperty(layerId: string, name: string, value: unknown): this {
        this._ensureAlive();
        const e = this._layers.get(layerId);
        if (e === undefined) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { layerId },
            );
        }
        e.layout[name] = value;
        if (name === 'visibility') e.visible = value !== 'none';
        // 同步到 Layer 实例
        const layerInst = this._layerInstances.get(layerId);
        if (layerInst !== undefined) {
            layerInst.setLayoutProperty(name, value);
        }
        this.triggerRepaint();
        return this;
    }

    /**
     * 设置 paint 属性。
     *
     * @param layerId - 图层
     * @param name - 属性名
     * @param value - 属性值
     * @returns this
     */
    public setPaintProperty(layerId: string, name: string, value: unknown): this {
        this._ensureAlive();
        const e = this._layers.get(layerId);
        if (e === undefined) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { layerId },
            );
        }
        e.paint[name] = value;
        // 同步到 Layer 实例
        const layerInst = this._layerInstances.get(layerId);
        if (layerInst !== undefined) {
            layerInst.setPaintProperty(name, value);
        }
        this.triggerRepaint();
        return this;
    }

    /**
     * 设置过滤器。
     *
     * @param layerId - 图层
     * @param filter - 表达式数组
     * @returns this
     */
    public setFilter(layerId: string, filter: FilterExpression): this {
        this._ensureAlive();
        const e = this._layers.get(layerId);
        if (e === undefined) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { layerId },
            );
        }
        this._circleLayers.get(layerId)?.setFilter(filter);
        e.filter = filter;
        this.triggerRepaint();
        return this;
    }

    /**
     * 获取过滤器副本。
     *
     * @param layerId - 图层
     * @returns 过滤器表达式；未设置时返回 `undefined`
     */
    public getFilter(layerId: string): FilterExpression | undefined {
        this._ensureAlive();
        const e = this._layers.get(layerId);
        if (e === undefined) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { layerId },
            );
        }
        return e.filter === null ? undefined : e.filter;
    }

    /**
     * 设置图层可见性。
     *
     * @param layerId - 图层
     * @param visible - 是否可见
     * @returns this
     */
    public setLayerVisibility(layerId: string, visible: boolean): this {
        this._ensureAlive();
        const e = this._layers.get(layerId);
        if (e === undefined) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { layerId },
            );
        }
        this.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
        return this;
    }

    /**
     * 获取图层可见性。
     *
     * @param layerId - 图层
     * @returns visible
     */
    public getLayerVisibility(layerId: string): boolean {
        this._ensureAlive();
        const e = this._layers.get(layerId);
        if (e === undefined) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_NOT_FOUND,
                '图层不存在',
                { layerId },
            );
        }
        return e.visible;
    }

    /**
     * 按最近编码的图形查询点或矩形覆盖的要素，自上而下返回。省略查询范围表示全视口。
     * @param pointOrBox - CSS 像素点或矩形对角点
     * @param options - 图层白名单和表达式过滤条件
     * @returns 独立的要素快照，同一图层内的多点只返回一次
     * @example await map.queryRenderedFeatures([300, 200], { layers: ['places'] })
     * @stability experimental
     */
    public async queryRenderedFeatures(
        pointOrBox?: [number, number] | [[number, number], [number, number]],
        options?: { layers?: string[]; filter?: FilterExpression },
    ): Promise<Feature[]> {
        this._ensureAlive();
        const results: Feature[] = [];
        for (let i = this._layerOrder.length - 1; i >= 0; i--) {
            const id = this._layerOrder[i];
            const layer = this._circleLayers.get(id);
            if (!layer?.visible || !this._layers.get(id)?.visible || (options?.layers && !options.layers.includes(id))) continue;
            for (const feature of layer.hitTest(pointOrBox)) {
                if (matchesGeoJSONFilter(feature, options?.filter, this._zoom)) {
                    results.push(this._featureSnapshot(feature, layer.source, id));
                }
            }
        }
        return results;
    }

    /**
     * 将底层解析和请求错误转换为地图事件的结构化错误。
     * @param id - 来源 ID
     * @param cause - 底层失败原因
     * @returns 保留原始原因的地图错误
     * @example this._sourceError('poi', cause)
     */
    private _sourceError(id: string, cause: unknown): GeoForgeError {
        const network = cause instanceof Error && 'code' in cause && cause.code === CoreErrors.TILE_LOAD_FAILED;
        return new GeoForgeError(network ? GeoForgeErrorCode.SOURCE_LOAD_FAILED : GeoForgeErrorCode.SOURCE_PARSE_FAILED,
            cause instanceof Error ? cause.message : '加载源失败', { sourceId: id }, cause);
    }

    /**
     * 等待指定 GeoJSON 源解析完成。移除后尚未结束的等待将收到 AbortError。
     * @param id - 已注册的 GeoJSON 源 ID
     * @returns 源解析完成信号
     * @example await map.whenSourceReady('places')
     * @stability experimental
     */
    public async whenSourceReady(id: string): Promise<void> {
        this._ensureAlive();
        const record = this._geoSources.get(id);
        if (!record) throw new GeoForgeError(GeoForgeErrorCode.CONFIG_NOT_FOUND, 'GeoJSON 源不存在', { id });
        try { await record.ready; }
        catch (cause) {
            if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
            throw this._sourceError(id, cause);
        }
    }

    /**
     * 同步读取最后一次解析完成的源数据，不受图层可见范围限制。
     * @param sourceId - 数据源 ID
     * @param options - 源图层和过滤表达式
     * @returns 与引擎存储隔离的要素快照
     * @example map.querySourceFeatures('places')
     * @stability experimental
     */
    public querySourceFeatures(
        sourceId: string,
        options?: { sourceLayer?: string; filter?: FilterExpression },
    ): Feature[] {
        this._ensureAlive();
        const data = this._geoSources.get(sourceId)?.data;
        if (!data || options?.sourceLayer !== undefined) return [];
        return data.features.filter(feature => matchesGeoJSONFilter(feature, options?.filter, this._zoom))
            .map(feature => this._featureSnapshot(feature, sourceId));
    }

    /**
     * 一并复制嵌套坐标、属性和状态，防止外部写入影响后续绘制。
     * @param feature - 原始要素
     * @param sourceId - 来源 ID
     * @param layerId - 可选的渲染图层
     * @returns 带来源的独立快照
     * @example this._featureSnapshot(feature, 'poi')
     */
    protected _featureSnapshot(feature: Feature, sourceId: string, layerId?: string): Feature {
        const state = feature.id == null ? undefined : this._featureStates.get(featureStateKey(sourceId, feature.id));
        return structuredClone({ ...feature, _sourceId: sourceId, ...(layerId ? { _layerId: layerId } : {}),
            ...(state ? { _state: state } : {}) });
    }

    /**
     * 设置要素状态。
     *
     * @param feature - source 与 id
     * @param state - 状态键值
     */
    public setFeatureState(
        feature: { source: string; id: string | number },
        state: Record<string, unknown>,
    ): void {
        this._ensureAlive();
        const key = featureStateKey(feature.source, feature.id);
        const prev = this._featureStates.get(key) ?? {};
        this._featureStates.set(key, { ...prev, ...state });
    }

    /**
     * 获取要素状态。
     *
     * @param feature - source 与 id
     * @returns 状态对象
     */
    public getFeatureState(feature: { source: string; id: string | number }): Record<string, unknown> {
        this._ensureAlive();
        const key = featureStateKey(feature.source, feature.id);
        const s = this._featureStates.get(key);
        return s !== undefined ? { ...s } : {};
    }

    /**
     * 移除要素状态或某键。
     *
     * @param feature - source 与 id
     * @param key - 可选状态键；省略则清除全部
     */
    public removeFeatureState(feature: { source: string; id: string | number }, key?: string): void {
        this._ensureAlive();
        const k = featureStateKey(feature.source, feature.id);
        if (key === undefined) {
            this._featureStates.delete(k);
            return;
        }
        const cur = this._featureStates.get(k);
        if (cur === undefined) {
            return;
        }
        const next = { ...cur };
        delete next[key];
        if (Object.keys(next).length === 0) {
            this._featureStates.delete(k);
        } else {
            this._featureStates.set(k, next);
        }
    }

    /**
     * 注册事件监听。
     *
     * @param type - 事件类型
     * @param a - 回调或图层 id
     * @param b - 当 a 为图层 id 时的回调
     * @returns this
     */
    public on(
        type: MapEventType,
        a: ((event: MapEvent | MapMouseEvent) => void) | string,
        b?: (event: MapMouseEvent) => void,
    ): this {
        this._ensureAlive();
        if (typeof a === 'function') {
            this._emitter.on(type, a as (ev: MapEvent | MapMouseEvent) => void);
            return this;
        }
        if (b === undefined) {
            throw new GeoForgeError(
                GeoForgeErrorCode.CONFIG_INVALID_VIEW,
                '图层事件必须提供回调',
                { type, layerId: a },
            );
        }
        const key = `${type}:${a}`;
        this._emitter.on(key, b as (ev: MapEvent | MapMouseEvent) => void);
        return this;
    }

    /**
     * 注册只触发一次的全图或指定图层事件，无命中不会消耗图层监听。
     * @param type - 事件类型
     * @param target - 全图回调或图层 ID
     * @param callback - 指定图层的回调
     * @returns 当前地图
     * @example map.once('click', 'places', onPick)
     * @stability experimental
     */
    public once(type: MapEventType, target: string | ((event: MapEvent | MapMouseEvent) => void),
        callback?: (event: MapMouseEvent) => void): this {
        this._ensureAlive();
        if (typeof target === 'function') this._emitter.once(type, target);
        else if (callback) this._emitter.once(`${type}:${target}`, callback as (event: MapEvent | MapMouseEvent) => void);
        else throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '图层事件缺少回调', { type, target });
        return this;
    }

    /**
     * 移除全图或指定图层的监听，省略回调时只清空选定的事件键。
     * @param type - 事件类型
     * @param target - 全图回调或图层 ID
     * @param callback - 指定图层的回调
     * @returns 当前地图
     * @example map.off('click', 'places', onPick)
     * @stability experimental
     */
    public off(type: MapEventType, target?: string | ((event: MapEvent | MapMouseEvent) => void),
        callback?: (event: MapMouseEvent) => void): this {
        this._ensureAlive();
        if (typeof target === 'string') {
            this._emitter.off(`${type}:${target}`, callback as ((event: MapEvent | MapMouseEvent) => void) | undefined);
        } else this._emitter.off(type, target);
        return this;
    }

    /**
     * 添加控件到地图。
     *
     * @param control - 控件实例
     * @param position - 停靠角；省略则使用控件默认
     * @returns this
     */
    public addControl(control: IControl, position?: ControlPosition): this {
        this._ensureAlive();
        if (this._controls.has(control)) {
            return this;
        }
        const pos = position ?? control.getDefaultPosition();
        const el = control.onAdd(this);
        el.style.pointerEvents = 'auto';
        this._placeControlElement(el, pos);
        this._controls.set(control, { element: el, position: pos });
        return this;
    }

    /**
     * 将控件元素放入四角之一。
     *
     * @param el - 根元素
     * @param position - 角位置
     */
    private _placeControlElement(el: HTMLElement, position: ControlPosition): void {
        el.style.position = 'absolute';
        const margin = '8px';
        if (position === 'top-right') {
            el.style.top = margin;
            el.style.right = margin;
        } else if (position === 'top-left') {
            el.style.top = margin;
            el.style.left = margin;
        } else if (position === 'bottom-right') {
            el.style.bottom = margin;
            el.style.right = margin;
        } else {
            el.style.bottom = margin;
            el.style.left = margin;
        }
        this._controlRoot.appendChild(el);
    }

    /**
     * 移除控件。
     *
     * @param control - 控件实例
     * @returns this
     */
    public removeControl(control: IControl): this {
        this._ensureAlive();
        const rec = this._controls.get(control);
        if (rec === undefined) {
            return this;
        }
        control.onRemove(this);
        rec.element.remove();
        this._controls.delete(control);
        return this;
    }

    /**
     * 是否已注册该控件。
     *
     * @param control - 控件实例
     * @returns 是否包含
     */
    public hasControl(control: IControl): boolean {
        this._ensureAlive();
        return this._controls.has(control);
    }

    /**
     * 经纬度 → 屏幕 CSS 像素坐标（相对容器左上角）。
     * 使用 Web Mercator 投影将经纬度映射到当前视口的像素位置。
     *
     * @param lngLat - [longitude, latitude]（度）
     * @returns [x, y] CSS 像素坐标
     */
    public project(lngLat: [number, number]): [number, number] {
        this._ensureAlive();
        const rect = this._canvas.getBoundingClientRect();
        const w = Math.max(1, rect.width);
        const h = Math.max(1, rect.height);
        const offset = this._projection.offset(this._center, this._zoom, lngLat);
        return [offset[0] + w / 2, offset[1] + h / 2];
    }

    /**
     * 屏幕 CSS 像素坐标 → 经纬度。
     * 将屏幕位置反投影到 Web Mercator 地理坐标。
     *
     * @param point - [x, y] CSS 像素坐标（相对容器左上角）
     * @returns [longitude, latitude]（度）
     */
    public unproject(point: [number, number]): [number, number] {
        this._ensureAlive();
        const rect = this._canvas.getBoundingClientRect();
        const w = Math.max(1, rect.width);
        const h = Math.max(1, rect.height);
        return this._projection.location(this._center, this._zoom, point[0] - w / 2, point[1] - h / 2);
    }

    /**
     * 获取主 WebGL/WebGPU 画布（此处为 2D canvas 占位）。
     *
     * @returns canvas
     */
    public getCanvas(): HTMLCanvasElement {
        this._ensureAlive();
        return this._canvas;
    }

    /**
     * 获取容器元素。
     *
     * @returns container
     */
    public getContainer(): HTMLElement {
        this._ensureAlive();
        return this._container;
    }

    /**
     * 尺寸变化后同步 canvas 缓冲（读 client 尺寸）。
     *
     * @returns this
     */
    public resize(): this {
        this._ensureAlive();
        const maxPR = this._options.maxPixelRatio ?? 2;
        this._resizeCanvasInternal(maxPR);

        // 重新配置 GPU 上下文以匹配新尺寸
        if (this._device !== null && this._gpuContext !== null) {
            this._gpuContext.configure({
                device: this._device,
                format: this._preferredFormat,
                alphaMode: 'premultiplied',
            });
        }

        this._emitBase('resize', { type: 'resize', target: this });
        return this;
    }

    /**
     * 是否已完成首次加载。
     *
     * @returns loaded
     */
    public loaded(): boolean {
        this._ensureAlive();
        return this._loaded;
    }

    /**
     * 销毁地图实例与 DOM 引用。
     */
    public remove(): void {
        if (this._destroyed || this._removing) {
            return;
        }
        this._removing = true;
        try {
            this._cancelAnimations();
            this._releaseRendering();
            this._emitBase('remove', { type: 'remove', target: this });
            for (const c of this._controls.keys()) {
                const rec = this._controls.get(c);
                if (rec !== undefined) {
                    try {
                        c.onRemove(this);
                    } catch (err) {
                        devError('[Map2D] control onRemove error', err);
                    }
                    rec.element.remove();
                }
            }
            this._controls.clear();
            this._emitter.removeAllListeners();
            this._canvas.remove();
            this._controlRoot.remove();
            this._destroyed = true;
        } finally {
            this._removing = false;
        }
    }

    /**
     * 请求重绘（MVP：派发 render 事件）。
     */
    public triggerRepaint(): void {
        if (this._destroyed) {
            return;
        }
        this._emitBase('render', { type: 'render', target: this });
    }

    /**
     * 轻量 CameraController 替身（MVP）。
     */
    public get camera(): {
        getCenter: () => [number, number];
        getZoom: () => number;
        getBearing: () => number;
        getPitch: () => number;
    } {
        this._ensureAlive();
        const self = this;
        return {
            getCenter(): [number, number] {
                return self.getCenter();
            },
            getZoom(): number {
                return self.getZoom();
            },
            getBearing(): number {
                return self._bearing;
            },
            getPitch(): number {
                return self._pitch;
            },
        };
    }

    /**
     * 渲染子系统逃生舱口——暴露 GPU 设备和上下文供高级用户直接操作。
     *
     * @returns 包含 GPU 设备和上下文的对象
     */
    public get renderer(): { device: GPUDevice | null; context: GPUCanvasContext | null; format: GPUTextureFormat } {
        this._ensureAlive();
        return {
            device: this._device,
            context: this._gpuContext,
            format: this._preferredFormat,
        };
    }

    /**
     * 场景子系统逃生舱口——暴露 Layer 实例供高级用户直接操作。
     *
     * @returns 图层实例映射的只读视图
     */
    public get scene(): { layers: ReadonlyMap<string, Layer> } {
        this._ensureAlive();
        return { layers: this._layerInstances };
    }

    /**
     * 调度子系统逃生舱口（当前暴露帧循环控制）。
     */
    public get scheduler(): { isRunning: boolean } {
        this._ensureAlive();
        return { isRunning: this._frameLoopId !== null };
    }

    /**
     * 扩展子系统逃生舱口（预留）。
     */
    public get extensions(): Record<string, unknown> {
        this._ensureAlive();
        return {};
    }

    /**
     * 确保实例仍可用；否则抛错。
     */
    protected _ensureAlive(): void {
        if (this._destroyed) {
            throw new GeoForgeError(
                GeoForgeErrorCode.MAP_DESTROYED,
                'Map2D 已销毁',
            );
        }
    }
}
