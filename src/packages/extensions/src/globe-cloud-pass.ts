/** EP5 built-in volumetric cloud compositor for Globe3D. */
import { writeAtmosphereAltitudeCorrection } from '../../core/src/geo/atmosphere-origin.ts';
import type { GlobeEffectsFrameContext } from '../../core/src/types/globe-effects-frame.ts';
import type { CloudLayerOptions, GlobeEffectsOptions, GlobeEffectsQuality } from '../../core/src/types/globe-effects.ts';
import type { TemporalHistoryTextureSpec } from '../../core/src/types/temporal-history.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { registerCloudShaders } from '../../gpu/src/index.ts';
import type { BufferHandle, GPUUploader, PipelineCache, ShaderAssembler, TextureHandle, TextureManager } from '../../gpu/src/index.ts';
import type { PostProcessContext, PostProcessIntermediateTextureSpec, PostProcessPass } from './custom-postprocess.ts';

const CLOUD_ID = 'globe-clouds';
const CLOUD_UNIFORM_FLOATS = 144;
const CLOUD_UNIFORM_BYTES = CLOUD_UNIFORM_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const EARTH_RADIUS_METRES = 6360000;
const QUALITY_SAMPLES: Readonly<Record<GlobeEffectsQuality, number>> = Object.freeze({ low: 48, medium: 96, high: 192 });
const QUALITY_LIGHT_SAMPLES: Readonly<Record<GlobeEffectsQuality, number>> = Object.freeze({ low: 4, medium: 8, high: 16 });
const CLOUD_SHAPE_SIZE = 128;
const CLOUD_SHAPE_DETAIL_SIZE = 32;
const CLOUD_WEATHER_SIZE = 512;
const CLOUD_TURBULENCE_SIZE = 128;
const CLOUD_ORBITAL_WEATHER_WIDTH = 2048;
const CLOUD_ORBITAL_WEATHER_HEIGHT = 1024;
// Medium quality follows the reference temporal-upscale path: primary cloud
// integration runs at half edge scale, then resolves against the full scene.
const CLOUD_PRIMARY_SCALE = 0.5;
const CLOUD_HISTORY_SCALE = 0.5;
// The reference cloud effect renders its Beer shadow map below the main
// resolution; matching that scale keeps the extra light-transport pass within
// the effects budget while the full-resolution compositor filters the result.
const CLOUD_SHADOW_SCALE = 0.5;
// Keep the animated texture offset in a Float32-safe cycle. A discontinuous
// simulation jump invalidates history, while ordinary frames remain continuous.
const CLOUD_WIND_TIME_WRAP_MS = 65_536_000;
const CLOUD_HISTORY_EMPTY_DISTANCE = 60000;
const CLOUD_CHANNEL_INDEX: Readonly<Record<CloudLayerOptions['channel'], number>> = Object.freeze({ r: 0, g: 1, b: 2, a: 3 });
const CLOUD_HISTORY: readonly TemporalHistoryTextureSpec[] = Object.freeze([
  Object.freeze({ name: 'color', format: 'rgba16float' as const, scale: CLOUD_HISTORY_SCALE }),
  Object.freeze({ name: 'transmission', format: 'r16float' as const, scale: CLOUD_HISTORY_SCALE }),
  Object.freeze({ name: 'distance', format: 'r16float' as const, scale: CLOUD_HISTORY_SCALE }),
]);
const CLOUD_INTERMEDIATES: readonly PostProcessIntermediateTextureSpec[] = Object.freeze([
  Object.freeze({ name: 'primaryColor', format: 'rgba16float' as const, scale: CLOUD_PRIMARY_SCALE }),
  Object.freeze({ name: 'primaryTransmission', format: 'r16float' as const, scale: CLOUD_PRIMARY_SCALE }),
  Object.freeze({ name: 'primaryDistance', format: 'r16float' as const, scale: CLOUD_PRIMARY_SCALE }),
  Object.freeze({ name: 'shadow0', format: 'r16float' as const, scale: CLOUD_SHADOW_SCALE }),
  Object.freeze({ name: 'shadow1', format: 'r16float' as const, scale: CLOUD_SHADOW_SCALE }),
  Object.freeze({ name: 'shadow2', format: 'r16float' as const, scale: CLOUD_SHADOW_SCALE }),
]);

/** Offline cloud assets copied from the reference package and served by the application. */
export interface GlobeCloudAssetUrls {
  /** 512x512 RGBA local weather coverage map. */
  readonly localWeather: string;
  /** 128^3 single-channel shape volume. */
  readonly shape: string;
  /** 32^3 single-channel detail volume. */
  readonly shapeDetail: string;
  /** 128x128 RGBA curl/turbulence map. */
  readonly turbulence: string;
  /** 2048x1024 global cloud coverage used only for orbital-distance volume LOD. */
  readonly orbitalWeather: string;
}

const DEFAULT_CLOUD_ASSETS: GlobeCloudAssetUrls = Object.freeze({
  localWeather: '/3d-effects/clouds/local_weather.png',
  shape: '/3d-effects/clouds/shape.bin',
  shapeDetail: '/3d-effects/clouds/shape_detail.bin',
  turbulence: '/3d-effects/clouds/turbulence.png',
  orbitalWeather: '/3d-effects/clouds/orbital_clouds.webp',
});

