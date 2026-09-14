// ============================================================
// l2/picking-engine.ts — Color-ID 拾取 + 异步 GPU 回读
// 层级：L2（渲染层）
// 职责：维护 rgba32uint 拾取目标、按层解析 colorId、深度回读与屏幕反投影。
// 约束：零 npm；类型从 L0 import；GPU 回读经 L1 GPUUploader。
// ============================================================

import type { PickResult } from '../../../core/src/types/viewport.ts';
import type { Vec3f, Vec3d, Mat4f, Mat4d } from '../../../core/src/types/math-types.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { unprojectNormalized } from '../../../core/src/math/unproject.ts';
import { hasGeometryDepth, REVERSED_DEPTH_CLEAR, SCENE_DEPTH_FORMAT } from '../../../core/src/math/depth.ts';
import { intersectWGS84Segment } from '../../../core/src/geo/ellipsoid-segment.ts';
import { ecefToGeodetic } from '../../../core/src/geo/ellipsoid.ts';
import type { GPUUploader } from '../l1/uploader.ts';
import { createTextureManager, type TextureManager, type TextureHandle } from '../l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../l1/memory-tracker.ts';

// ===================== 常量 =====================

/** 拾取颜色附件格式：每像素一个 u32 颜色 ID。 */
const PICKING_COLOR_FORMAT: GPUTextureFormat = 'rgba32uint';

/** 默认初始拾取纹理尺寸（像素）；调用 `resizePickingTarget` 或首次渲染前会扩展。 */
const DEFAULT_PICKING_SIZE = 1 as const;

/** Debug label shared by picking attachments and passes. */
const PICKING_LABEL = 'gis-forge-picking';

// ===================== 前向类型 =====================

/**
 * 渲染图（前向声明）。
 * 正式实现将位于 `render-graph.ts`；此处仅保留拾取编码所需的最小形状。
 */
export interface RenderGraph {
  /** Pass 名称 → 任意 Pass 描述；若对象含 `encodePicking` 则会被调用。 */
  readonly passes: ReadonlyMap<string, unknown>;
}

// ===================== 类型 =====================

/**
 * Color-ID 拾取引擎：渲染拾取帧、异步读回像素、地理/世界反投影。
 */
export interface PickingEngine {
  /**
   * 将拾取 Pass 编码进给定 `encoder`（颜色 ID + 深度）。
   * `RenderGraph` 中各 Pass 若实现 `encodePicking(passEncoder, colorView, depthView)` 则会被调用。
   *
   * @param graph - 渲染图（最小接口）
   * @param encoder - 外部命令编码器
   */
  renderPickingFrame(graph: RenderGraph, encoder: GPUCommandEncoder): void;

  /**
   * 读取单像素颜色 ID 并经由已注册解析器解析为 `PickResult`。
   * 须在包含 `renderPickingFrame` 的提交执行完成后再调用（通常下一帧）。
   *
   * @param x - 屏幕 X（CSS 像素，左上原点）
   * @param y - 屏幕 Y（CSS 像素，左上原点）
   * @returns 命中结果或 null
   */
  pickAt(x: number, y: number): Promise<PickResult | null>;

  /**
   * 在轴对齐矩形内扫描拾取结果（去重后返回非空 `PickResult` 列表）。
   *
   * @param x1 - 矩形左（含）
   * @param y1 - 矩形上（含）
   * @param x2 - 矩形右（含）
   * @param y2 - 矩形下（含）
   */
  pickInRect(x1: number, y1: number, x2: number, y2: number): Promise<PickResult[]>;

  /**
   * 通用场景射线检测目前以 CONFIG_UNSUPPORTED_OPERATION 拒绝；本次不开放通用实体查询。
   *
   * @param origin - 射线起点（世界坐标，米）
   * @param direction - 射线方向；接口保留，目前不执行场景求交
   * @param maxDistance - 最大距离（米）
   */
  raycast(origin: Vec3f, direction: Vec3f, maxDistance: number): Promise<PickResult[]>;

  /**
   * 异步读取深度纹理单像素（`depth32float` 原始采样值 [0,1]）。
   *
   * @param x - 屏幕 X（CSS 像素）
   * @param y - 屏幕 Y（CSS 像素）
   */
  readDepthAt(x: number, y: number): Promise<number>;

  /**
   * Read a geometry position using the supplied submitted frame's inverse VP snapshot.
   * @param x CSS pixel X.
   * @param y CSS pixel Y.
   * @param inverseVPMatrix Inverse matrix of the rendered frame; copied before awaiting the GPU.
   * @returns Float64 position in that matrix's coordinate space, or null for background/outside.
   * @example await engine.readWorldAt(400, 300, frame.inverseVP);
   * @stability experimental
   */
  readWorldAt(x: number, y: number, inverseVPMatrix: Mat4f | Mat4d): Promise<Vec3d | null>;

