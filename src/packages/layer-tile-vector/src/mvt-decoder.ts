// The worker and the layer share the L0 decoder without importing an L4 package into L3.
export { decodeMVT } from '../../core/src/algorithm/mvt-decoder.ts';
export type { MVTTile, MVTLayer, MVTFeature, MVTGeometryType } from '../../core/src/algorithm/mvt-decoder.ts';
