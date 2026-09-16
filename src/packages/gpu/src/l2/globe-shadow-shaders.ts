/** ShaderAssembler registration and descriptor for the production CSM caster. */
import type { ShaderAssembler } from './shader-types.ts';
import type { PipelineDescriptor } from './pipeline-cache.ts';
import { REVERSED_DEPTH_COMPARE, SCENE_DEPTH_FORMAT } from '../../../core/src/math/depth.ts';
import vertex from '../wgsl/templates/globe-shadow-vertex.wgsl?raw';
import fragment from '../wgsl/templates/globe-shadow-fragment.wgsl?raw';
import projection from '../wgsl/projection/globe-shadow.wgsl?raw';
import geometry from '../wgsl/geometry/globe-shadow.wgsl?raw';
import style from '../wgsl/style/globe-shadow.wgsl?raw';

/** Register the complete modular depth-only caster variant. @param assembler Shared L2 assembler. @returns No value. @stability internal @example registerGlobeShadowShaders(assembler); */
export function registerGlobeShadowShaders(assembler: ShaderAssembler): void {
  assembler.registerRenderTemplate({ id: 'globe-shadow', vertexCode: vertex, fragmentCode: fragment });
  assembler.registerModule({ type: 'projection', id: 'globe-shadow', wgslCode: projection });
  assembler.registerModule({ type: 'geometry', id: 'globe-shadow', wgslCode: geometry });
  assembler.registerModule({ type: 'style', id: 'globe-shadow', wgslCode: style });
}

/** Build the reversed-depth, no-color CSM caster descriptor. @param format Legacy format retained for descriptor compatibility. @returns Serializable pipeline descriptor. @stability internal @example createGlobeShadowPipelineDescriptor('rgba16float'); */
export function createGlobeShadowPipelineDescriptor(format: GPUTextureFormat): PipelineDescriptor {
  return {
    shaderVariant: { template: 'globe-shadow', projection: 'globe-shadow', geometry: 'globe-shadow', style: 'globe-shadow', features: [] },
    topology: 'triangle-list', cullMode: 'back', depthCompare: REVERSED_DEPTH_COMPARE, depthWriteEnabled: true,
    sampleCount: 1, colorFormat: format, colorTargets: [], depthFormat: SCENE_DEPTH_FORMAT,
    vertexBuffers: [{ arrayStride: 32, stepMode: 'vertex', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
    bindGroupLayouts: [{ entries: [{ binding: 0, visibility: 1, buffer: { type: 'uniform' } }] }],
  };
}
