/** Production Globe geometry → linear HDR → display graph, with persistent L1 attachments. */
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { REVERSED_DEPTH_CLEAR, SCENE_DEPTH_FORMAT } from '../../../core/src/math/depth.ts';
import type { CameraState, Viewport } from '../../../core/src/types/viewport.ts';
import type { TextureHandle } from '../l1/texture-manager.ts';
import type { SurfaceConfig } from '../l1/surface.ts';
import type { PipelineCache } from './pipeline-cache.ts';
import { RenderGraphImpl, SWAPCHAIN_TEXTURE_NAME, type CompiledRenderGraph, type RenderGraphServices,
  type ResourceReference } from './render-graph.ts';
import { createGlobeFramePipelineDescriptor, type GlobeFramePipelineKind } from './globe-deferred-shaders.ts';
import { createRenderStats, type RenderStats } from './render-stats.ts';
import { GlobeFrameState, type GlobeEffectsAttachments } from './globe-frame-state.ts';
import type { GlobeEffectsFrameContext, GlobeEffectsFrameInput, GlobeHistoryInvalidation } from '../../../core/src/types/globe-effects-frame.ts';
import type { GlobeAtmosphereLUTDebugViews } from '../../../core/src/types/globe-effects-frame.ts';
import type { PostEffectSubmission } from '../../../core/src/types/render-submission.ts';

/** Borrowed G-buffer/HDR views; consumers must never release these handles. */
export interface GlobeFrameTargets {
  /** Linear albedo and coverage. */ readonly albedo: TextureHandle;
  /** ECEF unit normal; alpha marks usable previous projection. */ readonly normal: TextureHandle;
  /** Previous unjittered UV minus current unjittered UV. */ readonly velocity: TextureHandle;
  /** Finite reversed geometry depth, clear zero. */ readonly depth: TextureHandle;
  /** Linear HDR scene, before final display encoding. */ readonly hdr: TextureHandle;
  /** HDR ping-pong target allocated only while a postprocess pass consumes it. */ readonly hdrB?: TextureHandle;
}
/** Encoder contract accepted structurally from EP5 without importing the extension layer. */
export interface GlobeFramePostProcess {
  /** Unique pass id. */ readonly id: string;
  /** Encode one complete HDR transform; failures discard the entire frame. */
  execute(encoder: GPUCommandEncoder, color: GPUTextureView, depth: GPUTextureView, output: GPUTextureView,
    frame?: GlobeEffectsFrameContext, trackSubmission?: (submission: PostEffectSubmission) => void): void;
}
/** Built-in physical lighting stage, preceding and independent of the user EP5 budget gate. */
export interface GlobeFrameAtmosphere {
  /** Unique physical pass identity. */ readonly id:string;
  /** Ready physical-atmosphere LUT views, borrowed by downstream debug passes. */
  readonly debugLuts:GlobeAtmosphereLUTDebugViews;
  /** Transform celestial background and scene albedo into a complete HDR atmosphere. */
  execute(encoder:GPUCommandEncoder,frame:GlobeEffectsFrameContext,albedo:GPUTextureView,output:GPUTextureView):void;
}
/** Stable callbacks compose existing geometry/background owners into one graph. */
export interface GlobeFrameDrawCallbacks {
  /** Encode external shadow attachments before the G-buffer consumes scene geometry. */ shadow?(encoder: GPUCommandEncoder): void;
  /** Encode tiles and polar geometry into the active MRT pass. */ geometry(pass: GPURenderPassEncoder): void;
  /** Encode the optional sky before opaque/coverage lighting. */ sky(pass: GPURenderPassEncoder): void;
  /** Encode unjittered screen markers after display conversion on the same color attachment. */
  overlay?(pass: GPURenderPassEncoder): void;
  /** Optional legacy environment callback; production physical atmosphere owns its separate pass. */ atmosphere?(pass: GPURenderPassEncoder): void;
}
/** One completely prepared resolution; retired only after its last submitted use. */
interface TargetSet {
  /** Complete physical generation captured when this graph was compiled. */ atmosphere:GlobeFrameAtmosphere|null;
  /** Active chain captured when the graph was compiled. */ postProcesses: readonly GlobeFramePostProcess[];
  /** Borrowed public attachment set. */ targets: GlobeFrameTargets;
  /** Stable frame-context views and formats. */ attachments: GlobeEffectsAttachments;
  /** Persistent graph bindings. */ textures: Map<string, TextureHandle>;
  /** Compiled graph for this physical resolution. */ graph: CompiledRenderGraph;
  /** Last submitted use, null before first submission. */ completion: Promise<void> | null;
}
/** Pipeline kinds are stable so warmup and tests observe the complete five-stage set. */
const KINDS: readonly GlobeFramePipelineKind[] = ['gbuffer', 'sky', 'atmosphere', 'lighting', 'display'];
/** Deterministic attachment formats; no unconsumed ping-pong target is allocated. */
const FORMATS = { albedo: 'rgba8unorm', normal: 'rgba16float', velocity: 'rg16float', depth: SCENE_DEPTH_FORMAT,
  hdr: 'rgba16float', hdrB: 'rgba16float' } as const;
