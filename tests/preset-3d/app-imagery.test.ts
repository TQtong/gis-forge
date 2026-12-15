import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addPlanarBasemap, connectGlobeImagery, selectHomeImagery, watchAerialTiles, type BasemapCredit,
} from '../../src/globe-imagery.ts';
import type { Map2D } from '../../src/packages/preset-2d/src/map-2d.ts';
import { Geographic, WebMercator, tileUrl } from '../../src/packages/core/src/geo/index.ts';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { coveringTilesGlobe, writeGlobeImageryRegion } from '../../src/packages/globe/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { Globe3D } from '../../src/packages/preset-3d/src/index.ts';
import { createEmptyGlobeGPURefs, type TileManagerState } from '../../src/packages/preset-3d/src/globe-types.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 元数据不含授权信息，可在任意视图里使用同一来源。 */
const aerial = {
  url: 'https://ecn.t1.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=656&n=z', maximumLevel: 21,
  credit: { attribution: 'Bing Maps Aerial', ion: { upgrade: false, providers: ['© Microsoft'] } },
};

describe('home aerial first image and mode lifetime', () => {
  it('times out when even the root images are empty and ignores stale first-image events after retry', () => {
    vi.useFakeTimers();
    const page = createPage(true);
    const stop = connectGlobeImagery(page.globe, c => page.credits.push(c), {}, { aerial });
    const old = page.state.layerId;
    vi.advanceTimersByTime(30_000);
    expect(page.state.tileSource?.scheme).toBe(Geographic);
    page.credits.at(-1)!.retry!();
    page.emit('loaded', old);
    vi.advanceTimersByTime(30_000);
    expect(page.state.tileSource?.scheme).toBe(Geographic);
    page.credits.at(-1)!.retry!();
    page.emit('loaded');
    page.state.hasVisibleImagery = true;
    page.render();
    vi.advanceTimersByTime(30_000);
    expect(page.state.tileSource?.scheme).toBe(WebMercator);
    page.state.hasVisibleImagery = false;
    page.render();
    page.emit('loaded');
    vi.advanceTimersByTime(30_000);
    expect(page.state.tileSource?.scheme).toBe(Geographic);
    page.changeNetwork(false);
    page.changeNetwork(true);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['loaded', 'timeout', 'teardown', 'pan'])('keeps the planar layer and its credit consistent on %s', state => {
    vi.useFakeTimers();
    const tile = { visibleTiles: 12, hasVisibleImagery: false };
    const map = {
      scene: { layers: new Map([['ion-tiles', tile]]) },
      addSource: vi.fn(), addLayer: vi.fn(), removeLayer: vi.fn(), removeSource: vi.fn(), triggerRepaint: vi.fn(),
      on: vi.fn(), off: vi.fn(),
    };
    const api = map as unknown as Map2D;
    const fallback = vi.fn(), fail = vi.fn();
    expect(addPlanarBasemap(api, { aerial })).toBe(aerial.credit);
    expect(map.addSource).toHaveBeenCalledWith('ion-raster', expect.objectContaining({
      tiles: [aerial.url], maxzoom: 21, tileSize: 256,
    }));
    const stop = watchAerialTiles(api, fallback, fail);
    if (state === 'loaded' || state === 'pan') {
      tile.hasVisibleImagery = true;
      map.on.mock.calls[0][1]();
      vi.advanceTimersByTime(30_000);
      expect(fallback).not.toHaveBeenCalled();
      tile.hasVisibleImagery = state !== 'pan';
      map.on.mock.calls[0][1]();
    }
    if (state === 'teardown') stop();
    vi.advanceTimersByTime(30_000);
    if (state === 'timeout' || state === 'pan') {
      expect(map.addLayer).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'osm-tiles', beforeId: 'ion-tiles' }));
      expect(map.removeLayer).toHaveBeenCalledWith('ion-tiles');
      expect(map.removeSource).toHaveBeenCalledWith('ion-raster');
      expect(map.triggerRepaint).toHaveBeenCalledOnce();
      expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ attribution: '© OpenStreetMap contributors' }));
    } else {
      expect(map.removeLayer).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();
    }
    stop();
    expect(map.off).toHaveBeenCalledOnce();
    expect(fail).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

