/**
 * Hald CLUT decoding and GPU upload helpers for the Globe optics pass.
 * The decoder is intentionally independent of Canvas so LUT preprocessing
 * cannot become a hidden DOM rendering path.
 */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { TextureHandle, TextureManager } from '../../gpu/src/index.ts';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_LUT_DIMENSION = 128;
const GPU_COPY_ALIGNMENT = 256;

interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

/** Decode a local Hald CLUT PNG into a GPU-ready 3D RGBA byte layout.
 * @param url - Project-relative or same-origin PNG URL.
 * @param signal - Cancellation signal owned by the EP5 resource scope.
 * @returns LUT dimension and tightly packed rows suitable for aligned upload.
 * @throws {GeoForgeError} When the URL, PNG structure, or Hald dimensions are invalid.
 * @stability experimental
 * @example const lut = await decodeHaldLut('/3d-effects/filmic.png', signal);
 */
export async function decodeHaldLut(url: string, signal: AbortSignal): Promise<{
  readonly size: number;
  readonly bytes: Uint8Array;
  readonly bytesPerRow: number;
}> {
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT URL must be non-empty.', { url });
  }
  let response: Response;
  try {
    response = await fetch(url, { signal, credentials: 'same-origin' });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT request failed.', { url }, error instanceof Error ? error : undefined);
  }
  if (!response.ok) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT request returned an error.', { url, status: response.status });
  const png = await decodePngRgba(new Uint8Array(await response.arrayBuffer()), signal);
  if (png.width !== png.height) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT PNG must be square.', { url, width: png.width, height: png.height });
  const level = Math.sqrt(png.width);
  if (!Number.isSafeInteger(level) || level < 1) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT dimensions must be a perfect square.', { url, width: png.width });
  const size = level * level;
  if (size > MAX_LUT_DIMENSION) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT dimension exceeds the GPU limit.', { url, size, max: MAX_LUT_DIMENSION });
  const bytesPerRow = Math.ceil(size * 4 / GPU_COPY_ALIGNMENT) * GPU_COPY_ALIGNMENT;
  const bytes = new Uint8Array(bytesPerRow * size * size);
  // Hald tiles are indexed by blue; each tile contains red on X and green on Y.
  for (let b = 0; b < size; b++) {
    const tileX = b % level;
    const tileY = Math.floor(b / level);
    for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
      const sourceX = tileX * level + r;
      const sourceY = tileY * level + g;
      const source = (sourceY * png.width + sourceX) * 4;
      const destination = b * bytesPerRow * size + g * bytesPerRow + r * 4;
      bytes[destination] = png.pixels[source]!;
      bytes[destination + 1] = png.pixels[source + 1]!;
      bytes[destination + 2] = png.pixels[source + 2]!;
      bytes[destination + 3] = png.pixels[source + 3]!;
    }
  }
  return { size, bytes, bytesPerRow };
}

/** Upload decoded LUT bytes through the L1 texture manager. */
export function uploadHaldLut(
  textures: TextureManager,
  device: GPUDevice,
  decoded: { readonly size: number; readonly bytes: Uint8Array; readonly bytesPerRow: number },
  label: string,
): TextureHandle {
  const handle = textures.create({ label, size: { width: decoded.size, height: decoded.size, depthOrArrayLayers: decoded.size }, dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }, label);
  const uploadBuffer = decoded.bytes.buffer.slice(decoded.bytes.byteOffset, decoded.bytes.byteOffset + decoded.bytes.byteLength) as ArrayBuffer;
  device.queue.writeTexture({ texture: handle.texture }, new Uint8Array(uploadBuffer), { bytesPerRow: decoded.bytesPerRow, rowsPerImage: decoded.size }, { width: decoded.size, height: decoded.size, depthOrArrayLayers: decoded.size });
  return handle;
}

/** Decode PNG color types 0, 2, 4 and 6 at eight bits per channel. */
async function decodePngRgba(bytes: Uint8Array, signal: AbortSignal): Promise<DecodedPng> {
  if (bytes.length < 33 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) {
    throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT is not a PNG.', {});
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8; let width = 0; let height = 0; let colorType = 0; let bitDepth = 0; let interlace = 0;
  const idat: Uint8Array[] = [];
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset); const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    const start = offset + 8; const end = start + length;
    if (end + 4 > bytes.length) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT PNG chunk exceeds input.', { offset, length });
    if (type === 'IHDR') { width = view.getUint32(start); height = view.getUint32(start + 4); bitDepth = bytes[start + 8]!; colorType = bytes[start + 9]!; interlace = bytes[start + 12]!; }
    else if (type === 'IDAT') idat.push(bytes.slice(start, end));
    else if (type === 'IEND') break;
    offset = end + 4;
  }
  if (!width || !height || !idat.length || bitDepth !== 8 || interlace !== 0 || ![0, 2, 4, 6].includes(colorType)) {
    throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT PNG uses unsupported dimensions, channels, bit depth, or interlace.', { width, height, colorType, bitDepth, interlace });
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const rowBytes = width * channels; const compressed = concatenate(idat);
  let inflated: Uint8Array;
  try {
    const compressedBuffer = compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength) as ArrayBuffer;
    const stream = new Blob([compressedBuffer]).stream().pipeThrough(new DecompressionStream('deflate'));
    inflated = new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT PNG decompression failed.', { width, height }, error instanceof Error ? error : undefined);
  }
  const expected = height * (rowBytes + 1); if (inflated.length !== expected) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Hald CLUT PNG scanline size is invalid.', { expected, actual: inflated.length });
  const raw = new Uint8Array(height * rowBytes); const previous = new Uint8Array(rowBytes); let cursor = 0;
  for (let y = 0; y < height; y++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const filter = inflated[cursor++]!; const row = raw.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0; x < rowBytes; x++) { const left = x >= channels ? row[x - channels]! : 0; const up = previous[x]!; const upLeft = x >= channels ? previous[x - channels]! : 0; const value = inflated[cursor++]!; row[x] = filter === 0 ? value : filter === 1 ? (value + left) & 255 : filter === 2 ? (value + up) & 255 : filter === 3 ? (value + Math.floor((left + up) / 2)) & 255 : (value + paeth(left, up, upLeft)) & 255; }
    previous.set(row);
  }
  const output = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) { const source = i * channels; const target = i * 4; if (colorType === 6) output.set(raw.subarray(source, source + 4), target); else if (colorType === 2) { output[target] = raw[source]!; output[target + 1] = raw[source + 1]!; output[target + 2] = raw[source + 2]!; output[target + 3] = 255; } else if (colorType === 4) { output[target] = raw[source]!; output[target + 1] = raw[source]!; output[target + 2] = raw[source]!; output[target + 3] = raw[source + 1]!; } else { output[target] = raw[source]!; output[target + 1] = raw[source]!; output[target + 2] = raw[source]!; output[target + 3] = 255; } }
  return { width, height, pixels: output };
}

function concatenate(parts: readonly Uint8Array[]): Uint8Array { const length = parts.reduce((total, part) => total + part.length, 0); const output = new Uint8Array(length); let offset = 0; for (const part of parts) { output.set(part, offset); offset += part.length; } return output; }
function paeth(a: number, b: number, c: number): number { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
