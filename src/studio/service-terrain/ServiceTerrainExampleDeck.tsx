/**
 * @file Examples Lab「多源服务与三维地形切换」交互控制面板与实时挂载桥接器。
 * 悬浮于原生 WebGPU `MapFull` 画布之上，提供：
 * - 多源栅格底图服务热切换（Esri / OSM / CARTO / Hillshade / Natural Earth II + 自定义 URL）
 * - 多协议三维地形源热切换（Quantized-Mesh 1.0 / AWS Terrarium RGB DEM / 平滑椭球 + 自定义地形）
 * - 实时垂直夸张滑杆、2D / 2.5D / 3D 维度切换、典型山地地标跳转与中心高程读数。
 */

import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Globe2,
  Layers,
  MapPin,
  Mountain,
  Plus,
  X,
} from 'lucide-react';
import { MapFull } from '../../packages/preset-full/src/map-full.ts';
import { addLocalEarth } from '../../workbench-imagery.ts';
import { publishTelemetry } from '../telemetry-store.ts';
import type { StudioLocale, StudioViewMode } from '../types.ts';
import {
  DEFAULT_IMAGERY_SERVICE_ID,
  DEFAULT_LANDMARK_ID,
  DEFAULT_TERRAIN_SERVICE_ID,
  IMAGERY_SERVICE_PRESETS,
  TERRAIN_LANDMARKS,
  TERRAIN_SERVICE_PRESETS,
  generateServiceTerrainExampleCode,
  getImageryServicePreset,
  getTerrainLandmarkPreset,
  getTerrainServicePreset,
  validateCustomRasterService,
  validateCustomTerrainService,
  type ImageryServicePreset,
  type TerrainLandmarkPreset,
  type TerrainServicePreset,
} from './catalog.ts';
import {
  createServiceTerrainController,
  isManagedServiceImageryError,
  type ServiceTerrainController,
  type ServiceTerrainState,
} from './controller.ts';

// ===================== 常量定义 =====================

/** 帧率滑动采样窗口时长（毫秒）。 */
const FPS_WINDOW_MS = 650;
/** 中心点高程轮询刷新间隔（毫秒），用于捕获流式瓦片到达后的海拔变化。 */
const ELEVATION_POLL_MS = 1200;

// ===================== 桥接契约 =====================

/** 供 React 控制面板订阅的实时引擎状态快照。 */
export interface ServiceTerrainBridgeSnapshot {
  /** 控制器当前底图、地形及加载状态。 */
  readonly serviceState: ServiceTerrainState;
  /** 当前投影视图模式。 */
  readonly viewMode: StudioViewMode;
  /** 当前选中的地标 ID（用户自由漫游时保持最近一次定位标识）。 */
  readonly activeLandmarkId: string;
  /** 当前视口中心采样到的实时高程（米，未就绪为 `null`）。 */
  readonly centerElevationM: number | null;
}

/** Examples Lab 舞台画布与 React 覆盖控制层之间的双向桥接句柄。 */
export interface ServiceTerrainExampleBridge {
  /** 获取当前快照。 */
  getSnapshot(): ServiceTerrainBridgeSnapshot;
  /** 订阅状态变更并返回取消订阅函数。 */
  subscribe(listener: (snapshot: ServiceTerrainBridgeSnapshot) => void): () => void;
  /** 热切换栅格地图服务。 */
  selectImagery(service: ImageryServicePreset): Promise<void>;
  /** 热切换三维地形高程源。 */
  selectTerrain(service: TerrainServicePreset): void;
  /** 实时更新地形垂直夸张系数。 */
  setExaggeration(value: number): void;
  /** 切换 2D / 2.5D / 3D 视图模式。 */
  setViewMode(mode: StudioViewMode): void;
  /** 飞往典型山地地标。 */
  flyToLandmark(landmark: TerrainLandmarkPreset): void;
}

