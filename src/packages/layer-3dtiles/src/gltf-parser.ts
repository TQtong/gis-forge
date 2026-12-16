// Keep the original layer import path and use the same parser in the worker.
export { parseGLTF } from '../../core/src/algorithm/gltf-parser.ts';
export type { GLTFData, GLTFMesh, GLTFPrimitive, GLTFMaterial, GLTFTexture, GLTFImage, GLTFNode } from '../../core/src/algorithm/gltf-parser.ts';
