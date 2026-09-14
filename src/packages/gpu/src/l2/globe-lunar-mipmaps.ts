/** One-time, linear-light filtering for the local lunar color map. */
import type { TextureHandle } from '../l1/texture-manager.ts';
import type { PipelineDescriptor } from './pipeline-cache.ts';
import { createGlobeFramePipelineDescriptor } from './globe-deferred-shaders.ts';

/** Complete pyramid for the validated 1024 × 512 asset. */
export const GLOBE_LUNAR_MIP_LEVELS = 11;

/** Describe the asynchronous, assembled mip pipeline. @returns Native descriptor. @stability internal @example cache.getOrCreateAsync(createGlobeLunarMipDescriptor()); */
export function createGlobeLunarMipDescriptor(): PipelineDescriptor {
  const base = createGlobeFramePipelineDescriptor('display', 'rgba8unorm-srgb');
  return { ...base, shaderVariant: { ...base.shaderVariant, style: 'globe-lunar-mip', features: [] },
    bindGroupLayouts: [{ entries: [] }, { entries: [] }, { entries: [] }, base.bindGroupLayouts![3]!] };
}

/**
 * Encode all lower levels without exposing partially filtered textures to the frame.
 * @param device Borrowed device generation.
 * @param pipeline Completed cached pipeline.
 * @param texture Validated 1024 × 512 sRGB texture with eleven levels.
 * @returns Commands for the resource owner to submit under its error scope.
 * @stability internal
 * @example device.queue.submit([encodeGlobeLunarMipmaps(device, pipeline, texture)]);
 */
export function encodeGlobeLunarMipmaps(device: GPUDevice, pipeline: GPURenderPipeline, texture: TextureHandle): GPUCommandBuffer {
  const encoder = device.createCommandEncoder({ label: 'Globe3D:moon-mipmaps' });
  for (let level = 1; level < GLOBE_LUNAR_MIP_LEVELS; level++) {
    const source = texture.texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 });
    const target = texture.texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [{ binding: 0, resource: source }] });
    // Non-overlapping mip subresources are valid read/write attachments in one pass.
    const pass = encoder.beginRenderPass({ label: `Globe3D:moon-mip-${level}`, colorAttachments: [
      { view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
    ] });
    pass.setPipeline(pipeline); pass.setBindGroup(3, group); pass.draw(3); pass.end();
  }
  return encoder.finish();
}
