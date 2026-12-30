import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRasterDemElevationLayer,
  decodeDemPngRgba,
  decodeRgbElevationPixels,
  type RasterDemEncoding,
} from '../../src/packages/layer-terrain/src/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';
import { MapFull } from '../../src/packages/preset-full/src/index.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';

/** Standard PNG magic header used when building synthetic test PNG fixtures. */
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Compute Paeth predictor identical to RFC 2083 so synthetic filter-4 PNGs round-trip cleanly.
 */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Pack a single PNG chunk (`length + type + data + 4-byte placeholder CRC`).
 */
function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  return chunk;
}

/**
 * Build a spec-compliant non-interlaced 8-bit PNG byte array with selectable colorType and filter.
 */
function buildSyntheticPng(options: {
  width: number;
  height: number;
  colorType: 0 | 2 | 4 | 6;
  rawPixels: Uint8Array;
  filterType?: 0 | 1 | 2 | 3 | 4;
  bitDepth?: number;
  interlace?: number;
}): Uint8Array {
  const { width, height, colorType, rawPixels, filterType = 0, bitDepth = 8, interlace = 0 } = options;
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const rowBytes = width * channels;
  const scanlines = new Uint8Array(height * (rowBytes + 1));
  const previous = new Uint8Array(rowBytes);

  for (let y = 0; y < height; y++) {
    const outOffset = y * (rowBytes + 1);
    scanlines[outOffset] = filterType;
    const row = rawPixels.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0; x < rowBytes; x++) {
      const val = row[x]!;
      const left = x >= channels ? row[x - channels]! : 0;
      const up = previous[x]!;
      const upLeft = x >= channels ? previous[x - channels]! : 0;
      let encoded = val;
      if (filterType === 1) encoded = (val - left) & 255;
      else if (filterType === 2) encoded = (val - up) & 255;
      else if (filterType === 3) encoded = (val - ((left + up) >>> 1)) & 255;
      else if (filterType === 4) encoded = (val - paeth(left, up, upLeft)) & 255;
      scanlines[outOffset + 1 + x] = encoded;
    }
    previous.set(row);
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = interlace;

  const compressed = new Uint8Array(deflateSync(scanlines));
  const chunks = [
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', new Uint8Array(0)),
  ];
  const totalLength = chunks.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of chunks) {
    result.set(part, cursor);
    cursor += part.length;
  }
  return result;
}

/**
 * Encode a metre elevation into RGB bytes matching Terrarium or Mapbox Terrain-RGB.
 */
function encodeElevationRgb(elevationM: number, encoding: RasterDemEncoding): [number, number, number] {
  if (encoding === 'terrarium') {
    const shifted = elevationM + 32768;
    const r = Math.floor(shifted / 256);
    const g = Math.floor(shifted - r * 256);
    const b = Math.round((shifted - r * 256 - g) * 256);
    return [
      Math.max(0, Math.min(255, r)),
      Math.max(0, Math.min(255, g)),
      Math.max(0, Math.min(255, b)),
    ];
  }
  const scaled = Math.round((elevationM + 10000) * 10);
  const r = Math.floor(scaled / 65536);
  const g = Math.floor((scaled - r * 65536) / 256);
  const b = scaled - r * 65536 - g * 256;
  return [
    Math.max(0, Math.min(255, r)),
    Math.max(0, Math.min(255, g)),
    Math.max(0, Math.min(255, b)),
  ];
}

/**
 * Build a flat-elevation or gradient DEM PNG tile for deterministic tests.
 */
function buildDemTilePng(
  width: number,
  height: number,
  encoding: RasterDemEncoding,
  elevationFn: (col: number, row: number) => number,
): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const [r, g, b] = encodeElevationRgb(elevationFn(col, row), encoding);
      const offset = (row * width + col) * 3;
      rgb[offset] = r;
      rgb[offset + 1] = g;
      rgb[offset + 2] = b;
    }
  }
  return buildSyntheticPng({ width, height, colorType: 2, rawPixels: rgb, filterType: 0 });
}

/** Build a deterministic perspective CameraState centered over Huashan `[110.08, 34.485]`. */
function makeCamera(center: [number, number] = [110.08, 34.485], zoom = 6): CameraState {
  const view = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const proj = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0]);
  return {
    center,
    zoom,
    bearing: 0,
    pitch: 0.7,
    roll: 0,
    fov: Math.PI / 4,
    altitude: 15000,
    position: new Float32Array([0, 0, 15000]),
    viewMatrix: view,
    projectionMatrix: proj,
    vpMatrix: proj,
    inverseVPMatrix: view,
  };
}

