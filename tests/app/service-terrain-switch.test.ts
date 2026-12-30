import { describe, expect, it, vi } from 'vitest';
import type { MapFull } from '../../src/packages/preset-full/src/map-full.ts';
import { EARTH_LAYER } from '../../src/workbench-imagery.ts';
import {
  AWS_TERRARIUM_DEM_URL,
  IMAGERY_SERVICE_PRESETS,
  TERRAIN_LANDMARKS,
  TERRAIN_SERVICE_PRESETS,
  generateServiceTerrainExampleCode,
  getImageryServicePreset,
  getTerrainServicePreset,
  resolveImageryServiceUrl,
  validateCustomRasterService,
  validateCustomTerrainService,
} from '../../src/studio/service-terrain/catalog.ts';
import {
  createServiceTerrainController,
  isManagedServiceImageryError,
  type ServiceTerrainState,
} from '../../src/studio/service-terrain/controller.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../src/packages/preset-2d/src/map-2d.ts';

/** Regular expression matching CJK characters to enforce pure English strings. */
const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * Create a lightweight fake MapFull that faithfully simulates layer registry,
 * `whenReady()` async resolution, paint/layout updates, and terrain height queries.
 */
function createMockMapFull(options?: {
  whenReadyBehavior?: (layerId: string, url: string) => Promise<boolean>;
}) {
  const layers = new Map<string, { id: string; type: string; source: Record<string, unknown>; visible: boolean; paint: Record<string, unknown>; isLoaded: boolean; whenReady?: () => Promise<void> }>();
  const paintCalls: Array<{ id: string; name: string; value: unknown }> = [];
  const layoutCalls: Array<{ id: string; name: string; value: unknown }> = [];
  let terrainExaggeration = 1;
  let currentMode: '2d' | '25d' | '3d' = '3d';
  let center: [number, number] = [110.08, 34.485];

  const map = {
    get currentMode() {
      return currentMode;
    },
    scene: {
      layers,
    },
    getLayer: vi.fn((id: string) => layers.get(id)),
    addLayer: vi.fn((spec: { id: string; type: string; source?: Record<string, unknown>; layout?: Record<string, unknown>; paint?: Record<string, unknown> }) => {
      const tiles = (spec.source?.tiles as string[] | undefined) ?? [];
      const url = tiles[0] ?? String(spec.source?.url ?? '');
      const record = {
        id: spec.id,
        type: spec.type,
        source: spec.source ?? {},
        visible: spec.layout?.visibility !== 'none',
        paint: { ...(spec.paint ?? {}) },
        isLoaded: false,
        whenReady:
          spec.type === 'raster'
            ? async () => {
                const ok = options?.whenReadyBehavior
                  ? await options.whenReadyBehavior(spec.id, url)
                  : true;
                record.isLoaded = ok;
              }
            : undefined,
      };
      layers.set(spec.id, record);
    }),
    removeLayer: vi.fn((id: string) => {
      layers.delete(id);
    }),
    setLayoutProperty: vi.fn((id: string, name: string, value: unknown) => {
      layoutCalls.push({ id, name, value });
      const rec = layers.get(id);
      if (rec && name === 'visibility') {
        rec.visible = value === 'visible';
      }
    }),
    setPaintProperty: vi.fn((id: string, name: string, value: unknown) => {
      paintCalls.push({ id, name, value });
      const rec = layers.get(id);
      if (rec) rec.paint[name] = value;
    }),
    setTerrainExaggeration: vi.fn((value: number) => {
      terrainExaggeration = value;
    }),
    triggerRepaint: vi.fn(),
    getCenter: vi.fn(() => [center[0], center[1]] as [number, number]),
    getPitch: vi.fn(() => 55),
    getTerrainHeight: vi.fn(async () => 1450 * terrainExaggeration),
    setMode: vi.fn((mode: '2d' | '25d' | '3d', target?: { center?: [number, number] }) => {
      currentMode = mode;
      if (target?.center) center = [target.center[0], target.center[1]];
    }),
  };

  return { map: map as unknown as MapFull, spy: map, layers, paintCalls, layoutCalls };
}

