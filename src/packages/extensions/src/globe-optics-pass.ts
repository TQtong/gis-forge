/** EP5 linear HDR optics pass: bloom, lens artefacts, grading and filters. */
import type { GlobeAtmosphereLUTDebugViews, GlobeEffectsFrameContext } from '../../core/src/types/globe-effects-frame.ts';
import type { GlobeEffectsOptions } from '../../core/src/types/globe-effects.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { registerOpticsShaders } from '../../gpu/src/index.ts';
import type { BufferHandle, GPUUploader, PipelineCache, ShaderAssembler, TextureHandle, TextureManager } from '../../gpu/src/index.ts';
import type { PostProcessContext, PostProcessPass } from './custom-postprocess.ts';
import { decodeHaldLut, uploadHaldLut } from './globe-lut.ts';

const OPTICS_ID = 'globe-optics';
const OPTICS_FLOATS = 24;
const OPTICS_BYTES = OPTICS_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const LUT_SIZE = 32;
const LUT_ALIGNED_ROW_BYTES = 256;
const FILTER_MODE: Readonly<Record<GlobeEffectsOptions['postprocessing']['filter']['mode'], number>> = Object.freeze({
  none: 0, threshold: 1, gaussian: 2, kawase: 3, mipmap: 4, surface: 5,
});
const LUT_DEBUG_INDEX: Readonly<Record<GlobeEffectsOptions['debug']['lutTexture'], number>> = Object.freeze({
  transmittance: 0, multipleScattering: 1, irradiance: 2, scattering: 3, singleMieScattering: 4, higherOrderScattering: 5,
});

/** Create a resource-scoped built-in optics pass.
 * @param getOptions Reads the current immutable effects target.
 * @returns EP5 pass instance.
 * @stability experimental
 * @example registry.registerPostProcess('globe-optics', () => createGlobeOpticsPass(() => state.current));
 */
