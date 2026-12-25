/**
 * @module preset-3d/globe-types
 * @description
 * Globe3D **对外选项**、**运行时状态**与 **GPU 资源聚合类型**。
 * 与 `globe-3d.ts` 中的 {@link Globe3D} 字段一一对应，子模块（`globe-gpu`、`globe-tiles` 等）仅依赖本文件与 L0 类型，不反向依赖主类。
 *
 * @stability experimental
 */

import type { GlobePointStyle, GlobeTileMesh } from '../../globe/src/index.ts';
import type { GeoForgeError, TileCoord } from '../../core/src/index.ts';
import type { InternalBus } from '../../core/src/infra/index.ts';
import type { TileSource } from '../../core/src/geo/index.ts';
import type { BufferHandle, BufferPool, TextureManager, TextureHandle, GPUUploader, GPUMemoryTracker, ShaderAssembler, PipelineCache, GlobeFrameRenderer, ShadowMapArray } from '../../gpu/src/index.ts';

/**
 * 影像成功上传并可用于绘制。继承的瓦片坐标按内部 XYZ 行号记录，TMS 只在请求 URL 翻转。
 * @stability experimental
 */
export interface GlobeImageryTileEvent extends TileCoord {
    /** 动态影像图层 ID。构造器直接配置的影像取 null。 */
    readonly layerId: string | null;
    /** 场景内单调递增的请求代次，切换数据源和清空缓存时更新。 */
    readonly generation: number;
}

/**
 * 当前源的一次加载尝试失败，主动取消和已失效的请求不发布事件。
 * @stability experimental
 */
export interface GlobeImageryTileErrorEvent extends GlobeImageryTileEvent {
    /** 包含瓦片键和重试次数的结构化错误。 */
    readonly error: GeoForgeError;
}

/**
 * 构造 {@link import('./globe-3d.ts').Globe3D} 时的选项。
 * 所有字段均为可选侧写默认值；`container` 为唯一必填。
 */
export interface Globe3DOptions {
    /** Independent CPU/GPU and command-count budgets; defaults to the runtime budget. @stability experimental */
    readonly performanceBudget?: Partial<import('../../core/src/index.ts').PerformanceBudget>;
    /** Enable actual adaptive rendering, default true; false keeps requested resolution and effects. @stability experimental */
    readonly adaptivePerformance?: boolean;
    /**
     * 挂载目标：CSS 选择器字符串或已有 `HTMLElement`。
     * 引擎在容器内创建铺满的 `HTMLCanvasElement`。
     */
    readonly container: string | HTMLElement;

    /**
     * 地形数据源（DEM）。当前稳定 Globe3D 路径不支持；显式提供会抛出 FEATURE_NOT_IMPLEMENTED。
     */
    readonly terrain?: {
        /** DEM 或 TileJSON 根 URL */
        readonly url: string;
        /** 瓦片投影方案：Web Mercator 或地理经纬格网 */
        readonly scheme?: 'webmercator' | 'geographic';
        /** DEM 编码格式（调度/解码用） */
        readonly format?: 'mapzen' | 'mapbox' | 'terrarium' | 'quantized-mesh';
        /** 高程缩放，默认 1（真实米制） */
        readonly exaggeration?: number;
        /** TMS 风格 Y 轴翻转（相对 XYZ） */
        readonly tmsFlipY?: boolean;
        /** 允许请求的最大 zoom */
        readonly maxZoom?: number;
    };

    /**
     * 影像底图（XYZ/WMTS 类瓦片）。
     */
    readonly imagery?: {
        /** XYZ 模板支持 {-y} 指定 TMS 行号；Web Mercator 可单独使用 {quadkey}，从一级开始。 */
        readonly url?: string;
        /** 方案标识；当前仅支持省略或 `xyz`，其它值会显式抛错 */
        readonly type?: string;
        /** 瓦片投影方案：Web Mercator 或地理经纬格网 */
        readonly scheme?: 'webmercator' | 'geographic';
        /** 子域轮询列表；当前不支持非空数组 */
        readonly subdomains?: string[];
        /** TMS 风格 Y 轴翻转；默认 false。true 时请求行号为 numY(z)-1-y，不翻转图像像素。 */
        readonly tmsFlipY?: boolean;
        /** 最大原生层级。{quadkey} 仅接受 1～21 的整数，默认 21；普通模板默认 24。 */
        readonly maximumLevel?: number;
        /** 影像不透明度 [0,1] */
        readonly alpha?: number;
    };

