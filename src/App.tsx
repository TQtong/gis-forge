import * as React from 'react';
import { createSearchNavigation, type SearchNavigation } from './search-navigation.ts';
import {
    Panel,
    PanelGroup,
    PanelResizeHandle,
    type ImperativePanelHandle,
} from 'react-resizable-panels';
import { Globe3D } from '@/packages/preset-3d/src/globe-3d.ts';
import { Map2D, type MapEvent, type MapMouseEvent } from '@/packages/preset-2d/src/map-2d.ts';
import { Map25D } from '@/packages/preset-25d/src/map-25d.ts';
import type { RasterTileLayer } from '@/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { InitLoading, WebGPUError } from '@/components/loading';
import { TopToolbar } from '@/components/layout/TopToolbar';
import { LeftPanel } from '@/components/layout/LeftPanel';
import { RightPanel } from '@/components/layout/RightPanel';
import { MapViewport } from '@/components/layout/MapViewport';
import { StatusBar } from '@/components/layout/StatusBar';
import { isGlobeViewMode, normalizeViewMode, type MapViewMode } from '@/components/toolbar/ViewModeSwitch';
import {
    addPlanarBasemap, connectGlobeImagery, selectHomeImagery, watchAerialTiles,
    type BasemapCredit, type HomeImagery,
} from './globe-imagery.ts';
import {
    APP_MAX_PITCH, captureGlobeView, capturePlanarView, planarOptions, restoreGlobeView,
    watchReadyView, type SurfaceView,
} from './view-transfer.ts';

function createInitialEngineSteps(): Array<{ label: string; done: boolean }> {
    return [
        { label: '检测 WebGPU 环境', done: false },
        { label: '初始化 GPU 设备与画布', done: false },
        { label: '加载底图与瓦片图层', done: false },
    ];
}

// ════════════════════════════════════════════════════════════════
// 引擎生命周期——按 viewMode 分别初始化 / 销毁
// ════════════════════════════════════════════════════════════════

/** 所有引擎实例的联合引用，便于统一 teardown */
type EngineInstance = Globe3D | Map2D | Map25D;

interface BootContext {
    el: HTMLElement;
    /** 仅在引擎就绪且当前模式仍有效时开放搜索定位。 */
    setNavigation: (navigation: SearchNavigation | undefined) => void;
    /** 只保留地表数值，旧地图释放后不再引用其相机或画布。 */
    view: SurfaceView | undefined;
    /** 在已就绪的实例退出并释放设备之前保存当前视图。 */
    remember: (view: SurfaceView) => void;
    setEngineProgress: React.Dispatch<React.SetStateAction<number>>;
    setEngineSteps: React.Dispatch<React.SetStateAction<Array<{ label: string; done: boolean }>>>;
    /** 接收仍在当前页面的引擎启动失败或设备丢失。 */
    fail: (cause: unknown) => void;
    /** 记录已创建的实例，以便处理随后同步添加图层时的异常。 */
    own: (engine: EngineInstance) => void;
    setEngineStatus: React.Dispatch<React.SetStateAction<'loading' | 'ready' | 'error'>>;
    setCursorLabel: React.Dispatch<React.SetStateAction<string>>;
    setZoomLabel: React.Dispatch<React.SetStateAction<string>>;
    setTileCountLabel: React.Dispatch<React.SetStateAction<string>>;
    setFpsLabel: React.Dispatch<React.SetStateAction<string>>;
    setMemLabel: React.Dispatch<React.SetStateAction<string>>;
    /** 同一次启动只解析一次底图，避免不同模式抢改旧图源。 */
    imagery: HomeImagery;
    /** 当前影像署名及回退操作。 */
    publishCredit: (credit: BasemapCredit) => void;
    /** 影像服务恢复后用相同视图重试。 */
    retryImagery: () => void;
}

/**
 * 标记步骤完成的辅助：按索引置 done=true
 */
function markStepDone(
    setEngineSteps: React.Dispatch<React.SetStateAction<Array<{ label: string; done: boolean }>>>,
    index: number,
): void {
    setEngineSteps((prev) => {
        const next = [...prev];
        if (next[index]) {
            next[index] = { ...next[index], done: true };
        }
        return next;
    });
}

/**
 * 托管同一轮启动的事件和回收逻辑，已切走的地图不能改变新地图状态。
 * @param ctx - 当前模式的 UI 状态
 * @param engine - 已构造、尚未完成异步启动的引擎
 * @param connect - 初始化完成后接入实时读数
 * @param disconnect - 解绑相应事件
 * @returns 实例及幂等清理函数
 * @example observeStartup(ctx, map, wireEvents, releaseEvents)
 */
