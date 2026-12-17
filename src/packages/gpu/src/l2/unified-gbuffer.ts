/** Convert the already rasterized MapFull world into the Globe geometry pass. */
import { WGS84_E2 } from '../../../core/src/geo/ellipsoid.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { SCENE_DEPTH_FORMAT } from '../../../core/src/math/depth.ts';
import { determinant } from '../../../core/src/math/mat4.ts';
import type { BufferHandle, BufferPool } from '../l1/buffer-pool.ts';
import type { TextureHandle } from '../l1/texture-manager.ts';
import type { GPUUploader } from '../l1/uploader.ts';
import cameraUniforms from '../wgsl/templates/globe-motion-uniforms.wgsl?raw';
import fullscreenVertex from '../wgsl/templates/globe-fullscreen-vertex.wgsl?raw';
import { createGlobeFramePipelineDescriptor, registerGlobeDeferredShaders } from './globe-deferred-shaders.ts';
import type { PipelineCache, PipelineDescriptor } from './pipeline-cache.ts';
import type { ShaderAssembler } from './shader-types.ts';

/** Only the inverse matrix belongs to this pass. The Globe owner maintains temporal state. */
interface ReconstructionServices {
  /** Shared L1 uniform allocator for this device generation. */
  readonly bufferPool: Pick<BufferPool, 'acquire' | 'release'>;
  /** Queue writes ordered before the geometry submission. */
  readonly uploader: Pick<GPUUploader, 'writeUniform'>;
  /** Same module registry used by the Globe pipeline cache. */
  readonly shaderAssembler: ShaderAssembler;
}

/** Four column-major vec4 columns of the unjittered inverse RTE projection. */
const MATRIX_FLOATS = 16;
/** Unique variant separate from the Globe RTC tile pipeline. */
const TEMPLATE = 'unified-gbuffer';
/** Fragment-only feature with access to the borrowed scene depth. */
const NORMAL_FEATURE = 'unified-depth-normal';

/** Read the display-space premultiplied surface without filtering across feature boundaries. */
const ALBEDO = `
fn computeColor(input: FragmentInput) -> vec4f {
  let display = textureLoad(sceneColor, vec2i(input.position.xy), 0);
  // Decode straight RGB before applying coverage in linear HDR lighting.
  if (display.a == 0.0) { return vec4f(0.0); }
  let srgb = min(display.rgb / display.a, vec3f(1.0));
  return vec4f(globeSRGBToLinear(srgb), display.a);
}
`;

/** Estimate one-sided derivatives on the same projected triangle as the center pixel. */
const DEPTH_NORMAL = `
// One pixel on an 89-degree slope spans about 57 times its front-facing footprint.
// Reject longer steps as silhouettes, then use the ellipsoid gradient at isolated texels.
const MAX_SLOPE = 64.0;
// Average two slopes only when their difference is below one tenth of a pixel in world space.
const SMOOTH_STEP_LIMIT = 0.1;
const POLAR_WEIGHT = ${1 / (1 - WGS84_E2)};

fn sceneDepthAt(pixel: vec2i) -> f32 {
  let size = vec2i(textureDimensions(sceneDepth));
  if (any(pixel < vec2i(0)) || any(pixel >= size)) { return 0.0; }
  return textureLoad(sceneDepth, pixel, 0);
}

fn sceneTangent(pixel: vec2i, axis: vec2i, depth: f32, plane: vec3f, depthAxis: vec3f) -> vec3f {
  let before = sceneDepthAt(pixel - axis);
  let after = sceneDepthAt(pixel + axis);
  let left = depth - before;
  let right = after - depth;

  // Convert the step limit to raw Reversed-Z units at the actual center depth.
  let footprint = length(plane);
  let scale = length(depthAxis);
  if (!(footprint > 0.0 && scale > 0.0)) { return vec3f(0.0); }
  let depthStep = footprint / scale;
  let useLeft = before > 0.0 && abs(left) <= depthStep * MAX_SLOPE;
  let useRight = after > 0.0 && abs(right) <= depthStep * MAX_SLOPE;
  if (!useLeft && !useRight) { return vec3f(0.0); }

  var slope = select(right, left, useLeft);
  if (useLeft && useRight) {
    if (abs(right - left) <= depthStep * SMOOTH_STEP_LIMIT) {
      slope = (after - before) * 0.5;
    } else {
      // Raw raster Z is affine on a projected triangle. Extrapolate each side
      // back to the center to avoid differentiating a roof against distant ground.
      let outerLeft = sceneDepthAt(pixel - axis * 2);
      let outerRight = sceneDepthAt(pixel + axis * 2);
      let errorLeft = select(abs(left), abs(left - (before - outerLeft)), outerLeft > 0.0);
      let errorRight = select(abs(right), abs(right - (outerRight - after)), outerRight > 0.0);
      slope = select(right, left, errorLeft < errorRight ||
        (errorLeft == errorRight && abs(left) < abs(right)));
    }
  }
  return (plane + depthAxis * slope) / footprint;
}

fn sceneNormal(pixel: vec2i, depth: f32, relative: vec3f) -> vec3f {
  // For p=H.xyz/H.w, dp is parallel to dH.xyz - p*dH.w. Differencing
  // homogeneous columns avoids subtracting two Earth-scale positions at high zoom.
  let pixelSize = vec2f(2.0) / camera.physicalSize;
  let horizontal = (inverseVP[0].xyz - relative * inverseVP[0].w) * pixelSize.x;
  let vertical = (inverseVP[1].xyz - relative * inverseVP[1].w) * pixelSize.y;
  let depthAxis = inverseVP[2].xyz - relative * inverseVP[2].w;

  // Texture Y increases downward. The second derivative must point toward NDC +Y.
  let right = sceneTangent(pixel, vec2i(1, 0), depth, horizontal, depthAxis);
  let up = sceneTangent(pixel, vec2i(0, -1), depth, vertical, depthAxis);
  let normal = cross(right, up);
  if (dot(normal, normal) > 0.0) { return normalize(normal); }

  // At a one-pixel silhouette there may be no second tangent. The gradient
  // of the WGS84 quadric remains well-defined even at either pole.
  let ecef = camera.cameraPosition + relative;
  let gradient = vec3f(ecef.xy, ecef.z * POLAR_WEIGHT);
  if (dot(gradient, gradient) > 0.0) { return normalize(gradient); }
  return normalize(cross(horizontal, vertical));
}
`;

