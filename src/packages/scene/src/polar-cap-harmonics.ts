import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

/**
 * Total float32 elements for both North and South polar harmonic uniform blocks:
 * 5 vec4f slots per pole (`c0`, `a1`, `b1`, `a2`, `b2`), 160 bytes total (16-byte aligned).
 * @stability internal
 */
export const POLAR_HARMONICS_FLOATS = 40;
/** Float32 offset for the North Pole harmonic block (`c0..b2`, 20 floats). @stability internal */
export const NORTH_HARMONIC_OFFSET = 0;
/** Float32 offset for the South Pole harmonic block (`c0..b2`, 20 floats). @stability internal */
export const SOUTH_HARMONIC_OFFSET = 20;
/** Float32 count of a single pole's degree-2 harmonic block (5 × vec4f). */
const POLE_BLOCK_FLOATS = 20;
/** Skip 2 outer border rows when sampling root tiles so 1-px JPEG edge artifacts cannot bias the fill. */
export const POLAR_STRIP_INSET_PX = 2;
/** Average 4 interior pixel rows per longitude column for clean, noise-free boundary color estimation. */
export const POLAR_STRIP_HEIGHT_PX = 4;
/** Texel inset smoothly applied inside polar cap fragments to avoid raw 1-px JPEG tile borders. */
export const POLAR_UV_INSET_TEXELS = 2.5;
/** Polar radial fraction over which boundary UVs smoothly step inward from raw edge row 0 / H-1. */
export const POLAR_INSET_END_FRAC = 0.125;
/** Polar radial fraction over which edge imagery feathers into the C∞-smooth harmonic disk field. */
export const POLAR_BLEND_END_FRAC = 0.35;
/** Mild Fejér/Cesàro damping on order-1 dipole harmonics to prevent Gibbs color overshoot. */
const HARMONIC_ORDER1_DAMPING = 0.85;
/** Mild Fejér/Cesàro damping on order-2 quadrupole harmonics to keep interior tones strictly within range. */
const HARMONIC_ORDER2_DAMPING = 0.55;
/** Minimum alpha channel value (0..255) for a boundary pixel to participate in harmonic fitting. */
const MIN_OPAQUE_ALPHA = 128;
/** Inverse 8-bit color scale converting [0, 255] bytes into normalized [0, 1] floats. */
const INV_BYTE = 1 / 255;

/** One tile's RGBA8 pixel strip sampled near the North or South Web Mercator latitude limit. */
export interface PolarBoundaryStrip {
  /** Zero-based Web Mercator tile column at the root zoom level. */
  readonly tileX: number;
  /** Total Web Mercator columns spanning 360° at the root zoom level (`2^z`). */
  readonly columns: number;
  /** Width of the strip in pixels (typically 256). */
  readonly width: number;
  /** Height of the strip in pixels (typically 4). */
  readonly height: number;
  /** Row-major RGBA8 pixel data read back from the GPU texture. */
  readonly rgba: Uint8Array | Uint8ClampedArray;
  /** Optional stride in bytes between consecutive rows; defaults to `width * 4`. */
  readonly bytesPerRow?: number;
}

/** Pixel-row rectangle inside a tile texture for GPU boundary strip readback. */
export interface PolarStripRect {
  /** Starting pixel row from the top of the texture (0-based, inclusive). */
  readonly y: number;
  /** Number of rows to read back (at least 1). */
  readonly height: number;
}

/**
 * Compute a safe interior pixel-row band near the North or South edge of a tile texture,
 * skipping the outermost border rows where JPEG/tile-slicing compression artifacts appear.
 * @param textureHeight Total pixel height of the tile texture (must be a positive integer).
 * @param pole Which polar boundary to sample (`'north'` near `y = 0`, `'south'` near `y = H - 1`).
 * @returns Clamped `[y, height]` readback rectangle strictly inside `[0, textureHeight)`.
 * @example resolvePolarStripRect(256, 'north')
 * @stability internal
 */