function observeStartup<T extends EngineInstance>(
    ctx: BootContext, engine: T, connect: () => void, disconnect: () => void,
): { engine: T; teardown: () => void } {
    let navigation: SearchNavigation | undefined;
    let stopAerial: (() => void) | undefined;
    const { teardown, fail } = watchReadyView(engine.ready(), {
        connect: () => {
            connect();
            if (engine instanceof Map2D && ctx.imagery.aerial) {
                stopAerial = watchAerialTiles(engine, credit => ctx.publishCredit({
                    ...credit, notice: 'Cesium ion 影像加载超时', retry: ctx.retryImagery,
                }), fail);
            }
            navigation = createSearchNavigation(engine, () => ctx.el.clientHeight);
            ctx.setNavigation(navigation);
            ctx.setEngineProgress(100);
            ctx.setEngineSteps(prev => prev.map(step => ({ ...step, done: true })));
            ctx.setEngineStatus('ready');
        },
        remember: () => {
            const view = engine instanceof Globe3D
                ? captureGlobeView(engine.camera, ctx.el.clientHeight)
                : capturePlanarView(engine, ctx.view);
            if (view) ctx.remember(view);
        },
        release: () => {
            try {
                stopAerial?.();
                ctx.setNavigation(undefined);
                navigation?.dispose();
            } finally {
                try { disconnect(); } finally { engine.remove(); }
            }
        },
        fail: ctx.fail,
    });

    // 平面预设在设备意外丢失时会停止渲染，用户可从错误面板重新初始化。
    if (engine instanceof Map2D) {
        engine.on('error', event => {
            if (event.error?.code === 'GPU_DEVICE_LOST') fail(event.error);
        });
    }
    return { engine, teardown };
}

// ─── Globe3D（3D 球体）引导 ──────────────────────────────────

function bootGlobe(ctx: BootContext): { engine: Globe3D; teardown: () => void } {
    const globe = new Globe3D({
        container: ctx.el,
        center: ctx.view?.center ?? [116.3974, 39.9093],
        altitude: 20_000_000,
        bearing: ctx.view?.bearing ?? 0,
        pitch: -90,
        atmosphere: true,
        skybox: true,
        dateTime: new Date('2026-06-21T04:00:00Z'),
        clockMultiplier: 0,
        enableRotate: true,
        enableZoom: true,
        enableTilt: true,
        maxPixelRatio: 2,
        accessibleTitle: 'GIS-Forge 3D Globe',
    });

    ctx.own(globe);
    ctx.setEngineProgress(35);

    // 在首帧前先定位，避免新地球从错误高度请求瓦片。布局改变时按 ready 的尺寸重算。
    const initialHeight = ctx.el.clientHeight;
    const restored = ctx.view && restoreGlobeView(globe.camera, initialHeight, ctx.view);
    let teardownEvents: (() => void) | undefined;
    let pendingSize: ResizeObserver | undefined;

    const wireEvents = (): void => {
        // 设备创建期间面板可能被拖动。使用 ready 时的布局，隐藏视口等到有实际高度。
        const view = ctx.view;
        if (view && (!restored || initialHeight !== ctx.el.clientHeight)
            && !restoreGlobeView(globe.camera, ctx.el.clientHeight, view)) {
            pendingSize = new ResizeObserver(() => {
                if (!pendingSize || !restoreGlobeView(globe.camera, ctx.el.clientHeight, view)) return;
                pendingSize.disconnect();
                pendingSize = undefined;
            });
            pendingSize.observe(ctx.el);
        }
        const onViewChange = (): void => {
            const z = globe.getZoom().toFixed(2);
            const p = globe.getPitch().toFixed(1);
            const b = globe.getBearing().toFixed(1);
            const pos = globe.getCameraPosition();
            const altKm = (pos.alt / 1000).toFixed(0);
            ctx.setZoomLabel(`Z${z}  P${p}°  B${b}°  Alt${altKm}km`);
        };

        const canvas = globe.getCanvas();
        const onPointerMove = (ev: MouseEvent): void => {
            const rect = canvas.getBoundingClientRect();
            const hit = globe.screenToCartographic(ev.clientX - rect.left, ev.clientY - rect.top);
            if (hit && Number.isFinite(hit[0]) && Number.isFinite(hit[1])) {
                ctx.setCursorLabel(`${hit[0].toFixed(4)}, ${hit[1].toFixed(4)}`);
            } else {
                ctx.setCursorLabel('天空');
            }
        };
        const onPointerLeave = (): void => {
            ctx.setCursorLabel('—');
        };

        let fpsSecondStart = performance.now();
        let fpsCountInSecond = 0;

        const onRender = (): void => {
            const now = performance.now();
            fpsCountInSecond++;
            const elapsed = now - fpsSecondStart;
            if (elapsed >= 1000) {
                ctx.setFpsLabel(String(Math.round((fpsCountInSecond * 1000) / elapsed)));
                fpsCountInSecond = 0;
                fpsSecondStart = now;
            }
            const stats = globe.renderer;
            ctx.setTileCountLabel(String(stats.tilesRendered));
            ctx.setMemLabel((stats.tileCacheBytes / (1024 * 1024)).toFixed(1));
        };

        // 等本轮 ready 兑现后再挂载图源。加载中切走的场景不会留下网络监听和图层请求。
        const disconnectImagery = connectGlobeImagery(globe, ctx.publishCredit, import.meta.env, ctx.imagery);
        canvas.addEventListener('mousemove', onPointerMove);
        canvas.addEventListener('mouseleave', onPointerLeave);
        teardownEvents = (): void => {
            disconnectImagery();
            canvas.removeEventListener('mousemove', onPointerMove);
            canvas.removeEventListener('mouseleave', onPointerLeave);
            globe.off('move', onViewChange);
            globe.off('render', onRender);
        };

        globe.on('move', onViewChange);
        globe.on('render', onRender);
        onViewChange();
    };

    return observeStartup(ctx, globe, wireEvents, () => {
        pendingSize?.disconnect();
        pendingSize = undefined;
        teardownEvents?.();
    });
}

