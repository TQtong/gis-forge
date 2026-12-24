import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  ArrowUpRight, Building2, CircleHelp, Crosshair, Expand, Layers3, LoaderCircle,
  Minus, Play, Plus, Square, Waves, X,
} from 'lucide-react';
import { GeoForgeErrorCode, MapFull, type Feature } from '../packages/preset-full/src/index.ts';
import { regionData } from './region-data.ts';
import { harborData } from './harbor-data.ts';
import './harbor.css';

/** Same anchor as the central tower in the fictional harbour dataset, in degrees. */
const ANCHOR: [number, number] = [121.495, 31.24];
/** The landmark occupies the same fraction of the screen on desktop and on small displays. */
const LOCAL_ZOOM = 15.45;
/** UnifiedView accounts for the shorter viewport dimension when fitting a globe. */
const GLOBE_ZOOM = 2.25;
const LOCAL_PITCH = 45, SPATIAL_PITCH = 62, LOCAL_BEARING = 24;
const RAD = Math.PI / 180;
/** City detail becomes available at this zoom. */
const DISTRICT_ZOOM = 11.4;
/** Blend city-scale cartography into the local Natural Earth overview. */
const REGION_START = 6.25, REGION_END = 8.25;
const REGION = [['land','fill'], ['routes','line'], ['places','circle']] as const;
/** Durations in milliseconds for a city tilt, a global flight and a rest between tour legs. */
const TILT_MS = 1050, FLIGHT_MS = 2600, REST_MS = 1450;
/** Keep React text updates independent of GPU frame rate. */
const READOUT_MS = 95;
const VIEWS = [
  ['2d', '2D', '正交平面'], ['25d', '2.5D', '倾斜地图'], ['3d', '3D', '三维地球'],
] as const;
const LAYERS = [
  ['ground', '街区', 'fill'], ['water', '水系', 'fill'], ['parks', '绿地', 'fill'],
  ['roads', '道路', 'line'], ['buildings', '建筑', 'fill-extrusion'],
  ['mesh', '立体桥梁', 'mesh'], ['points', '地标', 'circle'],
] as const;
type ViewMode = typeof VIEWS[number][0];
type Panel = 'layers' | 'help' | null;
type Command = ViewMode | 'near' | 'overview' | 'tour' | 'in' | 'out' | 'stop';

/** React only reflects the active engine. A mode change never remounts the surface. */
interface Controls {
  /** Navigate, begin a guided flight or stop it. */
  run(command: Command): void;
  /** Update one visibility flag without reconstructing its source. */
  toggle(id: string): void;
}

/**
 * Frame the district while leaving the central high rise visible on short viewports.
 * @param host WebGPU surface container.
 * @returns A continuous zoom level for the local bookmark.
 * @example cityZoom(container)
 */
function cityZoom(host: HTMLElement): number {
  const factor = Math.min(host.clientHeight / 800, host.clientWidth / 860);
  return LOCAL_ZOOM + Math.log2(Math.max(0.5, Math.min(1.5, factor)));
}

/**
 * Present concise feedback while retaining the engine's reported cause.
 * @param reason Rejected operation or emitted error.
 * @returns A visible error message.
 * @example describeFailure(error)
 */
