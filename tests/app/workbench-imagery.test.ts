import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeoForgeError, GeoForgeErrorCode, type MapFull } from '../../src/packages/preset-full/src/index.ts';
import { AERIAL_LAYER, EARTH_LAYER, connectWorkbenchImagery, isRecoverableImageryError,
  type WorkbenchCredit } from '../../src/workbench-imagery.ts';

/**
 * Keep controller events and timers real while replacing network and GPU layer boundaries.
 * @returns Source state, paint changes and an explicit frame completion signal.
 * @example const workbench = await startWorkbench()
 */
async function startWorkbench() {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { href: 'https://example.org/' } }));
  const events = new EventTarget();
  const status = { surfaceReady: false, hasTerrainImagery: false, failedTiles: 0, visibleTiles: 0 };
  const online = { isLoaded: true, whenReady: vi.fn(async () => undefined), getData: () => status };
  const layers = new Map<string, typeof online>();
  const paint = new Map<string, unknown>();
  const credits: WorkbenchCredit[] = [];
  const map = {
    currentMode: '25d',
    scene: { layers },
    addLayer: ({ id }: { id: string }) => layers.set(id, online),
    removeLayer: (id: string) => layers.delete(id),
    getLayer: (id: string) => layers.get(id),
    setPaintProperty: (id: string, key: string, value: unknown) => paint.set(id + '/' + key, value),
    setLayoutProperty: vi.fn(),
    on: events.addEventListener.bind(events),
    off: events.removeEventListener.bind(events),
  };
  const controller = connectWorkbenchImagery(map as unknown as MapFull, {
    VITE_GLOBE_IMAGERY_URL: '/aerial/{z}/{x}/{y}.jpg',
  }, credit => credits.push(credit));
  await vi.advanceTimersByTimeAsync(0);
  expect(online.whenReady).toHaveBeenCalledOnce();
  return {
    controller, status, layers, credits,
    frame: () => events.dispatchEvent(new Event('render')),
    caps: () => paint.get(EARTH_LAYER + '/raster-polar-only'),
    warming: () => paint.get(AERIAL_LAYER + '/raster-preload'),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('2.5D workbench imagery handoff', () => {
  it('limits nonblocking recovery to online photograph failures', () => {
    const online = { layerId: AERIAL_LAYER };
    const local = { layerId: EARTH_LAYER };
    expect(isRecoverableImageryError(new GeoForgeError(GeoForgeErrorCode.SOURCE_LOAD_FAILED, 'HTTP', online))).toBe(true);
    expect(isRecoverableImageryError(new GeoForgeError(GeoForgeErrorCode.SOURCE_LOAD_FAILED, 'HTTP', local))).toBe(false);
    expect(isRecoverableImageryError(new GeoForgeError(GeoForgeErrorCode.SOURCE_LOAD_FAILED, 'unknown'))).toBe(false);
    expect(isRecoverableImageryError(new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED, 'gpu', online))).toBe(false);
  });

  it('waits for the draped image and preserves usable terrain across a long partial failure', async () => {
    const w = await startWorkbench();
    try {
      w.frame();
      expect(w.caps()).toBe(false);
      expect(w.warming()).toBe(true);
      expect(w.credits.at(-1)).toMatchObject({ loading: true, online: false });
      w.status.hasTerrainImagery = w.status.surfaceReady = true;
      w.frame();
      expect(w.caps()).toBe(true);
      expect(w.warming()).toBe(false);
      w.status.visibleTiles = 64;
      w.status.failedTiles = 1;
      w.frame();
      vi.advanceTimersByTime(46_000);
      expect(w.credits.at(-1)).toMatchObject({ loading: false, online: true });
      expect(w.credits.at(-1)?.notice).toContain('重试');
      expect(w.layers.has(AERIAL_LAYER)).toBe(true);
      w.status.failedTiles = 0;
      w.frame();
      expect(w.credits.at(-1)?.notice).toBeUndefined();
      // An actual coverage loss must still start the recovery timer.
      w.status.failedTiles = 1;
      w.status.hasTerrainImagery = false;
      w.frame();
      vi.advanceTimersByTime(46_000);
      expect(w.caps()).toBe(false);
      expect(w.layers.has(AERIAL_LAYER)).toBe(false);
      expect(w.credits.at(-1)?.retry).toBeTypeOf('function');
    } finally { w.controller.dispose(); }
  });

  it('cancels a staged handoff, resumes it, and retires a timed out source exactly once', async () => {
    const w = await startWorkbench();
    w.controller.setOnline(false);
    w.status.surfaceReady = true;
    w.frame();
    vi.advanceTimersByTime(46_000);
    expect(w.caps()).toBe(false);
    expect(w.credits.at(-1)).toMatchObject({ requested: false, online: false });
    w.status.surfaceReady = false;
    w.controller.setOnline(true);
    expect(w.warming()).toBe(true);
    vi.advanceTimersByTime(46_000);
    expect(w.layers.has(AERIAL_LAYER)).toBe(false);
    expect(w.credits.at(-1)?.notice).toContain('超时');
    const count = w.credits.length;
    w.controller.dispose();
    w.controller.dispose();
    w.frame();
    vi.advanceTimersByTime(46_000);
    expect(w.credits).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
  });
});
