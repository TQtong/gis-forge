import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { computePerspectiveTileCover, wrapTileColumn } from '../../src/packages/core/src/geo/perspective-tile-cover.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import { createRasterTileLayer, computeRasterCoveringTiles } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { TerrainMeshBudget } from '../../src/packages/layer-tile-raster/src/index.ts';
import type { LayerContext } from '../../src/packages/scene/src/layer-manager.ts';

const viewport = { width: 1024, height: 512, physicalWidth: 1024, physicalHeight: 512, pixelRatio: 1 };
afterEach(() => { vi.unstubAllGlobals(); });

/**
 * 创建与 Map2D 相同的居中正交视口，允许输入未规范化的中心经度。
 * @param lng 中心经度，度。
 * @param zoom 连续缩放级别。
 * @returns 1024 × 512 的相机快照。
 * @example planar(179, 4)
 */
function planar(lng: number, zoom: number): CameraState {
  const vp = new Float32Array([1 / 512, 0, 0, 0, 0, -1 / 256, 0, 0, 0, 0, 0.5, 0, 0, 0, 0.5, 1]);
  return {
    center: [lng, 0], zoom, bearing: 0, pitch: 0, roll: 0, fov: Math.PI / 4, altitude: 0,
    viewMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    projectionMatrix: vp, vpMatrix: vp, position: new Float32Array(3),
    inverseVPMatrix: new Float32Array([512, 0, 0, 0, 0, -256, 0, 0, 0, 0, 2, 0, 0, 0, -1, 1]),
  };
}

describe('continuous raster display coordinates', () => {
  it.each([[0, 1, 0], [-1, 16, 15], [16, 16, 0], [18, 16, 2], [-33, 16, 15]])(
    'maps column %i of %i into its source world', (x, columns, expected) => {
      expect(wrapTileColumn(x, columns)).toBe(expected);
    },
  );
  it('rejects invalid columns and invalid viewports', () => {
    expect(wrapTileColumn(Infinity, 16)).toBeNaN();
    expect(wrapTileColumn(1, 0)).toBeNaN();
    expect(computeRasterCoveringTiles(planar(0, 0), 0, 512, 0, 22)).toEqual([]);
    expect(computeRasterCoveringTiles(planar(NaN, 4), 1024, 512, 0, 22)).toEqual([]);
  });
  it.each([179, 214.15625, -179, -214.15625, 540])('covers the whole viewport at %i°', lng => {
    const tiles = computeRasterCoveringTiles(planar(lng, 4), 1024, 512, 0, 22);
    // 用屏幕独立采样验证所有可见象限，而非只检查非空。
    for (let px = 0; px < 1024; px += 8) {
      const column = Math.floor((lng + 180) / 22.5 + (px - 512) / 512);
      for (const y of [7, 8]) { expect(tiles).toContainEqual({ z: 4, x: column, y }); }
    }
  });
  it('shares one perspective budget across worlds and preserves opt-out callers', () => {
    const camera = createCamera25D({ center: [179, 0], zoom: 4, pitch: Math.PI / 4 }).update(0, viewport);
    const options = { scheme: 'mercator' as const, minZoom: 0, maxZoom: 22, maxTiles: 6, viewportHeight: 512 };
    const base = computePerspectiveTileCover(camera, options);
    expect(base.length).toBeGreaterThan(0);
    expect(base.every(t => t.x >= 0 && t.x < 2 ** t.z)).toBe(true);
    const wrap = computePerspectiveTileCover(camera, { ...options, wrapX: true });
    expect(wrap.some(t => t.x >= 2 ** t.z)).toBe(true);
    expect(wrap.some(t => t.x === 2 ** t.z - 1)).toBe(true);
    expect(wrap.length).toBeLessThanOrEqual(options.maxTiles);
    expect(computePerspectiveTileCover(camera, { ...options, wrapX: true, maxTiles: 0 })).toEqual([]);
    const west = computeRasterCoveringTiles({ ...camera, center: [-179, 0] }, 1024, 512, 0, 22);
    expect(west.some(t => t.x < 0)).toBe(true);
  });
});

/**
 * 记录图层发出的网络请求和 GPU 顶点写入。只让各源最低层纹理可用，强制进入祖先路径。
 * @param maxNativeZoom 影像数据源最大层级。
 * @param template 本地请求标识模板，支持 XYZ 与四叉树键。
 * @param inject 从 LayerContext 而非图层构造选项传入模板。
 * @param serves 可选的覆盖判定，预加载和视口内请求使用相同条件。
 * @returns 图层、请求、上传和销毁记录。
 * @example rasterFixture(0)
 */
