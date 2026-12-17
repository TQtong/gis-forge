// ============================================================
// layer-cesium-terrain — 公共入口
// ============================================================

export {
  createCesiumTerrainLayer,
  getTerrainSurfaceIndexCount,
  computeTerrainVertexNormals,
  sampleDecodedTerrainElevation,
} from './CesiumTerrainLayer.ts';
export { CesiumTerrainProvider } from './cesium-terrain-provider.ts';
export { createTerrainElevationLayer, type TerrainElevationLayer } from './TerrainElevationLayer.ts';
export { decodeQuantizedMesh } from './quantized-mesh-decoder.ts';
export { computeGeographicCoveringTiles } from './geographic-tile-scheduler.ts';
export type {
  CesiumTerrainLayerOptions,
  CesiumTerrainMetadata,
  DecodedTerrainTile,
  DrapeTileCoverage,
} from './types.ts';
