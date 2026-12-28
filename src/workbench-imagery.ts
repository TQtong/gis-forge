// 仅按需引入错误类型与 MapFull 类型契约，避免经由 preset-full 桶入口拉入 Globe3D 与 extensions。
import { GeoForgeError, GeoForgeErrorCode } from './packages/preset-2d/src/map-2d.ts';
import type { MapFull } from './packages/preset-full/src/map-full.ts';
import {
  OSM_BASEMAP,
  readOnlineSource,
  selectHomeImagery,
  type ImageryEnvironment,
  type BasemapCredit,
  type OnlineSource,
} from './globe-imagery.ts';

/** Local complete WGS84 matrix stays warm even during online operation. */
export const EARTH_LAYER = 'home-natural-earth';
/** This inline source is owned by the workbench and removed atomically with its layer. */
export const AERIAL_LAYER = 'workbench-imagery';
const LOCAL: BasemapCredit = { attribution: 'Natural Earth II', href: 'https://www.naturalearthdata.com/' };
/** Metadata already has a separate 15 second deadline. */
const ROOT_TIMEOUT = 30_000;
/** A transient detail failure keeps its parent and gets a chance to retry. */
const DETAIL_TIMEOUT = 45_000;

/**
 * Decide whether the online imagery controller owns retry and user feedback.
 * @param cause Map error payload.
 * @returns False for GPU failures, worker failures and errors in other sources.
 * @example isRecoverableImageryError(event.error)
 * @stability internal
 */
export function isRecoverableImageryError(cause: unknown): boolean {
  return cause instanceof GeoForgeError && cause.code === GeoForgeErrorCode.SOURCE_LOAD_FAILED &&
    cause.context?.layerId === AERIAL_LAYER;
}

/** Active source and user preference are distinct while offline or connecting. */
export interface WorkbenchCredit extends BasemapCredit {
  /** Online imagery is actually drawing. */ readonly online: boolean;
  /** The user has requested online imagery. */ readonly requested: boolean;
  /** The deployed configuration permits network imagery. */ readonly available: boolean;
  /** Metadata, world roots or the first draped photograph are still loading. */ readonly loading: boolean;
}

/** Lifecycle of a single controller attached after local imagery is ready. */
export interface WorkbenchImagery {
  /**
   * Toggle the online layer without replacing the map or touching the DEM.
   * @param enabled Whether to prefer online photographs.
   * @example imagery.setOnline(false)
   * @stability internal
   */
  setOnline(enabled: boolean): void;
  /** Detach observers and cancel outstanding requests. @example imagery.dispose() @stability internal */
  dispose(): void;
}

/**
 * Add the local matrix before map.ready(). It provides instant offline display and
 * stays warm in cache while online Web Mercator imagery seamlessly covers both poles.
 * @param map Persistent world map.
 * @param base Base URL of the Vite deployment.
 * @example addLocalEarth(map, import.meta.env.BASE_URL)
 * @stability internal
 */
export function addLocalEarth(map: MapFull, base = '/'): void {
  const prefix = base.endsWith('/') ? base : `${base}/`;
  map.addLayer({
    id: EARTH_LAYER,
    type: 'raster',
    source: {
      type: 'raster',
      scheme: 'geographic',
      tmsFlipY: true,
      maxzoom: 2,
      // 冷启动先以 z=0（2 张全球根瓦片，25.5 KB）瞬时出图，随后后台按视口流式细化到 z=2。
      rootLevel: 0,
      tiles: [prefix + 'NaturalEarthII/{z}/{x}/{y}.jpg'],
    },
  });
}

/**
 * Resolve the configured source once per connection. All three projections
 * retain the same source and credit. No listener depends on camera mode or zoom.
 * @param map Map with a resident local world.
 * @param env Public build configuration. An explicit off disables online requests.
 * @param publish Publish only active, same-generation sources.
 * @returns Idempotent teardown and online visibility toggle.
 * @example const imagery = connectWorkbenchImagery(map, import.meta.env, setCredit)
 * @stability internal
 */
