import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MapFull,
  type MapFullOptions,
} from '../../src/packages/preset-full/src/index.ts';
import type { TerrainElevationLayer } from '../../src/packages/layer-cesium-terrain/src/index.ts';
import {
  handleWorkerMessage,
  type WorkerInboundMessage,
  type WorkerOutboundMessage,
} from '../../src/packages/runtime/src/index.ts';
import { UnifiedLayer, type UnifiedRaster } from '../../src/packages/scene/src/index.ts';
import { groundResolution, lngLatToMercator, mercatorToLngLat } from '../../src/packages/core/src/geo/mercator.ts';

/** Convert degrees to radians. */
const RAD = Math.PI / 180;
/** Vertical field of view shared with UnifiedView, radians. */
const FOV = 45 * RAD;
/** Near plane fraction shared with UnifiedView. */
const NEAR_FRACTION = 1 / 1000;
/** Default CSS viewport dimensions matching tests/preset-25d/map-fixture.ts. */
const VIEWPORT_WIDTH = 1200;
const VIEWPORT_HEIGHT = 800;
/** Minimum physical ground clearance guaranteed by UnifiedView, metres. */
const MIN_CLEARANCE = 5;
/** Steep Huashan-like valley focus used across 2.5D regression tests. */
const VALLEY: [number, number] = [110.08, 34.485];
/** Flat basin well away from the synthetic ridge for pitch-restoration checks. */
const FLAT_PLAIN: [number, number] = [110.08, 35.15];

/** Minimal DOM/canvas stub providing layout dimensions and WebGPU surface hooks. */
class MapElement extends EventTarget {
  readonly style: Record<string, string> = {};
  readonly setAttribute = vi.fn();
  readonly appendChild = vi.fn();
  readonly remove = vi.fn();
  readonly getContext = vi.fn(() => ({ configure: vi.fn(), unconfigure: vi.fn() }));
  readonly setPointerCapture = vi.fn();
  readonly clientWidth = VIEWPORT_WIDTH;
  readonly clientHeight = VIEWPORT_HEIGHT;
  readonly width = VIEWPORT_WIDTH;
  readonly height = VIEWPORT_HEIGHT;
  readonly getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: this.clientWidth,
    height: this.clientHeight,
  });
}

/**
 * Create a real MapFull instance in Node with only DOM, WebGPU, fetch and RAF stubbed.
 * @param options Initial mode, camera, and optional custom elevation callback.
 * @param terrainReady Whether stubbed `layer.json` metadata resolves immediately.
 * @returns Initialized MapFull instance and canvas event target.
 * @example const { map, canvas } = await createFullMap({ mode: '25d', center: VALLEY, zoom: 15, pitch: 85 });
 */
async function createFullMap(
  options: Omit<MapFullOptions, 'container'>,
  terrainReady = false,
) {
  const canvas = new MapElement();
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
        setIndexBuffer: vi.fn(),
        setVertexBuffer: vi.fn(),
        setScissorRect: vi.fn(),
        draw: vi.fn(),
        drawIndexed: vi.fn(),
        end: vi.fn(),
      }),
      finish: () => ({}),
      copyBufferToBuffer: vi.fn(),
      copyTextureToBuffer: vi.fn(),
    }),
    createBuffer: ({ size, usage }: GPUBufferDescriptor) => ({
      size,
      usage,
      getMappedRange: () => new ArrayBuffer(size),
      unmap: vi.fn(),
      mapAsync: vi.fn(async () => undefined),
      destroy: vi.fn(),
    }),
    createTexture: (desc?: GPUTextureDescriptor) => ({
      width: typeof desc?.size === 'object' && 'width' in desc.size ? desc.size.width : VIEWPORT_WIDTH,
      height: typeof desc?.size === 'object' && 'height' in desc.size ? desc.size.height : VIEWPORT_HEIGHT,
      createView: () => ({}),
      destroy: vi.fn(),
    }),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createBindGroupLayout: () => ({}),
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => pipeline,
    createRenderPipelineAsync: async () => pipeline,
    createComputePipeline: () => pipeline,
    createComputePipelineAsync: async () => pipeline,
  });
  const adapter = { requestDevice: vi.fn().mockResolvedValue(device) };
  const gpu = {
    requestAdapter: vi.fn().mockResolvedValue(adapter),
    getPreferredCanvasFormat: () => 'bgra8unorm' as GPUTextureFormat,
  };
  vi.stubGlobal('navigator', { gpu });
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
  vi.stubGlobal('HTMLElement', MapElement);
  vi.stubGlobal('document', {
    createElement: vi.fn((tag: string) => (tag === 'canvas' ? canvas : new MapElement())),
  });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
  vi.stubGlobal('requestAnimationFrame', vi.fn().mockReturnValue(1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal(
    'Worker',
    class LocalWorker {
      onmessage: ((event: MessageEvent<WorkerOutboundMessage>) => void) | null = null;
      readonly terminate = vi.fn();
      postMessage(message: WorkerInboundMessage, transfer: Transferable[] = []): void {
        const job = structuredClone(message, { transfer });
        queueMicrotask(() => {
          const result = handleWorkerMessage(job);
          const data = structuredClone(result, { transfer: result.ok ? result.transferables ?? [] : [] });
          this.onmessage?.(new MessageEvent('message', { data }));
        });
      }
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      if (terrainReady) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              tilejson: '2.1.0',
              format: 'quantized-mesh-1.0',
              tiles: ['{z}/{x}/{y}.terrain'],
              projection: 'EPSG:4326',
              bounds: [-180, -90, 180, 90],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }),
  );

  const map = new MapFull({
    container: new MapElement() as unknown as HTMLElement,
    ...options,
  });
  await map.ready();
  return { map, canvas, device };
}