/** 挂载回调参数（对齐 ExamplesPage 的 StudioExampleMountContext）。 */
export interface ServiceTerrainMountHooks {
  /** WebGPU 宿主容器。 */
  readonly container: HTMLDivElement;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 写入右侧控制台日志。 */
  readonly log: (level: 'info' | 'ok' | 'warn', text: string) => void;
  /** 更新舞台顶部 FPS 读数。 */
  readonly onFps: (fps: number) => void;
  /** 将实时生成的 TypeScript 代码同步回代码编辑器。 */
  readonly onCodeChange?: (code: string) => void;
  /** 向覆盖 UI 暴露交互桥接句柄。 */
  readonly onBridgeReady?: (bridge: ServiceTerrainExampleBridge | null) => void;
}

/**
 * 构造初始默认示例代码（供示例注册表静态展示与重置按钮复用）。
 *
 * @param locale - 界面语言
 * @returns TypeScript 示例代码
 * @example buildDefaultServiceTerrainCode('zh')
 * @stability internal
 */
export function buildDefaultServiceTerrainCode(locale: StudioLocale = 'zh'): string {
  const landmark = getTerrainLandmarkPreset(DEFAULT_LANDMARK_ID);
  return generateServiceTerrainExampleCode({
    imagery: getImageryServicePreset(DEFAULT_IMAGERY_SERVICE_ID),
    terrain: getTerrainServicePreset(DEFAULT_TERRAIN_SERVICE_ID),
    exaggeration: 1.5,
    mode: '3d',
    center: landmark.center,
    zoom: landmark.zoom,
    pitch: landmark.pitch,
    bearing: landmark.bearing,
    locale,
  });
}

/**
 * 在 Examples Lab 舞台容器中挂载真实 WebGPU `MapFull` 多源服务与地形切换案例。
 *
 * @param hooks - 容器、日志、帧率、代码同步及桥接回调
 * @returns 资源清理函数
 * @example const cleanup = await mountServiceTerrainExample(ctx);
 * @stability internal
 */
