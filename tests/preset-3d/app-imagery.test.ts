import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectGlobeImagery, type BasemapCredit } from '../../src/globe-imagery.ts';
import { Geographic, WebMercator, tileUrl } from '../../src/packages/core/src/geo/index.ts';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { coveringTilesGlobe, writeGlobeImageryRegion } from '../../src/packages/globe/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { Globe3D } from '../../src/packages/preset-3d/src/index.ts';
import { createEmptyGlobeGPURefs, type TileManagerState } from '../../src/packages/preset-3d/src/globe-types.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
  return { globe, browser, state, layers, listeners, credits, connect, changeNetwork, emit };
}

describe('home globe imagery', () => {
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