/**
 * Exercise the real layer stack and listener registry with a controllable browser network state.
 * @param online Initial value for navigator.onLine.
 * @returns Local scene, browser event controls and captured UI updates. No network access.
 * @example const page = createPage(false); const stop = page.connect();
 */
function createPage(online: boolean) {
  const browser = Object.assign(new EventTarget(), { location: new URL('https://app.invalid/maps/') });
  const network = { onLine: online };
  vi.stubGlobal('window', browser);
  vi.stubGlobal('navigator', network);
  vi.stubGlobal('fetch', vi.fn());

  const state: TileManagerState = {
    requestGeneration: 0, tileSource: null, imageryEnabled: false, tileLRU: [], tileCache: new Map(),
    meshCache: new Map(), pendingDestroyBuffers: [], pendingDestroyTextures: [],
  };
  const layers = new Map<string, unknown>();
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const globe: Globe3D = Object.create(Globe3D.prototype, {
    _tileState: { value: state }, _gpuRefs: { value: createEmptyGlobeGPURefs() },
    _imageryLayers: { value: layers }, _listeners: { value: listeners }, _destroyed: { value: false },
  });
  const credits: BasemapCredit[] = [];
  const connect = (env: Parameters<typeof connectGlobeImagery>[2] = {}) =>
    connectGlobeImagery(globe, credit => credits.push(credit), env);
  const changeNetwork = (connected: boolean) => {
    network.onLine = connected;
    browser.dispatchEvent(new Event(connected ? 'online' : 'offline'));
  };

  // Retain the payload identity of delayed events instead of looking up the currently selected layer afterwards.
  const emit = (kind: 'loaded' | 'error', layerId = state.layerId, generation = state.requestGeneration) => {
    for (const callback of listeners.get('imageryTile:' + kind) ?? []) {
      callback({ layerId, generation, x: 6, y: 1, z: 2 });
    }
  };
  const render = () => {
    for (const callback of listeners.get('render') ?? []) callback({ frameIndex: 1 });
  };
  return { globe, browser, state, layers, listeners, credits, connect, changeNetwork, emit, render };
}