    /** Initial partial effects target; explicit fields take precedence over legacy switches. */
    readonly effects?: import('../../core/src/types/globe-effects.ts').GlobeEffectsUpdate;
    /** `false` 关闭大气 pass；默认 `true` */
    readonly atmosphere?: boolean;
    /** Enable object cascaded shadows and cloud/contact shadow consumers; default follows effects state. */
    readonly shadows?: boolean;
    /** `false` 不渲染天穹全屏背景；默认 `true` */
    readonly skybox?: boolean;
    /** Initial UTC simulation time; defaults to construction time. The Date value is copied. */
    readonly dateTime?: Date;
    /** Initial nonnegative clock rate; defaults to 1. Zero pauses simulation. */
    readonly clockMultiplier?: number;

    /**
     * 极地冰盖（Polar Cap）配置。
     * 开启后在 Web Mercator 无法覆盖的 ±85.05°→±90° 区域渲染冰盖球冠。
     * 默认开启，使用程序化 Natural Earth 风格纹理。
     */
    readonly polarCaps?: {
        /** 是否启用极地冰盖渲染；默认 `true` */
        readonly enabled?: boolean;
        /**
         * 北极纹理 URL。提供后将异步加载此纹理替代程序化纹理。
         * 纹理应为方位等距投影（中心=北极，边缘=85°N）的正方形影像。
         * 支持 PNG / JPEG / WebP。
         */
        readonly northTextureUrl?: string;
        /**
         * 南极纹理 URL。同上，中心=南极，边缘=85°S。
         */
        readonly southTextureUrl?: string;
    };
    /** 雾效。默认关闭；启用后对有限场景深度应用指数空气透视。 */
    readonly fog?: boolean;
    /** 无影像时的地球底色；当前自定义值尚不支持，显式提供会抛错 */
    readonly baseColor?: [number, number, number, number];
    /** 目标帧率限制。当前不支持；显式提供会抛出 FEATURE_NOT_IMPLEMENTED。 */
    readonly targetFrameRate?: number;
    /** MSAA。当前仅支持 `false` 或省略；`true` 会抛出 FEATURE_NOT_IMPLEMENTED。 */
    readonly antialias?: boolean;
    /** 画布 `devicePixelRatio` 上限，减轻 4K/5K 下像素填充压力 */
    readonly maxPixelRatio?: number;
    /** 左键拖拽旋转；默认 `true` */
    readonly enableRotate?: boolean;
    /** 滚轮缩放；默认 `true` */
    readonly enableZoom?: boolean;
    /** 中键调节 bearing/pitch；默认 `true` */
    readonly enableTilt?: boolean;
    /** 相机可到达的最近离地距离（米） */
    readonly minimumZoomDistance?: number;
    /** 相机可到达的最远离地距离（米） */
    readonly maximumZoomDistance?: number;
    /** 初始注视点 [经度°, 纬度°] */
    readonly center?: [number, number];
    /** 初始相机海拔（米） */
    readonly altitude?: number;
    /** 初始方位角（度），正北为 0 */
    readonly bearing?: number;
    /** 初始俯仰（度），俯视常为负 */
    readonly pitch?: number;
    /** 读屏软件用的 `canvas` `aria-label` */
    readonly accessibleTitle?: string;
}

/**
 * WGS84 点实体。省略 point 使用蓝色白边默认样式，复杂实体仍会显式拒绝。
 * @stability experimental
 */
export interface EntitySpec {
    /** 非空业务唯一 ID，省略时由引擎生成。 */
    readonly id?: string;
    /** [经度°，纬度°，椭球高米]。负高程按地表脚点判断遮挡，投影保留真实高度。 */
    readonly position: [number, number, number];
    /** 显示阶段的屏幕圆点，受视锥和椭球遮挡，不测试地形或模型深度。 */
    readonly point?: GlobePointStyle;
    /** 外部 glTF 模型，当前不支持。 */
    readonly model?: { readonly url: string; readonly scale?: number };
    /** 纹理标牌，当前不支持。 */
    readonly billboard?: { readonly image: string; readonly scale?: number };
    /** 屏幕空间文字，当前不支持。 */
    readonly label?: { readonly text: string; readonly font?: string };
}

/**
 * `addImageryLayer` 写入的运行时记录，用于切回 URL 与透明度。
 */
