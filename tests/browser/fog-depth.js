import { createFogManager, FOG_UNIFORM_SIZE, createShaderAssembler, createUniformLayoutBuilder } from '/src/packages/gpu/src/l2/index.ts';
import { createBufferPool, createTextureManager, createGPUMemoryTracker, createGPUUploader } from '/src/packages/gpu/src/l1/index.ts';

/** Exercise the production fog module against geometry-written depth32float and read real GPU output. */
window.probeFog = async () => {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('WebGPU adapter is unavailable');
  const device = await adapter.requestDevice(), tracker = createGPUMemoryTracker();
  const pool = createBufferPool(device, tracker), textures = createTextureManager(device, tracker);
  const uploader = createGPUUploader(device, pool, textures), assembler = createShaderAssembler(createUniformLayoutBuilder());
  const fog = createFogManager(), uniform = pool.acquire(FOG_UNIFORM_SIZE, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const packed = new DataView(new ArrayBuffer(FOG_UNIFORM_SIZE));
  const report = { adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, fallback: adapter.info.isFallbackAdapter },
    cases: [], errors: [], steadyBytes: [] };
  device.addEventListener('uncapturederror', event => report.errors.push(event.error.message));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const close = (actual, expected, label, epsilon = 0.000005) => {
    assert(actual.length === expected.length, label + ': component count');
    actual.forEach((value, i) => assert(Number.isFinite(value) && Math.abs(value - expected[i]) <= epsilon,
      label + ': component ' + i + ' got ' + value + ' expected ' + expected[i]));
  };
  const color = [.4,.2,.1,.5], middleFog = [.45,.1,.05,.5];
  const defaultConfig = { enabled: true, fogColor: '#f00', fogStart: 0, fogEnd: 1, fogType: 'linear', fogDensity: 2 };
  const defaultDepth = { nearPlane: 1, farPlane: 101, depthProjection: 'perspective' };
  const geometryModule = device.createShaderModule({ code: assembler.assembleFullscreen(`
    @group(0) @binding(0) var<storage, read> samples: array<vec4f>;
    @fragment fn fs_main(input: VertexOutput) -> @builtin(frag_depth) f32 {
      let i = u32(input.position.y) * u32(samples[0].x) + u32(input.position.x);
      return samples[i * 2u + 2u].x;
    }`) });
  const fogModule = device.createShaderModule({ code: assembler.assembleFullscreen(fog.getWGSLSource() + `
    @group(0) @binding(0) var<uniform> fog: FogUniforms;
    @group(0) @binding(1) var depth: texture_depth_2d;
    @group(0) @binding(2) var<storage, read> samples: array<vec4f>;
    @fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
      let pixel = vec2i(input.position.xy);
      let i = u32(pixel.y) * u32(samples[0].x) + u32(pixel.x);
      return applyFog(samples[i * 2u + 1u], textureLoad(depth, pixel, 0), fog);
    }`) });
  device.pushErrorScope('validation');
  try {
    for (const module of [geometryModule, fogModule]) {
      const compilation = await module.getCompilationInfo();
      assert(compilation.messages.every(message => message.type !== 'error'), JSON.stringify(compilation.messages));
    }
    const geometryPipeline = await device.createRenderPipelineAsync({ layout: 'auto',
      vertex: { module: geometryModule, entryPoint: 'vs_main' }, fragment: { module: geometryModule, entryPoint: 'fs_main', targets: [] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' } });
    const fogPipeline = await device.createRenderPipelineAsync({ layout: 'auto', vertex: { module: fogModule, entryPoint: 'vs_main' },
      fragment: { module: fogModule, entryPoint: 'fs_main', targets: [{ format: 'rgba32float' }] } });

    /** Each call waits for its GPU readback before reusing the caller-owned uniform buffer. */
    const run = async (name, raw, expected, options = {}) => {
      const width = options.width ?? 1, height = options.height ?? 1, source = options.color ?? color;
      const config = { ...defaultConfig, ...options.config }, depthParameters = { ...defaultDepth, ...options.depth };
      fog.setConfig(config); fog.writeUniforms(packed, options.zoom ?? 5, depthParameters); uploader.writeUniform(uniform, packed);
      const depth = textures.create({ size: [width,height], format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
      const output = textures.create({ size: [width,height], format: 'rgba32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const values = new Float32Array(4 + width * height * 8); values[0] = width;
      for (let i = 0; i < width * height; i++) {
        values.set(Array.isArray(source[0]) ? source[i] : source, 4 + i * 8); values[8 + i * 8] = Array.isArray(raw) ? raw[i] : raw;
      }
      const data = pool.acquire(values.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST); uploader.writeUniform(data, values);
      try {
        const inputGroup = device.createBindGroup({ layout: geometryPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: data.buffer } }] });
        const fogGroup = device.createBindGroup({ layout: fogPipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: uniform.buffer } }, { binding: 1, resource: depth.view }, { binding: 2, resource: { buffer: data.buffer } }] });
        const encoder = device.createCommandEncoder(), geometry = encoder.beginRenderPass({ colorAttachments: [],
          depthStencilAttachment: { view: depth.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 } });
        geometry.setPipeline(geometryPipeline); geometry.setBindGroup(0, inputGroup); geometry.draw(3); geometry.end();
        const pass = encoder.beginRenderPass({ colorAttachments: [{ view: output.view, clearValue: [0,0,0,0], loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(fogPipeline); pass.setBindGroup(0, fogGroup); pass.draw(3); pass.end(); device.queue.submit([encoder.finish()]);
        const pixels = Array.from(new Float32Array(await uploader.readbackTexture(output, 0, 0, width, height)));
        const actualDepth = Array.from(new Float32Array(await uploader.readbackTexture(depth, 0, 0, width, height)));
        // Confirm the producer really wrote the requested depth rather than only testing shader constants.
        close(actualDepth, Array.isArray(raw) ? raw.map(Math.fround) : Array(width * height).fill(Math.fround(raw)), name + ' depth', 0);
        close(pixels, expected, name);
        report.cases.push({ name, config, depthParameters, inputDepth: actualDepth, pixels });
        return pixels;
      } finally { await device.queue.onSubmittedWorkDone(); textures.release(depth); textures.release(output); pool.destroy(data); }
    };
    await run('perspective-half-raw-is-near', .5, color, { config: { fogStart: .25, fogEnd: .75 } });
    await run('perspective-view-midpoint', 50 / 5100, middleFog);
    await run('orthographic-view-midpoint', .5, middleFog, { depth: { depthProjection: 'orthographic' } });
    await run('different-finite-clips-midpoint', 1 / 12, middleFog, { depth: { nearPlane: 10, farPlane: 110 } });
    await run('exact-near', 1, color);
    await run('near-is-geometry', 1, [.4,.2,.1,.5], { config: { fogStart: 0, fogEnd: .001 } });
    await run('clear-is-background', 0, color, { config: { fogDensity: 1e30, fogType: 'exponential-squared' } });
    await run('tiny-positive-geometry', 1e-25, middleFog, { depth: { farPlane: 1e25 } });
    await run('large-clips-no-product-overflow', 1e-10, middleFog, { depth: { nearPlane: 1e20, farPlane: 1e30 } });
    await run('small-near-no-epsilon', 1e-10, middleFog, { depth: { nearPlane: 1e-8, farPlane: 100 } });
    const exponentialColor = transmission => [.5 - .1 * transmission, .2 * transmission, .1 * transmission, .5];
    await run('exponential', 50 / 5100, exponentialColor(Math.exp(-1.5)), { config: { fogType: 'exponential', fogDensity: 3 } });
    await run('exponential-squared', 50 / 5100, exponentialColor(Math.exp(-2.25)), { config: { fogType: 'exponential-squared', fogDensity: 3 } });
    await run('squared-density-overflow-guard', 50 / 5100, [.5,0,0,.5], { config: { fogType: 'exponential-squared', fogDensity: 1e30 } });
    await run('zero-exponential-density', 50 / 5100, color, { config: { fogType: 'exponential', fogDensity: 0 } });
    await run('zoom-scaled-density', 50 / 5100, exponentialColor(Math.exp(-.5)), { zoom: 10, config: { fogType: 'exponential' } });
    await run('disabled', 50 / 5100, color, { config: { enabled: false } });
    await run('zero-fog-opacity', 50 / 5100, color, { config: { fogColor: '#f000' } });
    const alpha = 128 / 255, fogOpacity = .5 * alpha;
    await run('partial-fog-opacity', 50 / 5100, [.4 + .1 * fogOpacity,.2*(1-fogOpacity),.1*(1-fogOpacity),.5], { config: { fogColor: '#ff000080' } });
    await run('transparent-surface-coverage', 50 / 5100, [0,0,0,0], { color: [0,0,0,0] });
    const linearGray = .21586050011389926;
    await run('srgb-color-to-linear', 50 / 5100, [.2+linearGray*.25,.1+linearGray*.25,.05+linearGray*.25,.5], { config: { fogColor: '#808080' } });
    await run('hdr-preserved-before-fog', 50 / 5100, [8.25,4,2,.5], { color: [16,8,4,.5] });
    const pattern = [0,1,50/5100,.5,1e-6,50/5100];
    // At raw 1e-6, normalized view distance is about .999899: visibly full fog, not background.
    const distantT = ((101 / 1.0001) - 1) / 100;
    await run('last-row-column-and-background', pattern, [color,color,middleFog,[.4009803921568628,.19803921568627452,.09901960784313726,.5],
      [.4+.1*distantT,.2*(1-distantT),.1*(1-distantT),.5],middleFog].flat(), { width: 3, height: 2 });
    for (let i = 0; i < 8; i++) {
      await run('repeated-frame-' + i, 50/5100, middleFog); report.steadyBytes.push(tracker.totalBytes);
    }
    assert(report.steadyBytes.every(bytes => bytes === report.steadyBytes[0]), 'Managed memory grows per fog frame');
    const scope = await device.popErrorScope(); if (scope) report.errors.push(scope.message);
    assert(report.errors.length === 0, JSON.stringify(report.errors));
  } finally {
    textures.destroyAll(); pool.destroyAll(); report.finalBytes = tracker.totalBytes; device.destroy();
  }
  assert(report.finalBytes === 0, 'Fixture resources leaked'); return report;
};
window.fogReady = true;
