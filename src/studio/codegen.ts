/**
 * @file 实时 TypeScript 代码生成器。
 * 根据在线体验工作台的当前场景、视图维度、相机状态、图层配置、特效开关与空间分析结果，
 * 实时生成可直接复制运行的 GIS-Forge SDK 代码，真正实现“所调即所得”。
 */

import { DEFAULT_TERRAIN_URL, getStudioScene } from './scenes.ts';
import {
  AWS_TERRARIUM_DEM_URL,
  resolveImageryServiceUrl,
  type ImageryServicePreset,
  type TerrainServicePreset,
} from './service-terrain/catalog.ts';
import type {
  ActiveStyleState,
  AnalysisRunRecord,
  BasemapPresetId,
  CameraTelemetry,
  EnvironmentEffectsState,
  ManagedLayerItem,
  StudioLocale,
  StudioSceneId,
  StudioViewMode,
  WorkbenchToolId,
} from './types.ts';

/** 代码生成器输入快照。 */
export interface LiveCodegenState {
  /** 当前活跃场景 ID。 */
  readonly sceneId: StudioSceneId;
  /** 当前活跃视图模式。 */
  readonly mode: StudioViewMode;
  /** 当前相机状态。 */
  readonly camera: CameraTelemetry;
  /** 底图预设（在线卫星影像或离线自然地球）。 */
  readonly basemap: BasemapPresetId;
  /** 可选当前选中的具体栅格地图服务（提供后按实际协议与模板精确生成代码）。 */
  readonly imageryService?: ImageryServicePreset;
  /** 可选当前选中的三维地形数据源（支持 Quantized-Mesh / Raster DEM / 关闭地形）。 */
  readonly terrainService?: TerrainServicePreset;
  /** 受管图层列表。 */
  readonly layers: readonly ManagedLayerItem[];
  /** 当前样式调节状态。 */
  readonly style: ActiveStyleState;
  /** 当前三维环境特效状态。 */
  readonly effects: EnvironmentEffectsState;
  /** 当前激活交互工具。 */
  readonly activeTool: WorkbenchToolId;
  /** 最近一次运行的空间分析记录（可选）。 */
  readonly lastAnalysis: AnalysisRunRecord | null;
}

/**
 * 为指定空间分析任务生成对应的 `@gis-forge/analysis` 调用代码片段。
 *
 * @param record - 最近一次空间分析记录
 * @param center - 当前中心经纬度
 * @param locale - 代码注释语言
 * @returns 可直接运行的分析代码片段
 */
