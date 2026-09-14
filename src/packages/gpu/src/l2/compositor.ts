// L2 composes finite Reversed-Z outputs; L1 owns all buffers and scratch attachments.
import type { DepthManager } from './depth-manager.ts';
import type { BlendPresets } from './blend-presets.ts';
import { createShaderAssembler, type ShaderAssembler } from './shader-assembler.ts';
import { createUniformLayoutBuilder } from './uniform-layout.ts';
import { createBufferPool, type BufferPool, type BufferHandle } from '../l1/buffer-pool.ts';
import { createTextureManager, type TextureManager, type TextureHandle } from '../l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../l1/memory-tracker.ts';
import { createGPUUploader, type GPUUploader } from '../l1/uploader.ts';
import { assertClipDistances, isSceneDepthFormat } from '../../../core/src/math/depth.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import linearizeWgsl from '../wgsl/depth/linearize-depth.wgsl?raw';
import depthWgsl from '../wgsl/compositor/depth-unification.wgsl?raw';
import headerWgsl from '../wgsl/compositor/compose-header.wgsl?raw';
import accumulationWgsl from '../wgsl/compositor/oit-header.wgsl?raw';
import resolveWgsl from '../wgsl/compositor/oit-resolve.wgsl?raw';

/** OIT supports eight opaque plus eight transparent input passes. */
const MAX_INPUTS = 8;
/** Header vec4 plus eight pairs of vec4; allocation rounds up to 512 bytes. */
const UNIFORM_BYTES = 272;
/** Reusable uniform allocation size. */
const SLOT_BYTES = 512;
/** Positive near must survive WGSL f32 flush-to-zero. */
const MIN_NORMAL_F32 = 2 ** -126;
/** RGBA formats used by scene LDR/HDR targets; sRGB sampling performs hardware decoding. */
const COLOR_FORMATS = new Set<GPUTextureFormat>(['rgba8unorm', 'rgba8unorm-srgb',
  'bgra8unorm', 'bgra8unorm-srgb', 'rgba16float']);