/** Flush microtasks + queued async decompression promises. */
async function flushAsync(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('decodeDemPngRgba (zero Canvas 2D)', () => {
  it('decodes RGB, RGBA, and grayscale PNGs across all 5 PNG scanline filters', async () => {
    const width = 4;
    const height = 4;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < rgb.length; i++) {
      rgb[i] = (i * 37 + 19) & 255;
    }

    for (const filterType of [0, 1, 2, 3, 4] as const) {
      const pngBytes = buildSyntheticPng({ width, height, colorType: 2, rawPixels: rgb, filterType });
      const decoded = await decodeDemPngRgba(pngBytes);
      expect(decoded.width).toBe(width);
      expect(decoded.height).toBe(height);
      for (let p = 0; p < width * height; p++) {
        expect(decoded.pixels[p * 4]).toBe(rgb[p * 3]);
        expect(decoded.pixels[p * 4 + 1]).toBe(rgb[p * 3 + 1]);
        expect(decoded.pixels[p * 4 + 2]).toBe(rgb[p * 3 + 2]);
        expect(decoded.pixels[p * 4 + 3]).toBe(255);
      }
    }

    // ColorType 6 (RGBA) and ColorType 0 (Grayscale)
    const rgba = new Uint8Array([10, 20, 30, 128, 40, 50, 60, 255]);
    const decodedRgba = await decodeDemPngRgba(
      buildSyntheticPng({ width: 2, height: 1, colorType: 6, rawPixels: rgba, filterType: 1 }),
    );
    expect(Array.from(decodedRgba.pixels)).toEqual(Array.from(rgba));

    const gray = new Uint8Array([0, 128, 255, 64]);
    const decodedGray = await decodeDemPngRgba(
      buildSyntheticPng({ width: 2, height: 2, colorType: 0, rawPixels: gray, filterType: 2 }),
    );
    expect(Array.from(decodedGray.pixels.subarray(0, 8))).toEqual([0, 0, 0, 255, 128, 128, 128, 255]);
  });

  it('rejects invalid PNG signatures, interlaced images, and unsupported bit depths with GeoForgeError', async () => {
    await expect(decodeDemPngRgba(new Uint8Array([1, 2, 3, 4]))).rejects.toMatchObject({
      name: 'GeoForgeError',
      code: GeoForgeErrorCode.TILE_DECODE_FAILED,
    });

    const badBitDepth = buildSyntheticPng({
      width: 2,
      height: 2,
      colorType: 2,
      rawPixels: new Uint8Array(12),
      bitDepth: 16,
    });
    await expect(decodeDemPngRgba(badBitDepth)).rejects.toBeInstanceOf(GeoForgeError);

    const interlaced = buildSyntheticPng({
      width: 2,
      height: 2,
      colorType: 2,
      rawPixels: new Uint8Array(12),
      interlace: 1,
    });
    await expect(decodeDemPngRgba(interlaced)).rejects.toMatchObject({
      code: GeoForgeErrorCode.TILE_DECODE_FAILED,
    });
  });
});

describe('decodeRgbElevationPixels', () => {
  it('decodes Terrarium elevations accurately across sea level, alpine peaks, and ocean trenches', () => {
    const samples = [0, 2154.9, 8848.5, -420.25, -10984];
    const rgba = new Uint8Array(samples.length * 4);
    samples.forEach((elev, idx) => {
      const [r, g, b] = encodeElevationRgb(elev, 'terrarium');
      rgba[idx * 4] = r;
      rgba[idx * 4 + 1] = g;
      rgba[idx * 4 + 2] = b;
      rgba[idx * 4 + 3] = 255;
    });
    const grid = decodeRgbElevationPixels(rgba, samples.length, 1, 'terrarium');
    expect(grid.width).toBe(samples.length);
    expect(grid.height).toBe(1);
    samples.forEach((elev, idx) => {
      expect(grid.heights[idx]).toBeCloseTo(elev, 1);
    });
    expect(grid.minHeight).toBeCloseTo(-10984, 1);
    expect(grid.maxHeight).toBeCloseTo(8848.5, 1);
  });

  it('decodes Mapbox Terrain-RGB elevations accurately', () => {
    const samples = [0, 1234.5, 4478.2, -500.3];
    const rgba = new Uint8Array(samples.length * 4);
    samples.forEach((elev, idx) => {
      const [r, g, b] = encodeElevationRgb(elev, 'mapbox');
      rgba[idx * 4] = r;
      rgba[idx * 4 + 1] = g;
      rgba[idx * 4 + 2] = b;
      rgba[idx * 4 + 3] = 255;
    });
    const grid = decodeRgbElevationPixels(rgba, samples.length, 1, 'mapbox');
    samples.forEach((elev, idx) => {
      expect(grid.heights[idx]).toBeCloseTo(elev, 1);
    });
  });

  it('throws GeoForgeError when buffer dimensions or encoding are invalid', () => {
    expect(() => decodeRgbElevationPixels(new Uint8Array(4), 2, 2, 'terrarium')).toThrow(GeoForgeError);
    expect(() => decodeRgbElevationPixels(new Uint8Array(16), 0, 2, 'terrarium')).toThrow(GeoForgeError);
  });
});

