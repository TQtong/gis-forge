/** ShaderAssembler registration for the HDR CSM visibility/color combine. */
import type { ShaderAssembler } from './shader-types.ts';
import type { PipelineDescriptor } from './pipeline-cache.ts';
import vertex from '../wgsl/templates/globe-csm-combine.wgsl?raw';
import fragment from '../wgsl/templates/globe-csm-combine-fragment.wgsl?raw';
import projection from '../wgsl/projection/globe-csm-combine.wgsl?raw';
import geometry from '../wgsl/geometry/globe-csm-combine.wgsl?raw';
import style from '../wgsl/style/globe-csm-combine.wgsl?raw';

/** Register the complete fullscreen combine variant. @param assembler Shared assembler. @returns No value. @stability internal @example registerCSMCombineShaders(assembler); */
export function registerCSMCombineShaders(assembler: ShaderAssembler): void {
  assembler.registerRenderTemplate({ id: 'globe-csm-combine', vertexCode: vertex, fragmentCode: fragment });
  assembler.registerModule({ type: 'projection', id: 'globe-csm-combine', wgslCode: projection });
  assembler.registerModule({ type: 'geometry', id: 'globe-csm-combine', wgslCode: geometry });
  assembler.registerModule({ type: 'style', id: 'globe-csm-combine', wgslCode: style });
}

/** Describe the HDR combine pipeline with color and visibility textures at group 2. @param format Output HDR format. @returns Serializable descriptor. @stability internal @example createCSMCombinePipelineDescriptor('rgba16float'); */
export function createCSMCombinePipelineDescriptor(format: GPUTextureFormat): PipelineDescriptor {
  return { shaderVariant: { template: 'globe-csm-combine', projection: 'globe-csm-combine', geometry: 'globe-csm-combine', style: 'globe-csm-combine', features: [] },
    topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false, sampleCount: 1,
    colorFormat: format, depthFormat: null, vertexBuffers: [], bindGroupLayouts: [{ entries: [] }, { entries: [] }, { entries: [
      { binding: 0, visibility: 2, texture: { sampleType: 'unfilterable-float' } },
      { binding: 1, visibility: 2, texture: { sampleType: 'unfilterable-float' } },
    ] }],
  };
}