/** Fullscreen fragment shell shares the original motion ABI and produces the original MRT order. */
const FRAGMENT = `
struct FragmentInput { @builtin(position) position: vec4f };
struct SceneOutput {
  @location(0) albedo: vec4f,
  @location(1) normal: vec4f,
  @location(2) velocity: vec2f,
  @builtin(frag_depth) depth: f32,
};
@group(1) @binding(0) var<uniform> inverseVP: mat4x4f;
@group(3) @binding(0) var sceneColor: texture_2d<f32>;
@group(3) @binding(1) var sceneDepth: texture_depth_2d;
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> SceneOutput {
  let pixel = vec2i(input.position.xy);
  let depth = sceneDepthAt(pixel);
  // Leave the entire cleared MRT untouched for sky, including history and depth.
  if (!(depth > 0.0 && depth <= 1.0)) { discard; }
  let raster = input.position.xy / camera.physicalSize * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0);
  let ndc = raster - camera.jitterNDC;
  let point = inverseVP * vec4f(ndc, depth, 1.0);
  if (!(point.w > 0.0)) { discard; }
  let relative = point.xyz / point.w;
  // HOOK: fragment_color_before_style
  var color = computeColor(input);
  // HOOK: fragment_color_after_style
  // HOOK: fragment_alpha
  // HOOK: fragment_discard
  var result = SceneOutput(color, vec4f(sceneNormal(pixel, depth, relative), 0.0), vec2f(0.0), depth);
  if (camera.historyValid > 0.5) {
    // CPU-double originDelta represents the same physical point about the previous eye.
    let previous = camera.previousVP * vec4f(relative + camera.originDelta, 1.0);
    if (previous.w > 0.0 && previous.z > 0.0 && previous.z <= previous.w &&
        all(abs(previous.xy) <= vec2f(previous.w))) {
      result.velocity = (previous.xy / previous.w - ndc) * vec2f(0.5, -0.5);
      result.normal.a = 1.0;
    }
  }
  return result;
}
`;

/**
 * Reuse the Globe geometry pass attachments and its compatible camera group.
 * @param assembler Shared device-generation assembler.
 * @returns Pipeline description with scalar depth sampling and no vertex buffers.
 * @example cache.getOrCreateAsync(describePipeline(assembler))
 */
function describePipeline(assembler: ShaderAssembler): PipelineDescriptor {
  if (!assembler.getModule('geometry', 'globe-fullscreen')) registerGlobeDeferredShaders(assembler);
  if (!assembler.getModule('style', TEMPLATE)) {
    assembler.registerRenderTemplate({ id: TEMPLATE, vertexCode: fullscreenVertex, fragmentCode: cameraUniforms + FRAGMENT });
    assembler.registerModule({ type: 'feature', id: NORMAL_FEATURE, wgslCode: DEPTH_NORMAL });
    assembler.registerModule({ type: 'style', id: TEMPLATE, wgslCode: ALBEDO, dependencies: [NORMAL_FEATURE] });
  }
  const base = createGlobeFramePipelineDescriptor('gbuffer', 'rgba8unorm');
  const visibility = GPUShaderStage.FRAGMENT;
  return { ...base, cullMode: 'none', vertexBuffers: [],
    shaderVariant: { template: TEMPLATE, projection: 'globe-screen', geometry: 'globe-fullscreen',
      style: TEMPLATE, features: ['globe-color-space'] },
    bindGroupLayouts: [base.bindGroupLayouts![0]!, { entries: [
      { binding: 0, visibility, buffer: { type: 'uniform', minBindingSize: MATRIX_FLOATS * Float32Array.BYTES_PER_ELEMENT } },
    ] }, { entries: [] }, { entries: [
      { binding: 0, visibility, texture: { sampleType: 'float' } },
      { binding: 1, visibility, texture: { sampleType: 'depth' } },
    ] }] };
}