describe('service-terrain catalog integrity & i18n compliance', () => {
  it('provides concrete CORS-ready imagery presets without unexpanded {s} subdomains and zero CJK in English copy', () => {
    expect(IMAGERY_SERVICE_PRESETS.length).toBeGreaterThanOrEqual(6);
    for (const preset of IMAGERY_SERVICE_PRESETS) {
      expect(preset.nameEn).not.toMatch(CJK_RE);
      expect(preset.descEn).not.toMatch(CJK_RE);
      expect(preset.attribution).not.toMatch(CJK_RE);
      expect(preset.url).not.toContain('{s}');
      const resolved = resolveImageryServiceUrl(preset, '/app/');
      expect(resolved).toContain('{z}');
      expect(resolved).toContain('{x}');
      expect(resolved.includes('{y}') || resolved.includes('{-y}')).toBe(true);
    }
  });

  it('provides Quantized-Mesh, AWS Terrarium Raster DEM, and Flat Ellipsoid terrain presets with zero CJK in English copy', () => {
    const kinds = new Set(TERRAIN_SERVICE_PRESETS.map((p) => p.kind));
    expect(kinds.has('cesium-terrain')).toBe(true);
    expect(kinds.has('raster-dem')).toBe(true);
    expect(kinds.has('none')).toBe(true);
    for (const preset of TERRAIN_SERVICE_PRESETS) {
      expect(preset.nameEn).not.toMatch(CJK_RE);
      expect(preset.descEn).not.toMatch(CJK_RE);
      expect(preset.protocol).not.toMatch(CJK_RE);
    }
    for (const lm of TERRAIN_LANDMARKS) {
      expect(lm.nameEn).not.toMatch(CJK_RE);
      expect(lm.regionEn).not.toMatch(CJK_RE);
    }
  });
});

describe('custom service validators', () => {
  it('validates custom XYZ, WMTS, and Geographic TMS raster templates and rejects invalid inputs', () => {
    const xyz = validateCustomRasterService({
      name: 'My Tiles',
      url: 'https://tiles.example.org/wmts?SERVICE=WMTS&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
      maxzoom: 18,
    });
    expect(xyz.ok).toBe(true);
    if (xyz.ok) {
      expect(xyz.value.protocol).toBe('WMTS');
      expect(xyz.value.maxzoom).toBe(18);
    }

    const withSubdomain = validateCustomRasterService({
      url: 'https://{s}.tile.example.org/{z}/{x}/{y}.png',
    });
    expect(withSubdomain.ok).toBe(false);

    const withCreds = validateCustomRasterService({
      url: 'https://user:pass@tiles.example.org/{z}/{x}/{y}.png',
    });
    expect(withCreds.ok).toBe(false);

    const missingPlaceholders = validateCustomRasterService({
      url: 'https://tiles.example.org/static.png',
    });
    expect(missingPlaceholders.ok).toBe(false);
  });

  it('validates custom Quantized-Mesh and Raster DEM terrain services', () => {
    const qm = validateCustomTerrainService({
      kind: 'cesium-terrain',
      url: 'https://terrain.example.org/dem/layer.json',
      maxzoom: 14,
    });
    expect(qm.ok).toBe(true);
    if (qm.ok) {
      expect(qm.value.url).toBe('https://terrain.example.org/dem/');
      expect(qm.value.kind).toBe('cesium-terrain');
    }

    const dem = validateCustomTerrainService({
      kind: 'raster-dem',
      url: AWS_TERRARIUM_DEM_URL,
      encoding: 'terrarium',
      maxzoom: 15,
    });
    expect(dem.ok).toBe(true);
    if (dem.ok) {
      expect(dem.value.encoding).toBe('terrarium');
      expect(dem.value.protocol).toBe('Terrarium RGB PNG');
    }

    const badDem = validateCustomTerrainService({
      kind: 'raster-dem',
      url: 'https://terrain.example.org/no-placeholders.png',
      encoding: 'mapbox',
    });
    expect(badDem.ok).toBe(false);
  });
});

describe('generateServiceTerrainExampleCode', () => {
  it('generates clean, CJK-free English SDK code for both Quantized-Mesh, Raster DEM, and Flat modes', () => {
    for (const terrain of TERRAIN_SERVICE_PRESETS) {
      const enCode = generateServiceTerrainExampleCode({
        imagery: getImageryServicePreset('osm-standard'),
        terrain,
        exaggeration: 1.6,
        mode: '3d',
        center: [110.08, 34.485],
        zoom: 12.2,
        pitch: 58,
        bearing: 18,
        locale: 'en',
      });
      expect(enCode).not.toMatch(CJK_RE);
      expect(enCode).toContain('new MapFull');
      expect(enCode).toContain('tile.openstreetmap.org');
      if (terrain.kind === 'raster-dem') {
        expect(enCode).toContain(`type: 'raster-dem'`);
        expect(enCode).toContain(`encoding: 'terrarium'`);
      } else if (terrain.kind === 'cesium-terrain') {
        expect(enCode).toContain(`type: 'cesium-terrain'`);
      }
    }
  });
});