export function createGlobeOpticsPass(getOptions: () => GlobeEffectsOptions): PostProcessPass {
  let context: PostProcessContext | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let uniforms: BufferHandle | null = null;
  let lut: TextureHandle | null = null;
  let fallbackLut2D: TextureHandle | null = null;
  let fallbackLut3D: TextureHandle | null = null;
  let lutSampler: GPUSampler | null = null;
  let frameGroup: GPUBindGroup | null = null;
  let lutGroup: GPUBindGroup | null = null;
  let activeAtmosphereLuts: GlobeAtmosphereLUTDebugViews | null = null;
  let lutUrl: string | null = null;
  let lutRequestVersion = 0;
  let lutAbort: AbortController | null = null;
  let lutError: GeoForgeError | null = null;
  let setupPromise: Promise<void> | null = null;
  let destroyed = false;
  let enabled = true;
  let width = 0;
  let height = 0;
  let input: GPUTextureView | null = null;
  let inputGroup: GPUBindGroup | null = null;
  let depthView: GPUTextureView | null = null;
  let normalView: GPUTextureView | null = null;
  let velocityView: GPUTextureView | null = null;
  let attachment: GPURenderPassColorAttachment | null = null;
  let descriptor: GPURenderPassDescriptor | null = null;
  const data = new Float32Array(OPTICS_FLOATS);
  const overrides = new Map<string, number>();

  const assertAlive = (): void => {
    if (destroyed || context?.signal?.aborted) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Globe optics pass is destroyed or cancelled.', { id: OPTICS_ID });
  };
  const clearBindings = (): void => { input = null; inputGroup = null; depthView = null; normalView = null; velocityView = null; attachment = null; descriptor = null; };
  const number = (name: string, fallback: number): number => overrides.get(name) ?? fallback;
  const rebuildLutGroup = (): void => {
    if (!pipeline || !context || !lut || !lutSampler || !fallbackLut2D || !fallbackLut3D) return;
    const twoD = fallbackLut2D.view, threeD = fallbackLut3D.view, atmosphere = activeAtmosphereLuts?.textures;
    const sampler = activeAtmosphereLuts?.sampler ?? lutSampler;
    lutGroup = context.device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [
      { binding: 0, resource: sampler }, { binding: 1, resource: lut.view },
      { binding: 2, resource: atmosphere?.transmittance ?? twoD }, { binding: 3, resource: atmosphere?.multipleScattering ?? twoD },
      { binding: 4, resource: atmosphere?.irradiance ?? twoD }, { binding: 5, resource: atmosphere?.scattering ?? threeD },
      { binding: 6, resource: atmosphere?.singleMieScattering ?? threeD }, { binding: 7, resource: atmosphere?.higherOrderScattering ?? threeD },
    ] });
  };
  const createFallback2D = (uploader: GPUUploader): TextureHandle => uploader.uploadTextureFromBuffer(new Uint16Array(4), 1, 1,
    { format: 'rgba16float', bytesPerRow: 8, label: `EP5:${OPTICS_ID}:debug-lut-2d-fallback` });
  const createFallback3D = (uploader: GPUUploader): TextureHandle => uploader.uploadTexture3DFromBuffer(new Uint16Array(4), 1, 1, 1,
    { format: 'rgba16float', label: `EP5:${OPTICS_ID}:debug-lut-3d-fallback` });
  const releaseLutResources = (textures: TextureManager | null | undefined): void => {
    if (lut && textures) textures.release(lut);
    if (fallbackLut2D && textures) textures.release(fallbackLut2D);
    if (fallbackLut3D && textures) textures.release(fallbackLut3D);
    lut = null; fallbackLut2D = null; fallbackLut3D = null; lutGroup = null; activeAtmosphereLuts = null;
  };
  const createIdentityLut = (ctx: PostProcessContext, textures: TextureManager): TextureHandle => {
    const rowBytes = Math.ceil(LUT_SIZE * 4 / LUT_ALIGNED_ROW_BYTES) * LUT_ALIGNED_ROW_BYTES;
    const bytes = new Uint8Array(rowBytes * LUT_SIZE * LUT_SIZE);
    for (let z = 0; z < LUT_SIZE; z++) for (let y = 0; y < LUT_SIZE; y++) for (let x = 0; x < LUT_SIZE; x++) {
      const offset = z * rowBytes * LUT_SIZE + y * rowBytes + x * 4;
      bytes[offset] = Math.round(x * 255 / (LUT_SIZE - 1)); bytes[offset + 1] = Math.round(y * 255 / (LUT_SIZE - 1)); bytes[offset + 2] = Math.round(z * 255 / (LUT_SIZE - 1)); bytes[offset + 3] = 255;
    }
    const identity = uploadHaldLut(textures, ctx.device, { size: LUT_SIZE, bytes, bytesPerRow: rowBytes }, `EP5:${OPTICS_ID}:identity-lut`);
    return identity;
  };
  const requestLut = (url: string | null): void => {
    if (!context || !lut || url === lutUrl) return;
    lutUrl = url;
    lutError = null;
    lutRequestVersion++;
    lutAbort?.abort(); lutAbort = null;
    const version = lutRequestVersion;
    if (!url) {
      const identity = createIdentityLut(context, context.textureManager!);
      const previous = lut; lut = identity; rebuildLutGroup(); context.textureManager!.release(previous);
      return;
    }
    const controller = new AbortController(); lutAbort = controller;
    void decodeHaldLut(url, controller.signal).then(decoded => {
      if (destroyed || version !== lutRequestVersion || !context || !context.textureManager) return;
      const replacement = uploadHaldLut(context.textureManager, context.device, decoded, `EP5:${OPTICS_ID}:lut:${url}`);
      const previous = lut; lut = replacement; rebuildLutGroup(); if (previous) context.textureManager.release(previous);
    }).catch(error => {
      if (controller.signal.aborted || destroyed || version !== lutRequestVersion) return;
      // Keep the last complete texture, then surface one structured error through the EP5 lifecycle boundary.
      lutError = error instanceof GeoForgeError ? error : new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
        'Hald CLUT load failed; keeping the previous LUT.', { id: OPTICS_ID, url }, error instanceof Error ? error : undefined);
    }).finally(() => { if (lutAbort === controller) lutAbort = null; });
  };
  const initialize = async (ctx: PostProcessContext): Promise<void> => {
    const assembler = ctx.shaderAssembler as ShaderAssembler | undefined;
    const cache = ctx.pipelineCache as PipelineCache | undefined;
    const uploader = ctx.uploader as GPUUploader | undefined;
    const textures = ctx.textureManager as TextureManager | undefined;
    if (!assembler || !cache || !uploader || !textures) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe optics pass requires typed GPU services.', { id: OPTICS_ID });
    registerOpticsShaders(assembler);
    pipeline = await cache.getOrCreateAsync({
      shaderVariant: { template: 'globe-optics', projection: 'globe-optics-screen', geometry: 'globe-optics-fullscreen',
        style: 'globe-optics', features: ['optics-frame'] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: ctx.format, depthFormat: null, vertexBuffers: [],
      bindGroupLayouts: [
        { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] },
        { entries: [] }, { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }, { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
          { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
          { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        ] },
      ],
    });
    assertAlive();
    uniforms = uploader.uploadBuffer(data, GPUBufferUsage.UNIFORM, `EP5:${OPTICS_ID}:frame`);
    if (uniforms.size < OPTICS_BYTES) throw new GeoForgeError(GeoForgeErrorCode.BUFFER_OOM,
      'Optics frame uniform allocation is smaller than its ABI.', { id: OPTICS_ID, size: uniforms.size });
    frameGroup = ctx.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms.buffer } }] });
    lut = createIdentityLut(ctx, textures);
    fallbackLut2D = createFallback2D(uploader);
    fallbackLut3D = createFallback3D(uploader);
    lutSampler = ctx.device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' });
    rebuildLutGroup();
    requestLut(getOptions().postprocessing.colorGrading.lutUrl);
  };
  const updateUniforms = (frame: GlobeEffectsFrameContext): void => {
    if (lutError) { const error = lutError; lutError = null; throw error; }
    const effects = getOptions();
    const options = effects.postprocessing;
    const bloom = options.bloom;
    const lens = options.lensFlare;
    data[0] = number('exposureEV', options.exposureEV);
    data[1] = bloom.enabled ? Math.max(0, number('bloomStrength', bloom.strength)) : 0;
    data[2] = Math.max(0, number('bloomThreshold', bloom.threshold));
    data[3] = Math.max(0, number('bloomRadius', bloom.radius));
    data[4] = lens.enabled ? Math.max(0, number('lensStrength', lens.strength)) : 0;
    data[5] = lens.ghosts ? 1 : 0; data[6] = lens.halo ? 1 : 0; data[7] = lens.glare ? 1 : 0;
    data[8] = options.colorGrading.enabled ? 1 : 0;
    data[9] = Math.max(0, Math.min(1, options.colorGrading.strength));
    data[10] = options.toneMapping === 'aces' ? 1 : 0; data[11] = options.dithering ? 1 : 0;
    data[12] = FILTER_MODE[options.filter.mode]; data[13] = Math.max(0, options.filter.radius); data[14] = Math.max(0, options.filter.threshold);
    data[15] = effects.debug.view === 'color' ? 0 : effects.debug.view === 'depth' ? (effects.debug.depthMode === 'raw' ? 1 : 2) : effects.debug.view === 'normal' ? 3 : effects.debug.view === 'velocity' ? 4 : effects.debug.view === 'shadow' ? 5 : effects.debug.view === 'atmosphere-lut' ? 6 : 0;
    let sunX = 0.5; let sunY = 0.5; let visible = 0;
    const sun = frame.celestial.sunPositionECEF;
    const rx = sun[0]! - frame.cameraOriginECEF[0]!; const ry = sun[1]! - frame.cameraOriginECEF[1]!; const rz = sun[2]! - frame.cameraOriginECEF[2]!;
    const m = frame.vpMatrix;
    const clipX = m[0]! * rx + m[4]! * ry + m[8]! * rz + m[12]!;
    const clipY = m[1]! * rx + m[5]! * ry + m[9]! * rz + m[13]!;
    const clipW = m[3]! * rx + m[7]! * ry + m[11]! * rz + m[15]!;
    if (Number.isFinite(clipW) && clipW > 0) { sunX = clipX / clipW * 0.5 + 0.5; sunY = 1 - (clipY / clipW * 0.5 + 0.5); visible = sunX >= 0 && sunX <= 1 && sunY >= 0 && sunY <= 1 ? 1 : 0; }
    data[16] = sunX; data[17] = sunY; data[18] = visible; data[19] = frame.viewport.width / Math.max(frame.viewport.height, 1);
    data[20] = frame.width; data[21] = frame.height; data[22] = LUT_DEBUG_INDEX[effects.debug.lutTexture]; data[23] = Math.max(0, Math.min(1, effects.debug.lutSlice));
    if (activeAtmosphereLuts !== frame.atmosphereLuts) { activeAtmosphereLuts = frame.atmosphereLuts; rebuildLutGroup(); }
    requestLut(options.colorGrading.lutUrl);
    depthView = frame.depth; normalView = frame.normal; velocityView = frame.velocity; inputGroup = null;
  };

  return {
    id: OPTICS_ID, name: 'HDR Optics', order: 40,
    get enabled(): boolean { return enabled; }, set enabled(value: boolean) { enabled = value; if (!value) clearBindings(); },
    setup(ctx: PostProcessContext): Promise<void> {
      assertAlive(); if (context && context !== ctx) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe optics pass cannot change its resource owner.', { id: OPTICS_ID });
      if (setupPromise) return setupPromise; context = ctx;
      setupPromise = initialize(ctx).catch(error => { releaseLutResources(ctx.textureManager); lutSampler = null; context = null; pipeline = null; uniforms = null; frameGroup = null; setupPromise = null; clearBindings();
        throw error instanceof GeoForgeError ? error : new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
          'Globe optics pipeline setup failed.', { id: OPTICS_ID }, error instanceof Error ? error : undefined); });
      return setupPromise;
    },
    destroy(): void { if (destroyed) return; destroyed = true; enabled = false; lutRequestVersion++; lutAbort?.abort(); lutAbort = null; releaseLutResources(context?.textureManager); lutSampler = null; pipeline = null; uniforms = null; frameGroup = null; context = null; setupPromise = null; width = 0; height = 0; clearBindings(); },
    onResize(nextWidth: number, nextHeight: number): void {
      assertAlive(); if (!Number.isSafeInteger(nextWidth) || !Number.isSafeInteger(nextHeight) || nextWidth < 0 || nextHeight < 0)
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid optics pass dimensions.', { id: OPTICS_ID, width: nextWidth, height: nextHeight });
      if (width !== nextWidth || height !== nextHeight) { width = nextWidth; height = nextHeight; clearBindings(); }
    },
    update(frame: GlobeEffectsFrameContext): void {
      assertAlive(); if (!uniforms || !context?.uploader) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe optics pass is not initialized.', { id: OPTICS_ID });
      updateUniforms(frame); context.uploader.writeUniform(uniforms, data);
    },
    execute(encoder: GPUCommandEncoder, color: GPUTextureView, _depth: GPUTextureView, output: GPUTextureView): void {
      assertAlive(); if (!enabled || width === 0 || height === 0) return;
      if (!pipeline || !context || !frameGroup || !lutGroup || !depthView || !normalView || !velocityView) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Await globe optics pass setup before execution.', { id: OPTICS_ID });
      if (color === output) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe optics pass input and output must be distinct.', { id: OPTICS_ID });
      if (input !== color || !inputGroup) { inputGroup = context.device.createBindGroup({ layout: pipeline.getBindGroupLayout(2), entries: [{ binding: 0, resource: color }, { binding: 1, resource: depthView }, { binding: 2, resource: normalView }, { binding: 3, resource: velocityView }] }); input = color; }
      if (!attachment) { attachment = { view: output, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }; descriptor = { label: `EP5:${OPTICS_ID}`, colorAttachments: [attachment] }; }
      else attachment.view = output;
      const pass = encoder.beginRenderPass(descriptor!);
      try { pass.setPipeline(pipeline); pass.setBindGroup(0, frameGroup); pass.setBindGroup(2, inputGroup); pass.setBindGroup(3, lutGroup); pass.setViewport(0, 0, width, height, 0, 1); pass.setScissorRect(0, 0, width, height); pass.draw(3); }
      finally { pass.end(); }
    },
    setUniform(name: string, value: number | readonly number[]): void {
      assertAlive(); const allowed = ['exposureEV', 'bloomStrength', 'bloomThreshold', 'bloomRadius', 'lensStrength'];
      if (!allowed.includes(name) || typeof value !== 'number' || !Number.isFinite(value)) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Unknown or invalid globe optics uniform.', { id: OPTICS_ID, name, value });
      overrides.set(name, value);
    },
    getUniform(name: string): number | readonly number[] | undefined { return overrides.get(name); },
    setEnabled(value: boolean): void { assertAlive(); if (typeof value !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe optics enabled state must be boolean.', { id: OPTICS_ID, value }); enabled = value; if (!value) clearBindings(); },
  };
}