/**
 * Mount a real `cesium-terrain` layer on MapFull and install a deterministic elevation sampler.
 * @param map Target MapFull instance.
 * @param sample Raw unexaggerated elevation sampler in WGS84 metres.
 * @param exaggeration Vertical exaggeration factor (defaults to UnifiedWorkbench's 1.8).
 * @param pendingAt Optional in-flight tile predicate.
 * @returns The mounted TerrainElevationLayer instance.
 * @example const dem = attachTerrain(map, () => 1200, 1.8);
 */
function attachTerrain(
  map: MapFull,
  sample: (lon: number, lat: number) => number | null,
  exaggeration = 1.8,
  pendingAt?: (lon: number, lat: number) => boolean,
): TerrainElevationLayer {
  map.addSource('dem', { type: 'cesium-terrain', url: 'https://fixture.invalid/' });
  map.addLayer({
    id: 'dem',
    type: 'cesium-terrain',
    source: 'dem',
    paint: { 'terrain-exaggeration': exaggeration },
  });
  const layer = map.scene.layers.get('dem') as TerrainElevationLayer;
  layer.sampleElevation = sample;
  if (pendingAt) layer.pendingAt = pendingAt;
  return layer;
}

/**
 * Mount a real UnifiedLayer whose raster surface query returns a deterministic mesh elevation.
 * @param map Target MapFull instance.
 * @param id Layer identifier.
 * @param query Exaggerated rendered mesh elevation sampler in WGS84 metres.
 * @param paint Optional initial paint properties (e.g. `raster-preload`).
 * @returns The mounted UnifiedLayer instance.
 * @example attachRenderedSurface(map, 'imagery', () => 2400);
 */
function attachRenderedSurface(
  map: MapFull,
  id: string,
  query: (lon: number, lat: number) => number | null,
  paint?: Record<string, unknown>,
): UnifiedLayer {
  map.addSource(id, {
    type: 'raster',
    tiles: ['https://fixture.invalid/{z}/{x}/{y}.png'],
    maxzoom: 18,
  });
  map.addLayer({ id, type: 'raster', source: id, paint });
  const layer = map.scene.layers.get(id) as UnifiedLayer;
  layer.raster = {
    querySurfaceElevation: query,
    destroy: vi.fn(),
    suspend: vi.fn(),
    setPolarOnly: vi.fn(),
    invalidateTerrain: vi.fn(async () => undefined),
  } as unknown as UnifiedRaster;
  return layer;
}

/**
 * Dispatch a middle-mouse event with explicit client coordinates.
 * @param target Canvas or window event target.
 * @param type DOM mouse event name.
 * @param clientX Pointer X in CSS pixels.
 * @param clientY Pointer Y in CSS pixels.
 * @returns Whether default action remained uncanceled.
 * @example middleMouse(canvas, 'mousedown', 600, 400);
 */
function middleMouse(target: EventTarget, type: string, clientX: number, clientY: number): boolean {
  return target.dispatchEvent(
    Object.assign(new Event(type, { cancelable: true }), { button: 1, clientX, clientY }),
  );
}

/**
 * Compute the exact planar 2.5D camera eye altitude and bottom-near-plane altitude
 * for a given effective pitch when horizontal eye offset is preserved.
 * @param center Focus [lon, lat] in degrees.
 * @param zoom Map zoom level.
 * @param targetPitchDeg Requested unconstrained tilt in degrees.
 * @param effectivePitchDeg Terrain-constrained tilt in degrees.
 * @param targetElevation Exaggerated vertical shift applied to relief vertices, metres.
 * @returns Eye geographic position, eye altitude, and minimum bottom near-plane altitude.
 * @example planarEyeEnvelope(VALLEY, 15, 85, 62, 540)
 */
function planarEyeEnvelope(
  center: [number, number],
  zoom: number,
  targetPitchDeg: number,
  effectivePitchDeg: number,
  targetElevation: number,
): { eyeLon: number; eyeLat: number; eyeAlt: number; nearBottomAlt: number } {
  const tanHalfFov = Math.tan(FOV / 2);
  const baseRange = (groundResolution(center[1], zoom) * (VIEWPORT_HEIGHT / 2)) / tanHalfFov;
  const back = baseRange * Math.sin(targetPitchDeg * RAD);
  const effRad = effectivePitchDeg * RAD;
  const localZ = effRad > 0 ? back / Math.tan(effRad) : baseRange;
  const range = Math.hypot(back, localZ);
  const near = range * NEAR_FRACTION;
  const nearHalfH = near * tanHalfFov;
  const nearDrop = near * Math.cos(effRad) + nearHalfH * Math.sin(effRad);
  const flatScale = Math.cos(center[1] * RAD);
  const originMerc = lngLatToMercator(new Float64Array(2), center[0], center[1]);
  const eyeGeo = mercatorToLngLat(new Float64Array(2), 0, originMerc[1] - back / flatScale);
  return {
    eyeLon: center[0] + eyeGeo[0],
    eyeLat: eyeGeo[1],
    eyeAlt: targetElevation + localZ,
    nearBottomAlt: targetElevation + localZ - nearDrop,
  };
}

/**
 * Synthetic mountain wall south of the Huashan valley target: 300 m floor in the valley
 * rising sharply to a 2600 m raw ridge behind a north-facing camera (bearing 0°).
 * @param _lon Longitude in degrees.
 * @param lat Latitude in degrees.
 * @returns Raw unexaggerated elevation in WGS84 metres.
 * @example steepRidgeProfile(110.08, 34.47)
 */