/** Shared empty list avoids allocating a default array in the frame loop. */
const NO_POST_PROCESSES: readonly GlobeFramePostProcess[] = Object.freeze([]);
/** Existing dark-space background decoded from the linear segment of the sRGB transfer function. */
const BACKGROUND_LINEAR = [0.01 / 12.92, 0.01 / 12.92, 0.03 / 12.92, 1] as const;

/**
 * Own the Globe's persistent frame graph without owning its device or shared L1 services.
 * @stability experimental
 * @example const frame = new GlobeFrameRenderer(device, services, cache, canvas, format, cameraBG, callbacks);
 */
export class GlobeFrameRenderer {
  /** Actual graph statistics, retained across target/chain replacements. @stability experimental */
  readonly renderStats: RenderStats;
  /** Borrowed generation services; destruction only releases this owner's attachments. */
  private readonly device: GPUDevice;
  private readonly services: RenderGraphServices;
  private readonly cache: PipelineCache;
  private readonly cameraGroup: GPUBindGroup;
  private readonly draws: GlobeFrameDrawCallbacks;
  private alive = true;
  /** Reentrant execution cannot overwrite the staged history of an encoder already in progress. */
  private encoding = false;
  private current: TargetSet | null = null;
  private readonly owned = new Set<TargetSet>();
  /** Leases held by this owner's current and retiring compiled graphs. */
  private readonly references = new Map<TextureHandle, number>();
  private pipelines: Record<GlobeFramePipelineKind, GPURenderPipeline> | null = null;
  private readonly frameState = new GlobeFrameState();
  private readonly surface: { -readonly [K in keyof SurfaceConfig]: SurfaceConfig[K] };
  private binding: { camera: Readonly<CameraState>; viewport: Readonly<Viewport>; frameIndex: number;
    surface: SurfaceConfig; textures: Map<string, TextureHandle> } | null = null;

  /**
   * Compose device-generation resources and stable draw callbacks; does not compile or allocate textures.
   * @param device Owning device.
   * @param services Shared L1 allocation services.
   * @param cache Shared asynchronous pipeline cache.
   * @param canvas Configured WebGPU canvas.
   * @param format Canvas attachment format.
   * @param cameraGroup Shared camera uniform binding, compatible with the 192-byte frame ABI.
   * @param draws Stable geometry and environment callbacks.
   * @example const renderer = new GlobeFrameRenderer(device, services, cache, canvas, format, cameraGroup, draws);
   */
  constructor(device: GPUDevice, services: RenderGraphServices,
    cache: PipelineCache, canvas: HTMLCanvasElement, format: GPUTextureFormat,
    cameraGroup: GPUBindGroup, draws: GlobeFrameDrawCallbacks) {
    this.device = device; this.services = services; this.cache = cache;
    this.cameraGroup = cameraGroup; this.draws = draws;
    this.renderStats = createRenderStats(device, { supportsTimestampQuery: device.features.has('timestamp-query') }, services);
    this.surface = { canvas, format, width: 1, height: 1, physicalWidth: 1, physicalHeight: 1,
      devicePixelRatio: 1, alphaMode: 'opaque', sampleCount: 1 };
  }

