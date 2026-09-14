/** L2 floating Reversed-Z stencil policy; L1 owns all attachments and memory. */
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { REVERSED_DEPTH_CLEAR, REVERSED_DEPTH_COMPARE, STENCIL_DEPTH_FORMAT } from '../../../core/src/math/depth.ts';
import { createTextureManager, type TextureManager, type TextureHandle } from '../l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../l1/memory-tracker.ts';

/** Full eight-bit stencil comparison/write mask. */
const STENCIL_FULL_MASK = 0xff;

/** Attachment options fixed for a manager's lifetime. @stability experimental */
export interface StencilOptions {
  /** Must match color attachments; 1 by default, or 4 for native MSAA. */
  sampleCount?: 1 | 4;
}

/** Native floating depth/stencil attachments and immutable GIS stencil presets. */
export interface StencilManager {
  /** Whether the device enabled depth32float-stencil8; unsupported managers allocate nothing. */
  readonly supported: boolean;
  /** Native combined format; its depth-only aspect is depth32float. */
  readonly format: typeof STENCIL_DEPTH_FORMAT;
  /** Sample count fixed at construction. */
  readonly sampleCount: 1 | 4;
  /**
   * Get a borrowed cached attachment. Resize preserves older attachments until explicit release.
   * @param width - Positive physical pixel width within device limits.
   * @param height - Positive physical pixel height within device limits.
   * @returns Borrowed texture. Never call its native destroy method.
   * @example const texture = stencil.getStencilTexture(1280, 720);
   * @stability experimental
   */
  getStencilTexture(width: number, height: number): GPUTexture;
  /**
   * Allocate an independent attachment, including a managed handle for depth readback.
   * @param width - Positive physical pixel width.
   * @param height - Positive physical pixel height.
   * @returns Owned L1 handle; release through this manager after submitting its last commands.
   * @example const target = stencil.createStencilTexture(1280, 720);
   * @stability experimental
   */
  createStencilTexture(width: number, height: number): TextureHandle;
  /**
   * Get a reusable full-aspect pass attachment with synchronized depth/stencil load operations.
   * @param resource - An owned handle or borrowed texture from this manager.
   * @param loadOp - Clear both aspects to zero by default, or load both for subsequent passes.
   * @returns Frozen attachment descriptor; both aspects are stored, and both are writable.
   * @example encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: stencil.getStencilAttachment(target) });
   * @stability experimental
   */
  getStencilAttachment(resource: TextureHandle | GPUTexture, loadOp?: GPULoadOp): GPURenderPassDepthStencilAttachment;
  /**
   * Release an owned attachment; repeated calls and foreign resources are harmless.
   * @param resource - Handle or texture whose commands have all been submitted or discarded.
   * @example device.queue.submit([commands]); stencil.releaseStencilTexture(target);
   * @stability experimental
   */
  releaseStencilTexture(resource: TextureHandle | GPUTexture): void;
  /**
   * Release all owned attachments. Discard unsubmitted encoders before calling this method.
   * @example stencil.destroy();
   * @stability experimental
   */
  destroy(): void;
  /** Frozen preset states; front and back faces have identical semantics. */
  readonly presets: {
    /** Write the polygon's stencil footprint without modifying depth or color. */
    readonly polygonMask: {
      /** Reference passed to setStencilReference; the default mask classification is 1. */
      readonly reference: 1;
      /** Always replace stencil for covered fragments, preserving existing scene depth. */
      readonly depthStencilState: GPUDepthStencilState;
      /** No color writes in a mask-only pass. */
      readonly colorWriteMask: GPUColorWriteFlags;
    };
    /** Write terrain depth/classification, then overlay exactly coplanar classified fragments. */
    readonly terrainDrape: {
      /** Shared reference for writing and testing terrain. */
      readonly reference: 2;
      /** Only the nearest terrain surface writes depth and stencil. */
      readonly writeState: GPUDepthStencilState;
      /** Exact depth equality is intentional; nearer/farther fragments are not draped. */
      readonly testState: GPUDepthStencilState;
    };
    /** Shade visible fragments outside a separately written classification. */
    readonly invertedClassification: {
      /** Reference used by both the preceding classification write and this inverted test. */
      readonly reference: 3;
      /** Keep stencil and depth; accept greater depth and a different stencil value. */
      readonly depthStencilState: GPUDepthStencilState;
    };
  };
}

