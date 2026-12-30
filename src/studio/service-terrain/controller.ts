/**
 * @file 单画布多源影像服务与三维地形实时热切换控制器。
 * 基于 `MapFull` 统一场景图实现：
 * - 底层常驻 `Natural Earth II` 离线矩阵，保障离线或弱网下绝不黑屏；
 * - 切换在线地图服务时后台预热新图层并等待 `whenReady()`，就绪后单帧原子替换并销毁旧图层；
 * - 切换三维地形（Quantized-Mesh 1.0 ↔ Terrarium/Mapbox Raster DEM ↔ 平滑椭球）实时替换高程源并保留夸张与山影参数。
 */

import { GeoForgeError, GeoForgeErrorCode } from '../../packages/preset-2d/src/map-2d.ts';
import type { MapFull } from '../../packages/preset-full/src/map-full.ts';
import { addLocalEarth, EARTH_LAYER } from '../../workbench-imagery.ts';
import type { StudioViewMode } from '../types.ts';
import {
  DEFAULT_IMAGERY_SERVICE_ID,
  DEFAULT_TERRAIN_SERVICE_ID,
  getImageryServicePreset,
  getTerrainServicePreset,
  resolveImageryServiceUrl,
  type ImageryServicePreset,
  type TerrainLandmarkPreset,
  type TerrainServicePreset,
} from './catalog.ts';

// ===================== 常量定义 =====================

/** 受管在线底图图层 ID 前缀，便于错误隔离与状态追踪。 */
export const MANAGED_IMAGERY_LAYER_PREFIX = 'svc-imagery-';
/** 受管地形图层 ID 前缀。 */
export const MANAGED_TERRAIN_LAYER_PREFIX = 'svc-terrain-';
/** 在线栅格底图根瓦片就绪超时阈值（毫秒）。 */
const IMAGERY_READY_TIMEOUT_MS = 20_000;
/** 地形垂直夸张允许的最大倍数。 */
const MAX_TERRAIN_EXAGGERATION = 3;
/** 默认地形垂直夸张倍数。 */
const DEFAULT_EXAGGERATION = 1.5;
/** 默认山影环境光强度。 */
const DEFAULT_HILLSHADE_AMBIENT = 0.3;

// ===================== 状态契约 =====================

/** 控制器运行阶段。 */
export type ServiceSwitchStatus = 'idle' | 'loading' | 'ready' | 'fallback' | 'error';

/** 控制器向 UI 广播的状态快照。 */
export interface ServiceTerrainState {
  /** 当前生效（或正在切换至）的栅格底图服务。 */
  readonly imagery: ImageryServicePreset;
  /** 当前实际呈现在画布上的栅格底图服务（弱网回退时可为本地离线源）。 */
  readonly renderedImagery: ImageryServicePreset;
  /** 当前生效的三维地形数据源。 */
  readonly terrain: TerrainServicePreset;
  /** 当前地形垂直夸张倍数（[0, 3]）。 */
  readonly exaggeration: number;
  /** 当前地形山影环境光强度（[0, 1]）。 */
  readonly ambient: number;
  /** 当前底图切换状态。 */
  readonly imageryStatus: ServiceSwitchStatus;
  /** 当前受管地形图层 ID（关闭地形时为 `null`）。 */
  readonly activeTerrainLayerId: string | null;
  /** 当前受管在线底图图层 ID（本地底图生效时为 `null`）。 */
  readonly activeImageryLayerId: string | null;
  /** 可选中文状态提示。 */
  readonly noticeZh?: string;
  /** 可选英文状态提示（不含 CJK 字符）。 */
  readonly noticeEn?: string;
}

