/**
 * @file 门户与工作台空间分析执行器、测地线量测、GeoJSON 导入与实时代码生成器单元测试。
 */

import { describe, expect, it } from 'vitest';
import { ANALYSIS_CATALOG, runSpatialAnalysis } from '../../src/studio/analysis-runner.ts';
import {
  buildSketchOverlayCollections,
  computeGeodesicAreaM2,
  computeGeodesicDistanceM,
  EMPTY_SKETCH_STATE,
  formatArea,
  formatDistance,
  parseUploadedGeoJSON,
} from '../../src/studio/workbench-tools.ts';
import { generateLiveWorkbenchCode } from '../../src/studio/codegen.ts';
import {
  getImageryServicePreset,
  getTerrainServicePreset,
} from '../../src/studio/service-terrain/catalog.ts';

describe('GIS-Forge Studio spatial analysis runner', () => {
  it('executes all 9 real @gis-forge/analysis tasks and produces valid WebGPU overlays', () => {
    expect(ANALYSIS_CATALOG.length).toBe(9);
    const center: readonly [number, number] = [116.3974, 39.9093];

    for (const spec of ANALYSIS_CATALOG) {
      const output = runSpatialAnalysis({
        taskId: spec.id,
        center,
        paramValue: spec.defaultParam,
      });
      expect(output.record.taskId).toBe(spec.id);
      expect(output.record.durationMs).toBeGreaterThan(0);
      expect(output.record.featureCount).toBeGreaterThan(0);
      expect(output.record.summaryZh.length).toBeGreaterThan(5);
      expect(output.record.summaryEn.length).toBeGreaterThan(5);
      expect(output.record.layerIds.length).toBeGreaterThan(0);
    }
  });

  it('supports live elevation sampler callback for viewshed and slope', () => {
    const sampled = runSpatialAnalysis({
      taskId: 'slope',
      center: [110.08, 34.485],
      paramValue: 10,
      sampleElevation: (lon, lat) => 1200 + Math.sin(lon * 80) * 350 + Math.cos(lat * 80) * 300,
    });
    expect(sampled.record.summaryZh).toContain('真实地形');
    expect(sampled.polygons.features.length).toBeGreaterThan(0);
  });
});

describe('GIS-Forge Studio geodesic tools and GeoJSON upload', () => {
  it('computes accurate geodesic distance and area using core measure functions', () => {
    // 北京天安门附近约 1.1 km 折线
    const dist = computeGeodesicDistanceM([
      [116.391, 39.907],
      [116.404, 39.907],
    ]);
    expect(dist).toBeGreaterThan(900);
    expect(dist).toBeLessThan(1300);
    expect(formatDistance(dist)).toContain('km');

    // 约 0.01° × 0.01° 多边形，面积应接近 0.9 km²
    const area = computeGeodesicAreaM2([
      [116.39, 39.90],
      [116.40, 39.90],
      [116.40, 39.91],
      [116.39, 39.91],
    ]);
    expect(area).toBeGreaterThan(700_000);
    expect(area).toBeLessThan(1_200_000);
    expect(formatArea(area)).toContain('ha');
  });

  it('builds active sketch overlays for lines and polygons', () => {
    const overlay = buildSketchOverlayCollections(
      {
        ...EMPTY_SKETCH_STATE,
        activeCoords: [
          [116.39, 39.90],
          [116.40, 39.90],
          [116.40, 39.91],
        ],
      },
      true,
    );
    expect(overlay.points.features.length).toBe(3);
    expect(overlay.polygons.features.length).toBe(1);
    expect(overlay.lines.features.length).toBe(1);
  });

  it('parses valid GeoJSON FeatureCollection and rejects invalid payloads', () => {
    const valid = parseUploadedGeoJSON(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [121.495, 31.24] },
            properties: { name: '东方明珠' },
          },
          {
            type: 'Feature',
            geometry: {
              type: 'Polygon',
              coordinates: [[[121.49, 31.23], [121.50, 31.23], [121.50, 31.25], [121.49, 31.25], [121.49, 31.23]]],
            },
            properties: { name: '陆家嘴核心区' },
          },
        ],
      }),
    );
    expect(valid.totalFeatures).toBe(2);
    expect(valid.points.features.length).toBe(1);
    expect(valid.polygons.features.length).toBe(1);
    expect(valid.center).not.toBeNull();
    expect(valid.suggestedZoom).toBeGreaterThan(10);

    expect(() => parseUploadedGeoJSON('{invalid')).toThrow();
    expect(() => parseUploadedGeoJSON(JSON.stringify({ type: 'FeatureCollection', features: [] }))).toThrow();
  });
});