/** An owned handle and its cached, immutable render-pass descriptors. */
interface StencilRecord {
  /** Attachment whose native texture acts as the ownership key. */
  handle: TextureHandle;
  /** First pass: clear depth and stencil to zero. */
  clear: GPURenderPassDepthStencilAttachment;
  /** Subsequent pass: preserve both aspects. */
  load: GPURenderPassDepthStencilAttachment;
}

/**
 * Build a deeply frozen, symmetric front/back stencil state.
 * @param depthCompare - Reversed depth policy, or always/equal for a deliberate mask/overlay.
 * @param depthWriteEnabled - Whether accepted fragments write scene depth.
 * @param compare - Stencil comparison against the pass reference.
 * @param replace - Whether passing fragments replace stencil with the reference.
 * @returns Native pipeline descriptor for a floating combined attachment.
 * @example stencilState('greater', true, 'always', true);
 */
function stencilState(depthCompare: GPUCompareFunction, depthWriteEnabled: boolean,
  compare: GPUCompareFunction, replace: boolean): GPUDepthStencilState {
  const face: GPUStencilFaceState = Object.freeze({ compare, failOp: 'keep', depthFailOp: 'keep', passOp: replace ? 'replace' : 'keep' });
  // Sharing an immutable face keeps the two winding directions consistent.
  return Object.freeze({ format: STENCIL_DEPTH_FORMAT, depthCompare, depthWriteEnabled,
    stencilFront: face, stencilBack: face, stencilReadMask: STENCIL_FULL_MASK,
    stencilWriteMask: replace ? STENCIL_FULL_MASK : 0,
    depthBias: 0, depthBiasSlopeScale: 0, depthBiasClamp: 0 });
}

/**
 * Create a stencil owner with optional shared L1 allocation and native multisampling.
 * @param device - Borrowed GPU device; this manager never destroys it.
 * @param textureManager - Shared engine allocator, or a lazy private L1 allocator when omitted.
 * @param options - Fixed attachment sample count, default one.
 * @returns Lazy manager. Allocation on an unsupported device throws a structured error.
 * @example const stencil = createStencilManager(device, l1.textureManager, { sampleCount: 4 });
 * @stability experimental
 */
