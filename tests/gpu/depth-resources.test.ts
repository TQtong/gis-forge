import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDepthManager } from '../../src/packages/gpu/src/l2/depth-manager.ts';
import { createTextureManager } from '../../src/packages/gpu/src/l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../../src/packages/gpu/src/l1/memory-tracker.ts';

/**
 * Minimal resource boundary for ownership/failure tests. Actual WGSL is exercised in browser tests.
 * @returns Isolated tracking service and inspectable device allocation calls.
 * @example const fixture = resources();
 */
function resources() {
  vi.stubGlobal('GPUTextureUsage', { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 });
  const createTexture = vi.fn(() => ({ createView: vi.fn(() => ({})), destroy: vi.fn() }));
  const device = { limits: { maxTextureDimension2D: 8192 }, createTexture } as unknown as GPUDevice;
  const tracker = createGPUMemoryTracker();
  return { device, createTexture, tracker, textures: createTextureManager(device, tracker) };
}
afterEach(() => vi.unstubAllGlobals());

describe('depth resource ownership', () => {
  it('publishes immutable clip snapshots and rejects lossy GPU clips atomically', () => {
    const { device, textures } = resources();
    const depth = createDepthManager(device, { antialias: false, reversedZ: true }, textures);
    const original = depth.config;
    expect(Object.isFrozen(original)).toBe(true);
    expect(depth.config).toBe(original);
    expect(original.useLogarithmicDepth).toBe(false);
    for (const [near, far] of [[0, 1], [1, Infinity], [NaN, 3], [1e10, 1e10 + 1], [1e-45, 1], [1, 1e40]]) {
      expect(() => depth.updateClipPlanes(near, far)).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_PROJECTION' }));
      expect(depth.config).toBe(original);
    }
    depth.updateClipPlanes(1e-8, 1e30);
    const changed = depth.config;
    depth.updateClipPlanes(1e-8, 1e30);
    expect(depth.config).toBe(changed);
    expect(original.nearPlane).toBe(0.1);
    depth.destroy();
  });

  it.each([false, true])('matches samples and copy capability, antialias=%s', antialias => {
    const { device, textures, tracker, createTexture } = resources();
    const depth = createDepthManager(device, { antialias, reversedZ: true }, textures);
    const first = depth.createDepthTexture(8, 4), second = depth.createDepthTexture(2, 2);
    const descriptor = createTexture.mock.calls[0] as unknown as [GPUTextureDescriptor];
    expect(descriptor[0].format).toBe('depth32float');
    expect(descriptor[0].sampleCount).toBe(antialias ? 4 : 1);
    expect(descriptor[0].usage & GPUTextureUsage.COPY_SRC).toBe(antialias ? 0 : GPUTextureUsage.COPY_SRC);
    expect(tracker.totalBytes).toBe((32 + 4) * 4 * (antialias ? 4 : 1));
    depth.releaseDepthTexture(first); depth.releaseDepthTexture(first);
    expect(first.texture.destroy).toHaveBeenCalledTimes(1);
    depth.destroy(); depth.destroy(); depth.releaseDepthTexture(second);
    expect(second.texture.destroy).toHaveBeenCalledTimes(1);
    expect(tracker.totalBytes).toBe(0);
    // The shared service remains usable after the depth owner is gone.
    const other = textures.create({ size: [1, 1], format: 'r8unorm', usage: 4 });
    depth.releaseDepthTexture(other);
    expect(other.texture.destroy).not.toHaveBeenCalled();
    textures.release(other);
  });

  it('rejects bad dimensions before allocating and rejects work after teardown', () => {
    const { device, createTexture } = resources();
    const depth = createDepthManager(device, { antialias: false, reversedZ: true });
    for (const [w, h] of [[0, 1], [1, -1], [1.5, 1], [NaN, 1], [8193, 1], [1, Infinity]]) {
      expect(() => depth.createDepthTexture(w, h)).toThrowError(expect.objectContaining({ code: 'GPU_TEXTURE_SIZE' }));
    }
    expect(createTexture).not.toHaveBeenCalled();
    const handle = depth.createDepthTexture(2, 2);
    depth.destroy(); depth.destroy();
    expect(handle.texture.destroy).toHaveBeenCalledTimes(1);
    expect(() => depth.createDepthTexture(2, 2)).toThrowError(expect.objectContaining({ code: 'GPU_RESOURCE_DESTROYED' }));
    expect(() => depth.updateClipPlanes(1, 2)).toThrowError(expect.objectContaining({ code: 'GPU_RESOURCE_DESTROYED' }));
  });

  it('tolerates parent L1 teardown before the depth owner', () => {
    const { device, textures } = resources();
    const depth = createDepthManager(device, { antialias: false, reversedZ: true }, textures);
    const handle = depth.createDepthTexture(8, 4);
    textures.destroyAll();
    expect(() => depth.destroy()).not.toThrow();
    expect(handle.texture.destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects nonboolean antialias and a missing device with a configuration error', () => {
    const { device } = resources();
    expect(() => createDepthManager(device, { antialias: 1 as unknown as boolean, reversedZ: true }))
      .toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_DEPTH' }));
    expect(() => createDepthManager(null as unknown as GPUDevice, { antialias: false, reversedZ: true }))
      .toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_DEPTH' }));
  });
});

describe('managed texture depth/HDR accounting and failures', () => {
  it.each<[GPUTextureFormat, number]>([
    ['depth32float', 4], ['depth16unorm', 2], ['depth32float-stencil8', 8], ['stencil8', 1],
    ['r8unorm', 1], ['rg8unorm', 2], ['rgba8unorm-srgb', 4], ['rgba16float', 8],
    ['rg16float', 4], ['r32float', 4], ['rg32float', 8], ['rgba32float', 16], ['rgba32uint', 16],
  ])('tracks %s channel bytes', (format, bytes) => {
    const { textures, tracker } = resources();
    const handle = textures.create({ size: [8, 4], format, usage: 4 });
    expect(tracker.totalBytes).toBe(32 * bytes);
    textures.release(handle);
    expect(tracker.totalBytes).toBe(0);
  });

  it('keeps array layers constant but shrinks volume depth across mips', () => {
    const { textures, tracker } = resources();
    const array = textures.create({ size: [8, 4, 4], format: 'rgba16float', usage: 4, mipLevelCount: 3 });
    expect(tracker.totalBytes).toBe((32 + 8 + 2) * 4 * 8);
    textures.release(array);
    const volume = textures.create({ size: [8, 4, 4], dimension: '3d', format: 'rgba16float', usage: 4, mipLevelCount: 3 });
    expect(tracker.totalBytes).toBe((32 * 4 + 8 * 2 + 2) * 8);
    textures.release(volume);
  });

  it('normalizes a one-shot extent iterable and protects foreign or forged handles', () => {
    const { device, textures, tracker, createTexture } = resources();
    const other = createTextureManager(device, createGPUMemoryTracker());
    function* extent() { yield 8; yield 4; yield 2; }
    const handle = textures.create({ size: extent(), format: 'depth32float', usage: 4 });
    expect((createTexture.mock.calls[0] as unknown as [GPUTextureDescriptor])[0].size)
      .toEqual({ width: 8, height: 4, depthOrArrayLayers: 2 });
    expect(tracker.totalBytes).toBe(256);
    other.release(handle); textures.release({ ...handle });
    expect(handle.texture.destroy).not.toHaveBeenCalled();
    expect(tracker.totalBytes).toBe(256);
    textures.release(handle);
  });

  it('rolls back a failed default view and keeps the original failure as cause', () => {
    const { textures, tracker, createTexture } = resources();
    const cause = new Error('injected view failure'), destroy = vi.fn();
    createTexture.mockReturnValueOnce({ createView: vi.fn(() => { throw cause; }), destroy });
    expect(() => textures.create({ size: [8, 4], format: 'depth32float', usage: 4 }))
      .toThrowError(expect.objectContaining({ code: 'GPU_TEXTURE_CREATE', cause }));
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(tracker.totalBytes).toBe(0);
    expect(textures.stats.textureCount).toBe(0);
  });

  it('does not normalize malformed extents into valid textures', () => {
    const { textures, createTexture, tracker } = resources();
    for (const size of [[], [1,1,1,1], [0], [1,NaN], [1,1,-1], [1.5], {}, null]) {
      expect(() => textures.create({ size: size as GPUExtent3DStrict, format: 'depth32float', usage: 4 }))
        .toThrowError(expect.objectContaining({ code: 'GPU_TEXTURE_SIZE' }));
    }
    expect(createTexture).not.toHaveBeenCalled();
    expect(tracker.totalBytes).toBe(0);
  });
});