// ─── Map2D（正射 2D）引导 ──────────────────────────────────

function bootMap2D(ctx: BootContext): { engine: Map2D; teardown: () => void } {
    const map = new Map2D({
        container: ctx.el,
        ...(ctx.view ? planarOptions(ctx.view) : { center: [116.3974, 39.9093] as [number, number], zoom: 10 }),
        accessibleTitle: 'GIS-Forge 二维地图',
    });

    ctx.own(map);
    ctx.setEngineProgress(35);

    ctx.publishCredit(addPlanarBasemap(map, ctx.imagery));

    let teardownEvents: (() => void) | undefined;

    const wireEvents = (): void => {
        const onPointerMove = (ev: MapEvent | MapMouseEvent): void => {
            if (ev.type !== 'mousemove') { return; }
            const me = ev as MapMouseEvent;
            ctx.setCursorLabel(`${me.lngLat[0].toFixed(4)}, ${me.lngLat[1].toFixed(4)}`);
        };
        const onViewChange = (): void => {
            ctx.setZoomLabel(map.getZoom().toFixed(2));
        };

        let fpsSecondStart = performance.now();
        let fpsCountInSecond = 0;

        const onRender = (): void => {
            const now = performance.now();
            fpsCountInSecond++;
            const elapsed = now - fpsSecondStart;
            if (elapsed >= 1000) {
                ctx.setFpsLabel(String(Math.round((fpsCountInSecond * 1000) / elapsed)));
                fpsCountInSecond = 0;
                fpsSecondStart = now;
            }

            let visibleTiles = 0;
            let cacheBytes = 0;
            for (const layer of map.scene.layers.values()) {
                if (layer.type !== 'raster') { continue; }
                const rl = layer as RasterTileLayer;
                visibleTiles += rl.visibleTiles;
                const data = typeof rl.getData === 'function'
                    ? (rl.getData() as { cacheBytes?: number })
                    : {};
                cacheBytes += typeof data.cacheBytes === 'number' ? data.cacheBytes : 0;
            }
            ctx.setTileCountLabel(String(visibleTiles));
            ctx.setMemLabel((cacheBytes / (1024 * 1024)).toFixed(1));
        };

        const onMapClick = (ev: MapEvent | MapMouseEvent): void => {
            if (ev.type !== 'click') { return; }
            const me = ev as MapMouseEvent;
            console.info('[App] map click', me.lngLat[0], me.lngLat[1]);
        };

        map.on('mousemove', onPointerMove);
        map.on('move', onViewChange);
        map.on('render', onRender);
        map.on('click', onMapClick);
        ctx.setZoomLabel(map.getZoom().toFixed(2));

        teardownEvents = (): void => {
            map.off('mousemove', onPointerMove);
            map.off('move', onViewChange);
            map.off('render', onRender);
            map.off('click', onMapClick);
        };
    };

    return observeStartup(ctx, map, wireEvents, () => teardownEvents?.());
}

