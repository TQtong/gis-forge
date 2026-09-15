/** EP5 scene TAA with velocity reprojection and independent history banks. */
import type { GlobeEffectsFrameContext } from '../../core/src/types/globe-effects-frame.ts';
import type { TemporalHistoryTextureSpec } from '../../core/src/types/temporal-history.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { registerTAAShaders } from '../../gpu/src/index.ts';
import type { BufferHandle, GPUUploader, PipelineCache, ShaderAssembler } from '../../gpu/src/index.ts';
import type { PostProcessContext, PostProcessPass } from './custom-postprocess.ts';

const TAA_ID = 'globe-taa';
const TAA_FLOATS = 16;
const HISTORY: readonly TemporalHistoryTextureSpec[] = Object.freeze([
  Object.freeze({ name: 'color', format: 'rgba16float' as const }),
  Object.freeze({ name: 'depth', format: 'r32float' as const }),
  Object.freeze({ name: 'normal', format: 'rgba16float' as const }),
]);

interface TAABinding {
  /** Seven borrowed source views for one history bank. */ readonly views: readonly GPUTextureView[];
  /** Reusable binding group for this exact source tuple. */ readonly group: GPUBindGroup;
}
type TAAAttachments = [GPURenderPassColorAttachment, GPURenderPassColorAttachment, GPURenderPassColorAttachment, GPURenderPassColorAttachment];

/** Create a full-resolution temporal antialiasing pass.
 * @returns EP5 pass with three complete independent history channels.
 * @stability experimental
 * @example registry.registerPostProcess('globe-taa', () => createGlobeTAAPass());
 */