function steepRidgeProfile(_lon: number, lat: number): number {
  if (lat > 34.8) return 100;
  const southOfValley = VALLEY[1] - lat;
  if (southOfValley <= 0.0005) return 300;
  const ramp = Math.min(1, (southOfValley - 0.0005) / 0.006);
  return 300 + ramp * 2300;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MapFull 2.5D/3D terrain collision avoidance', () => {
  it('lifts a 2.5D camera eye and near plane above a steep exaggerated ridge and restores target pitch after panning away', async () => {
    const { map } = await createFullMap({
      mode: '25d',
      center: VALLEY,
      zoom: 15,
      bearing: 0,
      pitch: 85,
    });
    try {
      const exaggeration = 1.8;
      attachTerrain(map, steepRidgeProfile, exaggeration);

      const constrainedPitch = map.getPitch();
      expect(constrainedPitch).toBeLessThan(70);
      expect(constrainedPitch).toBeGreaterThan(0);
      expect(map.camera.getPitch() / RAD).toBeCloseTo(constrainedPitch, 9);

      // Focus stays anchored at the viewport centre after vertical lift.
      const projected = map.project(VALLEY);
      expect(projected[0]).toBeCloseTo(VIEWPORT_WIDTH / 2, 3);
      expect(projected[1]).toBeCloseTo(VIEWPORT_HEIGHT / 2, 3);

      // Both eye and lowest near-plane edge remain strictly above exaggerated ridge height.
      const targetElev = steepRidgeProfile(VALLEY[0], VALLEY[1]) * exaggeration;
      const env = planarEyeEnvelope(VALLEY, 15, 85, constrainedPitch, targetElev);
      const ridgeAtEye = steepRidgeProfile(env.eyeLon, env.eyeLat) * exaggeration;
      expect(ridgeAtEye).toBeGreaterThan(3000);
      expect(env.eyeAlt).toBeGreaterThan(ridgeAtEye + MIN_CLEARANCE);
      expect(env.nearBottomAlt).toBeGreaterThan(ridgeAtEye + MIN_CLEARANCE - 0.5);

      // Default 45° pitch facing the same valley also lifts cleanly when exaggeration pushes the ridge above the eye.
      map.setPitch(45);
      const pitch45 = map.getPitch();
      expect(pitch45).toBeLessThan(45);
      const env45 = planarEyeEnvelope(VALLEY, 15, 45, pitch45, targetElev);
      const ridgeAtEye45 = steepRidgeProfile(env45.eyeLon, env45.eyeLat) * exaggeration;
      expect(env45.nearBottomAlt).toBeGreaterThan(ridgeAtEye45 + MIN_CLEARANCE - 0.5);

      // Restoring target pitch to 85° and panning out to the flat plain recovers full 85° without losing user intent.
      map.setPitch(85);
      expect(map.getPitch()).toBeCloseTo(constrainedPitch, 6);
      map.setCenter(FLAT_PLAIN);
      expect(map.getPitch()).toBeCloseTo(85, 6);
    } finally {
      map.remove();
    }
  });

  it('prevents middle-mouse drag wind-up against a ridge and releases pitch immediately when dragging back up', async () => {
    const moderateRidge = (_lon: number, lat: number): number => {
      const south = VALLEY[1] - lat;
      if (south <= 0.004) return 200;
      const ramp = Math.min(1, (south - 0.004) / 0.01);
      return 200 + ramp * 900;
    };
    const { map, canvas } = await createFullMap({
      mode: '25d',
      center: VALLEY,
      zoom: 15,
      bearing: 0,
      pitch: 25,
    });
    try {
      attachTerrain(map, moderateRidge, 1.8);
      expect(map.getPitch()).toBeCloseTo(25, 6);

      // Drag down repeatedly into the ridge behind the camera (360 px = +108 deg raw delta).
      expect(middleMouse(canvas, 'mousedown', 600, 400)).toBe(false);
      let y = 400;
      for (let i = 0; i < 6; i++) {
        y += 60;
        middleMouse(window, 'mousemove', 600, y);
      }
      const clampedPitch = map.getPitch();
      expect(clampedPitch).toBeGreaterThan(25);
      expect(clampedPitch).toBeLessThan(65);

      // Dragging up by 30 px (~9 deg) must immediately reduce pitch rather than unwinding an invisible 85 deg buffer.
      middleMouse(window, 'mousemove', 600, y - 30);
      const releasedPitch = map.getPitch();
      expect(releasedPitch).toBeLessThan(clampedPitch - 5);
      middleMouse(window, 'mouseup', 600, y - 30);
    } finally {
      map.remove();
    }
  });

  it('protects against the higher of rendered relief mesh and live DEM source, retains focus height while streaming, and ignores hidden or preloading layers', async () => {
    const { map } = await createFullMap({
      mode: '25d',
      center: VALLEY,
      zoom: 15,
      bearing: 0,
      pitch: 80,
    });
    try {
      let sourceFn: (lon: number, lat: number) => number | null = () => 200;
      let pending = false;
      attachTerrain(map, (lon, lat) => sourceFn(lon, lat), 1, () => pending);

      let renderedFn: (lon: number, lat: number) => number | null = (_lon, lat) =>
        lat < VALLEY[1] - 0.001 ? 2600 : 200;
      const imagery = attachRenderedSurface(map, 'imagery', (lon, lat) => renderedFn(lon, lat));

      // Case A: Stale rendered relief mesh (2600 m) is higher than live DEM source (200 m).
      const pitchFromRendered = map.getPitch();
      expect(pitchFromRendered).toBeLessThan(55);

      // Case E: Preloading or hidden imagery layers must not contribute rendered heights.
      const preloading = attachRenderedSurface(
        map,
        'preloading-imagery',
        () => 9000,
        { 'raster-preload': true },
      );
      expect(preloading.querySurfaceElevation(VALLEY[0], VALLEY[1])).toBeNull();
      expect(map.getPitch()).toBeCloseTo(pitchFromRendered, 6);

      // Turning off preload immediately activates the frontmost layer's rendered surface height.
      map.setPaintProperty('preloading-imagery', 'raster-preload', false);
      expect(preloading.querySurfaceElevation(VALLEY[0], VALLEY[1])).toBe(9000);
      map.setPaintProperty('preloading-imagery', 'raster-preload', true);
      expect(map.getPitch()).toBeCloseTo(pitchFromRendered, 6);

      imagery.visible = false;
      expect(map.getPitch()).toBeCloseTo(80, 6);
      imagery.visible = true;
      expect(map.getPitch()).toBeCloseTo(pitchFromRendered, 6);

      // Case B: Live DEM source (4200 m) is higher than rendered relief mesh (2600 m).
      sourceFn = (_lon, lat) => (lat < VALLEY[1] - 0.001 ? 4200 : 200);
      const pitchFromSource = map.getPitch();
      expect(pitchFromSource).toBeLessThan(pitchFromRendered - 5);

      // Case C: Focus stays anchored to rendered mesh (1500 m) when live DEM returns null at focus.
      renderedFn = (_lon, lat) => (lat < VALLEY[1] - 0.001 ? 2200 : 1500);
      sourceFn = (_lon, lat) => (lat < VALLEY[1] - 0.001 ? 2200 : null);
      const pitchAnchored = map.getPitch();

      // Case D: While focus DEM tile is streaming (pendingAt=true) and both focus samples are null,
      // retain lastTargetElevation (1500 m) instead of dropping focus to sea level (0 m).
      renderedFn = (_lon, lat) => (lat < VALLEY[1] - 0.001 ? 2200 : null);
      pending = true;
      expect(map.getPitch()).toBeCloseTo(pitchAnchored, 6);

      // Once streaming completes with no coverage at focus (pendingAt=false), target resets to 0 m.
      pending = false;
      const pitchAfterDrop = map.getPitch();
      expect(pitchAfterDrop).toBeLessThan(pitchAnchored - 10);
    } finally {
      map.remove();
    }
  });

  it('constrains cameras over custom options.elevation without a cesium-terrain layer and scales with setTerrainExaggeration', async () => {
    const customElevation = (_lon: number, lat: number): number => (lat < VALLEY[1] ? 2500 : 2500);
    const { map } = await createFullMap({
      mode: '25d',
      center: VALLEY,
      zoom: 15,
      bearing: 0,
      pitch: 80,
      elevation: customElevation,
    });
    try {
      // Unshifted baked elevation (targetShift = 0) must still keep the eye above 2500 m.
      const pitchScale1 = map.getPitch();
      expect(pitchScale1).toBeLessThan(45);
      const env1 = planarEyeEnvelope(VALLEY, 15, 80, pitchScale1, 0);
      expect(env1.nearBottomAlt).toBeGreaterThan(2500 + MIN_CLEARANCE - 0.5);

      // Doubling terrain exaggeration raises the collision floor to 5000 m.
      map.setTerrainExaggeration(2);
      const pitchScale2 = map.getPitch();
      expect(pitchScale2).toBeLessThan(pitchScale1 - 5);
      const env2 = planarEyeEnvelope(VALLEY, 15, 80, pitchScale2, 0);
      expect(env2.nearBottomAlt).toBeGreaterThan(5000 + MIN_CLEARANCE - 0.5);
    } finally {
      map.remove();
    }
  });

  it('handles 2D/2.5D/3D mode transitions, geographic queries, and 3D terrain collision cleanly', async () => {
    const { map } = await createFullMap(
      {
        mode: '25d',
        center: VALLEY,
        zoom: 15,
        bearing: 0,
        pitch: 85,
      },
      true,
    );
    try {
      const dem = attachTerrain(map, steepRidgeProfile, 1.8);
      // Wait for stubbed layer.json metadata to mark provider.ready = true for 3D terrain activation.
      await vi.waitFor(() => {
        expect(dem.provider.ready).toBe(true);
      });

      const constrained25d = map.getPitch();
      expect(constrained25d).toBeLessThan(70);

      // Bounds and unprojection remain finite and self-consistent under terrain collision.
      const bounds = map.getBounds();
      expect(Number.isFinite(bounds.west)).toBe(true);
      expect(Number.isFinite(bounds.east)).toBe(true);
      expect(bounds.east).toBeGreaterThan(bounds.west);
      expect(bounds.north).toBeGreaterThan(bounds.south);
      const hit = map.screenToCartographic(VIEWPORT_WIDTH / 2, VIEWPORT_HEIGHT / 2);
      expect(hit).not.toBeNull();
      expect(hit![0]).toBeCloseTo(VALLEY[0], 5);
      expect(hit![1]).toBeCloseTo(VALLEY[1], 5);
      const unproj = map.unproject([VIEWPORT_WIDTH / 2, VIEWPORT_HEIGHT / 2]);
      expect(unproj[0]).toBeCloseTo(VALLEY[0], 5);
      expect(unproj[1]).toBeCloseTo(VALLEY[1], 5);

      // Switching to 2D disables pitch/terrain constraint; switching back to 2.5D restores it.
      map.setMode('2d');
      expect(map.getPitch()).toBe(0);
      map.setMode('25d', { pitch: 85 });
      expect(map.getPitch()).toBeCloseTo(constrained25d, 6);

      // Switching to 3D with ready terrain keeps the physical WGS84 eye strictly above the exaggerated ridge.
      map.setMode('3d', { center: VALLEY, zoom: 15, bearing: 0, pitch: 85 });
      const eye3d = map.getCameraPosition();
      const groundAtEye3d = steepRidgeProfile(eye3d.lon, eye3d.lat) * 1.8;
      expect(eye3d.alt).toBeGreaterThan(groundAtEye3d + MIN_CLEARANCE);
      expect(map.getPitch()).toBeLessThan(85);
    } finally {
      map.remove();
    }
  });

  it('prevents 3D middle-mouse pitch wind-up over steep ridges and protects bare 3D globes from dipping below the ellipsoid at Z22 P89°', async () => {
    const moderateRidge = (_lon: number, lat: number): number => {
      const south = VALLEY[1] - lat;
      if (south <= 0.004) return 200;
      const ramp = Math.min(1, (south - 0.004) / 0.01);
      return 200 + ramp * 900;
    };
    const { map, canvas } = await createFullMap(
      {
        mode: '3d',
        center: VALLEY,
        zoom: 15,
        bearing: 0,
        pitch: 25,
      },
      true,
    );
    try {
      const dem = attachTerrain(map, moderateRidge, 1.8);
      await vi.waitFor(() => {
        expect(dem.provider.ready).toBe(true);
      });
      expect(map.getPitch()).toBeCloseTo(25, 6);

      // Drag down repeatedly into the ridge in 3D mode (360 px = +108 deg raw delta).
      expect(middleMouse(canvas, 'mousedown', 600, 400)).toBe(false);
      let y = 400;
      for (let i = 0; i < 6; i++) {
        y += 60;
        middleMouse(window, 'mousemove', 600, y);
      }
      const clampedPitch = map.getPitch();
      expect(clampedPitch).toBeGreaterThan(25);
      expect(clampedPitch).toBeLessThan(65);
      const eyeAtClamp = map.getCameraPosition();
      expect(eyeAtClamp.alt).toBeGreaterThan(moderateRidge(eyeAtClamp.lon, eyeAtClamp.lat) * 1.8 + MIN_CLEARANCE);

      // Dragging back up immediately releases pitch without unwinding an invisible buffer.
      middleMouse(window, 'mousemove', 600, y - 30);
      expect(map.getPitch()).toBeLessThan(clampedPitch - 5);
      middleMouse(window, 'mouseup', 600, y - 30);

      // Close-zoom Z19.2 P89° over steep ridge stays above terrain without penetrating.
      map.jumpTo({ center: VALLEY, zoom: 19.2, bearing: 0, pitch: 89 * RAD });
      const closeEye = map.getCameraPosition();
      expect(closeEye.alt).toBeGreaterThan(moderateRidge(closeEye.lon, closeEye.lat) * 1.8 + MIN_CLEARANCE);
    } finally {
      map.remove();
    }

    // Bare 3D globe without any terrain layer must still stay above WGS84 ellipsoid at Z22 P89°
    // while keeping high-altitude presets (e.g. 1500 m building-shadow, 8000 m sunset) exact.
    const bare = await createFullMap({
      mode: '3d',
      center: VALLEY,
      zoom: 22,
      bearing: 0,
      pitch: 89,
    });
    try {
      const bareEye = bare.map.getCameraPosition();
      expect(bareEye.alt).toBeGreaterThanOrEqual(MIN_CLEARANCE);
      expect(bare.map.getPitch()).toBeLessThan(89);

      for (const preset of [
        { lon: 116.3974, lat: 39.9093, alt: 8000, bearing: 300, pitch: -5 },
        { lon: 116.3974, lat: 39.9093, alt: 1500, bearing: 30, pitch: -30 },
      ]) {
        bare.map.setCameraPosition(preset);
        const readback = bare.map.getCameraPosition();
        expect(readback.alt).toBeCloseTo(preset.alt, 2);
        expect(readback.pitch).toBeCloseTo(preset.pitch, 4);
      }
    } finally {
      bare.map.remove();
    }
  });

  it('keeps 2D, 2.5D, and 3D mode transitions continuous when terrain metadata is unready or DEM is pending', async () => {
    const { map } = await createFullMap(
      {
        mode: '2d',
        center: VALLEY,
        zoom: 15,
        bearing: 0,
        pitch: 0,
      },
      false,
    );
    try {
      let pending = true;
      const dem = attachTerrain(map, () => (pending ? null : 1400), 1.8, () => pending);
      expect(dem.provider.ready).toBe(false);
      expect(map.currentMode).toBe('2d');
      expect(map.getPitch()).toBe(0);

      // 2D → 2.5D 期间即使元数据未就绪且 DEM 挂起，视角、边界和投影均保持合法连续。
      map.setMode('25d', { pitch: 45 });
      expect(map.currentMode).toBe('25d');
      expect(map.getPitch()).toBeCloseTo(45, 4);
      const midCenter = map.project(VALLEY);
      expect(midCenter[0]).toBeCloseTo(VIEWPORT_WIDTH / 2, 2);
      expect(midCenter[1]).toBeCloseTo(VIEWPORT_HEIGHT / 2, 2);

      // 2.5D → 3D（元数据未就绪时仍安全保持椭球高度保护），再折返 2D 并开启 700 ms 过渡后中途反向。
      map.setMode('3d', { pitch: 45 });
      expect(map.currentMode).toBe('3d');
      expect(map.getCameraPosition().alt).toBeGreaterThanOrEqual(MIN_CLEARANCE);

      map.setMode('2d');
      expect(map.getPitch()).toBe(0);
      map.setMode('3d', { duration: 700, pitch: 45 });
      expect(map.isMoving()).toBe(true);
      map.setMode('25d', { duration: 700, pitch: 45 });
      map.stop();
      expect(map.currentMode).toBe('25d');
      expect(map.isMoving()).toBe(false);

      // DEM 就绪后切回 3D 仍正确抬升相机并保持中心对准。
      pending = false;
      map.setMode('2d');
      map.setMode('25d', { pitch: 45 });
      expect(map.getPitch()).toBeCloseTo(45, 4);
      const afterBounds = map.getBounds();
      expect(afterBounds.east).toBeGreaterThan(afterBounds.west);
      expect(afterBounds.north).toBeGreaterThan(afterBounds.south);
    } finally {
      map.remove();
    }
  });

  it('clamps circle markers to live terrain elevation, refreshes on DEM streaming, and shares targetElevation shift', async () => {
    const { map, device } = await createFullMap(
      {
        mode: '3d',
        center: VALLEY,
        zoom: 15,
        bearing: 0,
        pitch: 45,
      },
      true,
    );
    try {
      let demMeters: number | null = null;
      const dem = attachTerrain(map, () => demMeters, 1.8);
      await vi.waitFor(() => {
        expect(dem.provider.ready).toBe(true);
      });
      // 触发一次 synchronize 以将活动地形写入共享 UnifiedStyle。
      map.getCameraPosition();

      map.addLayer({
        id: 'search-marker',
        type: 'circle',
        source: {
          type: 'geojson',
          data: {
            type: 'Feature',
            id: 1,
            properties: {},
            geometry: { type: 'Point', coordinates: [...VALLEY] },
          },
        },
        paint: { 'circle-radius': 8, 'circle-color': '#1479ff' },
      });
      const layer = map.scene.layers.get('search-marker') as UnifiedLayer;
      await layer.whenReady();

      // 地形激活但瓦片尚未返回时，标记保持 terrainClamped=true 且未篡改源 GeoJSON 坐标。
      expect(layer.batch?.terrainClamped).toBe(true);
      expect((layer.batch?.features[0]?.geometry as { coordinates: number[] }).coordinates).toEqual([...VALLEY]);

      // 模拟华山 DEM 瓦片到达（原始高程 1200 m × 1.8 夸张 = 2160 m）。
      demMeters = 1200;
      map.getCameraPosition();
      const writeCallsBefore = device.queue.writeBuffer.mock.calls.length;
      const cameraState = {
        center: [...VALLEY] as [number, number],
        zoom: 15,
        bearing: 0,
        pitch: 45 * RAD,
      } as Parameters<UnifiedLayer['onUpdate']>[1];
      layer.onUpdate(0.016, cameraState);
      await layer.whenReady();

      /** Extract the first uploaded buffer matching a target Float32 element length. */
      const findFloatUpload = (fromIndex: number, minFloats: number, exactFloats?: number): Float32Array | undefined => {
        for (const call of device.queue.writeBuffer.mock.calls.slice(fromIndex)) {
          const raw = call[2];
          let view: Float32Array | undefined;
          if (raw instanceof ArrayBuffer && raw.byteLength % 4 === 0) {
            const offset = typeof call[3] === 'number' ? call[3] : 0;
            const len = typeof call[4] === 'number' ? call[4] : raw.byteLength - offset;
            view = new Float32Array(raw, offset, len / 4);
          } else if (ArrayBuffer.isView(raw) && raw.byteLength % 4 === 0) {
            view = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
          }
          if (!view) continue;
          if (exactFloats !== undefined ? view.length === exactFloats : view.length >= minFloats) {
            return view;
          }
        }
        return undefined;
      };

      // 新上传的顶点缓冲（每顶点 20 float，offset 10 为高程）应已贴合 2160 m 地表。
      const uploadedVertex = findFloatUpload(writeCallsBefore, 6 * 20, 6 * 20);
      expect(uploadedVertex).toBeDefined();
      expect(uploadedVertex![10]).toBeCloseTo(2160, 2);

      // 编码绘制时应同时携带 targetElevation 位移（a[51]）与负向斜坡偏移系数（a[35] = -3.5）。
      const pass = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        draw: vi.fn(),
      } as unknown as GPURenderPassEncoder;
      const uniformCallsBefore = device.queue.writeBuffer.mock.calls.length;
      layer.encode(pass);
      const uniformData = findFloatUpload(uniformCallsBefore, 56, 96);
      expect(uniformData).toBeDefined();
      expect(uniformData![35]).toBeLessThan(0);
      expect(uniformData![51]).toBeCloseTo(2160, 2);

      // 当更精细的渲染地形网格到达（2340 m）时，onUpdate 自动刷新标记高程。
      attachRenderedSurface(map, 'imagery', () => 2340);
      const refineCallsBefore = device.queue.writeBuffer.mock.calls.length;
      layer.onUpdate(0.016, cameraState);
      await layer.whenReady();
      const refinedVertex = findFloatUpload(refineCallsBefore, 6 * 20, 6 * 20);
      expect(refinedVertex).toBeDefined();
      expect(refinedVertex![10]).toBeCloseTo(2340, 2);

      // 关闭地形图层后，圆点自动回归椭球面（z=0, terrainClamped=false, a[35]=0, a[51]=0）。
      map.setLayoutProperty('dem', 'visibility', 'none');
      map.getCameraPosition();
      layer.onUpdate(0.016, cameraState);
      await layer.whenReady();
      expect(layer.batch?.terrainClamped).toBe(false);
      const flatCallsBefore = device.queue.writeBuffer.mock.calls.length;
      layer.encode(pass);
      const flatUniform = findFloatUpload(flatCallsBefore, 56, 96);
      expect(flatUniform).toBeDefined();
      expect(flatUniform![35]).toBe(0);
      expect(flatUniform![51]).toBe(0);
    } finally {
      map.remove();
    }
  });

  it('separates right-drag zoom from middle/Ctrl-drag tilt across 2D, 2.5D, and 3D modes (CesiumJS parity)', async () => {
    const { map, canvas } = await createFullMap({
      mode: '2d',
      center: VALLEY,
      zoom: 12,
      bearing: 0,
      pitch: 0,
    });
    const drag = (button: number, x0: number, y0: number, x1: number, y1: number, ctrlKey = false) => {
      canvas.dispatchEvent(Object.assign(new Event('mousedown', { cancelable: true }), { button, clientX: x0, clientY: y0, ctrlKey }));
      window.dispatchEvent(Object.assign(new Event('mousemove', { cancelable: true }), { button, clientX: x1, clientY: y1, ctrlKey }));
      window.dispatchEvent(Object.assign(new Event('mouseup', { cancelable: true }), { button, clientX: x1, clientY: y1, ctrlKey }));
    };
    try {
      // 2D 模式严格锁定 bearing=0、pitch=0，忽略中键和 Ctrl 倾斜；右键垂直拖拽正常缩放。
      drag(1, 600, 400, 680, 460);
      drag(0, 600, 400, 680, 460, true);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBe(0);

      const zoom2dBefore = map.getZoom();
      drag(2, 600, 400, 600, 480);
      expect(map.getZoom()).toBeGreaterThan(zoom2dBefore + 0.3);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBe(0);

      // 切换 2.5D：中键与 Ctrl+左键倾斜旋转，右键垂直拖拽缩放且不改变 pitch/bearing。
      map.setMode('25d', { pitch: 30, bearing: 0 });
      const zoom25dBefore = map.getZoom();
      drag(1, 600, 400, 640, 430);
      expect(map.getBearing()).toBeCloseTo(20, 4);
      expect(map.getPitch()).toBeCloseTo(39, 4);
      expect(map.getZoom()).toBeCloseTo(zoom25dBefore, 6);

      drag(2, 600, 400, 600, 480);
      expect(map.getZoom()).toBeGreaterThan(zoom25dBefore + 0.3);
      expect(map.getBearing()).toBeCloseTo(20, 4);
      expect(map.getPitch()).toBeCloseTo(39, 4);

      // 切换 3D：中键与 Ctrl+左键倾斜旋转，右键垂直拖拽缩放（向下放大、向上缩小）。
      map.setMode('3d', { pitch: 20, bearing: 0 });
      const zoom3dBefore = map.getZoom();
      drag(0, 600, 400, 650, 440, true);
      expect(map.getBearing()).toBeCloseTo(25, 4);
      expect(map.getPitch()).toBeCloseTo(32, 4);
      expect(map.getZoom()).toBeCloseTo(zoom3dBefore, 6);

      drag(2, 600, 400, 600, 480);
      const zoom3dAfterIn = map.getZoom();
      expect(zoom3dAfterIn).toBeGreaterThan(zoom3dBefore + 0.3);
      expect(map.getBearing()).toBeCloseTo(25, 4);
      expect(map.getPitch()).toBeCloseTo(32, 4);

      drag(2, 600, 480, 600, 320);
      expect(map.getZoom()).toBeLessThan(zoom3dAfterIn - 0.5);
    } finally {
      map.remove();
    }
  });

  it('coasts smoothly with Cesium-style 3D inertiaSpin for 500 Hz and 60 Hz mice while enforcing polar lock', async () => {
    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    let rafCallback: FrameRequestCallback | null = null;
    const { map, canvas } = await createFullMap({
      mode: '3d',
      center: [0, 88.5],
      zoom: 2.6,
      bearing: 0,
      pitch: 0,
    });
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((cb: FrameRequestCallback) => {
        rafCallback = cb;
        return 1;
      }),
    );

    try {
      const moveEnds = vi.fn();
      map.on('moveend', moveEnds);

      // 模拟 500 Hz 高回报率鼠标在北极点上方（y=260）向右轻拂 12 步（每步 2 ms、10 px）。
      canvas.dispatchEvent(
        Object.assign(new Event('mousedown', { cancelable: true }), { button: 0, clientX: 540, clientY: 260 }),
      );
      for (let i = 1; i <= 12; i++) {
        nowMs += 2;
        window.dispatchEvent(
          Object.assign(new Event('mousemove', { cancelable: true }), { button: 0, clientX: 540 + i * 10, clientY: 260 }),
        );
      }
      nowMs += 2;
      window.dispatchEvent(
        Object.assign(new Event('mouseup', { cancelable: true }), { button: 0, clientX: 660, clientY: 260 }),
      );

      expect(map.isMoving()).toBe(true);
      const releaseLon = map.getCenter()[0];

      // 推进渲染帧（60 FPS = 16.67 ms/帧），验证松手后惯性沿同一方向平滑衰减、严格锁极、并最终平稳停靠。
      const stepDeltas: number[] = [];
      let prevLon = releaseLon;
      for (let frame = 0; frame < 120; frame++) {
        nowMs += 16.67;
        (map as unknown as { _renderFrame: () => void })._renderFrame();
        const [lon, lat] = map.getCenter();
        expect(Math.abs(lat)).toBeLessThanOrEqual(89.5);
        expect(map.getBearing()).toBe(0);
        const dLon = ((lon - prevLon + 540) % 360) - 180;
        if (Math.abs(dLon) > 1e-6) stepDeltas.push(dLon);
        prevLon = lon;
        if (!map.isMoving()) break;
      }

      expect(stepDeltas.length).toBeGreaterThan(8);
      // 北极上方右拖对应正向经度自旋，惯性阶段方向一致且末段步长单调衰减。
      expect(stepDeltas[0]).toBeGreaterThan(0);
      expect(stepDeltas[stepDeltas.length - 1]).toBeGreaterThan(0);
      expect(stepDeltas[stepDeltas.length - 1]).toBeLessThan(stepDeltas[0]);
      expect(map.isMoving()).toBe(false);
      expect(moveEnds).toHaveBeenCalledTimes(1);

      // 拖拽后停稳 90 ms 再松手不应触发惯性滑行。
      canvas.dispatchEvent(
        Object.assign(new Event('mousedown', { cancelable: true }), { button: 0, clientX: 600, clientY: 400 }),
      );
      nowMs += 16;
      window.dispatchEvent(
        Object.assign(new Event('mousemove', { cancelable: true }), { button: 0, clientX: 650, clientY: 400 }),
      );
      nowMs += 90;
      window.dispatchEvent(
        Object.assign(new Event('mouseup', { cancelable: true }), { button: 0, clientX: 650, clientY: 400 }),
      );
      expect(map.isMoving()).toBe(false);

      // 再次甩动触发惯性后，调用 stop() 必须立即终止并派发 moveend。
      canvas.dispatchEvent(
        Object.assign(new Event('mousedown', { cancelable: true }), { button: 0, clientX: 560, clientY: 400 }),
      );
      for (let i = 1; i <= 4; i++) {
        nowMs += 16;
        window.dispatchEvent(
          Object.assign(new Event('mousemove', { cancelable: true }), { button: 0, clientX: 560 + i * 24, clientY: 400 }),
        );
      }
      nowMs += 4;
      window.dispatchEvent(
        Object.assign(new Event('mouseup', { cancelable: true }), { button: 0, clientX: 656, clientY: 400 }),
      );
      expect(map.isMoving()).toBe(true);
      map.stop();
      expect(map.isMoving()).toBe(false);
      expect(moveEnds).toHaveBeenCalledTimes(2);
      void rafCallback;
    } finally {
      nowSpy.mockRestore();
      map.remove();
    }
  });

  it('short-circuits Map2D pointer move dispatch when no mousemove listeners exist', async () => {
    const { map, canvas } = await createFullMap({
      mode: '3d',
      center: [108, 34],
      zoom: 2.6,
      bearing: 0,
      pitch: 0,
    });
    try {
      const rectSpy = vi.spyOn(canvas, 'getBoundingClientRect');
      const unprojectSpy = vi.spyOn(map, 'unproject');

      // 无 mousemove 监听器时，画布悬浮移动完全零回流、零反投影。
      for (let i = 0; i < 15; i++) {
        canvas.dispatchEvent(
          Object.assign(new Event('mousemove', { cancelable: true }), { button: 0, clientX: 400 + i * 5, clientY: 360 }),
        );
      }
      expect(rectSpy).not.toHaveBeenCalled();
      expect(unprojectSpy).not.toHaveBeenCalled();

      // 拖拽期间每步最多读取一次 getBoundingClientRect（绝不因 _emitPointerEvent 重复回流）。
      rectSpy.mockClear();
      canvas.dispatchEvent(
        Object.assign(new Event('mousedown', { cancelable: true }), { button: 0, clientX: 600, clientY: 400 }),
      );
      const afterDownCalls = rectSpy.mock.calls.length;
      expect(afterDownCalls).toBe(1);
      for (let i = 1; i <= 10; i++) {
        window.dispatchEvent(
          Object.assign(new Event('mousemove', { cancelable: true }), { button: 0, clientX: 600 + i * 4, clientY: 400 }),
        );
      }
      expect(rectSpy.mock.calls.length - afterDownCalls).toBe(10);
      window.dispatchEvent(
        Object.assign(new Event('mouseup', { cancelable: true }), { button: 0, clientX: 640, clientY: 400 }),
      );

      // 一旦用户显式订阅 mousemove，事件必须按原契约正常派发并返回有效经纬度。
      const onMove = vi.fn();
      map.on('mousemove', onMove);
      canvas.dispatchEvent(
        Object.assign(new Event('mousemove', { cancelable: true }), { button: 0, clientX: 600, clientY: 400 }),
      );
      expect(onMove).toHaveBeenCalledTimes(1);
      expect(Number.isFinite(onMove.mock.calls[0]![0].lngLat[0])).toBe(true);
      expect(Number.isFinite(onMove.mock.calls[0]![0].lngLat[1])).toBe(true);
    } finally {
      map.remove();
    }
  });

  it('skips new terrain onUpdate fetches while morphing from 3D to 2D and suspends terrain once orthographic settles', async () => {
    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const { map } = await createFullMap(
      {
        mode: '3d',
        center: [108, 34],
        zoom: 4,
        bearing: 0,
        pitch: 30,
      },
      true,
    );

    try {
      const terrain = attachTerrain(map, () => 800, 1.8);
      const onUpdateSpy = vi.spyOn(terrain, 'onUpdate');
      const renderFrame = (map as unknown as { _renderFrame: () => void })._renderFrame.bind(map);

      // 稳态 3D 帧正常驱动 terrain.onUpdate。
      renderFrame();
      expect(onUpdateSpy).toHaveBeenCalledTimes(1);
      onUpdateSpy.mockClear();

      // 启动 3D -> 2D 变形动画（950 ms）：过渡帧期间不得触发新的 terrain.onUpdate，避免发出多余 .terrain 请求。
      map.setMode('2d', { duration: 950 });
      for (const stepMs of [150, 450, 750]) {
        nowMs = 1000 + stepMs;
        renderFrame();
      }
      expect(onUpdateSpy).not.toHaveBeenCalled();

      // 变形结束后（t >= 1950 ms），进入正交 2D 稳态，正常通知 terrain.onUpdate 以执行正交挂起。
      nowMs = 2000;
      renderFrame();
      expect(onUpdateSpy).toHaveBeenCalledTimes(1);
      const orthoCamera = onUpdateSpy.mock.calls[0]![1];
      expect(orthoCamera.projectionMatrix[11] === 0).toBe(true);

      // 反向切回 3D 变形期间立即恢复 terrain.onUpdate 调度。
      onUpdateSpy.mockClear();
      map.setMode('3d', { duration: 950 });
      nowMs = 2200;
      renderFrame();
      expect(onUpdateSpy).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
      map.remove();
    }
  });
});
