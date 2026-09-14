/** Shared L2 execution support for depth-consuming fullscreen effects. */
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { assertClipDistances, isSceneDepthFormat } from '../../../core/src/math/depth.ts';
import { createBufferPool, type BufferPool, type BufferHandle } from '../l1/buffer-pool.ts';
import { createTextureManager, type TextureManager } from '../l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../l1/memory-tracker.ts';
import { createGPUUploader, type GPUUploader } from '../l1/uploader.ts';
import { createShaderAssembler, type ShaderAssembler } from './shader-assembler.ts';
import { createUniformLayoutBuilder } from './uniform-layout.ts';

/** Shared services; a factory without services owns private L1 managers. @stability experimental */
export interface ScreenSpaceEffectServices {
  /** Managed uniform allocations. */
  bufferPool: BufferPool;
  /** Managed texture service used by the uploader. */
  textureManager: TextureManager;
  /** Managed uniform uploads. */
  uploader: GPUUploader;
  /** Fullscreen shader assembly. */
  shaderAssembler: ShaderAssembler;
}
/** Producer metadata of a finite Reversed-Z depth attachment. @stability experimental */
export interface ScreenSpaceDepthParameters {
  /** Actual finite positive near distance. */
  nearPlane: number;
  /** Actual finite far distance greater than near. */
  farPlane: number;
  /** Projection which wrote depth; no ordinary or logarithmic option exists. */
  depthProjection: 'perspective' | 'orthographic';
}
/** One encoding's resource ownership, handed to the actual queue submitter. @stability experimental */
export interface PostEffectSubmission {
  /** Call after queue.submit; resolves when this encoding's uniforms can be reused. @returns Stable completion promise. */
  submitted(): Promise<void>;
  /** Release an encoding that will never be submitted; repeat calls are harmless. */
  discard(): void;
}
/** Lifecycle shared by SSAO/EDL; preparation is outside the frame loop. @stability experimental */
export interface ScreenSpaceEffectLifecycle {
  /** Asynchronously precompile an output format; repeated preparation shares work. @param format - Actual target format. @returns Completion. */
  warmup(format: GPUTextureFormat): Promise<void>;
  /** Encoded operations still holding a uniform snapshot. */
  readonly pendingSubmissionCount: number;
  /** Idempotently release owned resources, including abandoned encodings. */
  destroy(): void;
}
/** Internal host: factories validate all data before encoding or publishing updates. */
export interface FullscreenEffectHost extends ScreenSpaceEffectLifecycle {
  /** Reject use after destruction. */
  assertAlive(): void;
  /** Retrieve an immutable texture's cached default view. */
  view(texture: GPUTexture): GPUTextureView;
  /** Encode one immutable uniform snapshot and return its submission lease. */
  encode(encoder: GPUCommandEncoder, entries: GPUBindGroupEntry[], output: GPUTexture, data: Float32Array): PostEffectSubmission;
}
/** Normal f32 minimum; GPU subnormal flushing must not erase positive clip inputs. */
export const MIN_EFFECT_NORMAL = 2 ** -126;