/**
 * Check the bound view's source before native validation can invalidate the whole encoder.
 * @param handle Borrowed UnifiedFrame attachment.
 * @param format Expected single-sample format.
 * @returns Whether the declared and physical dimensions describe a single sampleable 2D image.
 * @example sampleable(depth, SCENE_DEPTH_FORMAT)
 */
function sampleable(handle: TextureHandle, format: GPUTextureFormat): boolean {
  const texture = handle?.texture;
  return !!texture && !!handle.view && handle.format === format && texture.format === format &&
    texture.dimension === '2d' && texture.depthOrArrayLayers === 1 && texture.sampleCount === 1 &&
    (texture.usage & GPUTextureUsage.TEXTURE_BINDING) !== 0 &&
    handle.width > 0 && handle.height > 0 && handle.width === texture.width && handle.height === texture.height;
}

/**
 * Convert the current resolved world in one fullscreen draw within GlobeFrameRenderer.geometry.
 * The owner submits each prepared frame before preparing the next, just as for its camera uniform.
 * @example const buffer = new UnifiedGBuffer(device, services, cache, cameraGroup); await buffer.warmup()
 * @stability internal
 */
export class UnifiedGBuffer {
  /** Borrowed device and generation-scoped services. */
  private readonly device: GPUDevice;
  /** L1 allocation and shader registry shared with the frame graph. */
  private readonly services: ReconstructionServices;
  /** Native pipeline compilation and retry are owned by the shared cache. */
  private readonly cache: PipelineCache;
  /** GlobeFrameRenderer's borrowed 192-byte camera and motion binding. */
  private readonly cameraGroup: GPUBindGroup;
  /** Reusable upload storage for the unjittered inverse RTE VP. */
  private readonly matrix = new Float32Array(MATRIX_FLOATS);
  /** Outstanding compilation, shared by concurrent warmup calls. */
  private warming?: Promise<void>;
  /** Pipeline is published only after binding the projection uniform succeeds. */
  private pipeline?: GPURenderPipeline;
  /** Sole L1 lease owned by this converter. */
  private uniform?: BufferHandle;
  /** Invariant inverse matrix binding. */
  private projectionGroup?: GPUBindGroup;
  /** Replaced atomically when either borrowed attachment changes. */
  private sourceGroup?: GPUBindGroup;
  /** Color view identity of the bound world generation. */
  private colorView?: GPUTextureView;
  /** Depth view identity of the bound world generation. */
  private depthView?: GPUTextureView;
  /** Each preparation can be consumed by exactly one geometry callback. */
  private prepared = false;
  /** Late pipeline completions cannot revive a removed device generation. */
  private destroyed = false;

