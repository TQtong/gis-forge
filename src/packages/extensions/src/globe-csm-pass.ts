/** EP5 object-CSM receiver: renders visibility into a managed intermediate, then multiplies HDR color. */
import type { GlobeEffectsFrameContext } from '../../core/src/types/globe-effects-frame.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { createCSMApplyEffect, registerCSMCombineShaders, createCSMCombinePipelineDescriptor, type CSMApplyEffect } from '../../gpu/src/index.ts';
import type { PipelineCache, ShaderAssembler } from '../../gpu/src/index.ts';
import type { PostProcessContext, PostProcessPass } from './custom-postprocess.ts';

const ID = 'globe-csm';
const VISIBILITY = 'csm-visibility';

/** Minimal L6-owned resource view consumed by the extension without importing preset internals. */
export interface GlobeCSMResources {
  /** Current depth-array view; null while the device generation is unavailable. */
  readonly shadowMapView: () => GPUTextureView | null;
  /** Packed four-cascade light matrices in the current RTE origin. */
  readonly lightVP: Float32Array;
  /** Four monotonic cascade end distances in metres. */
  readonly splits: Float64Array;
}

/** Create the production object-CSM receiver for a caller-owned shadow resource provider. @param getResources Reads current generation resources. @returns EP5 pass. @stability experimental @example createGlobeCSMPass(() => resources); */
export function createGlobeCSMPass(getResources: () => GlobeCSMResources): PostProcessPass {
  let context: PostProcessContext | null = null;
  let csm: CSMApplyEffect | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let combineGroup: GPUBindGroup | null = null;
  let colorView: GPUTextureView | null = null;
  let visibilityView: GPUTextureView | null = null;
  let attachment: GPURenderPassColorAttachment | null = null;
  let descriptor: GPURenderPassDescriptor | null = null;
  let setupPromise: Promise<void> | null = null;
  let destroyed = false;
  let enabled = true;
  let width = 0;
  let height = 0;
  const inverse = new Float32Array(16);
  const lightVP = new Float32Array(64);
  const splits: [number, number, number, number] = [0, 0, 0, 0];
  let depthBias = 0.0005;
  let normalBias = 0.5;
  let pcfRadius = 1;
  const assertAlive = (): void => {
    if (destroyed || context?.signal?.aborted) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Globe CSM pass is destroyed or cancelled.', { id: ID });
  };
  const clearBindings = (): void => { combineGroup = null; colorView = null; visibilityView = null; attachment = null; descriptor = null; };
  const initialize = async (ctx: PostProcessContext): Promise<void> => {
    const assembler = ctx.shaderAssembler as ShaderAssembler | undefined;
    const cache = ctx.pipelineCache as PipelineCache | undefined;
    const pool = ctx.bufferPool;
    if (!assembler || !cache || !pool) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe CSM pass requires typed GPU services.', { id: ID });
    registerCSMCombineShaders(assembler);
    csm = createCSMApplyEffect(ctx.device, { bufferPool: pool, shaderAssembler: assembler });
    pipeline = await cache.getOrCreateAsync(createCSMCombinePipelineDescriptor(ctx.format));
    assertAlive();
  };
  return {
    id: ID, name: 'Cascaded Object Shadows', order: 10,
    intermediateTextures: [{ name: VISIBILITY, format: 'r32float' }],
    get enabled(): boolean { return enabled; },
    set enabled(value: boolean) { enabled = value; if (!value) clearBindings(); },
    setup(ctx: PostProcessContext): Promise<void> {
      assertAlive();
      if (context && context !== ctx) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe CSM pass cannot change its resource owner.', { id: ID });
      if (setupPromise) return setupPromise;
      context = ctx;
      setupPromise = initialize(ctx).catch(error => {
        csm?.destroy(); csm = null; pipeline = null; context = null; setupPromise = null; clearBindings();
        throw error instanceof GeoForgeError ? error : new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
          'Globe CSM pipeline setup failed.', { id: ID }, error instanceof Error ? error : undefined);
      });
      return setupPromise;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true; enabled = false; csm?.destroy(); csm = null; pipeline = null;
      context = null; setupPromise = null; width = 0; height = 0; clearBindings();
    },
    onResize(nextWidth: number, nextHeight: number): void {
      assertAlive();
      if (!Number.isSafeInteger(nextWidth) || !Number.isSafeInteger(nextHeight) || nextWidth < 0 || nextHeight < 0)
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid CSM dimensions.', { id: ID, width: nextWidth, height: nextHeight });
      if (width !== nextWidth || height !== nextHeight) { width = nextWidth; height = nextHeight; clearBindings(); }
    },
    update(frame: GlobeEffectsFrameContext): void {
      assertAlive();
      if (!csm) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Globe CSM pass is not initialized.', { id: ID });
      const resources = getResources();
      if (!resources || resources.lightVP.length < 64 || resources.splits.length < 4) throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_SHADOW_CONFIG, 'Globe CSM resources are incomplete.', { id: ID });
      for (let i = 0; i < 16; i++) inverse[i] = frame.inverseVPMatrix[i]!;
      lightVP.set(resources.lightVP);
      for (let i = 0; i < 4; i++) splits[i] = resources.splits[i]!;
      csm.updateUniforms({ invViewProj: inverse, lightVP, cascadeSplits: splits, depthBias, normalBias, pcfRadius,
        near: frame.nearPlane, far: frame.farPlane, numCascades: 4 });
    },
    execute(encoder: GPUCommandEncoder, color: GPUTextureView, inputDepth: GPUTextureView, output: GPUTextureView): void {
      assertAlive();
      if (!enabled || width === 0 || height === 0) return;
      if (!context || !pipeline || !csm || !context.getIntermediateTexture) throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Await Globe CSM pass setup before execution.', { id: ID });
      if (color === output) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Globe CSM input/output must be distinct.', { id: ID });
      const shadowMapView = getResources().shadowMapView();
      if (!shadowMapView) throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG, 'Globe CSM shadow map is unavailable.', { id: ID });
      const visibility = context.getIntermediateTexture(VISIBILITY);
      csm.execute(encoder, { depthView: inputDepth, shadowMapArrayView: shadowMapView, outputView: visibility, outputFormat: 'r32float' });
      if (colorView !== color || visibilityView !== visibility || !combineGroup) {
        combineGroup = context.device.createBindGroup({ layout: pipeline.getBindGroupLayout(2), entries: [
          { binding: 0, resource: color }, { binding: 1, resource: visibility },
        ] });
        colorView = color; visibilityView = visibility;
      }
      if (!attachment) { attachment = { view: output, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }; descriptor = { label: `EP5:${ID}`, colorAttachments: [attachment] }; }
      else attachment.view = output;
      const pass = encoder.beginRenderPass(descriptor!);
      try { pass.setPipeline(pipeline); pass.setBindGroup(2, combineGroup); pass.setViewport(0, 0, width, height, 0, 1); pass.setScissorRect(0, 0, width, height); pass.draw(3); }
      finally { pass.end(); }
    },
    setUniform(name: string, value: number | readonly number[]): void {
      assertAlive();
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (name === 'pcfRadius' && value > 8)
        || !['depthBias', 'normalBias', 'pcfRadius'].includes(name)) throw new GeoForgeError(
          GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Unknown or invalid Globe CSM uniform.', { id: ID, name, value });
      if (name === 'depthBias') depthBias = value; else if (name === 'normalBias') normalBias = value; else pcfRadius = value;
    },
    getUniform(name: string): number | readonly number[] | undefined {
      assertAlive(); return name === 'depthBias' ? depthBias : name === 'normalBias' ? normalBias : name === 'pcfRadius' ? pcfRadius : undefined;
    },
    setEnabled(value: boolean): void { assertAlive(); if (typeof value !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Globe CSM enabled state must be boolean.', { id: ID, value }); enabled = value; if (!value) clearBindings(); },
  };
}
