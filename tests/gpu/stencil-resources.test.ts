import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStencilManager, type StencilOptions } from '../../src/packages/gpu/src/l2/stencil-manager.ts';
import { createTextureManager, type TextureManager } from '../../src/packages/gpu/src/l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../../src/packages/gpu/src/l1/memory-tracker.ts';

/** Injectable native allocation boundary; pixel behavior is verified in the real browser. */
function fixture(supported = true) {
  vi.stubGlobal('GPUTextureUsage', { COPY_SRC:1, COPY_DST:2, TEXTURE_BINDING:4, STORAGE_BINDING:8, RENDER_ATTACHMENT:16 });
  const createTexture = vi.fn((descriptor: GPUTextureDescriptor) => {
    const size = descriptor.size as GPUExtent3DDict;
    return { width:size.width, height:size.height, format:descriptor.format, sampleCount:descriptor.sampleCount ?? 1,
      createView:vi.fn(() => ({})), destroy:vi.fn() };
  });
  const device = { limits:{maxTextureDimension2D:8192}, features:new Set(supported ? ['depth32float-stencil8'] : []), createTexture } as unknown as GPUDevice;
  const tracker = createGPUMemoryTracker(), textures = createTextureManager(device, tracker);
  return { device, tracker, textures, createTexture };
}
afterEach(() => vi.unstubAllGlobals());