  /**
   * Borrow a complete Globe rendering context without taking ownership of its resources.
   * @param device Shared device.
   * @param services L1 allocation, upload and module registration.
   * @param cache Pipeline cache using the same assembler.
   * @param cameraGroup Globe motion uniform binding updated by the frame owner.
   * @example new UnifiedGBuffer(device, services, cache, cameraGroup)
   * @stability internal
   */
  constructor(device: GPUDevice, services: ReconstructionServices, cache: PipelineCache, cameraGroup: GPUBindGroup) {
    if (!device || !services?.bufferPool || !services.uploader || !services.shaderAssembler || !cache || !cameraGroup) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Unified G-buffer requires a complete Globe frame context.');
    }
    this.device = device;
    this.services = services;
    this.cache = cache;
    this.cameraGroup = cameraGroup;
  }

  /**
   * Precompile before rendering, sharing a single uniform allocation even during concurrent setup.
   * @returns Completion of the current warmup. Failures leave the converter retryable.
   * @example await buffer.warmup()
   * @stability internal
   */
  async warmup(): Promise<void> {
    this.assertAlive();
    if (this.pipeline) return;
    this.warming ??= this.initialize().finally(() => { this.warming = undefined; });
    return this.warming;
  }

  /**
   * Publish a complete pipeline and binding together, rolling back a failed resource acquisition.
   * @returns Completion after checking that the owner still exists.
   * @example await this.initialize()
   */
  private async initialize(): Promise<void> {
    const pipeline = await this.cache.getOrCreateAsync(describePipeline(this.services.shaderAssembler));
    this.assertAlive();
    let uniform: BufferHandle | undefined;
    try {
      uniform = this.services.bufferPool.acquire(this.matrix.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        'MapFull:inverseVP');
      this.projectionGroup = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(1),
        entries: [{ binding: 0, resource: { buffer: uniform.buffer, size: this.matrix.byteLength } }] });
      this.uniform = uniform;
      this.pipeline = pipeline;
    } catch (cause) {
      if (uniform) this.services.bufferPool.release(uniform);
      throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Cannot bind the MapFull inverse projection.',
        {}, cause instanceof Error ? cause : undefined);
    }
  }

  /**
   * Bind the actual world sources and stage the matrix corresponding to their depth.
   * @param color Premultiplied display-space rgba8unorm world.
   * @param depth Finite depth32float Reversed-Z world.
   * @param inverseVP Unjittered inverse relative-to-eye VP, column-major in ECEF metres.
   * @returns No value. Validation failure prevents encoding stale world attachments.
   * @example buffer.prepare(color, depth, orbit.inverseVP_RTE)
   * @stability internal
   */
  prepare(color: TextureHandle, depth: TextureHandle, inverseVP: ArrayLike<number>): void {
    this.assertAlive();
    this.prepared = false;
    if (!this.pipeline || !this.uniform) {
      throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Warm up the unified G-buffer before preparing a frame.');
    }
    if (!sampleable(color, 'rgba8unorm') || !sampleable(depth, SCENE_DEPTH_FORMAT) ||
      color.width !== depth.width || color.height !== depth.height || color.view === depth.view) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Unified color and depth require matching sampleable attachments.');
    }
    // Check the uploaded Float32 representation. A finite far plane keeps W positive
    // everywhere in the NDC cube, even for very small, valid positive depths.
    if (inverseVP?.length !== MATRIX_FLOATS) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Expected a 4 by 4 inverse RTE projection.');
    }
    const m = this.matrix;
    for (let i = 0; i < MATRIX_FLOATS; i++) {
      // Check before conversion as typed arrays silently coerce null and numeric strings.
      const value = inverseVP[i]!;
      if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Invalid inverse RTE component.', { index: i });
      }
      m[i] = value;
    }
    const sideW = Math.abs(m[3]!) + Math.abs(m[7]!);
    if (determinant(m) === 0 || m[15]! <= sideW || m[15]! + m[11]! <= sideW) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Invalid finite inverse RTE projection.');
    }

    try {
      // Native command buffers retain their old group. Only future encodings borrow the new views.
      if (color.view !== this.colorView || depth.view !== this.depthView) {
        this.sourceGroup = this.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(3), entries: [
          { binding: 0, resource: color.view }, { binding: 1, resource: depth.view },
        ] });
        this.colorView = color.view;
        this.depthView = depth.view;
      }
      this.services.uploader.writeUniform(this.uniform, m);
      this.prepared = true;
    } catch (cause) {
      throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Cannot prepare unified world bindings.',
        {}, cause instanceof Error ? cause : undefined);
    }
  }

  /**
   * Consume exactly one staged world in the existing Globe MRT render pass.
   * @param pass Active geometry pass. Its owner ends and submits it.
   * @returns No value. Native encoding errors abort the frame.
   * @example buffer.encode(pass)
   * @stability internal
   */
  encode(pass: GPURenderPassEncoder): void {
    this.assertAlive();
    if (!this.prepared || !pass || !this.pipeline || !this.projectionGroup || !this.sourceGroup) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Prepare the unified G-buffer for this geometry pass.');
    }
    this.prepared = false;
    try {
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.cameraGroup);
      pass.setBindGroup(1, this.projectionGroup);
      pass.setBindGroup(3, this.sourceGroup);
      pass.draw(3);
    } catch (cause) {
      // Propagate to the frame graph so it discards the partial submission and invalidates history.
      throw new GeoForgeError(GeoForgeErrorCode.SUBMISSION_FAILED, 'Cannot encode the unified G-buffer.',
        {}, cause instanceof Error ? cause : undefined);
    }
  }

  /**
   * Release only this converter's uniform. The graph owns all input and output textures.
   * @returns No value. Calling more than once is safe.
   * @example buffer.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.prepared = false;
    this.pipeline = undefined;
    this.projectionGroup = this.sourceGroup = undefined;
    this.colorView = this.depthView = undefined;
    if (this.uniform) this.services.bufferPool.release(this.uniform);
    this.uniform = undefined;
  }

  /** Reject obsolete resources. @returns No value. @example this.assertAlive() */
  private assertAlive(): void {
    if (this.destroyed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Unified G-buffer removed.');
  }
}