/** All passes must express distance in the same camera view and world units. */
export interface CompositorInput {
  /** Single-sampled RGBA color. */
  readonly colorTexture: GPUTexture;
  /** Single-sampled floating depth, optionally combined with stencil; exactly zero for background. */
  readonly depthTexture: GPUTexture;
  /** Logical label, never used to guess a depth encoding. */
  readonly projection: string;
  /** Opaque selection/coincident overlays prefer larger priorities; transparent layers otherwise blend. */
  readonly priority: number;
  /** Configuration hint; composeWithOIT's explicit groups determine rendering. */
  readonly hasTransparentContent: boolean;
  /** Ordinary/logarithmic inputs are rejected, including from JavaScript. */
  readonly depthSpace: 'reversed-z';
  /** Defaults to perspective for existing callers. Orthographic inputs must declare it. */
  readonly depthProjection?: 'perspective' | 'orthographic';
  /** Actual near; supply with farPlane, otherwise use DepthManager's snapshot. */
  readonly nearPlane?: number;
  /** Actual finite far in the shared view units. */
  readonly farPlane?: number;
  /** Default premultiplied. Output is always premultiplied linear RGBA. */
  readonly alphaMode?: 'premultiplied' | 'straight';
}
/** Original three-argument factory remains available using private L1 services. */
export interface CompositorServices {
  /** L1 allocation owner. */
  readonly bufferPool: BufferPool;
  /** L1 attachment owner. */
  readonly textureManager: TextureManager;
  /** L1 upload service. */
  readonly uploader: GPUUploader;
  /** L2 modular fullscreen assembly. */
  readonly shaderAssembler: ShaderAssembler;
}
/** Encoded resources stay immutable until actual submission completion or explicit discard. */
export interface CompositorSubmission {
  /**
   * Call AFTER queue.submit; repeated calls return the same completion promise.
   * @returns Queue completion and resource recycling.
   * @stability experimental
   * @example queue.submit([encoder.finish()]); await work.submitted();
   */
  submitted(): Promise<void>;
  /**
   * Recycle an unsubmitted encoding whose command encoder/buffer will be discarded.
   * @returns Nothing. Calling after submitted() is an error.
   * @stability experimental
   * @example work.discard(); // Do not submit that encoder afterwards.
   */
  discard(): void;
}
/** Multi-pass compositor; callers retain encoder/queue ownership and acknowledge submission. */
export interface Compositor {
  /**
   * Select nearest geometry, or highest-priority background if all depths are clear.
   * @param encoder External unsubmitted encoder.
   * @param inputs One to eight opaque outputs.
   * @param outputTexture Compatible color target.
   * @returns Submission resource lease.
   * @stability experimental
   * @example const work = compositor.compose(encoder, inputs, output);
   */
  compose(encoder: GPUCommandEncoder, inputs: readonly CompositorInput[], outputTexture: GPUTexture): CompositorSubmission;
  /**
   * Weighted blended OIT with opaque occlusion; each group permits zero to eight inputs.
   * @param encoder External encoder; this method does not submit.
   * @param opaqueInputs Opaque outputs in a shared view space.
   * @param transparentInputs One depth-bearing surface per pass/pixel with RGBA coverage.
   * @param outputTexture Premultiplied color target.
   * @returns Lease for every encoded stage.
   * @stability experimental
   * @example const work = compositor.composeWithOIT(encoder, opaque, transparent, output);
   */
  composeWithOIT(encoder: GPUCommandEncoder, opaqueInputs: readonly CompositorInput[],
    transparentInputs: readonly CompositorInput[], outputTexture: GPUTexture): CompositorSubmission;
  /**
   * Validate metadata and update hints atomically without GPU allocation.
   * @param inputs Current descriptors across both groups (up to sixteen); empty means no work.
   * @returns Nothing.
   * @stability experimental
   * @example compositor.updateConfiguration(inputs);
   */
  updateConfiguration(inputs: readonly CompositorInput[]): void;
  /** True for no work or one opaque premultiplied input that can be reused directly. */
  readonly canSkipComposition: boolean;
  /** Actual algorithm; no unimplemented depth-peeling mode is advertised. */
  readonly oitMethod: 'weighted-blended' | 'none';
  /** Finite reverse-depth reconstruction source without entry points. */
  readonly depthUnificationShader: string;
  /** Encodings awaiting caller submission or queue completion. */
  readonly pendingSubmissionCount: number;
  /**
   * Release owned resources. Unsubmitted encoders must be discarded; repeated calls are safe.
   * @returns Nothing.
   * @stability experimental
   * @example compositor.destroy();
   */
  destroy(): void;
}
/** Uniform allocations are never shared by outstanding encodings. */
interface UniformSlot {
  /** Managed GPU allocation. */
  readonly handle: BufferHandle;
  /** Reusable vec4-packed CPU bytes. */
  readonly data: Float32Array;
}
/** Exclusively borrowed by one OIT encoding. */
interface Scratch {
  /** Physical width. */
  readonly width: number;
  /** Physical height. */
  readonly height: number;
  /** Color, metric, accumulation and revealage attachments. */
  readonly textures: readonly TextureHandle[];
}
/** Resources retained by a command encoding. */
interface Encoding {
  /** Unique uniform slots. */
  readonly slots: UniformSlot[];
  /** Optional OIT scratch. */
  scratch?: Scratch;
  /** True after cleanup, including owner destruction. */
  released: boolean;
}
/** Explicit layouts accept actual depth and non-filterable floating-point color. */
interface Pipeline {
  /** Native pipeline. */
  readonly pipeline: GPURenderPipeline;
  /** Its sole binding group layout. */
  readonly layout: GPUBindGroupLayout;
}
/** Throw before encoding invalid commands. @param message Invalid condition. @returns Never. @example invalid('Invalid depth.'); */
function invalid(message: string): never {
  throw new GeoForgeError(GeoForgeErrorCode.INVALID_COMPOSITOR_CONFIG, message);
}
/**
 * Generate an unrolled input variant without unused dummy textures.
 * @param count Actual input count.
 * @param metric Also output positive view distance and priority for OIT.
 * @returns Fragment source for ShaderAssembler.
 * @example opaqueShader(2, true);
 */