/** 创建多源服务与地形切换控制器的可选配置。 */
export interface ServiceTerrainControllerOptions {
  /** 站点部署根路径（默认 `'/'`），用于解析离线 `NaturalEarthII` 路径。 */
  readonly baseUrl?: string;
  /** 初始栅格底图服务（默认 Esri 卫星影像）。 */
  readonly initialImagery?: ImageryServicePreset;
  /** 初始三维地形数据源（默认 UGIS Quantized-Mesh 1.0）。 */
  readonly initialTerrain?: TerrainServicePreset;
  /** 初始地形垂直夸张系数（默认 `1.5`）。 */
  readonly initialExaggeration?: number;
  /** 初始山影环境光强度（默认 `0.3`）。 */
  readonly initialAmbient?: number;
  /** 在线底图首瓦片超时毫秒数（默认 `20000`）。 */
  readonly readyTimeoutMs?: number;
  /** 状态变更监听回调。 */
  readonly onStateChange?: (state: ServiceTerrainState) => void;
  /** 可选双语操作日志回调。 */
  readonly onLog?: (messageZh: string, messageEn: string) => void;
}

/**
 * 判断一次 `MapFull` 错误事件是否属于受管在线服务瓦片的可恢复加载失败。
 * 用于避免单个远端瓦片超时或 404 误触发全局 GPU 致命错误弹窗。
 *
 * @param cause - `MapEvent.error` 载荷
 * @returns 属于受管服务瓦片加载失败时返回 `true`
 * @example if (isManagedServiceImageryError(e.error)) return;
 * @stability internal
 */
export function isManagedServiceImageryError(cause: unknown): boolean {
  if (!(cause instanceof GeoForgeError)) {
    return false;
  }
  if (cause.code !== GeoForgeErrorCode.SOURCE_LOAD_FAILED) {
    return false;
  }
  const layerId = cause.context?.layerId;
  return typeof layerId === 'string' && layerId.startsWith(MANAGED_IMAGERY_LAYER_PREFIX);
}

/**
 * 面向 `MapFull` 的多源地图服务与三维地形热切换控制器。
 *
 * @example
 * const controller = createServiceTerrainController(map, {
 *   baseUrl: import.meta.env.BASE_URL,
 *   onStateChange: (state) => console.log(state.imagery.id, state.terrain.id),
 * });
 * await controller.applyImagery(getImageryServicePreset('osm-standard'));
 * controller.applyTerrain(getTerrainServicePreset('aws-terrarium-dem'));
 * @stability experimental
 */
export class ServiceTerrainController {
  private readonly map: MapFull;
  private readonly baseUrl: string;
  private readonly readyTimeoutMs: number;
  private readonly onStateChange?: (state: ServiceTerrainState) => void;
  private readonly onLog?: (messageZh: string, messageEn: string) => void;
  private readonly offlinePreset: ImageryServicePreset;

  private imagery: ImageryServicePreset;
  private renderedImagery: ImageryServicePreset;
  private terrain: TerrainServicePreset;
  private exaggeration: number;
  private ambient: number;
  private imageryStatus: ServiceSwitchStatus = 'idle';
  private noticeZh?: string;
  private noticeEn?: string;

  private imagerySeq = 0;
  private terrainSeq = 0;
  private activeImageryLayerId: string | null = null;
  private activeTerrainLayerId: string | null = null;
  private pendingImageryAbort: AbortController | null = null;
  private pendingImageryLayerId: string | null = null;
  private disposed = false;

  /**
   * 构造控制器并确保离线底图矩阵已常驻场景图底层。
   *
   * @param map - 已完成 `map.ready()` 的 `MapFull` 实例
   * @param options - 初始服务与回调配置
   */
  constructor(map: MapFull, options: ServiceTerrainControllerOptions = {}) {
    this.map = map;
    this.baseUrl = options.baseUrl ?? '/';
    this.readyTimeoutMs =
      typeof options.readyTimeoutMs === 'number' && options.readyTimeoutMs > 0
        ? options.readyTimeoutMs
        : IMAGERY_READY_TIMEOUT_MS;
    this.onStateChange = options.onStateChange;
    this.onLog = options.onLog;
    this.offlinePreset = getImageryServicePreset('natural-earth-offline');

    this.imagery = options.initialImagery ?? getImageryServicePreset(DEFAULT_IMAGERY_SERVICE_ID);
    this.renderedImagery = this.offlinePreset;
    this.terrain = options.initialTerrain ?? getTerrainServicePreset(DEFAULT_TERRAIN_SERVICE_ID);
    this.exaggeration = clampNumber(
      options.initialExaggeration ?? DEFAULT_EXAGGERATION,
      0,
      MAX_TERRAIN_EXAGGERATION,
    );
    this.ambient = clampNumber(options.initialAmbient ?? DEFAULT_HILLSHADE_AMBIENT, 0, 1);

    // 若底层尚未挂载本地 Natural Earth II，立即补充以保证离线及热切换过程绝不黑屏
    if (!this.map.getLayer(EARTH_LAYER)) {
      addLocalEarth(this.map, this.baseUrl);
    }
  }

