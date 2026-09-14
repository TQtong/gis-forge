import { createCompositor, createDepthManager, createStencilManager, createBlendPresets, createShaderAssembler, createUniformLayoutBuilder } from '/src/packages/gpu/src/l2/index.ts';
import { createBufferPool, createTextureManager, createGPUMemoryTracker, createGPUUploader } from '/src/packages/gpu/src/l1/index.ts';

/** Run production compositor shaders, actual depth attachments, and queue-retirement assertions. */
window.probeCompositor = async ({ stencil = false } = {}) => {
  const adapter = await navigator.gpu.requestAdapter(), device = await adapter.requestDevice({ requiredFeatures: stencil ? ['depth32float-stencil8'] : [] });
  const depthFormat = stencil ? 'depth32float-stencil8' : 'depth32float';
  const tracker = createGPUMemoryTracker(), pool = createBufferPool(device, tracker), textures = createTextureManager(device, tracker);
  const uploader = createGPUUploader(device, pool, textures), shaderAssembler = createShaderAssembler(createUniformLayoutBuilder());
  const depth = createDepthManager(device, { antialias: false, reversedZ: true }, textures); depth.updateClipPlanes(1, 100);
  const stencilManager = createStencilManager(device, textures);
  const compositor = createCompositor(device, depth, createBlendPresets(), { bufferPool: pool, textureManager: textures, uploader, shaderAssembler });
  const report = { depthFormat, adapter: { ...adapter.info.toJSON?.(), vendor: adapter.info.vendor, architecture: adapter.info.architecture, fallback: adapter.info.isFallbackAdapter },
    maxSampledTexturesPerShaderStage: device.limits.maxSampledTexturesPerShaderStage, cases: [], errors: [] };
  device.addEventListener('uncapturederror', event => report.errors.push(event.error.message));
  const assert = (condition, label) => { if (!condition) throw new Error(label); };
  const close = (actual, expected, label, epsilon = 0.003) => {
    assert(actual.length === expected.length, label + ': pixel count');
    actual.forEach((x, i) => assert(Number.isFinite(x) && Math.abs(x - expected[i]) <= epsilon, label + ': component ' + i + ' got ' + x + ' expected ' + expected[i]));
  };
  const half = h => { const sign = h & 32768 ? -1 : 1, exponent = (h >> 10) & 31, mantissa = h & 1023;
    return exponent === 0 ? sign * mantissa * 2 ** -24 : exponent === 31 ? (mantissa ? NaN : sign * Infinity) : sign * (1 + mantissa / 1024) * 2 ** (exponent - 15); };
  const read = async target => {
    const bytes = await uploader.readbackTexture(target, 0, 0, target.width, target.height);
    return target.format === 'rgba16float' ? Array.from(new Uint16Array(bytes), half) : Array.from(new Uint8Array(bytes), x => x / 255);
  };
  const colorTarget = (w = 1, h = 1, format = 'rgba16float') => textures.create({ size: [w, h], format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
  // Controlled real geometry writes both RGBA and depth32float. No CPU replacement of compositor output.
  const geometry = device.createShaderModule({ code: shaderAssembler.assembleFullscreen(`
    @group(0) @binding(0) var<storage, read> data: array<vec4f>;
    struct GeometryOutput { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
    @fragment fn fs_main(p: VertexOutput) -> GeometryOutput {
      let index = (u32(p.position.y) * u32(data[0].x) + u32(p.position.x)) * 2u + 1u;
      return GeometryOutput(data[index], data[index + 1u].x);
    }`) });
  const geometryPipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module: geometry, entryPoint: 'vs_main' },
    fragment: { module: geometry, entryPoint: 'fs_main', targets: [{ format: 'rgba16float' }] },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'always' } });
  const input = (color, raw, options = {}, w = 1, h = 1) => {
    const c = colorTarget(w, h), d = stencil ? stencilManager.createStencilTexture(w, h) : depth.createDepthTexture(w, h), data = new Float32Array(4 + w * h * 8); data[0] = w;
    for (let i = 0; i < w * h; i++) { data.set(Array.isArray(color[0]) ? color[i] : color, 4 + i * 8); data[8 + i * 8] = Array.isArray(raw) ? raw[i] : raw; }
    const buffer = pool.acquire(data.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST); uploader.writeUniform(buffer, data);
    const group = device.createBindGroup({ layout: geometryPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buffer.buffer } }] });
    const encoder = device.createCommandEncoder(), pass = encoder.beginRenderPass({ colorAttachments: [{ view: c.view, loadOp: 'clear', storeOp: 'store', clearValue: [0,0,0,0] }],
      depthStencilAttachment: stencil ? stencilManager.getStencilAttachment(d) : { view: d.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 } });
    pass.setPipeline(geometryPipeline); pass.setBindGroup(0, group); pass.draw(3); pass.end(); device.queue.submit([encoder.finish()]);
    return { colorTexture: c.texture, depthTexture: d.texture, projection: 'fixture', priority: 0, hasTransparentContent: false,
      depthSpace: 'reversed-z', nearPlane: 1, farPlane: 100, ...options };
  };
  const zDepth = z => (1 / z - 1 / 100) / (1 - 1 / 100);
  const run = async (name, opaque, transparent, expected, w = 1, h = 1, format = 'rgba16float') => {
    const target = colorTarget(w, h, format), encoder = device.createCommandEncoder();
    const work = transparent === null ? compositor.compose(encoder, opaque, target.texture) : compositor.composeWithOIT(encoder, opaque, transparent, target.texture);
    device.queue.submit([encoder.finish()]); const completion = work.submitted(); assert(work.submitted() === completion, 'submission promise identity'); await completion;
    const pixels = await read(target); if (expected) close(pixels, expected, name, format === 'rgba16float' ? 0.003 : 0.005);
    report.cases.push({ name, pixels }); return pixels;
  };
  device.pushErrorScope('validation');
  try {
    const red = input([1,0,0,1], .8), blue = input([0,0,1,1], .2);
    await run('nearest', [red, blue], null, [1,0,0,1]); await run('reordered', [blue, red], null, [1,0,0,1]);
    await run('priority-tie', [red, { ...red, colorTexture: blue.colorTexture, priority: 1 }], null, [0,0,1,1]);
    const sky = input([0,0,1,1], 0, { priority: 100 });
    await run('tiny-positive', [sky, input([1,0,0,1], 1e-25, { farPlane: 1e30 })], null, [1,0,0,1]);
    await run('all-background', [input([1,0,0,1], 0), sky], null, [0,0,1,1]);
    await run('mixed-projections', [input([1,0,0,1], .5, { farPlane: 101 }),
      input([0,0,1,1], .9, { depthProjection: 'orthographic', farPlane: 101 })], null, [1,0,0,1]);
    await run('different-clips', [input([1,0,0,1], .5), input([0,0,1,1], .9, { nearPlane: 100, farPlane: 10000 })], null, [1,0,0,1]);
    await run('tiny-near-no-epsilon-tie', [input([1,0,0,1], 1, { nearPlane: 1e-8, farPlane: 1e30 }),
      input([0,0,1,1], 1, { nearPlane: 1e-7, farPlane: 1e30, priority: 100 })], null, [1,0,0,1]);
    const pattern = [[1,0,0,1],[0,1,0,1],[0,0,1,1],[.25,.5,.75,1],[1,1,0,1],[.5,0,.5,1]];
    const patterned = input(pattern, .5, {}, 3, 2);
    await run('last-row-column', [patterned], null, pattern.flat(), 3, 2);
    await run('ldr-output', [patterned], null, pattern.flat(), 3, 2, 'rgba8unorm');
    const base = input([0,0,1,1], zDepth(10));
    const front = input([1,0,0,.5], zDepth(5), { alphaMode: 'straight', hasTransparentContent: true });
    const behind = input([0,1,0,.8], zDepth(20), { alphaMode: 'straight', hasTransparentContent: true });
    await run('opaque-occludes-transparent', [base], [behind], [0,0,1,1]);
    await run('front-transparent', [base], [front, behind], [.5,0,.5,1]);
    await run('transparent-only', [], [front], [.5,0,0,.5]);
    await run('transparent-zero-alpha', [base], [input([1,0,0,0], .8, { alphaMode: 'straight' })], [0,0,1,1]);
    await run('orthographic-transparent', [base], [input([1,0,0,.5], .96, { alphaMode: 'straight', depthProjection: 'orthographic', farPlane: 101 })], [.5,0,.5,1]);
    const coincident = input([1,0,0,.5], zDepth(10), { alphaMode: 'straight' });
    await run('equal-depth-overlay', [base], [{ ...coincident, priority: 1 }], [.5,0,.5,1]);
    await run('equal-depth-lower-priority', [base], [{ ...coincident, priority: -1 }], [0,0,1,1]);
    await run('transparent-background-ignored', [base], [input([1,0,0,.5], 0, { alphaMode: 'straight' })], [0,0,1,1]);
    const green = input([0,1,0,.5], zDepth(7), { alphaMode: 'straight' });
    const first = await run('oit-order-a', [base], [front, green]);
    const second = await run('oit-order-b', [base], [green, front]); close(first, second, 'order independent');
    close([first[2], first[3]], [.25,1], 'coverage preserved'); assert(first[0] > first[1], 'near layer has greater color weight');
    const maxOpaque = Array.from({ length: 8 }, (_, i) => ({ ...base, priority: i }));
    const maxTransparent = Array.from({ length: 8 }, () => input([1,0,0,.125], zDepth(5), { alphaMode: 'straight' }));
    const coverage = 1 - .875 ** 8;
    compositor.updateConfiguration([...maxOpaque, ...maxTransparent.map(value => ({ ...value, hasTransparentContent: true }))]);
    assert(!compositor.canSkipComposition && compositor.oitMethod === 'weighted-blended', 'sixteen-input configuration');
    await run('eight-plus-eight', maxOpaque, maxTransparent, [coverage,0,1-coverage,1]);
    const bright = input([60000,30000,15000,.125], zDepth(5), { alphaMode: 'straight' });
    const hdr = await run('hdr-eight-layers', [], Array(8).fill(bright));
    close(hdr.slice(0,3), [60000,30000,15000].map(x => x * coverage), 'HDR radiance', 64);
    close([hdr[3]], [coverage], 'HDR coverage');
    const srgb = textures.create({ size: [1,1], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: srgb.texture }, new Uint8Array([128,128,128,128]), { bytesPerRow: 4 }, [1,1]);
    const linear = ((128 / 255 + .055) / 1.055) ** 2.4, alpha = 128 / 255;
    await run('srgb-input-decode', [{ ...red, colorTexture: srgb.texture, alphaMode: 'straight' }], null, [linear*alpha,linear*alpha,linear*alpha,alpha]);
    // Distinct metadata written before a single submit must remain isolated.
    const a = colorTarget(), b = colorTarget(), encoder = device.createCommandEncoder();
    const wa = compositor.compose(encoder, [red, blue], a.texture);
    const wb = compositor.compose(encoder, [{ ...red, nearPlane: 100, farPlane: 10000 }, blue], b.texture);
    device.queue.submit([encoder.finish()]); await Promise.all([wa.submitted(), wb.submitted()]);
    close(await read(a), [1,0,0,1], 'first uniform snapshot'); close(await read(b), [0,0,1,1], 'second uniform snapshot');
    report.cases.push({ name: 'two-composes-one-submit', a: await read(a), b: await read(b) });
    // Resize with an outstanding older encoding must retain both scratch bundles.
    const oldTarget = colorTarget(), newTarget = colorTarget(3,2), oldEncoder = device.createCommandEncoder(), newEncoder = device.createCommandEncoder();
    const oldWork = compositor.composeWithOIT(oldEncoder, [base], [front], oldTarget.texture);
    const largeFront = input(pattern, .8, {}, 3,2);
    const newWork = compositor.composeWithOIT(newEncoder, [], [largeFront], newTarget.texture);
    device.queue.submit([newEncoder.finish(), oldEncoder.finish()]); await Promise.all([newWork.submitted(), oldWork.submitted()]);
    close(await read(oldTarget), [.5,0,.5,1], 'retained old scratch'); close(await read(newTarget), pattern.flat(), 'new scratch');
    report.cases.push({ name: 'resize-before-submit', old: await read(oldTarget), resized: await read(newTarget) });
    const discarded = compositor.compose(device.createCommandEncoder(), [red], a.texture); discarded.discard(); discarded.discard();
    let discardError; try { discarded.submitted(); } catch (error) { discardError = error.code; }
    assert(discardError === 'CONFIG_INVALID_COMPOSITOR', 'discarded lease rejected');
    const invalids = [{ depthSpace: 'linear' }, { depthSpace: 'logarithmic' }, { depthProjection: 'unknown' },
      { nearPlane: NaN }, { farPlane: Infinity }, { nearPlane: 1e-40 }, { priority: NaN }, { alphaMode: 'bad' }, { farPlane: undefined }];
    const errors = [];
    compositor.updateConfiguration([red]);
    for (const patch of invalids) { try { compositor.updateConfiguration([{ ...red, ...patch }]); throw new Error('Accepted invalid metadata'); }
      catch (error) { assert(error.code?.startsWith('CONFIG_'), 'structured invalid metadata'); errors.push(error.code); } }
    assert(compositor.canSkipComposition && compositor.oitMethod === 'none', 'configuration validation is atomic');
    for (const inputs of [[{ ...red, colorTexture: a.texture }], Array(9).fill(red), [{ ...red, depthTexture: blue.colorTexture }]]) {
      try { compositor.compose(device.createCommandEncoder(), inputs, a.texture); throw new Error('Accepted invalid attachment'); }
      catch (error) { assert(error.code === 'CONFIG_INVALID_COMPOSITOR', 'structured attachment error'); errors.push(error.code); }
    }
    report.cases.push({ name: 'configuration-and-lifecycle-errors', errors, discardError });
    // Warm once, then verify managed memory stops growing over repeated submissions.
    const steady = colorTarget(); let bytes; const encodeMs = [], fenceMs = [];
    for (let i = 0; i < 12; i++) {
      const start = performance.now();
      const enc = device.createCommandEncoder(), work = compositor.composeWithOIT(enc, [base], [front], steady.texture);
      const encoded = performance.now(); device.queue.submit([enc.finish()]); await work.submitted();
      encodeMs.push(encoded - start); fenceMs.push(performance.now() - encoded);
      if (i === 0) bytes = tracker.totalBytes; else assert(tracker.totalBytes === bytes, 'steady memory plateau');
    }
    report.microTiming = { extent: [1,1], encodeMs, queueFenceMs: fenceMs, note: 'CPU encoding and queue fence latency only; not full-scene GPU frame time.' };
    assert(compositor.pendingSubmissionCount === 0, 'all leases retired'); report.steadyBytes = bytes;
    compositor.destroy(); compositor.destroy();
    close(await read(a), [1,0,0,1], 'shared input/output ownership survives');
    report.afterCompositorDestroyBytes = tracker.totalBytes;
    const baselineBytes = tracker.totalBytes;
    // Allocation failure after one managed scratch texture must release that partial bundle.
    let allocations = 0;
    const failing = createCompositor(device, depth, createBlendPresets(), { bufferPool: pool, uploader, shaderAssembler,
      textureManager: { ...textures, create(descriptor) { if (++allocations === 2) throw new Error('Injected scratch allocation failure'); return textures.create(descriptor); } } });
    let allocationFailure;
    try { failing.composeWithOIT(device.createCommandEncoder(), [base], [front], steady.texture); }
    catch (error) { allocationFailure = error.message; }
    assert(allocationFailure === 'Injected scratch allocation failure', 'allocation error propagation');
    assert(failing.pendingSubmissionCount === 0 && tracker.totalBytes === baselineBytes, 'partial scratch rollback'); failing.destroy();
    // Three-argument source compatibility, with private L1 ownership and a borrowed device.
    const legacy = createCompositor(device, depth, createBlendPresets()), legacyEncoder = device.createCommandEncoder();
    const legacyWork = legacy.compose(legacyEncoder, [red], a.texture); device.queue.submit([legacyEncoder.finish()]); await legacyWork.submitted(); legacy.destroy();
    close(await read(a), [1,0,0,1], 'private owner preserves shared device');
    // Inject only the completion result after real submitted GPU work has already finished.
    const queueFailure = createCompositor(device, depth, createBlendPresets(), { bufferPool: pool, textureManager: textures, uploader, shaderAssembler });
    const qEncoder = device.createCommandEncoder(), qWork = queueFailure.compose(qEncoder, [red], a.texture);
    device.queue.submit([qEncoder.finish()]); await device.queue.onSubmittedWorkDone();
    const originalFence = device.queue.onSubmittedWorkDone;
    device.queue.onSubmittedWorkDone = () => Promise.reject(new Error('Injected queue completion failure'));
    let queueError;
    try { await qWork.submitted(); } catch (error) { queueError = { code: error.code, cause: error.cause?.message }; }
    finally { device.queue.onSubmittedWorkDone = originalFence; }
    assert(queueError?.code === 'GPU_SUBMISSION_FAILED' && queueError.cause === 'Injected queue completion failure', 'structured queue failure');
    assert(queueFailure.pendingSubmissionCount === 0 && tracker.totalBytes === baselineBytes, 'failed completion cleanup'); queueFailure.destroy();
    report.cases.push({ name: 'allocation-failure-legacy-owner-and-queue-failure', allocationFailure, queueError });
    const scope = await device.popErrorScope(); if (scope) report.errors.push(scope.message);
    assert(report.errors.length === 0, JSON.stringify(report.errors));
  } finally {
    compositor.destroy(); depth.destroy(); stencilManager.destroy(); textures.destroyAll(); pool.destroyAll();
    report.finalBytes = tracker.totalBytes; assert(report.finalBytes === 0, 'all fixture resources released');
    device.destroy();
  }
  return report;
};
window.compositorReady = true;
