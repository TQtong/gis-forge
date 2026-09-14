import { probeStencilIntegration } from './stencil-depth-integration.js';
import { createStencilManager, createShaderAssembler, createUniformLayoutBuilder } from '/src/packages/gpu/src/l2/index.ts';
import { createDeviceManager, createBufferPool, createTextureManager, createGPUMemoryTracker, createGPUUploader } from '/src/packages/gpu/src/l1/index.ts';

/** Exercise production stencil states and ownership using hardware-rendered pixels. */
window.probeStencil = async () => {
  const deviceManager = createDeviceManager(); await deviceManager.initialize();
  const device = deviceManager.device, tracker = createGPUMemoryTracker();
  const pool = createBufferPool(device, tracker), textures = createTextureManager(device, tracker);
  const uploader = createGPUUploader(device, pool, textures), stencil = createStencilManager(device, textures);
  const assembler = createShaderAssembler(createUniformLayoutBuilder());
  const report = { capabilities: deviceManager.capabilities, enabledFeature: device.features.has('depth32float-stencil8'), cases: [], errors: [] };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const close = (actual, expected, message) => {
    assert(actual.length === expected.length, message + ': length');
    actual.forEach((value, i) => assert(Number.isFinite(value) && Math.abs(value - expected[i]) <= Math.max(1e-35, Math.abs(expected[i]) * 1e-6), message + ': ' + i + ' got ' + value + ', expected ' + expected[i]));
  };
  const errorCode = (action, expected) => {
    try { action(); throw new Error('Invalid action accepted: ' + expected); }
    catch (error) { assert(error.code === expected, 'Expected ' + expected + ': ' + error.message); return error.code; }
  };
  const allocateColor = (width, height, sampleCount = 1) => textures.create({ size: [width,height], format: 'rgba32float', sampleCount,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | (sampleCount === 1 ? GPUTextureUsage.COPY_SRC : 0) });
  const read = async handle => Array.from(new Float32Array(await uploader.readbackTexture(handle,0,0,handle.width,handle.height)));
  device.addEventListener('uncapturederror', event => report.errors.push(event.error.message));
  assert(stencil.supported && report.enabledFeature, 'DeviceManager enabled the native floating stencil feature');
  const module = device.createShaderModule({ code: assembler.assembleFullscreen(`
    struct Parameters { color: vec4f, depth: f32 }
    @group(0) @binding(0) var<uniform> parameters: Parameters;
    struct Geometry { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
    @fragment fn fs_main(input: VertexOutput) -> Geometry { return Geometry(parameters.color, parameters.depth); }
  `) });
  const p = stencil.presets;
  const states = { mask:p.polygonMask.depthStencilState, write:p.terrainDrape.writeState, drape:p.terrainDrape.testState,
    invert:p.invertedClassification.depthStencilState, maskTest:{...p.terrainDrape.testState,depthCompare:'always'} };
  const pipelines = new Map();
  device.pushErrorScope('validation');
  try {
    for (const [name,state] of Object.entries(states)) for (const frontFace of ['ccw','cw']) {
      pipelines.set(name + frontFace, await device.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs_main'},
        fragment:{module,entryPoint:'fs_main',targets:[{format:'rgba32float',writeMask:name==='mask'?p.polygonMask.colorWriteMask:GPUColorWrite.ALL}]},
        depthStencil:state,primitive:{frontFace,cullMode:'none'}}));
    }
    /** Encode independent per-draw uniforms; caller controls submission and their retirement. */
    const encode = (manager, target, color, draws, loadOp='clear') => {
      const encoder=device.createCommandEncoder(), buffers=[];
      const pass=encoder.beginRenderPass({colorAttachments:[{view:color.view,loadOp,storeOp:'store',clearValue:[0,0,0,0]}],
        depthStencilAttachment:manager.getStencilAttachment(target,loadOp)});
      for(const draw of draws) {
        const pipeline=pipelines.get(draw.state+(draw.frontFace??'ccw'));
        const buffer=pool.acquire(32,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST); buffers.push(buffer);
        const data=new Float32Array(8);data.set(draw.color??[1,0,0,1]);data[4]=draw.depth??.5;uploader.writeUniform(buffer,data);
        pass.setPipeline(pipeline);pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:buffer.buffer}}]}));
        pass.setStencilReference(draw.reference??(draw.state==='mask'||draw.state==='maskTest'?1:draw.state==='invert'?3:2));
        pass.setScissorRect(...(draw.rect??[0,0,color.width,color.height]));pass.draw(3);
      }
      pass.end(); return {commands:encoder.finish(),release(){for(const buffer of buffers)pool.destroy(buffer);}};
    };
    const red=[1,0,0,1],green=[0,1,0,1],blue=[0,0,1,1],zero=[0,0,0,0];
    const repeat=(value,count=8)=>Array.from({length:count},()=>value).flat();
    const expectedHalf=(left,right)=>[...left,...left,...right,...right,...left,...left,...right,...right];
    /** Render a 4x2 case through the actual preset, then read color and the combined depth aspect. */
    const run=async(name,draws,expectedColor,expectedDepth)=>{
      const target=stencil.createStencilTexture(4,2),color=allocateColor(4,2);
      const work=encode(stencil,target,color,draws);
      try{device.queue.submit([work.commands]);await device.queue.onSubmittedWorkDone();
        const pixels=await read(color),depth=await read(target);close(pixels,expectedColor,name+' color');close(depth,expectedDepth,name+' depth');
        report.cases.push({name,pixels,depth});
      }finally{work.release();stencil.releaseStencilTexture(target);textures.release(color);}
    };
    await run('clear-is-zero',[],repeat(zero),repeat(0));
    for(const reverse of [false,true]){
      const draws=[{state:'write',depth:.25,color:red},{state:'write',depth:.75,color:green}];if(reverse)draws.reverse();
      await run('nearest-order-'+reverse,draws,repeat(green),repeat(.75));
    }
    await run('far-endpoint-is-background',[{state:'write',depth:0}],repeat(zero),repeat(0));
    await run('tiny-positive-depth',[{state:'write',depth:1e-25}],repeat(red),repeat(1e-25));
    await run('near-endpoint',[{state:'write',depth:1}],repeat(red),repeat(1));
    for(const frontFace of ['cw','ccw']){
      await run('polygon-mask-'+frontFace,[{state:'mask',frontFace,rect:[0,0,2,2]},{state:'maskTest',frontFace}],expectedHalf(red,zero),repeat(0));
    }
    await run('mask-preserves-existing-depth-color',[{state:'write',depth:.75,color:blue},{state:'mask',depth:1,rect:[0,0,2,2]}],repeat(blue),repeat(.75));
    await run('drape-exact-coplanar',[{state:'write',depth:.5,color:blue},{state:'drape',depth:.5,color:red}],repeat(red),repeat(.5));
    for(const depth of [.25,.75])await run('drape-reject-noncoplanar-'+depth,[{state:'write',depth:.5,color:blue},{state:'drape',depth,color:red}],repeat(blue),repeat(.5));
    await run('drape-reference-rejected',[{state:'write',depth:.5,color:blue,reference:1},{state:'drape',depth:.5}],repeat(blue),repeat(.5));
    await run('failed-depth-preserves-stencil',[{state:'write',depth:.75,color:blue,reference:1},{state:'write',depth:.25,reference:2},{state:'drape',depth:.75}],repeat(blue),repeat(.75));
    for(const frontFace of ['cw','ccw'])await run('inverted-classification-'+frontFace,[{state:'write',depth:.25,color:blue},{state:'mask',reference:3,frontFace,rect:[0,0,2,2]},{state:'invert',depth:.5,frontFace,color:red}],expectedHalf(blue,red),repeat(.25));
    await run('inverted-behind-geometry',[{state:'write',depth:.75,color:blue},{state:'invert',depth:.5}],repeat(blue),repeat(.75));
    // The original failing order: resize before submitting the older command buffer. Submit in reverse order too.
    const old=stencil.getStencilTexture(4,2),oldColor=allocateColor(4,2),oldWork=encode(stencil,old,oldColor,[{state:'write',depth:.75,color:red}]);
    const current=stencil.getStencilTexture(2,2),currentColor=allocateColor(2,2),currentWork=encode(stencil,current,currentColor,[{state:'write',depth:.25,color:green}]);
    assert(stencil.getStencilTexture(2,2)===current,'same-size cache');
    device.queue.submit([currentWork.commands,oldWork.commands]);await device.queue.onSubmittedWorkDone();
    close(await read(oldColor),repeat(red), 'old command after resize');close(await read(currentColor),repeat(green,4),'new command');
    oldWork.release();currentWork.release();stencil.releaseStencilTexture(old);stencil.releaseStencilTexture(current);textures.release(oldColor);textures.release(currentColor);
    report.cases.push({name:'resize-before-submit-and-reverse-order',bytes:tracker.totalBytes});assert(tracker.totalBytes===0,'resize fully retired');
    // Load retains stencil, while the next clear removes old classifications without extra allocations.
    const loadTarget=stencil.createStencilTexture(4,2),loadColor=allocateColor(4,2);
    for(const [operation,draws,expected] of [['clear',[{state:'mask',rect:[0,0,2,2]}],repeat(zero)],['load',[{state:'maskTest'}],expectedHalf(red,zero)],['clear',[{state:'maskTest'}],repeat(zero)]]){
      const work=encode(stencil,loadTarget,loadColor,draws,operation);device.queue.submit([work.commands]);await device.queue.onSubmittedWorkDone();work.release();close(await read(loadColor),expected,'load/clear stencil');
    }
    stencil.releaseStencilTexture(loadTarget);textures.release(loadColor);report.cases.push({name:'load-and-clear-stencil'});
    // Cropped readback must copy all depth texels to staging, then return exactly the selected rectangle.
    const cropTarget=stencil.createStencilTexture(4,2),cropColor=allocateColor(4,2),cropWork=encode(stencil,cropTarget,cropColor,[
      {state:'write',depth:.25,rect:[0,0,2,2]},{state:'write',depth:.75,rect:[2,0,2,2]}]);
    device.queue.submit([cropWork.commands]);await device.queue.onSubmittedWorkDone();cropWork.release();
    const crop=Array.from(new Float32Array(await uploader.readbackTexture(cropTarget,1,1,3,1)));close(crop,[.25,.75,.75],'cropped depth aspect');
    const abort=new AbortController();abort.abort();let abortCode;try{await uploader.readbackTexture(cropTarget,0,0,1,1,abort.signal);}catch(error){abortCode=error.code;}
    assert(abortCode==='GPU_READBACK_CANCELLED','cancelled combined depth readback');stencil.releaseStencilTexture(cropTarget);textures.release(cropColor);
    report.cases.push({name:'cropped-depth-only-and-cancellation',crop,abortCode});
    const steady=[];
    for(let i=0;i<12;i++){
      const target=stencil.createStencilTexture(4,2),color=allocateColor(4,2),work=encode(stencil,target,color,[{state:'write',depth:.5}]);
      device.queue.submit([work.commands]);await device.queue.onSubmittedWorkDone();work.release();steady.push(tracker.totalBytes);
      stencil.releaseStencilTexture(target);textures.release(color);assert(tracker.totalBytes===0,'repeat cleanup');
    }
    assert(steady.every(bytes=>bytes===192),'fixed attachment footprint');report.cases.push({name:'12-repeated-allocations',steadyBytes:steady});
    // Private L1 ownership preserves the borrowed device; explicit destruction is idempotent.
    const privateOwner=createStencilManager(device),privateTarget=privateOwner.createStencilTexture(1,1),privateColor=allocateColor(1,1);
    const privateWork=encode(privateOwner,privateTarget,privateColor,[{state:'write',depth:.5}]);device.queue.submit([privateWork.commands]);await device.queue.onSubmittedWorkDone();privateWork.release();
    close(await read(privateColor),red,'private owner draw');privateOwner.destroy();privateOwner.destroy();textures.release(privateColor);
    errorCode(()=>privateOwner.getStencilTexture(1,1),'GPU_RESOURCE_DESTROYED');
    report.cases.push({name:'private-owner-and-idempotent-destroy'});
    await probeStencilIntegration(device,textures,pool,uploader,report);
    const validation=await device.popErrorScope();if(validation)report.errors.push(validation.message);
    assert(report.errors.length===0,JSON.stringify(report.errors));
  }finally{stencil.destroy();textures.destroyAll();pool.destroyAll();report.finalBytes=tracker.totalBytes;deviceManager.destroy();}
  assert(report.finalBytes===0,'final cleanup');return report;
};
window.stencilReady = true;