function buildAnalysisCodeBlock(
  record: AnalysisRunRecord,
  center: readonly [number, number],
  locale: StudioLocale,
): string {
  const isEn = locale === 'en';
  const lon = center[0].toFixed(4);
  const lat = center[1].toFixed(4);
  const p = Math.round(record.paramValue);

  switch (record.taskId) {
    case 'buffer':
      return `import { BufferOps } from '@gis-forge/analysis';

const ring = BufferOps.pointBuffer(
  { type: 'Feature', geometry: { type: 'Point', coordinates: [${lon}, ${lat}] }, properties: {} },
  ${p}, // ${isEn ? 'WGS84 Vincenty geodesic radius (m)' : 'WGS84 Vincenty 测地线半径（米）'}
  64,
);
if (ring) {
  map.addSource('analysis-buf', { type: 'geojson', data: { type: 'FeatureCollection', features: [ring] } });
  map.addLayer({ id: 'analysis-buf-fill', type: 'fill', source: 'analysis-buf', paint: { 'fill-color': '#38bdf8', 'fill-opacity': 0.32 } });
}`;
    case 'boolean':
      return `import { BooleanOps } from '@gis-forge/analysis';

const overlay = BooleanOps.martinezBoolean(parcelA, parcelB, ${['\'intersection\'', '\'union\'', '\'difference\'', '\'xor\''][p % 4]});
map.addSource('analysis-bool', { type: 'geojson', data: overlay });
map.addLayer({ id: 'analysis-bool-fill', type: 'fill', source: 'analysis-bool', paint: { 'fill-color': '#a855f7', 'fill-opacity': 0.42 } });`;
    case 'contour':
      return `import { RasterOps } from '@gis-forge/analysis';

const contours = RasterOps.contour(demGrid, ${p});
map.addSource('analysis-contour', { type: 'geojson', data: contours });
map.addLayer({ id: 'analysis-contour-line', type: 'line', source: 'analysis-contour', paint: { 'line-color': '#4ade80', 'line-width': 2 } });`;
    case 'voronoi':
      return `import { GridOps } from '@gis-forge/analysis';

const voronoi = GridOps.voronoi(seedPositions, viewBBox);
map.addSource('analysis-voronoi', { type: 'geojson', data: voronoi });
map.addLayer({ id: 'analysis-voronoi-fill', type: 'fill', source: 'analysis-voronoi', paint: { 'fill-color': '#06b6d4', 'fill-opacity': 0.3 } });`;
    case 'hexgrid':
      return `import { GridOps, AggregationOps } from '@gis-forge/analysis';

const hex = GridOps.hexGrid(viewBBox, ${(p / 111320).toFixed(4)});
const density = AggregationOps.count(hex, observationPoints);
map.addSource('analysis-hex', { type: 'geojson', data: density });
map.addLayer({ id: 'analysis-hex-fill', type: 'fill', source: 'analysis-hex', paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.36 } });`;
    case 'viewshed':
      return `import { RasterOps } from '@gis-forge/analysis';

const vis = RasterOps.viewshed(demGrid, {
  observerRow: 10,
  observerCol: 10,
  observerHeight: ${p}, // ${isEn ? 'Observer height above ground (m)' : '观察者架高（米）'}
  maxRadius: 10,
});`;
    case 'slope':
      return `import { RasterOps } from '@gis-forge/analysis';

const slopeDeg = RasterOps.slope(demGrid, 1.0); // ${isEn ? 'Horn 3×3 gradient kernel' : 'Horn 3×3 梯度核'}
// ${isEn ? `Filter steep risk cells with slope >= ${p}° and render as a WebGPU vector layer` : `筛选坡度 >= ${p}° 的陡坡风险单元并渲染为 WebGPU 矢量图层`}`;
    case 'jenks':
      return `import { ClassificationOps } from '@gis-forge/analysis';

const breaks = ClassificationOps.jenks(cellScores, ${p}); // ${isEn ? 'Fisher-Jenks dynamic programming natural breaks' : 'Fisher-Jenks 动态规划最优断裂'}`;
    case 'aggregate':
      return `import { GridOps, AggregationOps } from '@gis-forge/analysis';

const zones = GridOps.squareGrid(viewBBox, cellSpan);
const summary = AggregationOps.avg(AggregationOps.count(zones, points), points, 'value');`;
  }
}

/**
 * 根据当前工作台状态实时生成完整的 TypeScript SDK 代码字符串。
 *
 * @param state - 工作台当前场景、相机、图层、特效与分析快照
 * @param locale - 代码注释语言（默认 `'zh'`）
 * @returns 可直接复制粘贴的 TypeScript 代码
 * @example const code = generateLiveWorkbenchCode(state, 'en')
 * @stability internal
 */