  /**
   * Compile the full pipeline set before publishing any stage.
   * @returns The complete native set; a destroyed owner never publishes late results.
   * @stability experimental
   * @example const pipelines = await renderer.warmup();
   */
  async warmup(): Promise<Readonly<Record<GlobeFramePipelineKind, GPURenderPipeline>>> {
    this.assertAlive();
    const values = await Promise.all(KINDS.map(kind => this.cache.getOrCreateAsync(createGlobeFramePipelineDescriptor(kind, this.surface.format))));
    this.assertAlive();
    const pipelines = Object.fromEntries(KINDS.map((kind, index) => [kind, values[index]!])) as Record<GlobeFramePipelineKind, GPURenderPipeline>;
    this.pipelines = pipelines;
    return pipelines;
  }

  /** Current borrowed attachment set, or null before the first valid physical viewport. @stability experimental */
  get targets(): GlobeFrameTargets | null { return this.current?.targets ?? null; }

  /** Live additional HDR bytes, counting shared handles once across retiring graphs. @stability experimental */
  get effectsGpuMemoryBytes(): number {
    const seen = new Set<TextureHandle>(); let bytes = 0;
    for (const set of this.owned) {
      const handle = set.targets.hdrB;
      if (!handle || seen.has(handle)) continue;
      seen.add(handle);
      // This owner creates only single-mip, single-layer rgba16float HDR B attachments.
      bytes += this.services.memoryTracker?.entries.get(handle.id)?.size ?? handle.width * handle.height * 8;
    }
    return bytes;
  }

