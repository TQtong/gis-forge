// ============================================================
// quantized-mesh-decoder.ts — Cesium quantized-mesh 二进制格式解码器
//
// 规范实现已下沉至 L0 `@gis-forge/core/algorithm/quantized-mesh`，
// 供主线程与 L3 WorkerPool 共用，此处保留兼容命名导出。
// ============================================================

export {
  decodeQuantizedMesh,
  buildQuantizedMeshSpatialIndex,
  decodeQuantizedMeshWithIndex,
  collectQuantizedMeshTransferables,
  octDecodeNormal,
  type QuantizedMeshHeader,
  type QuantizedMeshSpatialIndex,
  type QuantizedMeshRaw,
} from '../../core/src/algorithm/quantized-mesh.ts';