/** Return the bounded ray-march budget used by a requested effects quality.
 * @param quality Requested quality.
 * @returns Main and light sample counts.
 * @stability experimental
 * @example getCloudQualityBudget('medium').samples === 96;
 */
export function getCloudQualityBudget(quality: GlobeEffectsQuality): Readonly<{ samples: number; lightSamples: number }> {
  const normalized = quality === 'low' || quality === 'high' ? quality : 'medium';
  return Object.freeze({ samples: QUALITY_SAMPLES[normalized], lightSamples: QUALITY_LIGHT_SAMPLES[normalized] });
}

/** Convert one validated layer's SI dimensions to the kilometre ABI used by WGSL.
 * @param layer Normalized cloud layer.
 * @returns Four packed values: bottom altitude, thickness, density and coverage.
 * @stability internal
 * @example cloudLayerToKm(layer);
 */
export function cloudLayerToKm(layer: CloudLayerOptions): readonly [number, number, number, number] {
  return [layer.altitude * 0.001, layer.height * 0.001, layer.densityScale, layer.coverageScale];
}

/** Pack one reference-compatible layer into the four vec4 rows consumed by WGSL.
 * @param layer Normalized cloud layer.
 * @returns Layer, shape, density-profile and weather rows.
 * @stability internal
 * @example cloudLayerToUniformRows(layer).weather[1] === 0;
 */
export function cloudLayerToUniformRows(layer: CloudLayerOptions): Readonly<{
  readonly layer: readonly [number, number, number, number];
  readonly shape: readonly [number, number, number, number];
  readonly profile: readonly [number, number, number, number];
  readonly weather: readonly [number, number, number, number];
}> {
  const shape = [layer.shapeAmount, layer.shapeDetailAmount, layer.weatherExponent, layer.shapeAlteringBias] as const;
  const profile = [layer.densityProfile.expTerm, layer.densityProfile.exponent, layer.densityProfile.linearTerm, layer.densityProfile.constantTerm] as const;
  const weather = [layer.coverageFilterWidth, CLOUD_CHANNEL_INDEX[layer.channel], 0, 0] as const;
  return Object.freeze({
    layer: cloudLayerToKm(layer),
    shape,
    profile,
    weather,
  });
}

/** Create a complete, resource-scoped procedural cloud pass.
 * @param getOptions Reads the immutable effects snapshot for each borrowed frame.
 * @param assetUrls Offline asset URLs; defaults to the bundled `/3d-effects/clouds` set.
 * @returns EP5 pass instance.
 * @stability experimental
 * @example registry.registerPostProcess(CLOUD_ID, () => createGlobeCloudPass(() => effects.current));
 */