export function createStencilManager(device: GPUDevice, textureManager?: TextureManager,
  options: StencilOptions = {}): StencilManager {
  if (!device || typeof device.features?.has !== 'function' || !device.limits ||
      !options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => key !== 'sampleCount') ||
      (options.sampleCount !== undefined && options.sampleCount !== 1 && options.sampleCount !== 4) ||
      (textureManager !== undefined && (!textureManager || typeof textureManager.create !== 'function' || typeof textureManager.release !== 'function'))) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_STENCIL_CONFIG, 'StencilManager requires a device, valid L1 service and a sample count of 1 or 4.', {});
  }
  const sampleCount = options.sampleCount ?? 1;
  const supported = device.features.has(STENCIL_DEPTH_FORMAT);
  const owned = new Map<GPUTexture, StencilRecord>();
  let textures = textureManager, cached: StencilRecord | undefined, destroyed = false;
  const presets: StencilManager['presets'] = Object.freeze({
    polygonMask: Object.freeze({ reference: 1, depthStencilState: stencilState('always', false, 'always', true), colorWriteMask: 0 }),
    terrainDrape: Object.freeze({ reference: 2, writeState: stencilState(REVERSED_DEPTH_COMPARE, true, 'always', true), testState: stencilState('equal', false, 'equal', false) }),
    invertedClassification: Object.freeze({ reference: 3, depthStencilState: stencilState(REVERSED_DEPTH_COMPARE, false, 'not-equal', false) }),
  });
  /** @returns Nothing when alive. @example assertAlive(); */
  function assertAlive(): void {
    if (destroyed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'StencilManager has been destroyed.', {});
  }
  /** @param resource - Candidate owned handle or texture. @returns Matching record, or undefined. @example findRecord(target); */
  function findRecord(resource: TextureHandle | GPUTexture): StencilRecord | undefined {
    if (!resource || typeof resource !== 'object') return undefined;
    const texture = 'texture' in resource ? resource.texture : resource;
    const record = owned.get(texture);
    // A forged handle wrapping a real texture must not gain ownership of that texture.
    return record && (resource === texture || resource === record.handle) ? record : undefined;
  }
  /** @param width - Physical width. @param height - Physical height. @returns New record, preserving all previous allocations on failure. @example allocate(800,600); */
  function allocate(width: number, height: number): StencilRecord {
    assertAlive();
    const limit = device.limits.maxTextureDimension2D;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || width > limit || height > limit) {
      throw new GeoForgeError(GeoForgeErrorCode.TEXTURE_SIZE_EXCEEDED, 'Stencil dimensions must be positive integers within device limits.', { width, height, limit });
    }
    // Initialization remains available on devices without stencil; only this optional operation fails.
    if (!supported) throw new GeoForgeError(GeoForgeErrorCode.UNSUPPORTED_OPERATION,
      'Floating stencil requires the depth32float-stencil8 device feature; request it when creating the device.', { feature: STENCIL_DEPTH_FORMAT });
    textures ??= createTextureManager(device, createGPUMemoryTracker());
    const handle = textures.create({ size: { width, height }, format: STENCIL_DEPTH_FORMAT, sampleCount,
      dimension: '2d', mipLevelCount: 1, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING |
        (sampleCount === 1 ? GPUTextureUsage.COPY_SRC : 0) }, 'gis-forge-stencil-depth');
    const clear: GPURenderPassDepthStencilAttachment = Object.freeze({ view: handle.view,
      depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: REVERSED_DEPTH_CLEAR,
      stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 0 });
    const load: GPURenderPassDepthStencilAttachment = Object.freeze({ view: handle.view,
      depthLoadOp: 'load', depthStoreOp: 'store', stencilLoadOp: 'load', stencilStoreOp: 'store' });
    const record = { handle, clear, load }; owned.set(handle.texture, record); return record;
  }
  return {
    supported, format: STENCIL_DEPTH_FORMAT, sampleCount, presets,
    /** @see StencilManager.getStencilTexture */
    getStencilTexture(width, height) {
      assertAlive();
      if (cached?.handle.width === width && cached.handle.height === height) return cached.handle.texture;
      // Commit the new cache only after allocation succeeds. Old encoders may still reference older records.
      cached = allocate(width, height); return cached.handle.texture;
    },
    /** @see StencilManager.createStencilTexture */
    createStencilTexture(width, height) { return allocate(width, height).handle; },
    /** @see StencilManager.getStencilAttachment */
    getStencilAttachment(resource, loadOp = 'clear') {
      assertAlive(); const record = findRecord(resource);
      if (!record || (loadOp !== 'clear' && loadOp !== 'load')) throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_STENCIL_CONFIG, 'Stencil attachment must be owned, with a clear or load operation.', { loadOp });
      return record[loadOp];
    },
    /** @see StencilManager.releaseStencilTexture */
    releaseStencilTexture(resource) {
      const record = findRecord(resource); if (!record) return;
      owned.delete(record.handle.texture); if (record === cached) cached = undefined;
      textures!.release(record.handle);
    },
    /** @see StencilManager.destroy */
    destroy() {
      if (destroyed) return; destroyed = true;
      for (const record of owned.values()) textures!.release(record.handle);
      owned.clear(); cached = undefined;
      if (!textureManager) textures?.destroyAll();
    },
  };
}
