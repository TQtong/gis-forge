import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { createTileSource, Geographic, WebMercator } from '../../src/packages/core/src/geo/index.ts';
import { connectGlobeImagery } from '../../src/globe-imagery.ts';
import { createInternalBus } from '../../src/packages/core/src/infra/internal-bus.ts';
import { GeoForgeError } from '../../src/packages/core/src/index.ts';
import { Globe3D } from '../../src/packages/preset-3d/src/index.ts';
import { tileKeyAuto } from '../../src/packages/core/src/geo/tiling-scheme.ts';
import type { GlobeTileID } from '../../src/packages/globe/src/index.ts';
import type { TextureHandle } from '../../src/packages/gpu/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { renderGlobeTiles } from '../../src/packages/preset-3d/src/globe-render.ts';
import { clearMeshCache, clearTileCache } from '../../src/packages/preset-3d/src/globe-tiles.ts';
import { createEmptyGlobeGPURefs, type GlobeGPURefs, type TileManagerState } from '../../src/packages/preset-3d/src/globe-types.ts';

afterEach(() => { vi.unstubAllGlobals(); });

/**
 * Keep the real request loader, cache, mesh generator and encoder. Record the external network and GPU calls.
 * @param maxZoom Highest zoom available on the TMS source.
 * @param minZoom Lowest level available on the TMS source.
 * @returns Frame encoder, cache and recorded uploads for two neighbouring geographic meshes.
 * @example const scene = createScene(2); scene.draw();
 */
function createScene(maxZoom: number, minZoom = 0) {
  const viewport = { width: 1280, height: 720, physicalWidth: 1280, physicalHeight: 720, pixelRatio: 1 };
  const camera = createCamera3D({ position: { lon: 100, lat: 20, alt: 100 }, pitch: -Math.PI / 2, bearing: 0 });
  const frame = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
  camera.destroy();

  const state: TileManagerState = {
    requestGeneration: 0, imageryEnabled: true, tileCache: new Map(), tileLRU: [], meshCache: new Map(),
    pendingDestroyTextures: [], pendingDestroyBuffers: [],
    tileSource: createTileSource({
      urlTemplate: '/{z}/{x}/{y}.jpg', scheme: Geographic, minZoom, maxZoom, tmsFlipY: true,
    }),
  };
  const tiles: GlobeTileID[] = [24, 25].map(x => ({
    x, y: 6, z: 4, distToCamera: 0, schemeId: Geographic.id, key: tileKeyAuto(Geographic.id, 4, x, 6),
  }));

  // Snapshot each write exactly when it crosses the uploader boundary. The CPU scratch buffer is shared.
  const uniforms = new Map<object, number[]>();
  const textures: GPUBindGroup[] = [];
  const refs = createEmptyGlobeGPURefs();
  refs.globePipeline = {} as GPURenderPipeline;
  refs.cameraBindGroup = {} as GPUBindGroup;
  refs.fallbackBindGroup = {} as GPUBindGroup;
  refs.tileParamsBindGroupLayout = {} as GPUBindGroupLayout;
  const release = vi.fn();
  refs.resources = {
    bufferPool: { acquire: () => ({ buffer: {} }), destroy: vi.fn() },
    textureManager: { create: () => ({ texture: {}, view: {} }), release },
    uploader: { updateBuffer: vi.fn(), writeUniform: (handle: object, data: Float32Array) => {
      uniforms.set(handle, Array.from(data.slice(0, 4)));
    } },
  } as unknown as NonNullable<typeof refs.resources>;
  const device = {
    queue: { writeBuffer: vi.fn(), copyExternalImageToTexture: vi.fn() },
    createBindGroup: (desc: GPUBindGroupDescriptor) => ({ label: desc.label }),
  } as unknown as GPUDevice;
  const pass = {
    setPipeline: vi.fn(), setIndexBuffer: vi.fn(), setVertexBuffer: vi.fn(), drawIndexed: vi.fn(),
    setBindGroup: (index: number, binding: GPUBindGroup) => { if (index === 3) textures.push(binding); },
  } as unknown as GPURenderPassEncoder;

  // The TMS URL distinguishes requests for the shared root and native imagery tile.
  const close = vi.fn();
  const requests: string[] = [];
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    requests.push(url);
    return new Response(new Blob(['test image'], { type: 'image/jpeg' }));
  });
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 256, height: 256, close }));
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 });
  vi.stubGlobal('GPUBufferUsage', { INDEX: 16, VERTEX: 32, UNIFORM: 64, COPY_DST: 8 });

  const draw = () => {
    uniforms.clear();
    textures.length = 0;
    return renderGlobeTiles(device, pass, frame, tiles, refs, state, state.tileSource?.scheme ?? Geographic, 1, () => false);
  };
  const clear = () => {
    clearTileCache(state, refs.resources);
    clearMeshCache(state.meshCache, refs.resources);
  };
  return { draw, clear, state, tiles, refs, uniforms, textures, requests, fetch, close, release };
}

