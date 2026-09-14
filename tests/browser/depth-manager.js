import { createDepthManager, createShaderAssembler, createWGSLTemplates } from '/src/packages/gpu/src/l2/index.ts';
import { createBufferPool, createTextureManager, createGPUMemoryTracker, createGPUUploader } from '/src/packages/gpu/src/l1/index.ts';

/**
 * Exercise production depth helpers on actual attachments and measure all four MSAA samples.
 * @param globe Ready Globe; its actual GPU device is shared, resource ownership stays isolated.
 * @returns Actual depth/fragment/reconstruction results and complete resource accounting.
 * @example await probeDepthManager(globe);
 */
export async function probeDepthManager(globe) {
  const device = globe._gpuRefs.device, tracker = createGPUMemoryTracker();
  const textures = createTextureManager(device, tracker), pool = createBufferPool(device, tracker);
  const uploader = createGPUUploader(device, pool, textures), assembler = createShaderAssembler();
  const depth = createDepthManager(device, { antialias: false, reversedZ: true }, textures);
  const msaa = createDepthManager(device, { antialias: true, reversedZ: true }, textures);
  const report = { clips: [], reconstruction: [], bytes: {}, errors: [] };
  device.pushErrorScope('validation');
  try {
    const uniform = pool.acquire(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const data = new Float32Array(4);
    const color = textures.create({ size: [16,16], format: 'rgba32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    let before = tracker.totalBytes;
    const target = depth.createDepthTexture(16,16);
    report.bytes.single = tracker.totalBytes - before;
    before = tracker.totalBytes;
    const multisampled = msaa.createDepthTexture(16,16);
    report.bytes.msaa = tracker.totalBytes - before;

    const helperCode = depth.logDepthVertexCode + depth.logDepthFragmentCode + createWGSLTemplates().featureModules.logDepth;
    const geometry = device.createShaderModule({ code: helperCode + `
      @group(0) @binding(0) var<uniform> u:vec4f;
      @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
        var xy=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
        let clip=vec4f(xy[i]*u.w,u.x*u.w,u.w);
        return gf_log_depth_modify_clip_z(geoforge_log_depth_vertex_clip(clip,GeoForgeLogDepthParams(u.y,u.z,0.1,0)));
      }
      @fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
        let clip=vec4f(0,0,p.z*u.w,u.w);
        return vec4f(geoforge_fragment_position_depth(p),geoforge_log_depth_fragment_ndc_z(clip),p.z,1);
      }` });
    const pipeline = device.createRenderPipeline({ layout:'auto', vertex:{module:geometry,entryPoint:'vs'},
      fragment:{module:geometry,entryPoint:'fs',targets:[{format:'rgba32float'}]},
      depthStencil:{format:depth.config.depthFormat,depthWriteEnabled:true,depthCompare:depth.depthCompare} });
    const group = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uniform.buffer}}]});
    for (const [name,raw,w] of [['near',1,2],['interior',0.75,2],['far-geometry',1e-5,1],
      ['tiny-positive',1e-25,1],['small-w',0.75,1e-8],['behind-eye',0.75,-1],['clear',0,1]]) {
      data.set([raw,1,1e6,w]); device.queue.writeBuffer(uniform.buffer,0,data);
      const encoder=device.createCommandEncoder();
      const pass=encoder.beginRenderPass({colorAttachments:[{view:color.view,clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}],
        depthStencilAttachment:{view:target.view,depthClearValue:depth.clearDepthValue,depthLoadOp:'clear',depthStoreOp:'store'}});
      pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.draw(3);pass.end();device.queue.submit([encoder.finish()]);
      report.clips.push({name,raw,w,depth:new Float32Array(await uploader.readbackTexture(target,8,8,1,1))[0],
        fragment:Array.from(new Float32Array(await uploader.readbackTexture(color,8,8,1,1)))});
    }

    const reconstructModule=device.createShaderModule({code:assembler.assembleFullscreen(depth.linearizeDepthCode+`
      @group(0) @binding(0) var<uniform> u:vec4f;
      @fragment fn fs_main(input:VertexOutput)->@location(0) vec4f {
        return vec4f(geoforge_linearize_reversed_z_depth(u.x,u.y,u.z),
          geoforge_linearize_orthographic_reversed_z_depth(u.x,u.y,u.z),
          geoforge_linearize_log_reversed_z(u.x,u.y,u.z,0.1),
          select(0.0,1.0,geoforge_has_geometry_depth(u.x)));
      }`)});
    const reconstruct=device.createRenderPipeline({layout:'auto',vertex:{module:reconstructModule,entryPoint:'vs_main'},
      fragment:{module:reconstructModule,entryPoint:'fs_main',targets:[{format:'rgba32float'}]}});
    const reconstructGroup=device.createBindGroup({layout:reconstruct.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uniform.buffer}}]});
    for (const [name,raw,near,far,perspective,orthographic] of [
      ['clear',0,1,1e6,1e6,1e6],['small-near-clear',0,1e-8,1,1,1],
      ['small-near-endpoint',1,1e-8,1,1e-8,1e-8],['interior',0.5,1,10,20/11,5.5],
      ['tiny-depth',1e-5,1,1e6,1e6/10.99999,999990.00001],
      ['product-overflow',0.5,1e20,1e30,2e20/(1+1e-10),5.0000000005e29],
      ['extreme-ratio-clear',0,1e-8,1e30,1e30,1e30],
      ['extreme-ratio-near',1,1e-8,1e30,1e-8,1e-8],
      ['orthographic-near',1,1,1e20,1,1],
    ]) {
      depth.updateClipPlanes(near,far);data.set([raw,near,far,0]);device.queue.writeBuffer(uniform.buffer,0,data);
      const encoder=device.createCommandEncoder(),pass=encoder.beginRenderPass({colorAttachments:[
        {view:color.view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
      pass.setPipeline(reconstruct);pass.setBindGroup(0,reconstructGroup);pass.draw(3);pass.end();device.queue.submit([encoder.finish()]);
      report.reconstruction.push({name,raw,near,far,expected:[perspective,orthographic,perspective,raw>0?1:0],
        actual:Array.from(new Float32Array(await uploader.readbackTexture(color,8,8,1,1)))});
    }

    // Draw to actual 4x depth, then sample each sample explicitly through a production-assembled fullscreen pass.
    const multisamplePipeline=device.createRenderPipeline({layout:'auto',vertex:{module:geometry,entryPoint:'vs'},
      multisample:{count:4},depthStencil:{format:msaa.config.depthFormat,depthWriteEnabled:true,depthCompare:msaa.depthCompare}});
    const multiGroup=device.createBindGroup({layout:multisamplePipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uniform.buffer}}]});
    data.set([0.75,1,1e6,2]);device.queue.writeBuffer(uniform.buffer,0,data);
    const sampleModule=device.createShaderModule({code:assembler.assembleFullscreen(`
      @group(0) @binding(0) var source:texture_depth_multisampled_2d;
      @fragment fn fs_main(input:VertexOutput)->@location(0) vec4f {
        let p=vec2i(8,8);
        return vec4f(textureLoad(source,p,0),textureLoad(source,p,1),textureLoad(source,p,2),textureLoad(source,p,3));
      }`)});
    const samplePipeline=device.createRenderPipeline({layout:'auto',vertex:{module:sampleModule,entryPoint:'vs_main'},
      fragment:{module:sampleModule,entryPoint:'fs_main',targets:[{format:'rgba32float'}]}});
    const sampleGroup=device.createBindGroup({layout:samplePipeline.getBindGroupLayout(0),entries:[{binding:0,resource:multisampled.view}]});
    const encoder=device.createCommandEncoder();
    const multiPass=encoder.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:multisampled.view,
      depthClearValue:msaa.clearDepthValue,depthLoadOp:'clear',depthStoreOp:'store'}});
    multiPass.setPipeline(multisamplePipeline);multiPass.setBindGroup(0,multiGroup);multiPass.draw(3);multiPass.end();
    const samplePass=encoder.beginRenderPass({colorAttachments:[{view:color.view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
    samplePass.setPipeline(samplePipeline);samplePass.setBindGroup(0,sampleGroup);samplePass.draw(3);samplePass.end();
    device.queue.submit([encoder.finish()]);
    report.msaaSamples=Array.from(new Float32Array(await uploader.readbackTexture(color,8,8,1,1)));
    report.msaaCopySource=Boolean(multisampled.texture.usage & GPUTextureUsage.COPY_SRC);

    depth.destroy();depth.destroy();msaa.destroy();msaa.destroy();
    const surviving=textures.create({size:[1,1],format:'r8unorm',usage:GPUTextureUsage.TEXTURE_BINDING});
    report.sharedManagerSurvives=surviving.texture.width===1;textures.release(surviving);
    return report;
  } finally {
    depth.destroy();msaa.destroy();pool.destroyAll();textures.destroyAll();
    report.finalBytes=tracker.totalBytes;report.finalEntries=tracker.entryCount;
    const error=await device.popErrorScope();if(error)report.errors.push(error.message);
  }
}