  /**
   * 获取当前控制器不可变状态快照。
   *
   * @returns 状态快照对象
   */
  public getState(): ServiceTerrainState {
    return {
      imagery: this.imagery,
      renderedImagery: this.renderedImagery,
      terrain: this.terrain,
      exaggeration: this.exaggeration,
      ambient: this.ambient,
      imageryStatus: this.imageryStatus,
      activeTerrainLayerId: this.activeTerrainLayerId,
      activeImageryLayerId: this.activeImageryLayerId,
      noticeZh: this.noticeZh,
      noticeEn: this.noticeEn,
    };
  }

  /**
   * 启动并挂载初始配置的底图服务与三维地形数据源。
   *
   * @returns 当初始底图切换流程收敛（成功或回退离线）时 resolve
   */
  public async initialize(): Promise<void> {
    if (this.disposed) return;
    this.applyTerrain(this.terrain);
    await this.applyImagery(this.imagery);
  }

  /**
   * 热切换栅格地图服务，支持快速连点竞态取消、零闪屏原子切换与弱网离线降级。
   *
   * @param service - 目标栅格服务配置（预置或自定义）
   * @returns 目标服务加载成功返回 `true`，取消或降级回退返回 `false`
   */
  public async applyImagery(service: ImageryServicePreset): Promise<boolean> {
    if (this.disposed) return false;

    // 立即中止尚未完成的上一轮底图切换，并清理其未揭示的临时预热图层
    this.abortPendingImagery();
    const seq = ++this.imagerySeq;
    this.imagery = service;

    // 离线本地 Natural Earth II：直接显示底层常驻矩阵并回收旧在线图层
    if (service.offlineReady) {
      this.showLocalEarth();
      if (this.activeImageryLayerId) {
        this.safeRemoveLayer(this.activeImageryLayerId);
        this.activeImageryLayerId = null;
      }
      this.renderedImagery = service;
      this.imageryStatus = 'ready';
      this.noticeZh = undefined;
      this.noticeEn = undefined;
      this.log(
        `已切换至本地离线底图：${service.nameZh}（${service.protocol}）`,
        `Switched to offline basemap: ${service.nameEn} (${service.protocol})`,
      );
      this.emitState();
      return true;
    }

    const abortController = new AbortController();
    this.pendingImageryAbort = abortController;
    const layerId = `${MANAGED_IMAGERY_LAYER_PREFIX}${seq}`;
    this.pendingImageryLayerId = layerId;
    const resolvedUrl = resolveImageryServiceUrl(service, this.baseUrl);

    this.imageryStatus = 'loading';
    this.noticeZh = `正在连接 ${service.nameZh}...`;
    this.noticeEn = `Connecting to ${service.nameEn}...`;
    this.emitState();

    // 以隐藏状态在 EARTH_LAYER 之前挂载新图层，待根瓦片就绪后再原子揭示
    try {
      this.map.addLayer({
        id: layerId,
        type: 'raster',
        beforeId: this.map.getLayer(EARTH_LAYER) ? EARTH_LAYER : undefined,
        source: {
          type: 'raster',
          tiles: [resolvedUrl],
          scheme: service.scheme,
          tmsFlipY: service.tmsFlipY,
          maxzoom: service.maxzoom,
        },
        layout: { visibility: 'none' },
      });
    } catch (error) {
      this.pendingImageryAbort = null;
      this.pendingImageryLayerId = null;
      this.handleImageryFailure(
        service,
        `底图图层挂载失败：${error instanceof Error ? error.message : String(error)}`,
        `Failed to mount imagery layer: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }

    const layerInstance = this.map.scene.layers.get(layerId);
    if (!layerInstance) {
      this.pendingImageryAbort = null;
      this.pendingImageryLayerId = null;
      this.handleImageryFailure(
        service,
        `未能获取底图图层实例（${service.nameZh}）`,
        `Failed to resolve imagery layer instance (${service.nameEn})`,
      );
      return false;
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const readyPromise =
        typeof layerInstance.whenReady === 'function'
          ? layerInstance.whenReady()
          : Promise.resolve();

      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          reject(new DOMException('Imagery switch superseded', 'AbortError'));
        };
        if (abortController.signal.aborted) {
          onAbort();
          return;
        }
        abortController.signal.addEventListener('abort', onAbort, { once: true });
        timeoutHandle = setTimeout(() => {
          reject(new DOMException('Imagery service timed out', 'TimeoutError'));
        }, this.readyTimeoutMs);

        readyPromise.then(
          () => {
            clearTimeout(timeoutHandle);
            abortController.signal.removeEventListener('abort', onAbort);
            resolve();
          },
          (err) => {
            clearTimeout(timeoutHandle);
            abortController.signal.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });
    } catch (error) {
      clearTimeout(timeoutHandle);
      // 若是被更新的切换请求主动中止，直接静默退出，不覆盖最新状态
      if (
        this.disposed ||
        abortController.signal.aborted ||
        seq !== this.imagerySeq
      ) {
        this.safeRemoveLayer(layerId);
        return false;
      }
      this.pendingImageryAbort = null;
      this.pendingImageryLayerId = null;
      this.safeRemoveLayer(layerId);
      const isTimeout = error instanceof DOMException && error.name === 'TimeoutError';
      this.handleImageryFailure(
        service,
        isTimeout
          ? `${service.nameZh} 连接超时，已回退保留当前可用底图`
          : `${service.nameZh} 不可用，已回退保留当前可用底图`,
        isTimeout
          ? `${service.nameEn} timed out; kept fallback basemap`
          : `${service.nameEn} unavailable; kept fallback basemap`,
      );
      return false;
    }

    if (this.disposed || abortController.signal.aborted || seq !== this.imagerySeq) {
      this.safeRemoveLayer(layerId);
      return false;
    }

    this.pendingImageryAbort = null;
    this.pendingImageryLayerId = null;

    if (!layerInstance.isLoaded) {
      this.safeRemoveLayer(layerId);
      this.handleImageryFailure(
        service,
        `${service.nameZh} 根瓦片加载失败，已回退保留可用底图`,
        `${service.nameEn} root tiles failed to load; kept fallback basemap`,
      );
      return false;
    }

    // 原子揭示新底图：隐藏本地 Natural Earth II 并移除上一代在线底图，释放 GPU 纹理
    const previousOnlineId = this.activeImageryLayerId;
    if (this.map.getLayer(EARTH_LAYER)) {
      this.map.setPaintProperty(EARTH_LAYER, 'raster-polar-only', false);
      this.map.setLayoutProperty(EARTH_LAYER, 'visibility', 'none');
    }
    this.map.setPaintProperty(layerId, 'raster-preload', false);
    this.map.setLayoutProperty(layerId, 'visibility', 'visible');
    this.activeImageryLayerId = layerId;

    if (previousOnlineId && previousOnlineId !== layerId) {
      this.safeRemoveLayer(previousOnlineId);
    }

    this.renderedImagery = service;
    this.imageryStatus = 'ready';
    this.noticeZh = undefined;
    this.noticeEn = undefined;
    this.map.triggerRepaint();
    this.log(
      `已切换地图服务：${service.nameZh}（${service.protocol}）`,
      `Switched imagery service: ${service.nameEn} (${service.protocol})`,
    );
    this.emitState();
    return true;
  }

  /**
   * 实时热切换三维地形高程数据源（Quantized-Mesh 1.0 ↔ Raster DEM ↔ 关闭地形）。
   * 切换后保留当前的垂直夸张系数与山影环境光强度，并立即通知统一地表重建高程网格。
   *
   * @param service - 目标三维地形数据源配置
   * @returns 挂载后的地形图层 ID，关闭地形时返回 `null`
   */
  public applyTerrain(service: TerrainServicePreset): string | null {
    if (this.disposed) return null;

    // 先卸载旧地形图层，确保内联源与在途高程下载立刻中止并释放缓存
    if (this.activeTerrainLayerId) {
      this.safeRemoveLayer(this.activeTerrainLayerId);
      this.activeTerrainLayerId = null;
    }

    this.terrain = service;

    if (service.kind === 'none') {
      this.map.triggerRepaint();
      this.log(
        '已关闭三维地形高程，切换为平滑 WGS84 椭球面',
        'Terrain elevation disabled (flat WGS84 reference ellipsoid)',
      );
      this.emitState();
      return null;
    }

    const layerId = `${MANAGED_TERRAIN_LAYER_PREFIX}${++this.terrainSeq}`;
    if (service.kind === 'cesium-terrain') {
      this.map.addLayer({
        id: layerId,
        type: 'cesium-terrain',
        source: {
          type: 'cesium-terrain',
          url: service.url,
          minzoom: service.minzoom ?? 0,
          maxzoom: service.maxzoom ?? 14,
        },
        paint: {
          'terrain-exaggeration': this.exaggeration,
          'terrain-ambient': this.ambient,
        },
      });
    } else {
      this.map.addLayer({
        id: layerId,
        type: 'raster-dem',
        source: {
          type: 'raster-dem',
          tiles: [service.url],
          encoding: service.encoding ?? 'terrarium',
          minzoom: service.minzoom ?? 0,
          maxzoom: service.maxzoom ?? 15,
          tmsFlipY: service.tmsFlipY ?? false,
        },
        paint: {
          'terrain-exaggeration': this.exaggeration,
          'terrain-ambient': this.ambient,
        },
      });
    }

    this.activeTerrainLayerId = layerId;
    this.map.setTerrainExaggeration(this.exaggeration);
    this.map.triggerRepaint();
    this.log(
      `已切换三维地形源：${service.nameZh}（${service.protocol}）`,
      `Switched 3D terrain source: ${service.nameEn} (${service.protocol})`,
    );
    this.emitState();
    return layerId;
  }

  /**
   * 实时调整地形垂直夸张倍数（GPU 位移管线实时响应，零高度缓冲重建）。
   *
   * @param value - 夸张系数（自动钳制至 `[0, 3]`）
   */
  public setExaggeration(value: number): void {
    if (this.disposed || !Number.isFinite(value)) return;
    const clamped = clampNumber(value, 0, MAX_TERRAIN_EXAGGERATION);
    this.exaggeration = clamped;
    this.map.setTerrainExaggeration(clamped);
    this.map.triggerRepaint();
    this.emitState();
  }

  /**
   * 调整山体阴影环境光强度（范围 `[0, 1]`）。
   *
   * @param value - 环境光系数
   */
  public setHillshadeAmbient(value: number): void {
    if (this.disposed || !Number.isFinite(value)) return;
    const clamped = clampNumber(value, 0, 1);
    this.ambient = clamped;
    if (this.activeTerrainLayerId && this.map.getLayer(this.activeTerrainLayerId)) {
      this.map.setPaintProperty(this.activeTerrainLayerId, 'terrain-ambient', clamped);
    }
    this.map.triggerRepaint();
    this.emitState();
  }

  /**
   * 在 2D / 2.5D / 3D 之间平滑切换同一画布的投影模式。
   *
   * @param mode - 目标投影模式
   * @param duration - 过渡时长（毫秒，默认 `900`）
   */
  public setViewMode(mode: StudioViewMode, duration = 900): void {
    if (this.disposed) return;
    const targetPitch = mode === '2d' ? 0 : Math.max(48, this.map.getPitch());
    this.map.setMode(mode, {
      duration,
      pitch: targetPitch,
    });
    this.log(
      `已切换投影视图模式：${mode.toUpperCase()}`,
      `Switched projection mode: ${mode.toUpperCase()}`,
    );
  }

  /**
   * 飞行至指定地形地标以对比起伏与多源影像细节。
   *
   * @param landmark - 目标地标配置
   * @param duration - 过渡时长（毫秒，默认 `1100`）
   */
  public flyToLandmark(landmark: TerrainLandmarkPreset, duration = 1100): void {
    if (this.disposed) return;
    const mode = this.map.currentMode;
    this.map.setMode(mode, {
      center: [landmark.center[0], landmark.center[1]],
      zoom: landmark.zoom,
      pitch: mode === '2d' ? 0 : landmark.pitch,
      bearing: mode === '2d' ? 0 : landmark.bearing,
      duration,
    });
    this.log(
      `已定位至地标：${landmark.nameZh}（参考峰高 ${landmark.peakElevationM} m）`,
      `Flew to landmark: ${landmark.nameEn} (Peak ${landmark.peakElevationM} m)`,
    );
  }

  /**
   * 异步采样当前视口中心点的地形高程（米）。
   *
   * @returns 当前中心高程（米），未就绪或已销毁时返回 `null`
   */
  public async sampleCenterElevation(): Promise<number | null> {
    if (this.disposed) return null;
    try {
      const center = this.map.getCenter();
      const height = await this.map.getTerrainHeight(center[0], center[1]);
      return Number.isFinite(height) ? height : null;
    } catch {
      return null;
    }
  }

  /**
   * 释放控制器：取消在途切换请求并安全移除受管图层。
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortPendingImagery();
    if (this.activeImageryLayerId) {
      this.safeRemoveLayer(this.activeImageryLayerId);
      this.activeImageryLayerId = null;
    }
    if (this.activeTerrainLayerId) {
      this.safeRemoveLayer(this.activeTerrainLayerId);
      this.activeTerrainLayerId = null;
    }
  }

  /** 中止并清理在途预热底图。 */
  private abortPendingImagery(): void {
    if (this.pendingImageryAbort) {
      this.pendingImageryAbort.abort();
      this.pendingImageryAbort = null;
    }
    if (this.pendingImageryLayerId) {
      this.safeRemoveLayer(this.pendingImageryLayerId);
      this.pendingImageryLayerId = null;
    }
  }

  /** 恢复显示底层本地 Natural Earth II 矩阵。 */
  private showLocalEarth(): void {
    if (this.map.getLayer(EARTH_LAYER)) {
      this.map.setPaintProperty(EARTH_LAYER, 'raster-polar-only', false);
      this.map.setLayoutProperty(EARTH_LAYER, 'visibility', 'visible');
    }
  }

  /** 统一处理在线底图失败降级：确保画布上始终存在可见底图并通知用户。 */
  private handleImageryFailure(
    service: ImageryServicePreset,
    noticeZh: string,
    noticeEn: string,
  ): void {
    if (!this.activeImageryLayerId) {
      this.showLocalEarth();
      this.renderedImagery = this.offlinePreset;
    }
    this.imageryStatus = 'fallback';
    this.noticeZh = noticeZh;
    this.noticeEn = noticeEn;
    this.log(noticeZh, noticeEn);
    this.emitState();
  }

  /** 安全移除图层（兼容地图已销毁场景）。 */
  private safeRemoveLayer(layerId: string): void {
    try {
      if (this.map.getLayer(layerId)) {
        this.map.removeLayer(layerId);
      }
    } catch {
      // 地图已先于控制器销毁时静默忽略
    }
  }

  /** 推送双语日志。 */
  private log(zh: string, en: string): void {
    this.onLog?.(zh, en);
  }

  /** 广播不可变状态快照。 */
  private emitState(): void {
    this.onStateChange?.(this.getState());
  }
}

/**
 * 便捷工厂：创建 {@link ServiceTerrainController} 实例。
 *
 * @param map - 已初始化的 `MapFull` 实例
 * @param options - 初始服务与状态监听选项
 * @returns 控制器实例
 * @example const ctrl = createServiceTerrainController(map);
 * @stability experimental
 */
export function createServiceTerrainController(
  map: MapFull,
  options?: ServiceTerrainControllerOptions,
): ServiceTerrainController {
  return new ServiceTerrainController(map, options);
}

/**
 * 将数值钳制至闭区间 `[min, max]`。
 */
function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
