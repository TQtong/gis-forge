// L2 owns depth policy; L1 owns every texture and its memory accounting.
import { createTextureManager, type TextureHandle, type TextureManager } from '../l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../l1/memory-tracker.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { assertReversedZ, assertClipDistances, REVERSED_DEPTH_CLEAR,
  REVERSED_DEPTH_COMPARE, SCENE_DEPTH_FORMAT } from '../../../core/src/math/depth.ts';
import logDepthVertexWgsl from '../wgsl/depth/log-depth-vertex.wgsl?raw';
import logDepthFragmentWgsl from '../wgsl/depth/log-depth-fragment.wgsl?raw';
import linearizeDepthWgsl from '../wgsl/depth/linearize-depth.wgsl?raw';

/** Initial near distance; the active camera must publish its actual clips before consumption. */
const DEFAULT_NEAR_PLANE = 0.1;
/** Finite initial far distance in world units. */
const DEFAULT_FAR_PLANE = 1e7;
/** WGSL may flush smaller f32 values to zero; near must remain a positive normal number. */
const MINIMUM_NORMAL_F32 = 2 ** -126;

/** Immutable finite Reversed-Z configuration. */
export interface DepthConfig {
  /** Mandatory: near maps to one and far to zero. */
  readonly useReversedZ: true;
  /** @deprecated Logarithmic depth is disabled; retained as a false-valued compatibility field. */
  readonly useLogarithmicDepth: false;
  /** Positive near distance in the same units as the camera. */
  readonly nearPlane: number;
  /** Finite far distance greater than nearPlane. */
  readonly farPlane: number;
  /** Scene attachment format, always depth32float. */
  readonly depthFormat: typeof SCENE_DEPTH_FORMAT;
}

/** Finite reversed depth policy, shader helpers and managed attachment ownership. */
export interface DepthManager {
  /** Frozen snapshot, replaced only after a valid clip-distance change. */
  readonly config: DepthConfig;
  /** Strict opaque comparison; equal-depth overlays explicitly choose their own policy. */
  readonly depthCompare: typeof REVERSED_DEPTH_COMPARE;
  /** Background clear value. */
  readonly clearDepthValue: typeof REVERSED_DEPTH_CLEAR;
  /** @deprecated Identity vertex compatibility helper; no logarithmic distortion. */
  readonly logDepthVertexCode: string;
  /** @deprecated Clip-to-NDC compatibility helper; also contains a distinct builtin-position helper. */
  readonly logDepthFragmentCode: string;
  /** Finite perspective/orthographic distance and geometry-presence helpers for ShaderAssembler. */
  readonly linearizeDepthCode: string;
  /**
   * Allocate a managed scene depth attachment using this manager's fixed sample count.
   * @param width Positive physical pixel width within device limits.
   * @param height Positive physical pixel height within device limits.
   * @returns Owned L1 handle; single-sample textures support depth readback.
   * @example const target = depth.createDepthTexture(1280, 720);
   * @stability stable
   */
  createDepthTexture(width: number, height: number): TextureHandle;
  /**
   * Release one owned attachment; repeated release and foreign handles are harmless.
   * @param handle Owned handle, after its commands have been submitted.
   * @example depth.releaseDepthTexture(target);
   * @stability stable
   */
  releaseDepthTexture(handle: TextureHandle): void;
  /**
   * Atomically replace the clips. Invalid input leaves the previous snapshot intact.
   * @param near Positive finite near distance representable in WGSL f32.
   * @param far Finite far distance, distinct from near at WGSL precision.
   * @example depth.updateClipPlanes(1, 1e8);
   * @stability stable
   */
  updateClipPlanes(near: number, far: number): void;
  /**
   * Release all owned attachments; an injected shared L1 manager remains usable.
   * @example depth.destroy();
   * @stability stable
   */
  destroy(): void;
}

/**
 * Create the finite reverse-depth policy and lazy managed texture owner.
 * @param device WebGPU device; allocation failures propagate as structured errors.
 * @param config MSAA must match color attachments; reversedZ is mandatory.
 * @param textureManager Optional engine L1 service; otherwise a private L1 owner is created lazily.
 * @returns Depth manager; call destroy before discarding its device or context.
 * @example const depth = createDepthManager(device, { antialias: false, reversedZ: true }, l1.textureManager);
 * @stability stable
 */
export function createDepthManager(
  device: GPUDevice,
  config: { antialias: boolean; reversedZ: true },
  textureManager?: TextureManager,
): DepthManager {
  assertReversedZ(config?.reversedZ);
  if (!device || typeof config.antialias !== 'boolean') {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_DEPTH_CONFIG,
      'DepthManager requires a GPU device and an explicit boolean antialias option.', {});
  }

  const sampleCount = config.antialias ? 4 : 1;
  const owned = new Set<TextureHandle>();
  let textures = textureManager;
  let destroyed = false;
  let snapshot: DepthConfig = Object.freeze({ useReversedZ: true, useLogarithmicDepth: false,
    nearPlane: DEFAULT_NEAR_PLANE, farPlane: DEFAULT_FAR_PLANE, depthFormat: SCENE_DEPTH_FORMAT });

  /**
   * Reject work after teardown before accessing a released GPU service.
   * @example assertLive();
   */
  function assertLive(): void {
    if (destroyed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
      'DepthManager has been destroyed.', {});
  }

  return {
    get config(): DepthConfig { return snapshot; },
    depthCompare: REVERSED_DEPTH_COMPARE,
    clearDepthValue: REVERSED_DEPTH_CLEAR,
    logDepthVertexCode: logDepthVertexWgsl,
    logDepthFragmentCode: logDepthFragmentWgsl,
    linearizeDepthCode: linearizeDepthWgsl,

    createDepthTexture(width: number, height: number): TextureHandle {
      assertLive();
      const limit = device.limits.maxTextureDimension2D;
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
          width <= 0 || height <= 0 || width > limit || height > limit) {
        throw new GeoForgeError(GeoForgeErrorCode.TEXTURE_SIZE_EXCEEDED,
          'Depth attachment dimensions must be positive integers within device limits.', { width, height, limit });
      }
      // The fallback preserves the two-argument factory without creating untracked L2 resources.
      textures ??= createTextureManager(device, createGPUMemoryTracker());
      const handle = textures.create({ size: { width, height }, format: SCENE_DEPTH_FORMAT,
        sampleCount, dimension: '2d', mipLevelCount: 1,
        // Multisampled depth is sampled in shaders, never copied into readback buffers.
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING |
          (sampleCount === 1 ? GPUTextureUsage.COPY_SRC : 0),
      }, 'gis-forge-scene-depth');
      owned.add(handle);
      return handle;
    },

    releaseDepthTexture(handle: TextureHandle): void {
      // Identity protects shared resources from foreign, forged or already released handles.
      if (!owned.delete(handle)) return;
      textures!.release(handle);
    },

    updateClipPlanes(near: number, far: number): void {
      assertLive();
      assertClipDistances(near, far);
      const near32 = Math.fround(near), far32 = Math.fround(far);
      // CPU values can overflow, collapse or flush in WGSL; validate before publishing.
      if (!Number.isFinite(far32) || near32 < MINIMUM_NORMAL_F32 || far32 <= near32) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
          'Depth clip distances must remain positive, finite and distinct in WGSL f32.', { near, far });
      }
      if (snapshot.nearPlane === near && snapshot.farPlane === far) return;
      snapshot = Object.freeze({ ...snapshot, nearPlane: near, farPlane: far });
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      for (const handle of owned) textures!.release(handle);
      owned.clear();
      if (!textureManager) textures?.destroyAll();
    },
  };
}
