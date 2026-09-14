/** L2 distance fog configuration and finite Reversed-Z shader inputs. GPU resources belong to the caller. */
import { assertClipDistances } from '../../../core/src/math/depth.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import type { SkyConfig } from './sky-renderer.ts';
import FOG_WGSL_SNIPPET from '../wgsl/fog.wgsl?raw';
import DEPTH_WGSL_SNIPPET from '../wgsl/depth/linearize-depth.wgsl?raw';

/** Distance fog configuration; colors are CSS sRGB, distances are normalized positive view distances. @stability experimental */
export interface FogConfig {
  /** Whether geometry receives fog; background is always preserved. @default true */
  enabled: boolean;
  /** CSS hexadecimal RGB/RGBA, converted to linear RGB for the shader. @default '#2a3a5a' */
  fogColor: string;
  /** Start at (viewDistance-near)/(far-near), in [0, fogEnd). @default 0.5 */
  fogStart: number;
  /** End at (viewDistance-near)/(far-near), in (fogStart, 1]. @default 0.95 */
  fogEnd: number;
  /** Attenuation curve. @default 'exponential' */
  fogType: 'linear' | 'exponential' | 'exponential-squared';
  /** Nonnegative finite density before zoom scaling, representable as f32. @default 2 */
  fogDensity: number;
}

/** Camera metadata of the frame that produced the sampled depth; no default projection is inferred. @stability experimental */
export interface FogDepthParameters {
  /** Positive finite near distance, in the camera's view-space units. */
  nearPlane: number;
  /** Finite far distance greater than near, in the same units. */
  farPlane: number;
  /** Actual projection used to write the depth32float attachment. */
  depthProjection: 'perspective' | 'orthographic';
}

/** CPU snapshot corresponding to the 48-byte WGSL FogUniforms layout. @stability experimental */
export interface FogUniforms {
  /** Linear RGB and unassociated fog opacity, each in [0,1]. */
  fogColor: [number, number, number, number];
  /** Normalized view-distance start. */
  fogStart: number;
  /** Normalized view-distance end. */
  fogEnd: number;
  /** Density multiplied by clamp(1-(zoom-5)/10, 0.1, 1). */
  fogDensity: number;
  /** 0=linear, 1=exponential, 2=exponential-squared; packed as u32. */
  fogType: 0 | 1 | 2;
  /** Validated f32 near distance. */
  nearPlane: number;
  /** Validated f32 far distance. */
  farPlane: number;
  /** 0=perspective, 1=orthographic; packed as u32. */
  depthProjection: 0 | 1;
  /** 0=disabled, 1=enabled; packed as u32. */
  enabled: 0 | 1;
}

/** Uniform byte size, including four trailing camera/enable scalars and their alignment. @stability experimental */
export const FOG_UNIFORM_SIZE = 48;
/** Smallest normal f32, avoiding a zero divisor on GPUs which flush subnormals. */
const MIN_NORMAL_F32 = 2 ** -126;
/** CSS sRGB transfer threshold; alpha remains linear coverage. */
const SRGB_LINEAR_LIMIT = 0.04045;

/** Public fog configuration service; frame-loop callers reuse output/storage. @stability experimental */
export interface FogManager {
  /** Atomically validate and merge a partial configuration; reject invalid/unknown fields. @param config - Configuration patch. @stability experimental */
  setConfig(config: Partial<FogConfig>): void;
  /** Return a detached configuration snapshot. @returns A new snapshot. @stability experimental */
  getConfig(): FogConfig;
  /** Compute the frame's uniforms. @param zoom - Finite camera zoom. @param depth - Actual frame projection. @param out - Optional reusable output. @returns Output snapshot. @stability experimental */
  computeUniforms(zoom: number, depth: FogDepthParameters, out?: FogUniforms): FogUniforms;
  /** Pack all f32/u32 fields, without frame allocations. @param target - Caller-owned view of at least 48 bytes. @param zoom - Finite zoom. @param depth - Actual frame projection. @returns target. @stability experimental */
  writeUniforms(target: DataView, zoom: number, depth: FogDepthParameters): DataView;
  /** @deprecated Canvas fog is unsupported; always throws UNSUPPORTED_OPERATION without touching ctx. @stability experimental */
  applyToCanvas2D(ctx: CanvasRenderingContext2D, width: number, height: number, horizonY: number, pitch: number): void;
  /** Return the complete fog/depth helper module for ShaderAssembler. @returns WGSL helpers; caller supplies bindings and entry point. @stability experimental */
  getWGSLSource(): string;
  /** Compare actual RGBA values against the sky configuration. @param skyConfig - Sky configuration. @returns Whether colors differ. @stability experimental */
  shouldSync(skyConfig: SkyConfig): boolean;
}