export function resolvePolarStripRect(
  textureHeight: number,
  pole: 'north' | 'south',
): PolarStripRect {
  if (!Number.isInteger(textureHeight) || textureHeight < 1) {
    throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_LAYER_SPEC,
      'Texture height for polar strip readback must be a positive integer.',
      { textureHeight, pole },
    );
  }
  if (pole === 'north') {
    const y = Math.min(POLAR_STRIP_INSET_PX, textureHeight - 1);
    const height = Math.min(POLAR_STRIP_HEIGHT_PX, textureHeight - y);
    return { y, height };
  }
  const height = Math.min(POLAR_STRIP_HEIGHT_PX, textureHeight);
  const inset = Math.min(POLAR_STRIP_INSET_PX, textureHeight - height);
  return { y: textureHeight - height - inset, height };
}

/**
 * Fit a degree-2 circular Fourier / Poisson harmonic field `H(X, Y)` to the 360° Web Mercator
 * boundary strips around `±85.0511°`, writing 5 aligned `vec4f` vectors (`c0, a1, b1, a2, b2`)
 * into `out` starting at `offset`.
 *
 * On the polar tangent disk `(X, Y) = (cosLat·cosLon, cosLat·sinLon) / cos(MAX_LATITUDE)`:
 * `H(X, Y) = c0 + a1·X + b1·Y + a2·(X² - Y²) + b2·(2XY)` is C∞-smooth everywhere inside the
 * cap, converges identically to `c0` at `±90°` from all meridians, and eliminates radial
 * starburst spokes and tile-border seams without hardcoding basemap colors.
 *
 * @param out Destination uniform backing array (at least `offset + 20` floats).
 * @param offset Starting float index (`0` for North Pole, `20` for South Pole).
 * @param strips Boundary RGBA8 pixel strips covering the root tiles along the pole edge.
 * @returns True when at least one opaque column contributed and `c0.w` was marked valid (`1`),
 *   false when no valid pixels were supplied (block zeroed with `c0.w = 0`).
 * @example fitPolarHarmonics(uniforms, NORTH_HARMONIC_OFFSET, strips)
 * @stability internal
 */