/**
 * Connect the production layer stack and event bridge without mounting a DOM canvas or starting the GPU.
 * @param state Tile cache owned by this test scene.
 * @param refs Resources recorded at the GPU boundary.
 * @returns Globe instance using the real add, remove, on and off methods.
 * @example const globe = createGlobe(scene.state, scene.refs);
 */
function createGlobe(state: TileManagerState, refs: GlobeGPURefs): Globe3D {
  const globe: Globe3D = Object.create(Globe3D.prototype, {
    _tileState: { value: state }, _gpuRefs: { value: refs }, _deviceBus: { value: createInternalBus() },
    _imageryLayers: { value: new Map() }, _listeners: { value: new Map() }, _destroyed: { value: false },
  });
  (globe as unknown as { _bindImageryEvents(): void })._bindImageryEvents();
  return globe;
}

describe('globe imagery deadlines', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('releases four global slots for the next four when an online endpoint stalls for an hour', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('navigator', { onLine: true });
    const scene = createScene(4);
    for (const x of [26, 27, 28, 29, 30]) {
      scene.tiles.push({ ...scene.tiles[0], x, key: tileKeyAuto(Geographic.id, 4, x, 6) });
    }
    const globe = createGlobe(scene.state, scene.refs);
    const failed = vi.fn();
    globe.on('imageryTile:error', failed);
    scene.fetch.mockImplementation((_url, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));

    try {
      scene.draw();
      expect(scene.fetch).toHaveBeenCalledTimes(4);
      expect(scene.state.tileCache.size).toBe(8);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(failed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(failed).toHaveBeenCalledTimes(4);
      expect(scene.fetch).toHaveBeenCalledTimes(8);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(failed).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(3_600_000 - 59_999);
      const loading = [...scene.state.tileCache.values()].filter(tile => tile.loading).length;
      const aborted = scene.fetch.mock.calls.filter(([, init]) => init?.signal?.aborted).length;
      expect({ loading, aborted, calls: scene.fetch.mock.calls.length }).toEqual({ loading: 0, aborted: 8, calls: 8 });
      expect(failed).toHaveBeenCalledTimes(8);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      scene.clear();
      await vi.advanceTimersByTimeAsync(0);
    }
  });
  it('lets a second globe start once the first globe releases its four stalled downloads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const stalled = createScene(4);
    stalled.tiles.push({ ...stalled.tiles[0], x: 26, key: tileKeyAuto(Geographic.id, 4, 26, 6) });
    stalled.fetch.mockImplementation((_url, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    stalled.draw();
    const waiting = createScene(2);
    try {
      waiting.draw();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(waiting.fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(waiting.fetch).toHaveBeenCalledTimes(2);
      expect(waiting.state.tileCache.get('2/6/1')?.textureReady).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      stalled.clear();
      waiting.clear();
      await vi.advanceTimersByTimeAsync(0);
    }
  });

  it.each(['fetch', 'body', 'decode'])('falls back when %s ignores abort and closes late results', async stage => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: new URL('https://app.invalid/') }));
    const scene = createScene(4);
    const globe = createGlobe(scene.state, scene.refs);
    const loaded = vi.fn(), failed = vi.fn(), publish = vi.fn();
    globe.on('imageryTile:error', failed);
    globe.on('imageryTile:loaded', loaded);
    const disconnect = connectGlobeImagery(globe, publish, {});

    // Four valid WebMercator detail tiles and the root share the same online service.
    const localTiles = scene.tiles.slice();
    scene.tiles.length = 0;
    for (const x of [8, 9, 10, 11]) {
      scene.tiles.push({ ...localTiles[0], x, schemeId: WebMercator.id, key: tileKeyAuto(WebMercator.id, 4, x, 6) });
    }
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const network = scene.fetch.getMockImplementation()!;
    const remoteBlob = new Blob(['delayed'], { type: 'image/png' });
    const remoteClosed = vi.fn();
    scene.fetch.mockImplementation(async (url, init) => {
      if (url.startsWith('/NaturalEarthII/')) return network(url, init);
      if (stage === 'fetch') await gate;
      const response = new Response(remoteBlob);
      response.blob = async () => {
        if (stage === 'body') await gate;
        return remoteBlob;
      };
      return response;
    });
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
      if (stage === 'decode' && blob === remoteBlob) await gate;
      return { width: 256, height: 256, close: blob === remoteBlob ? remoteClosed : scene.close };
    });

    try {
      scene.draw();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(failed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(failed).toHaveBeenCalledTimes(3);
      expect(failed.mock.calls[0][0].error).toMatchObject({
        code: 'DATA_TILE_LOAD', context: { timeoutMs: 30_000, retryCount: 0 }, cause: { name: 'TimeoutError' },
      });
      expect(scene.state.tileSource?.scheme).toBe(Geographic);
      expect(publish.mock.calls.at(-1)![0].notice).toBe('在线底图不可用');
      const retiredCount = scene.fetch.mock.calls.length;
      expect(scene.fetch.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);

      // Local imagery must be able to use the slots before any stalled request has actually completed.
      scene.tiles.splice(0, scene.tiles.length, ...localTiles);
      scene.draw();
      await vi.advanceTimersByTimeAsync(0);
      expect(scene.state.tileCache.get('2/6/1')?.textureReady).toBe(true);
      expect(loaded).toHaveBeenCalledTimes(2);
      resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(remoteClosed).toHaveBeenCalledTimes(retiredCount);
      expect(loaded).toHaveBeenCalledTimes(2);
      expect(failed).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      resume();
      disconnect();
      scene.clear();
      await vi.advanceTimersByTimeAsync(0);
    }
  });

  it('releases slots immediately on source cancellation even when the transport never acknowledges abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scene = createScene(4);
    const globe = createGlobe(scene.state, scene.refs);
    globe.addImageryLayer({ url: '/{z}/{x}/{y}.jpg', id: 'old', scheme: 'geographic', maximumLevel: 4 });
    const failed = vi.fn();
    globe.on('imageryTile:error', failed);
    scene.tiles.push({ ...scene.tiles[0], x: 26, key: tileKeyAuto(Geographic.id, 4, 26, 6) });
    const network = scene.fetch.getMockImplementation()!;
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    scene.fetch.mockImplementation(async (url, init) => {
      await gate;
      return network(url, init);
    });
    try {
      scene.draw();
      expect(scene.fetch).toHaveBeenCalledTimes(4);
      globe.removeImageryLayer('old');
      globe.addImageryLayer({ url: '/new/{z}/{x}/{y}.jpg', scheme: 'geographic', maximumLevel: 4 });
      scene.fetch.mockImplementation(network);
      scene.draw();
      await vi.advanceTimersByTimeAsync(0);
      expect(scene.fetch).toHaveBeenCalledTimes(8);
      expect([...scene.state.tileCache.values()].every(tile => tile.textureReady)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      resume();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(scene.close).toHaveBeenCalledTimes(8);
      expect(failed).not.toHaveBeenCalled();
    } finally {
      resume();
      scene.clear();
      await vi.advanceTimersByTimeAsync(0);
    }
  });
});