describe('GIS-Forge Studio live code generator', () => {
  it('generates synchronized MapFull code for the clean default workbench including terrain layer and analysis', () => {
    const analysis = runSpatialAnalysis({
      taskId: 'buffer',
      center: [108.0, 34.0],
      paramValue: 1200,
    });
    const code = generateLiveWorkbenchCode({
      sceneId: 'default',
      mode: '3d',
      camera: { center: [108.0, 34.0], zoom: 4.5, pitch: 35, bearing: 18 },
      basemap: 'online',
      layers: [{ id: 'terrain-mesh', name: '地形', nameEn: 'Terrain', kind: 'cesium-terrain', visible: true, opacity: 1 }],
      style: { primaryColor: '#38bdf8', opacity: 0.85, extrusionHeight: 140, terrainExaggeration: 1.8 },
      effects: { atmosphere: true, clouds: true, cloudCoverage: 0.4, shadows: true, sunHour: 14.5 },
      activeTool: 'select-pick',
      lastAnalysis: analysis.record,
    });
    expect(code).toContain("import { MapFull } from '@gis-forge/preset-full'");
    expect(code).toContain("mode: '3d'");
    expect(code).toContain('setTerrainExaggeration(1.8)');
    expect(code).toContain('BufferOps.pointBuffer');
    expect(code).toContain('queryRenderedFeatures');
  });

  it('generates clean base MapFull code without optional terrain or analysis blocks when none are active', () => {
    const code = generateLiveWorkbenchCode({
      sceneId: 'default',
      mode: '25d',
      camera: { center: [116.3974, 39.9093], zoom: 5.2, pitch: 45, bearing: 0 },
      basemap: 'natural-earth',
      layers: [],
      style: { primaryColor: '#38bdf8', opacity: 0.9, extrusionHeight: 0, terrainExaggeration: 1.0 },
      effects: { atmosphere: true, clouds: false, cloudCoverage: 0.25, shadows: false, sunHour: 10.5 },
      activeTool: 'pan',
      lastAnalysis: null,
    });
    expect(code).toContain("import { MapFull } from '@gis-forge/preset-full'");
    expect(code).toContain("mode: '25d'");
    expect(code).toContain('/natural-earth-2k.png');
    expect(code).not.toContain('setTerrainExaggeration');
  });

  it('produces zero CJK characters in English mode across live codegen, spatial analysis features, and GeoJSON errors', () => {
    const cjk = /[\u4e00-\u9fff]/;
    const analysis = runSpatialAnalysis({
      taskId: 'buffer',
      center: [108.0, 34.0],
      paramValue: 1200,
      locale: 'en',
    });
    expect(cjk.test(analysis.record.summaryEn)).toBe(false);
    for (const f of [...analysis.polygons.features, ...analysis.points.features]) {
      const name = String(f.properties?.name ?? '');
      expect(cjk.test(name), `Unexpected CJK in analysis feature name: ${name}`).toBe(false);
    }

    const codeEn = generateLiveWorkbenchCode(
      {
        sceneId: 'default',
        mode: '3d',
        camera: { center: [108.0, 34.0], zoom: 4.5, pitch: 35, bearing: 18 },
        basemap: 'online',
        layers: [{ id: 'terrain-mesh', name: '地形', nameEn: 'Terrain', kind: 'cesium-terrain', visible: false, opacity: 1 }],
        style: { primaryColor: '#38bdf8', opacity: 0.85, extrusionHeight: 140, terrainExaggeration: 1.8 },
        effects: { atmosphere: true, clouds: true, cloudCoverage: 0.4, shadows: true, sunHour: 14.5 },
        activeTool: 'select-pick',
        lastAnalysis: analysis.record,
      },
      'en',
    );
    expect(cjk.test(codeEn), `Unexpected CJK in English live code:\n${codeEn}`).toBe(false);

    const sketchEn = buildSketchOverlayCollections(
      {
        ...EMPTY_SKETCH_STATE,
        activeCoords: [
          [116.39, 39.90],
          [116.40, 39.90],
          [116.40, 39.91],
        ],
      },
      true,
      'en',
    );
    for (const f of [...sketchEn.points.features, ...sketchEn.lines.features, ...sketchEn.polygons.features]) {
      const name = String(f.properties?.name ?? '');
      expect(cjk.test(name), `Unexpected CJK in sketch overlay name: ${name}`).toBe(false);
    }

    let caughtErr = '';
    try {
      parseUploadedGeoJSON('{invalid', 'en');
    } catch (err) {
      caughtErr = err instanceof Error ? err.message : String(err);
    }
    expect(caughtErr).toContain('Invalid GeoJSON');
    expect(cjk.test(caughtErr)).toBe(false);
  });

  it('generates exact raster-dem, quantized-mesh, and flat ellipsoid code for switched services', () => {
    const cjk = /[\u4e00-\u9fff]/;

    const demCodeEn = generateLiveWorkbenchCode(
      {
        sceneId: 'service-terrain-switch',
        mode: '3d',
        camera: { center: [110.08, 34.485], zoom: 12.2, pitch: 58, bearing: 18 },
        basemap: 'online',
        imageryService: getImageryServicePreset('osm-standard'),
        terrainService: getTerrainServicePreset('aws-terrarium-dem'),
        layers: [],
        style: { primaryColor: '#38bdf8', opacity: 0.85, extrusionHeight: 140, terrainExaggeration: 1.6 },
        effects: { atmosphere: true, clouds: false, cloudCoverage: 0.25, shadows: true, sunHour: 13.5 },
        activeTool: 'pan',
        lastAnalysis: null,
      },
      'en',
    );
    expect(demCodeEn).toContain('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(demCodeEn).toContain("type: 'raster-dem'");
    expect(demCodeEn).toContain("encoding: 'terrarium'");
    expect(demCodeEn).toContain('setTerrainExaggeration(1.6)');
    expect(cjk.test(demCodeEn)).toBe(false);

    const flatCodeZh = generateLiveWorkbenchCode(
      {
        sceneId: 'service-terrain-switch',
        mode: '25d',
        camera: { center: [138.7274, 35.3606], zoom: 11.8, pitch: 60, bearing: -25 },
        basemap: 'natural-earth',
        imageryService: getImageryServicePreset('natural-earth-offline'),
        terrainService: getTerrainServicePreset('flat-ellipsoid'),
        layers: [],
        style: { primaryColor: '#38bdf8', opacity: 0.85, extrusionHeight: 140, terrainExaggeration: 1.0 },
        effects: { atmosphere: true, clouds: false, cloudCoverage: 0.25, shadows: false, sunHour: 13.5 },
        activeTool: 'pan',
        lastAnalysis: null,
      },
      'zh',
    );
    expect(flatCodeZh).toContain('/NaturalEarthII/{z}/{x}/{y}.jpg');
    expect(flatCodeZh).toContain("scheme: 'geographic'");
    expect(flatCodeZh).toContain('tmsFlipY: true');
    expect(flatCodeZh).not.toContain("type: 'cesium-terrain'");
    expect(flatCodeZh).not.toContain("type: 'raster-dem'");
  });
});
