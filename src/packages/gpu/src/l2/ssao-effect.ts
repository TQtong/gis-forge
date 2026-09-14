/** L2 SSAO: finite Reversed-Z geometry and an explicit view-space normal contract. */
import { createFullscreenEffect, validateEffectClips, validateEffectNumber, validateEffectTexture, invalidEffect } from './screen-space-effect.ts';
import type { ScreenSpaceEffectServices, ScreenSpaceDepthParameters, ScreenSpaceEffectLifecycle, PostEffectSubmission } from './screen-space-effect.ts';
import ssaoWgsl from '../wgsl/compositor/ssao.wgsl?raw';
import depthWgsl from '../wgsl/depth/linearize-depth.wgsl?raw';

/** Frame SSAO data; normal conversion into view space belongs to the scene producer. @stability experimental */
export interface SSAOUniforms extends ScreenSpaceDepthParameters {
  /** Finite reversed projection, column-major 16-element f32 matrix. */ proj: Float32Array;
  /** Matching inverse projection, including the same projection jitter. */ invProj: Float32Array;
  /** Physical dimensions, matching input/output attachments. */ screenSize: [number, number];
  /** Hemisphere sampling radius in view-space units. */ radius: number;
  /** Nonnegative view-space self-occlusion bias. */ bias: number;
  /** Nonnegative AO strength. */ intensity: number;
  /** 16 nonzero tangent-space hemisphere vectors, length <= 1; default is deterministic Halton. */ samples?: ReadonlyArray<readonly [number, number, number]>;
  /** 'unorm' decodes RGB*2-1; 'signed' reads signed view-space RGB. @default 'unorm' */ normalEncoding?: 'unorm' | 'signed';
}
/** Actual textures; every input is single-sampled, the output cannot alias any input. @stability experimental */
export interface SSAOExecuteInputs {
  /** Finite reversed depth32float from the frame. */ depthTexture: GPUTexture;
  /** View-space normals in the declared encoding, at output resolution. */ normalTexture: GPUTexture;
  /** Tiled signed tangent directions in linear RGB; zero/parallel directions get a stable basis. */ noiseTexture: GPUTexture;
  /** AO factor target, with 0=occluded and 1=unoccluded. */ outputTexture: GPUTexture;
}
/** Prepared SSAO consumer with a snapshot per encoding. @stability experimental */
export interface SSAOEffect extends ScreenSpaceEffectLifecycle {
  /** Validate and publish a CPU snapshot atomically. @param uniforms - Actual frame data. */ updateUniforms(uniforms: SSAOUniforms): void;
  /** Encode AO into a caller target. @param encoder - Caller encoder. @param inputs - Actual attachments. @returns Submission lease. */
  execute(encoder: GPUCommandEncoder, inputs: SSAOExecuteInputs): PostEffectSubmission;
}
/** @param index - Positive index. @param base - Radical inverse base. @returns Halton coordinate. @example halton(1,2); */
function halton(index: number, base: number): number {
  let factor = 1, result = 0;
  while (index > 0) { factor /= base; result += factor * (index % base); index = Math.floor(index / base); }
  return result;
}
/** @param out - Kernel storage allocated once by the effect. @example writeDefaultKernel(kernel); */
function writeDefaultKernel(out: Float32Array): void {
  for (let i = 0; i < 16; i++) {
    const z = 1 - halton(i + 1, 2), angle = 2 * Math.PI * halton(i + 1, 3), radial = Math.sqrt(1 - z * z);
    const scale = .1 + .9 * (i / 16) ** 2;
    out[i * 4] = radial * Math.cos(angle) * scale; out[i * 4 + 1] = radial * Math.sin(angle) * scale;
    out[i * 4 + 2] = z * scale; out[i * 4 + 3] = 0;
  }
}
/** @param u - Matrices and producer clips to validate together. @example validateProjection(uniforms); */
function validateProjection(u: SSAOUniforms): void {
  if (!(u.proj instanceof Float32Array) || !(u.invProj instanceof Float32Array) || u.proj.length !== 16 || u.invProj.length !== 16 ||
      !u.proj.every(Number.isFinite) || !u.invProj.every(Number.isFinite)) invalidEffect('SSAO requires finite f32 projection/inverse matrices.');
  const p = u.proj, inv = u.invProj, perspective = u.depthProjection === 'perspective';
  if (p[2] !== 0 || p[6] !== 0 || p[3] !== 0 || p[7] !== 0 || p[10] <= 0 ||
      p[11] !== (perspective ? -1 : 0) || p[15] !== (perspective ? 0 : 1)) invalidEffect('SSAO requires a finite reversed perspective/orthographic projection.');
  for (let endpoint = 0; endpoint < 2; endpoint++) {
    const distance = endpoint === 0 ? u.nearPlane : u.farPlane;
    const actual = (-distance * p[10] + p[14]) / (-distance * p[11] + p[15]);
    if (Math.abs(actual - (distance === u.nearPlane ? 1 : 0)) > 0.00002) invalidEffect('SSAO projection does not match frame clip distances.');
  }
  // A scaled roundoff bound rejects an unrelated inverse while allowing large finite clip ratios.
  for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) {
    let sum = 0, magnitude = 0;
    for (let k = 0; k < 4; k++) { const term = p[k * 4 + row] * inv[column * 4 + k]; sum += term; magnitude += Math.abs(term); }
    if (Math.abs(sum - (column === row ? 1 : 0)) > 0.00002 * Math.max(1, magnitude)) invalidEffect('SSAO inverse projection does not match its projection.');
  }
}
/**
 * Create the existing 16-sample AO consumer on managed WebGPU resources.
 * @param device - Shared device.
 * @param services - Optional shared L1/L2 services.
 * @returns AO effect; await warmup before encoding.
 * @example const ssao = createSSAOEffect(device, services); await ssao.warmup('r32float');
 * @stability experimental
 */
