import { describe, expect, it } from 'vitest';
import { createFogManager, FOG_UNIFORM_SIZE } from '../../src/packages/gpu/src/l2/fog-config.ts';
import type { FogConfig, FogDepthParameters, FogUniforms } from '../../src/packages/gpu/src/l2/fog-config.ts';
import type { SkyConfig } from '../../src/packages/gpu/src/l2/sky-renderer.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';

const perspective: FogDepthParameters = { nearPlane: 1, farPlane: 101, depthProjection: 'perspective' };

/** Verify structured errors instead of accepting an unrelated TypeError as validation. */
function expectConfigError(action: () => unknown, code: string = GeoForgeErrorCode.INVALID_FOG_CONFIG): void {
  try { action(); expect.fail('Invalid input was accepted'); }
  catch (error) { expect(error).toBeInstanceOf(GeoForgeError); expect((error as GeoForgeError).code).toBe(code); }
}

describe('Fog finite frame metadata and configuration', () => {
  it('preserves defaults and zoom scaling while requiring explicit camera parameters', () => {
    const fog = createFogManager();
    expect(fog.getConfig()).toEqual({ enabled: true, fogColor: '#2a3a5a', fogStart: .5, fogEnd: .95, fogType: 'exponential', fogDensity: 2 });
    expect(fog.computeUniforms(5, perspective)).toMatchObject({ enabled: 1, depthProjection: 0, nearPlane: 1, farPlane: 101, fogType: 1, fogDensity: 2 });
    expect(fog.computeUniforms(10, perspective).fogDensity).toBe(1);
    expect(fog.computeUniforms(20, perspective).fogDensity).toBe(Math.fround(.2));
    expect(fog.computeUniforms(-Number.MAX_VALUE, perspective).fogDensity).toBe(2);
    expectConfigError(() => fog.computeUniforms(5, undefined as unknown as FogDepthParameters));
  });

  it('publishes configuration and color atomically on valid changes only', () => {
    const fog = createFogManager({ config: { fogColor: '#f00', fogDensity: 3 } });
    const before = fog.getConfig(), uniforms = fog.computeUniforms(5, perspective);
    const invalids: unknown[] = [null, [], { enabled: 1 }, { fogColor: '#ggg' }, { fogColor: '#12345' }, { fogColor: 'red' },
      { fogColor: '#fff', fogDensity: -1 }, { fogStart: -.1 }, { fogEnd: 1.1 }, { fogStart: 1 }, { fogEnd: .5 },
      { fogStart: NaN }, { fogEnd: Infinity }, { fogType: 'unknown' }, { fogType: undefined }, { fogDensity: NaN },
      { fogDensity: Infinity }, { fogDensity: 1e40 }, { fogStart: .5, fogEnd: .5 + 1e-10 },
      { fogStart: 0, fogEnd: 1e-40 }, { reversedZ: false }, { misspelled: true }];
    for (const value of invalids) {
      expectConfigError(() => fog.setConfig(value as Partial<FogConfig>));
      expect(fog.getConfig()).toEqual(before); expect(fog.computeUniforms(5, perspective)).toEqual(uniforms);
    }
    fog.setConfig({ enabled: false, fogColor: '#00ff00', fogType: 'linear', fogStart: 0, fogEnd: 1, fogDensity: 0 });
    expect(fog.computeUniforms(5, perspective)).toMatchObject({ enabled: 0, fogColor: [0,1,0,1], fogType: 0, fogDensity: 0 });
  });

  it('returns independent snapshots and reuses caller-owned output', () => {
    const fog = createFogManager({ config: { fogColor: '#fff' } });
    const config = fog.getConfig(); config.fogColor = '#000';
    const a = fog.computeUniforms(5, perspective), b = fog.computeUniforms(5, perspective);
    a.fogColor[0] = 0; a.nearPlane = 100;
    expect(b.fogColor).toEqual([1,1,1,1]); expect(fog.getConfig().fogColor).toBe('#fff');
    const color = a.fogColor;
    expect(fog.computeUniforms(10, { ...perspective, depthProjection: 'orthographic' }, a)).toBe(a);
    expect(a.fogColor).toBe(color); expect(a.fogColor).toEqual([1,1,1,1]); expect(a.depthProjection).toBe(1);
    const snapshot = structuredClone(a);
    expectConfigError(() => fog.computeUniforms(NaN, perspective, a)); expect(a).toEqual(snapshot);
    expectConfigError(() => fog.computeUniforms(5, perspective, { fogColor: [0] } as FogUniforms));
  });

  it('validates finite clips and representable f32 intervals before touching output', () => {
    const fog = createFogManager(), out = fog.computeUniforms(5, perspective), original = structuredClone(out);
    for (const patch of [{ nearPlane: 0 }, { nearPlane: -1 }, { nearPlane: NaN }, { farPlane: Infinity }, { farPlane: 1 }]) {
      expectConfigError(() => fog.computeUniforms(5, { ...perspective, ...patch }, out), GeoForgeErrorCode.INVALID_PROJECTION);
    }
    for (const patch of [{ nearPlane: 1e-40 }, { farPlane: 1e40 }, { nearPlane: 1, farPlane: 1 + 1e-10 },
      { nearPlane: 2 ** -126, farPlane: 2 ** -126 + 2 ** -149 }, { depthProjection: 'ordinary' }, { depthProjection: undefined }, { reversedZ: false }]) {
      expectConfigError(() => fog.computeUniforms(5, { ...perspective, ...patch } as FogDepthParameters, out));
    }
    expect(out).toEqual(original);
    expect(fog.computeUniforms(5, { nearPlane: 1e20, farPlane: 1e30, depthProjection: 'perspective' }).farPlane).toBe(Math.fround(1e30));
    expect(fog.computeUniforms(5, { nearPlane: 1e-8, farPlane: 100, depthProjection: 'orthographic' }).nearPlane).toBe(Math.fround(1e-8));
    expectConfigError(() => fog.computeUniforms(Infinity, perspective));
  });

  it('decodes sRGB and compares all valid short, long and alpha hex forms', () => {
    const fog = createFogManager({ config: { fogColor: '#80808080' } });
    const rgba = fog.computeUniforms(5, perspective).fogColor;
    expect(rgba[0]).toBeCloseTo(.2158605001, 9); expect(rgba[3]).toBe(128 / 255);
    fog.setConfig({ fogColor: '#0a0f' });
    expect(fog.computeUniforms(5, perspective).fogColor).toEqual([0, .40197777983219574, 0, 1]);
    expect(fog.shouldSync({ fogColor: ' #00AA00FF ' } as SkyConfig)).toBe(false);
    expect(fog.shouldSync({ fogColor: '#00aa0080' } as SkyConfig)).toBe(true);
    fog.setConfig({ fogColor: '#010a00' });
    const dark = fog.computeUniforms(5, perspective).fogColor;
    expect(dark[0]).toBeCloseTo(.00030352698, 10); expect(dark[1]).toBeCloseTo(.0030352698, 9);
    expectConfigError(() => fog.shouldSync({ fogColor: '#xx0' } as SkyConfig));
    fog.setConfig({ fogColor: '#abc' }); expect(fog.shouldSync({ fogColor: '#aabbcc' } as SkyConfig)).toBe(false);
  });

  it('packs the complete 48-byte ABI with true u32 flags and respects DataView offsets', () => {
    const fog = createFogManager({ config: { fogColor: '#f008', fogStart: .25, fogEnd: .75, fogType: 'exponential-squared', fogDensity: 4, enabled: false } });
    expect(FOG_UNIFORM_SIZE).toBe(48);
    const bytes = new Uint8Array(80).fill(0xcd), target = new DataView(bytes.buffer, 16, 48);
    expect(fog.writeUniforms(target, 10, { ...perspective, depthProjection: 'orthographic' })).toBe(target);
    expect(Array.from(bytes.slice(0,16))).toEqual(Array(16).fill(0xcd)); expect(Array.from(bytes.slice(64))).toEqual(Array(16).fill(0xcd));
    expect(Array.from(new Float32Array(bytes.buffer, 16, 7))).toEqual([1,0,0,Math.fround(136/255),.25,.75,2]);
    expect(target.getUint32(28,true)).toBe(2); expect(target.getFloat32(32,true)).toBe(1); expect(target.getFloat32(36,true)).toBe(101);
    expect(target.getUint32(40,true)).toBe(1); expect(target.getUint32(44,true)).toBe(0);
    fog.setConfig({ enabled: true }); fog.writeUniforms(target, 5, perspective);
    expect(target.getUint32(40,true)).toBe(0); expect(target.getUint32(44,true)).toBe(1);
  });

  it('does not mutate packed bytes after invalid updates or undersized destinations', () => {
    const fog = createFogManager(), bytes = new Uint8Array(64).fill(0xcd), target = new DataView(bytes.buffer);
    expectConfigError(() => fog.writeUniforms(new DataView(bytes.buffer, 0, 47), 5, perspective));
    expectConfigError(() => fog.writeUniforms(target, NaN, perspective));
    expectConfigError(() => fog.writeUniforms(target, 5, { ...perspective, depthProjection: undefined } as unknown as FogDepthParameters));
    expect(Array.from(bytes)).toEqual(Array(64).fill(0xcd));
  });

  it('rejects the deprecated Canvas path without touching its context, even if disabled', () => {
    const fog = createFogManager({ config: { enabled: false } });
    const context = new Proxy({}, { get() { throw new Error('Canvas context was touched'); } }) as CanvasRenderingContext2D;
    expectConfigError(() => fog.applyToCanvas2D(context, 640, 480, .5, 0), GeoForgeErrorCode.UNSUPPORTED_OPERATION);
  });
});