/**
 * Raise a structured validation error before changing any accepted configuration or caller output.
 * @param message - Description of the invalid fog input.
 * @param context - Relevant diagnostic values.
 * @returns Never returns.
 * @example invalidFog('Unknown fog type', { fogType: 'bad' });
 */
function invalidFog(message: string, context: Record<string, unknown> = {}): never {
  throw new GeoForgeError(GeoForgeErrorCode.INVALID_FOG_CONFIG, message, context);
}

/**
 * Decode a CSS hexadecimal color into linear RGB and unchanged alpha.
 * @param value - #rgb, #rgba, #rrggbb or #rrggbbaa; surrounding whitespace is permitted.
 * @returns Newly allocated tuple; used only for configuration changes, never for each frame.
 * @example parseFogColor('#80808080');
 */
function parseFogColor(value: string): FogUniforms['fogColor'] {
  if (typeof value !== 'string' || !/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value.trim())) {
    invalidFog('Fog color must be a CSS hexadecimal RGB or RGBA value.', { fogColor: value });
  }
  let hex = value.trim().slice(1);
  if (hex.length <= 4) hex = Array.from(hex, character => character + character).join('');
  // Decode only RGB through the sRGB transfer function; applying it to alpha changes coverage.
  const color: FogUniforms['fogColor'] = [0, 0, 0, hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1];
  for (let i = 0; i < 3; i++) {
    const srgb = parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255;
    color[i] = srgb <= SRGB_LINEAR_LIMIT ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  }
  return color;
}

/**
 * Validate a complete candidate, including its actual f32 range after packing.
 * @param candidate - Merged configuration, not yet published.
 * @returns Parsed linear color for the accepted candidate.
 * @example validateConfig({ enabled: true, fogColor: '#fff', fogStart: 0, fogEnd: 1, fogType: 'linear', fogDensity: 2 });
 */
function validateConfig(candidate: FogConfig): FogUniforms['fogColor'] {
  if (typeof candidate.enabled !== 'boolean' || !Number.isFinite(candidate.fogStart) || !Number.isFinite(candidate.fogEnd) ||
      candidate.fogStart < 0 || candidate.fogEnd > 1 || candidate.fogStart >= candidate.fogEnd ||
      Math.fround(candidate.fogEnd) - Math.fround(candidate.fogStart) < MIN_NORMAL_F32) {
    invalidFog('Fog requires a boolean enabled and an f32 range 0 <= start < end <= 1.', { ...candidate });
  }
  if (!['linear', 'exponential', 'exponential-squared'].includes(candidate.fogType) ||
      !Number.isFinite(candidate.fogDensity) || candidate.fogDensity < 0 || !Number.isFinite(Math.fround(candidate.fogDensity))) {
    invalidFog('Fog requires a known attenuation curve and a nonnegative finite f32 density.', { ...candidate });
  }
  return parseFogColor(candidate.fogColor);
}

/**
 * Validate the real frame metadata before modifying uniforms; no ordinary/log depth is accepted.
 * @param zoom - Actual finite zoom.
 * @param depth - Actual projection and finite clip distances of the depth producer.
 * @example validateFrame(5, { nearPlane: 1, farPlane: 100, depthProjection: 'perspective' });
 */
function validateFrame(zoom: number, depth: FogDepthParameters): void {
  if (!Number.isFinite(zoom) || depth === null || typeof depth !== 'object' || Array.isArray(depth)) {
    invalidFog('Fog uniforms require a finite zoom and explicit frame depth parameters.', { zoom });
  }
  // Iteration does not allocate a key array in the frame loop; unknown overrides cannot be ignored.
  for (const key in depth) {
    if (key !== 'nearPlane' && key !== 'farPlane' && key !== 'depthProjection') invalidFog('Unknown fog depth field.', { key });
  }
  if (depth.depthProjection !== 'perspective' && depth.depthProjection !== 'orthographic') {
    invalidFog('Fog requires perspective or orthographic finite Reversed-Z.', { depthProjection: depth.depthProjection });
  }
  assertClipDistances(depth.nearPlane, depth.farPlane);
  const near = Math.fround(depth.nearPlane), far = Math.fround(depth.farPlane);
  if (near < MIN_NORMAL_F32 || !Number.isFinite(far) || far - near < MIN_NORMAL_F32) {
    invalidFog('Fog clip distances and their interval must remain finite, positive and distinct in GPU f32.', { nearPlane: depth.nearPlane, farPlane: depth.farPlane });
  }
}

/**
 * Allocate an independent reusable output once, outside the frame loop.
 * @returns A fully initialized snapshot which computeUniforms will overwrite.
 * @example const uniforms = createSnapshot();
 */
