/** Compose the existing Globe draw helpers with MapFull's device and L1 owners. */
import { GeoForgeError, GeoForgeErrorCode, type CameraState } from '../../core/src/index.ts';
import {
  computeCSMCascades, createGlobePipelineDescriptor, createGPUMemoryTracker, createShadowMapArray,
  GlobeFrameRenderer, registerGlobeDeferredShaders, registerGlobeEnvironmentShaders,
  registerGlobeShadowShaders, registerGlobeSurfaceShaders, UnifiedGBuffer,
  type BufferHandle, type GlobeFrameDrawCallbacks, type ShadowCaster, type TextureHandle,
} from '../../gpu/src/index.ts';
import type { GlobeCSMResources } from '../../extensions/src/index.ts';
import type { RenderResourceServices } from '../../runtime/src/index.ts';
import type { UnifiedOrbit } from '../../view-morph/src/index.ts';
import { CAMERA_UNIFORM_SIZE, SKY_UNIFORM_SIZE, TILE_PARAMS_SIZE } from './globe-constants.ts';
import { createGlobeDemoState, destroyGlobeDemo, ensureGlobeDemoResources, prepareGlobeDemoFrame,
  renderGlobeDemo, renderGlobeDemoShadow } from './globe-demo.ts';
import { createGlobeShadowPipeline } from './globe-gpu.ts';
import { createEmptyGlobeGPURefs } from './globe-types.ts';

/** The built-in object-shadow receiver consumes four 1024² depth slices. */
const CASCADES = 4, SHADOW_SIZE = 1024;
/** Match Globe3D's practical splits, two-thousand-kilometre cutoff and caster padding in metres. */
const SHADOW_RANGE = 2_000_000, DEPTH_PADDING = 4_000, SPLIT_WEIGHT = 0.65;
/** Keep a nonempty span even for an overview with a near clip beyond the shadow range. */
const NEAR_MARGIN = 1.01;
/** One column-major mat4 per light projection. */
const MATRIX_FLOATS = 16;

/**
 * One generation of scene bindings. The parent owns the device, surface, pipeline cache
 * and pools. Only the handles acquired here can be returned by this owner.
 * @stability internal
 * @example const geometry = new UnifiedEffectsGeometry();
 */
export class UnifiedEffectsGeometry {
  /** Borrowed services and the bindings consumed by Globe camera, demo and sky helpers. */
  readonly refs = createEmptyGlobeGPURefs();
  /** Persistent demo selection, independent of the master effects switch. */
  readonly demo = createGlobeDemoState();
  /** L1 accounting for private EP5/asset scopes and auxiliary GPU queries. */
  readonly tracker = createGPUMemoryTracker();
  /** Unrounded RTE fits are reused for every change in observer or sun direction. */
  private readonly cascades = {
    splits: new Float64Array(CASCADES), lightViewProj: new Float64Array(CASCADES * MATRIX_FLOATS),
  };
  /** Receiver and depth passes read the very same rounded matrices and splits. */
  readonly shadows: GlobeCSMResources = {
    lightVP: new Float32Array(CASCADES * MATRIX_FLOATS), splits: this.cascades.splits,
    shadowMapView: () => this.refs.shadowMap?.view() ?? null,
  };
  /** Reusable CSM input. All frame-dependent clip distances are replaced before fitting. */
  private readonly fit = { numCascades: CASCADES, resolution: SHADOW_SIZE, lambda: SPLIT_WEIGHT,
    depthPadding: DEPTH_PADDING, near: 0, far: 0, shadowDistance: 0 };
  /** The caster writes one independent uniform per cascade before queue.submit. */
  private readonly lights: BufferHandle[] = [];
  /** Bind groups match the stable order in ShadowMapArray.encodeCascades. */
  private readonly lightGroups: GPUBindGroup[] = [];
  /** Only one caster, invoked exactly once per array slice. Reset for every shadow pass. */
  private slice = 0;
  /** Keep the caster adapter outside the frame loop. */
  private readonly casters: readonly ShadowCaster[] = [{
    id: 'unified-demo', encodeShadow: (pass, matrix) => {
      // Queue writes precede the entire submission. Reusing a single buffer here
      // would therefore send the last cascade's matrix to every depth pass.
      this.refs.shadowUniformHandle = this.lights[this.slice];
      this.refs.shadowBindGroup = this.lightGroups[this.slice++];
      renderGlobeDemoShadow(pass, matrix, this.refs, this.demo);
    },
  }];
  /** Converts the borrowed unified scene into the existing deferred MRT layout. */
  private surface?: UnifiedGBuffer;
  /** An aborted warmup must never publish late bindings into an obsolete owner. */
  private disposed = false;