function rasterFixture(maxNativeZoom: number, template?: string, inject = false, serves?: (url: string) => boolean,
  waitForUrl?: (url: string) => Promise<void> | undefined) {
  const urls: string[] = [];
  const writes: Float32Array[] = [];
  const destroy = vi.fn();
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
  vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    const wait = waitForUrl?.(url);
    if (wait) await wait;
    if (serves && !serves(url)) return new Response(null, { status: 200, headers: { 'Content-Type': 'text/plain' } });
    return serves || url === '0/0/0' || /^q[0-3]$/.test(url)
      ? new Response('image', { headers: { 'Content-Type': 'image/jpeg' } })
      : new Response(null, { status: 404 });
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: vi.fn() }));
  const device = {
    createBindGroupLayout: vi.fn(() => ({})), createRenderPipeline: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})), createSampler: vi.fn(() => ({})), createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() })), createTexture: vi.fn(() => ({ createView: vi.fn(() => ({})), destroy })),
    queue: { copyExternalImageToTexture: vi.fn(), writeBuffer: (_buffer: GPUBuffer, _offset: number, data: ArrayBufferView) => {
      if (data instanceof Float32Array && data.length >= 24) { writes.push(data.slice()); }
    } },
  };
  const pass = {
    setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(), drawIndexed: vi.fn(),
  };
  const tiles = [template ?? '{z}/{x}/{y}'];
  const layer = createRasterTileLayer({ id: 'base', source: 'xyz', tiles: inject ? [] : tiles,
    ...(template ? { maxzoom: maxNativeZoom } : { maxNativeZoom }) });
  layer.onAdd({ gpuDevice: device, canvasSize: [1024, 512], services: inject ? { tiles } : undefined } as unknown as LayerContext);
  return { layer, urls, writes, destroy, pass: pass as unknown as GPURenderPassEncoder };
}