  /**
   * Prepare a complete resolution atomically, preserving the previous set on allocation/compile failure.
   * @param camera Current shared camera snapshot.
   * @param viewport CSS and physical dimensions.
   * @param postProcesses Stable active chain, sorted and initialized by its owner.
   * @param atmosphere Complete physical generation, null while disabled or preparing the first set.
   * @returns Whether the attachment set changed; zero size only invalidates history.
   * @stability experimental
   * @example renderer.prepare(camera, viewport);
   */
  prepare(camera: Readonly<CameraState>, viewport: Readonly<Viewport>,
    postProcesses: readonly GlobeFramePostProcess[] = NO_POST_PROCESSES,atmosphere:GlobeFrameAtmosphere|null=null): boolean {
    this.assertAlive();
    const { physicalWidth: width, physicalHeight: height } = viewport;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 0 || height < 0 ||
      width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid Globe frame dimensions.', { width, height });
    if (width === 0 || height === 0) { this.invalidateHistory('hidden'); return false; }
    const sameSize = this.current?.targets.depth.width === width && this.current.targets.depth.height === height;
    if (sameSize && this.current!.postProcesses === postProcesses && this.current!.atmosphere === atmosphere) return false;
    if (!this.pipelines) throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Warm up Globe frame pipelines before rendering.');
    const textures = new Map<string, TextureHandle>();
    try {
      const ids = new Set<string>();
      for (const pass of postProcesses) {
        if (!pass.id || ids.has(pass.id)) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
          'Postprocess ids must be unique and non-empty.', { id: pass.id });
        ids.add(pass.id);
      }
      for (const [name, format] of Object.entries(FORMATS)) {
        if (name === 'hdrB' && postProcesses.length === 0 && !atmosphere) continue;
        const existing = sameSize ? this.current!.textures.get(name) : undefined;
        // Chain changes keep the existing G-buffer. Each compiled set owns one reference until retirement.
        const handle = existing ?? this.services.textureManager.create({
          size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
        }, `Globe3D:frame:${name}`);
        this.references.set(handle, (this.references.get(handle) ?? 0) + 1); textures.set(name, handle);
      }
      const targets = Object.freeze(Object.fromEntries(textures)) as unknown as GlobeFrameTargets;
      const graph = this.buildGraph(targets, camera, viewport, postProcesses,atmosphere);
      const attachments: GlobeEffectsAttachments = { color: targets.hdr.view, colorFormat: FORMATS.hdr,
        depth: targets.depth.view, depthFormat: FORMATS.depth, normal: targets.normal.view, normalFormat: FORMATS.normal,
        velocity: targets.velocity.view, velocityFormat: FORMATS.velocity, atmosphereLuts: atmosphere?.debugLuts ?? null };
      const next: TargetSet = { targets, attachments, textures, graph, postProcesses,atmosphere, completion: null };
      const old = this.current;
      this.owned.add(next); this.current = next; this.frameState.changeScene();
      if (old) this.retire(old);
      return true;
    } catch (error) {
      for (const handle of textures.values()) this.releaseReference(handle);
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Failed to prepare the Globe frame attachments.',
        { width, height }, error instanceof Error ? error : undefined);
    }
  }

  /**
   * Write previous projection and high-precision origin difference into the camera uniform tail.
   * @param out CPU frame uniform, at least 48 floats; the first 24 remain unchanged.
   * @param vp Current unjittered RTE VP matrix, column-major.
   * @param origin Current absolute ECEF camera origin in double precision.
   * @returns No return value; previous state advances only after successful submission.
   * @stability experimental
   * @example renderer.writeMotionUniforms(data, camera.vpMatrix, camera.cameraECEF);
   */
  writeMotionUniforms(out: Float32Array, vp: ArrayLike<number>, origin: ArrayLike<number>): void {
    this.assertAlive();
    if (!this.current) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Prepare Globe targets before camera upload.');
    this.frameState.writeMotion(out, vp, origin, this.current.targets.depth.width, this.current.targets.depth.height);
  }

  /**
   * Stage complete shared inputs before writing camera uniforms.
   * @param camera Current shared camera.
   * @param viewport Current output dimensions.
   * @param frameIndex Pending submission number.
   * @param input Time, celestial solution and actual projection.
   * @returns No value.
   * @stability experimental
   * @example renderer.prepareEffectsFrame(camera, viewport, frameIndex, input);
   */
  prepareEffectsFrame(camera: Readonly<CameraState>, viewport: Readonly<Viewport>, frameIndex: number, input: GlobeEffectsFrameInput): void {
    this.assertAlive();
    if (!this.current) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Prepare Globe targets before effects data.');
    this.frameState.prepare(camera, viewport, frameIndex, input, this.current.attachments);
  }

  /**
   * Encode the scene and active postprocess chain in one submission, returning observable GPU completion.
   * @param camera Current shared camera snapshot.
   * @param viewport Current physical and CSS viewport.
   * @param frameIndex Submitted frame index.
   * @returns Completion Promise; encoding failures throw synchronously.
   * @stability experimental
   * @example await renderer.execute(camera, viewport, frameIndex);
   */
  execute(camera: Readonly<CameraState>, viewport: Readonly<Viewport>, frameIndex: number): Promise<void> {
    this.assertAlive();
    if (this.encoding) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Globe frame execution cannot be reentrant.');
    if (viewport.physicalWidth === 0 || viewport.physicalHeight === 0) { this.invalidateHistory('hidden'); return Promise.resolve(); }
    const set = this.current;
    if (!set) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Prepare Globe targets before submitting.');
    this.frameState.assertPrepared(camera, viewport, frameIndex);
    this.surface.width = viewport.width; this.surface.height = viewport.height;
    this.surface.physicalWidth = viewport.physicalWidth; this.surface.physicalHeight = viewport.physicalHeight;
    this.surface.devicePixelRatio = viewport.pixelRatio;
    // Reuse the frame envelope; the graph captures each execution's borrowed bindings during encoding.
    if (!this.binding) this.binding = { camera, viewport, frameIndex, surface: this.surface, textures: set.textures };
    this.binding.camera = camera; this.binding.viewport = viewport; this.binding.frameIndex = frameIndex; this.binding.textures = set.textures;
    try {
      this.encoding = true;
      const completion = set.graph.execute(this.device.queue, this.binding);
      set.completion = completion; this.frameState.commit();
      // Observe internally as well; callers still receive and must handle the original rejection.
      void completion.catch(() => { if (this.alive) this.invalidateHistory('failure'); });
      return completion;
    } catch (error) { this.invalidateHistory('failure'); throw error; }
    finally { this.encoding = false; }
  }

  /** Clear temporal continuity. @param reason Cause; omitted means an explicit camera cut. @returns No value. @stability experimental @example renderer.invalidateHistory(); */
  invalidateHistory(reason: GlobeHistoryInvalidation = 'camera-cut'): void { this.frameState.invalidate(reason); }

  /** Release all owned targets at owner teardown; does not destroy shared services. @returns No value. @stability experimental @example renderer.destroy(); */
  destroy(): void {
    if (!this.alive) return;
    this.alive = false; this.invalidateHistory();
    this.renderStats.destroy();
    for (const set of this.owned) this.release(set);
    this.current = null; this.pipelines = null; this.binding = null;
  }

  /** Reject obsolete owner access. @returns No value. @example this.assertAlive(); */
  private assertAlive(): void {
    if (!this.alive) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Globe frame renderer is destroyed.');
  }
  /** Retire a replaced set after its last submission. @param set Replaced target set. @returns No value. @example this.retire(old); */
  private retire(set: TargetSet): void {
    if (set.completion) void set.completion.then(() => this.release(set), () => this.release(set));
    else this.release(set);
  }
  /** Release each owned set exactly once. @param set Target set. @returns No value. @example this.release(set); */
  private release(set: TargetSet): void {
    if (!this.owned.delete(set)) return;
    for (const handle of set.textures.values()) this.releaseReference(handle);
  }

  /** Release a graph lease; L1 receives the texture only after its final compiled owner retires. @param handle Owned attachment. @returns No value. @example this.releaseReference(handle); */
  private releaseReference(handle: TextureHandle): void {
    const count = this.references.get(handle);
    if (count === undefined) return;
    if (count > 1) this.references.set(handle, count - 1);
    else { this.references.delete(handle); this.services.textureManager.release(handle); }
  }

  /**
   * Compile a resolution-specific graph with cached views and binding groups.
   * @param targets Complete L1 attachment set.
   * @param camera Current shared camera.
   * @param viewport Valid physical viewport.
   * @param postProcesses Fully initialized, sorted effect adapters.
   * @param atmosphere Complete physical generation captured by this graph.
   * @returns Graph with zero transient texture allocations and one submit per execution.
   * @example const graph = this.buildGraph(targets, camera, viewport);
   */
  private buildGraph(targets: GlobeFrameTargets, camera: Readonly<CameraState>, viewport: Readonly<Viewport>,
    postProcesses: readonly GlobeFramePostProcess[],atmosphere:GlobeFrameAtmosphere|null): CompiledRenderGraph {
    const pipelines = this.pipelines!;
    const graph = new RenderGraphImpl(this.device, { ...this.services, renderStats: this.renderStats });
    graph.bindFrame(camera, viewport, 0, this.surface);
    const reference = (name: keyof GlobeFrameTargets, usage: 'read' | 'write'): ResourceReference => ({
      name, type: 'texture', usage, imported: true, format: FORMATS[name] });
    const lightingGroup = this.device.createBindGroup({ layout: pipelines.lighting.getBindGroupLayout(3), entries: [
      { binding: 0, resource: targets.albedo.view }, { binding: 1, resource: targets.normal.view },
      { binding: 2, resource: targets.depth.view },
    ] });
    const physicalCount=atmosphere?1:0;
    const finalColor = (postProcesses.length+physicalCount) % 2 === 0 ? 'hdr' : 'hdrB';
    const displayGroup = this.device.createBindGroup({ layout: pipelines.display.getBindGroupLayout(3),
      entries: [{ binding: 0, resource: targets[finalColor]!.view }] });
    const geometryPass: GPURenderPassDescriptor = { label: 'Globe3D:geometry',
      colorAttachments: [targets.albedo, targets.normal, targets.velocity].map(handle => ({
        view: handle.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] })),
      depthStencilAttachment: { view: targets.depth.view, depthClearValue: REVERSED_DEPTH_CLEAR, depthLoadOp: 'clear', depthStoreOp: 'store' } };
    const hdrPass: GPURenderPassDescriptor = { label: 'Globe3D:lighting', colorAttachments: [{
      view: targets.hdr.view, loadOp: 'clear', storeOp: 'store', clearValue: BACKGROUND_LINEAR,
    }] };
    // Only the surface view changes between executions; keep the descriptor and attachment array reusable.
    const displayAttachment: GPURenderPassColorAttachment = {
      view: targets.hdr.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1],
    };
    const displayPass: GPURenderPassDescriptor = { label: 'Globe3D:display', colorAttachments: [displayAttachment] };
    if (this.draws.shadow) graph.addPass({ id: 'globe-shadow', type: 'render', dependencies: [], inputs: [], outputs: [],
      execute: context => { this.draws.shadow!(context.encoder); } });
    graph.addPass({ id: 'globe-geometry', type: 'render', dependencies: this.draws.shadow ? ['globe-shadow'] : [], inputs: [],
      outputs: ['albedo', 'normal', 'velocity', 'depth'].map(name => reference(name as keyof GlobeFrameTargets, 'write')),
      execute: context => { const pass = context.encoder.beginRenderPass(geometryPass); this.draws.geometry(pass); pass.end(); } });
    graph.addPass({ id: 'globe-lighting', type: 'composite', dependencies: ['globe-geometry'],
      inputs: [reference('albedo', 'read'), reference('normal', 'read'), reference('depth', 'read')], outputs: [reference('hdr', 'write')],
      execute: context => {
        const pass = context.encoder.beginRenderPass(hdrPass); this.draws.sky(pass);
        if(!atmosphere){
          pass.setPipeline(pipelines.lighting); pass.setBindGroup(0, this.cameraGroup); pass.setBindGroup(3, lightingGroup); pass.draw(3);
          this.draws.atmosphere?.(pass);
        }
        pass.end();
      } });
    let dependency = 'globe-lighting';
    if(atmosphere){
      graph.addPass({id:atmosphere.id,type:'composite',dependencies:[dependency],
        inputs:[reference('hdr','read'),reference('albedo','read'),reference('normal','read'),reference('depth','read')],
        outputs:[reference('hdrB','write')],execute:context=>{
          const frame=this.frameState.borrow(targets.hdr.view);
          if(!frame)throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,'Physical atmosphere requires the complete Globe frame context.');
          atmosphere.execute(context.encoder,frame,targets.albedo.view,targets.hdrB!.view);
          this.frameState.assertPrepared();
        }});
      dependency=atmosphere.id;
    }
    for (let i = 0; i < postProcesses.length; i++) {
      const effect = postProcesses[i]!, input = (i+physicalCount) % 2 === 0 ? 'hdr' : 'hdrB', output = (i+physicalCount) % 2 === 0 ? 'hdrB' : 'hdr';
      const id = `globe-postprocess:${effect.id}`;
      graph.addPass({ id, type: 'postprocess', dependencies: [dependency],
        inputs: [reference(input, 'read'), reference('depth', 'read'), reference('normal', 'read'), reference('velocity', 'read')],
        outputs: [reference(output, 'write')],
        execute: context => {
          effect.execute(context.encoder, targets[input]!.view, targets.depth.view, targets[output]!.view,
            this.frameState.borrow(targets[input]!.view), context.trackSubmission);
          this.frameState.assertPrepared();
        } });
      dependency = id;
    }
    graph.addPass({ id: 'globe-display', type: 'screen', dependencies: [dependency], inputs: [reference(finalColor, 'read')],
      outputs: [{ name: SWAPCHAIN_TEXTURE_NAME, type: 'texture', usage: 'write', format: this.surface.format }],
      execute: context => {
        displayAttachment.view = context.getTextureView(SWAPCHAIN_TEXTURE_NAME);
        const pass = context.encoder.beginRenderPass(displayPass);
        pass.setPipeline(pipelines.display); pass.setBindGroup(0, this.cameraGroup); pass.setBindGroup(3, displayGroup); pass.draw(3);
        this.draws.overlay?.(pass);
        pass.end();
        this.frameState.assertPrepared();
      } });
    return graph.compile();
  }
}
