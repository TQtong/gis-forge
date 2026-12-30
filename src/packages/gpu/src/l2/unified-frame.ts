import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import type { CameraState, Viewport } from '../../../core/src/types/viewport.ts';
import type { TextureHandle } from '../l1/texture-manager.ts';
import { createBlendPresets } from './blend-presets.ts';
import { createCompositor, type Compositor, type CompositorServices } from './compositor.ts';
import type { DepthManager } from './depth-manager.ts';
import { RenderGraphImpl, SWAPCHAIN_TEXTURE_NAME, type CompiledRenderGraph, type RenderGraphFrameBinding } from './render-graph.ts';

/** Cache all three outputs together so resize can never pair a new ID image with stale depth. */
interface Targets {
  /** Persistent color/ID/depth attachments at one physical size. */ textures: Map<string, TextureHandle>;
  /** CSS and device extents at the time of projection. */ viewport: Viewport;
  /** Color ID in RGB8, zero is the background. */ ids: TextureHandle;
  /** Two passes, compiled once for this surface generation. */ graph: CompiledRenderGraph;
  /** Reusable execution binding. */ frame: { -readonly [K in keyof RenderGraphFrameBinding]: RenderGraphFrameBinding[K] };
  /** Last submission touching this generation. */ completion?: Promise<void>;
}

/** Mutable camera metadata consumed synchronously by the compositor. */
export interface FrameProjection {
  /** Finite near clip in metres. */ near: number;
  /** Finite far clip in metres. */ far: number;
  /** True at the orthographic endpoint. */ orthographic: boolean;
}

/** A single visible surface for the plane, the ellipsoid and every intermediate vertex. */
export class UnifiedFrame {
  private current?: Targets;
  private readonly compositor: Compositor;
  private readonly lifetime = new AbortController();
  private readonly device: GPUDevice;
  private readonly services: CompositorServices;
  private readonly canvas: HTMLCanvasElement;
  private readonly format: GPUTextureFormat;
  private readonly encode: (pass: GPURenderPassEncoder) => void;
  private readonly encodeCompute?: (encoder: GPUCommandEncoder) => void;
  private readonly projection: FrameProjection;

  /** Borrowed world color attachment after the latest allocation. */
  get colorTexture(): TextureHandle | null { return this.current?.textures.get('surface') ?? null; }
  /** Borrowed reversed-Z depth attachment after the latest allocation. */
  get depthTexture(): TextureHandle | null { return this.current?.textures.get('depth') ?? null; }

  /**
   * Borrow the device and scope of the map. Layer callbacks may only encode draw commands.
   * @param device Shared device.
   * @param canvas WebGPU surface.
   * @param format Swapchain format.
   * @param services L1 and shader owners.
   * @param depth Map depth policy.
   * @param projection Per-frame clip metadata.
   * @param encode Ordered scene draws.
   * @param encodeCompute Optional compute pass encoder executed strictly before the world render pass.
   * @example new UnifiedFrame(device, canvas, format, services, depth, clips, draw)
   * @stability internal
   */
  constructor(device: GPUDevice, canvas: HTMLCanvasElement, format: GPUTextureFormat, services: CompositorServices,
    depth: DepthManager, projection: FrameProjection, encode: (pass: GPURenderPassEncoder) => void,
    encodeCompute?: (encoder: GPUCommandEncoder) => void) {
    this.device = device;
    this.canvas = canvas;
    this.format = format;
    this.services = services;
    this.projection = projection;
    this.encode = encode;
    this.encodeCompute = encodeCompute;
    this.compositor = createCompositor(device, depth, createBlendPresets(), services);
  }

  /**
   * Encode one synchronized scene and asynchronous picking snapshot.
   * @param camera Current camera.
   * @param viewport Actual CSS and physical dimensions.
   * @param index Increasing frame number.
   * @returns Queue fence for this submission.
   * @example await frame.render(camera, viewport, 1)
   * @stability internal
   */
  render(camera: CameraState, viewport: Viewport, index: number): Promise<void> {
    if (this.lifetime.signal.aborted) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Frame renderer removed.');
    if (!viewport.physicalWidth || !viewport.physicalHeight) return Promise.resolve();
    const prev = this.current;
    if (!prev || prev.ids.width !== viewport.physicalWidth || prev.ids.height !== viewport.physicalHeight ||
        prev.viewport.width !== viewport.width || prev.viewport.height !== viewport.height) {
      this.current = this.allocate(camera, { ...viewport });
      if (prev) this.retire(prev);
    }

    const targets = this.current!;
    targets.frame.camera = camera;
    targets.frame.frameIndex = index;
    targets.completion = targets.graph.execute(this.device.queue, targets.frame);
    return targets.completion;
  }

  /**
   * Read exactly the covered pixels from the last submitted frame, before any subsequent draw.
   * @param box CSS rectangle [left,top,right,bottom] including both endpoints.
   * @returns Unique nonzero feature tokens, in scan order.
   * @example await frame.pick([100, 100, 100, 100])
   * @stability internal
   */
  async pick(box?: readonly [number, number, number, number]): Promise<Set<number>> {
    const result = new Set<number>(), target = this.current;
    if (!target || (box && !box.every(Number.isFinite))) return result;
    const { width, height } = target.viewport, { ids } = target;
    const sx = ids.width / width, sy = ids.height / height;
    const x = box ? Math.max(0, Math.floor(Math.min(box[0], box[2]) * sx)) : 0;
    const y = box ? Math.max(0, Math.floor(Math.min(box[1], box[3]) * sy)) : 0;
    const endX = box ? Math.min(ids.width, Math.floor(Math.max(box[0], box[2]) * sx) + 1) : ids.width;
    const endY = box ? Math.min(ids.height, Math.floor(Math.max(box[1], box[3]) * sy) + 1) : ids.height;
    if (endX <= x || endY <= y) return result;

    const bytes = new Uint8Array(await this.services.uploader.readbackTexture(ids, x, y, endX - x, endY - y, this.lifetime.signal));
    for (let i = 0; i < bytes.length; i += 4) {
      const token = bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16;
      if (token) result.add(token);
    }
    return result;
  }