export function generateLiveWorkbenchCode(
  state: LiveCodegenState,
  locale: StudioLocale = 'zh',
): string {
  const isEn = locale === 'en';
  const scene = getStudioScene(state.sceneId);
  const lon = state.camera.center[0].toFixed(4);
  const lat = state.camera.center[1].toFixed(4);
  const zoom = state.camera.zoom.toFixed(2);
  const pitch = Math.round(state.camera.pitch);
  const bearing = Math.round(state.camera.bearing);

  // Globe3D 物理地球场景使用 @gis-forge/preset-3d 入口
  if (scene.engine === 'globe-3d') {
    const hh = Math.floor(state.effects.sunHour).toString().padStart(2, '0');
    const mm = Math.round((state.effects.sunHour % 1) * 60).toString().padStart(2, '0');
    return `// ${isEn ? 'GIS-Forge Globe3D Live Sync Code (Native WebGPU · Finite Reversed-Z)' : 'GIS-Forge Globe3D 实时同步代码（纯 WebGPU · 有限 Reversed-Z）'}
import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: document.getElementById('map')!,
  center: [${lon}, ${lat}],
  altitude: 16_000_000,
  atmosphere: ${state.effects.atmosphere},
  skybox: true,
  imagery: {
    url: ${state.basemap === 'online' ? `'https://tile.openstreetmap.org/{z}/{x}/{y}.png'` : `'/NaturalEarthII/{z}/{x}/{y}.jpg'`},
    scheme: '${state.basemap === 'online' ? 'webmercator' : 'geographic'}',${state.basemap === 'online' ? '' : '\n    tmsFlipY: true,'}
    maximumLevel: ${state.basemap === 'online' ? 19 : 2},
  },
});
await globe.ready();

// ${isEn ? 'Physical atmosphere, volumetric clouds, and ephemeris solar lighting' : '物理大气、体积云与星历太阳光照配置'}
globe.setEffects({
  atmosphere: { enabled: ${state.effects.atmosphere} },
  clouds: { enabled: ${state.effects.clouds}, coverage: ${state.effects.cloudCoverage.toFixed(2)} },
  shadows: { enabled: ${state.effects.shadows} },
});
globe.setDateTime(new Date('2026-06-21T${hh}:${mm}:00+08:00'));

// ${isEn ? 'Unproject screen coordinates to WGS84 lon/lat (exact ray-ellipsoid intersection)' : '屏幕坐标反算 WGS84 经纬度（射线-椭球体精确求交）'}
const pos = globe.screenToCartographic(400, 300);
console.log('Picked geodetic:', pos);`;
  }

  // MapFull 统一 2D / 2.5D / 3D 场景
  const hiddenLayers = state.layers.filter((l) => !l.visible);
  const lines: string[] = [
    `// ${isEn ? 'GIS-Forge MapFull Live Sync Code (2D / 2.5D / 3D Single Surface · WebGPU)' : 'GIS-Forge MapFull 实时同步代码（2D / 2.5D / 3D 同画布 · WebGPU）'}`,
    `import { MapFull } from '@gis-forge/preset-full';`,
    ``,
    `const map = new MapFull({`,
    `  container: document.getElementById('map')!,`,
    `  mode: '${state.mode}',`,
    `  center: [${lon}, ${lat}],`,
    `  zoom: ${zoom},`,
    `  pitch: ${pitch},`,
    `  bearing: ${bearing},`,
    `});`,
    `await map.ready();`,
    ``,
  ];

  // 底图服务代码：优先依据精确的 ImageryServicePreset 输出协议、坐标方案与瓦片模板
  if (state.imageryService) {
    const svc = state.imageryService;
    const tileUrl = resolveImageryServiceUrl(svc, '/');
    const svcLabel = isEn ? svc.nameEn : svc.nameZh;
    lines.push(
      isEn
        ? `// Basemap imagery service (${svcLabel} · ${svc.protocol})`
        : `// 地图影像服务配置（${svcLabel} · ${svc.protocol}）`,
      `map.addSource('basemap', {`,
      `  type: 'raster',`,
      `  tiles: ['${tileUrl}'],`,
    );
    if (svc.scheme === 'geographic') {
      lines.push(`  scheme: 'geographic',`);
    }
    if (svc.tmsFlipY) {
      lines.push(`  tmsFlipY: true,`);
    }
    lines.push(
      `  maxzoom: ${svc.maxzoom},`,
      `});`,
      `map.addLayer({ id: 'basemap-layer', type: 'raster', source: 'basemap' });`,
    );
  } else {
    lines.push(
      isEn
        ? `// Basemap imagery (active: ${state.basemap === 'online' ? 'Online Satellite Imagery' : 'Offline Natural Earth Raster'})`
        : `// 底图影像配置（当前: ${state.basemap === 'online' ? '在线高清卫星影像' : '离线 Natural Earth 栅格'}）`,
      `map.addSource('basemap', {`,
      `  type: 'raster',`,
      `  tiles: [${state.basemap === 'online' ? `'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'` : `'/natural-earth-2k.png'`}],`,
      `});`,
      `map.addLayer({ id: 'basemap-layer', type: 'raster', source: 'basemap' });`,
    );
  }

  // 三维地形代码：支持 Quantized-Mesh 1.0、原生 Raster DEM（Terrarium/Mapbox）或关闭地形
  const terrainSvc = state.terrainService;
  const inferredDemLayer = state.layers.some((layer) => layer.kind === 'raster-dem');
  const inferredCesiumLayer = state.layers.some((layer) => layer.kind === 'cesium-terrain');

  if (terrainSvc ? terrainSvc.kind === 'cesium-terrain' : inferredCesiumLayer) {
    const terrainUrl = terrainSvc?.url || DEFAULT_TERRAIN_URL;
    const terrainMaxZoom = terrainSvc?.maxzoom ?? 14;
    lines.push(
      ``,
      `// ${isEn ? 'Live Quantized-Mesh 3D terrain (GPU vertex displacement + hillshade normals)' : '真实 Quantized-Mesh 地形（GPU 顶点位移 + 法线山影）'}`,
      `map.addSource('ugis-terrain', {`,
      `  type: 'cesium-terrain',`,
      `  url: '${terrainUrl}',`,
      `  maxzoom: ${terrainMaxZoom},`,
      `});`,
      `map.addLayer({`,
      `  id: 'terrain-3d',`,
      `  type: 'cesium-terrain',`,
      `  source: 'ugis-terrain',`,
      `  paint: { 'terrain-exaggeration': ${state.style.terrainExaggeration.toFixed(1)}, 'terrain-ambient': 0.3, 'terrain-light-direction': [-0.5, -0.7, 1] },`,
      `  layout: { 'terrain-max-screen-space-error': 4 },`,
      `});`,
      `map.setTerrainExaggeration(${state.style.terrainExaggeration.toFixed(1)});`,
    );
  } else if (terrainSvc ? terrainSvc.kind === 'raster-dem' : inferredDemLayer) {
    const demUrl = terrainSvc?.url || AWS_TERRARIUM_DEM_URL;
    const demEncoding = terrainSvc?.encoding ?? 'terrarium';
    const demMinZoom = terrainSvc?.minzoom ?? 0;
    const demMaxZoom = terrainSvc?.maxzoom ?? 15;
    lines.push(
      ``,
      `// ${isEn ? `Native Raster DEM 3D terrain (${demEncoding} RGB PNG · GPU vertex displacement)` : `原生 Raster DEM 三维地形（${demEncoding} RGB PNG · GPU 顶点位移）`}`,
      `map.addSource('raster-dem-terrain', {`,
      `  type: 'raster-dem',`,
      `  tiles: ['${demUrl}'],`,
      `  encoding: '${demEncoding}',`,
      `  minzoom: ${demMinZoom},`,
      `  maxzoom: ${demMaxZoom},`,
    );
    if (terrainSvc?.tmsFlipY) {
      lines.push(`  tmsFlipY: true,`);
    }
    lines.push(
      `});`,
      `map.addLayer({`,
      `  id: 'terrain-3d',`,
      `  type: 'raster-dem',`,
      `  source: 'raster-dem-terrain',`,
      `  paint: { 'terrain-exaggeration': ${state.style.terrainExaggeration.toFixed(1)}, 'terrain-ambient': 0.3 },`,
      `});`,
      `map.setTerrainExaggeration(${state.style.terrainExaggeration.toFixed(1)});`,
    );
  }

  const hasExtrusionLayer =
    scene.hasExtrusionBuildings ||
    state.layers.some((layer) => layer.kind === 'fill-extrusion');
  if (hasExtrusionLayer) {
    lines.push(
      ``,
      `// ${isEn ? '3D extruded buildings + async GPU Color-ID picking' : '三维拉伸建筑群 + GPU Color-ID 异步拾取'}`,
      `map.addLayer({`,
      `  id: 'buildings-extrusion',`,
      `  type: 'fill-extrusion',`,
      `  source: 'buildings-source',`,
      `  paint: {`,
      `    'fill-extrusion-color': '${state.style.primaryColor}',`,
      `    'fill-extrusion-height': ${Math.round(state.style.extrusionHeight)},`,
      `    'fill-extrusion-opacity': ${state.style.opacity.toFixed(2)},`,
      `  },`,
      `});`,
    );
  }

  if (hiddenLayers.length > 0) {
    lines.push(``, `// ${isEn ? 'Layer visibility sync' : '图层可见性同步'}`);
    hiddenLayers.slice(0, 4).forEach((l) => {
      lines.push(`map.setLayoutProperty('${l.id}', 'visibility', 'none');`);
    });
  }

  lines.push(
    ``,
    `// ${isEn ? 'Physical atmosphere and real-time shadows' : '物理大气与实时光照'}`,
    `map.setAtmosphereEnabled(${state.effects.atmosphere});`,
    `map.setShadowsEnabled(${state.effects.shadows});`,
  );

  if (state.activeTool === 'select-pick') {
    lines.push(
      ``,
      `// ${isEn ? 'Async GPU rendered feature query (never blocks the main thread)' : '异步 GPU 渲染要素查询（禁止阻塞主线程）'}`,
      `const hits = await map.queryRenderedFeatures([x, y], { radius: 8 });`,
      `console.log('Picked features:', hits);`,
    );
  } else if (state.activeTool === 'measure-distance' || state.activeTool === 'measure-area') {
    lines.push(
      ``,
      `// ${isEn ? 'WGS84 geodesic measurement (zero external dependencies)' : 'WGS84 测地线量测（零外部依赖）'}`,
      `import { ${state.activeTool === 'measure-distance' ? 'geodesicLength' : 'geodesicArea'} } from '@gis-forge/core/geo';`,
      `const value = ${state.activeTool === 'measure-distance' ? 'geodesicLength(coords)' : 'geodesicArea(ring)'};`,
    );
  }

  if (state.lastAnalysis) {
    lines.push(
      ``,
      isEn
        ? `// Latest spatial analysis (${state.lastAnalysis.durationMs} ms)`
        : `// 最近执行的空间分析（${state.lastAnalysis.durationMs} ms）`,
    );
    lines.push(buildAnalysisCodeBlock(state.lastAnalysis, state.camera.center, locale));
  }

  return lines.join('\n');
}
