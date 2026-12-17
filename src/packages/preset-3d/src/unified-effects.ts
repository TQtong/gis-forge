/** The WGS84 endpoint of MapFull borrows Globe3D's physical rendering stack. */
import {
  createGlobeCelestialState, GeoForgeError, GeoForgeErrorCode, updateGlobeCelestialState,
  type CameraState, type GlobeCelestialState, type GlobeEffectsFrameInput, type GlobeEffectsOptions,
  type GlobeEffectsStats, type GlobeEffectsUpdate, type GlobeHistoryInvalidation,
  type PerformanceBudget, type PerformanceSample, type Viewport,
} from '../../core/src/index.ts';
import {
  createExtensionLifecycle, createExtensionRegistry, createGlobeCloudPass, createGlobeContactShadowPass,
  createGlobeCSMPass, createGlobeOpticsPass, createGlobeTAAPass, PostProcessChain,
  type ExtensionLifecycle, type ExtensionRegistry, type GlobeCloudAssetUrls, type PostProcessPassFactory,
} from '../../extensions/src/index.ts';
import type { GlobeFrameRenderer, TextureHandle } from '../../gpu/src/index.ts';
import {
  createPerformanceManager, createRenderResourceScope, createSimulationClock, GlobeAtmosphere, GlobeMoonTexture,
  GlobeStarCatalog, readSimulationDate, type PerformanceManager, type RenderResourceServices, type SimulationClock,
} from '../../runtime/src/index.ts';
import { collectGlobeEffectsStats, GlobeEffectsState } from '../../scene/src/index.ts';
import type { UnifiedOrbit } from '../../view-morph/src/index.ts';
import { computeGlobeTAAJitter, updateGlobeCameraUniforms } from './globe-camera.ts';
import { DEFAULT_CLOCK_MULTIPLIER } from './globe-constants.ts';
import { renderSkyDome } from './globe-render.ts';
import { UnifiedEffectsGeometry } from './unified-effects-geometry.ts';

/** Resources are borrowed from one MapFull generation. @stability internal */
export interface UnifiedEffectsOptions {
  /** Device which produced the world color and depth. */
  readonly device: GPUDevice;
  /** Map's L1 resource pools and L2 shader services. */
  readonly services: RenderResourceServices;
  /** Existing, already configured WebGPU surface. */
  readonly canvas: HTMLCanvasElement;
  /** Swapchain format of that surface. */
  readonly format: GPUTextureFormat;
  /** Wake the map's existing frame scheduler after an async publication or user edit. */
  readonly requestRender: () => void;
  /** Report optional asset, extension and clock failures to the map. */
  readonly onError: (error: GeoForgeError) => void;
  /** Recursive Globe effects target. Omitted fields use the L4 defaults. */
  readonly effects?: GlobeEffectsUpdate;
  /** UTC simulation date. Defaults to the current instant. */
  readonly dateTime?: Date;
  /** Nonnegative simulated seconds per real second, default one. Zero pauses simulation. */
  readonly clockMultiplier?: number;
  /** Add the deterministic local building sample. Defaults to false. */
  readonly demoScene?: boolean;
  /** Apply reversible budget gates to supported passes. Defaults to true. */
  readonly adaptivePerformance?: boolean;
  /** Optional per-metric overrides of the engine frame budget. */
  readonly performanceBudget?: Partial<PerformanceBudget>;
}

/** Reuse a single CPU envelope while preserving the read-only EP5 contract. */
type FrameInput = { -readonly [K in keyof GlobeEffectsFrameInput]: GlobeEffectsFrameInput[K] };

/** Reject untyped toggle values before an undefined nested field can be treated as omitted.
 * @param value Candidate boolean.
 * @returns The validated flag.
 * @example checkedToggle(true)
 */
function checkedToggle(value: boolean): boolean {
  if (typeof value !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_EFFECTS_CONFIG,
    'Globe effect switches require booleans.', { value });
  return value;
}