  /** Read depth only for subscribed events. @param x CSS x. @param y CSS y. @returns Reversed depth. @example await frame.depthAt(2,2) @stability internal */
  async depthAt(x:number,y:number):Promise<number|null>{
    const target=this.current;
    if(!target||!Number.isFinite(x)||!Number.isFinite(y))return null;
    const {width,height}=target.viewport, depth=target.textures.get('depth')!;
    if(x<0||x>=width||y<0||y>=height)return null;
    const data=await this.services.uploader.readbackTexture(depth,Math.floor(x*depth.width/width),
      Math.floor(y*depth.height/height),1,1,this.lifetime.signal);
    return new Float32Array(data)[0];
  }

  /**
   * Compile after all outputs have been acquired. A failed resize leaves the old graph intact.
   * @param camera First camera for the generation.
   * @param viewport Immutable dimensions.
   * @returns New frame resources.
   * @example this.allocate(camera, viewport)
   */
  private allocate(camera: CameraState, viewport: Viewport): Targets {
    const textures = new Map<string, TextureHandle>();
    const { physicalWidth: width, physicalHeight: height } = viewport;
    const surface = { ...viewport, canvas: this.canvas, devicePixelRatio: viewport.pixelRatio, format: this.format,
      alphaMode: 'premultiplied' as const, sampleCount: 1 as const };
    const graph = new RenderGraphImpl(this.device, this.services);
    graph.bindFrame(camera, viewport, 0, surface);
    try {
      const outputs = ['surface', 'identity', 'depth'].map(name => {
        const format: GPUTextureFormat = name === 'depth' ? 'depth32float' : 'rgba8unorm';
        const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING |
          (name !== 'surface' ? GPUTextureUsage.COPY_SRC : 0);
        textures.set(name, this.services.textureManager.create({ size: { width, height }, usage, format }, 'unified-' + name));
        return { name, format, type: 'texture' as const, usage: 'write' as const, imported: true };
      });
      const ids = textures.get('identity')!, depth = textures.get('depth')!, color = textures.get('surface')!;
      // Passing the ID through the same rasterizer means even a partially hidden roof is picked correctly.
      const descriptor: GPURenderPassDescriptor = { label: 'unified-geometry', colorAttachments: [
        { view: color.view, loadOp: 'clear', storeOp: 'store', clearValue: [0.031, 0.078, 0.13, 1] },
        { view: ids.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
      ], depthStencilAttachment: { view: depth.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 } };
      // 若注册了前置 GPU Compute 通道（如粒子仿真），将其接入同一 CommandEncoder 且严格排在主场景绘制前。
      if (this.encodeCompute) {
        graph.addPass({ id: 'world-compute', type: 'compute', inputs: [], outputs: [], dependencies: [], execute: ctx => {
          this.encodeCompute?.(ctx.encoder);
        } });
      }
      graph.addPass({ id: 'world', type: 'render', inputs: [], outputs,
        dependencies: this.encodeCompute ? ['world-compute'] : [], execute: ctx => {
        const pass = ctx.encoder.beginRenderPass(descriptor);
        try { this.encode(pass); } finally { pass.end(); }
      } });

      // Both coordinate systems have already been projected into one metric view. Never compare
      // raw depth from independent cameras. The graph owns the compositor submission lease.
      const input = { colorTexture: color.texture, depthTexture: depth.texture, projection: 'geodetic',
        depthSpace: 'reversed-z' as const, hasTransparentContent: false, priority: 0 };
      graph.addPass({ id: 'present', type: 'screen', dependencies: ['world'],
        inputs: outputs.map(o => ({ ...o, usage: 'read' as const })),
        outputs: [{ name: SWAPCHAIN_TEXTURE_NAME, type: 'texture', usage: 'write', format: this.format }],
        execute: ctx => {
          const clips = this.projection;
          ctx.trackSubmission(this.compositor.compose(ctx.encoder, [{ ...input, nearPlane: clips.near, farPlane: clips.far,
            depthProjection: clips.orthographic ? 'orthographic' : 'perspective' }], ctx.getTexture(SWAPCHAIN_TEXTURE_NAME)));
        } });
      return { textures, ids, viewport, graph: graph.compile(), frame: { camera, viewport, surface, textures, frameIndex: 0 } };
    } catch (error) {
      for (const handle of textures.values()) this.services.textureManager.release(handle);
      throw error;
    }
  }

  /**
   * Fence imported attachments on both successful and failed submissions.
   * @param targets Retired generation.
   * @example this.retire(old)
   */
  private retire(targets: Targets): void {
    const release = (): void => {
      for (const handle of targets.textures.values()) this.services.textureManager.release(handle);
      targets.textures.clear();
    };
    if (targets.completion) void targets.completion.then(release, release);
    else release();
  }

  /** Cancel outstanding readbacks and release owned resources. @example frame.destroy() @stability internal */
  destroy(): void {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    if (this.current) this.retire(this.current);
    this.current = undefined;
    this.compositor.destroy();
  }
}