describe('ServiceTerrainController live hot-swapping', () => {
  it('hot-swaps imagery services atomically, handles rapid switch races, and falls back cleanly on error', async () => {
    let resolveSlow!: (ok: boolean) => void;
    const { map, layers } = createMockMapFull({
      whenReadyBehavior: (_id, url) => {
        if (url.includes('openstreetmap')) {
          return new Promise<boolean>((resolve) => {
            resolveSlow = resolve;
          });
        }
        if (url.includes('dark_all')) {
          return Promise.resolve(false);
        }
        return Promise.resolve(true);
      },
    });

    const states: ServiceTerrainState[] = [];
    const controller = createServiceTerrainController(map, {
      onStateChange: (s) => states.push(s),
    });

    // Local Earth layer is mounted automatically as resident fallback
    expect(layers.has(EARTH_LAYER)).toBe(true);

    // 1. Apply Esri Imagery -> reveals online layer and hides local Earth
    const ok1 = await controller.applyImagery(getImageryServicePreset('esri-imagery'));
    expect(ok1).toBe(true);
    expect(layers.get(EARTH_LAYER)?.visible).toBe(false);
    const esriLayerId = controller.getState().activeImageryLayerId;
    expect(esriLayerId).toBeTruthy();
    expect(layers.get(esriLayerId!)?.visible).toBe(true);

    // 2. Rapid race: start slow OSM, supersede immediately with Esri Topo
    const slowPromise = controller.applyImagery(getImageryServicePreset('osm-standard'));
    const fastPromise = controller.applyImagery(getImageryServicePreset('esri-topo'));
    const fastResult = await fastPromise;
    resolveSlow(true);
    const slowResult = await slowPromise;

    expect(fastResult).toBe(true);
    expect(slowResult).toBe(false);
    expect(controller.getState().renderedImagery.id).toBe('esri-topo');
    expect(layers.has(esriLayerId!)).toBe(false);

    // 3. Failing service keeps current working imagery without black screen
    const failed = await controller.applyImagery(getImageryServicePreset('carto-dark'));
    expect(failed).toBe(false);
    expect(controller.getState().imageryStatus).toBe('fallback');
    expect(controller.getState().renderedImagery.id).toBe('esri-topo');

    // 4. Switch to offline Natural Earth II -> shows EARTH_LAYER and removes online layer
    const offlineOk = await controller.applyImagery(getImageryServicePreset('natural-earth-offline'));
    expect(offlineOk).toBe(true);
    expect(layers.get(EARTH_LAYER)?.visible).toBe(true);
    expect(controller.getState().activeImageryLayerId).toBeNull();

    controller.dispose();
  });

  it('hot-swaps Quantized-Mesh, AWS Terrarium Raster DEM, and Flat Ellipsoid while preserving exaggeration', async () => {
    const { map, layers } = createMockMapFull();
    const controller = createServiceTerrainController(map, {
      initialExaggeration: 2.0,
    });

    const qmId = controller.applyTerrain(getTerrainServicePreset('ugis-quantized-mesh'));
    expect(qmId).toBeTruthy();
    expect(layers.get(qmId!)?.type).toBe('cesium-terrain');

    const demId = controller.applyTerrain(getTerrainServicePreset('aws-terrarium-dem'));
    expect(demId).toBeTruthy();
    expect(layers.has(qmId!)).toBe(false);
    expect(layers.get(demId!)?.type).toBe('raster-dem');
    expect(layers.get(demId!)?.source.encoding).toBe('terrarium');

    controller.setExaggeration(2.5);
    expect(controller.getState().exaggeration).toBe(2.5);
    expect(await controller.sampleCenterElevation()).toBeCloseTo(1450 * 2.5, 1);

    const flatId = controller.applyTerrain(getTerrainServicePreset('flat-ellipsoid'));
    expect(flatId).toBeNull();
    expect(layers.has(demId!)).toBe(false);

    // Managed service error predicate filters only managed imagery layers
    expect(
      isManagedServiceImageryError(
        new GeoForgeError(GeoForgeErrorCode.SOURCE_LOAD_FAILED, 'timeout', {
          layerId: 'svc-imagery-3',
        }),
      ),
    ).toBe(true);
    expect(
      isManagedServiceImageryError(
        new GeoForgeError(GeoForgeErrorCode.GPU_INIT_FAILED, 'gpu lost', {
          layerId: 'svc-imagery-3',
        }),
      ),
    ).toBe(false);

    controller.dispose();
  });
});
