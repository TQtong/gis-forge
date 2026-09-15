import { describe, expect, it, vi } from 'vitest';
import { decodeHaldLut } from '../../src/packages/extensions/src/globe-lut.ts';

const HALD_RED_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGP4z8DwHxkzkC4AADxAH+HggXe0AAAAAElFTkSuQmCC';

describe('Hald CLUT decoder', () => {
  it('maps a level-2 Hald image into a 4^3 RGBA LUT with aligned rows', async () => {
    const response = new Response(Buffer.from(HALD_RED_PNG, 'base64'), { status: 200, headers: { 'content-type': 'image/png' } });
    vi.stubGlobal('fetch', vi.fn(async () => response));
    const result = await decodeHaldLut('/lut.png', new AbortController().signal);
    expect(result.size).toBe(4);
    expect(result.bytesPerRow).toBe(256);
    expect(result.bytes.length).toBe(256 * 4 * 4);
    expect(result.bytes[0]).toBe(255);
    expect(result.bytes[1]).toBe(0);
    expect(result.bytes[2]).toBe(0);
    vi.unstubAllGlobals();
  });

  it('rejects non-PNG data with a structured asset error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
    await expect(decodeHaldLut('/invalid.png', new AbortController().signal)).rejects.toMatchObject({
      name: 'GeoForgeError', code: 'DATA_EFFECT_ASSET_LOAD',
    });
    vi.unstubAllGlobals();
  });
});