  /**
   * Cancel pending readbacks and release owned attachments; idempotent.
   * @returns Nothing; shared L1 services remain owned by the caller.
   * @example engine.destroy();
   * @stability experimental
   */
  destroy(): void;

  /**
   * 屏幕坐标 + 深度反投影到世界坐标（列主序 `inverseVPMatrix`）。
   *
   * @param screenX - 屏幕 X（CSS 像素）
   * @param screenY - 屏幕 Y（CSS 像素）
   * @param depth - 归一化深度（Reversed-Z：1 近 0 远）
   * @param inverseVPMatrix - 视图投影逆矩阵（列主序 Mat4f）
   */
  unprojectScreenToWorld(screenX: number, screenY: number, depth: number, inverseVPMatrix: Mat4f | Mat4d): Vec3f;

  /**
   * 三维屏幕点转大地坐标：反向近 1 / 远 0 射线段与 WGS84 椭球求交，CPU 使用 Float64。
   *
   * @param screenX - 屏幕 X（CSS 像素）
   * @param screenY - 屏幕 Y（CSS 像素）
   * @param vpMatrix - 为兼容保留的视图投影矩阵参数；射线以逆矩阵为准
   * @param inverseVPMatrix - 视图投影逆矩阵（列主序）
   * @returns `[lon, lat, alt]` 度/米，或 null
   */
  screenToGeodetic(
    screenX: number,
    screenY: number,
    vpMatrix: Mat4f | Mat4d,
    inverseVPMatrix: Mat4f | Mat4d
  ): [number, number, number] | null;

  /**
   * 读取矩形区域内每个像素的原始颜色 ID（`rgba32uint` 的 R 通道 u32，小端）。
   *
   * @param x - 左上角 X（像素，相对拾取纹理）
   * @param y - 左上角 Y
   * @param width - 宽度（像素）
   * @param height - 高度（像素）
   */
  pickRegion(x: number, y: number, width: number, height: number): Promise<Uint32Array>;

  /**
   * 注册图层解析器：`colorId` 为 GPU 写入的完整 u32（可含层槽位打包）。
   *
   * @param layerId - 图层 ID
   * @param resolver - `colorId → PickResult | null`
   */
  registerLayer(layerId: string, resolver: (colorId: number) => PickResult | null): void;

  /**
   * 注销图层解析器。
   *
   * @param layerId - 图层 ID
   */
  unregisterLayer(layerId: string): void;

}

/** Picking surfaces use physical pixels; CSS dimensions default to the same values. */
export type PickingEngineInstance = PickingEngine & {
  /**
   * Resize both attachments atomically; pending copies keep their own staging buffers.
   * @param width Physical width, positive integer.
   * @param height Physical height, positive integer.
   * @param cssWidth Logical viewport width, defaults to physical width.
   * @param cssHeight Logical viewport height, defaults to physical height.
   * @example engine.resizePickingTarget(1600, 1200, 800, 600);
   * @stability experimental
   */
  resizePickingTarget(width: number, height: number, cssWidth?: number, cssHeight?: number): void;
};

/**
 * Create a Color-ID/depth query engine using L1 managed textures and readbacks.
 * @param device Device used by the uploader and texture manager.
 * @param uploader Shared L1 uploader; copies are submitted before the first await.
 * @param textureManager Optional shared L1 texture manager; omitted calls own a private manager.
 * @returns Engine whose destroy must precede destruction of its shared L1 services.
 * @example const picking = createPickingEngine(device, uploader, textures);
 * @stability experimental
 */