export function fitPolarHarmonics(
  out: Float32Array,
  offset: number,
  strips: readonly PolarBoundaryStrip[],
): boolean {
  if (!(out instanceof Float32Array) || !Number.isInteger(offset) || offset < 0 || offset + POLE_BLOCK_FLOATS > out.length) {
    throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_LAYER_SPEC,
      'Invalid destination buffer or offset for polar cap harmonics.',
      { offset, length: out?.length },
    );
  }

  let r0 = 0, g0 = 0, b0 = 0;
  let rC1 = 0, gC1 = 0, bC1 = 0;
  let rS1 = 0, gS1 = 0, bS1 = 0;
  let rC2 = 0, gC2 = 0, bC2 = 0;
  let rS2 = 0, gS2 = 0, bS2 = 0;
  let validColumns = 0;

  for (let s = 0; s < strips.length; s++) {
    const strip = strips[s];
    const { tileX, columns, width, height, rgba } = strip;
    const stride = strip.bytesPerRow ?? width * 4;
    if (
      !Number.isInteger(columns) || columns < 1 ||
      !Number.isInteger(tileX) || tileX < 0 || tileX >= columns ||
      !Number.isInteger(width) || width < 1 ||
      !Number.isInteger(height) || height < 1 ||
      !Number.isInteger(stride) || stride < width * 4 ||
      rgba.byteLength < (height - 1) * stride + width * 4
    ) {
      throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_LAYER_SPEC,
        'Invalid polar boundary pixel strip dimensions.',
        { tileX, columns, width, height, stride, bytes: rgba.byteLength },
      );
    }

    const totalCols = columns * width;
    const tileColBase = tileX * width;
    for (let px = 0; px < width; px++) {
      // Average opaque pixels across the narrow interior row band for this meridian column.
      let colR = 0, colG = 0, colB = 0, rowsUsed = 0;
      const colByte = px * 4;
      for (let py = 0; py < height; py++) {
        const idx = py * stride + colByte;
        if (rgba[idx + 3] < MIN_OPAQUE_ALPHA) continue;
        colR += rgba[idx];
        colG += rgba[idx + 1];
        colB += rgba[idx + 2];
        rowsUsed++;
      }
      if (rowsUsed === 0) continue;

      const scale = INV_BYTE / rowsUsed;
      const r = colR * scale;
      const g = colG * scale;
      const b = colB * scale;
      // Match WebMercator.xLng(tileX + (px + 0.5) / width, z) in radians: [-π, +π].
      const lon = -Math.PI + (2 * Math.PI * (tileColBase + px + 0.5)) / totalCols;
      const c1 = Math.cos(lon);
      const s1 = Math.sin(lon);
      const c2 = c1 * c1 - s1 * s1;
      const s2 = 2 * c1 * s1;

      r0 += r; g0 += g; b0 += b;
      rC1 += r * c1; gC1 += g * c1; bC1 += b * c1;
      rS1 += r * s1; gS1 += g * s1; bS1 += b * s1;
      rC2 += r * c2; gC2 += g * c2; bC2 += b * c2;
      rS2 += r * s2; gS2 += g * s2; bS2 += b * s2;
      validColumns++;
    }
  }

  if (validColumns === 0) {
    out.fill(0, offset, offset + POLE_BLOCK_FLOATS);
    return false;
  }

  const invN = 1 / validColumns;
  const k1 = 2 * invN * HARMONIC_ORDER1_DAMPING;
  const k2 = 2 * invN * HARMONIC_ORDER2_DAMPING;

  // vec4(0): c0.rgb + valid=1.0
  out[offset] = r0 * invN;
  out[offset + 1] = g0 * invN;
  out[offset + 2] = b0 * invN;
  out[offset + 3] = 1;
  // vec4(1): a1.rgb + pad
  out[offset + 4] = rC1 * k1;
  out[offset + 5] = gC1 * k1;
  out[offset + 6] = bC1 * k1;
  out[offset + 7] = 0;
  // vec4(2): b1.rgb + pad
  out[offset + 8] = rS1 * k1;
  out[offset + 9] = gS1 * k1;
  out[offset + 10] = bS1 * k1;
  out[offset + 11] = 0;
  // vec4(3): a2.rgb + pad
  out[offset + 12] = rC2 * k2;
  out[offset + 13] = gC2 * k2;
  out[offset + 14] = bC2 * k2;
  out[offset + 15] = 0;
  // vec4(4): b2.rgb + pad
  out[offset + 16] = rS2 * k2;
  out[offset + 17] = gS2 * k2;
  out[offset + 18] = bS2 * k2;
  out[offset + 19] = 0;
  return true;
}

/**
 * Evaluate the degree-2 polar harmonic field `H(x, y)` on the normalized polar tangent disk
 * (`x² + y² <= 1`), mirroring the exact WGSL arithmetic in `UnifiedDraw` and `UnifiedTerrainRenderer`.
 * @param out Destination RGB array of length >= 3 (mutated in place, zero allocation).
 * @param coeffs Packed harmonic uniform array.
 * @param offset Starting float index (`NORTH_HARMONIC_OFFSET` or `SOUTH_HARMONIC_OFFSET`).
 * @param x Normalized disk X coordinate `cosLat·cosLon / cos(MAX_LATITUDE)`.
 * @param y Normalized disk Y coordinate `cosLat·sinLon / cos(MAX_LATITUDE)`.
 * @returns The mutated `out` RGB array clamped to `[0, 1]`.
 * @example evaluatePolarHarmonic(rgb, uniforms, NORTH_HARMONIC_OFFSET, 0, 0)
 * @stability internal
 */
export function evaluatePolarHarmonic(
  out: Float32Array,
  coeffs: Float32Array,
  offset: number,
  x: number,
  y: number,
): Float32Array {
  const x2y2 = x * x - y * y;
  const xy2 = 2 * x * y;
  for (let c = 0; c < 3; c++) {
    const val =
      coeffs[offset + c] +
      coeffs[offset + 4 + c] * x +
      coeffs[offset + 8 + c] * y +
      coeffs[offset + 12 + c] * x2y2 +
      coeffs[offset + 16 + c] * xy2;
    out[c] = val < 0 ? 0 : val > 1 ? 1 : val;
  }
  return out;
}