export interface ImageryLayerRecord {
    /** 图层 id */
    readonly id: string;
    /** 瓦片模板 URL */
    readonly url: string;
    /** 协议类型字符串 */
    readonly type: string;
    /** 瓦片矩阵投影方案 */
    readonly scheme: 'webmercator' | 'geographic';
    /** 数据源最高原生层级 */
    readonly maximumLevel: number;
    /** URL 的 {y} 是否按 TMS 从南向北编号；默认 false。 */
    readonly tmsFlipY: boolean;
    /** 不透明度 [0,1] */
    alpha: number;
}

/**
 * 单个瓦片在 CPU/GPU 侧的缓存项：纹理、bind group、加载状态。
 */
export interface CachedTile {
    /** 排队或在途请求的取消控制器，资源交给缓存或请求失败后清空。 */
    request?: AbortController;
    /** L1 纹理所有权句柄；加载中或失败时为 null。 */
    textureHandle: TextureHandle | null;
    /** 主表面 group(3) 采样器+纹理；与 `fallbackBindGroup` 布局一致 */
    bindGroup: GPUBindGroup | null;
    /** 是否已发起异步请求且尚未结束 */
    loading: boolean;
    /** 最近一次请求失败（网络/解码）；为 true 且 retryCount >= MAX 时不再重试 */
    loadError: boolean;
    /** 影像是否已上传 GPU 可供采样 */
    textureReady: boolean;
    /**
     * 已重试次数（不含首次尝试）。
     * 失败后下一次满足 `now >= retryAfter` 时由渲染循环重新发起。
     */
    retryCount: number;
    /** 下次允许重试的时间戳（performance.now() + backoff_ms），仅 loadError=true 时有意义 */
    retryAfter: number;
}

/**
 * 某一 zoom/x/y 瓦片对应的曲面网格及常驻索引缓冲。
 */
export interface CachedMesh {
    /** CPU 侧拓扑与 Float64 顶点，供每帧 `meshToRTEInto` 写入 RTE 再上传 */
    mesh: GlobeTileMesh;
    /** 索引缓冲的 L1 句柄，INDEX 用途。 */
    indexHandle: BufferHandle;
    /** RTE 交错顶点（每顶点 8×float32），每帧 `writeBuffer` 更新，不每帧 `createBuffer` */
    vertexHandle: BufferHandle;
    /** 此网格独占的 UV 参数 uniform，避免一帧多 draw 共享写入造成参数串扰 */
    tileParamsHandle: BufferHandle;
    /** 预绑定 {@link tileParamsHandle} 的 group(2) */
    tileParamsBindGroup: GPUBindGroup;
}

/**
 * 泛型 LRU 缓存——纹理类条目的通用容器。
 * @stability experimental
 */
export interface TileLRUCache<T> {
    /** 键 → 值（数值键由 tileKey() 生成） */
    readonly entries: Map<number, T>;
    /** LRU 序列（头部最旧）——存储数值键 */
    readonly lru: number[];
    /** 容量上限 */
    readonly maxSize: number;
}

/**
 * 分层缓存结构（v3）——替代旧 TileManagerState。
 * 影像/地形 GPU 纹理各自独立 LRU，网格缓存按 tileKey 跨数据源共享。
 * @stability experimental
 */
export interface TileCacheState {
    /** 影像纹理 LRU */
    readonly imagery: TileLRUCache<CachedTile>;
    /** 网格缓存。键 = tileKey(schemeId, z, x, y)。不同 scheme 通过 schemeId 区分。无 LRU。 */
    readonly mesh: Map<number, CachedMesh>;
    /** mesh 缓存上限（超出时全量清理最旧项） */
    readonly meshMaxSize: number;
    /** 当前影像图层使用的 TileSource 引用（用于 URL 构建） */
    readonly imagerySrc: import('./../../core/src/geo/tile-source.ts').TileSource | null;
}

/**
 * {@link import('./globe-3d.ts').Globe3D.renderer}  getter 返回的快照。
 */