describe('cold globe imagery coverage', () => {
  it('reports only the active source, suppresses stale callbacks and releases obsolete requests', async () => {
    const scene = createScene(2);
    const globe = createGlobe(scene.state, scene.refs);
    const loaded = vi.fn(), failed = vi.fn();
    globe.on('imageryTile:loaded', loaded);
    globe.on('imageryTile:error', failed);
    const local = { id: 'local', url: '/local/{z}/{x}/{y}.jpg', maximumLevel: 2, scheme: 'geographic' } as const;
    const remote = { ...local, id: 'remote', url: '/remote/{z}/{x}/{y}.jpg?key=private' };
    globe.addImageryLayer(local);
    globe.addImageryLayer(remote);

    // The first response arrives after the layer is removed. A fetch implementation may ignore cancellation.
    const network = scene.fetch.getMockImplementation()!;
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    scene.fetch.mockImplementationOnce(async (url, init) => {
      const response = await network(url, init);
      await gate;
      return response;
    }).mockImplementationOnce(async () => new Response(null, { status: 503 }));
    scene.draw();
    const firstGeneration = scene.state.requestGeneration;
    try {
      await vi.waitFor(() => expect(scene.state.tileCache.get('2/6/1')?.loadError).toBe(true));
      expect(failed).toHaveBeenCalledTimes(1);
      const event = failed.mock.calls[0][0];
      expect(event).toMatchObject({ layerId: 'remote', generation: firstGeneration, x: 6, y: 1, z: 2 });
      expect(event.error).toBeInstanceOf(GeoForgeError);
      expect(JSON.stringify(event.error)).not.toContain('private');

      globe.removeImageryLayer('remote');
      expect(scene.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(scene.state.requestGeneration).toBeGreaterThan(firstGeneration);
      scene.draw();
      await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(2));
      expect(loaded).toHaveBeenCalledWith({
        layerId: 'local', generation: scene.state.requestGeneration, x: 6, y: 1, z: 2,
      });
    } finally {
      resume();
    }
    await vi.waitFor(() => expect(scene.close).toHaveBeenCalledTimes(3));
    expect(loaded).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledTimes(1);
    globe.off('imageryTile:loaded', loaded);
    globe.off('imageryTile:error', failed);
    globe.removeImageryLayer('local');
    expect(scene.release).toHaveBeenCalledTimes(2);
    scene.clear();
  });

  it('does not cancel the active layer when removing a hidden one, and honours off()', async () => {
    const scene = createScene(2);
    const globe = createGlobe(scene.state, scene.refs);
    const loaded = vi.fn();
    globe.on('imageryTile:loaded', loaded);
    const source = { url: '/{z}/{x}/{y}.jpg', maximumLevel: 2, scheme: 'geographic' } as const;
    globe.addImageryLayer({ ...source, id: 'hidden' });
    globe.addImageryLayer({ ...source, id: 'active' });
    const generation = scene.state.requestGeneration;
    scene.draw();
    globe.removeImageryLayer('hidden');
    expect(scene.state.requestGeneration).toBe(generation);
    globe.off('imageryTile:loaded', loaded);
    await vi.waitFor(() => expect(scene.close).toHaveBeenCalledTimes(2));
    expect(loaded).not.toHaveBeenCalled();
    expect(scene.state.tileCache.get('2/6/1')?.textureReady).toBe(true);
    scene.clear();
  });

  it('drops queued work and ignores late results after the source is removed', async () => {
    const scene = createScene(4);
    const globe = createGlobe(scene.state, scene.refs);
    const loaded = vi.fn(), failed = vi.fn();
    globe.on('imageryTile:loaded', loaded);
    globe.on('imageryTile:error', failed);
    globe.addImageryLayer({ id: 'active', url: '/{z}/{x}/{y}.jpg', maximumLevel: 4, scheme: 'geographic' });
    for (const x of [26, 27, 28, 29, 6]) {
      scene.tiles.push({ ...scene.tiles[0], x, key: tileKeyAuto(Geographic.id, 4, x, 6) });
    }
    scene.draw();
    expect(scene.state.tileCache.size).toBe(9);
    globe.removeImageryLayer('active');
    await vi.waitFor(() => expect(scene.close).toHaveBeenCalledTimes(4));
    expect(scene.fetch).toHaveBeenCalledTimes(4);
    expect(loaded).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(scene.state.tileCache.size).toBe(0);
    scene.clear();
  });

  it('cancels in-flight requests when the source changes', async () => {
    const scene = createScene(2);
    scene.draw();
    scene.clear();
    await vi.waitFor(() => expect(scene.close).toHaveBeenCalledTimes(2));
    for (const [, init] of scene.fetch.mock.calls) expect(init?.signal?.aborted).toBe(true);
  });

  it('requests only the shared root and native tile, then switches each mesh to the correct UVs', async () => {
    const scene = createScene(2);
    const network = scene.fetch.getMockImplementation()!;
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    scene.fetch.mockImplementation(async url => {
      const response = await network(url);
      if (url.startsWith('/2/')) await gate;
      return response;
    });

    try {
      expect(scene.draw().tilesRendered).toBe(2);
      expect(scene.requests).toEqual(['/0/1/0.jpg', '/2/6/2.jpg']);
      expect(scene.textures).toEqual([scene.refs.fallbackBindGroup, scene.refs.fallbackBindGroup]);
      await vi.waitFor(() => expect(scene.state.tileCache.get('0/1/0')?.textureReady).toBe(true));

      scene.draw();
      const root = scene.state.tileCache.get('0/1/0')!.bindGroup;
      expect(scene.textures).toEqual([root, root]);
      expect([...scene.uniforms.values()]).toEqual([[0.5, 0.375, 1 / 16, 1 / 16], [9 / 16, 0.375, 1 / 16, 1 / 16]]);
    } finally {
      resume();
    }
    await vi.waitFor(() => expect(scene.state.tileCache.get('2/6/1')?.textureReady).toBe(true));
    scene.draw();
    const native = scene.state.tileCache.get('2/6/1')!.bindGroup;
    expect(scene.textures).toEqual([native, native]);
    expect([...scene.uniforms.values()]).toEqual([[0, 0.5, 0.25, 0.25], [0.25, 0.5, 0.25, 0.25]]);
    expect(scene.requests).toHaveLength(2);
    expect(scene.close).toHaveBeenCalledTimes(2);
    scene.clear();
    expect(scene.release).toHaveBeenCalledTimes(2);
  });

  it('uses a warm intermediate level without requesting a lower ancestor', async () => {
    const scene = createScene(2);
    const bindGroup = { label: 'warm' } as GPUBindGroup;
    scene.state.tileCache.set('1/3/0', {
      bindGroup, textureHandle: {} as TextureHandle,
      loading: false, loadError: false, textureReady: true, retryCount: 0, retryAfter: 0,
    });
    scene.state.tileLRU.push('1/3/0');
    scene.draw();
    expect(scene.textures).toEqual([bindGroup, bindGroup]);
    expect([...scene.uniforms.values()]).toEqual([[0, 0.75, 1 / 8, 1 / 8], [1 / 8, 0.75, 1 / 8, 1 / 8]]);
    expect(scene.requests).toEqual(['/2/6/2.jpg']);
    await vi.waitFor(() => expect(scene.close).toHaveBeenCalledTimes(1));
    scene.clear();
  });

  it.each([
    [0, 0, ['/0/1/0.jpg']],
    [1, 2, ['/1/3/1.jpg', '/2/6/2.jpg']],
    [2, 2, ['/2/6/2.jpg']],
    [0, 24, ['/0/1/0.jpg', '/4/24/9.jpg', '/4/25/9.jpg']],
  ] as const)('honours source limits %d to %d and clears stale imagery on removal', async (minZoom, maxZoom, urls) => {
    const scene = createScene(maxZoom, minZoom);
    scene.draw();
    scene.draw();
    expect(scene.requests).toEqual(urls);
    scene.clear();
    scene.state.imageryEnabled = false;
    scene.draw();
    await vi.waitFor(() => expect(scene.close).toHaveBeenCalledTimes(urls.length));
    expect(scene.requests).toEqual(urls);
    expect(scene.state.tileCache.size).toBe(0);
    expect(scene.refs.sceneVersion).toBe(0);
    expect(scene.textures).toEqual([scene.refs.fallbackBindGroup, scene.refs.fallbackBindGroup]);
    scene.clear();
  });

  it('prioritizes the second Geographic root over queued detail without exceeding four active fetches', async () => {
    const scene = createScene(4);
    for (const x of [26, 27, 28, 29, 6]) {
      scene.tiles.push({ ...scene.tiles[0], x, key: tileKeyAuto(Geographic.id, 4, x, 6) });
    }
    scene.draw();
    expect(scene.requests).toHaveLength(4);
    await vi.waitFor(() => expect(scene.close).toHaveBeenCalledTimes(9));
    expect(scene.requests[4]).toBe('/0/0/0.jpg');
    expect(new Set(scene.requests).size).toBe(9);
    scene.clear();
  });

  it('retains a ready root while the failed native tile is backing off, then promotes the retried tile', async () => {
    const scene = createScene(2);
    const network = scene.fetch.getMockImplementation()!;
    scene.fetch.mockImplementationOnce(network).mockImplementationOnce(async () => new Response(null, { status: 503 }));
    scene.draw();
    await vi.waitFor(() => {
      expect(scene.state.tileCache.get('0/1/0')?.textureReady).toBe(true);
      expect(scene.state.tileCache.get('2/6/1')?.loadError).toBe(true);
    });

    const root = scene.state.tileCache.get('0/1/0')!.bindGroup;
    const native = scene.state.tileCache.get('2/6/1')!;
    expect(native.retryAfter).toBeGreaterThan(0);
    native.retryAfter = performance.now() + 30_000;
    scene.draw();
    expect(scene.fetch).toHaveBeenCalledTimes(2);
    expect(scene.textures).toEqual([root, root]);
    native.retryAfter = 0;
    scene.draw();
    await vi.waitFor(() => expect(native.textureReady).toBe(true));
    scene.draw();
    expect(scene.fetch).toHaveBeenCalledTimes(3);
    expect(scene.textures).toEqual([native.bindGroup, native.bindGroup]);
    scene.clear();
  });
});