export async function mountServiceTerrainExample(
  hooks: ServiceTerrainMountHooks,
): Promise<() => void> {
  const { container, locale, log, onFps, onCodeChange, onBridgeReady } = hooks;
  const isEn = locale === 'en';
  const baseUrl = import.meta.env.BASE_URL ?? '/';
  const initialLandmark = getTerrainLandmarkPreset(DEFAULT_LANDMARK_ID);
  const initialImagery = getImageryServicePreset(DEFAULT_IMAGERY_SERVICE_ID);
  const initialTerrain = getTerrainServicePreset(DEFAULT_TERRAIN_SERVICE_ID);

  // 为 WebGPU 画布创建全尺寸挂载节点
  const canvasHost = document.createElement('div');
  canvasHost.className = 'h-full w-full';
  container.replaceChildren(canvasHost);

  const map = new MapFull({
    container: canvasHost,
    mode: '3d',
    center: [initialLandmark.center[0], initialLandmark.center[1]],
    zoom: initialLandmark.zoom,
    pitch: initialLandmark.pitch,
    bearing: initialLandmark.bearing,
    maxPitch: 85,
  });

  // 在 map.ready() 之前挂载离线 Natural Earth II 矩阵，实现首屏零黑屏秒开
  addLocalEarth(map, baseUrl);
  await map.ready();

  let disposed = false;
  let activeLandmarkId = initialLandmark.id;
  let viewMode: StudioViewMode = '3d';
  let centerElevationM: number | null = null;
  const listeners = new Set<(snapshot: ServiceTerrainBridgeSnapshot) => void>();

  let controller!: ServiceTerrainController;

  const syncGeneratedCode = (): void => {
    if (disposed || !controller) return;
    const state = controller.getState();
    const center = map.getCenter();
    onCodeChange?.(
      generateServiceTerrainExampleCode({
        imagery: state.imagery,
        terrain: state.terrain,
        exaggeration: state.exaggeration,
        mode: viewMode,
        center,
        zoom: map.getZoom(),
        pitch: map.getPitch(),
        bearing: map.getBearing(),
        locale,
      }),
    );
  };

  const buildSnapshot = (): ServiceTerrainBridgeSnapshot => ({
    serviceState: controller.getState(),
    viewMode,
    activeLandmarkId,
    centerElevationM,
  });

  const broadcast = (): void => {
    if (disposed) return;
    const snap = buildSnapshot();
    for (const listener of listeners) {
      listener(snap);
    }
    syncGeneratedCode();
  };

  controller = createServiceTerrainController(map, {
    baseUrl,
    initialImagery,
    initialTerrain,
    initialExaggeration: 1.5,
    initialAmbient: 0.3,
    onStateChange: () => {
      broadcast();
    },
    onLog: (zh, en) => {
      log('ok', isEn ? en : zh);
    },
  });

  // 采样中心点地形高程（含夸张系数），反映不同 DEM 协议的真实海拔差异
  const refreshElevation = async (): Promise<void> => {
    if (disposed) return;
    const sampled = await controller.sampleCenterElevation();
    if (disposed) return;
    const rounded = sampled !== null ? Math.round(sampled) : null;
    if (rounded !== centerElevationM) {
      centerElevationM = rounded;
      const snap = buildSnapshot();
      for (const listener of listeners) {
        listener(snap);
      }
    }
  };

  // 监听真实 WebGPU 帧提交统计 FPS 并上报全局引擎监控台
  let frameCount = 0;
  let windowStart = performance.now();
  const handlePostRender = (): void => {
    if (disposed) return;
    frameCount += 1;
    const now = performance.now();
    const elapsed = now - windowStart;
    if (elapsed >= FPS_WINDOW_MS) {
      const measuredFps = Math.max(1, Math.round((frameCount * 1000) / elapsed));
      onFps(measuredFps);
      publishTelemetry({
        sourceName: '功能实验室 · 服务与地形切换',
        sourceNameEn: 'Examples Lab · Service & Terrain',
        mode: map.currentMode,
        fps: measuredFps,
        frameTimeMs: Number((1000 / measuredFps).toFixed(2)),
        visibleTiles: 16,
        memoryMb: 64,
        layerCount: map.scene.layers.size,
      });
      frameCount = 0;
      windowStart = now;
    }
  };

  const handleModeChange = (): void => {
    if (disposed) return;
    viewMode = map.currentMode;
    broadcast();
  };

  const handleMoveEnd = (): void => {
    if (disposed) return;
    syncGeneratedCode();
    void refreshElevation();
  };

  const handleError = (event: { error?: unknown }): void => {
    if (disposed) return;
    if (isManagedServiceImageryError(event.error)) {
      log(
        'warn',
        isEn
          ? 'Remote imagery tile request failed; retaining cached/fallback basemap.'
          : '远端底图瓦片加载异常，已保持当前可用底图。',
      );
      return;
    }
    const msg = event.error instanceof Error ? event.error.message : String(event.error ?? 'Unknown error');
    log('warn', isEn ? `Engine notice: ${msg}` : `引擎提示：${msg}`);
  };

  map.on('postrender', handlePostRender);
  map.on('modechange', handleModeChange);
  map.on('moveend', handleMoveEnd);
  map.on('error', handleError);

  const bridge: ServiceTerrainExampleBridge = {
    getSnapshot: buildSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      listener(buildSnapshot());
      return () => {
        listeners.delete(listener);
      };
    },
    async selectImagery(service) {
      await controller.applyImagery(service);
    },
    selectTerrain(service) {
      controller.applyTerrain(service);
      void refreshElevation();
    },
    setExaggeration(value) {
      controller.setExaggeration(value);
      void refreshElevation();
    },
    setViewMode(mode) {
      viewMode = mode;
      controller.setViewMode(mode, 850);
      broadcast();
    },
    flyToLandmark(landmark) {
      activeLandmarkId = landmark.id;
      controller.flyToLandmark(landmark, 1050);
      broadcast();
    },
  };

  onBridgeReady?.(bridge);

  // 立即启动初始地形与在线底图，但不阻塞示例就绪态
  log(
    'info',
    isEn
      ? `Mounted ${initialLandmark.nameEn} (${initialImagery.nameEn} + ${initialTerrain.nameEn})`
      : `已初始化${initialLandmark.nameZh}视角（${initialImagery.nameZh} + ${initialTerrain.nameZh}）`,
  );
  void controller.initialize().then(() => {
    void refreshElevation();
  });

  const elevationTimer = window.setInterval(() => {
    void refreshElevation();
  }, ELEVATION_POLL_MS);

  return () => {
    disposed = true;
    window.clearInterval(elevationTimer);
    onBridgeReady?.(null);
    listeners.clear();
    map.off('postrender', handlePostRender);
    map.off('modechange', handleModeChange);
    map.off('moveend', handleMoveEnd);
    map.off('error', handleError);
    controller.dispose();
    map.remove();
    container.replaceChildren();
  };
}