export interface GlobeRendererStats {
    /** 上一 pass 绘制过的瓦片 draw 次数（每瓦片 1） */
    readonly tilesRendered: number;
    /** `tileCache` `Map` 当前 size */
    readonly tilesCached: number;
    /** 已就绪的影像瓦片纹理在显存中占用的估算字节数（RGBA8：width × height × 4） */
    readonly tileCacheBytes: number;
    /** Actual draw commands, including EP5 and observed bundles; dispatches are separate. */
    readonly drawCalls: number;
    /** False if externally created opaque bundles prevent an exact count. */
    readonly drawCallsComplete: boolean;
    /** Draw commands encoded by active EP5 nodes, including their intermediate passes. */
    readonly effectDrawCalls: number;
    /** CPU encoding time for the successful graph submission, in milliseconds. */
    readonly cpuEncodingTimeMs: number;
    /** Measured native render/compute duration in milliseconds; null when unavailable. */
    readonly gpuFrameTimeMs: number | null;
    /** Explicit availability of the most recent frame's GPU sample. */
    readonly gpuTimingStatus: import('../../core/src/types/render-stats.ts').GPUTimingStatus;
    /** Unavailability or readback failure reason. */
    readonly gpuTimingError: string | null;
    /** Index of the last submitted frame, -1 before first submission. */
    readonly frameIndex: number;
    /** Independent per-node statistics, including all active EP5 subpasses. */
    readonly passes: readonly import('../../core/src/types/render-stats.ts').RenderPassStats[];
    /** 上一帧 `_renderFrame`  wall time（毫秒） */
    readonly frameTimeMs: number;
}

/**
 * 极地冰盖（Polar Cap）的 GPU 资源与运行时状态。
 * 每个极（北/南）各一份，包含网格、纹理、bind group、顶点/索引缓冲。
 *
 * 生命周期：由 `createPolarCapResources` 在 bootstrap 后创建，`destroyPolarCapResources` 在 remove 时释放。
 * URL 成功后替换程序纹理；失败保留程序纹理，所有权统一由 L1 句柄表示。
 */
export interface PolarCapState {
    /** 北极冰盖 CPU 侧网格（ECEF Float64），供每帧 `meshToRTEInto` 使用 */
    northMesh: GlobeTileMesh | null;
    /** 南极冰盖 CPU 侧网格 */
    southMesh: GlobeTileMesh | null;
    /** 北极 RTE 顶点暂存数组，按网格大小一次分配并逐帧复用。 */
    northRTE: Float32Array | null;
    /** 南极 RTE 顶点暂存数组。 */
    southRTE: Float32Array | null;
    /** 北极冰盖 GPU 索引缓冲（静态上传一次，不随帧更新） */
    northIndexHandle: BufferHandle | null;
    /** 南极冰盖 GPU 索引缓冲 */
    southIndexHandle: BufferHandle | null;
    /** 北极冰盖 GPU 顶点缓冲（每帧 RTE 更新） */
    northVertexHandle: BufferHandle | null;
    /** 南极冰盖 GPU 顶点缓冲 */
    southVertexHandle: BufferHandle | null;
    /** 北极冰盖纹理（程序化或 URL 加载） */
    northTextureHandle: TextureHandle | null;
    /** 南极冰盖纹理 */
    southTextureHandle: TextureHandle | null;
    /** 北极 bind group（group3：sampler + texture，与主表面瓦片共用 layout） */
    northBindGroup: GPUBindGroup | null;
    /** 南极 bind group */
    southBindGroup: GPUBindGroup | null;
    /** 北极 URL 纹理是否正在异步加载 */
    northLoading: boolean;
    /** 南极 URL 纹理是否正在异步加载 */
    southLoading: boolean;
    /** 北极 URL 请求的身份及取消控制器，销毁或完成后为 null。 */
    northRequest: AbortController | null;
    /** 南极 URL 请求的身份及取消控制器。 */
    southRequest: AbortController | null;
    /** 北极纹理是否已就绪（程序化或 URL 加载完成） */
    northReady: boolean;
    /** 南极纹理是否已就绪 */
    southReady: boolean;
}

/**
 * 创建空的 {@link PolarCapState}，所有指针为 null、标志为 false。
 *
 * @returns 初始化后的空状态，由 `createPolarCapResources` 填充
 */
export function createEmptyPolarCapState(): PolarCapState {
    return {
        northMesh: null,
        southMesh: null,
        northRTE: null,
        southRTE: null,
        northIndexHandle: null,
        southIndexHandle: null,
        northVertexHandle: null,
        southVertexHandle: null,
        northTextureHandle: null,
        southTextureHandle: null,
        northBindGroup: null,
        southBindGroup: null,
        northLoading: false,
        southLoading: false,
        northRequest: null,
        southRequest: null,
        northReady: false,
        southReady: false,
    };
}