describe('createRasterDemElevationLayer', () => {
  it('downloads Terrarium PNG tiles, samples bilinear elevations, tracks geometryRevision, and cleans up onRemove', async () => {
    const requestedUrls: string[] = [];
    const tilePng = buildDemTilePng(4, 4, 'terrarium', (col, row) => 1000 + col * 100 + row * 50);

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(tilePng, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });

    const requestRender = vi.fn();
    const layer = createRasterDemElevationLayer({
      id: 'terrarium-test',
      source: 'terrarium-src',
      url: 'https://dem.example.test/terrarium/{z}/{x}/{y}.png',
      encoding: 'terrarium',
      minZoom: 0,
      maxZoom: 2,
      exaggeration: 1.5,
      fetchImpl: mockFetch,
    });

    expect(layer.isMetadataReady).toBe(true);
    expect(layer.encoding).toBe('terrarium');

    layer.onAdd({
      canvasSize: [800, 600],
      services: { requestRender } as never,
    } as never);

    layer.onUpdate(0.016, makeCamera([110.08, 34.485], 2));
    await flushAsync();

    expect(requestedUrls.length).toBeGreaterThan(0);
    expect(requestedUrls.some((u) => u.includes('/0/0/0.png'))).toBe(true);

    const sampled = layer.sampleElevation(110.08, 34.485);
    expect(sampled).not.toBeNull();
    expect(sampled!).toBeGreaterThanOrEqual(1000);
    expect(sampled!).toBeLessThanOrEqual(1450);

    // Polar latitudes beyond Web Mercator cap return null and are never pending
    expect(layer.sampleElevation(0, 89.5)).toBeNull();
    expect(layer.pendingAt?.(0, 89.5)).toBe(false);

    // Changing exaggeration bumps revision (CPU path) while leaving geometryRevision untouched (GPU path)
    const revBefore = layer.revision;
    const geomRevBefore = layer.geometryRevision;
    layer.setPaintProperty('terrain-exaggeration', 2.4);
    expect(layer.exaggeration).toBe(2.4);
    expect(layer.revision).toBeGreaterThan(revBefore);
    expect(layer.geometryRevision).toBe(geomRevBefore);

    // Snapshot isolates elevations from later teardown
    const snapshot = layer.captureSurface?.();
    expect(snapshot?.sampleElevation(110.08, 34.485)).toBeCloseTo(sampled!, 4);

    layer.onRemove();
    expect(snapshot?.sampleElevation(110.08, 34.485)).toBeNull();
    expect(layer.sampleElevation(110.08, 34.485)).toBeNull();
    expect((layer.getData?.() as { cachedTiles: number }).cachedTiles).toBe(0);
  });

  it('treats HTTP 404 tiles as known coverage gaps so pendingAt settles cleanly', async () => {
    const mockFetch: typeof fetch = vi.fn(async () => new Response(null, { status: 404 }));
    const layer = createRasterDemElevationLayer({
      id: 'sparse-dem',
      source: 'sparse-src',
      url: 'https://dem.example.test/{z}/{x}/{y}.png',
      encoding: 'mapbox',
      minZoom: 0,
      maxZoom: 0,
      fetchImpl: mockFetch,
    });

    layer.onAdd({ canvasSize: [800, 600], services: { requestRender: vi.fn() } as never } as never);
    layer.onUpdate(0.016, makeCamera([110.08, 34.485], 0));
    await flushAsync();

    expect(layer.pendingAt?.(110.08, 34.485)).toBe(false);
    expect(layer.isLoaded).toBe(true);
    layer.onRemove();
  });
});

