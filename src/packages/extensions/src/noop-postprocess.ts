/** EP5 identity transform. All GPU services are supplied by the rendering host. */
import type { PostProcessContext, PostProcessPass } from './custom-postprocess.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

/** Fixed module identity bounds the shared device cache across pass registration/removal. */
const SHADER_ID = 'geoforge-ep5-identity-v1';
/** One oversized triangle covers every pixel without a diagonal interpolation seam. */
const VERTEX_COUNT = 3;
/** The stage shell delegates clip projection and procedural geometry to separate modules. */
const VERTEX_TEMPLATE = `
struct VertexInput { @builtin(vertex_index) index: u32 };
struct VertexOutput { @builtin(position) position: vec4<f32> };
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
`;
/** Color copying is a replace operation: no tone mapping, alpha conversion or blending. */
const FRAGMENT_TEMPLATE = `
struct FragmentInput { @builtin(position) position: vec4<f32> };
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> { return computeColor(input); }
`;
/** Screen-space projection has no camera or geometry depth dependency. */
const PROJECTION = 'fn projectPosition(p: vec3<f32>) -> vec4<f32> { return vec4<f32>(p, 1.0); }';
/** Vertex-index geometry needs no vertex buffer allocation. */
const GEOMETRY = `
fn processVertex(input: VertexInput) -> VertexOutput {
  let x = f32((input.index << 1u) & 2u);
  let y = f32(input.index & 2u);
  var output: VertexOutput;
  output.position = projectPosition(vec3<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0));
  return output;
}`;
/** Integer fragment coordinates preserve texels exactly, including signed HDR and alpha. */
const STYLE = `
@group(3) @binding(0) var colorTexture: texture_2d<f32>;
fn computeColor(input: FragmentInput) -> vec4<f32> {
  return textureLoad(colorTexture, vec2<i32>(input.position.xy), 0);
}`;

/**
 * Create a disabled identity pass; enabling it copies each input RGBA texel to output.
 * Setup requires the host's typed ShaderAssembler and PipelineCache and must be awaited.
 * No intermediate textures, buffers, samplers or uniforms are needed. The host bypasses disabled passes.
 * @param id Pass id; an empty id retains the historical `noop-post` fallback.
 * @returns Independent pass with device-owned shared shader/pipeline descriptions.
 * @stability experimental
 * @example const pass = createNoOpPostProcessPass('copy'); await pass.setup(context); pass.setEnabled(true);
 */