/**
 * 聚合 Globe3D 的 L1 所有权句柄及 L2 着色器服务，便于创建与销毁成对传递。
 * 生命周期：`_bootstrapAsync` 填充 → `remove` / `destroyGlobeGPUResources` 清空。
 */
export interface GlobeGPURefs {
    /** Monotonic revision of published scene content, including late imagery uploads. */
    sceneVersion: number;
    /** 本设备代次的 L2 着色器模块与模板服务，销毁后清除引用。 */
    shaderAssembler: ShaderAssembler | null;
    /** 本设备代次的异步管线缓存；销毁时先取消 pending 编译再释放 L1 资源。 */
    pipelineCache: PipelineCache | null;
    /** 当前生产离屏图；拥有 MRT/HDR/深度附件，销毁时先于共享 L1 服务释放。 */
    frameRenderer: GlobeFrameRenderer | null;
    /** 本设备代次的 L1 服务；托管常驻缓冲、纹理、附件及读回。 */
    resources: {
        /** 托管资源计量；缓存资源迁移后也使用同一跟踪器。 */
        memoryTracker: GPUMemoryTracker;
        /** GPU 缓冲分配与释放。 */
        bufferPool: BufferPool;
        /** GPU 纹理分配与释放。 */
        textureManager: TextureManager;
        /** GPU 上传及异步读回。 */
        uploader: GPUUploader;
        /** 实例销毁时取消尚未完成的读回。 */
        readbackAbort: AbortController;
    } | null;
    /** 生产路径借用 frameRenderer 的深度句柄；独立辅助路径由本聚合管理。 */
    depthHandle: TextureHandle | null;
    /** 当前逻辑设备；未初始化或销毁后为 `null` */
    device: GPUDevice | null;
    /** `canvas.getContext('webgpu')`；与 `device` 同时置空 */
    gpuContext: GPUCanvasContext | null;
    /** `getCurrentTexture()` 的像素格式，如 `bgra8unorm` */
    surfaceFormat: GPUTextureFormat;
    /** 与 swapchain 同尺寸的 depth attachment */
    depthTexture: GPUTexture | null;
    /** 当前 `depthTexture.width` 缓存，用于判断是否需要重建 */
    depthW: number;
    /** 当前 `depthTexture.height` */
    depthH: number;
    /** 地球瓦片 raster pipeline */
    globePipeline: GPURenderPipeline | null;
    /** 天穹全屏三角形 pipeline */
    skyPipeline: GPURenderPipeline | null;
    /** Production sky texture ABI; absent on legacy standalone gradient pipelines. */ skyTextureLayout: GPUBindGroupLayout | null;
    /** Repeat-U, clamp-V sampler for the lunar longitude/latitude map. */ skyTextureSampler: GPUSampler | null;
    /** Cached group for the published lunar map or borrowed fallback. */ skyTextureGroup: GPUBindGroup | null;
    /** Texture identity used by the cached sky group. */ skyTextureView: GPUTextureView | null;
    /** 大气加性混合 pipeline */
    atmoPipeline: GPURenderPipeline | null;
    /** 192B 相机/前帧运动 Uniform 的 L1 所有权句柄。 */
    cameraUniformHandle: BufferHandle | null;
    /** TILE_PARAMS_SIZE 字节的极区 UV/覆盖 Uniform 句柄。 */
    tileParamsHandle: BufferHandle | null;
    /** SKY_UNIFORM_SIZE 字节的天空 Uniform 句柄。 */
    skyUniformHandle: BufferHandle | null;
    /** 大气壳 CPU 网格（R×1.025） */
    atmoMesh: GlobeTileMesh | null;
    /** 大气静态索引缓冲的 L1 句柄。 */
    atmoIndexHandle: BufferHandle | null;
    /** 大气交错顶点缓冲的 L1 句柄，每帧更新 RTE 数据。 */
    atmoVertexHandle: BufferHandle | null;
    /** 瓦片与占位纹理共用的线性采样器 */
    sampler: GPUSampler | null;
    /** 1×1 纯白基础纹理的 L1 句柄；无影像时用于地表着色。 */
    fallbackHandle: TextureHandle | null;
    /** 主表面占位纹理 bind group（group3） */
    fallbackBindGroup: GPUBindGroup | null;
    /** group0：相机 */
    cameraBindGroupLayout: GPUBindGroupLayout | null;
    /** sampler + texture2d；主表面 group3，未迁移的地形原型仍使用 group1。 */
    tileBindGroupLayout: GPUBindGroupLayout | null;
    /** group2：tile params */
    tileParamsBindGroupLayout: GPUBindGroupLayout | null;
    /** 预绑 `cameraUniformHandle` */
    cameraBindGroup: GPUBindGroup | null;
    /** 预绑 `tileParamsHandle` */
    tileParamsBindGroup: GPUBindGroup | null;
    /** CSM depth-array attachment shared by the caster and receiver passes. */
    shadowMap: ShadowMapArray | null;
    /** Async-compiled depth-only caster pipeline. */
    shadowPipeline: GPURenderPipeline | null;
    /** One mat4 light-space VP uniform reused for every cascade. */
    shadowUniformHandle: BufferHandle | null;
    /** Bind group for `shadowUniformHandle`. */
    shadowBindGroup: GPUBindGroup | null;