/**
 * Render MapFull's current world through the real Globe sky, deferred lighting,
 * atmosphere, shadows and EP5 transforms. There is no independent frame loop.
 * @example const effects = new UnifiedEffects(options); await effects.warmup()
 * @stability internal
 */
export class UnifiedEffects {
  /** Device and services owned by the host. */
  private readonly options: UnifiedEffectsOptions;
  /** Normalized user choices survive a hidden or temporarily budget-suspended scene. */
  private readonly state: GlobeEffectsState;
  /** UTC time is independent of frame index and jitter phase. */
  private readonly clock: SimulationClock;
  /** Reusable, double-precision observer and ephemeris solution for all passes. */
  private readonly celestial: GlobeCelestialState;
  /** Capabilities are restricted to this owner. Only MapFull may resize the shared surface. */
  private readonly budget: PerformanceManager;
  /** Settled measurements, reused on the frame path. */
  private readonly sample: PerformanceSample = { frameDurationMs: 0, drawCallCount: 0, triangleCount: 0 };
  /** Current generation, including a partially prepared one for cancellation. */
  private geometry?: UnifiedEffectsGeometry;
  /** Published only after the common frame pipelines and geometry imports are ready. */
  private renderer?: GlobeFrameRenderer;
  /** Each EP5 lifecycle is scoped to one device generation. */
  private registry?: ExtensionRegistry;
  /** Error isolation and cancellation for registered transforms. */
  private lifecycle?: ExtensionLifecycle;
  /** Disconnect before destroying a generation. */
  private stopErrors?: () => void;
  /** EP5 owns its own temporal histories and intermediate textures. */
  private chain?: PostProcessChain;
  /** Resolved local weather assets, used on first cloud activation. */
  private weather?: GlobeCloudAssetUrls;
  /** Complete physical scattering tables, including a candidate during changes. */
  private atmosphere?: GlobeAtmosphere;
  /** Asynchronously validated lunar map. */
  private moon?: GlobeMoonTexture;
  /** Asynchronously validated star catalog. */
  private stars?: GlobeStarCatalog;
  /** Concurrent setup requests share one attempt. */
  private warming?: Promise<void>;
  /** Actual attempts on the borrowed device, starting at one. */
  private attempts = 0;
  /** Last base-pipeline failure, independent of optional effect failures. */
  private failure?: GeoForgeError;
  /** Lifetime fence for all delayed setup/asset callbacks. */
  private destroyed = false;
  /** A static map still needs to draw a newly ready optional pass once. */
  private pending = false;
  /** Visibility discontinuity, independent of the user's settings. */
  private suspended = true;
  /** Demo state is also editable before the device has been prepared. */
  private demo = false;
  /** Physical-pixel offset shared with the host rasterizer. */
  private readonly offset = new Float64Array(2);
  /** Index for which the map actually requested an offset. */
  private jitterFrame = -1;
  /** Last successful submission. Gaps cannot share temporal history. */
  private submitted = -1;
  /** Reused EP5 input envelope. */
  private input?: FrameInput;
  /** Camera borrowed only for synchronous shadow encoding. */
  private camera?: CameraState;
  /** Orbit borrowed only for synchronous geometry and sky encoding. */
  private orbit?: UnifiedOrbit;

