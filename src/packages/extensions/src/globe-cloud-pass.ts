/** EP5 built-in volumetric cloud compositor for Globe3D. */
import { writeAtmosphereAltitudeCorrection } from '../../core/src/geo/atmosphere-origin.ts';
import type { GlobeEffectsFrameContext } from '../../core/src/types/globe-effects-frame.ts';
import type { CloudLayerOptions, GlobeEffectsOptions, GlobeEffectsQuality } from '../../core/src/types/globe-effects.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { registerCloudShaders } from '../../gpu/src/index.ts';
import type { BufferHandle, GPUUploader, PipelineCache, ShaderAssembler } from '../../gpu/src/index.ts';
import type { PostProcessContext, PostProcessPass } from './custom-postprocess.ts';

const CLOUD_ID = 'globe-clouds';
const CLOUD_UNIFORM_FLOATS = 52;
const CLOUD_UNIFORM_BYTES = CLOUD_UNIFORM_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const EARTH_RADIUS_METRES = 6360000;
const QUALITY_SAMPLES: Readonly<Record<GlobeEffectsQuality, number>> = Object.freeze({ low: 24, medium: 48, high: 96 });
const QUALITY_LIGHT_SAMPLES: Readonly<Record<GlobeEffectsQuality, number>> = Object.freeze({ low: 2, medium: 4, high: 8 });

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

/** Create a complete, resource-scoped procedural cloud pass.
 * @param getOptions Reads the immutable effects snapshot for each borrowed frame.
 * @returns EP5 pass instance.
 * @stability experimental
 * @example registry.registerPostProcess(CLOUD_ID, () => createGlobeCloudPass(() => effects.current));
 */
export function createGlobeCloudPass(getOptions: () => GlobeEffectsOptions): PostProcessPass {
  let context: PostProcessContext | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let uniforms: BufferHandle | null = null;
  let frameGroup: GPUBindGroup | null = null;
  let setupPromise: Promise<void> | null = null;
  let destroyed = false;
  let enabled = true;
  let width = 0;
  let height = 0;
  let inputColor: GPUTextureView | null = null;
  let inputDepth: GPUTextureView | null = null;
  let inputGroup: GPUBindGroup | null = null;
  let attachment: GPURenderPassColorAttachment | null = null;
  let descriptor: GPURenderPassDescriptor | null = null;
  const data = new Float32Array(CLOUD_UNIFORM_FLOATS);
  const correction = new Float64Array(3);
  const overrides = new Map<string, number | readonly number[]>();

  const assertAlive = (): void => {
    if (destroyed || context?.signal?.aborted) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Globe cloud pass is destroyed or cancelled.', { id: CLOUD_ID });
  };
  const clearBindings = (): void => {
    inputColor = null; inputDepth = null; inputGroup = null; attachment = null; descriptor = null;
  };
  const initialize = async (ctx: PostProcessContext): Promise<void> => {
    const assembler = ctx.shaderAssembler as ShaderAssembler | undefined;
    const cache = ctx.pipelineCache as PipelineCache | undefined;
    const uploader = ctx.uploader as GPUUploader | undefined;
    if (!assembler || !cache || !uploader) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
      'Globe cloud pass requires typed GPU services.', { id: CLOUD_ID });
    registerCloudShaders(assembler);
    const compiled = await cache.getOrCreateAsync({
      shaderVariant: { template: 'globe-clouds', projection: 'globe-cloud-screen', geometry: 'globe-cloud-fullscreen',
        style: 'globe-clouds', features: ['cloud-frame'] },
      topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
      sampleCount: 1, colorFormat: ctx.format, depthFormat: null, vertexBuffers: [],
      bindGroupLayouts: [
        { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] },
        { entries: [] },
        { entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        ] },
        { entries: [] },
      ],
    });
    assertAlive();
    pipeline = compiled;
    uniforms = uploader.uploadBuffer(data, GPUBufferUsage.UNIFORM, `EP5:${CLOUD_ID}:frame`);
    if (uniforms.size < CLOUD_UNIFORM_BYTES) throw new GeoForgeError(GeoForgeErrorCode.BUFFER_OOM,
      'Cloud frame uniform allocation is smaller than its ABI.', { id: CLOUD_ID, size: uniforms.size });
    frameGroup = ctx.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms.buffer } }] });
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
    data[25] = applyNumber('windDirection', options.clouds.windDirection);
    data[26] = Math.max(0, applyNumber('windSpeed', options.clouds.windSpeed) * 0.001);
    data[27] = ((frame.simulationTimeMs % 3600000) + 3600000) % 3600000 * 0.001;
    data[28] = Math.min(4, layers.length);
    data[29] = quality.samples;
    data[30] = quality.lightSamples;
    data[31] = options.fog.enabled ? Math.max(0, options.fog.density) * 1000 : 0;
    data[32] = frame.width; data[33] = frame.height; data[34] = frame.jitter[0]!; data[35] = frame.jitter[1]!;
    data.fill(0, 36);
    for (let i = 0; i < Math.min(4, layers.length); i++) {
      const packed = cloudLayerToKm(layers[i]!);
      data.set(packed, 36 + i * 4);
    }
  };

  return {
    id: CLOUD_ID,
    name: 'Volumetric Clouds',
    order: 20,
    get enabled(): boolean { return enabled; },
    set enabled(value: boolean) { enabled = value; if (!value) clearBindings(); },
    setup(ctx: PostProcessContext): Promise<void> {
      assertAlive();
      if (context && context !== ctx) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud pass cannot change its resource owner.', { id: CLOUD_ID });
      if (setupPromise) return setupPromise;
      context = ctx;
      setupPromise = initialize(ctx).catch(error => {
        context = null; pipeline = null; uniforms = null; frameGroup = null; setupPromise = null; clearBindings();
        throw error instanceof GeoForgeError ? error : new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
          'Globe cloud pipeline setup failed.', { id: CLOUD_ID }, error instanceof Error ? error : undefined);
      });
      return setupPromise;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true; enabled = false; pipeline = null; uniforms = null; frameGroup = null; context = null; setupPromise = null;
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
      if (!pipeline || !context || !uniforms) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Await globe cloud pass setup before execution.', { id: CLOUD_ID });
      if (color === output) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
        'Globe cloud pass input and output must be distinct.', { id: CLOUD_ID });
      if (inputColor !== color || inputDepth !== depth || !inputGroup) {
        inputGroup = context.device.createBindGroup({ layout: pipeline.getBindGroupLayout(2), entries: [
          { binding: 0, resource: color }, { binding: 1, resource: depth },
        ] });
        inputColor = color; inputDepth = depth;
      }
      if (!attachment) {
        attachment = { view: output, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] };
        descriptor = { label: `EP5:${CLOUD_ID}`, colorAttachments: [attachment] };
      } else attachment.view = output;
      const pass = encoder.beginRenderPass(descriptor!);
      try {
        pass.setPipeline(pipeline); pass.setBindGroup(0, frameGroup!);
        pass.setBindGroup(2, inputGroup); pass.setViewport(0, 0, width, height, 0, 1); pass.setScissorRect(0, 0, width, height); pass.draw(3);
      } finally { pass.end(); }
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
