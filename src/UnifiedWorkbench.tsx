import * as React from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { MapFull } from './packages/preset-full/src/index.ts';
import { InitLoading, WebGPUError } from './components/loading';
import { TopToolbar } from './components/layout/TopToolbar';
import { LeftPanel } from './components/layout/LeftPanel';
import { RightPanel } from './components/layout/RightPanel';
import { MapViewport } from './components/layout/MapViewport';
import { StatusBar } from './components/layout/StatusBar';
import { normalizeViewMode, type MapViewMode } from './components/toolbar/ViewModeSwitch';
import { createSearchNavigation, type SearchNavigation } from './search-navigation.ts';
import { addLocalEarth, connectWorkbenchImagery, isRecoverableImageryError, type WorkbenchCredit } from './workbench-imagery.ts';

/** One persistent scene behind the three explicit projection buttons. */
export function UnifiedWorkbench(): React.ReactElement {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const mapRef = React.useRef<MapFull | null>(null);
  const navigationRef = React.useRef<SearchNavigation | undefined>(undefined);
  const imageryRef = React.useRef<{ dispose(): void } | undefined>(undefined);
  const [mode, setMode] = React.useState<MapViewMode>('3d');
  const [activeMap, setActiveMap] = React.useState<MapFull | null>(null);
  const [status, setStatus] = React.useState<'loading' | 'ready' | 'error'>('loading');
  const [credit, setCredit] = React.useState<WorkbenchCredit | null>(null);
  const [cursor, setCursor] = React.useState('—');
  const [zoom, setZoom] = React.useState('—');
  const [tiles, setTiles] = React.useState('—');
  const [fps, setFps] = React.useState('—');
  const [memory, setMemory] = React.useState('—');
  const [error, setError] = React.useState<unknown>();

  React.useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    let disposed = false;
    const map = new MapFull({ container: host, mode: '3d', center: [116.3974, 39.9093], zoom: 2.25,
      pitch: 0, accessibleTitle: 'GIS-Forge 统一 2D 2.5D 3D 地图' });
    mapRef.current = map;
    setActiveMap(map);
    // Resolve bundled Natural Earth II tiles against Vite's BASE_URL so subpath
    // deployments (e.g. GitHub Pages /gis-forge/) never request from site root.
    addLocalEarth(map, import.meta.env.BASE_URL);
    map.addSource('ugis-terrain', { type: 'cesium-terrain', url: 'https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/' });
    map.addLayer({ id: 'terrain-3d', type: 'cesium-terrain', source: 'ugis-terrain',
      paint: { 'terrain-exaggeration': 1.8, 'terrain-ambient': 0.3, 'terrain-light-direction': [-0.5, -0.7, 1] },
      layout: { 'terrain-max-screen-space-error': 4 } });
    // The imagery controller reports retry and fallback in the attribution strip.
    // A single unavailable photograph must not block navigation or hide terrain.
    const onError = (event: { error?: unknown }): void => {
      if (disposed || isRecoverableImageryError(event.error)) return;
      setError(event.error);
      setStatus('error');
    };
    const onMove = (): void => {
      const current = map.currentMode;
      setMode(current === '25d' ? '2.5d' : current);
      setZoom(`Z${map.getZoom().toFixed(2)}  P${map.getPitch().toFixed(1)}°  B${map.getBearing().toFixed(1)}°`);
    };
    let frameStart = performance.now(), frameCount = 0;
    const onRender = (): void => {
      frameCount++;
      const now = performance.now();
      if (now - frameStart >= 1000) { setFps(String(Math.round(frameCount * 1000 / (now - frameStart)))); frameStart = now; frameCount = 0; }
      let visible = 0, bytes = 0;
      for (const layer of map.scene.layers.values()) {
        const data = layer.getData?.();
        if (data && typeof data === 'object') {
          if ('visibleTiles' in data) visible += Number(data.visibleTiles) || 0;
          if ('cacheBytes' in data) bytes += Number(data.cacheBytes) || 0;
        }
      }
      setTiles(String(visible)); setMemory((bytes / (1024 * 1024)).toFixed(1));
    };
    const onPointer = (event: { type: string; point?: [number, number] }): void => {
      if (event.type !== 'mousemove' || !event.point) return;
      const hit = map.screenToCartographic(...event.point);
      setCursor(hit ? `${hit[0].toFixed(4)}, ${hit[1].toFixed(4)}` : '天空');
    };
    map.on('error', onError); map.on('move', onMove); map.on('render', onRender); map.on('mousemove', onPointer);
    void map.ready().then(() => {
      if (disposed) return;
      imageryRef.current = connectWorkbenchImagery(map, import.meta.env, setCredit);
      navigationRef.current = createSearchNavigation(map, () => host.clientHeight);
      setStatus('ready'); onMove();
    }).catch((cause) => { if (!disposed) { setError(cause); setStatus('error'); } });
    return () => { disposed = true; imageryRef.current?.dispose(); navigationRef.current?.dispose(); map.remove(); mapRef.current = null; setActiveMap(null); };
  }, []);

  const selectMode = React.useCallback((next: MapViewMode): void => {
    const map = mapRef.current;
    if (!map || status !== 'ready') return;
    const canonical = normalizeViewMode(next);
    const target = canonical === '2.5d' ? '25d' : canonical;
    map.setMode(target, { duration: 700, pitch: target === '25d' ? 45 : target === '3d' ? 0 : 0 });
    setMode(canonical);
  }, [status]);
  if (typeof navigator !== 'undefined' && !navigator.gpu) return <WebGPUError />;
  return <>
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-primary)]">
      <TopToolbar viewMode={mode} onViewModeChange={selectMode} onFlyTo={status === 'ready' ? navigationRef.current?.locate : undefined} />
      <PanelGroup direction="horizontal" className="min-h-0 flex-1">
        <Panel defaultSize={18} minSize={0} collapsible className="min-w-0"><LeftPanel /></Panel>
        <PanelResizeHandle className="w-px shrink-0 bg-[var(--border)]" />
        <Panel defaultSize={62} minSize={30} className="relative min-w-0"><MapViewport mapContainerRef={containerRef} />
          {credit && <div className="absolute bottom-4 left-4 right-4 flex justify-end text-xs text-white pointer-events-none"><span className="pointer-events-auto rounded bg-black/75 px-2 py-1">{credit.notice ? `${credit.notice} · ` : ''}{credit.attribution}{credit.retry && <button className="ml-2 underline" onClick={credit.retry}>重试</button>}</span></div>}
        </Panel>
        <PanelResizeHandle className="w-px shrink-0 bg-[var(--border)]" />
        <Panel defaultSize={20} minSize={0} collapsible className="min-w-0"><RightPanel unified={activeMap !== null} /></Panel>
      </PanelGroup>
      <StatusBar cursorLabel={cursor} zoomLabel={zoom} tileCountLabel={tiles} fpsLabel={fps} memLabel={memory} />
    </div>
    {status === 'loading' && <InitLoading progress={45} steps={[{ label: '检测 WebGPU 环境', done: true }, { label: '初始化统一场景', done: false }, { label: '加载底图与地形', done: false }]} />}
    {status === 'error' && <div role="alert" className="fixed inset-0 z-50 grid place-items-center bg-black/60"><section className="rounded-xl border border-[var(--border)] bg-[var(--bg-primary)] p-6"><h2>地图渲染中断</h2><p className="my-3 text-sm">{error instanceof Error ? error.message : '请检查 WebGPU 和网络连接。'}</p></section></div>}
  </>;
}