/** @param message - Invalid effect input. @param context - Diagnostic fields. @returns Never. @example invalidEffect('Missing depth'); */
export function invalidEffect(message: string, context: Record<string, unknown> = {}): never {
  throw new GeoForgeError(GeoForgeErrorCode.INVALID_POST_EFFECT, message, context);
}
/** @param depth - Producer metadata. @example validateEffectClips({nearPlane:1,farPlane:100,depthProjection:'perspective'}); */
export function validateEffectClips(depth: ScreenSpaceDepthParameters): void {
  if (!depth || (depth.depthProjection !== 'perspective' && depth.depthProjection !== 'orthographic')) invalidEffect('Explicit finite depth projection is required.');
  assertClipDistances(depth.nearPlane, depth.farPlane);
  if (Math.fround(depth.nearPlane) < MIN_EFFECT_NORMAL || !Number.isFinite(Math.fround(depth.farPlane)) ||
      Math.fround(depth.farPlane) - Math.fround(depth.nearPlane) < MIN_EFFECT_NORMAL) invalidEffect('Clip interval must remain positive and finite in GPU f32.');
}
/** @param value - Uniform scalar. @param name - Field name. @param min - Inclusive minimum. @param max - Inclusive maximum. @example validateEffectNumber(1,'radius',0); */
export function validateEffectNumber(value: number, name: string, min: number, max = Infinity): void {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value < min || value > max) invalidEffect('Invalid finite effect uniform.', { name, value, min, max });
}
/** @param texture - Actual attachment, not an opaque view. @param output - Output extent to match. @param depth - Whether a floating depth aspect is required. @example validateEffectTexture(depthTexture, output, true); */
export function validateEffectTexture(texture: GPUTexture, output: GPUTexture, depth = false): void {
  if (!texture || texture === output || texture.dimension !== '2d' || texture.depthOrArrayLayers !== 1 || texture.sampleCount !== 1 ||
      texture.width !== output.width || texture.height !== output.height || !(texture.usage & GPUTextureUsage.TEXTURE_BINDING) ||
      (depth ? !isSceneDepthFormat(texture.format) : !['rgba8unorm','rgba8unorm-srgb','bgra8unorm','bgra8unorm-srgb','rgba16float','rgba32float'].includes(texture.format))) {
    invalidEffect('Effect input must be a distinct, compatible, sampleable single-sample 2D texture at the output extent.', { format: texture?.format, depth });
  }
}

/**
 * Create an assembled fullscreen host with managed, per-encoding uniforms and explicit queue retirement.
 * @param device - Shared device, never destroyed by the host.
 * @param services - Optional complete shared L1/L2 services.
 * @param config - Shader and binding ABI.
 * @returns Host; await warmup before any encode.
 * @example createFullscreenEffect(device, services, { label: 'edl', source, layout, uniformBinding: 2, uniformSize: 32, outputFormats: ['rgba16float'] });
 */