export function createNoOpPostProcessPass(id: string): PostProcessPass {
  const safeId = typeof id === 'string' && id.trim() ? id.trim() : 'noop-post';
  let enabled = false, destroyed = false;
  let context: PostProcessContext | null = null, pipeline: GPURenderPipeline | null = null;
  let setup: Promise<void> | null = null;
  let width = 0, height = 0;
  let lastInput: GPUTextureView | null = null, group: GPUBindGroup | null = null;
  let attachment: GPURenderPassColorAttachment | null = null, descriptor: GPURenderPassDescriptor | null = null;

  /** Reject use after removal or owner cancellation. @returns No value. @example assertAlive(); */
  const assertAlive = (): void => {
    if (destroyed || context?.signal?.aborted) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Identity postprocess is destroyed or cancelled.', { id: safeId });
  };
  /** Release borrowed views/bindings without releasing host textures. @returns No value. @example clearBindings(); */
  const clearBindings = (): void => { lastInput = null; group = null; attachment = null; descriptor = null; };
  /** Set the one public enabled state. @param value Requested boolean. @returns No value. @example setEnabled(true); */
  const setEnabled = (value: boolean): void => {
    assertAlive();
    if (typeof value !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Identity postprocess enabled must be boolean.', { id: safeId });
    enabled = value;
    if (!enabled) clearBindings();
  };
  /**
   * Compile once through the injected services and fence late completion after cancellation.
   * @param ctx Borrowed device generation.
   * @returns Completion after a usable native pipeline is available.
   * @example await initialize(context);
   */
  const initialize = async (ctx: PostProcessContext): Promise<void> => {
    const assembler = ctx.shaderAssembler, cache = ctx.pipelineCache;
    if (!assembler || !cache) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Identity postprocess requires shaderAssembler and pipelineCache services.', { id: safeId });
    assertAlive();
    // These immutable built-in descriptions belong to the device generation, not to one pass.
    // A shared key allows concurrent setup and later registrations to reuse the same compilation.
    assembler.registerRenderTemplate({ id: SHADER_ID, vertexCode: VERTEX_TEMPLATE, fragmentCode: FRAGMENT_TEMPLATE });
    assembler.registerModule({ type: 'projection', id: SHADER_ID, wgslCode: PROJECTION });
    assembler.registerModule({ type: 'geometry', id: SHADER_ID, wgslCode: GEOMETRY });
    assembler.registerModule({ type: 'style', id: SHADER_ID, wgslCode: STYLE });
    const compiled = await cache.getOrCreateAsync({
      shaderVariant: { template: SHADER_ID, projection: SHADER_ID, geometry: SHADER_ID, style: SHADER_ID, features: [] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: ctx.format, depthFormat: null, vertexBuffers: [],
      bindGroupLayouts: [{ entries: [] }, { entries: [] }, { entries: [] }, {
        entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }],
      }],
    });
    assertAlive(); // Removing an initializing pass must never publish its late pipeline.
    pipeline = compiled;
  };

  return {
    id: safeId, name: 'No-Op', order: 0,
    /** Current routing flag. @stability experimental */
    get enabled(): boolean { return enabled; },
    /** Change routing through the same validation as setEnabled. @stability experimental */
    set enabled(value: boolean) { setEnabled(value); },
    /** Prepare the native copy pipeline. @param ctx Host services. @returns Shared setup promise. @stability experimental @example await pass.setup(ctx); */
    setup(ctx: PostProcessContext): Promise<void> {
      assertAlive();
      if (context && context !== ctx) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Identity postprocess cannot change its resource owner.', { id: safeId });
      if (setup) return setup;
      context = ctx;
      setup = initialize(ctx).catch(error => {
        context = null; setup = null; pipeline = null; clearBindings();
        // Keep driver/compiler failures inspectable through the public lifecycle error event.
        throw error instanceof GeoForgeError ? error : new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
          'Identity postprocess pipeline setup failed.', { id: safeId }, error instanceof Error ? error : undefined);
      });
      return setup;
    },
    /** Drop owned references; shared services remain usable. @returns No value. @stability experimental @example pass.destroy(); */
    destroy(): void {
      if (destroyed) return;
      destroyed = true; enabled = false; pipeline = null; context = null; setup = null;
      width = 0; height = 0; clearBindings();
    },
    /** Validate physical dimensions and discard stale bindings. @param w Width; zero suspends. @param h Height; zero suspends. @returns No value. @stability experimental @example pass.onResize(1280, 720); */
    onResize(w: number, h: number): void {
      assertAlive();
      if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 0 || h < 0) throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid identity postprocess dimensions.', { id: safeId, width: w, height: h });
      if (width !== w || height !== h) { width = w; height = h; clearBindings(); }
    },
    /**
     * Copy RGBA without altering scene depth; the host owns encoding and submission.
     * @param encoder Shared frame encoder.
     * @param inputColor Sampled float color, at the output resolution.
     * @param _inputDepth Borrowed scene depth, unchanged by this pass.
     * @param outputColor Distinct, single-sample color attachment in the setup format.
     * @returns No value.
     * @stability experimental
     * @example pass.execute(encoder, hdrA, geometryDepth, hdrB);
     */
    execute(encoder: GPUCommandEncoder, inputColor: GPUTextureView, _inputDepth: GPUTextureView, outputColor: GPUTextureView): void {
      assertAlive();
      if (!enabled) return;
      if (!pipeline || !context) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Await identity postprocess setup before execution.', { id: safeId });
      if (width === 0 || height === 0) return;
      if (inputColor === outputColor) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Identity postprocess input and output must be distinct textures.', { id: safeId });
      // Bindings and the pass descriptor are reused until inputs or physical dimensions change.
      if (lastInput !== inputColor || !group) {
        group = context.device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [{ binding: 0, resource: inputColor }] });
        lastInput = inputColor;
      }
      if (!attachment) {
        attachment = { view: outputColor, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] };
        descriptor = { label: `EP5:${safeId}:identity`, colorAttachments: [attachment] };
      } else attachment.view = outputColor;
      const pass = encoder.beginRenderPass(descriptor!);
      try {
        pass.setPipeline(pipeline); pass.setBindGroup(3, group);
        pass.setViewport(0, 0, width, height, 0, 1); pass.setScissorRect(0, 0, width, height);
        pass.draw(VERTEX_COUNT);
      } finally { pass.end(); }
    },
    /** Reject unsupported uniforms explicitly. @param name Requested name. @param _value Requested value. @returns Never. @stability experimental @example pass.setUniform('strength', 1); */
    setUniform(name: string, _value: number | readonly number[]): void {
      assertAlive();
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Identity postprocess has no uniforms.', { id: safeId, name });
    },
    /** No uniforms are defined. @param _name Requested name. @returns Undefined. @stability experimental @example pass.getUniform('strength'); */
    getUniform(_name: string): undefined { assertAlive(); return undefined; },
    setEnabled,
  };
}