    // ─── 地形管线（Phase 3）──────────────────────────────────

    /** 地形瓦片渲染管线（terrain_vs + terrain_fs，含 group(3) terrain data） */
    terrainPipeline: GPURenderPipeline | null;
    /** group(2): DrapingParams（跨 scheme 纹理投影参数） */
    drapingParamsHandle: BufferHandle | null;
    /** group(2) bind group layout */
    drapingBindGroupLayout: GPUBindGroupLayout | null;
    /** group(3): heightMap texture + sampler + TerrainParams uniform */
    terrainBindGroupLayout: GPUBindGroupLayout | null;
    /** 地形参数 uniform：exaggeration + heightScale + heightOffset + pad */
    terrainParamsHandle: BufferHandle | null;
    /** 地形高程纹理采样器（双线性插值） */
    terrainSampler: GPUSampler | null;
    /** 预绑 drapingParamsHandle 的 bind group */
    drapingBindGroup: GPUBindGroup | null;
}

/**
 * 返回全 `null` / 零尺寸的 {@link GlobeGPURefs}，供 `Globe3D` 字段初始化。
 *
 * @returns 可就地被 `createGlobeGPUResources` 变异的初始快照
 */
export function createEmptyGlobeGPURefs(): GlobeGPURefs {
    return {
        sceneVersion: 0,
        shaderAssembler: null,
        pipelineCache: null,
        frameRenderer: null,
        resources: null,
        depthHandle: null,
        device: null,
        gpuContext: null,
        surfaceFormat: 'bgra8unorm',
        depthTexture: null,
        depthW: 0,
        depthH: 0,
        globePipeline: null,
        skyPipeline: null,
        skyTextureLayout: null,
        skyTextureSampler: null,
        skyTextureGroup: null,
        skyTextureView: null,
        atmoPipeline: null,
        cameraUniformHandle: null,
        tileParamsHandle: null,
        skyUniformHandle: null,
        atmoMesh: null,
        atmoIndexHandle: null,
        atmoVertexHandle: null,
        sampler: null,
        fallbackHandle: null,
        fallbackBindGroup: null,
        cameraBindGroupLayout: null,
        tileBindGroupLayout: null,
        tileParamsBindGroupLayout: null,
        cameraBindGroup: null,
        tileParamsBindGroup: null,
        shadowMap: null,
        shadowPipeline: null,
        shadowUniformHandle: null,
        shadowBindGroup: null,
        terrainPipeline: null,
        drapingParamsHandle: null,
        drapingBindGroupLayout: null,
        terrainBindGroupLayout: null,
        terrainParamsHandle: null,
        terrainSampler: null,
        drapingBindGroup: null,
    };
}

/**
 * 瓦片 URL、纹理 LRU、曲面网格缓存的可变聚合（纯数据结构，无方法）。
 */