describe('home globe imagery', () => {
  it('keeps visible aerial imagery after offscreen errors and restores the local layer on disconnect', async () => {
    const page = createPage(true);
    const controller = new AbortController();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      subdomain: 't1', generation: '656', maximumLevel: 21, providers: ['© Microsoft'], upgrade: true,
    }));
    const imagery = await selectHomeImagery(true, { BASE_URL: '/earth/' }, controller.signal);
    expect(fetch).toHaveBeenCalledWith('/earth/api/cesium/imagery', expect.objectContaining({
      mode: 'same-origin', credentials: 'omit', redirect: 'error',
    }));
    const stop = connectGlobeImagery(page.globe, c => page.credits.push(c), { BASE_URL: '/earth/' }, imagery);
    const source = page.state.tileSource!;
    expect(source).toMatchObject({ minZoom: 1, maxZoom: 21, scheme: WebMercator });
    expect(tileUrl(source, 3, 3, 5)).toBe('https://ecn.t1.tiles.virtualearth.net/tiles/a213.jpeg?g=656&n=z');
    expect(page.credits.at(-1)?.ion).toEqual({ providers: ['© Microsoft'], upgrade: true });
    page.state.hasVisibleImagery = true;
    page.render();
    for (let i = 0; i < 3; i++) page.emit('error');
    expect(page.state.tileSource).toBe(source);
    page.changeNetwork(false);
    expect(page.credits.at(-1)?.ion).toBeUndefined();
    expect(page.state.tileSource!.scheme).toBe(Geographic);
    page.changeNetwork(true);
    expect(page.state.tileSource?.urlTemplate).toBe(source.urlTemplate);
    stop();
  });

  it('skips ion for explicit globe settings, offline pages and aborted boot attempts', async () => {
    const page = createPage(true);
    const controller = new AbortController();
    for (const override of ['off', '', '/xyz/{x}/{y}/{z}']) {
      expect(await selectHomeImagery(true, { VITE_GLOBE_IMAGERY_URL: override }, controller.signal)).toEqual({});
    }
    page.changeNetwork(false);
    expect(await selectHomeImagery(true, {}, controller.signal)).toEqual({ notice: '当前离线' });
    controller.abort();
    await expect(selectHomeImagery(false, {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('handles a missing deployment, unsafe or failed responses and a stale response after a mode switch', async () => {
    const page = createPage(true);
    const ctl = new AbortController();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ url: 'https://unknown.invalid/a{quadkey}' }))
      .mockRejectedValueOnce(new TypeError('metadata request failed'))
      .mockResolvedValueOnce(Response.json({}));
    expect(await selectHomeImagery(true, {}, ctl.signal)).toEqual({});
    expect(await selectHomeImagery(true, {}, ctl.signal)).toHaveProperty('notice');
    const failed = await selectHomeImagery(true, {}, ctl.signal);
    const stop = connectGlobeImagery(page.globe, c => page.credits.push(c), {}, failed);
    expect(page.state.tileSource!.scheme).toBe(Geographic);
    expect(page.credits.at(-1)?.notice).toContain('Cesium ion');
    stop();
    const late = selectHomeImagery(true, {}, ctl.signal);
    ctl.abort();
    await expect(late).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('resolves eight street-level native tiles at 100 metres and restores the local TMS row offline', () => {
    const page = createPage(true);
    const stop = page.connect({ BASE_URL: '/maps/' });
    const source = page.state.tileSource!;
    expect(source.scheme).toBe(WebMercator);
    expect(source.urlTemplate).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(source.maxZoom).toBe(19);
    expect(page.credits.at(-1)).toMatchObject({
      attribution: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright',
    });

    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 100 }, pitch: -Math.PI / 2, bearing: 0,
    });
    const viewport = { width: 1280, height: 720, physicalWidth: 1280, physicalHeight: 720, pixelRatio: 1 };
    try {
      const frame = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
      const requests = new Set<string>();
      for (const tile of coveringTilesGlobe(frame, source.scheme)) {
        const coord = writeGlobeImageryRegion({ x: 0, y: 0, z: 0 }, new Float32Array(4), tile,
          Math.min(tile.z, source.maxZoom))!;
        expect(coord.z).toBe(19);
        requests.add(tileUrl(source, coord.z, coord.x, coord.y));
      }
      expect(requests.size).toBe(8);
      expect(requests.has('https://tile.openstreetmap.org/19/431660/198656.png')).toBe(true);

      page.changeNetwork(false);
      const local = page.state.tileSource!;
      expect(local.scheme).toBe(Geographic);
      expect(local.maxZoom).toBe(2);
      expect(tileUrl(local, 2, 6, 1)).toBe('/maps/NaturalEarthII/2/6/2.jpg');
      expect(page.credits.at(-1)).toMatchObject({ attribution: 'Natural Earth II', notice: '当前离线' });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      camera.destroy();
      stop();
    }
  });

  it('starts offline, restores once per reconnect and ignores delayed events from a previous attempt', () => {
    const page = createPage(false);
    const stop = page.connect();
    expect(page.layers.size).toBe(1);
    page.changeNetwork(true);
    page.changeNetwork(true);
    expect(page.layers.size).toBe(2);
    const retired = page.state.layerId;
    page.changeNetwork(false);
    page.changeNetwork(true);
    expect(page.state.layerId).not.toBe(retired);
    for (let i = 0; i < 4; i++) page.emit('error', retired);
    expect(page.state.tileSource?.scheme).toBe(WebMercator);

    stop();
    stop();
    expect(page.listeners.size).toBe(0);
    const updates = page.credits.length;
    page.changeNetwork(false);
    page.changeNetwork(true);
    expect(page.credits).toHaveLength(updates);
  });

  it('requires three consecutive current failures, restarts the streak after success and supports manual retry', () => {
    const page = createPage(true);
    const stop = page.connect();
    const first = page.state.layerId;
    page.emit('error');
    page.emit('error');
    page.emit('loaded');
    page.emit('error');
    page.emit('error');
    expect(page.state.layerId).toBe(first);

    // A recovery generation starts fresh and older errors cannot advance its streak.
    const old = page.state.requestGeneration++;
    page.emit('error');
    page.emit('error', first, old);
    page.emit('error');
    expect(page.state.layerId).toBe(first);
    page.emit('error');
    expect(page.state.tileSource?.scheme).toBe(Geographic);
    expect(page.layers.size).toBe(1);
    const retry = page.credits.at(-1)!.retry!;
    retry();
    retry();
    expect(page.state.tileSource?.scheme).toBe(WebMercator);
    expect(page.layers.size).toBe(2);
    expect(page.state.layerId).not.toBe(first);
    page.changeNetwork(false);
    stop();
    page.changeNetwork(true);
    retry();
    expect(page.layers.size).toBe(1);
  });

  it('uses a configured XYZ deployment with its own credit, endpoint and maximum zoom', () => {
    const page = createPage(true);
    const stop = page.connect({
      VITE_GLOBE_IMAGERY_URL: '/tiles/{z}/{x}/{y}.webp',
      VITE_GLOBE_IMAGERY_MAX_ZOOM: '17',
      VITE_GLOBE_IMAGERY_ATTRIBUTION: 'Local cartography',
    });
    expect(tileUrl(page.state.tileSource!, 3, 4, 1)).toBe('/tiles/3/4/1.webp');
    expect(page.state.tileSource?.maxZoom).toBe(17);
    expect(page.credits.at(-1)).toEqual({ attribution: 'Local cartography' });
    stop();
  });

  it.each([
    { VITE_GLOBE_IMAGERY_URL: 'off' },
    { VITE_GLOBE_IMAGERY_URL: '  ' },
    { VITE_GLOBE_IMAGERY_URL: 'data:text/plain,{z}/{x}/{y}' },
    { VITE_GLOBE_IMAGERY_URL: '/incomplete/{x}/{y}' },
    { VITE_GLOBE_IMAGERY_URL: 'https://{s}.example.invalid/{z}/{x}/{y}.png' },
    { VITE_GLOBE_IMAGERY_MAX_ZOOM: 'Infinity' },
    { VITE_GLOBE_IMAGERY_MAX_ZOOM: '25' },
  ])('keeps only local imagery for disabled or invalid settings %j', env => {
    const page = createPage(true);
    const stop = page.connect(env);
    expect(page.listeners.size).toBe(0);
    page.changeNetwork(false);
    page.changeNetwork(true);
    expect(page.layers.size).toBe(1);
    expect(page.state.tileSource?.scheme).toBe(Geographic);
    expect(page.credits.at(-1)?.retry).toBeUndefined();
    stop();
  });

  it('detaches browser and engine callbacks if adding the online layer fails during setup', () => {
    const page = createPage(true);
    const original = page.globe.addImageryLayer.bind(page.globe);
    const reason = new DOMException('Could not attach imagery');
    const add = vi.spyOn(page.globe, 'addImageryLayer')
      .mockImplementationOnce(original).mockImplementation(() => { throw reason; });
    expect(() => page.connect()).toThrow(reason);
    expect(page.listeners.size).toBe(0);
    page.changeNetwork(true);
    expect(add).toHaveBeenCalledTimes(2);
  });
});