  /**
   * Validate the entire initial target before allocating GPU resources.
   * @param options Existing map context and initial choices.
   * @example new UnifiedEffects({ device, services, canvas, format, requestRender, onError })
   * @stability internal
   */
  constructor(options: UnifiedEffectsOptions) {
    const services = options?.services;
    if (!options?.device || !options.canvas || !options.format || !services?.bufferPool || !services.textureManager ||
      !services.uploader || !services.shaderAssembler || !services.pipelineCache ||
      typeof options.requestRender !== 'function' || typeof options.onError !== 'function') {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Unified Globe effects require the host rendering context.');
    }
    this.options = options;
    this.state = new GlobeEffectsState(options.effects);
    this.demo = options.demoScene === undefined ? false : checkedToggle(options.demoScene);
    this.clock = createSimulationClock(options.dateTime === undefined ? Date.now() : readSimulationDate(options.dateTime),
      options.clockMultiplier === undefined ? DEFAULT_CLOCK_MULTIPLIER : options.clockMultiplier);
    this.celestial = createGlobeCelestialState(this.clock.timeMs);

    // Register real capabilities with the same order and hysteresis as Globe3D.
    // A downscaled private framebuffer would desynchronize picking and geometry.
    this.budget = createPerformanceManager(options.performanceBudget, [
      { id: 'globe-postprocess', order: 20, action: { type: 'disable-postprocess', passId: 'globe-postprocess' },
        canApply: () => this.chain?.hasEnabledPasses ?? false,
        apply: () => this.chain?.setBudgetEnabled(false), restore: () => this.chain?.setBudgetEnabled(true) },
      { id: 'globe-atmosphere', order: 60, action: { type: 'disable-atmosphere' },
        canApply: () => this.atmosphere?.canDisable ?? false,
        apply: () => this.atmosphere?.setBudgetEnabled(false), restore: () => this.atmosphere?.setBudgetEnabled(true) },
    ]);
    if (options.adaptivePerformance !== undefined) this.budget.setAdaptiveEnabled(options.adaptivePerformance);
  }

  /** Base graph readiness. Optional assets have separate status. @stability internal */
  get ready(): boolean { return !this.destroyed && !!this.renderer; }
  /** Whether the WGS84 endpoint should use this presenter for the current target. @stability internal */
  get active(): boolean { return this.ready && (this.state.current.enabled || this.demo); }
  /** Current demo visibility target, including while the panel is closed. @stability internal */
  get demoEnabled(): boolean { return this.demo; }
  /** Frame demand for time, temporal sampling and asynchronous setup. @stability internal */
  get needsFrame(): boolean {
    if (!this.active) return false;
    const target = this.state.current;
    // Pausing time freezes illumination and wind. TAA and stochastic cloud
    // reconstruction still accumulate independent physical-pixel samples.
    return this.clock.multiplier > 0 || this.pending || (target.enabled &&
      (target.clouds.enabled || target.postprocessing.taa ||
        (target.postprocessing.colorGrading.enabled && target.postprocessing.colorGrading.lutUrl !== null)));
  }

  /**
   * Warm the common graph once. A failed attempt returns all its leases and may be retried.
   * Optional assets never block the first world frame.
   * @returns Promise for this generation's pipeline readiness.
   * @example await effects.warmup()
   * @stability internal
   */
  async warmup(): Promise<void> {
    this.assertAlive();
    if (this.ready) return;
    this.warming ??= this.initialize().finally(() => { this.warming = undefined; });
    return this.warming;
  }

