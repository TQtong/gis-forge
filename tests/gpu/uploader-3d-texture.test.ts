import { afterEach, describe, expect, it, vi } from 'vitest';

import { GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';
import { createGPUUploader } from '../../src/packages/gpu/src/l1/uploader.ts';
import type { BufferPool } from '../../src/packages/gpu/src/l1/buffer-pool.ts';
import type { TextureHandle, TextureManager } from '../../src/packages/gpu/src/l1/texture-manager.ts';

function fixture() {
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
  const texture = { id: 'volume', texture: {}, view: {}, width: 2, height: 2, format: 'r8unorm' } as TextureHandle;
  const create = vi.fn(() => texture);
  const release = vi.fn();
  const writeTexture = vi.fn();
  const device = { queue: { writeTexture } } as unknown as GPUDevice;
  const textures = { create, release } as unknown as TextureManager;
  const uploader = createGPUUploader(device, {} as BufferPool, textures);
  return { uploader, create, release, writeTexture, texture };
}

afterEach(() => vi.unstubAllGlobals());

describe('GPUUploader 3D textures', () => {
  it('pads every row without mixing adjacent volume slices', () => {
    const h = fixture();
    const handle = h.uploader.uploadTexture3DFromBuffer(
      Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), 2, 2, 2,
      { format: 'r8unorm', label: 'cloud-shape' },
    );

    expect(handle).toBe(h.texture);
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({
      dimension: '3d',
      format: 'r8unorm',
      size: { width: 2, height: 2, depthOrArrayLayers: 2 },
    }), 'cloud-shape');
    const [, bytes, layout, extent] = h.writeTexture.mock.calls[0]!;
    const uploaded = new Uint8Array(bytes as ArrayBuffer);
    expect(layout).toEqual({ bytesPerRow: 256, rowsPerImage: 2 });
    expect(extent).toEqual({ width: 2, height: 2, depthOrArrayLayers: 2 });
    expect(Array.from(uploaded.slice(0, 2))).toEqual([1, 2]);
    expect(Array.from(uploaded.slice(256, 258))).toEqual([3, 4]);
    expect(Array.from(uploaded.slice(512, 514))).toEqual([5, 6]);
    expect(Array.from(uploaded.slice(768, 770))).toEqual([7, 8]);
  });

  it('rejects malformed input before allocating a GPU texture', () => {
    const h = fixture();

    expect(() => h.uploader.uploadTexture3DFromBuffer(new Uint8Array(7), 2, 2, 2,
      { format: 'r8unorm' })).toThrowError(expect.objectContaining({ code: GeoForgeErrorCode.TEXTURE_CREATE_FAILED }));
    expect(() => h.uploader.uploadTexture3DFromBuffer(new Uint8Array(8), 0, 2, 2,
      { format: 'r8unorm' })).toThrowError(expect.objectContaining({ code: GeoForgeErrorCode.TEXTURE_SIZE_EXCEEDED }));
    expect(h.create).not.toHaveBeenCalled();
  });

  it('releases the managed allocation when queue upload fails', () => {
    const h = fixture();
    h.writeTexture.mockImplementationOnce(() => { throw new Error('device rejected upload'); });

    expect(() => h.uploader.uploadTexture3DFromBuffer(new Uint8Array(8), 2, 2, 2,
      { format: 'r8unorm' })).toThrowError(expect.objectContaining({ code: GeoForgeErrorCode.TEXTURE_CREATE_FAILED }));
    expect(h.release).toHaveBeenCalledExactlyOnceWith(h.texture);
  });

  it('generates full-quad [-1, 1] mipmap blit passes with clamp-to-edge sampling and skips 1x1 textures', () => {
    const createShaderModule = vi.fn((desc: { code: string }) => ({ code: desc.code }));
    const createRenderPipeline = vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) }));
    const createSampler = vi.fn((desc: GPUSamplerDescriptor) => desc);
    const createBindGroup = vi.fn(() => ({}));
    const draw = vi.fn();
    const end = vi.fn();
    const beginRenderPass = vi.fn(() => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), draw, end }));
    const finish = vi.fn(() => ({}));
    const createCommandEncoder = vi.fn(() => ({ beginRenderPass, finish }));
    const submit = vi.fn();
    const device = {
      createShaderModule,
      createRenderPipeline,
      createSampler,
      createBindGroup,
      createCommandEncoder,
      queue: { writeTexture: vi.fn(), submit },
    } as unknown as GPUDevice;
    const uploader = createGPUUploader(device, {} as BufferPool, {} as TextureManager);

    const createView = vi.fn((desc: GPUTextureViewDescriptor) => desc);
    const tex256 = {
      id: 'tile-256',
      texture: { createView } as unknown as GPUTexture,
      view: {} as GPUTextureView,
      width: 256,
      height: 256,
      format: 'rgba8unorm',
    } as TextureHandle;
    uploader.generateMipmaps(tex256);

    // 256×256 共有 9 级 Mipmap（0..8），应编码 8 次逐级 Blit Pass（level 1..8）。
    expect(beginRenderPass).toHaveBeenCalledTimes(8);
    expect(draw).toHaveBeenCalledTimes(8);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(createSampler).toHaveBeenCalledWith(expect.objectContaining({
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      minFilter: 'linear',
      magFilter: 'linear',
    }));
    const wgsl = createShaderModule.mock.calls[0]![0].code;
    // 确认顶点位置覆盖精确 [-1, 1]²，而非旧版的双倍缩放 [-3, 1]²。
    expect(wgsl).toContain('vec4f(u * 2.0 - 1.0, v * 2.0 - 1.0, 0.0, 1.0)');

    // 1×1 纹理只有 1 级，必须跳过命令编码避免空提交。
    submit.mockClear();
    uploader.generateMipmaps({ ...tex256, width: 1, height: 1 });
    expect(submit).not.toHaveBeenCalled();
  });
});
