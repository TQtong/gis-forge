/** L2 Eye-Dome Lighting on actual finite Reversed-Z attachments. */
import { createFullscreenEffect, validateEffectClips, validateEffectNumber, validateEffectTexture, invalidEffect } from './screen-space-effect.ts';
import type { ScreenSpaceEffectServices, ScreenSpaceDepthParameters, ScreenSpaceEffectLifecycle, PostEffectSubmission } from './screen-space-effect.ts';
import depthWgsl from '../wgsl/depth/linearize-depth.wgsl?raw';
import edlWgsl from '../wgsl/compositor/edl.wgsl?raw';

/** Frame-specific EDL settings; update atomically before execute. @stability experimental */
export interface EDLUniforms extends ScreenSpaceDepthParameters {
  /** Physical output dimensions, matching color and depth. */ screenSize: [number, number];
  /** Nonnegative response strength; legacy 300x scale is retained. */ strength: number;
  /** Ring radius in physical pixels, nonnegative. */ radius: number;
  /** Overall opacity in [0,1], applied to premultiplied RGBA. */ opacity: number;
}
/** Actual textures allow extent, usage and alias validation. @stability experimental */
export interface EDLExecuteInputs {
  /** Linear premultiplied scene color; sRGB texture formats decode on load. */ colorTexture: GPUTexture;
  /** Same-frame finite reversed depth32float, clear=0. */ depthTexture: GPUTexture;
  /** Distinct single-sample color target. */ outputTexture: GPUTexture;
}
/** EDL encoder; callers acknowledge queue submission or discard. @stability experimental */
export interface EDLEffect extends ScreenSpaceEffectLifecycle {
  /** Validate and save one CPU snapshot without mutating any encoded GPU work. @param uniforms - Actual frame data. */
  updateUniforms(uniforms: EDLUniforms): void;
  /** Encode using the latest accepted snapshot. @param encoder - Caller's encoder. @param inputs - Actual attachments. @returns Resource lease. */
  execute(encoder: GPUCommandEncoder, inputs: EDLExecuteInputs): PostEffectSubmission;
}
/**
 * Create the native EDL consumer; precompile the desired target format before rendering.
 * @param device - Shared WebGPU device.
 * @param services - Optional complete L1/L2 services.
 * @returns Validated EDL pass, owning only its resources.
 * @example const edl = createEDLEffect(device, services); await edl.warmup('rgba16float');
 * @stability experimental
 */
export function createEDLEffect(device: GPUDevice, services?: ScreenSpaceEffectServices): EDLEffect {
  const host = createFullscreenEffect(device, services, { label: 'gis-forge-edl', source: depthWgsl + '\n' + edlWgsl,
    uniformBinding: 2, uniformSize: 32, outputFormats: ['rgba8unorm','bgra8unorm','rgba8unorm-srgb','bgra8unorm-srgb','rgba16float','rgba32float'], layout: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } }] });
  const data = new Float32Array(8); let initialized = false;
  return {
    warmup: host.warmup, destroy: host.destroy,
    get pendingSubmissionCount() { return host.pendingSubmissionCount; },
    /** @see EDLEffect.updateUniforms */
    updateUniforms(u) {
      host.assertAlive(); validateEffectClips(u);
      if (!Array.isArray(u.screenSize) || u.screenSize.length !== 2 || !u.screenSize.every(value => Number.isInteger(value) && value > 0 && value <= device.limits.maxTextureDimension2D)) invalidEffect('EDL screen dimensions must be positive physical pixels.');
      validateEffectNumber(u.strength, 'strength', 0); validateEffectNumber(u.radius, 'radius', 0, device.limits.maxTextureDimension2D);
      validateEffectNumber(u.opacity, 'opacity', 0, 1);
      // Publish only after all fields validate. GPU memory is not written until execute snapshots this data.
      data[0] = u.screenSize[0]; data[1] = u.screenSize[1]; data[2] = u.strength; data[3] = u.radius;
      data[4] = u.opacity; data[5] = u.nearPlane; data[6] = u.farPlane; data[7] = u.depthProjection === 'orthographic' ? 1 : 0;
      initialized = true;
    },
    /** @see EDLEffect.execute */
    execute(encoder, inputs) {
      host.assertAlive();
      if (!initialized || !inputs?.outputTexture) invalidEffect('EDL requires accepted frame uniforms and actual textures.');
      const output = inputs.outputTexture;
      if (output.width !== data[0] || output.height !== data[1]) invalidEffect('EDL frame dimensions differ from its attachments.');
      validateEffectTexture(inputs.colorTexture, output); validateEffectTexture(inputs.depthTexture, output, true);
      return host.encode(encoder, [{ binding: 0, resource: host.view(inputs.colorTexture) },
        { binding: 1, resource: host.view(inputs.depthTexture) }], output, data);
    },
  };
}