export function createFullscreenEffect(device: GPUDevice, services: ScreenSpaceEffectServices | undefined, config: {
  /** Debug label. */ label: string;
  /** Fragment source, including helpers and fs_main. */ source: string;
  /** Bind group entries excluding the uniform binding. */ layout: GPUBindGroupLayoutEntry[];
  /** Uniform binding index. */ uniformBinding: number;
  /** Packed data size. */ uniformSize: number;
  /** Supported output formats. */ outputFormats: readonly GPUTextureFormat[];
}): FullscreenEffectHost {
  if (!device) invalidEffect('Fullscreen effect requires a GPU device.');
  if (services && (!services.bufferPool || !services.textureManager || !services.uploader || !services.shaderAssembler)) {
    invalidEffect('Shared fullscreen services must include all L1 managers, uploader and ShaderAssembler.');
  }
  const tracker = services ? undefined : createGPUMemoryTracker();
  const pool = services?.bufferPool ?? createBufferPool(device, tracker!);
  const textures = services?.textureManager ?? createTextureManager(device, tracker!);
  const uploader = services?.uploader ?? createGPUUploader(device, pool, textures);
  const assembler = services?.shaderAssembler ?? createShaderAssembler(createUniformLayoutBuilder());
  const module = device.createShaderModule({ label: config.label, code: assembler.assembleFullscreen(config.source) });
  const groupLayout = device.createBindGroupLayout({ label: config.label, entries: [...config.layout,
    { binding: config.uniformBinding, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: config.uniformSize } }] });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [groupLayout] });
  const ready = new Map<GPUTextureFormat, GPURenderPipeline>(), preparing = new Map<GPUTextureFormat, Promise<void>>();
  const idle: BufferHandle[] = [], pending = new Set<BufferHandle>(), views = new WeakMap<GPUTexture, GPUTextureView>();
  let destroyed = false;
  /** @returns Nothing if alive. @example assertAlive(); */
  function assertAlive(): void {
    if (destroyed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Fullscreen effect was destroyed.', { effect: config.label });
  }
  /** @param buffer - Encoding snapshot to retire exactly once. @example retire(handle); */
  function retire(buffer: BufferHandle): void {
    if (!pending.delete(buffer)) return;
    if (!destroyed && idle.length < 2) idle.push(buffer); else pool.destroy(buffer);
  }
  const host: FullscreenEffectHost = {
    assertAlive,
    /** @see FullscreenEffectHost.view */
    view(texture) {
      assertAlive(); let view = views.get(texture);
      if (!view) {
        // A combined attachment's default view includes stencil and cannot bind as texture_depth_2d.
        view = texture.createView(isSceneDepthFormat(texture.format) ? { aspect: 'depth-only' } : {});
        views.set(texture, view);
      } return view;
    },
    /** @see ScreenSpaceEffectLifecycle.pendingSubmissionCount */
    get pendingSubmissionCount() { return pending.size; },
    /** @see ScreenSpaceEffectLifecycle.warmup */
    warmup(format) {
      assertAlive();
      if (!config.outputFormats.includes(format)) invalidEffect('Unsupported effect target format.', { format });
      if (preparing.has(format)) return preparing.get(format)!;
      const preparation = device.createRenderPipelineAsync({ label: config.label, layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs_main' }, fragment: { module, entryPoint: 'fs_main', targets: [{ format }] } })
        .then(pipeline => { assertAlive(); ready.set(format, pipeline); })
        .catch(cause => {
          preparing.delete(format);
          if (cause instanceof GeoForgeError) throw cause;
          throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Effect pipeline preparation failed.', { effect: config.label, format }, cause instanceof Error ? cause : undefined);
        });
      preparing.set(format, preparation); return preparation;
    },
    /** @see FullscreenEffectHost.encode */
    encode(encoder, entries, output, data) {
      assertAlive();
      if (!output || output.dimension !== '2d' || output.depthOrArrayLayers !== 1 || output.sampleCount !== 1 ||
          !(output.usage & GPUTextureUsage.RENDER_ATTACHMENT) || data.byteLength !== config.uniformSize) invalidEffect('Invalid fullscreen target or uniform snapshot.');
      const pipeline = ready.get(output.format);
      if (!pipeline) invalidEffect('Await effect.warmup(output.format) before encoding.', { format: output.format });
      // A unique buffer holds each encoding until the actual queue submission completes.
      const buffer = idle.pop() ?? pool.acquire(config.uniformSize, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, config.label);
      pending.add(buffer);
      try {
        uploader.writeUniform(buffer, data);
        const group = device.createBindGroup({ layout: groupLayout, entries: [...entries,
          { binding: config.uniformBinding, resource: { buffer: buffer.buffer, size: config.uniformSize } }] });
        const pass = encoder.beginRenderPass({ label: config.label, colorAttachments: [{ view: host.view(output), loadOp: 'clear', storeOp: 'store', clearValue: [0,0,0,0] }] });
        try { pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.draw(3); } finally { pass.end(); }
      } catch (error) { retire(buffer); throw error; }
      let state: 'encoded' | 'submitted' | 'discarded' = 'encoded', completion: Promise<void> | undefined;
      return {
        /** @see PostEffectSubmission.submitted */
        submitted() {
          if (completion) return completion;
          assertAlive(); if (state === 'discarded') invalidEffect('A discarded encoding cannot be submitted.');
          state = 'submitted';
          completion = device.queue.onSubmittedWorkDone().then(() => { retire(buffer); }, cause => {
            host.destroy(); throw new GeoForgeError(GeoForgeErrorCode.SUBMISSION_FAILED, 'Effect GPU submission failed.', { effect: config.label }, cause instanceof Error ? cause : undefined);
          });
          return completion;
        },
        /** @see PostEffectSubmission.discard */
        discard() {
          if (state === 'submitted') invalidEffect('Submitted work cannot be discarded.');
          state = 'discarded'; retire(buffer);
        },
      };
    },
    /** @see ScreenSpaceEffectLifecycle.destroy */
    destroy() {
      if (destroyed) return; destroyed = true;
      for (const buffer of pending) pool.destroy(buffer); pending.clear();
      for (const buffer of idle) pool.destroy(buffer); idle.length = 0;
      ready.clear(); preparing.clear();
      if (!services) { textures.destroyAll(); pool.destroyAll(); }
    },
  };
  return host;
}