describe('MapFull raster-dem integration and terrain hot-swap', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('mounts a raster-dem source/layer on MapFull, reports terrain height, and hot-swaps to flat or cesium-terrain', async () => {
    class StubElement extends EventTarget {
      readonly style: Record<string, string> = {};
      readonly setAttribute = vi.fn();
      readonly appendChild = vi.fn();
      readonly remove = vi.fn();
      readonly getContext = vi.fn(() => ({
        configure: vi.fn(),
        unconfigure: vi.fn(),
        getCurrentTexture: () => ({ createView: () => ({}) }),
      }));
      readonly setPointerCapture = vi.fn();
      readonly clientWidth = 800;
      readonly clientHeight = 600;
      readonly width = 800;
      readonly height = 600;
      readonly getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    }

    const canvas = new StubElement();
    const container = new StubElement();
    const pipeline = { getBindGroupLayout: () => ({}) };
    const device = Object.assign(new EventTarget(), {
      lost: new Promise<GPUDeviceLostInfo>(() => {}),
      destroy: vi.fn(),
      limits: {
        minUniformBufferOffsetAlignment: 256,
        maxTextureDimension2D: 8192,
        maxBufferSize: 256 * 1024 * 1024,
      },
      queue: {
        writeBuffer: vi.fn(),
        writeTexture: vi.fn(),
        submit: vi.fn(),
        copyExternalImageToTexture: vi.fn(),
        onSubmittedWorkDone: vi.fn(async () => undefined),
      },
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          setScissorRect: vi.fn(),
          draw: vi.fn(),
          drawIndexed: vi.fn(),
          end: vi.fn(),
        }),
        finish: () => ({}),
        copyBufferToBuffer: vi.fn(),
        copyTextureToBuffer: vi.fn(),
      }),
      createBuffer: (desc: GPUBufferDescriptor) => ({
        size: desc.size,
        usage: desc.usage,
        getMappedRange: () => new ArrayBuffer(desc.size),
        unmap: vi.fn(),
        mapAsync: vi.fn(async () => undefined),
        destroy: vi.fn(),
      }),
      createTexture: (desc?: GPUTextureDescriptor) => ({
        width: typeof desc?.size === 'object' && 'width' in desc.size ? desc.size.width : 800,
        height: typeof desc?.size === 'object' && 'height' in desc.size ? desc.size.height : 600,
        format: desc?.format ?? 'rgba8unorm',
        createView: () => ({}),
        destroy: vi.fn(),
      }),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({
        getCompilationInfo: async () => ({ messages: [] }),
      }),
      createRenderPipeline: () => pipeline,
      createRenderPipelineAsync: async () => pipeline,
      createComputePipeline: () => pipeline,
      createComputePipelineAsync: async () => pipeline,
    });

    vi.stubGlobal('navigator', {
      gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async () => ({ requestDevice: async () => device }),
      },
    });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 0x0001,
      MAP_WRITE: 0x0002,
      COPY_SRC: 0x0004,
      COPY_DST: 0x0008,
      INDEX: 0x0010,
      VERTEX: 0x0020,
      UNIFORM: 0x0040,
      STORAGE: 0x0080,
      INDIRECT: 0x0100,
      QUERY_RESOLVE: 0x0200,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 0x01,
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
    });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUColorWrite', { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 });
    vi.stubGlobal('HTMLElement', StubElement);
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'canvas' ? canvas : new StubElement()),
      querySelector: () => container,
    });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      }),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const flatDemPng = buildDemTilePng(4, 4, 'terrarium', () => 1800);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('terrarium')) {
          return new Response(flatDemPng, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        if (url.endsWith('layer.json')) {
          return new Response(
            JSON.stringify({
              tilejson: '2.1.0',
              format: 'quantized-mesh-1.0',
              projection: 'EPSG:4326',
              scheme: 'tms',
              tiles: ['{z}/{x}/{y}.terrain'],
              bounds: [-180, -90, 180, 90],
              minzoom: 0,
              maxzoom: 12,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    const map = new MapFull({
      container: container as unknown as HTMLElement,
      mode: '3d',
      center: [110.08, 34.485],
      zoom: 2,
      pitch: 45,
      interactive: false,
    });

    await map.ready();
    map.addSource('dem-terrarium', {
      type: 'raster-dem',
      tiles: ['https://dem.example.test/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      minzoom: 0,
      maxzoom: 2,
    });
    map.addLayer({
      id: 'terrain-dem',
      type: 'raster-dem',
      source: 'dem-terrarium',
      paint: { 'terrain-exaggeration': 2 },
    });

    // Trigger one frame batch so RasterDemElevationLayer schedules & loads tiles
    const pendingFrames = rafCallbacks.splice(0, rafCallbacks.length);
    for (const frameCb of pendingFrames) {
      frameCb(16);
    }
    await flushAsync();

    const height = await map.getTerrainHeight(110.08, 34.485);
    expect(height).toBeCloseTo(3600, 0);

    // Hot-swap to cesium-terrain layer and verify clean handoff
    map.removeLayer('terrain-dem');
    map.removeSource('dem-terrarium');
    expect(await map.getTerrainHeight(110.08, 34.485)).toBe(0);

    map.addSource('dem-qm', {
      type: 'cesium-terrain',
      url: 'https://qm.example.test/terrain/',
    });
    map.addLayer({
      id: 'terrain-qm',
      type: 'cesium-terrain',
      source: 'dem-qm',
      paint: { 'terrain-exaggeration': 1.5 },
    });
    expect(map.getLayer('terrain-qm')?.type).toBe('cesium-terrain');

    map.remove();
  });
});