export function createPickingEngine(
  device: GPUDevice, uploader: GPUUploader, textureManager?: TextureManager,
): PickingEngineInstance {
  if (!device || !uploader) {
    throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Picking requires a GPU device and uploader.');
  }
  const textures = textureManager ?? createTextureManager(device, createGPUMemoryTracker());
  const controller = new AbortController();
  const resolvers = new Map<string, (id: number) => PickResult | null>();
  let color: TextureHandle | null = null, depth: TextureHandle | null = null;
  let pickW = DEFAULT_PICKING_SIZE as number, pickH = DEFAULT_PICKING_SIZE as number;
  let cssW = pickW, cssH = pickH, destroyed = false;
  // Per-instance CPU scratch keeps ECEF intersection in Float64 without per-query temporaries.
  const nearPoint = new Float64Array(3), farPoint = new Float64Array(3), hit = new Float64Array(3);

  /**
   * Reject calls after teardown without issuing commands on stale attachments.
   * @returns Nothing when the instance is alive.
   * @example assertAlive();
   */
  function assertAlive(): void {
    if (destroyed) throw new GeoForgeError(GeoForgeErrorCode.READBACK_CANCELLED, 'Picking engine has been destroyed.');
  }

  /**
   * Check logical coordinates without snapping an out-of-view query onto edge geometry.
   * @param x CSS X.
   * @param y CSS Y.
   * @returns Whether the point lies inside the current logical viewport.
   * @example inside(0, 0);
   */
  function inside(x: number, y: number): boolean {
    return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < cssW && y < cssH;
  }

  /**
   * Resolve IDs in registration order; resolver failures propagate with their layer context.
   * @param id GPU color ID; zero is background.
   * @returns The first resolved feature, or null.
   * @example resolve(7);
   */
  function resolve(id: number): PickResult | null {
    if (id === 0) return null;
    for (const [layerId, resolver] of resolvers) {
      try {
        const result = resolver(id);
        if (result) return result;
      } catch (cause) {
        throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Picking resolver failed.', { layerId, id },
          cause instanceof Error ? cause : undefined);
      }
    }
    return null;
  }

  /**
   * Decode a physical color rectangle from the actual returned bytes.
   * @param x Physical X.
   * @param y Physical Y.
   * @param width Positive physical width.
   * @param height Positive physical height.
   * @returns Compact R-channel IDs; the copy is submitted synchronously on entry.
   * @example await readIds(0, 0, 2, 2);
   */
  async function readIds(x: number, y: number, width: number, height: number): Promise<Uint32Array> {
    const bytes = await uploader.readbackTexture(color!, x, y, width, height, controller.signal);
    const rgba = new Uint32Array(bytes), ids = new Uint32Array(width*height);
    for (let i = 0; i < ids.length; i++) ids[i] = rgba[i*4];
    return ids;
  }

  /**
   * Read a depth pixel without delaying its copy until a later rendered frame.
   * @param x Physical X.
   * @param y Physical Y.
   * @returns Raw reversed depth; malformed data is an error, never a fake background.
   * @example await readDepth(4, 8);
   */
  async function readDepth(x: number, y: number): Promise<number> {
    const bytes = await uploader.readbackTexture(depth!, x, y, 1, 1, controller.signal);
    const value = new Float32Array(bytes)[0];
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Invalid reversed depth readback.', { value });
    }
    return value;
  }

  const engine: PickingEngineInstance = {
    renderPickingFrame(graph, encoder): void {
      assertAlive();
      if (!graph?.passes || !encoder) {
        throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Picking requires a graph and encoder.');
      }
      const pass = encoder.beginRenderPass({label: PICKING_LABEL,
        colorAttachments: [{view: color!.view, clearValue: {r:0,g:0,b:0,a:0}, loadOp:'clear', storeOp:'store'}],
        depthStencilAttachment: {view:depth!.view, depthClearValue:REVERSED_DEPTH_CLEAR, depthLoadOp:'clear', depthStoreOp:'store'},
      });
      // A failed callback invalidates this encoding operation; never report partial results as a successful frame.
      try {
        for (const [id, candidate] of graph.passes) {
          if (!candidate || typeof candidate !== 'object') continue;
          const entry = candidate as { encodePicking?: (pass: GPURenderPassEncoder, color: GPUTextureView, depth: GPUTextureView) => void };
          if (typeof entry.encodePicking !== 'function') continue;
          try { entry.encodePicking(pass, color!.view, depth!.view); }
          catch (cause) {
            throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Picking pass encoding failed.', { passId:id },
              cause instanceof Error ? cause : undefined);
          }
        }
      } finally { pass.end(); }
    },

    async pickAt(x, y): Promise<PickResult | null> {
      assertAlive();
      if (!inside(x,y)) return null;
      const ids = await readIds(Math.floor(x*pickW/cssW),Math.floor(y*pickH/cssH),1,1);
      return resolve(ids[0]);
    },

    async pickInRect(x1,y1,x2,y2): Promise<PickResult[]> {
      assertAlive();
      if (![x1,y1,x2,y2].every(Number.isFinite)) {
        throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Picking rectangle must be finite.');
      }
      const x = Math.max(0,Math.floor(Math.min(x1,x2)*pickW/cssW));
      const y = Math.max(0,Math.floor(Math.min(y1,y2)*pickH/cssH));
      const right = Math.min(pickW-1,Math.floor(Math.max(x1,x2)*pickW/cssW));
      const bottom = Math.min(pickH-1,Math.floor(Math.max(y1,y2)*pickH/cssH));
      if (right < x || bottom < y) return [];
      const ids = await readIds(x,y,right-x+1,bottom-y+1);
      const results: PickResult[] = [], seen = new Set<number>();
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const result = resolve(id);
        if (result) results.push(result);
      }
      return results;
    },

    async raycast(_origin, _direction, _maxDistance): Promise<PickResult[]> {
      assertAlive();
      throw new GeoForgeError(GeoForgeErrorCode.UNSUPPORTED_OPERATION,
        'General scene raycasting requires a scene geometry provider.', { operation:'PickingEngine.raycast' });
    },

    async readDepthAt(x,y): Promise<number> {
      assertAlive();
      if (!inside(x,y)) {
        throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Depth coordinate is outside the viewport.', { x,y });
      }
      return readDepth(Math.floor(x*pickW/cssW),Math.floor(y*pickH/cssH));
    },

    async readWorldAt(x,y,inverseVPMatrix): Promise<Vec3d | null> {
      assertAlive();
      if (!inside(x,y)) return null;
      // Capture the matrix and physical pixel center before another frame/resize can change either.
      const inverse = new Float64Array(inverseVPMatrix);
      const px = Math.floor(x*pickW/cssW), py = Math.floor(y*pickH/cssH);
      const nx = 2*(px+0.5)/pickW-1, ny = 1-2*(py+0.5)/pickH;
      const position = new Float64Array(3);
      unprojectNormalized(position,nx,ny,1,inverse);
      const value = await readDepth(px,py);
      return hasGeometryDepth(value) ? unprojectNormalized(position,nx,ny,value,inverse) : null;
    },

    unprojectScreenToWorld(x,y,value,inverseVPMatrix): Vec3f {
      assertAlive();
      // Keep the established Float32 output type while the homogeneous calculation uses JS doubles.
      return unprojectNormalized(new Float32Array(3),2*x/cssW-1,1-2*y/cssH,value,inverseVPMatrix);
    },

    screenToGeodetic(x,y,_vpMatrix,inverseVPMatrix): [number,number,number] | null {
      assertAlive();
      if (!inside(x,y)) return null;
      try {
        unprojectNormalized(nearPoint,2*x/cssW-1,1-2*y/cssH,1,inverseVPMatrix);
        unprojectNormalized(farPoint,2*x/cssW-1,1-2*y/cssH,0,inverseVPMatrix);
      } catch (cause) {
        if (cause instanceof GeoForgeError && cause.code === GeoForgeErrorCode.INVALID_PROJECTION) return null;
        throw cause;
      }
      if (!intersectWGS84Segment(hit,nearPoint,farPoint)) return null;
      ecefToGeodetic(hit,hit[0],hit[1],hit[2]);
      return [hit[0]*180/Math.PI,hit[1]*180/Math.PI,hit[2]];
    },

    async pickRegion(x,y,width,height): Promise<Uint32Array> {
      assertAlive();
      if (![x,y,width,height].every(Number.isInteger) || width <= 0 || height <= 0) {
        throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Picking region requires integer coordinates and positive dimensions.');
      }
      const left=Math.max(0,x), top=Math.max(0,y);
      const right=Math.min(pickW,x+width), bottom=Math.min(pickH,y+height);
      if (right <= left || bottom <= top) return new Uint32Array(0);
      return readIds(left,top,right-left,bottom-top);
    },

    registerLayer(layerId,resolver): void {
      assertAlive();
      if (typeof layerId !== 'string' || !layerId || typeof resolver !== 'function') {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Picking registration requires a layer ID and resolver.');
      }
      resolvers.set(layerId,resolver);
    },
    unregisterLayer(layerId): void { assertAlive(); resolvers.delete(layerId); },

    resizePickingTarget(width,height,cssWidth=width,cssHeight=height): void {
      assertAlive();
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
        || !Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth <= 0 || cssHeight <= 0) {
        throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Picking viewport dimensions are invalid.');
      }
      if (width > device.limits.maxTextureDimension2D || height > device.limits.maxTextureDimension2D) {
        throw new GeoForgeError(GeoForgeErrorCode.TEXTURE_SIZE_EXCEEDED, 'Picking viewport exceeds the device limit.', { width,height });
      }
      if (!color || width !== pickW || height !== pickH) {
        // Allocate the replacement pair first so an allocation failure preserves both old attachments.
        const nextColor = textures.create({label:PICKING_LABEL+'-color',size:[width,height],format:PICKING_COLOR_FORMAT,
          usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING});
        let nextDepth: TextureHandle;
        try {
          nextDepth = textures.create({label:PICKING_LABEL+'-depth',size:[width,height],format:SCENE_DEPTH_FORMAT,
            usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING});
        } catch (cause) { textures.release(nextColor); throw cause; }
        if (color) textures.release(color);
        if (depth) textures.release(depth);
        color=nextColor; depth=nextDepth; pickW=width; pickH=height;
      }
      cssW=cssWidth; cssH=cssHeight;
    },

    destroy(): void {
      if (destroyed) return;
      destroyed=true;
      controller.abort();
      if (color) textures.release(color);
      if (depth) textures.release(depth);
      color=null; depth=null; resolvers.clear();
      if (!textureManager) textures.destroyAll();
    },
  };
  engine.resizePickingTarget(DEFAULT_PICKING_SIZE,DEFAULT_PICKING_SIZE);
  return engine;
}
