import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { createTileSource, Geographic } from '../../src/packages/core/src/geo/index.ts';
import { tileKeyAuto } from '../../src/packages/core/src/geo/tiling-scheme.ts';
import type { GlobeTileID } from '../../src/packages/globe/src/index.ts';
import type { TextureHandle } from '../../src/packages/gpu/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { renderGlobeTiles } from '../../src/packages/preset-3d/src/globe-render.ts';
import { clearMeshCache, clearTileCache } from '../../src/packages/preset-3d/src/globe-tiles.ts';
import { createEmptyGlobeGPURefs, type TileManagerState } from '../../src/packages/preset-3d/src/globe-types.ts';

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
  const fetch = vi.fn(async (url: string) => {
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
    return renderGlobeTiles(device, pass, frame, tiles, refs, state, Geographic, 1, () => false);
  };
  const clear = () => {
    clearTileCache(state, refs.resources);
    clearMeshCache(state.meshCache, refs.resources);
  };
  return { draw, clear, state, tiles, refs, uniforms, textures, requests, fetch, close, release };
}

describe('cold globe imagery coverage', () => {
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