// ─── Map25D（透视 2.5D）引导 ────────────────────────────────

function bootMap25D(ctx: BootContext): { engine: Map25D; teardown: () => void } {
    const map = new Map25D({
        container: ctx.el,
        ...(ctx.view ? planarOptions(ctx.view) : { center: [116.3974, 39.9093] as [number, number], zoom: 10 }),
        pitch: ctx.view?.pitch ?? 45,
        bearing: ctx.view?.bearing ?? 0,
        maxPitch: APP_MAX_PITCH,
        accessibleTitle: 'GIS-Forge 2.5D 地图',
    });

    ctx.own(map);
    ctx.setEngineProgress(35);

    ctx.publishCredit(addPlanarBasemap(map, ctx.imagery));

    // Cesium quantized-mesh 真实地形（自建 ugis terrain 服务）
    map.addSource('ugis-terrain', {
        type: 'cesium-terrain',
        url: 'https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/',
    });
    map.addLayer({
        id: 'terrain-3d',
        type: 'cesium-terrain',
        source: 'ugis-terrain',
        paint: {
            'terrain-exaggeration': 1.8,
            'terrain-opacity': 1,
            'terrain-light-direction': [-0.5, -0.7, 1.0],
            'terrain-ambient': 0.3,
        },
        layout: {
            'terrain-max-screen-space-error': 4,
        },
    });

    let teardownEvents: (() => void) | undefined;

    const wireEvents = (): void => {
        const onPointerMove = (ev: MapEvent | MapMouseEvent): void => {
            if (ev.type !== 'mousemove') { return; }
            const me = ev as MapMouseEvent;
            ctx.setCursorLabel(`${me.lngLat[0].toFixed(4)}, ${me.lngLat[1].toFixed(4)}`);
        };
        const onViewChange = (): void => {
            const z = map.getZoom().toFixed(2);
            const p = map.getPitch().toFixed(1);
            const b = map.getBearing().toFixed(1);
            ctx.setZoomLabel(`Z${z}  P${p}°  B${b}°`);
        };

        let fpsSecondStart = performance.now();
        let fpsCountInSecond = 0;

        const onRender = (): void => {
            const now = performance.now();
            fpsCountInSecond++;
            const elapsed = now - fpsSecondStart;
            if (elapsed >= 1000) {
                ctx.setFpsLabel(String(Math.round((fpsCountInSecond * 1000) / elapsed)));
                fpsCountInSecond = 0;
                fpsSecondStart = now;
            }

            let visibleTiles = 0;
            let cacheBytes = 0;
            for (const layer of map.scene.layers.values()) {
                if (layer.type !== 'raster') { continue; }
                const rl = layer as RasterTileLayer;
                visibleTiles += rl.visibleTiles;
                const data = typeof rl.getData === 'function'
                    ? (rl.getData() as { cacheBytes?: number })
                    : {};
                cacheBytes += typeof data.cacheBytes === 'number' ? data.cacheBytes : 0;
            }
            ctx.setTileCountLabel(String(visibleTiles));
            ctx.setMemLabel((cacheBytes / (1024 * 1024)).toFixed(1));
        };

        const onMapClick = (ev: MapEvent | MapMouseEvent): void => {
            if (ev.type !== 'click') { return; }
            const me = ev as MapMouseEvent;
            console.info('[App] map click', me.lngLat[0], me.lngLat[1]);
        };

        map.on('mousemove', onPointerMove);
        map.on('move', onViewChange);
        map.on('render', onRender);
        map.on('click', onMapClick);
        onViewChange();

        teardownEvents = (): void => {
            map.off('mousemove', onPointerMove);
            map.off('move', onViewChange);
            map.off('render', onRender);
            map.off('click', onMapClick);
        };
    };

    return observeStartup(ctx, map, wireEvents, () => teardownEvents?.());
}

// ════════════════════════════════════════════════════════════════
// App 组件
// ════════════════════════════════════════════════════════════════

/**
 * 应用壳：顶栏（含 ViewModeSwitch）+ 可拖拽三栏 + 底栏状态。
 * 主区域根据 `viewMode` 挂载 Map2D / Map25D / Globe3D，切换时销毁旧引擎并重建新引擎。
 */