function opaqueShader(count: number, metric: boolean): string {
  let declarations = '', samples = '';
  for (let i = 0; i < count; i++) {
    declarations += `@group(0) @binding(${1 + 2 * i}) var color${i}: texture_2d<f32>;\n`;
    declarations += `@group(0) @binding(${2 + 2 * i}) var depth${i}: texture_depth_2d;\n`;
    samples += `{
      let p = compositor_params.layers[${i}];
      let d = textureLoad(depth${i}, pixel, 0);
      let c = comp_premultiply(textureLoad(color${i}, pixel, 0), p.flags.x);
      let z = comp_view_distance(d, p.clip);
      let geometry = geoforge_has_geometry_depth(d);
      if ((geometry && (!has_geometry || z < nearest || (z == nearest && p.clip.z > priority))) ||
          (!geometry && !has_geometry && (!has_background || p.clip.z > priority))) {
        result = c; priority = p.clip.z; nearest = select(0.0, z, geometry);
        has_geometry = geometry; has_background = true;
      }
    }\n`;
  }
  const output = metric ? 'struct OpaqueOutput { @location(0) color: vec4f, @location(1) metric: vec2f }' : '';
  return linearizeWgsl + depthWgsl + headerWgsl + declarations + output + `
@fragment fn fs_main(input: VertexOutput) -> ${metric ? 'OpaqueOutput' : '@location(0) vec4f'} {
  // Fragment position preserves the final row/column and addresses pixel centers exactly.
  let pixel = vec2i(input.position.xy);
  var result = vec4f(0.0); var nearest = 0.0; var priority = 0.0;
  var has_geometry = false; var has_background = false;
  ${samples}
  return ${metric ? 'OpaqueOutput(result, vec2f(nearest, priority))' : 'result'};
}`;
}
/**
 * Create the compositor; injected services and the GPU device remain caller-owned.
 * @param device Native WebGPU device.
 * @param depthManager Default clips for legacy descriptors.
 * @param blendPresets L2 blending policies.
 * @param services Optional shared L1/L2 services.
 * @returns Compositor with explicit encoding retirement.
 * @stability experimental
 * @example const c = createCompositor(device, depth, blends, services);
 */