// ===================== React 悬浮控制面板 =====================

/** 覆盖面板 Props 契约。 */
export interface ServiceTerrainExampleDeckProps {
  /** 已就绪的示例桥接句柄。 */
  readonly bridge: ServiceTerrainExampleBridge;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
}

/**
 * 渲染悬浮于 WebGPU 舞台之上的多源地图服务与三维地形切换仪器面板。
 * 遵循克制、高对比度的制图仪器语言，确保三维山体画布始终作为视觉主体。
 *
 * @param props - 桥接句柄与语言
 * @returns 交互控制层元素
 * @example <ServiceTerrainExampleDeck bridge={bridge} locale="zh" />
 * @stability internal
 */
export function ServiceTerrainExampleDeck(
  props: ServiceTerrainExampleDeckProps,
): ReactElement {
  const { bridge, locale } = props;
  const isEn = locale === 'en';
  const [snapshot, setSnapshot] = useState<ServiceTerrainBridgeSnapshot>(() =>
    bridge.getSnapshot(),
  );
  const [collapsed, setCollapsed] = useState(false);
  const [customPanel, setCustomPanel] = useState<'none' | 'imagery' | 'terrain'>('none');

  // 自定义栅格服务表单状态
  const [customRasterName, setCustomRasterName] = useState('');
  const [customRasterUrl, setCustomRasterUrl] = useState(
    'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  );
  const [customRasterMaxZoom, setCustomRasterMaxZoom] = useState('19');
  const [customRasterTms, setCustomRasterTms] = useState(false);

  // 自定义地形服务表单状态
  const [customTerrainName, setCustomTerrainName] = useState('');
  const [customTerrainKind, setCustomTerrainKind] = useState<'raster-dem' | 'cesium-terrain'>(
    'raster-dem',
  );
  const [customTerrainUrl, setCustomTerrainUrl] = useState(
    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  );
  const [customTerrainEncoding, setCustomTerrainEncoding] = useState<'terrarium' | 'mapbox'>(
    'terrarium',
  );
  const [customTerrainMaxZoom, setCustomTerrainMaxZoom] = useState('15');
  const [customError, setCustomError] = useState('');

  useEffect(() => bridge.subscribe(setSnapshot), [bridge]);

  const { serviceState, viewMode, activeLandmarkId, centerElevationM } = snapshot;

  const handleApplyCustomRaster = (ev: FormEvent): void => {
    ev.preventDefault();
    const res = validateCustomRasterService({
      name: customRasterName,
      url: customRasterUrl,
      maxzoom: Number.parseInt(customRasterMaxZoom, 10),
      tmsFlipY: customRasterTms,
    });
    if (!res.ok) {
      setCustomError(isEn ? res.errorEn : res.errorZh);
      return;
    }
    setCustomError('');
    setCustomPanel('none');
    void bridge.selectImagery(res.value);
  };

  const handleApplyCustomTerrain = (ev: FormEvent): void => {
    ev.preventDefault();
    const res = validateCustomTerrainService({
      name: customTerrainName,
      kind: customTerrainKind,
      url: customTerrainUrl,
      encoding: customTerrainEncoding,
      maxzoom: Number.parseInt(customTerrainMaxZoom, 10),
    });
    if (!res.ok) {
      setCustomError(isEn ? res.errorEn : res.errorZh);
      return;
    }
    setCustomError('');
    setCustomPanel('none');
    bridge.selectTerrain(res.value);
  };

  const statusDotClass =
    serviceState.imageryStatus === 'loading'
      ? 'bg-amber-400 animate-pulse'
      : serviceState.imageryStatus === 'fallback' || serviceState.imageryStatus === 'error'
        ? 'bg-amber-400'
        : 'bg-emerald-400';

  const statusNotice = isEn ? serviceState.noticeEn : serviceState.noticeZh;

  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-3">
      {/* 顶部栏：实时海拔读数与地标快捷定位 */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div
          aria-live="polite"
          className="pointer-events-auto inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#080d18]/82 px-2.5 py-1.5 text-[11.5px] text-slate-100 shadow-lg backdrop-blur-md"
        >
          <span className={`size-2 shrink-0 rounded-full ${statusDotClass}`} />
          <span className="font-medium">
            {isEn ? serviceState.renderedImagery.nameEn : serviceState.renderedImagery.nameZh}
          </span>
          <span className="text-slate-500">/</span>
          <span className="text-cyan-300">
            {isEn ? serviceState.terrain.nameEn : serviceState.terrain.nameZh}
          </span>
          <span className="ml-1 rounded bg-white/8 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-200 tabular-nums">
            {centerElevationM !== null
              ? `${centerElevationM.toLocaleString()}\u00A0m`
              : serviceState.terrain.kind === 'none'
                ? '0\u00A0m'
                : '…\u00A0m'}
          </span>
        </div>

        <div
          role="group"
          aria-label={isEn ? 'Terrain landmarks' : '地形观测地标'}
          className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-lg border border-white/15 bg-[#080d18]/82 p-1 shadow-lg backdrop-blur-md"
        >
          <MapPin aria-hidden="true" className="ml-1 mr-0.5 size-3.5 text-cyan-300" />
          {TERRAIN_LANDMARKS.map((lm) => {
            const active = activeLandmarkId === lm.id;
            return (
              <button
                key={lm.id}
                type="button"
                aria-pressed={active}
                onClick={() => bridge.flyToLandmark(lm)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-cyan-400 text-slate-950'
                    : 'text-slate-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                {isEn ? lm.nameEn : lm.nameZh}
              </button>
            );
          })}
        </div>
      </div>

      {/* 底部仪器控制坞：服务切换、地形切换、夸张倍率与自定义表单 */}
      <div className="pointer-events-auto flex flex-col gap-2">
        {statusNotice && (
          <div
            role="status"
            className="self-start rounded-md border border-amber-400/35 bg-[#0b1220]/90 px-2.5 py-1 text-[11px] text-amber-200 backdrop-blur-md"
          >
            {statusNotice}
          </div>
        )}

        {/* 自定义地图服务或地形源内联抽屉 */}
        {customPanel !== 'none' && !collapsed && (
          <div className="rounded-xl border border-white/15 bg-[#080d18]/92 p-3 text-[11.5px] text-slate-100 shadow-xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-semibold text-white">
                {customPanel === 'imagery'
                  ? isEn
                    ? 'Connect Custom Raster Tile Service'
                    : '接入自定义栅格地图服务'
                  : isEn
                    ? 'Connect Custom 3D Terrain Data Source'
                    : '接入自定义三维地形数据源'}
              </span>
              <button
                type="button"
                aria-label={isEn ? 'Close custom service form' : '关闭自定义服务表单'}
                onClick={() => {
                  setCustomPanel('none');
                  setCustomError('');
                }}
                className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            </div>

            {customPanel === 'imagery' ? (
              <form onSubmit={handleApplyCustomRaster} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  value={customRasterName}
                  onChange={(e) => setCustomRasterName(e.target.value)}
                  placeholder={isEn ? 'Service name (optional)' : '服务名称（可选）'}
                  className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-slate-400 focus:border-cyan-400 focus:outline-none sm:col-span-3"
                />
                <input
                  type="url"
                  required
                  value={customRasterUrl}
                  onChange={(e) => setCustomRasterUrl(e.target.value)}
                  placeholder="https://example.com/{z}/{x}/{y}.png"
                  className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-400 focus:border-cyan-400 focus:outline-none sm:col-span-6"
                />
                <input
                  type="number"
                  min={0}
                  max={22}
                  value={customRasterMaxZoom}
                  onChange={(e) => setCustomRasterMaxZoom(e.target.value)}
                  aria-label={isEn ? 'Max zoom' : '最大级别'}
                  className="rounded-md border border-white/15 bg-white/5 px-2 py-1.5 font-mono text-[11px] text-white focus:border-cyan-400 focus:outline-none sm:col-span-1"
                />
                <button
                  type="submit"
                  className="rounded-md bg-cyan-400 px-3 py-1.5 font-semibold text-slate-950 transition-opacity hover:opacity-90 sm:col-span-2"
                >
                  {isEn ? 'Apply Service' : '加载服务'}
                </button>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 sm:col-span-12">
                  <input
                    type="checkbox"
                    checked={customRasterTms}
                    onChange={(e) => setCustomRasterTms(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>
                    {isEn
                      ? 'Flip Y axis (TMS south-origin row numbering)'
                      : '启用 TMS 行号翻转（南起 Y 轴）'}
                  </span>
                </label>
              </form>
            ) : (
              <form onSubmit={handleApplyCustomTerrain} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <select
                  value={customTerrainKind}
                  onChange={(e) =>
                    setCustomTerrainKind(e.target.value as 'raster-dem' | 'cesium-terrain')
                  }
                  aria-label={isEn ? 'Terrain protocol' : '地形协议'}
                  className="rounded-md border border-white/15 bg-[#0f172a] px-2 py-1.5 text-[11.5px] text-white focus:border-cyan-400 focus:outline-none sm:col-span-3"
                >
                  <option value="raster-dem">Raster DEM (PNG)</option>
                  <option value="cesium-terrain">Quantized-Mesh 1.0</option>
                </select>
                <input
                  type="url"
                  required
                  value={customTerrainUrl}
                  onChange={(e) => setCustomTerrainUrl(e.target.value)}
                  placeholder={
                    customTerrainKind === 'raster-dem'
                      ? 'https://.../terrarium/{z}/{x}/{y}.png'
                      : 'https://.../terrain/'
                  }
                  className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1.5 font-mono text-[11px] text-white placeholder:text-slate-400 focus:border-cyan-400 focus:outline-none sm:col-span-5"
                />
                {customTerrainKind === 'raster-dem' ? (
                  <select
                    value={customTerrainEncoding}
                    onChange={(e) =>
                      setCustomTerrainEncoding(e.target.value as 'terrarium' | 'mapbox')
                    }
                    aria-label={isEn ? 'DEM encoding' : 'DEM 编码'}
                    className="rounded-md border border-white/15 bg-[#0f172a] px-2 py-1.5 text-[11.5px] text-white focus:border-cyan-400 focus:outline-none sm:col-span-2"
                  >
                    <option value="terrarium">Terrarium</option>
                    <option value="mapbox">Mapbox RGB</option>
                  </select>
                ) : (
                  <input
                    type="text"
                    value={customTerrainName}
                    onChange={(e) => setCustomTerrainName(e.target.value)}
                    placeholder={isEn ? 'Label (optional)' : '名称（可选）'}
                    className="rounded-md border border-white/15 bg-white/5 px-2 py-1.5 text-[11.5px] text-white placeholder:text-slate-400 focus:border-cyan-400 focus:outline-none sm:col-span-2"
                  />
                )}
                <button
                  type="submit"
                  className="rounded-md bg-cyan-400 px-3 py-1.5 font-semibold text-slate-950 transition-opacity hover:opacity-90 sm:col-span-2"
                >
                  {isEn ? 'Apply Terrain' : '加载地形'}
                </button>
                <div className="flex items-center gap-3 text-[11px] text-slate-300 sm:col-span-12">
                  <label className="inline-flex items-center gap-1.5">
                    <span>{isEn ? 'Max zoom' : '最大级别'}</span>
                    <input
                      type="number"
                      min={0}
                      max={22}
                      value={customTerrainMaxZoom}
                      onChange={(e) => setCustomTerrainMaxZoom(e.target.value)}
                      className="w-14 rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[11px] text-white"
                    />
                  </label>
                </div>
              </form>
            )}

            {customError && (
              <p role="alert" className="mt-2 text-[11px] text-rose-300">
                {customError}
              </p>
            )}
          </div>
        )}

        {/* 主仪器坞 */}
        <div className="rounded-xl border border-white/15 bg-[#080d18]/86 p-2.5 text-slate-100 shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[11.5px] font-semibold text-white">
              <Layers aria-hidden="true" className="size-3.5 text-cyan-300" />
              <span>{isEn ? 'Service & Terrain Switcher' : '多源地图服务与地形切换'}</span>
            </div>
            <div className="flex items-center gap-1.5">
              {/* 2D / 2.5D / 3D 模式快切 */}
              <div
                role="group"
                aria-label={isEn ? 'Projection mode' : '视图模式'}
                className="inline-flex rounded-md border border-white/12 bg-white/5 p-0.5"
              >
                {(['2d', '25d', '3d'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={viewMode === m}
                    onClick={() => bridge.setViewMode(m)}
                    className={`rounded px-2 py-0.5 font-mono text-[10.5px] font-semibold transition-colors ${
                      viewMode === m
                        ? 'bg-cyan-400 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {m === '25d' ? '2.5D' : m.toUpperCase()}
                  </button>
                ))}
              </div>
              <button
                type="button"
                aria-expanded={!collapsed}
                aria-label={collapsed ? (isEn ? 'Expand controls' : '展开控制栏') : (isEn ? 'Collapse controls' : '折叠控制栏')}
                onClick={() => setCollapsed((v) => !v)}
                className="inline-flex size-6 items-center justify-center rounded-md border border-white/12 bg-white/5 text-slate-300 hover:text-white"
              >
                {collapsed ? (
                  <ChevronUp aria-hidden="true" className="size-3.5" />
                ) : (
                  <ChevronDown aria-hidden="true" className="size-3.5" />
                )}
              </button>
            </div>
          </div>

          {!collapsed && (
            <div className="mt-2.5 space-y-2">
              {/* 第 1 行：地图影像服务切换 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex w-[64px] shrink-0 items-center gap-1 text-[11px] font-medium text-slate-300">
                  <Globe2 aria-hidden="true" className="size-3 text-cyan-300" />
                  <span>{isEn ? 'Service' : '底图服务'}</span>
                </span>
                <div className="flex min-w-0 flex-1 flex-wrap gap-1">
                  {IMAGERY_SERVICE_PRESETS.map((svc) => {
                    const active = serviceState.imagery.id === svc.id;
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        aria-pressed={active}
                        title={isEn ? svc.descEn : svc.descZh}
                        onClick={() => void bridge.selectImagery(svc)}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                          active
                            ? 'border-cyan-400 bg-cyan-400/20 font-semibold text-white'
                            : 'border-white/10 bg-white/5 text-slate-200 hover:border-white/30 hover:bg-white/10'
                        }`}
                      >
                        <span>{isEn ? svc.nameEn : svc.nameZh}</span>
                        <span className="rounded bg-black/30 px-1 py-0.2 font-mono text-[9.5px] text-slate-300">
                          {svc.offlineReady ? (isEn ? 'Local' : '本地') : svc.protocol}
                        </span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={customPanel === 'imagery'}
                    onClick={() => {
                      setCustomError('');
                      setCustomPanel((p) => (p === 'imagery' ? 'none' : 'imagery'));
                    }}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                      customPanel === 'imagery' || serviceState.imagery.id === 'custom-raster'
                        ? 'border-cyan-400 bg-cyan-400/20 font-semibold text-white'
                        : 'border-dashed border-white/25 bg-transparent text-slate-300 hover:border-cyan-400 hover:text-white'
                    }`}
                  >
                    <Plus aria-hidden="true" className="size-3" />
                    <span>{isEn ? 'Custom URL' : '自定义服务'}</span>
                  </button>
                </div>
              </div>

              {/* 第 2 行：三维地形数据源切换 + 实时夸张倍率 */}
              <div className="flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-2">
                <span className="inline-flex w-[64px] shrink-0 items-center gap-1 text-[11px] font-medium text-slate-300">
                  <Mountain aria-hidden="true" className="size-3 text-cyan-300" />
                  <span>{isEn ? 'Terrain' : '地形数据'}</span>
                </span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                  {TERRAIN_SERVICE_PRESETS.map((trn) => {
                    const active = serviceState.terrain.id === trn.id;
                    return (
                      <button
                        key={trn.id}
                        type="button"
                        aria-pressed={active}
                        title={isEn ? trn.descEn : trn.descZh}
                        onClick={() => bridge.selectTerrain(trn)}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                          active
                            ? 'border-cyan-400 bg-cyan-400/20 font-semibold text-white'
                            : 'border-white/10 bg-white/5 text-slate-200 hover:border-white/30 hover:bg-white/10'
                        }`}
                      >
                        <span>{isEn ? trn.nameEn : trn.nameZh}</span>
                        <span className="rounded bg-black/30 px-1 py-0.2 font-mono text-[9.5px] text-cyan-200/90">
                          {trn.protocol}
                        </span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={customPanel === 'terrain'}
                    onClick={() => {
                      setCustomError('');
                      setCustomPanel((p) => (p === 'terrain' ? 'none' : 'terrain'));
                    }}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                      customPanel === 'terrain' || serviceState.terrain.id === 'custom-terrain'
                        ? 'border-cyan-400 bg-cyan-400/20 font-semibold text-white'
                        : 'border-dashed border-white/25 bg-transparent text-slate-300 hover:border-cyan-400 hover:text-white'
                    }`}
                  >
                    <Plus aria-hidden="true" className="size-3" />
                    <span>{isEn ? 'Custom DEM' : '自定义地形'}</span>
                  </button>

                  {/* 垂直夸张倍率滑杆 */}
                  <label className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-slate-200">
                    <span>{isEn ? 'Exaggeration' : '高程夸张'}</span>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.1}
                      disabled={serviceState.terrain.kind === 'none'}
                      value={serviceState.exaggeration}
                      onChange={(e) => bridge.setExaggeration(Number(e.target.value))}
                      className="w-20 accent-cyan-400 disabled:opacity-40"
                    />
                    <span className="w-8 text-right font-mono text-[10.5px] text-cyan-300 tabular-nums">
                      {serviceState.exaggeration.toFixed(1)}×
                    </span>
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