describe('floating stencil ownership and failures', () => {
  it('preserves cached and encoded attachments when native allocation fails during resize', () => {
    const { device, textures, tracker, createTexture } = fixture(); const manager = createStencilManager(device, textures);
    const old = manager.getStencilTexture(2,2), cause = new Error('injected allocation failure');
    createTexture.mockImplementationOnce(() => { throw cause; });
    expect(() => manager.getStencilTexture(3,3)).toThrowError(expect.objectContaining({code:'GPU_TEXTURE_CREATE',cause}));
    expect(manager.getStencilTexture(2,2)).toBe(old);expect(old.destroy).not.toHaveBeenCalled();expect(tracker.totalBytes).toBe(32);
    const current = manager.getStencilTexture(3,3);expect(tracker.totalBytes).toBe(104);expect(old.destroy).not.toHaveBeenCalled();
    manager.releaseStencilTexture(old);expect(tracker.totalBytes).toBe(72);manager.destroy();expect(current.destroy).toHaveBeenCalledTimes(1);expect(tracker.totalBytes).toBe(0);
  });
  it('rolls back a failed native view without replacing the last good cache', () => {
    const { device, textures, tracker, createTexture } = fixture(); const manager = createStencilManager(device, textures);
    const old = manager.getStencilTexture(2,2), destroy = vi.fn(), cause = new Error('injected view failure');
    createTexture.mockReturnValueOnce({width:3,height:3,format:'depth32float-stencil8',sampleCount:1,createView:vi.fn(() => { throw cause; }),destroy});
    expect(() => manager.getStencilTexture(3,3)).toThrowError(expect.objectContaining({code:'GPU_TEXTURE_CREATE',cause}));
    expect(destroy).toHaveBeenCalledTimes(1);expect(manager.getStencilTexture(2,2)).toBe(old);expect(tracker.totalBytes).toBe(32);manager.destroy();
  });
  it('rejects invalid dimensions before allocation and never treats unsupported stencil as ordinary depth', () => {
    const {device,textures,createTexture}=fixture(false);const manager=createStencilManager(device,textures);
    expect(manager.supported).toBe(false);
    for(const [width,height] of [[0,1],[1,NaN],[-1,1],[1.5,1],[1,Infinity],[8193,1]])expect(()=>manager.createStencilTexture(width,height))
      .toThrowError(expect.objectContaining({code:'GPU_TEXTURE_SIZE'}));
    expect(()=>manager.getStencilTexture(2,2)).toThrowError(expect.objectContaining({code:'CONFIG_UNSUPPORTED_OPERATION'}));
    expect(createTexture).not.toHaveBeenCalled();manager.destroy();
  });
  it('protects foreign and forged handles and supports either owned handle or borrowed native texture', () => {
    const {device,textures,tracker}=fixture();const manager=createStencilManager(device,textures),other=createStencilManager(device,textures);
    const target=manager.createStencilTexture(2,2),foreign=other.createStencilTexture(2,2),forged={...target};
    manager.releaseStencilTexture(foreign);manager.releaseStencilTexture(forged);expect(tracker.totalBytes).toBe(64);
    for(const value of [foreign,forged])expect(()=>manager.getStencilAttachment(value)).toThrowError(expect.objectContaining({code:'CONFIG_INVALID_STENCIL'}));
    expect(manager.getStencilAttachment(target)).toBe(manager.getStencilAttachment(target.texture));
    manager.releaseStencilTexture(target.texture);manager.releaseStencilTexture(target);expect(target.texture.destroy).toHaveBeenCalledTimes(1);
    manager.destroy();expect(tracker.totalBytes).toBe(32);other.destroy();expect(tracker.totalBytes).toBe(0);
  });
  it.each([1,4] as const)('accounts for sample count %s and disallows direct MSAA copies', sampleCount => {
    const {device,textures,tracker,createTexture}=fixture();const manager=createStencilManager(device,textures,{sampleCount});
    const target=manager.createStencilTexture(2,2),descriptor=createTexture.mock.calls[0][0];
    expect(tracker.totalBytes).toBe(32*sampleCount);expect(descriptor.sampleCount).toBe(sampleCount);
    expect(descriptor.usage&GPUTextureUsage.COPY_SRC).toBe(sampleCount===1?1:0);
    manager.destroy();manager.destroy();manager.releaseStencilTexture(target);expect(target.texture.destroy).toHaveBeenCalledTimes(1);
    expect(tracker.totalBytes).toBe(0);
  });
  it('keeps pass descriptors and nested preset states immutable without changing intentional coplanar equality', () => {
    const {device}=fixture();const manager=createStencilManager(device),target=manager.createStencilTexture(2,2),p=manager.presets;
    const attachment=manager.getStencilAttachment(target);expect(attachment.depthClearValue).toBe(0);expect(attachment.stencilClearValue).toBe(0);
    expect(()=>{attachment.depthClearValue=1;}).toThrow();expect(()=>{p.terrainDrape.writeState.depthCompare='less';}).toThrow();
    expect(()=>{p.polygonMask.depthStencilState.stencilFront!.passOp='zero';}).toThrow();expect(p.terrainDrape.testState.depthCompare).toBe('equal');
    expect(manager.getStencilAttachment(target,'load').depthLoadOp).toBe('load');
    expect(()=>manager.getStencilAttachment(target,'discard' as GPULoadOp)).toThrowError(expect.objectContaining({code:'CONFIG_INVALID_STENCIL'}));
    manager.destroy();expect(()=>manager.getStencilAttachment(target)).toThrowError(expect.objectContaining({code:'GPU_RESOURCE_DESTROYED'}));
    expect(()=>manager.getStencilTexture(2,2)).toThrowError(expect.objectContaining({code:'GPU_RESOURCE_DESTROYED'}));
  });
  it('tolerates parent L1 destruction and keeps an injected allocator alive after child destruction', () => {
    const {device,textures,tracker}=fixture();const manager=createStencilManager(device,textures),target=manager.createStencilTexture(2,2);
    textures.destroyAll();manager.destroy();expect(target.texture.destroy).toHaveBeenCalledTimes(1);expect(tracker.totalBytes).toBe(0);
    const fresh=createTextureManager(device,tracker),child=createStencilManager(device,fresh);child.createStencilTexture(1,1);child.destroy();
    const survivor=fresh.create({size:[1,1],format:'r8unorm',usage:GPUTextureUsage.TEXTURE_BINDING});expect(tracker.totalBytes).toBe(1);fresh.release(survivor);
  });
  it('rejects malformed construction options with structured errors', () => {
    const {device}=fixture();for(const options of [null,[],{sampleCount:0},{sampleCount:2},{sampleCount:'4'},{reversedZ:false}])expect(()=>createStencilManager(device,undefined,options as StencilOptions))
      .toThrowError(expect.objectContaining({code:'CONFIG_INVALID_STENCIL'}));
    expect(()=>createStencilManager(null as unknown as GPUDevice)).toThrowError(expect.objectContaining({code:'CONFIG_INVALID_STENCIL'}));
    expect(()=>createStencilManager(device,{} as TextureManager)).toThrowError(expect.objectContaining({code:'CONFIG_INVALID_STENCIL'}));
  });
});
