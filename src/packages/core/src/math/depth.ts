/** Shared finite Reversed-Z mathematics; all distances are positive view-space distances. */
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';

/** Background value for every scene and shadow depth attachment. */
export const REVERSED_DEPTH_CLEAR = 0 as const;
/** Default opaque geometry comparison; overlay passes may explicitly accept equality. */
export const REVERSED_DEPTH_COMPARE = 'greater' as const;
/** Floating depth is required to preserve the precision benefit of Reversed-Z. */
export const SCENE_DEPTH_FORMAT = 'depth32float' as const;
/** Combined attachment requires the identically named native WebGPU feature. */
export const STENCIL_DEPTH_FORMAT = 'depth32float-stencil8' as const;

/**
 * Identify formats whose depth aspect preserves floating Reversed-Z precision.
 * @param format - Native texture format, before resolving a depth-only view.
 * @returns Whether the texture has a 32-bit floating depth aspect.
 * @example isSceneDepthFormat('depth32float-stencil8');
 * @stability internal
 */
export function isSceneDepthFormat(format: string): format is typeof SCENE_DEPTH_FORMAT | typeof STENCIL_DEPTH_FORMAT {
  return format === SCENE_DEPTH_FORMAT || format === STENCIL_DEPTH_FORMAT;
}

/**
 * Reject ordinary depth at configuration boundaries, including JavaScript callers.
 * @param value - Requested depth convention; must be exactly true.
 * @throws GeoForgeError for any value other than true.
 * @example assertReversedZ(true);
 * @stability stable
 */
export function assertReversedZ(value: unknown): asserts value is true {
  if (value !== true) {
    throw new GeoForgeError(GeoForgeErrorCode.REVERSED_Z_REQUIRED,
      'GIS-Forge requires reversed depth (reversedZ: true).', { reversedZ: value });
  }
}

/**
 * Validate finite perspective/orthographic clip distances before writing any output.
 * @param near - Positive near distance.
 * @param far - Finite far distance greater than near.
 * @example assertClipDistances(0.1, 10000000);
 * @stability stable
 */
export function assertClipDistances(near: number, far: number): void {
  if (!Number.isFinite(near) || !Number.isFinite(far) || near <= 0 || far <= near) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
      'Finite clip distances must satisfy 0 < near < far.', { near, far });
  }
}

/**
 * Write a column-major WebGPU finite reversed perspective without temporary allocations.
 * @param out - Float32 or Float64 destination, at least 16 elements; untouched on failure.
 * @param fovY - Vertical field of view in radians, between zero and pi.
 * @param aspect - Positive width/height ratio.
 * @param near - Near distance, mapped to one.
 * @param far - Finite far distance, mapped to zero.
 * @returns The destination matrix.
 * @example writePerspectiveReversedZ(new Float64Array(16), Math.PI / 4, 1, 1, 1e7);
 * @stability stable
 */
export function writePerspectiveReversedZ<T extends Float32Array | Float64Array>(
  out: T, fovY: number, aspect: number, near: number, far: number,
): T {
  assertClipDistances(near, far);
  if (out.length < 16 || !Number.isFinite(fovY) || fovY <= 0 || fovY >= Math.PI ||
      !Number.isFinite(aspect) || aspect <= 0) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
      'Perspective requires a 16-element output, 0 < fovY < pi and aspect > 0.',
      { fovY, aspect, outputLength: out.length });
  }

  // Factor the product to avoid near*far overflowing for otherwise finite inputs.
  const sy = 1 / Math.tan(fovY / 2);
  const sx = sy / aspect;
  const z = near / (far - near);
  const translation = near * (far / (far - near));
  const toTarget = out instanceof Float32Array ? Math.fround : Number;
  if (!Number.isFinite(toTarget(sx)) || !Number.isFinite(toTarget(sy)) ||
      !Number.isFinite(toTarget(z)) || !Number.isFinite(toTarget(translation)) ||
      toTarget(sx) <= 0 || toTarget(sy) <= 0 || toTarget(translation) <= 0) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
      'Projection coefficients exceed the output precision range.', { fovY, aspect, near, far });
  }

  // Validation precedes all writes so a bad update cannot corrupt the last valid camera.
  out.fill(0, 0, 16);
  out[0] = sx; out[5] = sy;
  out[10] = z; out[11] = -1; out[14] = translation;
  return out;
}

/**
 * Test whether a sampled reversed depth represents geometry; tiny positive values remain valid.
 * @param depth - Raw depth from a depth32float attachment.
 * @returns True only for finite values in (0,1].
 * @example hasGeometryDepth(0.00001); // true
 * @stability stable
 */
export function hasGeometryDepth(depth: number): boolean {
  return Number.isFinite(depth) && depth > REVERSED_DEPTH_CLEAR && depth <= 1;
}

/**
 * Recover positive view distance from finite reversed depth, including the clear value at far.
 * @param depth - Raw depth in [0,1]; caller distinguishes background with hasGeometryDepth.
 * @param near - Positive near distance.
 * @param far - Finite far distance greater than near.
 * @param orthographic - True for an orthographic projection; false for perspective.
 * @returns Positive distance in the same units as the clip distances.
 * @example linearizeReversedDepth(1, 1, 1000); // 1
 * @stability stable
 */
export function linearizeReversedDepth(depth: number, near: number, far: number, orthographic = false): number {
  assertClipDistances(near, far);
  if (!Number.isFinite(depth) || depth < 0 || depth > 1) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,
      'Depth must be finite and inside [0,1].', { depth });
  }
  // Preserve exact endpoints when near/far underflows or far-near loses the near distance.
  if (depth === 0) return far;
  if (depth === 1) return near;
  // Factored interpolation avoids near-end cancellation; division avoids the near*far product.
  return orthographic ? near * depth + far * (1 - depth) : near / (near / far + depth * (1 - near / far));
}