export interface TileManagerState {
    /** 当前动态图层 ID。若使用构造参数提供的影像，取 null。 */
    layerId?: string | null;
    /** 当前场景的内部事件总线。独立加载器也可以不发布事件。 */
    bus?: InternalBus;
    /** 键 `"z/x/y"` → {@link CachedTile} */
    tileCache: Map<string, CachedTile>;
    /** 当前图源确认无覆盖的四叉树瓦片 XYZ 键，独立于纹理 LRU，图源代次变化时清空。 */
    missingQuadkeys?: Set<string>;
    /** 当帧至少有一片地表实际绑定影像，填充色兜底不计入。 */
    hasVisibleImagery?: boolean;
    /** 与 `tileCache` 同步的 LRU 键序；头部最久未用 */
    tileLRU: string[];
    /** 键 `"z/x/y"` → {@link CachedMesh}（索引缓冲常驻 GPU） */
    meshCache: Map<string, CachedMesh>;
    /**
     * 当前影像图层的不可变 L0 数据源，含网格与 URL 行号约定。
     * **null = 不加载任何瓦片**（默认）——所有可见瓦片用 fallback 白纹理渲染，
     * 适合纯色地球 / 无网络环境 / 用户想自定义底图但还没设置时。
     */
    tileSource: TileSource | null;
    /** 是否启用瓦片影像加载。`false` 时 `loadTileTexture` 整个跳过，零网络/CPU 开销 */
    imageryEnabled: boolean;
    /** 切换/清空影像源时递增，使旧异步请求不能写回新缓存。 */
    requestGeneration: number;
    /**
     * 待销毁纹理列表（两阶段淘汰）。
     *
     * 当 LRU 淘汰发生在帧渲染期间时，被淘汰的纹理可能已经在本帧的
     * command encoder 里被引用。直接 `.destroy()` 会导致 submit 时引用
     * 失效（"used in submit while destroyed" 报错 → 整帧丢弃 → 黑屏）。
     *
     * 修复：本帧的淘汰只把资源**移出 Map**并 push 到此列表；
     * 在 `device.queue.submit()` 之后由 `flushPendingDestroys()` 真销毁。
     */
    pendingDestroyTextures: TextureHandle[];
    /** 待交还 L1 的缓冲句柄（网格淘汰，与纹理一样保留到提交之后）。 */
    pendingDestroyBuffers: BufferHandle[];
}

/**
 * 2D / 2.5D / 3D 视图 morph 的进度状态；由 {@link import('./globe-interaction.ts').runMorph} 写入。
 */
export interface MorphState {
    /** 是否处于插值区间（当前实现仅打标，渲染仍走 3D globe） */
    morphing: boolean;
    /** `performance.now()` 起始时间戳 */
    morphStartTime: number;
    /** 总时长（毫秒），至少 16ms */
    morphDuration: number;
    /** 目标模式 */
    morphTarget: '2d' | '25d' | '3d';
    /** 当前已生效模式；动画结束后与 `morphTarget` 一致 */
    viewMode: '2d' | '25d' | '3d';
}

/**
 * 鼠标拖拽/按键的可变状态；由 {@link import('./globe-interaction.ts').createGlobeMouseHandlers} 闭包读写。
 */
export interface GlobeInteractionState {
    /** 是否正在拖拽（左或中键） */
    isDragging: boolean;
    /**
     * 激活的键：`0` 左键平移轨道，`1` 中键旋转，` -1` 无。
     */
    dragButton: number;

    // ═══ 中键 Pivot Orbit 状态 ═══

    /**
     * pivot ECEF [x,y,z]（米）。`null` 表示未命中球面，走屏幕空间回退。
     * mouseDown 时由 `screenToGlobe` 射线求交填入；拖拽期间不变。
     * mouseUp 后保留缓冲供下次覆盖，避免不必要的 GC。
     */
    orbitPivot: Float64Array | null;

    /**
     * 相机到 pivot 的距离（米）。mouseDown 时锁定，拖拽期间不变，
     * 保证轨道运动在固定半径球壳上进行。
     */
    orbitDistance: number;

    /**
     * 累积方位角（弧度）。帧间 movementX 增量叠加。
     * bearing=0 → 相机在 pivot 正北方；bearing=π/2 → 正东方。
     */
    orbitBearing: number;

    /**
     * 累积仰角（弧度，负值=俯视）。帧间 movementY 增量叠加。
     * pitch=0 → 水平看 pivot；pitch=-π/4 → 45° 俯视 pivot。
     * 范围由 `ORBIT_PITCH_MIN` 和 `ORBIT_PITCH_MAX` 限制。
     */
    orbitPitch: number;

    /**
     * pivot 点的 ENU 基向量（ECEF 表达），mouseDown 时算一次。
     * 9 个 float：[E.x, E.y, E.z, N.x, N.y, N.z, U.x, U.y, U.z]。
     * 拖拽期间 pivot 不变 → ENU 不变 → 不重算。
     */
    orbitENU: Float64Array | null;