export function App(): React.ReactElement {
    const mapContainerRef = React.useRef<HTMLDivElement | null>(null);
    const previousView = React.useRef<SurfaceView | undefined>(undefined);
    const leftPanelRef = React.useRef<ImperativePanelHandle>(null);
    const rightPanelRef = React.useRef<ImperativePanelHandle>(null);

    // 使用规范 key `'3d'`，避免与 ViewModeSwitch 的 `['2d', '2.5d', '3d']` 失配导致初始无高亮或重复重建。
    const [viewMode, setViewMode] = React.useState<MapViewMode>('3d');
    const [activeGlobe, setActiveGlobe] = React.useState<Globe3D | null>(null);
    const [credit, setCredit] = React.useState<BasemapCredit | null>(null);

    const [engineStatus, setEngineStatus] = React.useState<'loading' | 'ready' | 'error'>('loading');
    const [attempt, setAttempt] = React.useState(0);
    const [navigation, setNavigation] = React.useState<SearchNavigation>();
    const [engineProgress, setEngineProgress] = React.useState(0);
    const [engineSteps, setEngineSteps] = React.useState(createInitialEngineSteps);

    const [cursorLabel, setCursorLabel] = React.useState<string>('—');
    const [zoomLabel, setZoomLabel] = React.useState<string>('—');
    const [tileCountLabel, setTileCountLabel] = React.useState<string>('—');
    const [fpsLabel, setFpsLabel] = React.useState<string>('—');
    const [memLabel, setMemLabel] = React.useState<string>('—');

    const canUseWebGPU =
        typeof navigator !== 'undefined' && navigator.gpu !== undefined && navigator.gpu !== null;

    /**
     * 切换模式时：
     * 1. 先重置 loading 状态（显示加载遮罩）
     * 2. 再更新 viewMode（触发 useEffect 重建引擎）
     */
    const handleViewModeChange = React.useCallback((next: MapViewMode) => {
        const canonical = normalizeViewMode(next);
        if (canonical === normalizeViewMode(viewMode)) { return; }
        setEngineStatus('loading');
        setEngineProgress(0);
        setEngineSteps(createInitialEngineSteps());
        setCursorLabel('—');
        setZoomLabel('—');
        setTileCountLabel('—');
        setFpsLabel('—');
        setMemLabel('—');
        setViewMode(canonical);
    }, [viewMode]);

    React.useEffect(() => {
        const el = mapContainerRef.current;
        if (el === null) { return; }

        markStepDone(setEngineSteps, 0);
        setEngineProgress(12);

        const lifetime = new AbortController();
        const { signal } = lifetime;
        let pending: EngineInstance | undefined;
        let result: { engine: EngineInstance; teardown: () => void } | undefined;
        const fail = (cause: unknown): void => {
            if (signal.aborted) return;
            console.error(`[App] ${viewMode} 地图启动或运行失败`, cause);
            setActiveGlobe(null);
            setEngineStatus('error');
        };
        const retryImagery = (): void => {
            if (signal.aborted) return;
            setEngineSteps(createInitialEngineSteps());
            setEngineStatus('loading');
            setAttempt(value => value + 1);
        };

        // 先取得公开图源，再创建场景。快速切换模式不会令已退出的视图抢占画布。
        // 统一通过 isGlobeViewMode 判断 3D 模式，保证从 2D/2.5D 切回 3D 时仍执行地球底图选择逻辑。
        void selectHomeImagery(isGlobeViewMode(viewMode), import.meta.env, signal).then(imagery => {
            if (signal.aborted) return;
            if (imagery.notice) window.addEventListener('online', retryImagery, { once: true, signal });
            const ctx: BootContext = {
                fail, setNavigation, imagery, retryImagery,
                view: previousView.current,
                remember: view => { previousView.current = view; },
                own: engine => { pending = engine; },
                el, setEngineProgress, setEngineSteps, setEngineStatus, setCursorLabel,
                setZoomLabel, setTileCountLabel, setFpsLabel, setMemLabel,
                publishCredit: current => {
                    if (!signal.aborted) setCredit(imagery.notice
                        ? { ...current, notice: imagery.notice, retry: retryImagery } : current);
                },
            };
            result = viewMode === '2d' ? bootMap2D(ctx) : viewMode === '2.5d' ? bootMap25D(ctx) : bootGlobe(ctx);
            setActiveGlobe(result.engine instanceof Globe3D ? result.engine : null);
        }).catch(error => {
            if (signal.aborted) return;
            fail(error);
            pending?.remove();
        });

        return () => {
            lifetime.abort();
            setCredit(null);
            if (result?.engine instanceof Globe3D) {
                setActiveGlobe(current => current === result?.engine ? null : current);
            }
            result?.teardown();
        };
    }, [viewMode, attempt]);

    if (!canUseWebGPU) {
        return <WebGPUError />;
    }

    return (
        <>
            <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-primary)]">
                <TopToolbar viewMode={viewMode} onViewModeChange={handleViewModeChange}
                    onFlyTo={engineStatus === 'ready' ? navigation?.locate : undefined} />
                <PanelGroup direction="horizontal" className="min-h-0 flex-1">
                    <Panel
                        ref={leftPanelRef}
                        defaultSize={18}
                        minSize={0}
                        collapsible
                        className="min-w-0"
                    >
                        <LeftPanel />
                    </Panel>
                    <PanelResizeHandle className="w-px shrink-0 bg-[var(--border)] transition-colors hover:bg-[var(--accent)]" />
                    <Panel defaultSize={62} minSize={30} className="relative min-w-0">
                        <MapViewport mapContainerRef={mapContainerRef} />
                        {engineStatus === 'ready' && credit && (
                            <div aria-live="polite"
                                className="absolute right-4 bottom-4 left-4 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs text-white pointer-events-none">
                                {credit.ion && (
                                    <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded bg-black/80 px-2 py-1">
                                        <a href="https://cesium.com/" target="_blank" rel="noopener noreferrer">
                                            <img className="h-6" src="https://assets.ion.cesium.com/ion-credit.png" alt="Cesium ion" />
                                        </a>
                                        <img className="h-5" src="https://dev.virtualearth.net/Branding/logo_powered_by.png" alt="Powered by Bing" />
                                        {credit.ion.upgrade && (
                                            <a href="https://cesium.com/pricing/" target="_blank" rel="noopener noreferrer"
                                                className="underline underline-offset-2">Upgrade for commercial use.</a>
                                        )}
                                        <details className="max-w-full">
                                            <summary className="cursor-pointer">影像署名</summary>
                                            <p className="max-w-sm break-words py-1">{credit.ion.providers.join(' · ')}</p>
                                        </details>
                                    </div>
                                )}
                                <span className="pointer-events-auto max-w-full rounded bg-black/75 px-2 py-1 break-words">
                                    {credit.notice && <span>{credit.notice} · </span>}
                                    {credit.href ? (
                                        <a href={credit.href} target="_blank" rel="noopener noreferrer"
                                            className="underline underline-offset-2">{credit.attribution}</a>
                                    ) : credit.attribution}
                                </span>
                                {credit.retry && (
                                    <button type="button" onClick={credit.retry}
                                        className="pointer-events-auto rounded bg-black/75 px-2 py-1 underline underline-offset-2 hover:bg-black">
                                        重试在线底图
                                    </button>
                                )}
                            </div>
                        )}
                    </Panel>
                    <PanelResizeHandle className="w-px shrink-0 bg-[var(--border)] transition-colors hover:bg-[var(--accent)]" />
                    <Panel
                        ref={rightPanelRef}
                        defaultSize={20}
                        minSize={0}
                        collapsible
                        className="min-w-0"
                    >
                        <RightPanel globe={activeGlobe} />
                    </Panel>
                </PanelGroup>
                <StatusBar
                    cursorLabel={cursorLabel}
                    zoomLabel={zoomLabel}
                    tileCountLabel={tileCountLabel}
                    fpsLabel={fpsLabel}
                    memLabel={memLabel}
                />
            </div>
            {engineStatus === 'error' && (
                <div role="alert" className="fixed inset-0 z-50 grid place-items-center bg-black/60">
                    <section className="max-w-md rounded-xl border border-[var(--border)] bg-[var(--bg-primary)] p-6 shadow-xl">
                        <h2 className="font-semibold">地图渲染中断</h2>
                        <p className="my-3 text-sm">请检查浏览器的硬件加速设置和 GPU 是否可用，然后重试。</p>
                        <button type="button" className="rounded bg-[var(--accent)] px-4 py-2 font-medium text-[var(--bg-primary)]"
                            onClick={() => {
                                setEngineStatus('loading');
                                setEngineProgress(0);
                                setEngineSteps(createInitialEngineSteps());
                                setAttempt(value => value + 1);
                            }}>
                            重新加载地图
                        </button>
                    </section>
                </div>
            )}
            {engineStatus === 'loading' && (
                <InitLoading progress={engineProgress} steps={engineSteps} />
            )}
        </>
    );
}