export function connectWorkbenchImagery(
  map: MapFull,
  env: ImageryEnvironment,
  publish: (state: WorkbenchCredit) => void,
): WorkbenchImagery {
  const url = env.VITE_GLOBE_IMAGERY_URL?.trim() ?? OSM_BASEMAP.url;
  const available = !!url && url.toLowerCase() !== 'off';
  let requested = available,
    disposed = false,
    warming = false,
    partial = false,
    active = false;
  let request: AbortController | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let monitor: ReturnType<typeof setTimeout> | undefined;
  let source: OnlineSource | undefined;

  /**
   * Cancel the current generation before removing its inline source. A late
   * completion can no longer switch the active credit or remove a newer layer.
   * @param release Drop the online imagery lease, e.g. on network loss.
   * @example cancel(true)
   */
  function cancel(release: boolean): void {
    request?.abort();
    request = undefined;
    clearTimeout(timeout);
    clearTimeout(monitor);
    timeout = monitor = undefined;
    active = warming = partial = false;
    map.setPaintProperty(EARTH_LAYER, 'raster-polar-only', false);
    map.setLayoutProperty(EARTH_LAYER, 'visibility', 'visible');
    if (!map.getLayer(AERIAL_LAYER)) return;
    if (release || !source) {
      map.removeLayer(AERIAL_LAYER);
      source = undefined;
    } else map.setLayoutProperty(AERIAL_LAYER, 'visibility', 'none');
  }

  /**
   * Retain the local world while reporting a missing source or degraded connection.
   * @param notice Short status for the attribution strip.
   * @param retryable Offer the retry control.
   * @example fallback('当前离线', false)
   */
  function fallback(notice?: string, retryable = true): void {
    if (disposed) return;
    cancel(true);
    publish({
      ...LOCAL,
      available,
      requested,
      online: false,
      loading: false,
      notice,
      retry: retryable && requested ? start : undefined,
    });
  }

  /** Change both visibility flags before the next frame.
   * @param next Loaded imagery metadata.
   * @example reveal(metadata)
   */
  function reveal(next: OnlineSource): void {
    clearTimeout(timeout);
    timeout = undefined;
    source = next;
    warming = false;
    map.setPaintProperty(AERIAL_LAYER, 'raster-preload', false);
    // Online Web Mercator imagery extends its own boundary texels seamlessly across ±85.051° → ±90°.
    // Hide the local Natural Earth II matrix (keeping its root cache warm for instant offline fallback)
    // instead of stamping mismatched circular polar cutouts on top of Bing/OSM imagery.
    map.setPaintProperty(EARTH_LAYER, 'raster-polar-only', false);
    map.setLayoutProperty(EARTH_LAYER, 'visibility', 'none');
    map.setLayoutProperty(AERIAL_LAYER, 'visibility', 'visible');
    active = true;
    publish({ ...next.credit, requested, available, online: true, loading: false });
  }

  /**
   * Keep the local surface while the pitched camera requests real detail.
   * A visible preloading layer participates in scheduling but writes no depth.
   * @param next Source with a complete root matrix.
   * @example prepare(metadata)
   */
  function prepare(next: OnlineSource): void {
    if (map.currentMode !== '25d') {
      reveal(next);
      return;
    }
    clearTimeout(timeout);
    source = next;
    warming = true;
    map.setPaintProperty(AERIAL_LAYER, 'raster-preload', true);
    map.setLayoutProperty(AERIAL_LAYER, 'visibility', 'visible');
    timeout = setTimeout(() => {
      if (warming && !disposed && source === next) fallback('在线地形影像加载超时');
    }, DETAIL_TIMEOUT);
    publish({ ...LOCAL, requested, available, online: false, loading: true, notice: '正在加载近景影像' });
  }

  /**
   * Request an initial image matrix in the background. Membership and signal
   * are rechecked after both asynchronous boundaries, including rapid retries.
   * @param signal Connection lifetime.
   * @returns Settles after online display or a handled connection failure.
   * @example await load(signal)
   */
  async function load(signal: AbortSignal): Promise<void> {
    try {
      const imagery = await selectHomeImagery(true, env, signal);
      if (signal.aborted || disposed) return;
      if (imagery.notice) {
        fallback(imagery.notice);
        return;
      }
      const next = imagery.aerial ?? readOnlineSource(url, env);
      if (!next) {
        fallback('底图配置无效', false);
        return;
      }
      // Hidden while warming up. An incomplete source must never clear the base.
      map.addLayer({
        id: AERIAL_LAYER,
        type: 'raster',
        beforeId: EARTH_LAYER,
        source: { type: 'raster', tiles: [next.url], maxzoom: next.maximumLevel },
        layout: { visibility: 'none' },
      });
      const layer = map.scene.layers.get(AERIAL_LAYER);
      if (!layer?.whenReady) {
        fallback('影像图层初始化失败');
        return;
      }
      timeout = setTimeout(() => {
        if (!signal.aborted) fallback('在线底图连接超时');
      }, ROOT_TIMEOUT);
      await layer.whenReady();
      if (signal.aborted || disposed || map.scene.layers.get(AERIAL_LAYER) !== layer) return;
      if (!layer.isLoaded) {
        fallback('在线底图不可用');
        return;
      }
      prepare(next);
    } catch (error) {
      if (signal.aborted || disposed) return;
      const notice =
        error instanceof DOMException && error.name === 'TimeoutError' ? '在线底图连接超时' : '在线底图不可用';
      fallback(notice);
    }
  }

  /** Start or resume only on an explicit request or a network transition. @example start() */
  function start(): void {
    if (!requested || disposed || !available || active || warming) return;
    if (!navigator.onLine) {
      fallback('当前离线', false);
      return;
    }
    if (source && map.getLayer(AERIAL_LAYER)) {
      prepare(source);
      return;
    }
    cancel(true);
    request = new AbortController();
    publish({ ...LOCAL, requested, available, online: false, loading: true, notice: '正在加载在线影像' });
    void load(request.signal);
  }

  /** Hold usable photographs during partial failures and retire the preview atomically. @example check() */
  function check(): void {
    if (disposed || (!active && !warming)) return;
    const status: unknown = map.scene.layers.get(AERIAL_LAYER)?.getData?.();
    if (!status || typeof status !== 'object') return;
    if (warming) {
      if (source && 'surfaceReady' in status && status.surfaceReady === true) reveal(source);
      return;
    }
    // A single failed edge tile must not drop dozens of usable photographs
    // and replace them all with the local z2 world after the retry deadline.
    const usable = 'hasTerrainImagery' in status && status.hasTerrainImagery === true;
    const failed = 'failedTiles' in status && Number(status.failedTiles) > 0;
    if (partial !== failed && source) {
      partial = failed;
      publish({ ...source.credit, requested, available, online: true, loading: false,
        notice: failed ? '部分影像加载失败，正在重试' : source.credit.notice });
    }
    if (!usable && failed) {
      monitor ??= setTimeout(() => {
        if (!disposed && active) fallback('在线影像缺失');
      }, DETAIL_TIMEOUT);
    } else if (monitor !== undefined) {
      clearTimeout(monitor);
      monitor = undefined;
    }
  }

  /** Stop outstanding requests when offline and leave the user's preference intact. @example offline() */
  function offline(): void {
    if (requested) fallback('当前离线', false);
  }

  window.addEventListener('offline', offline);
  window.addEventListener('online', start);
  map.on('render', check);
  map.on('error', check);
  if (available) start();
  else fallback(undefined, false);
  return {
    setOnline(enabled) {
      if (disposed || !available) return;
      requested = enabled;
      if (enabled) start();
      else {
        cancel(false);
        publish({ ...LOCAL, requested, available, online: false, loading: false });
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', start);
      map.off('render', check);
      map.off('error', check);
      cancel(true);
    },
  };
}