function describeFailure(reason: unknown): string {
  if (!navigator.gpu) return '当前环境无法使用 WebGPU，请用支持 WebGPU 的浏览器打开本地页面。';
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * Install the imagery, regional cartography and district sources once, in draw order.
 * @param map The sole owner of GPU resources and feature state.
 * @returns Nothing.
 * @example addHarbor(map)
 */
function addHarbor(map: MapFull): void {
  // Resolve bundled Natural Earth II tiles against Vite's BASE_URL so subpath
  // deployments (e.g. GitHub Pages /gis-forge/) load offline imagery reliably.
  const base = import.meta.env.BASE_URL ?? '/';
  const earth = {
    type: 'raster', tiles: [`${base.endsWith('/') ? base : `${base}/`}NaturalEarthII/{z}/{x}/{y}.jpg`],
    scheme: 'geographic' as const,
    tmsFlipY: true, maxzoom: 2,
  };
  map.addSource('earth', earth);
  map.addLayer({ id: 'earth', source: 'earth', type: 'raster' });
  for (const [name,type] of REGION) {
    map.addSource(name, {type:'geojson', data:{type:'FeatureCollection', features:regionData[name]}});
    map.addLayer({id:name, type, source:name, minzoom:REGION_START,paint:{'cartographic-offset':true}});
  }
  // Opacity changes update only per-draw uniforms. No sources or vertex buffers
  // are rebuilt when the geographical view passes through the overview interval.
  let previous = 1;
  map.on('move', () => {
    const t = Math.max(0, Math.min(1, (map.getZoom() - REGION_START) / (REGION_END - REGION_START)));
    const alpha = t*t*(3-2*t);
    if (alpha === previous) return;
    previous = alpha;
    for (const [id,type] of REGION) map.setPaintProperty(id, type+'-opacity', alpha);
  });
  for (const [name, , type] of LAYERS) {
    map.addSource(name, { type: 'geojson', data: { type: 'FeatureCollection', features: harborData[name] } });
    map.addLayer({ id: name, type, source: name, minzoom: DISTRICT_ZOOM,
      paint: name === 'buildings' ? { 'selection-marker': true } : undefined });
  }
  map.setFeatureState({ source: 'buildings', id: 'beacon' }, { selected: true });
}

/**
 * Full-window interactive harbour, with a cancellable round trip through all three projections.
 * @returns Scene controls, status, and an uninterrupted WebGPU drawing surface.
 * @example <HarborScene />
 * @stability experimental
 */
export function HarborScene(): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const controls = useRef<Controls | null>(null);
  const tools = useRef<HTMLDivElement>(null);
  const [attempt, retry] = useState(0);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [message, notify] = useState('');
  const [panel, showPanel] = useState<Panel>(null);
  const [touring, setTouring] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [selection, select] = useState<Feature | undefined>();
  const [view, report] = useState({ mode: '25d' as ViewMode, lon: ANCHOR[0], lat: ANCHOR[1], zoom: LOCAL_ZOOM });
  const ready = phase === 'ready';

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const scope = new AbortController(), { signal } = scope;
    let owner: MapFull | undefined;
    let timer: number | undefined;
    let lastPick = 0;
    setPhase('loading');
    setHidden(new Set());
    notify('');
    setTouring(false);
    select(harborData.buildings.find(feature => feature.id === 'beacon'));

    /**
     * Delay construction by one microtask so StrictMode's preliminary mount owns no GPU device.
     * @param element Map container of this mount.
     * @returns Resolves after the source, render pipeline and interactions are ready.
     * @example await start(container)
     */
    async function start(element: HTMLElement): Promise<void> {
      if (signal.aborted) return;
      const map = new MapFull({
        container: element, mode: '25d', center: [...ANCHOR], zoom: cityZoom(element),
        pitch: LOCAL_PITCH, bearing: LOCAL_BEARING, accessibleTitle: '江湾港互动地图',
      });
      owner = map;
      let selected: string | number = 'beacon';
      let lastRead = -Infinity;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

      /** Synchronize the readout after gestures or flight frames. @returns Nothing. @example read() */
      function read(): void {
        if (signal.aborted) return;
        const [lon, lat] = map.getCenter(), zoom = map.getZoom(), mode = map.currentMode;
        report(old => old.lon === lon && old.lat === lat && old.zoom === zoom && old.mode === mode
          ? old : { lon, lat, zoom, mode });
      }

      /** A new gesture invalidates later tour legs. @returns Nothing. @example interrupt() */
      function interrupt(): void {
        if (timer === undefined) return;
        window.clearTimeout(timer);
        timer = undefined;
        setTouring(false);
        map.stop();
      }

      /**
       * Change projection in place. The visible target and scale belong to the user.
       * @param mode Requested projection from the toolbar or its keyboard shortcut.
       * @example navigate('3d')
       */
      function navigate(mode: ViewMode): void {
        if (map.currentMode === mode) return;
        const pitch = mode === '25d' ? LOCAL_PITCH : mode === '3d' && map.getZoom() >= DISTRICT_ZOOM ? SPATIAL_PITCH : 0;
        map.setMode(mode, { duration: reduced.matches ? 0 : TILT_MS, pitch });
        read();
      }

      /**
       * Visit one camera bookmark in the active projection.
       * @param near True for the harbour, false for the overview centred on the current target.
       * @returns Travel time in milliseconds.
       * @example bookmark(false)
       */
      function bookmark(near: boolean): number {
        map.stop();
        const mode = map.currentMode;
        const pitch = mode === '3d' ? SPATIAL_PITCH : mode === '25d' ? LOCAL_PITCH : 0;
        const zoom = near ? cityZoom(element) : GLOBE_ZOOM;
        const duration = reduced.matches ? 0 : Math.abs(zoom - map.getZoom()) > 3 ? FLIGHT_MS : TILT_MS;
        map.flyTo({
          center: near ? [...ANCHOR] : map.getCenter(), zoom, duration,
          pitch: near ? pitch * RAD : 0,
          bearing: near && mode !== '2d' ? LOCAL_BEARING * RAD : 0,
        });
        return duration;
      }

      /**
       * Tour the area and return to the harbour without changing the selected mode.
       * @param step Zero-based route index.
       * @example tour(0)
       */
      function tour(step: number): void {
        if (signal.aborted) return;
        const route = [true, false, true];
        if (step === route.length) {
          timer = undefined;
          setTouring(false);
          return;
        }
        try {
          const time = bookmark(route[step]);
          timer = window.setTimeout(() => tour(step + 1), time + (step + 1 === route.length ? 0 : REST_MS));
        } catch (error) {
          timer = undefined;
          setTouring(false);
          notify(describeFailure(error));
        }
      }

      /**
       * Preserve selection when the building is out of view. Drop stale GPU reads.
       * @param point Map-relative CSS pixel pair.
       * @returns Resolves after processing the visible feature ID.
       * @example await pick([200, 240])
       */
      async function pick(point: [number, number]): Promise<void> {
        const seq = ++lastPick;
        try {
          const hits = await map.queryRenderedFeatures(point, { layers: ['buildings'] });
          if (signal.aborted || seq !== lastPick) return;
          const next = hits.find(hit => hit.id != null && (!hit._layerId || hit._layerId === 'buildings'));
          if (!next || next.id == null || next.id === selected) return;
          map.setFeatureState({ source: 'buildings', id: selected }, { selected: false });
          map.setFeatureState({ source: 'buildings', id: next.id }, { selected: true });
          selected = next.id;
          select(next);
        } catch (error) {
          if (!signal.aborted && seq === lastPick) notify(describeFailure(error));
        }
      }

      map.on('click', event => { if ('point' in event) void pick(event.point); });
      map.on('error', event => {
        if (signal.aborted || !event.error) return;
        notify(describeFailure(event.error));
        if (event.error.code === GeoForgeErrorCode.GPU_DEVICE_LOST) {
          interrupt();
          controls.current = null;
          setPhase('failed');
        }
      });
      map.on('render', () => {
        const now = performance.now();
        if (now - lastRead >= READOUT_MS) { lastRead = now; read(); }
      });
      map.on('moveend', read);
      map.on('zoom', read);
      map.on('modechange', read);
      element.addEventListener('pointerdown', interrupt, { signal, capture: true });
      element.addEventListener('wheel', interrupt, { signal, capture: true, passive: true });

      // Both synchronous registration failures and asynchronous pipeline failures
      // are handled by the same startup path, including GPU resource retirement.
      addHarbor(map);
      await map.ready();
      if (signal.aborted) return;
      controls.current = {
        run(command) {
          try {
            const stopTour = command === 'tour' && timer !== undefined;
            interrupt();
            if (stopTour) return;
            if (command === 'stop') map.stop();
            else if (command === 'tour') { setTouring(true); tour(0); }
            else if (command === 'near' || command === 'overview') bookmark(command === 'near');
            else if (command === 'in' || command === 'out') {
              const zoom = Math.min(22, Math.max(0, map.getZoom() + (command === 'in' ? 1 : -1)));
              map.stop();
              map.setZoom(zoom, { duration: reduced.matches ? 0 : 340 });
            } else navigate(command);
          } catch (error) {
            notify(describeFailure(error));
          }
        },
        toggle(id) {
          try {
            const visible = !map.getLayerVisibility(id);
            if (id === 'land') {
              for (const [region] of REGION) map.setLayerVisibility(region, visible);
            } else map.setLayerVisibility(id, visible);
            if (id === 'buildings') lastPick++;
            setHidden(previous => {
              const next = new Set(previous);
              if (visible) next.delete(id); else next.add(id);
              return next;
            });
          } catch (error) {
            notify(describeFailure(error));
          }
        },
      };
      read();
      setPhase('ready');
    }

    void Promise.resolve().then(() => start(container)).catch(error => {
      if (signal.aborted) return;
      notify(describeFailure(error));
      setPhase('failed');
      owner?.remove();
      owner = undefined;
    });
    return () => {
      scope.abort();
      window.clearTimeout(timer);
      controls.current = null;
      owner?.remove();
    };
  }, [attempt]);

  useEffect(() => {
    const scope = new AbortController(), { signal } = scope;
    window.addEventListener('pointerdown', event => {
      if (event.target instanceof Node && !tools.current?.contains(event.target)) showPanel(null);
    }, { signal });
    window.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || event.repeat) return;
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable=true]')) return;
      if (event.code === 'Space' && event.target instanceof HTMLElement && event.target.closest('button,a')) return;
      if (event.key === 'Escape') showPanel(null);
      const keys: Record<string, Command> = {
        '1': '2d', '2': '25d', '3': '3d', ' ': 'tour', Home: 'near', Escape: 'stop', '+': 'in', '-': 'out',
      };
      const command = keys[event.key];
      if (command && controls.current) {
        event.preventDefault();
        controls.current.run(command);
      }
    }, { signal });
    return () => scope.abort();
  }, []);

  const name = String(selection?.properties.name ?? '');
  const height = Number(selection?.properties.height);
  return (
    <main className="harbor" aria-label="江湾港多维场景">
      <div className="harbor-map" ref={host} />

      <header className="harbor-title harbor-plate">
        <Waves size={27} aria-hidden="true" />
        <strong>GIS-Forge</strong>
        <h1>江湾港</h1>
      </header>

      <div className="harbor-tools" ref={tools}>
        <div className="harbor-toolstrip harbor-plate">
          <button type="button" aria-label="图层" aria-expanded={panel === 'layers'} disabled={!ready}
            onClick={() => showPanel(old => old === 'layers' ? null : 'layers')}>
            <Layers3 size={18} /><span>图层</span>
          </button>
          <button type="button" aria-label="操作说明" title="操作说明" aria-expanded={panel === 'help'}
            onClick={() => showPanel(old => old === 'help' ? null : 'help')}><CircleHelp size={19} /></button>
          <a href="?classic=1" title="打开经典版" aria-label="经典版"><span>经典版</span><ArrowUpRight size={16} /></a>
        </div>
        {panel && <section className="harbor-popup harbor-plate" aria-label={panel === 'layers' ? '场景图层' : '操作说明'}>
          <header><h2>{panel === 'layers' ? '场景图层' : '操作说明'}</h2>
            <button type="button" aria-label="关闭" onClick={() => showPanel(null)}><X size={16} /></button>
          </header>
          {panel === 'layers' ? <>
            <button type="button" role="switch" aria-checked={!hidden.has('land')}
              onClick={() => controls.current?.toggle('land')}>
              区域底图<span className="harbor-switch" aria-hidden="true" />
            </button>
            {LAYERS.map(([id, label]) => (
              <button type="button" key={id} role="switch" aria-checked={!hidden.has(id)}
                onClick={() => controls.current?.toggle(id)}>
                {label}<span className="harbor-switch" aria-hidden="true" />
              </button>
            ))}
            {view.zoom < DISTRICT_ZOOM && <p>点击「近景」返回街区查看这些图层。</p>}
          </> : <dl>
            <dt>选择建筑</dt><dd>点击楼体</dd>
            <dt>平移</dt><dd>拖动地图</dd>
            <dt>缩放</dt><dd>滚轮或 + / −</dd>
            <dt>倾斜和旋转</dt><dd>按住中键拖动</dd>
            <dt>原地切换模式</dt><dd>2D / 2.5D / 3D 按钮或数字键 1 / 2 / 3</dd>
            <dt>查看整个地球</dt><dd>选择 3D，再点「全景」</dd>
            <dt>开始或停止巡航</dt><dd>空格</dd>
            <dt>返回近景</dt><dd>Home</dd>
            <dt>中断动画</dt><dd>Esc</dd>
          </dl>}
        </section>}
      </div>

      {ready && <>
        {selection && <aside className="harbor-selection harbor-plate" aria-label="选中建筑" aria-live="polite">
          <Building2 size={24} aria-hidden="true" />
          <div><strong title={name}>{name}</strong><small>ID {selection.id}</small></div>
          {Number.isFinite(height) && <div className="harbor-height"><strong>{height}</strong><small>米</small></div>}
        </aside>}
        <div className="harbor-zoom harbor-plate" role="group" aria-label="地图缩放">
          <button type="button" aria-label="放大" disabled={view.zoom >= 22} onClick={() => controls.current?.run('in')}><Plus size={19} /></button>
          <button type="button" aria-label="缩小" disabled={view.zoom <= 0} onClick={() => controls.current?.run('out')}><Minus size={19} /></button>
        </div>
        <nav className="harbor-dock harbor-plate" aria-label="视角">
          <button type="button" className="harbor-bookmark" title="返回江湾港近景，保持当前模式" onClick={() => controls.current?.run('near')}>
            <Crosshair size={17} />近景
          </button>
          <button type="button" className="harbor-bookmark" title="拉远查看全景，保持当前模式" onClick={() => controls.current?.run('overview')}>
            <Expand size={17} />全景
          </button>
          <div role="group" aria-label="投影模式">
            {VIEWS.map(([id, label, title]) => <button type="button" key={id} title={title}
              aria-pressed={view.mode === id} onClick={() => controls.current?.run(id)}>{label}</button>)}
          </div>
          <button type="button" className="harbor-tour" aria-pressed={touring} aria-label={touring ? '停止巡航' : '自动巡航'}
            onClick={() => controls.current?.run('tour')}>
            {touring ? <Square size={13} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
            {touring ? '停止' : '巡航'}
          </button>
        </nav>
      </>}

      {(phase !== 'ready' || message) && <div className="harbor-notice harbor-plate" role={message ? 'alert' : 'status'}>
        {phase === 'loading' && <><LoaderCircle className="harbor-loader" size={19} />正在载入江湾港</>}
        {phase !== 'loading' && <><p>{message}</p>
          {phase === 'failed' ? <button type="button" onClick={() => retry(n => n + 1)}>重新加载</button>
            : <button type="button" aria-label="关闭提示" onClick={() => notify('')}><X size={17} /></button>}
        </>}
      </div>}
      <footer className="harbor-status">
        <span>{Math.abs(view.lon).toFixed(5)}°{view.lon < 0 ? 'W' : 'E'}　{Math.abs(view.lat).toFixed(5)}°{view.lat < 0 ? 'S' : 'N'}
          <b>缩放 {view.zoom.toFixed(2)}</b></span>
        <span className="harbor-hint">拖动平移　滚轮缩放　中键旋转　点击选择建筑</span>
        <span>虚构街区 · Natural Earth</span>
      </footer>
    </main>
  );
}