  /**
   * Build a generation on the host device, with asset scopes sharing the compiled variants.
   * @returns Completion of the common pipeline and asset-owner setup.
   * @example await this.initialize()
   */
  private async initialize(): Promise<void> {
    this.attempts++;
    this.failure = undefined;
    const { device, canvas, format, services, onError } = this.options;
    const geometry = this.geometry = new UnifiedEffectsGeometry();
    try {
      const renderer = await geometry.warmup(device, services, canvas, format, {
        geometry: pass => geometry.draw(pass, this.orbit!),
        shadow: encoder => geometry.shadow(encoder, this.camera!),
        sky: pass => this.drawSky(pass),
      });
      this.assertAlive();
      geometry.demo.enabled = this.demo;

      // Child scopes release their own uploads and histories. They cannot clear
      // the map's pools, unregister other layers or replace the shared device.
      const makeScope = () => createRenderResourceScope(device, geometry.tracker,
        services.shaderAssembler, services.pipelineCache);
      const changed = (): void => {
        if (this.destroyed || this.geometry !== geometry) return;
        geometry.refs.sceneVersion++;
        this.options.requestRender();
      };
      this.registry = createExtensionRegistry();
      this.lifecycle = createExtensionLifecycle(this.registry);
      this.stopErrors = this.lifecycle.onError((id, error) => {
        if (!this.destroyed) onError(error instanceof GeoForgeError ? error : new GeoForgeError(
          GeoForgeErrorCode.EXTENSION_RENDER_FAILED, 'Globe postprocess failed.', { id }, error));
      });
      this.chain = new PostProcessChain(this.registry, this.lifecycle, {
        device: renderer.renderStats.instrumentDevice(device), format: 'rgba16float', depthFormat: 'depth32float',
      }, makeScope);

      // Resolve assets against the document that owns the borrowed canvas so
      // embedded maps and non-root Vite deployments use the same public base.
      const base = new URL('3d-effects/', new URL(import.meta.env.BASE_URL, canvas.ownerDocument.baseURI));
      const cloud = (file: string): string => new URL('clouds/' + file, base).href;
      this.weather = { localWeather: cloud('local_weather.png'), shape: cloud('shape.bin'),
        shapeDetail: cloud('shape_detail.bin'), turbulence: cloud('turbulence.png'), orbitalWeather: cloud('orbital_clouds.webp') };
      this.moon = new GlobeMoonTexture(device, makeScope, new URL('moon-color.webp', base).href, changed, onError);
      this.stars = new GlobeStarCatalog(device, makeScope, new URL('stars.bin', base).href,
        geometry.refs.skyUniformHandle!, changed, onError);
      this.atmosphere = new GlobeAtmosphere(device, makeScope, changed, onError);
      this.configure();
      this.assertAlive();
      this.renderer = renderer;
      this.options.requestRender();
    } catch (cause) {
      const problem = cause instanceof GeoForgeError ? cause : new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED,
        'Could not prepare the unified Globe renderer.', {}, cause instanceof Error ? cause : undefined);
      this.failure = problem;
      this.release();
      throw problem;
    }
  }

  /**
   * Start a built-in EP5 owner on first use. This avoids downloading the weather
   * volumes for a map with clouds disabled.
   * @param id Registered transform id.
   * @param factory Built-in pass factory invoked by the lifecycle boundary.
   * @returns Nothing.
   * @example this.register('globe-taa', createGlobeTAAPass)
   */
  private register(id: string, factory: PostProcessPassFactory): void {
    if (this.registry!.has('postProcess', id)) return;
    this.registry!.registerPostProcess(id, factory);
    this.pending = true;
  }

  /**
   * Apply configuration changes to the asset owners and begin asynchronous pipeline setup.
   * @returns Nothing.
   * @example this.configure()
   */
  private configure(): void {
    if (!this.chain) return;
    const target = this.state.current;
    this.atmosphere!.configure(target);
    this.moon!.setEnabled(target.enabled && target.sky.enabled && target.sky.moon);
    this.stars!.setEnabled(target.enabled && target.sky.enabled && target.sky.stars);
    if (target.enabled) {
      const current = (): GlobeEffectsOptions => this.state.current;
      if (target.clouds.enabled) this.register('globe-clouds', () => createGlobeCloudPass(current, this.weather!));
      if (target.postprocessing.taa) this.register('globe-taa', createGlobeTAAPass);
      if (this.opticsEnabled()) this.register('globe-optics', () => createGlobeOpticsPass(current));
      if (target.shadows.enabled && this.demo) {
        if (target.shadows.objects) this.register('globe-csm', () => createGlobeCSMPass(() => this.geometry!.shadows));
        if (target.shadows.contact) this.register('globe-contact-shadow', createGlobeContactShadowPass);
      }
    }
    this.syncPasses();
    if (!target.enabled && !this.demo) this.suspend();
  }

  /** Check every non-identity optics operation, including intermediate inspection.
   * @returns Whether the HDR optics stage must run.
   * @example this.opticsEnabled()
   */
  private opticsEnabled(): boolean {
    const target = this.state.current, p = target.postprocessing;
    return target.enabled && (p.bloom.enabled || p.lensFlare.enabled || p.exposureEV !== 0 || p.toneMapping !== 'none' ||
      p.colorGrading.enabled || p.dithering || p.filter.mode !== 'none' || target.debug.view !== 'none');
  }

  /**
   * Reapply gates to late setup completions. An unchanged target is a no-op in PostProcessChain.
   * @returns Nothing.
   * @example this.syncPasses()
   */
  private syncPasses(): void {
    const chain = this.chain!, target = this.state.current;
    const shadows = target.enabled && target.shadows.enabled && this.demo;
    chain.setEnabled('globe-csm', shadows && target.shadows.objects);
    chain.setEnabled('globe-contact-shadow', shadows && target.shadows.contact);
    chain.setEnabled('globe-clouds', target.enabled && target.clouds.enabled);
    chain.setEnabled('globe-taa', target.enabled && target.postprocessing.taa);
    chain.setEnabled('globe-optics', this.opticsEnabled());
    if (this.pending) this.pending = chain.getStatus().some(entry => entry.state === 'initializing');
  }

  /**
   * Obtain the physical-pixel sample before encoding the world. Both UnifiedOrbit
   * and the source VP must use this same borrowed pair, in pixels right/down.
   * @param index Map submission number.
   * @param viewport Current CSS and backing-store dimensions.
   * @returns Reused offset, zero without an active, prepared TAA receiver.
   * @example orbit.update(view, camera, viewport, effects.jitter(index, viewport))
   * @stability internal
   */
  jitter(index: number, viewport: Viewport): Float64Array {
    this.assertAlive();
    if (!this.active || viewport?.physicalWidth === 0 || viewport?.physicalHeight === 0) {
      this.suspend();
      return this.offset;
    }
    if (!viewport) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Missing Globe viewport.');
    // Apply budget changes before offset selection. A suspended temporal receiver
    // must never leave the shared world rasterizer with a jittered projection.
    if (this.renderer!.renderStats.readPerformanceSample(this.sample)) this.budget.evaluate(this.sample);
    const chain = this.chain!;
    if (this.pending) this.syncPasses();
    const passes = chain.prepare(viewport.physicalWidth, viewport.physicalHeight);
    const temporal = chain.isReadyAndEnabled('globe-taa') && passes.some(pass => pass.id === 'globe-taa');
    computeGlobeTAAJitter(this.offset, index, viewport.physicalWidth, viewport.physicalHeight, temporal);
    this.jitterFrame = index;
    return this.offset;
  }

  /**
   * Submit the current world through the Globe graph on the same device queue.
   * The caller retains the input handles through completion and owns presentation
   * when this endpoint is inactive.
   * @param camera Host camera used for this world frame.
   * @param orbit Same pose in double-precision ECEF and relative-to-eye coordinates.
   * @param viewport Actual source and destination dimensions.
   * @param index Host frame number used to request jitter.
   * @param dt Nonnegative frame interval in seconds.
   * @param color Resolved premultiplied rgba8unorm surface.
   * @param depth Matching depth32float Reversed-Z surface.
   * @returns Completion fence. Preparation and encoding failures throw synchronously.
   * @example await effects.render(camera, orbit, viewport, index, dt, color, depth)
   * @stability internal
   */
  render(camera: CameraState, orbit: UnifiedOrbit, viewport: Viewport, index: number, dt: number,
    color: TextureHandle, depth: TextureHandle): Promise<void> {
    this.assertAlive();
    if (!this.active || viewport?.physicalWidth === 0 || viewport?.physicalHeight === 0) {
      this.suspend();
      return Promise.resolve();
    }
    const renderer = this.renderer!, geometry = this.geometry!, chain = this.chain!;
    try {
      if (!camera || !orbit || !viewport || !Number.isSafeInteger(index) || index < 0 ||
        !Number.isFinite(dt) || dt < 0 || color?.width !== viewport.physicalWidth || color?.height !== viewport.physicalHeight ||
        depth?.width !== color.width || depth?.height !== color.height ||
        orbit.viewportWidth !== viewport.width || orbit.viewportHeight !== viewport.height ||
        orbit.nearPlane !== camera.nearPlane || orbit.farPlane !== camera.farPlane) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
          'Globe effects require matching world, orbit and viewport inputs.', { index, dt });
      }
      if (this.submitted >= 0 && this.submitted + 1 !== index) renderer.invalidateHistory('hidden');
      this.suspended = false;
      // A host may explicitly render an unjittered frame. Never reuse a sample
      // selected for some earlier submission or a different projection.
      if (this.jitterFrame !== index) this.offset.fill(0);
      if (this.pending) this.syncPasses();
      const passes = chain.prepare(viewport.physicalWidth, viewport.physicalHeight);
      renderer.prepare(camera, viewport, passes, this.atmosphere!.renderer);
      this.advance(dt);
      updateGlobeCelestialState(this.celestial, this.clock.timeMs, orbit.cameraECEF);

      // Stage the CPU frame before the camera upload so the velocity MRT,
      // TAA history and celestial observer all refer to one submission.
      const sceneVersion = geometry.refs.sceneVersion + this.state.version + chain.version;
      const input = this.input ??= { deltaTimeSeconds: dt, simulationTimeMs: this.clock.timeMs,
        clockMultiplier: this.clock.multiplier, sceneVersion, projectionMatrix: orbit.projectionMatrix,
        inverseVPMatrix: orbit.inverseVP_RTE, nearPlane: orbit.nearPlane, farPlane: orbit.farPlane,
        jitter: this.offset, celestial: this.celestial };
      input.deltaTimeSeconds = dt;
      input.simulationTimeMs = this.clock.timeMs;
      input.clockMultiplier = this.clock.multiplier;
      input.sceneVersion = sceneVersion;
      input.projectionMatrix = orbit.projectionMatrix;
      input.inverseVPMatrix = orbit.inverseVP_RTE;
      input.nearPlane = orbit.nearPlane;
      input.farPlane = orbit.farPlane;
      renderer.prepareEffectsFrame(camera, viewport, index, input);
      updateGlobeCameraUniforms(this.options.device, orbit, geometry.refs, this.celestial.sunDirectionECEF, orbit.renderVPMatrix);
      geometry.prepare(orbit, color, depth, this.celestial.sunDirectionECEF, passes.some(pass => pass.id === 'globe-csm'));

      this.camera = camera;
      this.orbit = orbit;
      const completion = renderer.execute(camera, viewport, index);
      this.submitted = index;
      return completion;
    } catch (cause) {
      renderer.invalidateHistory('failure');
      if (cause instanceof GeoForgeError) throw cause;
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Could not submit the unified Globe frame.',
        { index }, cause instanceof Error ? cause : undefined);
    } finally {
      this.jitterFrame = -1;
      this.camera = undefined;
      this.orbit = undefined;
    }
  }

  /** Encode the physical solar and lunar discs and star catalog before surface lighting.
   * @param pass Current linear HDR pass.
   * @returns Nothing.
   * @example this.drawSky(pass)
   */
  private drawSky(pass: GPURenderPassEncoder): void {
    const target = this.state.current, orbit = this.orbit!;
    if (!target.enabled || !target.sky.enabled) return;
    renderSkyDome(this.options.device, pass, orbit, this.geometry!.refs, this.celestial, target.sky.sun,
      this.moon!.view, false, orbit.renderInverseVP_RTE);
    const hdr = this.renderer!.targets!.hdr;
    this.stars!.renderer?.render(pass, orbit.renderVPMatrix, this.celestial, hdr.width, hdr.height);
  }

  /** Preserve the last valid scene and pause once if an extreme multiplier overflows UTC.
   * @param dt Validated frame delta in seconds.
   * @returns Nothing.
   * @example this.advance(1 / 60)
   */
  private advance(dt: number): void {
    try { this.clock.advance(dt); }
    catch (error) {
      this.clock.setMultiplier(0);
      this.renderer!.invalidateHistory('time-jump');
      this.options.onError(error instanceof GeoForgeError ? error : new GeoForgeError(
        GeoForgeErrorCode.INVALID_SIMULATION_TIME, 'Could not advance Globe simulation time.', { dt }));
    }
  }

  /**
   * Release the temporal channels on leaving WGS84. Keep compiled shaders, texture
   * assets, choices and the UTC clock so returning does not create a new scene.
   * @returns Nothing. Safe to repeat while the host is transitioning.
   * @example effects.suspend()
   * @stability internal
   */
  suspend(): void {
    this.offset.fill(0);
    this.jitterFrame = -1;
    if (this.suspended || this.destroyed) return;
    this.suspended = true;
    this.submitted = -1;
    this.renderer?.invalidateHistory('hidden');
    this.chain?.prepare(0, 0);
    this.geometry?.releaseShadows();
  }

  /** Mark a discontinuous camera or layer-content change.
   * @param reason History reset cause. Defaults to a camera cut.
   * @returns Nothing.
   * @example effects.invalidateHistory('scene')
   * @stability internal
   */
  invalidateHistory(reason: GlobeHistoryInvalidation = 'camera-cut'): void {
    this.assertAlive();
    if (reason === 'scene' && this.geometry) this.geometry.refs.sceneVersion++;
    this.renderer?.invalidateHistory(reason);
  }

  /** Read an independent, immutable target snapshot.
   * @returns All normalized fields, including controls of disabled groups.
   * @example effects.getEffects()
   * @stability experimental
   */
  getEffects(): GlobeEffectsOptions { this.assertAlive(); return this.state.snapshot(); }

  /** Apply a validated atomic change without replacing the scene.
   * @param patch Recursive update, with complete replacement of supplied cloud lists.
   * @returns Nothing.
   * @example effects.setEffects({ clouds: { coverage: 0.7 } })
   * @stability experimental
   */
  setEffects(patch: GlobeEffectsUpdate): void {
    this.assertAlive();
    if (!this.state.update(patch)) return;
    this.renderer?.invalidateHistory('scene');
    this.configure();
    this.options.requestRender();
  }

  /** Control the local sample while retaining the world underneath.
   * @param enabled Whether to draw demo geometry.
   * @returns Nothing.
   * @example effects.setDemoScene(true)
   * @stability experimental
   */
  setDemoScene(enabled: boolean): void {
    this.assertAlive();
    if (checkedToggle(enabled) === this.demo) return;
    this.demo = enabled;
    if (this.geometry) this.geometry.demo.enabled = enabled;
    this.invalidateHistory('scene');
    this.configure();
    this.options.requestRender();
  }

  /** Set the physical scattering target and permit explicit retry.
   * @param enabled Atmosphere switch.
   * @returns Nothing.
   * @example effects.setAtmosphereEnabled(true)
   * @stability experimental
   */
  setAtmosphereEnabled(enabled: boolean): void {
    this.setEffects({ atmosphere: { enabled: checkedToggle(enabled) } });
    if (enabled) this.atmosphere?.retry();
  }

  /** Set celestial background visibility without changing individual body switches.
   * @param enabled Sky switch.
   * @returns Nothing.
   * @example effects.setSkyboxEnabled(true)
   * @stability experimental
   */
  setSkyboxEnabled(enabled: boolean): void {
    this.setEffects({ sky: { enabled: checkedToggle(enabled) } });
    if (enabled) { this.moon?.retry(); this.stars?.retry(); }
  }

  /** Set the shadow group, preserving its individual targets.
   * @param enabled Shadow switch.
   * @returns Nothing.
   * @example effects.setShadowsEnabled(false)
   * @stability experimental
   */
  setShadowsEnabled(enabled: boolean): void { this.setEffects({ shadows: { enabled: checkedToggle(enabled) } }); }

  /** Control the extra participating medium.
   * @param enabled Fog switch.
   * @returns Nothing.
   * @example effects.setFogEnabled(true)
   * @stability experimental
   */
  setFogEnabled(enabled: boolean): void { this.setEffects({ fog: { enabled: checkedToggle(enabled) } }); }

  /** Read the current UTC instant.
   * @returns An independent Date.
   * @example effects.getDateTime()
   * @stability experimental
   */
  getDateTime(): Date { this.assertAlive(); return new Date(this.clock.timeMs); }

  /** Set the UTC epoch for lighting, shadows and weather.
   * @param date New simulation instant.
   * @returns Nothing.
   * @example effects.setDateTime(new Date('2026-06-21T04:00:00Z'))
   * @stability experimental
   */
  setDateTime(date: Date): void {
    this.assertAlive();
    if (!this.clock.setTime(readSimulationDate(date))) return;
    this.invalidateHistory('time-jump');
    this.options.requestRender();
  }

  /** Read the current simulation rate.
   * @returns Simulated seconds per scheduler second.
   * @example effects.getClockMultiplier()
   * @stability experimental
   */
  getClockMultiplier(): number { this.assertAlive(); return this.clock.multiplier; }

  /** Change continuous playback without resetting spatial history.
   * @param multiplier Nonnegative simulation rate. Zero pauses.
   * @returns Nothing.
   * @example effects.setClockMultiplier(60)
   * @stability experimental
   */
  setClockMultiplier(multiplier: number): void {
    this.assertAlive();
    if (multiplier === this.clock.multiplier) return;
    this.clock.setMultiplier(multiplier);
    this.options.requestRender();
  }

  /** Read live owner states and actual submitted measurements.
   * @returns Independent diagnostic snapshot. GPU timing is null when unavailable.
   * @example effects.getEffectsStats()
   * @stability experimental
   */
  getEffectsStats(): GlobeEffectsStats {
    this.assertAlive();
    if (this.pending) this.syncPasses();
    const device = { state: this.failure ? 'error' as const : this.ready ? 'ready' as const : 'initializing' as const,
      generation: this.attempts, attempt: this.attempts, reason: this.failure?.message ?? null };
    return collectGlobeEffectsStats({ device, requestedQuality: this.state.current.quality,
      effectiveQuality: this.atmosphere?.effectiveQuality ?? null, renderScale: 1,
      states: [...(this.chain?.getStatus() ?? []), ...(this.atmosphere ? [this.atmosphere.status] : [])],
      assets: [...(this.moon ? [this.moon.status] : []), ...(this.stars ? [this.stars.status] : [])],
      frame: this.renderer?.renderStats.currentFrame, graphMemoryBytes: this.renderer?.effectsGpuMemoryBytes ?? 0 });
  }

  /** Reject access from a previous device lifetime.
   * @returns Nothing while alive.
   * @example this.assertAlive()
   */
  private assertAlive(): void {
    if (this.destroyed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Unified Globe effects were removed.');
  }

  /** Cancel pending work and return all owned handles. The map retains its device, canvas and services.
   * @returns Nothing. Safe to call multiple times.
   * @example effects.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.release();
  }

  /** Clean up both completed and interrupted setup without masking partial release failures.
   * @returns Nothing.
   * @example this.release()
   */
  private release(): void {
    const failures: unknown[] = [];
    const release = (action: () => void): void => { try { action(); } catch (error) { failures.push(error); } };
    release(() => this.stopErrors?.());
    release(() => this.chain?.destroy());
    release(() => this.lifecycle?.destroyAll());
    release(() => this.moon?.destroy());
    release(() => this.stars?.destroy());
    release(() => this.atmosphere?.destroy());
    release(() => this.geometry?.destroy());
    this.renderer = this.geometry = this.chain = this.lifecycle = this.registry = undefined;
    this.stopErrors = this.moon = this.stars = this.atmosphere = this.weather = undefined;
    this.input = undefined;
    this.pending = false;
    // Reset after detaching the owners so a restore cannot start a new LUT generation.
    release(() => this.budget.reset());
    if (failures.length) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'Failed to release Globe effects.', {}, new AggregateError(failures));
  }
}
