import { describe, expect, it, vi } from 'vitest';
import { RenderGraphImpl, type RenderPassNode, type RenderGraphFrameBinding, type RenderGraphServices } from '../../src/packages/gpu/src/l2/render-graph.ts';
import type { TextureHandle } from '../../src/packages/gpu/src/l1/texture-manager.ts';
import type { CameraState, Viewport } from '../../src/packages/core/src/types/viewport.ts';

/** Controlled native ownership boundary; actual imported textures are also exercised in a WebGPU browser. */
function make() {
  const viewport: Viewport = { width: 4, height: 4, physicalWidth: 4, physicalHeight: 4, pixelRatio: 1 };
  const camera = { altitude: 2 } as CameraState;
  const texture = (id: string, format: GPUTextureFormat = 'rgba16float', width = 4): TextureHandle => ({ id, width, height: 4, format,
    texture: { width, height: 4, format, usage: 4 } as GPUTexture, view: {} as GPUTextureView });
  const allocate = vi.fn(() => texture('transient', 'rgba8unorm')), release = vi.fn();
  const queue = { submit: vi.fn(), onSubmittedWorkDone: vi.fn(() => Promise.resolve()) };
  const encoder = { finish: vi.fn(() => ({})) };
  const device = { queue, features: new Set(), createCommandEncoder: vi.fn(() => encoder) } as unknown as GPUDevice;
  const services = { textureManager: { create: allocate, release }, bufferPool: { destroy: vi.fn() } } as unknown as RenderGraphServices;
  const graph = new RenderGraphImpl(device, services); graph.bindFrame(camera, viewport, 0);
  const borrowed = texture('borrowed'), imports = new Map([['hdr', borrowed]]);
  const frame: RenderGraphFrameBinding = { camera, viewport, frameIndex: 5, textures: imports };
  const output = { name: 'hdr', type: 'texture', usage: 'write', format: 'rgba16float', imported: true } as const;
  const add = (execute: RenderPassNode['execute'], transient = false) => graph.addPass({ id: 'main', type: 'render', dependencies: [], inputs: [],
    outputs: transient ? [output, { name: 'temporary', type: 'texture', usage: 'write' }] : [output], execute });
  return { graph, device, queue, viewport, camera, texture, allocate, release, frame, imports, borrowed, output, add };
}