export function createSSAOEffect(device: GPUDevice, services?: ScreenSpaceEffectServices): SSAOEffect {
  const host = createFullscreenEffect(device, services, { label: 'gis-forge-ssao', source: depthWgsl + '\n' + ssaoWgsl,
    uniformSize: 416, uniformBinding: 3, outputFormats: ['r8unorm','r16float','r32float','rgba8unorm','rgba16float','rgba32float'], layout: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }] });
  const data = new Float32Array(104), kernel = new Float32Array(64); writeDefaultKernel(kernel); let initialized = false;
  return {
    warmup: host.warmup, destroy: host.destroy,
    get pendingSubmissionCount() { return host.pendingSubmissionCount; },
    /** @see SSAOEffect.updateUniforms */
    updateUniforms(u) {
      host.assertAlive(); validateEffectClips(u); validateProjection(u);
      if (!Array.isArray(u.screenSize) || u.screenSize.length !== 2 || !u.screenSize.every(value => Number.isInteger(value) && value > 0 && value <= device.limits.maxTextureDimension2D)) invalidEffect('SSAO screen dimensions must be positive physical pixels.');
      validateEffectNumber(u.radius, 'radius', 0); validateEffectNumber(u.bias, 'bias', 0); validateEffectNumber(u.intensity, 'intensity', 0);
      if (u.normalEncoding !== undefined && u.normalEncoding !== 'unorm' && u.normalEncoding !== 'signed') invalidEffect('Unknown SSAO normal encoding.');
      if (u.samples !== undefined) {
        if (!Array.isArray(u.samples) || u.samples.length !== 16) invalidEffect('SSAO requires exactly 16 hemisphere samples.');
        for (const sample of u.samples) {
          if (!Array.isArray(sample) || sample.length !== 3 || !sample.every(Number.isFinite) || sample[2] < 0 ||
              Math.hypot(...sample) > 1.000001 || Math.hypot(...sample) <= 0) invalidEffect('Invalid tangent-space hemisphere sample.');
        }
      }
      // No write precedes validation; a bad frame retains the entire last valid camera/kernel snapshot.
      data.set(u.proj, 0); data.set(u.invProj, 16); data.set(kernel, 32);
      if (u.samples) for (let i = 0; i < 16; i++) data.set(u.samples[i], 32 + i * 4);
      data[96] = u.screenSize[0]; data[97] = u.screenSize[1]; data[98] = 0; data[99] = 0;
      data[100] = u.radius; data[101] = u.bias; data[102] = u.intensity; data[103] = u.normalEncoding === 'signed' ? 1 : 0;
      initialized = true;
    },
    /** @see SSAOEffect.execute */
    execute(encoder, inputs) {
      host.assertAlive(); if (!initialized || !inputs?.outputTexture) invalidEffect('SSAO requires accepted frame uniforms and actual textures.');
      const output = inputs.outputTexture, noise = inputs.noiseTexture;
      if (output.width !== data[96] || output.height !== data[97]) invalidEffect('SSAO frame dimensions differ from attachments.');
      validateEffectTexture(inputs.depthTexture, output, true); validateEffectTexture(inputs.normalTexture, output);
      if (inputs.normalTexture.format.endsWith('-srgb')) invalidEffect('SSAO normals must use a linear data format.');
      if (!noise || noise === output || noise.dimension !== '2d' || noise.depthOrArrayLayers !== 1 || noise.sampleCount !== 1 ||
          !(noise.usage & GPUTextureUsage.TEXTURE_BINDING) || !['rgba8unorm','rgba16float','rgba32float'].includes(noise.format)) invalidEffect('SSAO noise must be a linear 2D data texture.');
      return host.encode(encoder, [{ binding: 0, resource: host.view(inputs.depthTexture) },
        { binding: 1, resource: host.view(inputs.normalTexture) }, { binding: 2, resource: host.view(noise) }], output, data);
    },
  };
}