describe('WebMercator quadkey imagery', () => {
  it('retains the last renderable terrain while a moved-to coverage is loading, then replaces it', async () => {
    const gate = Promise.withResolvers<void>();
    let holdDestination = true;
    let allowDestination = false;
    const waitForDestination = (url: string): Promise<void> => {
      if (holdDestination && (url === 'q' || url.startsWith('q3'))) return gate.promise;
      return Promise.resolve();
    };
    const { layer, pass, urls } = rasterFixture(21, 'q{quadkey}', false,
      url => url.startsWith('q0') || (allowDestination && url.startsWith('q3')), waitForDestination);
    const source = {
      revision: 0,
      elevationRange: [0, 100] as const,
      exaggeration: 1,
      hillshade: 0,
      lightDirection: [0, 0, 1] as const,
      sampleElevation: () => 50,
    };
    const west: CameraState = { ...planar(-95, 10), center: [-95, 40] };
    const east: CameraState = { ...planar(100, 10), center: [100, -40] };
    layer.setTerrainSource(() => source);
    try {
      layer.onUpdate(0, west);
      await vi.waitFor(() => expect(layer.getTextureForTile(1, 0, 0)).not.toBeNull());
      layer.onUpdate(0, west);
      const readyCount = layer.visibleTiles;
      expect(readyCount).toBeGreaterThan(0);
      expect(layer.hasVisibleImagery).toBe(true);

      layer.onUpdate(0, east);
      // Destination q3 is intentionally held. The old q0 surface must remain drawable.
      expect(layer.visibleTiles).toBeGreaterThan(0);
      expect(layer.hasVisibleImagery).toBe(true);
      expect(layer.getTextureForTile(1, 1, 1)).toBeNull();

      holdDestination = false;
      allowDestination = true;
      gate.resolve();
      await layer.waitForIdle();
      layer.onUpdate(0, east);
      expect(layer.visibleTiles).toBeGreaterThan(0);
      expect(layer.hasVisibleImagery).toBe(true);
      expect(urls.some(url => url.startsWith('q3') && url.length > 1)).toBe(true);
      layer.encode(pass, east);
    } finally {
      layer.onRemove();
    }
  });

  it('retains a complete terrain coverage when only part of the moved-to coverage is ready', async () => {
    const gate = Promise.withResolvers<void>();
    let blockDestination = false;
    let blockedUrl: string | null = null;
    const waitForDestination = (url: string): Promise<void> | undefined => {
      if (blockDestination && blockedUrl === null && url.startsWith('q3')) {
        blockedUrl = url;
        return gate.promise;
      }
      return undefined;
    };
    const { layer } = rasterFixture(21, 'q{quadkey}', false,
      url => url.startsWith('q0') || url.startsWith('q3'), waitForDestination);
    const source = {
      revision: 0,
      elevationRange: [0, 100] as const,
      exaggeration: 1,
      hillshade: 0,
      lightDirection: [0, 0, 1] as const,
      sampleElevation: () => 50,
    };
    const west: CameraState = { ...planar(-95, 10), center: [-95, 40] };
    const east: CameraState = { ...planar(100, 10), center: [100, -40] };
    layer.setTerrainSource(() => source);
    try {
      layer.onUpdate(0, west);
      await layer.waitForIdle();
      layer.onUpdate(0, west);
      const completeCount = layer.visibleTiles;
      expect(completeCount).toBeGreaterThan(0);

      blockDestination = true;
      layer.onUpdate(0, east);
      await Promise.resolve();
      await Promise.resolve();
      expect(blockedUrl).not.toBeNull();
      // A partially ready destination must not replace the previous complete frame.
      expect(layer.visibleTiles).toBe(completeCount);
      expect(layer.hasVisibleImagery).toBe(true);

      gate.resolve();
      await layer.waitForIdle();
      layer.onUpdate(0, east);
      expect(layer.visibleTiles).toBeGreaterThan(0);
      expect(layer.hasVisibleImagery).toBe(true);
    } finally {
      layer.onRemove();
    }
  });

  it('excludes retained offscreen textures from current coverage after moving into an empty region', async () => {
    const { layer } = rasterFixture(21, 'q{quadkey}', false, url => url.startsWith('q0'));
    const west: CameraState = { ...planar(-95, 10), center: [-95, 40] };
    const east: CameraState = { ...planar(100, 10), center: [100, -40] };
    try {
      layer.onUpdate(0, west);
      await layer.waitForIdle();
      layer.onUpdate(0, west);
      expect(layer.hasVisibleImagery).toBe(true);
      layer.onUpdate(0, east);
      await layer.waitForIdle();
      layer.onUpdate(0, east);
      expect(layer.visibleTiles).toBeGreaterThan(0);
      expect(layer.hasVisibleImagery).toBe(false);
      layer.onUpdate(0, west);
      expect(layer.hasVisibleImagery).toBe(true);
    } finally {
      layer.onRemove();
    }
    expect(layer.hasVisibleImagery).toBe(false);
  });
  it.each([
    ['q{quadkey}/{x}'], ['{s}q{quadkey}'], ['q{quadkey}{quadkey}'], ['q{quadkey}', '{z}/{x}/{y}'], ['{s}'],
  ])('rejects mixed and duplicate template placeholders in %s', (...tiles) => {
    expect(() => createRasterTileLayer({ id: 'q', source: 'bing', tiles }))
      .toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
  });

  it('rejects a quadkey source with no usable native zoom before scheduling a request', () => {
    expect(() => createRasterTileLayer({ id: 'q', source: 'bing', tiles: ['q{quadkey}'], maxzoom: 0 }))
      .toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_LAYER' }));
  });

  it('closes a stale decoded bitmap while the new source is still loading the same key', async () => {
    const { layer, destroy } = rasterFixture(21, 'q{quadkey}');
    await layer.waitForIdle();
    const close = vi.fn();
    const release: Array<() => void> = [];
    const decode = vi.fn(() => new Promise<void>(resolve => { release.push(resolve); })
      .then(() => ({ width: 1, height: 1, close })));
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('fetch', async () => new Response('image'));
    layer.requireTile(19, 0, 0);
    await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
    // 输入校验失败不得清除当前代。换成另一份合法模板后，同键可以立即重新入队。
    expect(() => layer.setData!({ tiles: ['q{quadkey}/{x}'] })).toThrow();
    expect(destroy).not.toHaveBeenCalled();
    layer.setData!({ tiles: ['new{quadkey}'] });
    layer.requireTile(19, 0, 0);
    await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(2));
    release[0]();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(layer.loadingTiles).toBe(1);
    expect(layer.getTextureForTile(19, 0, 0)).toBeNull();
    release[1]();
    await layer.waitForIdle();
    expect(layer.getTextureForTile(19, 0, 0)).not.toBeNull();
    layer.onRemove();
    expect(destroy).toHaveBeenCalledTimes(5);
  });

  it('reprobes after a source change and uses level 19 when 21 and 20 return empty HTTP 200', async () => {
    const { layer, urls, pass, writes } = rasterFixture(21, 'q{quadkey}');
    const camera: CameraState = { ...planar(116.3974, 21), center: [116.3974, 39.9093] };
    // 原源把同一批第 20 层标成 404，换源必须清空这些缺失记录。
    for (let i = 0; i < 2; i++) {
      layer.onUpdate(0, camera);
      await layer.waitForIdle();
    }
    expect(urls.some(url => url.length === 21)).toBe(true);
    urls.length = 0;
    const decode = vi.fn(async (_blob: Blob) => ({ width: 1, height: 1, close: vi.fn() }));
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      const z = url.length - 1;
      return z > 19 ? new Response(null, { status: 200, headers: { 'Content-Type': 'text/plain' } })
        : new Response('image', { headers: { 'Content-Type': 'image/jpeg' } });
    });
    layer.setData!({ tiles: ['b{quadkey}'] });
    for (let i = 0; i < 4; i++) {
      layer.onUpdate(0, camera);
      // 在前一轮请求完成前再次更新，祖先不能被视为视口外请求取消。
      layer.onUpdate(0, camera);
      await layer.waitForIdle();
    }
    layer.encode(pass, camera);
    expect(urls.every(url => /^b[0-3]{1,21}$/.test(url))).toBe(true);
    for (const z of [21, 20, 19]) expect(urls.some(url => url.length === z + 1)).toBe(true);
    expect(new Set(urls).size).toBe(urls.length);
    expect(decode.mock.calls.every(([blob]) => blob.size > 0)).toBe(true);
    // 每块 21 级瓦片只用 19 级祖先的四分之一边长，逐图检查实际上传的 U 范围。
    expect(pass.drawIndexed).toHaveBeenCalled();
    const vertices = writes[writes.length - 1];
    for (let i = 0; i < layer.visibleTiles; i++) {
      expect(vertices[24 * i + 9] - vertices[24 * i + 3]).toBeCloseTo(0.25);
    }
    layer.onRemove();
  });

  it('isolates a new template from late responses and restores the XYZ root on fallback', async () => {
    const { layer, urls, destroy } = rasterFixture(21);
    const camera = planar(0, 0);
    // 切换发生在初始 XYZ 的异步 fetch 返回之前，旧代甚至不应解码纹理。
    urls.length = 0;
    layer.setData!({ tiles: ['q{quadkey}'] });
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    expect(urls.every(url => /^q[0-3]{1,21}$/.test(url))).toBe(true);
    expect(layer.getTextureForTile(1, 1, 1)).not.toBeNull();
    expect(layer.getTextureForTile(0, 0, 0)).toBeNull();
    layer.setData!({ tiles: ['{z}/{x}/{y}'] });
    expect(destroy).toHaveBeenCalledTimes(4);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    expect(layer.getTextureForTile(0, 0, 0)).not.toBeNull();
    expect(layer.getTextureForTile(1, 1, 1)).toBeNull();
    layer.onRemove();
    expect(destroy).toHaveBeenCalledTimes(5);
  });

  it.each([false, true])('draws a complete level-one world at camera zoom zero, perspective=%s', async perspective => {
    const { layer, urls, pass, destroy } = rasterFixture(21, 'q{quadkey}', perspective);
    if (perspective) layer.setTerrainSource(() => null);
    const camera = perspective
      ? createCamera25D({ center: [179, 0], zoom: 0, pitch: Math.PI / 6 }).update(0, viewport)
      : planar(179, 0);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    // 整个世界由西北、东北、西南、东南四张图组成，不能把其中一张放大成整图。
    expect(urls.slice(0, 4)).toEqual(['q0', 'q1', 'q2', 'q3']);
    expect(urls.every(url => /^q[0-3]{1,21}$/.test(url))).toBe(true);
    expect(layer.getTextureForTile(0, 0, 0)).toBeNull();
    expect(layer.visibleTiles).toBeGreaterThanOrEqual(4);
    expect(pass.drawIndexed).toHaveBeenCalledTimes(layer.visibleTiles);
    layer.onRemove();
    expect(destroy).toHaveBeenCalledTimes(4);
  });

  it.each([false, true])('bounds wrapped, overzoom, child and ancestor requests to levels 1–21, perspective=%s', async perspective => {
    const { layer, urls, pass } = rasterFixture(22, 'q{quadkey}');
    if (perspective) layer.setTerrainSource(() => null);
    const camera = perspective
      ? createCamera25D({ center: [-180, 0], zoom: 22, pitch: Math.PI / 6 }).update(0, viewport)
      : planar(-180, 22);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.requireTile(0, 0, 0);
    layer.requireTile(22, 0, 0);
    // 西侧世界的最后一列，和最南行在 21 层都是每位 1。
    layer.requireTile(21, -1, 2 ** 21 - 1);
    await layer.waitForIdle();
    // 细节瓦片固定返回 404，下一帧的祖先探查与显示回退仍应保持合法键。
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    expect(urls).toContain('q' + '3'.repeat(21));
    expect(urls.some(url => url.length === 21)).toBe(true);
    expect(urls.every(url => /^q[0-3]{1,21}$/.test(url))).toBe(true);
    expect(layer.visibleTiles).toBeGreaterThan(0);
    expect(pass.drawIndexed).toHaveBeenCalled();
    layer.onRemove();
  });
});