export function createGlobeCloudPass(getOptions: () => GlobeEffectsOptions,
  assetUrls: GlobeCloudAssetUrls = DEFAULT_CLOUD_ASSETS): PostProcessPass {
  let context: PostProcessContext | null = null;
  let textureManager: TextureManager | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let resolvePipeline: GPURenderPipeline | null = null;
  let historyPipeline: GPURenderPipeline | null = null;
  let shadowPipeline: GPURenderPipeline | null = null;
  let uniforms: BufferHandle | null = null;
  let frameGroup: GPUBindGroup | null = null;
  let setupPromise: Promise<void> | null = null;
  let destroyed = false;
  let enabled = true;
  let width = 0;
  let height = 0;
  let inputColor: GPUTextureView | null = null;
  let inputDepth: GPUTextureView | null = null;
  let inputShadows: readonly [GPUTextureView, GPUTextureView, GPUTextureView] | null = null;
  let inputGroup: GPUBindGroup | null = null;
  let resolveInputs: readonly [GPUTextureView, GPUTextureView, GPUTextureView] | null = null;
  let resolveGroup: GPUBindGroup | null = null;
  let shadowColor: GPUTextureView | null = null;
  let shadowDepth: GPUTextureView | null = null;
  let shadowInputGroup: GPUBindGroup | null = null;
  let attachment: GPURenderPassColorAttachment | null = null;
  let transmissionOutputAttachment: GPURenderPassColorAttachment | null = null;
  let distanceOutputAttachment: GPURenderPassColorAttachment | null = null;
  let descriptor: GPURenderPassDescriptor | null = null;
  let shadowAttachments: [GPURenderPassColorAttachment, GPURenderPassColorAttachment, GPURenderPassColorAttachment] | null = null;
  let shadowDescriptor: GPURenderPassDescriptor | null = null;
  let resolveAttachment: GPURenderPassColorAttachment | null = null;
  let resolveDescriptor: GPURenderPassDescriptor | null = null;
  let historyAttachment: GPURenderPassColorAttachment | null = null;
  let historyTransmissionAttachment: GPURenderPassColorAttachment | null = null;
  let historyDistanceAttachment: GPURenderPassColorAttachment | null = null;
  let historyDescriptor: GPURenderPassDescriptor | null = null;
  let sampler: GPUSampler | null = null;
  let assetGroup: GPUBindGroup | null = null;
  let assetHistory: GPUTextureView | null = null;
  let historyInput: readonly [GPUTextureView, GPUTextureView, GPUTextureView] | null = null;
  let historyGroup: GPUBindGroup | null = null;
  let assets: { weather: TextureHandle; shape: TextureHandle; detail: TextureHandle; turbulence: TextureHandle; orbital: TextureHandle } | null = null;
  const data = new Float32Array(CLOUD_UNIFORM_FLOATS);
  const correction = new Float64Array(3);
  const previousCorrection = new Float64Array(3);
  const currentWindKm = new Float64Array(3);
  const previousWindKm = new Float64Array(3);
  let previousWindValid = false;
  const overrides = new Map<string, number | readonly number[]>();

  const assertAlive = (): void => {
    if (destroyed || context?.signal?.aborted) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Globe cloud pass is destroyed or cancelled.', { id: CLOUD_ID });
  };
  const clearBindings = (): void => {
    inputColor = null; inputDepth = null; inputShadows = null; inputGroup = null; resolveInputs = null; resolveGroup = null;
    shadowColor = null; shadowDepth = null; shadowInputGroup = null;
    attachment = null; transmissionOutputAttachment = null; distanceOutputAttachment = null; descriptor = null; shadowAttachments = null; shadowDescriptor = null;
    resolveAttachment = null; resolveDescriptor = null;
    assetGroup = null; assetHistory = null; historyInput = null; historyGroup = null; historyAttachment = null; historyTransmissionAttachment = null; historyDistanceAttachment = null; historyDescriptor = null;
  };
  const releaseAssets = (): void => {
    if (!assets || !textureManager) { assets = null; assetGroup = null; assetHistory = null; return; }
    for (const texture of Object.values(assets)) textureManager.release(texture);
    assets = null; assetGroup = null; assetHistory = null;
  };
  const fetchResponse = async (url: string, signal: AbortSignal): Promise<Response> => {
    let response: Response;
    try { response = await fetch(url, { signal }); }
    catch (cause) { throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Cloud asset request failed.', { id: CLOUD_ID, url }, cause instanceof Error ? cause : undefined); }
    if (!response.ok) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
      'Cloud asset request returned a non-success status.', { id: CLOUD_ID, url, status: response.status });
    return response;
  };
  const mipLevels = (width: number, height: number): number => Math.floor(Math.log2(Math.max(width, height))) + 1;
  const loadImage = async (url: string, expectedWidth: number, expectedHeight: number,
    label: string, ctx: PostProcessContext): Promise<TextureHandle> => {
    const response = await fetchResponse(url, ctx.signal ?? new AbortController().signal);
    let bitmap: ImageBitmap | null = null;
    let handle: TextureHandle | null = null;
    try {
      if (typeof createImageBitmap !== 'function') throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
        'Cloud image decoding is unavailable in this runtime.', { id: CLOUD_ID, url });
      bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      assertAlive();
      if (bitmap.width !== expectedWidth || bitmap.height !== expectedHeight) throw new GeoForgeError(
        GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Cloud image dimensions do not match the manifest.',
        { id: CLOUD_ID, url, expectedWidth, expectedHeight, width: bitmap.width, height: bitmap.height });
      handle = ctx.uploader!.uploadTexture(bitmap, { format: 'rgba8unorm', mipLevelCount: mipLevels(bitmap.width, bitmap.height),
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST, label });
      ctx.uploader!.generateMipmaps(handle);
      return handle;
    } catch (cause) {
      if (handle) ctx.textureManager!.release(handle);
      throw cause instanceof GeoForgeError ? cause : new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
        'Cloud image decode or upload failed.', { id: CLOUD_ID, url }, cause instanceof Error ? cause : undefined);
    } finally { bitmap?.close(); }
  };
  const loadVolume = async (url: string, size: number, label: string, ctx: PostProcessContext): Promise<TextureHandle> => {
    const response = await fetchResponse(url, ctx.signal ?? new AbortController().signal);
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await response.arrayBuffer()); }
    catch (cause) { throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Cloud volume read failed.', { id: CLOUD_ID, url }, cause instanceof Error ? cause : undefined); }
    assertAlive();
    const expectedBytes = size * size * size;
    if (bytes.byteLength !== expectedBytes) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
      'Cloud volume byte length does not match the manifest.', { id: CLOUD_ID, url, expectedBytes, actualBytes: bytes.byteLength });
    try { return ctx.uploader!.uploadTexture3DFromBuffer(bytes, size, size, size, { format: 'r8unorm', label }); }
    catch (cause) {
      throw cause instanceof GeoForgeError ? cause : new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED,
        'Cloud volume upload failed.', { id: CLOUD_ID, url }, cause instanceof Error ? cause : undefined);
    }
  };
  const loadAssets = async (ctx: PostProcessContext): Promise<void> => {
    const loaded: TextureHandle[] = [];
    try {
      const weather = await loadImage(assetUrls.localWeather, CLOUD_WEATHER_SIZE, CLOUD_WEATHER_SIZE, `EP5:${CLOUD_ID}:weather`, ctx); loaded.push(weather);
      const shape = await loadVolume(assetUrls.shape, CLOUD_SHAPE_SIZE, `EP5:${CLOUD_ID}:shape`, ctx); loaded.push(shape);
      const detail = await loadVolume(assetUrls.shapeDetail, CLOUD_SHAPE_DETAIL_SIZE, `EP5:${CLOUD_ID}:detail`, ctx); loaded.push(detail);
      const turbulence = await loadImage(assetUrls.turbulence, CLOUD_TURBULENCE_SIZE, CLOUD_TURBULENCE_SIZE, `EP5:${CLOUD_ID}:turbulence`, ctx); loaded.push(turbulence);
      const orbital = await loadImage(assetUrls.orbitalWeather, CLOUD_ORBITAL_WEATHER_WIDTH, CLOUD_ORBITAL_WEATHER_HEIGHT, `EP5:${CLOUD_ID}:orbital-weather`, ctx); loaded.push(orbital);
      assets = { weather, shape, detail, turbulence, orbital };
    } catch (cause) {
      for (const texture of loaded) ctx.textureManager!.release(texture);
      throw cause;
    }
  };
  const initialize = async (ctx: PostProcessContext): Promise<void> => {
    const assembler = ctx.shaderAssembler as ShaderAssembler | undefined;
    const cache = ctx.pipelineCache as PipelineCache | undefined;
    const uploader = ctx.uploader as GPUUploader | undefined;
    const textures = ctx.textureManager as TextureManager | undefined;
    if (!assembler || !cache || !uploader || !textures || !ctx.temporalHistory) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe cloud pass requires typed GPU services and temporal history.', { id: CLOUD_ID });
    textureManager = textures;
    registerCloudShaders(assembler);
    const compiled = await cache.getOrCreateAsync({
      shaderVariant: { template: 'globe-clouds', projection: 'globe-cloud-screen', geometry: 'globe-cloud-fullscreen',
        style: 'globe-clouds', features: ['cloud-frame'] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: ctx.format, depthFormat: null, vertexBuffers: [],
      colorTargets: [{ format: ctx.format }, { format: 'r16float' }, { format: 'r16float' }],
      bindGroupLayouts: [
        { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] },
        { entries: [] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        ] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
          { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
          { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        ] },
      ],
    });
    const resolveCompiled = await cache.getOrCreateAsync({
      shaderVariant: { template: 'globe-cloud-resolve', projection: 'globe-cloud-screen', geometry: 'globe-cloud-fullscreen',
        style: 'globe-cloud-resolve', features: [] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: ctx.format, depthFormat: null, vertexBuffers: [],
      colorTargets: [{ format: ctx.format }],
      bindGroupLayouts: [
        { entries: [] },
        { entries: [] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        ] },
        { entries: [] },
      ],
    });
    const shadowCompiled = await cache.getOrCreateAsync({
      shaderVariant: { template: 'globe-cloud-shadow', projection: 'globe-cloud-screen', geometry: 'globe-cloud-fullscreen',
        style: 'globe-clouds', features: ['cloud-frame'] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: 'r16float', depthFormat: null, vertexBuffers: [],
      colorTargets: [{ format: 'r16float' }, { format: 'r16float' }, { format: 'r16float' }],
      bindGroupLayouts: [
        { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] },
        { entries: [] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        ] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
          { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
          { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        ] },
      ],
    });
    const historyCompiled = await cache.getOrCreateAsync({
      shaderVariant: { template: 'globe-cloud-history', projection: 'globe-cloud-screen', geometry: 'globe-cloud-fullscreen',
        style: 'globe-cloud-history', features: [] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: 'rgba16float', depthFormat: null, vertexBuffers: [],
      colorTargets: [{ format: 'rgba16float' }, { format: 'r16float' }, { format: 'r16float' }],
      bindGroupLayouts: [
        { entries: [] },
        { entries: [] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        ] },
        { entries: [] },
      ],
    });
    assertAlive();
    pipeline = compiled;
    resolvePipeline = resolveCompiled;
    shadowPipeline = shadowCompiled;
    historyPipeline = historyCompiled;
    uniforms = uploader.uploadBuffer(data, GPUBufferUsage.UNIFORM, `EP5:${CLOUD_ID}:frame`);
    if (uniforms.size < CLOUD_UNIFORM_BYTES) throw new GeoForgeError(GeoForgeErrorCode.BUFFER_OOM,
      'Cloud frame uniform allocation is smaller than its ABI.', { id: CLOUD_ID, size: uniforms.size });
    frameGroup = ctx.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms.buffer } }] });
    sampler = ctx.device.createSampler({ label: `EP5:${CLOUD_ID}:sampler`, magFilter: 'linear', minFilter: 'linear',
      mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' });
    await loadAssets(ctx);
    assertAlive();
  };
  /** Return the cloud asset group for the current previous-history bank.
   * @param previousHistory Previous cloud color history supplied by the EP5 host.
   * @returns Reusable bind group matching the current history view.
   * @example pass.setBindGroup(3, assetGroupFor(history.previous('color')));
   */
  const assetGroupFor = (previousHistory: GPUTextureView, previousTransmission: GPUTextureView, previousDistance: GPUTextureView): GPUBindGroup => {
    if (assetGroup && assetHistory === previousHistory) return assetGroup;
    if (!context || !pipeline || !sampler || !assets) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe cloud asset bindings are unavailable.', { id: CLOUD_ID });
    assetGroup = context.device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [
      { binding: 0, resource: sampler }, { binding: 1, resource: assets.weather.view }, { binding: 2, resource: assets.shape.view },
      { binding: 3, resource: assets.detail.view }, { binding: 4, resource: assets.turbulence.view },
      { binding: 5, resource: assets.orbital.view }, { binding: 6, resource: previousHistory },
      { binding: 7, resource: previousTransmission }, { binding: 8, resource: previousDistance },
    ] });
    assetHistory = previousHistory;
    return assetGroup;
  };
  /** Return the full-resolution resolve bindings for the current primary cloud buffers.
   * @param primaryColor Low-resolution HDR cloud composite.
   * @param primaryTransmission Low-resolution cloud transmission.
   * @param sceneColor Full-resolution unmodified scene color.
   * @returns Reusable resolve bind group.
   * @example resolveGroupFor(primaryColor, primaryTransmission, sceneColor);
   */
  const resolveGroupFor = (primaryColor: GPUTextureView, primaryTransmission: GPUTextureView,
    sceneColor: GPUTextureView): GPUBindGroup => {
    if (resolveGroup && resolveInputs?.[0] === primaryColor && resolveInputs[1] === primaryTransmission && resolveInputs[2] === sceneColor)
      return resolveGroup;
    if (!context || !resolvePipeline) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe cloud resolve pipeline is unavailable.', { id: CLOUD_ID });
    resolveGroup = context.device.createBindGroup({ layout: resolvePipeline.getBindGroupLayout(2), entries: [
      { binding: 0, resource: primaryColor }, { binding: 1, resource: primaryTransmission }, { binding: 2, resource: sceneColor },
    ] });
    resolveInputs = [primaryColor, primaryTransmission, sceneColor];
    return resolveGroup;
  };
  /** Return the downsample input group for the current full-resolution cloud output.
   * @param source HDR cloud-composited output view.
   * @returns Reusable bind group matching the current source view.
   * @example pass.setBindGroup(2, historyGroupFor(output));
   */
  const historyGroupFor = (source: GPUTextureView, transmission: GPUTextureView, distance: GPUTextureView): GPUBindGroup => {
    if (historyGroup && historyInput?.[0] === source && historyInput[1] === transmission && historyInput[2] === distance) return historyGroup;
    if (!context || !historyPipeline) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe cloud history pipeline is unavailable.', { id: CLOUD_ID });
    historyGroup = context.device.createBindGroup({ layout: historyPipeline.getBindGroupLayout(2), entries: [
      { binding: 0, resource: source }, { binding: 1, resource: transmission }, { binding: 2, resource: distance },
    ] });
    historyInput = [source, transmission, distance];
    return historyGroup;
  };
  /** Downsample the just-composited cloud result into the pass-owned half-resolution history.
   * @param encoder Active frame command encoder.
   * @param source Full-resolution cloud output.
   * @param transmission Full-resolution transmission intermediate.
   * @param distance Full-resolution front-distance intermediate.
   * @param destinations Current temporal-history bank to populate completely.
   * @returns No value.
   * @example encodeHistory(encoder, output, transmission, distance, history.current('color'), history.current('transmission'), history.current('distance'));
   */
  const encodeHistory = (encoder: GPUCommandEncoder, source: GPUTextureView, transmission: GPUTextureView, distance: GPUTextureView,
    destination: GPUTextureView, transmissionDestination: GPUTextureView, distanceDestination: GPUTextureView): void => {
    const group = historyGroupFor(source, transmission, distance);
    const historyWidth = Math.max(1, Math.ceil(width * CLOUD_HISTORY_SCALE));
    const historyHeight = Math.max(1, Math.ceil(height * CLOUD_HISTORY_SCALE));
    if (!historyAttachment) {
      historyAttachment = { view: destination, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] };
      historyTransmissionAttachment = { view: transmissionDestination, loadOp: 'clear', storeOp: 'store', clearValue: [1, 0, 0, 0] };
      historyDistanceAttachment = { view: distanceDestination, loadOp: 'clear', storeOp: 'store', clearValue: [CLOUD_HISTORY_EMPTY_DISTANCE, 0, 0, 0] };
      historyDescriptor = { label: `EP5:${CLOUD_ID}:history`, colorAttachments: [historyAttachment, historyTransmissionAttachment, historyDistanceAttachment] };
    } else {
      historyAttachment.view = destination;
      historyTransmissionAttachment!.view = transmissionDestination;
      historyDistanceAttachment!.view = distanceDestination;
    }
    const pass = encoder.beginRenderPass(historyDescriptor!);
    try {
      pass.setPipeline(historyPipeline!); pass.setBindGroup(2, group);
      pass.setViewport(0, 0, historyWidth, historyHeight, 0, 1); pass.setScissorRect(0, 0, historyWidth, historyHeight); pass.draw(3);
    } finally { pass.end(); }
  };
  const applyNumber = (name: string, fallback: number): number => {
    const value = overrides.get(name);
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  const updateUniforms = (frame: GlobeEffectsFrameContext): void => {
    const options = getOptions();
    const quality = getCloudQualityBudget(options.quality);
    const layers = options.clouds.layers;
    data.set(frame.inverseVPMatrix as Float64Array, 0);
    writeAtmosphereAltitudeCorrection(correction, frame.cameraOriginECEF, EARTH_RADIUS_METRES);
    for (let i = 0; i < 3; i++) {
      data[16 + i] = (frame.cameraOriginECEF[i]! + correction[i]!) * 0.001;
      data[20 + i] = frame.celestial.sunDirectionECEF[i]!;
    }
    data[19] = 1;
    // Pack the independent cloud-shadow and light-shaft switches into the spare W lane:
    // bit 0 gates terrain transmission, bit 1 enables the forward-scattering beam.
    data[23] = (options.enabled && options.shadows.enabled && options.shadows.clouds ? 1 : 0)
      + (options.clouds.lightShafts ? 2 : 0);
    data[24] = Math.max(0, Math.min(1, applyNumber('coverage', options.clouds.coverage)));
    const windDirection = applyNumber('windDirection', options.clouds.windDirection);
    const windSpeedKmPerSecond = Math.max(0, applyNumber('windSpeed', options.clouds.windSpeed) * 0.001);
    const windTimeSeconds = ((frame.simulationTimeMs % CLOUD_WIND_TIME_WRAP_MS) + CLOUD_WIND_TIME_WRAP_MS)
      % CLOUD_WIND_TIME_WRAP_MS * 0.001;
    data[25] = windDirection;
    data[26] = windSpeedKmPerSecond;
    data[27] = windTimeSeconds;
    data[28] = Math.min(4, layers.length);
    data[29] = quality.samples;
    data[30] = quality.lightSamples;
    data[31] = options.fog.enabled ? Math.max(0, options.fog.density) * 1000 : 0;
    data[32] = frame.width; data[33] = frame.height; data[34] = frame.jitter[0]!; data[35] = frame.jitter[1]!;
    data.fill(0, 36);
    for (let i = 0; i < Math.min(4, layers.length); i++) {
      const packed = cloudLayerToUniformRows(layers[i]!);
      data.set(packed.layer, 36 + i * 4);
      data.set(packed.shape, 52 + i * 4);
      data.set(packed.profile, 68 + i * 4);
      data.set(packed.weather, 84 + i * 4);
    }
    data[100] = frame.frameIndex % 1024;
    data[101] = context?.temporalHistory?.valid && frame.historyValid ? 1 : 0;
    data[102] = CLOUD_PRIMARY_SCALE;
    for (let i = 0; i < 3; i++) data[104 + i] = correction[i]! * 0.001;
    data.set(frame.previousVPMatrix as Float64Array, 108);
    writeAtmosphereAltitudeCorrection(previousCorrection, frame.previousCameraOriginECEF, EARTH_RADIUS_METRES);
    for (let i = 0; i < 3; i++) {
      data[124 + i] = (frame.previousCameraOriginECEF[i]! + previousCorrection[i]!) * 0.001;
    }
    const windDistance = windSpeedKmPerSecond * windTimeSeconds;
    currentWindKm[0] = Math.cos(windDirection) * windDistance;
    currentWindKm[1] = 0;
    currentWindKm[2] = Math.sin(windDirection) * windDistance;
    const historyUsable = previousWindValid && frame.historyValid && frame.historyInvalidation === null;
    if (!historyUsable) previousWindKm.set(currentWindKm);
    for (let i = 0; i < 3; i++) data[128 + i] = previousWindKm[i]!;
    data[131] = 0;
    // Build stable local sun-space footprints around the camera's geodetic
    // ground point. The shadow pass projects every cascade independently of
    // the camera raster, while receivers select the finest valid footprint.
    const correctedX = (frame.cameraOriginECEF[0]! + correction[0]!) * 0.001;
    const correctedY = (frame.cameraOriginECEF[1]! + correction[1]!) * 0.001;
    const correctedZ = (frame.cameraOriginECEF[2]! + correction[2]!) * 0.001;
    const correctedRadius = Math.hypot(correctedX, correctedY, correctedZ);
    const centerScale = EARTH_RADIUS_METRES * 0.001 / Math.max(correctedRadius, EARTH_RADIUS_METRES * 0.001);
    const centerX = correctedX * centerScale;
    const centerY = correctedY * centerScale;
    const centerZ = correctedZ * centerScale;
    const baseExtent = Math.max(20, Math.min(200, frame.camera.altitude * 0.04 + 20));
    const cascadeExtents = [Math.max(8, baseExtent * 0.25), baseExtent, Math.min(800, baseExtent * 4)] as const;
    for (let i = 0; i < cascadeExtents.length; i++) {
      const offset = 132 + i * 4;
      data[offset] = centerX; data[offset + 1] = centerY; data[offset + 2] = centerZ;
      data[offset + 3] = cascadeExtents[i]!;
    }
    previousWindKm.set(currentWindKm);
    previousWindValid = true;
  };

  return {
    id: CLOUD_ID,
    name: 'Volumetric Clouds',
    order: 20,
    intermediateTextures: CLOUD_INTERMEDIATES,
    historyTextures: CLOUD_HISTORY,
    get enabled(): boolean { return enabled; },
    set enabled(value: boolean) { enabled = value; if (!value) clearBindings(); },
    setup(ctx: PostProcessContext): Promise<void> {
      assertAlive();
      if (context && context !== ctx) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud pass cannot change its resource owner.', { id: CLOUD_ID });
      if (setupPromise) return setupPromise;
      context = ctx;
      setupPromise = initialize(ctx).catch(error => {
        releaseAssets(); context = null; textureManager = null; pipeline = null; resolvePipeline = null; shadowPipeline = null; historyPipeline = null; uniforms = null; frameGroup = null; sampler = null; assetGroup = null; assetHistory = null; setupPromise = null; clearBindings();
        throw error instanceof GeoForgeError ? error : new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
          'Globe cloud pipeline setup failed.', { id: CLOUD_ID }, error instanceof Error ? error : undefined);
      });
      return setupPromise;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true; enabled = false; releaseAssets(); pipeline = null; resolvePipeline = null; shadowPipeline = null; historyPipeline = null; uniforms = null; frameGroup = null; sampler = null; assetGroup = null; assetHistory = null; textureManager = null; context = null; setupPromise = null;
      width = 0; height = 0; clearBindings();
    },
    onResize(nextWidth: number, nextHeight: number): void {
      assertAlive();
      if (!Number.isSafeInteger(nextWidth) || !Number.isSafeInteger(nextHeight) || nextWidth < 0 || nextHeight < 0)
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid cloud pass dimensions.',
          { id: CLOUD_ID, width: nextWidth, height: nextHeight });
      if (width !== nextWidth || height !== nextHeight) { width = nextWidth; height = nextHeight; clearBindings(); }
    },
    update(frame: GlobeEffectsFrameContext): void {
      assertAlive();
      if (!uniforms || !context?.uploader) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud pass is not initialized.', { id: CLOUD_ID });
      updateUniforms(frame);
      context.uploader.writeUniform(uniforms, data);
    },
    execute(encoder: GPUCommandEncoder, color: GPUTextureView, depth: GPUTextureView, output: GPUTextureView): void {
      assertAlive();
      if (!enabled || width === 0 || height === 0) return;
      const history = context?.temporalHistory;
      if (!pipeline || !resolvePipeline || !shadowPipeline || !historyPipeline || !context || !uniforms || !history) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Await globe cloud pass setup before execution.', { id: CLOUD_ID });
      if (color === output) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud pass input and output must be distinct.', { id: CLOUD_ID });
      if (!context.getIntermediateTexture) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud pass requires reduced-resolution primary intermediates.', { id: CLOUD_ID });
      const primaryColorIntermediate = context.getIntermediateTexture('primaryColor');
      const primaryTransmissionIntermediate = context.getIntermediateTexture('primaryTransmission');
      const primaryDistanceIntermediate = context.getIntermediateTexture('primaryDistance');
      const shadowIntermediate0 = context.getIntermediateTexture('shadow0');
      const shadowIntermediate1 = context.getIntermediateTexture('shadow1');
      const shadowIntermediate2 = context.getIntermediateTexture('shadow2');
      const currentAssets = assetGroupFor(history.previous('color'), history.previous('transmission'), history.previous('distance'));
      if (inputColor !== color || inputDepth !== depth || inputShadows?.[0] !== shadowIntermediate0
        || inputShadows?.[1] !== shadowIntermediate1 || inputShadows?.[2] !== shadowIntermediate2 || !inputGroup) {
        inputGroup = context.device.createBindGroup({ layout: pipeline.getBindGroupLayout(2), entries: [
          { binding: 0, resource: color }, { binding: 1, resource: depth },
          { binding: 2, resource: shadowIntermediate0 }, { binding: 3, resource: shadowIntermediate1 }, { binding: 4, resource: shadowIntermediate2 },
        ] });
        inputColor = color; inputDepth = depth; inputShadows = [shadowIntermediate0, shadowIntermediate1, shadowIntermediate2];
      }
      if (shadowColor !== color || shadowDepth !== depth || !shadowInputGroup) {
        shadowInputGroup = context.device.createBindGroup({ layout: shadowPipeline.getBindGroupLayout(2), entries: [
          { binding: 0, resource: color }, { binding: 1, resource: depth },
          // The shadow shader only writes the Beer map, but its shared style
          // module keeps the color binding in the fixed group ABI.
          { binding: 2, resource: color },
          { binding: 3, resource: color }, { binding: 4, resource: color },
        ] });
        shadowColor = color; shadowDepth = depth;
      }
      if (!attachment) {
        attachment = { view: primaryColorIntermediate, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] };
        transmissionOutputAttachment = { view: primaryTransmissionIntermediate, loadOp: 'clear', storeOp: 'store', clearValue: [1, 0, 0, 0] };
        distanceOutputAttachment = { view: primaryDistanceIntermediate, loadOp: 'clear', storeOp: 'store', clearValue: [CLOUD_HISTORY_EMPTY_DISTANCE, 0, 0, 0] };
        descriptor = { label: `EP5:${CLOUD_ID}:primary`, colorAttachments: [attachment, transmissionOutputAttachment, distanceOutputAttachment] };
      } else {
        attachment.view = primaryColorIntermediate;
        transmissionOutputAttachment!.view = primaryTransmissionIntermediate;
        distanceOutputAttachment!.view = primaryDistanceIntermediate;
      }
      const shadowWidth = Math.max(1, Math.ceil(width * CLOUD_SHADOW_SCALE));
      const shadowHeight = Math.max(1, Math.ceil(height * CLOUD_SHADOW_SCALE));
      if (!shadowAttachments) {
        shadowAttachments = [
          { view: shadowIntermediate0, loadOp: 'clear', storeOp: 'store', clearValue: [1, 0, 0, 0] },
          { view: shadowIntermediate1, loadOp: 'clear', storeOp: 'store', clearValue: [1, 0, 0, 0] },
          { view: shadowIntermediate2, loadOp: 'clear', storeOp: 'store', clearValue: [1, 0, 0, 0] },
        ];
        shadowDescriptor = { label: `EP5:${CLOUD_ID}:shadow`, colorAttachments: shadowAttachments };
      } else {
        shadowAttachments[0]!.view = shadowIntermediate0;
        shadowAttachments[1]!.view = shadowIntermediate1;
        shadowAttachments[2]!.view = shadowIntermediate2;
      }
      const shadowPass = encoder.beginRenderPass(shadowDescriptor!);
      try {
        shadowPass.setPipeline(shadowPipeline);
        shadowPass.setBindGroup(0, frameGroup!);
        shadowPass.setBindGroup(2, shadowInputGroup!);
        shadowPass.setBindGroup(3, currentAssets);
        shadowPass.setViewport(0, 0, shadowWidth, shadowHeight, 0, 1);
        shadowPass.setScissorRect(0, 0, shadowWidth, shadowHeight);
        shadowPass.draw(3);
      } finally { shadowPass.end(); }
      const pass = encoder.beginRenderPass(descriptor!);
      try {
        pass.setPipeline(pipeline); pass.setBindGroup(0, frameGroup!);
        pass.setBindGroup(2, inputGroup); pass.setBindGroup(3, currentAssets);
        const primaryWidth = Math.max(1, Math.ceil(width * CLOUD_PRIMARY_SCALE));
        const primaryHeight = Math.max(1, Math.ceil(height * CLOUD_PRIMARY_SCALE));
        pass.setViewport(0, 0, primaryWidth, primaryHeight, 0, 1);
        pass.setScissorRect(0, 0, primaryWidth, primaryHeight); pass.draw(3);
      } finally { pass.end(); }
      if (resolveInputs?.[0] !== primaryColorIntermediate || resolveInputs[1] !== primaryTransmissionIntermediate
        || resolveInputs[2] !== color || !resolveGroup) {
        resolveGroupFor(primaryColorIntermediate, primaryTransmissionIntermediate, color);
      }
      if (!resolveAttachment) {
        resolveAttachment = { view: output, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] };
        resolveDescriptor = { label: `EP5:${CLOUD_ID}:resolve`, colorAttachments: [resolveAttachment] };
      } else {
        resolveAttachment.view = output;
      }
      const resolvePass = encoder.beginRenderPass(resolveDescriptor!);
      try {
        resolvePass.setPipeline(resolvePipeline); resolvePass.setBindGroup(2, resolveGroup!);
        resolvePass.setViewport(0, 0, width, height, 0, 1); resolvePass.setScissorRect(0, 0, width, height); resolvePass.draw(3);
      } finally { resolvePass.end(); }
      encodeHistory(encoder, primaryColorIntermediate, primaryTransmissionIntermediate, primaryDistanceIntermediate,
        history.current('color'), history.current('transmission'), history.current('distance'));
    },
    setUniform(name: string, value: number | readonly number[]): void {
      assertAlive();
      if (!['coverage', 'windDirection', 'windSpeed', 'fogDensity'].includes(name))
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Unknown globe cloud uniform.', { id: CLOUD_ID, name });
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud uniforms must be finite scalars.', { id: CLOUD_ID, name, value });
      overrides.set(name, value);
    },
    getUniform(name: string): number | readonly number[] | undefined { return overrides.get(name); },
    setEnabled(value: boolean): void {
      assertAlive();
      if (typeof value !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud enabled state must be boolean.', { id: CLOUD_ID, value });
      enabled = value; if (!value) clearBindings();
    },
  };
}