export function createGlobeTAAPass(): PostProcessPass {
  let context: PostProcessContext | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let uniforms: BufferHandle | null = null;
  let frameGroup: GPUBindGroup | null = null;
  let setupPromise: Promise<void> | null = null;
  let destroyed = false;
  let enabled = true;
  let width = 0;
  let height = 0;
  let frame: GlobeEffectsFrameContext | null = null;
  let bindings: TAABinding[] = [];
  let attachments: TAAAttachments | null = null;
  let descriptor: GPURenderPassDescriptor | null = null;
  const data = new Float32Array(TAA_FLOATS);

  const assertAlive = (): void => {
    if (destroyed || context?.signal?.aborted) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Globe TAA pass is destroyed or cancelled.', { id: TAA_ID });
  };
  const clearBindings = (): void => { frame = null; bindings = []; attachments = null; descriptor = null; };
  const initialize = async (ctx: PostProcessContext): Promise<void> => {
    const assembler = ctx.shaderAssembler as ShaderAssembler | undefined;
    const cache = ctx.pipelineCache as PipelineCache | undefined;
    const uploader = ctx.uploader as GPUUploader | undefined;
    if (!assembler || !cache || !uploader || !ctx.temporalHistory) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe TAA pass requires typed GPU services and temporal history.', { id: TAA_ID });
    registerTAAShaders(assembler);
    pipeline = await cache.getOrCreateAsync({
      shaderVariant: { template: 'globe-taa', projection: 'globe-taa-screen', geometry: 'globe-taa-fullscreen', style: 'globe-taa', features: ['taa-frame'] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: ctx.format, depthFormat: null, vertexBuffers: [],
      colorTargets: [{ format: ctx.format }, { format: 'rgba16float' }, { format: 'r32float' }, { format: 'rgba16float' }],
      bindGroupLayouts: [
        { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] },
        { entries: [] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
          { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        ] }, { entries: [] },
      ],
    });
    assertAlive();
    uniforms = uploader.uploadBuffer(data, GPUBufferUsage.UNIFORM, `EP5:${TAA_ID}:frame`);
    frameGroup = ctx.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniforms.buffer } }] });
  };
  const bindingFor = (views: readonly GPUTextureView[]): GPUBindGroup => {
    for (const cached of bindings) if (cached.views.every((view, index) => view === views[index])) return cached.group;
    const group = context!.device.createBindGroup({ layout: pipeline!.getBindGroupLayout(2), entries: views.map((resource, binding) => ({ binding, resource })) });
    bindings.push({ views: [...views], group });
    if (bindings.length > 4) bindings.shift();
    return group;
  };

  return {
    id: TAA_ID, name: 'Temporal Antialiasing', order: 30,
    historyTextures: HISTORY,
    get enabled(): boolean { return enabled; }, set enabled(value: boolean) { enabled = value; if (!value) clearBindings(); },
    setup(ctx: PostProcessContext): Promise<void> {
      assertAlive(); if (context && context !== ctx) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe TAA pass cannot change its resource owner.', { id: TAA_ID });
      if (setupPromise) return setupPromise; context = ctx;
      setupPromise = initialize(ctx).catch(error => { context = null; pipeline = null; uniforms = null; frameGroup = null; setupPromise = null; clearBindings();
        throw error instanceof GeoForgeError ? error : new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
          'Globe TAA pipeline setup failed.', { id: TAA_ID }, error instanceof Error ? error : undefined); });
      return setupPromise;
    },
    destroy(): void { if (destroyed) return; destroyed = true; enabled = false; pipeline = null; uniforms = null; frameGroup = null; context = null; setupPromise = null; width = 0; height = 0; clearBindings(); },
    onResize(nextWidth: number, nextHeight: number): void {
      assertAlive(); if (!Number.isSafeInteger(nextWidth) || !Number.isSafeInteger(nextHeight) || nextWidth < 0 || nextHeight < 0)
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid TAA dimensions.', { id: TAA_ID, width: nextWidth, height: nextHeight });
      if (width !== nextWidth || height !== nextHeight) { width = nextWidth; height = nextHeight; clearBindings(); }
    },
    update(next: GlobeEffectsFrameContext): void {
      assertAlive(); if (!uniforms || !context?.uploader || !context.temporalHistory) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe TAA pass is not initialized.', { id: TAA_ID });
      frame = next;
      data[0] = context.temporalHistory.valid && next.historyValid ? 1 : 0; data[1] = 0.72; data[2] = 0.92; data[3] = next.frameIndex % 16;
      data[4] = next.nearPlane; data[5] = next.farPlane; data[6] = next.previousNearPlane; data[7] = next.previousFarPlane;
      data[8] = next.width; data[9] = next.height; data[10] = next.jitter[0]!; data[11] = next.jitter[1]!;
      data[12] = next.previousJitter[0]!; data[13] = next.previousJitter[1]!;
      context.uploader.writeUniform(uniforms, data);
    },
    execute(encoder: GPUCommandEncoder, color: GPUTextureView, depth: GPUTextureView, output: GPUTextureView): void {
      assertAlive(); if (!enabled || width === 0 || height === 0) return;
      const history = context?.temporalHistory;
      if (!pipeline || !context || !frameGroup || !frame || !history) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Await Globe TAA setup and update before execution.', { id: TAA_ID });
      if (frame.color !== color || frame.depth !== depth || color === output) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe TAA received incoherent frame attachments.', { id: TAA_ID });
      const views = [color, history.previous('color'), frame.velocity, frame.normal, depth, history.previous('depth'), history.previous('normal')];
      const group = bindingFor(views);
      const destinations = [output, history.current('color'), history.current('depth'), history.current('normal')] as const;
      if (!attachments) {
        attachments = destinations.map(view => ({ view, loadOp: 'clear' as const, storeOp: 'store' as const, clearValue: [0, 0, 0, 0] })) as unknown as TAAAttachments;
        descriptor = { label: `EP5:${TAA_ID}`, colorAttachments: attachments };
      } else for (let i = 0; i < attachments.length; i++) attachments[i]!.view = destinations[i]!;
      const pass = encoder.beginRenderPass(descriptor!);
      try { pass.setPipeline(pipeline); pass.setBindGroup(0, frameGroup); pass.setBindGroup(2, group); pass.setViewport(0, 0, width, height, 0, 1); pass.setScissorRect(0, 0, width, height); pass.draw(3); }
      finally { pass.end(); frame = null; }
    },
    setUniform(name: string, _value: number | readonly number[]): void { assertAlive(); throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe TAA exposes no ad-hoc uniforms.', { id: TAA_ID, name }); },
    getUniform(_name: string): undefined { assertAlive(); return undefined; },
    setEnabled(value: boolean): void { assertAlive(); if (typeof value !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe TAA enabled state must be boolean.', { id: TAA_ID, value }); enabled = value; if (!value) clearBindings(); },
  };
}