function createSnapshot(): FogUniforms {
  return { fogColor: [0, 0, 0, 1], fogStart: 0, fogEnd: 1, fogDensity: 0, fogType: 0,
    nearPlane: 1, farPlane: 2, depthProjection: 0, enabled: 0 };
}

/**
 * Create a distance fog configuration service. No buffers, textures or Canvas rendering are owned here.
 * @param options - Optional initial fog configuration.
 * @returns Manager; reuse a DataView with writeUniforms for frame updates.
 * @example const fog = createFogManager(); fog.writeUniforms(new DataView(new ArrayBuffer(FOG_UNIFORM_SIZE)), 5, { nearPlane: 1, farPlane: 100, depthProjection: 'perspective' });
 * @stability experimental
 */
export function createFogManager(options?: { config?: Partial<FogConfig> }): FogManager {
  let config: FogConfig = { enabled: true, fogColor: '#2a3a5a', fogStart: 0.5, fogEnd: 0.95,
    fogType: 'exponential', fogDensity: 2 };
  let color = parseFogColor(config.fogColor);
  const scratch = createSnapshot();
  // Supply the shared depth helper once so fragment callers cannot accidentally use a divergent decoder.
  const source = DEPTH_WGSL_SNIPPET + '\n' + FOG_WGSL_SNIPPET;
  const manager: FogManager = {
    /** @see FogManager.setConfig */
    setConfig(partial) {
      if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) invalidFog('Fog update must be an object.');
      for (const key of Object.keys(partial)) {
        if (!Object.hasOwn(config, key)) invalidFog('Unknown fog configuration field.', { key });
      }
      // Validate the entire candidate and parse its color before publishing either value.
      const candidate = { ...config, ...partial };
      const nextColor = validateConfig(candidate);
      config = candidate; color = nextColor;
    },
    /** @see FogManager.getConfig */
    getConfig() { return { ...config }; },
    /** @see FogManager.computeUniforms */
    computeUniforms(zoom, depth, out) {
      validateFrame(zoom, depth);
      if (out !== undefined && (out === null || !Array.isArray(out.fogColor) || out.fogColor.length !== 4)) {
        invalidFog('Reusable fog output requires a four-component color tuple.');
      }
      const result = out ?? createSnapshot();
      // A caller's result never aliases the cached configuration color or another returned snapshot.
      for (let i = 0; i < 4; i++) result.fogColor[i] = color[i];
      result.fogStart = Math.fround(config.fogStart); result.fogEnd = Math.fround(config.fogEnd);
      result.fogDensity = Math.fround(config.fogDensity * Math.min(1, Math.max(0.1, 1 - (zoom - 5) / 10)));
      result.fogType = config.fogType === 'linear' ? 0 : config.fogType === 'exponential' ? 1 : 2;
      result.nearPlane = Math.fround(depth.nearPlane); result.farPlane = Math.fround(depth.farPlane);
      result.depthProjection = depth.depthProjection === 'perspective' ? 0 : 1; result.enabled = config.enabled ? 1 : 0;
      return result;
    },
    /** @see FogManager.writeUniforms */
    writeUniforms(target, zoom, depth) {
      if (!(target instanceof DataView) || target.byteLength < FOG_UNIFORM_SIZE) {
        invalidFog('Fog uniform target must be a DataView with at least 48 bytes.');
      }
      const data = manager.computeUniforms(zoom, depth, scratch);
      // DataView honors an existing byteOffset; integer fields must not be uploaded as float bit patterns.
      for (let i = 0; i < 4; i++) target.setFloat32(i * 4, data.fogColor[i], true);
      target.setFloat32(16, data.fogStart, true); target.setFloat32(20, data.fogEnd, true);
      target.setFloat32(24, data.fogDensity, true); target.setUint32(28, data.fogType, true);
      target.setFloat32(32, data.nearPlane, true); target.setFloat32(36, data.farPlane, true);
      target.setUint32(40, data.depthProjection, true); target.setUint32(44, data.enabled, true);
      return target;
    },
    /** @see FogManager.applyToCanvas2D */
    applyToCanvas2D() {
      throw new GeoForgeError(GeoForgeErrorCode.UNSUPPORTED_OPERATION,
        'Canvas fog is unsupported. Use the WebGPU fog helper with the actual frame depth attachment.', { method: 'FogManager.applyToCanvas2D' });
    },
    /** @see FogManager.getWGSLSource */
    getWGSLSource() { return source; },
    /** @see FogManager.shouldSync */
    shouldSync(skyConfig) {
      const skyColor = parseFogColor(skyConfig?.fogColor);
      return color.some((component, i) => component !== skyColor[i]);
    },
  };
  if (options?.config !== undefined) manager.setConfig(options.config);
  return manager;
}