describe('raster geometry and texture ownership', () => {
  it('rotates across more participants than available slots and never grants twice per pass', () => {
    const budget = new TerrainMeshBudget();
    const owners = Array.from({ length: 13 }, () => ({}));
    const visited = new Set<object>();
    for (let frame = 0; frame < 3; frame++) {
      for (const owner of owners) { budget.request(owner, 6); }
      const pass = {} as GPURenderPassEncoder;
      let total = 0;
      // 领取顺序与登记顺序相反，验证公平性独立于绘制顺序。
      for (const owner of [...owners].reverse()) {
        const slots = budget.take(pass, owner);
        if (slots > 0) { visited.add(owner); }
        total += slots;
        expect(budget.take(pass, owner)).toBe(0);
      }
      expect(total).toBe(6);
    }
    expect(visited.size).toBe(owners.length);
    // 隐藏和移除的图层不参与下一帧，未用份额允许流向剩余图层。
    const pass = {} as GPURenderPassEncoder;
    budget.request(owners[0], 1);
    budget.request(owners[1], 9);
    budget.request(owners[2], 5);
    budget.release(owners[2]);
    expect(budget.take(pass, owners[0])).toBe(1);
    expect(budget.take(pass, owners[1])).toBe(5);
    expect(budget.take(pass, owners[2])).toBe(0);
    const other = new TerrainMeshBudget();
    other.request(owners[0], 6);
    expect(other.take(pass, owners[0])).toBe(6);
  });

  it('shares one six-grid budget between two layers under a continuously changing DEM', async () => {
    const maps = [rasterFixture(0), rasterFixture(0)];
    const budget = new TerrainMeshBudget();
    let samples = 0;
    const source = {
      revision: 0, elevationRange: [0, 100] as const, exaggeration: 1, hillshade: 0,
      lightDirection: [0, 0, 1] as const, sampleElevation: () => { samples++; return 50; },
    };
    const camera = planar(-180, 4);
    for (const { layer } of maps) {
      layer.setTerrainSource(() => source, budget);
      layer.onUpdate(0, camera);
    }
    await Promise.all(maps.map(m => m.layer.waitForIdle()));
    try {
      for (let i = 0; i < 4; i++) {
        source.revision++;
        const pass = Object.create(maps[0].pass) as GPURenderPassEncoder;
        for (const { layer } of maps) { layer.onUpdate(1 / 60, camera); }
        const work: number[] = [];
        for (const { layer } of maps) {
          const before = samples;
          layer.encode(pass, camera);
          work.push(samples - before);
        }
        expect(work[0] + work[1]).toBe(25350);
        expect(work).toEqual([12675, 12675]);
      }
    } finally {
      for (const { layer } of maps) { layer.onRemove(); }
    }
  });

  it.each([0, 4, 5])('uses wrapped UVs for overzoom and ancestors at native zoom %i', async maxZoom => {
    const { layer, urls, writes, destroy, pass } = rasterFixture(maxZoom);
    const camera = planar(-180, 4);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    // 以屏幕中央日期线为界，西侧 UV 结束于 1，东侧从 0 开始。
    const data = writes.at(-1)!;
    const west: number[] = [], east: number[] = [];
    for (let i = 0; i < data.length; i += 24) {
      if (data[i + 6] === 0) { west.push(data[i + 9]); }
      if (data[i] === 0) { east.push(data[i + 3]); }
    }
    expect(new Set(west)).toEqual(new Set([1]));
    expect(new Set(east)).toEqual(new Set([0]));
    expect(urls.filter(url => url === '0/0/0')).toHaveLength(1);
    for (const url of urls) {
      const [z, x, y] = url.split('/').map(Number);
      expect(z).toBeLessThanOrEqual(maxZoom);
      expect(x >= 0 && x < 2 ** z && y >= 0 && y < 2 ** z).toBe(true);
    }
    expect(layer.getTextureForTile(0, -1, 0)).toBe(layer.getTextureForTile(0, 0, 0));
    layer.onRemove();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
  it('draws multiple worlds on a wide viewport from one root texture', async () => {
    const { layer, urls, pass } = rasterFixture(0);
    const camera = planar(0, 0);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    expect(urls).toEqual(['0/0/0']);
    expect(layer.visibleTiles).toBeGreaterThanOrEqual(3);
    expect(pass.drawIndexed).toHaveBeenCalledTimes(layer.visibleTiles);
    layer.onRemove();
  });

  it('waits for queued terrain and interpolation even when a single root texture is already ready', async () => {
    const { layer, pass } = rasterFixture(0);
    const source = {
      revision: 0, elevationRange: [0, 100] as const, exaggeration: 1, hillshade: 0,
      lightDirection: [0, 0, 1] as const, sampleElevation: () => 100,
    };
    layer.setTerrainSource(() => source);
    const camera = planar(-180, 4);
    layer.onUpdate(0, camera);
    await layer.waitForIdle();
    layer.onUpdate(0, camera);
    layer.encode(pass, camera);
    expect(layer.visibleTiles).toBeGreaterThan(6);
    expect(layer.isIdle()).toBe(false);
    const settled = vi.fn();
    const completion = layer.waitForIdle().then(settled);
    const now = performance.now();
    const time = vi.spyOn(performance, 'now');
    try {
      // 受控填充面仍在同一地表通道中完成高度过渡，待最后一帧提交后才允许 idle。
      time.mockReturnValue(now + 16);
      layer.encode(pass, camera);
      expect(layer.isIdle()).toBe(false);
      await Promise.resolve();
      expect(settled).not.toHaveBeenCalled();
      time.mockReturnValue(now + 300);
      layer.encode(pass, camera);
      expect(layer.isIdle()).toBe(true);
      await completion;
      expect(settled).toHaveBeenCalledTimes(1);
    } finally {
      time.mockRestore();
      layer.onRemove();
    }
  });

  it('applies host-aware HTTP/2 concurrency limits (6 OSM, 12 single-host HTTP/2, 16 sharded) in standalone RasterTileLayer', async () => {
    const measurePeak = async (tiles: string[]): Promise<number> => {
      const gate = Promise.withResolvers<void>();
      let active = 0;
      let peak = 0;
      vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8 });
      vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
      vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
      vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
      vi.stubGlobal('fetch', async () => {
        active++;
        if (active > peak) peak = active;
        await gate.promise;
        active--;
        return new Response('image', { headers: { 'Content-Type': 'image/jpeg' } });
      });
      vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: vi.fn() }));
      const device = {
        createBindGroupLayout: vi.fn(() => ({})),
        createRenderPipeline: vi.fn(() => ({})),
        createShaderModule: vi.fn(() => ({})),
        createPipelineLayout: vi.fn(() => ({})),
        createSampler: vi.fn(() => ({})),
        createBindGroup: vi.fn(() => ({})),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
        createTexture: vi.fn(() => ({ createView: vi.fn(() => ({})), destroy: vi.fn() })),
        queue: { copyExternalImageToTexture: vi.fn(), writeBuffer: vi.fn() },
      };
      const layer = createRasterTileLayer({ id: 'base', source: 'xyz', tiles, maxzoom: 18 });
      try {
        // onAdd 会预加载 z=0..2 共 21 块全球祖先瓦片（quadkey 为 z=1..2 共 20 块），足以饱和全部并发槽。
        layer.onAdd({ gpuDevice: device, canvasSize: [1024, 512] } as unknown as LayerContext);
        await new Promise((resolve) => setTimeout(resolve, 25));
      } finally {
        gate.resolve();
      }
      await layer.waitForIdle();
      layer.onRemove();
      return peak;
    };

    expect(await measurePeak(['https://tile.openstreetmap.org/{z}/{x}/{y}.png'])).toBe(6);
    expect(await measurePeak(['https://ecn.t0.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=15664&n=z'])).toBe(12);
    expect(
      await measurePeak([
        'https://a.tiles.example.com/{z}/{x}/{y}.png',
        'https://b.tiles.example.com/{z}/{x}/{y}.png',
      ]),
    ).toBe(16);
  });
});
