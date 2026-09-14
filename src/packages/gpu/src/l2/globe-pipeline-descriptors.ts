/** Native Globe pipeline ABI, shared by resource bindings, cached compilation and warmup. */
import { REVERSED_DEPTH_COMPARE, SCENE_DEPTH_FORMAT } from '../../../core/src/math/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import type { PipelineDescriptor } from './pipeline-cache.ts';
import type { PipelineBindingLayout, PipelineVertexLayout } from './pipeline-layouts.ts';
import { GLOBE_SURFACE_VARIANT } from './globe-surface-shaders.ts';
import { GLOBE_SKY_VARIANT, GLOBE_ATMOSPHERE_VARIANT } from './globe-environment-shaders.ts';

/** WebGPU stage flag values; descriptors can be constructed without GPU global objects. */
const VERTEX_STAGE = 1, FRAGMENT_STAGE = 2;
/** Three position, three normal and two UV floats match the existing RTC mesh ABI. */
const RTC_VERTEX_STRIDE = 8 * 4;

/**
 * Describe a production Globe pipeline without allocating GPU objects.
 * @param kind Surface raster, fullscreen sky or additive atmosphere shell.
 * @param format Color attachment format of the target surface.
 * @returns Serializable descriptor whose bindings also define the corresponding resource ABI.
 * @stability experimental
 * @example await cache.getOrCreateAsync(createGlobePipelineDescriptor('surface', format));
 */
export function createGlobePipelineDescriptor(kind: 'surface' | 'sky' | 'atmosphere', format: GPUTextureFormat): PipelineDescriptor {
  if (kind !== 'surface' && kind !== 'sky' && kind !== 'atmosphere') throw new GeoForgeError(
    GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Unknown Globe pipeline kind.', { kind });
  const uniform: PipelineBindingLayout = { entries: [{ binding: 0, visibility: VERTEX_STAGE | FRAGMENT_STAGE,
    buffer: { type: 'uniform' } }] };
  const rtc: PipelineVertexLayout = { arrayStride: RTC_VERTEX_STRIDE, stepMode: 'vertex', attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32x2' },
  ] };
  // Preserve group indices: camera=0, reserved layer=1, object=2, textures=3.
  const bindings: readonly PipelineBindingLayout[] = kind === 'surface' ? [uniform, { entries: [] }, uniform, { entries: [
    { binding: 0, visibility: FRAGMENT_STAGE, sampler: { type: 'filtering' } },
    { binding: 1, visibility: FRAGMENT_STAGE, texture: { sampleType: 'float', viewDimension: '2d' } },
  ] }] : [uniform];
  const blendState: GPUBlendState | undefined = kind === 'surface' ? {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  } : kind === 'atmosphere' ? {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  } : undefined;
  // Background passes retain scene depth; geometry alone writes finite reversed projected depth.
  return { shaderVariant: kind === 'surface' ? GLOBE_SURFACE_VARIANT : kind === 'sky' ? GLOBE_SKY_VARIANT : GLOBE_ATMOSPHERE_VARIANT,
    topology: 'triangle-list', cullMode: kind === 'sky' ? 'none' : 'back',
    depthCompare: kind === 'surface' ? REVERSED_DEPTH_COMPARE : 'always', depthWriteEnabled: kind === 'surface',
    colorFormat: format, depthFormat: SCENE_DEPTH_FORMAT, sampleCount: 1, blendState,
    vertexBuffers: kind === 'sky' ? [] : [rtc], bindGroupLayouts: bindings };
}