    /**
     * pivot 点的经度（弧度），mouseDown 时由 `computeENUBasis` 算出。
     * 用于 `applyCameraOrbit` 中 lookAt 计算。
     */
    orbitPivotLngRad: number;

    /**
     * pivot 点的纬度（弧度），mouseDown 时由 `computeENUBasis` 算出。
     * 用于 `applyCameraOrbit` 中 lookAt 计算。
     */
    orbitPivotLatRad: number;

    // ═══ 左键 spin/pan 状态 ═══

    /** 拖拽起始屏幕坐标 X（CSS 像素） */
    spinStartScreenX: number;
    /** 拖拽起始屏幕坐标 Y（CSS 像素） */
    spinStartScreenY: number;
    /** 上一帧屏幕坐标 X */
    spinLastScreenX: number;
    /** 上一帧屏幕坐标 Y */
    spinLastScreenY: number;

    /**
     * 拖拽起始点的射线-椭球交点 ECEF [x,y,z]（米）。
     * null = 起始拖拽时未命中球面。
     * mouseDown 时由 pickGlobe 填入。
     */
    spinStartECEF: Float64Array | null;

    // ═══ spin 模式标记（连续拖拽中保持模式） ═══

    /** 正在 pan3D（球面跟踪） */
    spinning: boolean;
    /** 正在 rotate3D（高空屏幕空间旋转） */
    rotating: boolean;
    /** 正在 look3D（低空自由观察） */
    looking: boolean;

    // ═══ 中键 tilt3D 状态 ═══

    /** 上一帧鼠标屏幕坐标 X（中键 tilt 用） */
    tiltLastScreenX: number;
    /** 上一帧鼠标屏幕坐标 Y（中键 tilt 用） */
    tiltLastScreenY: number;
    /** 中键拖拽起始屏幕坐标 X；terrain 双枢轴分支保持不变 */
    tiltStartScreenX: number;
    /** 中键拖拽起始屏幕坐标 Y；terrain 双枢轴分支保持不变 */
    tiltStartScreenY: number;
    /**
     * tilt 枢轴点 ECEF [x,y,z]。首次中键拖拽时 pick 屏幕中心填入，
     * 整个拖拽过程中保持不变。mouseUp 后置 null。
     */
    tiltCenter: Float64Array | null;
    /** tilt3DOnEllipsoid 模式已激活 */
    tiltOnEllipsoid: boolean;

    // ═══ 滚轮 zoom 状态（对标 Cesium SSCC handleZoom 持久状态） ═══

    /**
     * 首次滚轮时的鼠标屏幕坐标 X。`-1` 表示未初始化。
     * 对标 Cesium `_zoomMouseStart.x`。
     * 当光标移动超过阈值时重置为 -1，触发重新 pick 锚点。
     */
    zoomMouseStartX: number;

    /**
     * 首次滚轮时的鼠标屏幕坐标 Y。`-1` 表示未初始化。
     * 对标 Cesium `_zoomMouseStart.y`。
     */
    zoomMouseStartY: number;

    /**
     * 首次滚轮在光标位置 pick 的 ECEF 锚点 [x,y,z]（米）。
     * 对标 Cesium `_zoomWorldPosition`。
     * 在整个连续缩放手势中保持不变（光标不移动时复用），
     * 光标移动或 mouseDown 时重置为 null。
     * 引用当前 Globe 鼠标处理器在初始化时分配的独立缓冲；事件内零分配。
     */
    zoomWorldPosition: Float64Array | null;

    /**
     * 是否成功 pick 到缩放锚点。
     * 对标 Cesium `_useZoomWorldPosition`。
     * false 时回退到 `camera.zoomIn(distance)` 简单视线方向移动。
     */
    useZoomWorldPosition: boolean;

    /**
     * zoomOnVector 回退模式标记（低空水平视角或地下相机）。
     * 对标 Cesium `_zoomingOnVector`。
     * 为 true 时沿 camera→锚点方向做线性移动，不做旋转缩放。
     */
    zoomingOnVector: boolean;

    /**
     * 旋转缩放模式活跃标记（height < 2,000,000m）。
     * 对标 Cesium `_rotatingZoom`。
     * 控制后续帧是否继续走旋转缩放路径而非重新判断。
     */
    rotatingZoom: boolean;
}