  /**
   * Build only the resources used by this path. The standalone Globe3D bootstrap
   * also creates new pools, tile resources and a legacy atmosphere mesh.
   * @param device Host device.
   * @param services Host L1 allocation and L2 shader services.
   * @param canvas Host's already configured WebGPU surface.
   * @param format Swapchain format.
   * @param callbacks Frame graph draw callbacks, stable for this generation.
   * @returns The prepared Globe graph owner.
   * @example await geometry.warmup(device, services, canvas, format, draws)
   * @stability internal
   */
  async warmup(device: GPUDevice, services: RenderResourceServices, canvas: HTMLCanvasElement,
    format: GPUTextureFormat, callbacks: GlobeFrameDrawCallbacks): Promise<GlobeFrameRenderer> {
    const refs = this.refs, { shaderAssembler, pipelineCache, bufferPool, uploader } = services;
    if (this.disposed || refs.device) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Cannot rebuild an existing Globe geometry generation.');
    refs.device = device;
    refs.surfaceFormat = format;
    refs.resources = { ...services, memoryTracker: this.tracker, readbackAbort: new AbortController() };
    refs.pipelineCache = pipelineCache;
    refs.shaderAssembler = shaderAssembler;

    // Keep module ids and layouts identical to the built-in Globe pipeline.
    registerGlobeSurfaceShaders(shaderAssembler);
    registerGlobeEnvironmentShaders(shaderAssembler);
    registerGlobeDeferredShaders(shaderAssembler);
    registerGlobeShadowShaders(shaderAssembler);
    const usage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    refs.cameraUniformHandle = bufferPool.acquire(CAMERA_UNIFORM_SIZE, usage, 'UnifiedEffects:camera');
    refs.skyUniformHandle = bufferPool.acquire(SKY_UNIFORM_SIZE, usage, 'UnifiedEffects:sky');
    refs.tileParamsHandle = bufferPool.acquire(TILE_PARAMS_SIZE, usage, 'UnifiedEffects:demo-material');

    // G-buffer import and the lighting/display shaders all borrow this camera binding.
    const layout = createGlobePipelineDescriptor('surface', format).bindGroupLayouts![0];
    refs.cameraBindGroupLayout = device.createBindGroupLayout({ ...layout, label: 'UnifiedEffects:camera' });
    refs.cameraBindGroup = device.createBindGroup({ layout: refs.cameraBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: refs.cameraUniformHandle.buffer } }] });
    const renderer = refs.frameRenderer = new GlobeFrameRenderer(device, refs.resources, pipelineCache,
      canvas, format, refs.cameraBindGroup, callbacks);
    this.surface = new UnifiedGBuffer(device, services, pipelineCache, refs.cameraBindGroup);
    const [pipelines, shadow] = await Promise.all([
      renderer.warmup(), createGlobeShadowPipeline(device, refs), this.surface.warmup(),
    ]);
    if (this.disposed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Globe geometry was removed during warmup.');

    refs.globePipeline = pipelines.gbuffer;
    refs.skyPipeline = pipelines.sky;
    refs.skyTextureLayout = pipelines.sky.getBindGroupLayout(3);
    refs.skyTextureSampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear',
      mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' });

    // A fully opaque texel supplies the absent lunar texture and the demo's
    // material binding. Neither path opens another imagery source.
    refs.fallbackHandle = uploader.uploadTextureFromBuffer(new Uint8Array([255, 255, 255, 255]), 1, 1,
      { format: 'rgba8unorm', bytesPerRow: 4, label: 'UnifiedEffects:neutral' });
    refs.fallbackBindGroup = device.createBindGroup({ layout: pipelines.gbuffer.getBindGroupLayout(3),
      entries: [{ binding: 0, resource: refs.skyTextureSampler }, { binding: 1, resource: refs.fallbackHandle.view }] });
    refs.tileParamsBindGroup = device.createBindGroup({ layout: pipelines.gbuffer.getBindGroupLayout(2),
      entries: [{ binding: 0, resource: { buffer: refs.tileParamsHandle.buffer } }] });
    ensureGlobeDemoResources(refs, this.demo);

    // Claim each handle before creating its bind group, including on partial failure.
    refs.shadowPipeline = shadow;
    const lightLayout = shadow.getBindGroupLayout(0);
    for (let i = 0; i < CASCADES; i++) {
      const light = bufferPool.acquire(MATRIX_FLOATS * Float32Array.BYTES_PER_ELEMENT, usage, 'UnifiedEffects:light-' + i);
      this.lights.push(light);
      this.lightGroups.push(device.createBindGroup({ layout: lightLayout,
        entries: [{ binding: 0, resource: { buffer: light.buffer } }] }));
    }
    return renderer;
  }

  /**
   * Bind source views, update the RTE demo mesh and fit active object shadows.
   * @param orbit Current WGS84 observer and finite projection.
   * @param color Borrowed unified surface.
   * @param depth Borrowed Reversed-Z depth.
   * @param sun Current ECEF solar unit vector.
   * @param cast Whether the CSM receiver is active on the graph.
   * @returns Nothing. All writes precede the corresponding graph submission.
   * @example geometry.prepare(orbit, color, depth, celestial.sunDirectionECEF, true)
   * @stability internal
   */
  prepare(orbit: UnifiedOrbit, color: TextureHandle, depth: TextureHandle, sun: ArrayLike<number>, cast: boolean): void {
    const { refs, fit } = this;
    this.surface!.prepare(color, depth, orbit.inverseVP_RTE);
    prepareGlobeDemoFrame(orbit, refs, this.demo);
    if (!cast) { this.releaseShadows(); return; }

    // Allocate the large depth array only for an actual shadow receiver.
    refs.shadowMap ??= createShadowMapArray(refs.device!, fit, refs.resources!.textureManager);
    fit.near = orbit.nearPlane;
    fit.far = orbit.farPlane;
    fit.shadowDistance = Math.min(fit.far, Math.max(fit.near * NEAR_MARGIN, SHADOW_RANGE));
    computeCSMCascades(fit, orbit.inverseVP_RTE, sun, this.cascades);
    this.shadows.lightVP.set(this.cascades.lightViewProj);
  }

  /**
   * Draw depth-only cascades before the deferred scene.
   * @param encoder Shared graph command encoder.
   * @param camera Shared host snapshot for this submission.
   * @returns Nothing.
   * @example geometry.shadow(encoder, camera)
   * @stability internal
   */
  shadow(encoder: GPUCommandEncoder, camera: CameraState): void {
    this.slice = 0;
    this.refs.shadowMap?.encodeCascades(encoder, { camera, casters: this.casters, cascadeVPs: this.shadows.lightVP });
  }

  /**
   * Keep the real world visible outside and in front of the local demo geometry.
   * @param pass Globe deferred render pass.
   * @param orbit Current WGS84 observer.
   * @returns Nothing.
   * @example geometry.draw(pass, orbit)
   * @stability internal
   */
  draw(pass: GPURenderPassEncoder, orbit: UnifiedOrbit): void {
    this.surface!.encode(pass);
    renderGlobeDemo(pass, orbit, this.refs, this.demo);
  }

  /**
   * Retire unused cascade storage through the shared texture manager.
   * @returns Nothing.
   * @example geometry.releaseShadows()
   * @stability internal
   */
  releaseShadows(): void {
    this.refs.shadowMap?.destroy();
    this.refs.shadowMap = null;
  }

  /**
   * Return this generation's handles individually. Never clear the map's cache or pools.
   * @returns Nothing. Cleanup continues after an individual release failure.
   * @example geometry.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    const { refs } = this, resources = refs.resources;
    const failures: unknown[] = [];
    const release = (action: () => void): void => { try { action(); } catch (error) { failures.push(error); } };
    release(() => refs.frameRenderer?.destroy());
    release(() => this.surface?.destroy());
    release(() => this.releaseShadows());
    release(() => destroyGlobeDemo(refs, this.demo));
    if (resources) {
      resources.readbackAbort.abort();
      if (refs.fallbackHandle) release(() => resources.textureManager.release(refs.fallbackHandle!));
      // shadowUniformHandle aliases a member of lights, so release that list only.
      for (const handle of [refs.cameraUniformHandle, refs.skyUniformHandle, refs.tileParamsHandle, ...this.lights]) {
        if (handle) release(() => resources.bufferPool.release(handle));
      }
    }
    this.surface = undefined;
    this.lights.length = this.lightGroups.length = 0;
    Object.assign(refs, createEmptyGlobeGPURefs());
    if (failures.length) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Failed to release Globe geometry resources.', {}, new AggregateError(failures));
  }
}