export function createCompositor(device: GPUDevice, depthManager: DepthManager,
  blendPresets: BlendPresets, services?: CompositorServices): Compositor {
  if (!device || !depthManager || !blendPresets) invalid('Compositor requires device, depth and blend services.');
  if (depthManager.config.useReversedZ !== true) invalid('Compositor requires finite Reversed-Z.');
  if (services && (!services.bufferPool || !services.textureManager || !services.uploader || !services.shaderAssembler)) invalid('Supply a complete compositor service set.');
  const owned = !services;
  const tracker = owned ? createGPUMemoryTracker() : undefined;
  const pool = services?.bufferPool ?? createBufferPool(device, tracker!);
  const textures = services?.textureManager ?? createTextureManager(device, tracker!);
  const uploader = services?.uploader ?? createGPUUploader(device, pool, textures);
  const assembler = services?.shaderAssembler ?? createShaderAssembler(createUniformLayoutBuilder());
  const pipelines = new Map<string, Pipeline>(), slots = new Set<UniformSlot>();
  const freeSlots: UniformSlot[] = [], scratches = new Set<Scratch>(), freeScratch: Scratch[] = [];
  const encodings = new Set<Encoding>();
  let destroyed = false, skip = true, oit = false, latestWidth = 0, latestHeight = 0;

  /** Check owner state. @returns Nothing. @example alive(); */
  function alive(): void {
    if (destroyed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Compositor is destroyed.');
  }
  /**
   * Validate projection metadata and representable clips before mutating state.
   * @param input One pass.
   * @returns Nothing.
   * @example validateMetadata(input);
   */
  function validateMetadata(input: CompositorInput): void {
    if (!input || input.depthSpace !== 'reversed-z') invalid('Every compositor input must use reversed-z.');
    if (input.depthProjection !== undefined && input.depthProjection !== 'perspective' && input.depthProjection !== 'orthographic') invalid('Unknown depth projection.');
    if (input.alphaMode !== undefined && input.alphaMode !== 'straight' && input.alphaMode !== 'premultiplied') invalid('Unknown alpha representation.');
    if (typeof input.projection !== 'string' || !input.projection || typeof input.hasTransparentContent !== 'boolean') invalid('Invalid pass metadata.');
    if (!Number.isFinite(input.priority) || !Number.isFinite(Math.fround(input.priority))) invalid('Priority must be a finite f32.');
    if ((input.nearPlane === undefined) !== (input.farPlane === undefined)) invalid('Supply both nearPlane and farPlane.');
    const n = input.nearPlane ?? depthManager.config.nearPlane, f = input.farPlane ?? depthManager.config.farPlane;
    assertClipDistances(n, f);
    if (Math.fround(n) < MIN_NORMAL_F32 || !Number.isFinite(Math.fround(f)) || Math.fround(n) >= Math.fround(f)) invalid('Clip distances must remain finite and distinct in WGSL.');
  }
  /**
   * Check input metadata and optional texture compatibility before allocation.
   * @param inputs At most eight passes.
   * @param output Optional target for extent and alias checks.
   * @returns Nothing.
   * @example validateInputs(inputs, output);
   */
  function validateInputs(inputs: readonly CompositorInput[], output?: GPUTexture): void {
    if (!Array.isArray(inputs) || inputs.length > MAX_INPUTS) invalid('Each input group allows at most eight passes.');
    for (const input of inputs) {
      validateMetadata(input);
      if (!output) continue;
      for (const texture of [input.colorTexture, input.depthTexture]) {
        if (!texture || texture.dimension !== '2d' || texture.depthOrArrayLayers !== 1 || texture.sampleCount !== 1 ||
            texture.width !== output.width || texture.height !== output.height || !(texture.usage & GPUTextureUsage.TEXTURE_BINDING)) invalid('Inputs must be sampled 2D textures matching the single-sampled output.');
        if (texture === output) invalid('Cannot read and write the same texture.');
      }
      if (!isSceneDepthFormat(input.depthTexture.format)) invalid('Compositor requires a 32-bit floating depth aspect.');
      if (!COLOR_FORMATS.has(input.colorTexture.format)) invalid('Unsupported color input format.');
    }
  }
  /**
   * Check target before external encoder mutation.
   * @param encoder Unsubmitted encoder.
   * @param output Color attachment.
   * @returns Nothing.
   * @example validateOutput(encoder, output);
   */
  function validateOutput(encoder: GPUCommandEncoder, output: GPUTexture): void {
    alive();
    if (!encoder || !output || output.dimension !== '2d' || output.sampleCount !== 1 || output.depthOrArrayLayers !== 1 ||
        output.width < 1 || output.height < 1 || !(output.usage & GPUTextureUsage.RENDER_ATTACHMENT) || !COLOR_FORMATS.has(output.format)) invalid('Expected encoder and single-sampled renderable RGBA output.');
  }
  /**
   * Cache modular shaders with explicit depth/non-filterable color bindings.
   * @param kind Stage type.
   * @param count Opaque input count.
   * @param format Final target format.
   * @returns Native pipeline and layout.
   * @example getPipeline('opaque', 2, 'rgba16float');
   */
  function getPipeline(kind: 'opaque' | 'metric' | 'accumulate' | 'resolve', count: number, format: GPUTextureFormat): Pipeline {
    const key = `${kind}:${count}:${format}`, cached = pipelines.get(key); if (cached) return cached;
    const entries: GPUBindGroupLayoutEntry[] = [];
    if (kind !== 'resolve') entries.push({ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: UNIFORM_BYTES } });
    const addTexture = (binding: number, depth = false): void => {
      entries.push({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: depth ? 'depth' : 'unfilterable-float', viewDimension: '2d' } });
    };
    let code: string, targets: GPUColorTargetState[];
    if (kind === 'resolve') {
      addTexture(0); addTexture(1); addTexture(2);
      code = resolveWgsl; targets = [{ format, blend: blendPresets.opaque }];
    } else if (kind === 'accumulate') {
      addTexture(1); addTexture(2, true); addTexture(3);
      code = linearizeWgsl + depthWgsl + headerWgsl + accumulationWgsl;
      targets = [{ format: 'rgba16float', blend: blendPresets.additive },
        { format: 'r16float', blend: { color: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } } }];
    } else {
      if (2 * count > device.limits.maxSampledTexturesPerShaderStage) invalid('Device texture limit cannot hold this opaque group.');
      for (let i = 0; i < count; i++) { addTexture(1 + 2 * i); addTexture(2 + 2 * i, true); }
      code = opaqueShader(count, kind === 'metric');
      targets = kind === 'metric' ? [{ format: 'rgba16float' }, { format: 'rg32float' }] : [{ format, blend: blendPresets.opaque }];
    }
    const layout = device.createBindGroupLayout({ label: `compositor-${key}`, entries });
    const module = device.createShaderModule({ label: `compositor-${key}`, code: assembler.assembleFullscreen(code) });
    const pipeline = device.createRenderPipeline({ label: `compositor-${key}`, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs_main' }, fragment: { module, entryPoint: 'fs_main', targets }, primitive: { topology: 'triangle-list' } });
    const result = { pipeline, layout }; pipelines.set(key, result); return result;
  }
  /**
   * Snapshot metadata into a slot unique to outstanding encodings.
   * @param encoding Owning lease.
   * @param inputs Descriptors, copied now rather than after async completion.
   * @returns Uploaded slot.
   * @example uniform(encoding, inputs);
   */
  function uniform(encoding: Encoding, inputs: readonly CompositorInput[]): UniformSlot {
    let slot = freeSlots.pop();
    if (!slot) {
      slot = { handle: pool.acquire(SLOT_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'compositor-uniform'), data: new Float32Array(UNIFORM_BYTES / 4) };
      slots.add(slot);
    }
    encoding.slots.push(slot); slot.data.fill(0); slot.data[0] = inputs.length;
    // Shared far controls OIT weighting only, never per-input reconstruction.
    slot.data[1] = depthManager.config.farPlane;
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i], offset = 4 + i * 8;
      slot.data[offset] = input.nearPlane ?? depthManager.config.nearPlane;
      slot.data[offset + 1] = input.farPlane ?? depthManager.config.farPlane;
      slot.data[offset + 2] = input.priority;
      slot.data[offset + 3] = input.depthProjection === 'orthographic' ? 1 : 0;
      slot.data[offset + 4] = input.alphaMode === 'straight' ? 1 : 0;
    }
    uploader.writeUniform(slot.handle, slot.data); return slot;
  }
  /** Release through L1. @param scratch Owned bundle. @returns Nothing. @example releaseScratch(s); */
  function releaseScratch(scratch: Scratch): void {
    if (!scratches.delete(scratch)) return;
    for (const texture of scratch.textures) textures.release(texture);
  }
  /**
   * Acquire scratch without changing attachments held by unsubmitted encoders.
   * @param width Physical width.
   * @param height Physical height.
   * @returns Exclusive bundle with allocation rollback.
   * @example scratchFor(1280, 720);
   */
  function scratchFor(width: number, height: number): Scratch {
    latestWidth = width; latestHeight = height;
    for (let i = freeScratch.length - 1; i >= 0; i--) {
      if (freeScratch[i].width !== width || freeScratch[i].height !== height) releaseScratch(freeScratch.splice(i, 1)[0]);
    }
    const cached = freeScratch.pop(); if (cached) return cached;
    const attachments: TextureHandle[] = [];
    try {
      for (const format of ['rgba16float', 'rg32float', 'rgba16float', 'r16float'] as const) {
        attachments.push(textures.create({ label: 'compositor-scratch-' + format, size: [width, height], format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }));
      }
    } catch (error) { for (const texture of attachments) textures.release(texture); throw error; }
    const result = { width, height, textures: attachments }; scratches.add(result); return result;
  }
  /**
   * Recycle after queue completion, explicit discard or terminal teardown.
   * @param encoding Resources to retire once.
   * @returns Nothing.
   * @example recycle(encoding);
   */
  function recycle(encoding: Encoding): void {
    if (encoding.released) return;
    encoding.released = true; encodings.delete(encoding);
    if (destroyed) return;
    freeSlots.push(...encoding.slots);
    const scratch = encoding.scratch;
    if (scratch) {
      if (scratch.width === latestWidth && scratch.height === latestHeight && freeScratch.length < 2) freeScratch.push(scratch);
      else releaseScratch(scratch);
    }
  }
  /**
   * Require submission acknowledgement instead of guessing completion with a timer.
   * @param encoding Exclusive resources.
   * @returns Idempotent submission promise and discard method.
   * @example const work = lease(encoding);
   */
  function lease(encoding: Encoding): CompositorSubmission {
    let completion: Promise<void> | undefined;
    return {
      submitted(): Promise<void> {
        if (completion) return completion;
        alive();
        if (encoding.released) invalid('Cannot submit a discarded encoding.');
        completion = device.queue.onSubmittedWorkDone().catch((error: unknown) => {
          // Failed completion is terminal: do not recycle slots onto a possibly lost queue.
          destroyResources();
          throw new GeoForgeError(GeoForgeErrorCode.SUBMISSION_FAILED, 'Compositor queue completion failed.', {},
            error instanceof Error ? error : new Error(String(error)));
        }).finally(() => recycle(encoding));
        return completion;
      },
      discard(): void {
        if (completion) invalid('A submitted encoding cannot be discarded.');
        recycle(encoding);
      },
    };
  }
  /**
   * Append a fullscreen draw to an external encoder.
   * @param encoder Command stream.
   * @param pipeline Cached variant.
   * @param entries Input views/uniforms.
   * @param attachments Outputs and load policy.
   * @returns Nothing.
   * @example draw(encoder, pipeline, entries, attachments);
   */
  function draw(encoder: GPUCommandEncoder, pipeline: Pipeline, entries: GPUBindGroupEntry[], attachments: GPURenderPassColorAttachment[]): void {
    const group = device.createBindGroup({ layout: pipeline.layout, entries });
    const pass = encoder.beginRenderPass({ label: 'compositor', colorAttachments: attachments });
    pass.setPipeline(pipeline.pipeline); pass.setBindGroup(0, group); pass.draw(3); pass.end();
  }
  /**
   * Encode nearest selection; metric zero is reserved for background.
   * @param encoder External encoder.
   * @param encoding Resource owner.
   * @param inputs Opaque descriptors.
   * @param pipeline Validated variant.
   * @param color Target view.
   * @param metric Optional distance/priority target.
   * @returns Nothing.
   * @example encodeOpaque(encoder, encoding, inputs, pipeline, color);
   */
  function encodeOpaque(encoder: GPUCommandEncoder, encoding: Encoding, inputs: readonly CompositorInput[], pipeline: Pipeline,
    color: GPUTextureView, metric?: GPUTextureView): void {
    const slot = uniform(encoding, inputs);
    const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer: slot.handle.buffer, size: UNIFORM_BYTES } }];
    for (let i = 0; i < inputs.length; i++) {
      entries.push({ binding: 1 + 2 * i, resource: inputs[i].colorTexture.createView() },
        { binding: 2 + 2 * i, resource: inputs[i].depthTexture.createView({ aspect: 'depth-only' }) });
    }
    const attachments: GPURenderPassColorAttachment[] = [{ view: color, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }];
    if (metric) attachments.push({ view: metric, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] });
    draw(encoder, pipeline, entries, attachments);
  }
  /** Release only this compositor's resources. @returns Nothing. @example destroyResources(); */
  function destroyResources(): void {
    if (destroyed) return; destroyed = true;
    for (const encoding of encodings) encoding.released = true;
    encodings.clear(); freeSlots.length = 0; freeScratch.length = 0;
    for (const slot of slots) pool.destroy(slot.handle);
    slots.clear();
    for (const scratch of [...scratches]) releaseScratch(scratch);
    pipelines.clear();
    if (owned) { textures.destroyAll(); pool.destroyAll(); }
  }
  return {
    get depthUnificationShader(): string { return linearizeWgsl + depthWgsl; },
    get canSkipComposition(): boolean { return skip; },
    get oitMethod(): 'weighted-blended' | 'none' { return oit ? 'weighted-blended' : 'none'; },
    get pendingSubmissionCount(): number { return encodings.size; },
    updateConfiguration(inputs): void {
      alive();
      if (!Array.isArray(inputs) || inputs.length > 2 * MAX_INPUTS) invalid('Configuration allows at most sixteen total passes.');
      for (const input of inputs) validateMetadata(input);
      oit = inputs.some(input => input.hasTransparentContent);
      skip = inputs.length === 0 || (inputs.length === 1 && !oit && inputs[0].alphaMode !== 'straight');
    },
    compose(encoder, inputs, output): CompositorSubmission {
      validateOutput(encoder, output); validateInputs(inputs, output);
      if (!inputs.length) invalid('compose requires at least one input.');
      const pipeline = getPipeline('opaque', inputs.length, output.format);
      const encoding: Encoding = { slots: [], released: false }; encodings.add(encoding);
      try { encodeOpaque(encoder, encoding, inputs, pipeline, output.createView()); }
      catch (error) { recycle(encoding); throw error; }
      oit = false; skip = inputs.length === 1 && inputs[0].alphaMode !== 'straight';
      return lease(encoding);
    },
    composeWithOIT(encoder, opaque, transparent, output): CompositorSubmission {
      validateOutput(encoder, output); validateInputs(opaque, output); validateInputs(transparent, output);
      if (!opaque.length && !transparent.length) invalid('composeWithOIT requires at least one input.');
      if (!transparent.length) return this.compose(encoder, opaque, output);
      const basePipeline = getPipeline('metric', opaque.length, 'rgba16float');
      const accumulation = getPipeline('accumulate', 0, 'rgba16float');
      const resolve = getPipeline('resolve', 0, output.format);
      const encoding: Encoding = { slots: [], released: false }; encodings.add(encoding);
      try {
        encoding.scratch = scratchFor(output.width, output.height);
        const [background, metric, accum, reveal] = encoding.scratch.textures;
        encodeOpaque(encoder, encoding, opaque, basePipeline, background.view, metric.view);
        // Each transparent input samples the opaque metric, never the accumulation targets.
        for (let i = 0; i < transparent.length; i++) {
          const input = transparent[i], slot = uniform(encoding, [input]);
          draw(encoder, accumulation, [{ binding: 0, resource: { buffer: slot.handle.buffer, size: UNIFORM_BYTES } },
            { binding: 1, resource: input.colorTexture.createView() },
            { binding: 2, resource: input.depthTexture.createView({ aspect: 'depth-only' }) }, { binding: 3, resource: metric.view }],
          [{ view: accum.view, loadOp: i === 0 ? 'clear' : 'load', storeOp: 'store', clearValue: [0, 0, 0, 0] },
            { view: reveal.view, loadOp: i === 0 ? 'clear' : 'load', storeOp: 'store', clearValue: [1, 0, 0, 0] }]);
        }
        draw(encoder, resolve, [{ binding: 0, resource: background.view }, { binding: 1, resource: accum.view }, { binding: 2, resource: reveal.view }],
          [{ view: output.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }]);
      } catch (error) { recycle(encoding); throw error; }
      oit = true; skip = false;
      return lease(encoding);
    },
    destroy: destroyResources,
  };
}