describe('render graph imported textures and frame binding', () => {
  it('reuses compilation while resolving and snapshotting current imported handles and frame values', async () => {
    const h = make(), observed: unknown[] = [], replacement = h.texture('replacement');
    h.add(context => {
      const texture = context.getTexture('hdr'); h.imports.set('hdr', replacement);
      observed.push([texture, context.getTexture('hdr'), context.frameIndex, context.camera.altitude]);
    });
    const compiled = h.graph.compile();
    expect(compiled.stats.texturesAllocated).toBe(0);
    await compiled.execute(h.device.queue, h.frame);
    h.camera.altitude = 3;
    await compiled.execute(h.device.queue, { ...h.frame, frameIndex: 6 });
    expect(observed).toEqual([[h.borrowed.texture, h.borrowed.texture, 5, 2], [replacement.texture, replacement.texture, 6, 3]]);
    expect(h.allocate).not.toHaveBeenCalled(); expect(h.release).not.toHaveBeenCalled(); expect(h.queue.submit).toHaveBeenCalledTimes(2);
  });

  it('retires only transient attachments after success, encoding failure and GPU completion failure', async () => {
    vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4, COPY_SRC: 1, COPY_DST: 2, STORAGE_BINDING: 8 });
    try {
      for (const failure of ['none', 'encode', 'gpu']) {
        const h = make(); h.add(() => { if (failure === 'encode') throw new Error('encoding failed'); }, true);
        if (failure === 'gpu') h.queue.onSubmittedWorkDone.mockRejectedValueOnce(new Error('GPU failed'));
        const compiled = h.graph.compile(); expect(compiled.stats.texturesAllocated).toBe(1);
        if (failure === 'encode') expect(() => compiled.execute(h.device.queue, h.frame)).toThrow('encoding failed');
        else if (failure === 'gpu') await expect(compiled.execute(h.device.queue, h.frame)).rejects.toMatchObject({ code: 'GPU_SUBMISSION_FAILED' });
        else await compiled.execute(h.device.queue, h.frame);
        expect(h.allocate).toHaveBeenCalledTimes(1); expect(h.release).toHaveBeenCalledTimes(1);
        expect(h.release.mock.calls[0]![0].id).toBe('transient');
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it('rejects missing, mismatched and aliased imports before allocating or encoding', () => {
    for (const kind of ['missing', 'format', 'size', 'alias']) {
      const h = make(); h.add(() => {}, true);
      if (kind === 'missing') h.imports.clear();
      if (kind === 'format') h.imports.set('hdr', h.texture('wrong', 'rgba8unorm'));
      if (kind === 'size') h.imports.set('hdr', h.texture('wrong', 'rgba16float', 8));
      if (kind === 'alias') {
        h.graph.addPass({ id: 'alias', type: 'render', dependencies: ['main'], inputs: [], outputs: [{ ...h.output, name: 'other' }], execute() {} });
        h.imports.set('other', h.borrowed);
      }
      const compiled = h.graph.compile();
      expect(() => compiled.execute(h.device.queue, h.frame)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_RENDER_GRAPH' }));
      expect(h.allocate).not.toHaveBeenCalled(); expect(h.device.createCommandEncoder).not.toHaveBeenCalled();
    }
  });

  it('pauses zero-size frames and requires recompilation even when the caller mutates the reused viewport', async () => {
    const h = make(), execute = vi.fn(); h.add(execute); const compiled = h.graph.compile();
    h.viewport.physicalWidth = 0;
    await compiled.execute(h.device.queue, h.frame); expect(execute).not.toHaveBeenCalled(); expect(h.queue.submit).not.toHaveBeenCalled();
    h.viewport.physicalWidth = 8;
    expect(() => compiled.execute(h.device.queue, h.frame)).toThrow('Recompile');
    h.viewport.physicalWidth = 4;
    expect(() => compiled.execute(h.device.queue, { ...h.frame, frameIndex: NaN })).toThrow();
    expect(() => compiled.execute(h.device.queue, null as unknown as RenderGraphFrameBinding)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_RENDER_GRAPH' }));
    expect(() => compiled.execute(h.device.queue, { ...h.frame, textures: {} as ReadonlyMap<string, TextureHandle> })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_RENDER_GRAPH' }));
    await compiled.execute(h.device.queue, h.frame); expect(execute).toHaveBeenCalledTimes(1);
  });

  it('requires consistent import declarations and preserves omitted declarations on consumers', () => {
    const h = make(); h.add(() => {});
    h.graph.addPass({ id: 'consumer', type: 'postprocess', dependencies: ['main'], inputs: [{ ...h.output, usage: 'read', imported: undefined }], outputs: [], execute() {} });
    expect(h.graph.compile().stats.texturesAllocated).toBe(0);
    h.graph.addPass({ id: 'conflict', type: 'postprocess', dependencies: ['consumer'], inputs: [{ ...h.output, usage: 'read', imported: false }], outputs: [], execute() {} });
    expect(() => h.graph.compile()).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_RENDER_GRAPH' }));
  });

  it('does not let imports bypass floating-depth, native feature or storage-usage requirements', () => {
    vi.stubGlobal('GPUTextureUsage', { STORAGE_BINDING: 8 });
    try {
      for (const kind of ['ordinary-depth', 'combined-feature', 'storage']) {
        const h = make(), format: GPUTextureFormat = kind === 'ordinary-depth' ? 'depth24plus' : kind === 'combined-feature' ? 'depth32float-stencil8' : 'rgba16float';
        h.imports.set('hdr', h.texture('borrowed', format));
        h.graph.addPass({ id: 'main', type: 'render', dependencies: [], inputs: [],
          outputs: [{ ...h.output, format, storage: kind === 'storage' }], execute() { throw new Error('Invalid import reached encoding'); } });
        expect(() => h.graph.compile().execute(h.device.queue, h.frame)).toThrow(expect.objectContaining({
          code: kind === 'combined-feature' ? 'CONFIG_UNSUPPORTED_OPERATION' : 'CONFIG_INVALID_RENDER_GRAPH' }));
        expect(h.allocate).not.toHaveBeenCalled(); expect(h.device.createCommandEncoder).not.toHaveBeenCalled();
      }
    } finally { vi.unstubAllGlobals(); }
  });
});
