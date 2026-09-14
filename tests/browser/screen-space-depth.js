import { createSSAOEffect, createEDLEffect, createShaderAssembler, createUniformLayoutBuilder, createRenderGraph, createFrameGraphBuilder } from '/src/packages/gpu/src/l2/index.ts';
import { createBufferPool, createTextureManager, createGPUMemoryTracker, createGPUUploader } from '/src/packages/gpu/src/l1/index.ts';
import { perspectiveReversedZ, ortho, invert } from '/src/packages/core/src/math/mat4.ts';

/** Production SSAO/EDL shaders, managed resources and actual graph submission tests. */
window.probeScreenSpace = async ({ stencil = false } = {}) => {
  const adapter = await navigator.gpu.requestAdapter(), device = await adapter.requestDevice({ requiredFeatures: stencil ? ['depth32float-stencil8'] : [] });
  const depthFormat = stencil ? 'depth32float-stencil8' : 'depth32float';
  const stencilClear = stencil ? { stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 0 } : {};
  const tracker = createGPUMemoryTracker(), pool = createBufferPool(device, tracker), textures = createTextureManager(device, tracker);
  const uploader = createGPUUploader(device, pool, textures), assembler = createShaderAssembler(createUniformLayoutBuilder());
  const services = { bufferPool: pool, textureManager: textures, uploader, shaderAssembler: assembler };
  const ssao = createSSAOEffect(device, services), edl = createEDLEffect(device, services);
  const report = { depthFormat, adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, fallback: adapter.info.isFallbackAdapter }, cases: [], errors: [] };
  device.addEventListener('uncapturederror', event => report.errors.push(event.error.message));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const close = (actual, expected, name, tolerance = .00002) => {
    assert(actual.length === expected.length, name + ': length mismatch');
    actual.forEach((value,i) => assert(Number.isFinite(value) && Math.abs(value-expected[i]) <= tolerance, name + ': component ' + i + ' got ' + value + ' expected ' + expected[i]));
  };
  const expectError = (action, name) => { try { action(); throw new Error('Invalid action accepted: ' + name); }
    catch (error) { assert(error.code?.startsWith('CONFIG_') || error.code === 'GPU_RESOURCE_DESTROYED', name + ': ' + error.message); return error.code; } };
  const allocate = (format = 'rgba32float', width = 3, height = 3) => textures.create({ size: [width,height], format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
  const half = bits => { const e = (bits >> 10) & 31, m = bits & 1023, s = bits & 32768 ? -1 : 1;
    return s * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e-15)); };
  const read = async handle => { const bytes = await uploader.readbackTexture(handle,0,0,handle.width,handle.height);
    return handle.format.includes('32float') ? Array.from(new Float32Array(bytes)) : handle.format.includes('16float') ? Array.from(new Uint16Array(bytes),half) : Array.from(new Uint8Array(bytes),x=>x/255); };
  const camera = (projection = 'orthographic', nearPlane = 1, farPlane = 101) => {
    const proj = new Float32Array(16), invProj = new Float32Array(16);
    if (projection === 'perspective') perspectiveReversedZ(proj, Math.PI/2,1,nearPlane,farPlane); else ortho(proj,-1,1,-1,1,farPlane,nearPlane);
    assert(invert(invProj, proj), 'inverse projection'); return { proj, invProj, nearPlane, farPlane, depthProjection: projection };
  };
  const rawAt = (distance, frame) => frame.depthProjection === 'orthographic' ? (frame.farPlane-distance)/(frame.farPlane-frame.nearPlane)
    : (frame.nearPlane / distance - frame.nearPlane / frame.farPlane)/(1-frame.nearPlane/frame.farPlane);
  const sourceColor = [.4,.2,.1,.5], kernel = Array.from({length:16},()=>[.5,0,0]);
  const aoUniform = (frame = camera(), patch = {}) => ({ ...frame, screenSize:[3,3], radius:1, bias:.01, intensity:1, normalEncoding:'signed', samples:kernel, ...patch });
  const edlUniform = (frame = camera('perspective'), patch = {}) => ({ ...frame, screenSize:[3,3], strength:1/300, radius:1, opacity:1, ...patch });
  const geometryModule = device.createShaderModule({ code: assembler.assembleFullscreen(`
    @group(0) @binding(0) var<storage,read> data: array<vec4f>;
    struct G { @location(0) color: vec4f, @location(1) normal: vec4f, @builtin(frag_depth) depth: f32 }
    @fragment fn fs_main(p: VertexOutput) -> G {
      let index = (u32(p.position.y)*u32(data[0].x)+u32(p.position.x))*3u+1u;
      return G(data[index],data[index+1u],data[index+2u].x);
    }`) });
  device.pushErrorScope('validation');
  try {
    await Promise.all([ssao.warmup('r32float'),ssao.warmup('rgba32float'),ssao.warmup('rgba16float'),edl.warmup('rgba32float'),edl.warmup('rgba16float')]);
    const geometryPipeline = await device.createRenderPipelineAsync({ layout:'auto', vertex:{module:geometryModule,entryPoint:'vs_main'},
      fragment:{module:geometryModule,entryPoint:'fs_main',targets:[{format:'rgba32float'},{format:'rgba32float'}]},
      depthStencil:{format:depthFormat,depthCompare:'greater',depthWriteEnabled:true} });
    /** Create known surfaces with real geometry-written color, normals and finite raw depth. */
    const fixture = async (depths, normal = [0,0,1,1], width=3, height=3, color=sourceColor, noise=[1,0,0,0]) => {
      const c=allocate('rgba32float',width,height),n=allocate('rgba32float',width,height),d=allocate(depthFormat,width,height),noiseHandle=allocate('rgba32float',1,1);
      device.queue.writeTexture({texture:noiseHandle.texture},new Float32Array(noise),{bytesPerRow:16},[1,1]);
      const data = new Float32Array(4+width*height*12); data[0]=width;
      for(let i=0;i<width*height;i++){data.set(color,4+i*12);data.set(normal,8+i*12);data[12+i*12]=Array.isArray(depths)?depths[i]:depths;}
      const buffer=pool.acquire(data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);uploader.writeUniform(buffer,data);
      const encoder=device.createCommandEncoder(),pass=encoder.beginRenderPass({colorAttachments:[c,n].map((handle,index)=>({view:handle.view,loadOp:'clear',storeOp:'store',clearValue:index===0?color:[0,0,0,0]})),
        depthStencilAttachment:{view:d.view,depthLoadOp:'clear',depthStoreOp:'store',depthClearValue:0,...stencilClear}});
      pass.setPipeline(geometryPipeline);pass.setBindGroup(0,device.createBindGroup({layout:geometryPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:buffer.buffer}}]}));pass.draw(3);pass.end();device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();pool.destroy(buffer);
      return {c,n,d,noise:noiseHandle,release(){for(const handle of [c,n,d,noiseHandle])textures.release(handle);}};
    };
    const aoInputs = (input, output) => ({depthTexture:input.d.texture,normalTexture:input.n.texture,noiseTexture:input.noise.texture,outputTexture:output.texture});
    const edlInputs = (input, output) => ({depthTexture:input.d.texture,colorTexture:input.c.texture,outputTexture:output.texture});
    /** Run the public factory, read pixels and compare the central surface's known geometric response. */
    const runAO = async (name, depths, expected, options={}) => {
      const input=await fixture(depths,options.normal,3,3,undefined,options.noise),output=allocate('r32float');
      try { ssao.updateUniforms(aoUniform(options.frame,options.patch));const encoder=device.createCommandEncoder(),work=ssao.execute(encoder,aoInputs(input,output));
        device.queue.submit([encoder.finish()]);await work.submitted();const pixels=await read(output);close([pixels[4]],[expected],name);
        assert(pixels.every(Number.isFinite),name+': nonfinite output');report.cases.push({name,pixels});return pixels;
      }finally{input.release();textures.release(output);}
    };
    const runEDL = async (name, depths, expected, options={}) => {
      const input=await fixture(depths,undefined,3,3,options.color),output=allocate();
      try {edl.updateUniforms(edlUniform(options.frame,options.patch));const encoder=device.createCommandEncoder(),work=edl.execute(encoder,edlInputs(input,output));
        device.queue.submit([encoder.finish()]);await work.submitted();const pixels=await read(output);close(pixels.slice(16,20),expected,name);
        assert(pixels.every(Number.isFinite),name+': nonfinite output');report.cases.push({name,pixels});return pixels;
      }finally{input.release();textures.release(output);}
    };
    const aoFrame=camera(),flat=rawAt(2,aoFrame),pattern=Array(9).fill(flat);pattern[5]=1;
    await runAO('ssao-flat-surface',flat,1);
    await runAO('ssao-flat-zero-bias',flat,1,{patch:{bias:0}});
    await runAO('ssao-near-neighbor-occludes',pattern,0);
    await runAO('ssao-near-center-is-geometry',1,0,{normal:[0,0,-1,1],patch:{samples:Array(16).fill([0,0,.5]),radius:2}});
    const skyNeighbor=Array(9).fill(flat);skyNeighbor[5]=0;
    await runAO('ssao-background-neighbor',skyNeighbor,1);
    const skyCenter=Array(9).fill(1);skyCenter[4]=0;await runAO('ssao-background-center',skyCenter,1);
    await runAO('ssao-parallel-noise',pattern,0,{noise:[0,0,1,0]});await runAO('ssao-zero-noise',pattern,0,{noise:[0,0,0,0]});
    await runAO('ssao-zero-normal',pattern,1,{normal:[0,0,0,1]});
    await runAO('ssao-unorm-normal',pattern,0,{normal:[.5,.5,1,1],patch:{normalEncoding:'unorm'}});
    await runAO('ssao-range-falloff',pattern,.5,{patch:{radius:.5,samples:Array(16).fill([1,0,0])}});
    await runAO('ssao-intensity',pattern,.75,{patch:{intensity:.25}});
    await runAO('ssao-zero-radius',pattern,1,{patch:{radius:0}});await runAO('ssao-zero-intensity',pattern,1,{patch:{intensity:0}});
    await runAO('ssao-off-screen',pattern,1,{patch:{radius:10,samples:Array(16).fill([1,0,0])}});
    await runAO('ssao-near-clipped-sample',flat,1,{patch:{radius:1.5,samples:Array(16).fill([0,0,1])}});
    await runAO('ssao-far-clipped-sample',flat,1,{normal:[0,0,-1,1],patch:{radius:200,samples:Array(16).fill([0,0,1])}});
    const pframe=camera('perspective');await runAO('ssao-behind-camera',rawAt(2,pframe),1,{frame:pframe,patch:{radius:4,samples:Array(16).fill([0,0,1])}});
    const tinyFrame=camera('perspective',1,1e30),tinyPattern=Array(9).fill(1e-25);tinyPattern[5]=2e-25;
    await runAO('ssao-tiny-positive-geometry',tinyPattern,0,{frame:tinyFrame,patch:{radius:1e25}});
    await runAO('ssao-default-kernel',flat,1,{patch:{samples:undefined}});
    const ef=camera('perspective'),edlDepths=Array(9).fill(1);edlDepths[4]=rawAt(2,ef);
    const shaded=sourceColor.map((value,i)=>i===3?value:value*Math.exp(-1));
    await runEDL('edl-closer-neighbors-shade',edlDepths,shaded);
    await runEDL('edl-flat-surface',rawAt(2,ef),sourceColor);
    const farther=Array(9).fill(rawAt(3,ef));farther[4]=rawAt(2,ef);await runEDL('edl-farther-neighbors-do-not-shade',farther,sourceColor);
    const orthoDepths=Array(9).fill(1);orthoDepths[4]=rawAt(2,aoFrame);await runEDL('edl-orthographic',orthoDepths,shaded,{frame:aoFrame});
    const alternate=camera('perspective',.1,1e5),alternateDepths=Array(9).fill(rawAt(1,alternate));alternateDepths[4]=rawAt(2,alternate);
    await runEDL('edl-different-clip-ratio',alternateDepths,shaded,{frame:alternate});
    await runEDL('edl-clear-background',0,sourceColor);
    await runEDL('edl-background-opacity',0,sourceColor.map(x=>x*.25),{patch:{opacity:.25}});
    const noNeighbors=Array(9).fill(0);noNeighbors[4]=rawAt(2,ef);await runEDL('edl-background-neighbors',noNeighbors,sourceColor);
    await runEDL('edl-near-surface',1,sourceColor);await runEDL('edl-zero-strength',edlDepths,sourceColor,{patch:{strength:0}});
    await runEDL('edl-zero-radius',edlDepths,sourceColor,{patch:{radius:0}});
    await runEDL('edl-premultiplied-opacity',edlDepths,shaded.map(x=>x*.25),{patch:{opacity:.25}});
    await runEDL('edl-zero-opacity',edlDepths,[0,0,0,0],{patch:{opacity:0}});
    await runEDL('edl-extreme-strength',edlDepths,[0,0,0,.5],{patch:{strength:1e30}});
    const tinyEDL=Array(9).fill(2e-25);tinyEDL[4]=1e-25;await runEDL('edl-tiny-positive-geometry',tinyEDL,shaded,{frame:tinyFrame});
    const edge=Array(9).fill(rawAt(2,ef));edge[1]=1;const edgePixels=await runEDL('edl-screen-edge',edge,sourceColor.map((x,i)=>i===3?x:x*Math.exp(-1/8)));
    close(edgePixels.slice(0,4),sourceColor.map((x,i)=>i===3?x:x*Math.exp(-1/8)),'offscreen directions ignored');

    // Validate independent snapshots and resource ownership through the public factories.
    const input=await fixture(edlDepths),a=allocate(),b=allocate(),aoTarget=allocate('r32float');
    try {
      edl.updateUniforms(edlUniform(ef));let encoder=device.createCommandEncoder(),wa=edl.execute(encoder,edlInputs(input,a));
      edl.updateUniforms(edlUniform(ef,{opacity:0}));let wb=edl.execute(encoder,edlInputs(input,b));
      device.queue.submit([encoder.finish()]);const completion=wa.submitted();assert(wa.submitted()===completion,'stable submission promise');await Promise.all([completion,wb.submitted()]);
      close((await read(a)).slice(16,20),shaded,'first EDL snapshot');close((await read(b)).slice(16,20),[0,0,0,0],'second EDL snapshot');
      ssao.updateUniforms(aoUniform(ef,{radius:2}));encoder=device.createCommandEncoder();wa=ssao.execute(encoder,aoInputs(input,aoTarget));
      ssao.updateUniforms(aoUniform(ef,{radius:2,intensity:0}));wb=ssao.execute(encoder,aoInputs(input,b));
      device.queue.submit([encoder.finish()]);await Promise.all([wa.submitted(),wb.submitted()]);
      close([(await read(aoTarget))[4]],[0],'first SSAO snapshot');close((await read(b)).slice(16,20),[1,1,1,1],'second SSAO snapshot');
      report.cases.push({name:'both-effects-two-encodings-one-submit'});
      const invalidCodes=[];
      for(const patch of [{nearPlane:0},{farPlane:Infinity},{depthProjection:'ordinary'},{strength:NaN},{strength:-1},{radius:-1},{opacity:2},{screenSize:[0,3]},{screenSize:{length:2}}]) {
        invalidCodes.push(expectError(()=>edl.updateUniforms(edlUniform(ef,patch)),'EDL invalid update'));
      }
      for(const patch of [{proj:new Float32Array(16)},{invProj:new Float32Array(16)},{nearPlane:2},{depthProjection:'ordinary'},
        {intensity:Infinity},{radius:-1},{normalEncoding:'bad'},{samples:[]},{samples:Array(16).fill([0,0,-1])},{samples:Array(16).fill([0,0,0])},{samples:Array(16).fill({length:3})}]) {
        invalidCodes.push(expectError(()=>ssao.updateUniforms(aoUniform(ef,patch)),'SSAO invalid update'));
      }
      // Invalid updates must leave the complete previous accepted snapshot usable.
      encoder=device.createCommandEncoder();wa=edl.execute(encoder,edlInputs(input,a));wb=ssao.execute(encoder,aoInputs(input,aoTarget));
      device.queue.submit([encoder.finish()]);await Promise.all([wa.submitted(),wb.submitted()]);
      close((await read(a)).slice(16,20),[0,0,0,0],'EDL update atomicity');close([(await read(aoTarget))[4]],[1],'SSAO update atomicity');
      invalidCodes.push(expectError(()=>edl.execute(device.createCommandEncoder(),{...edlInputs(input,a),colorTexture:a.texture}),'output alias'));
      invalidCodes.push(expectError(()=>ssao.execute(device.createCommandEncoder(),{...aoInputs(input,aoTarget),depthTexture:input.c.texture}),'wrong depth format'));
      const mismatched=allocate('rgba32float',2,2);
      invalidCodes.push(expectError(()=>edl.execute(device.createCommandEncoder(),edlInputs(input,mismatched)),'extent mismatch'));textures.release(mismatched);
      const cold=createEDLEffect(device,services);cold.updateUniforms(edlUniform(ef));
      invalidCodes.push(expectError(()=>cold.execute(device.createCommandEncoder(),edlInputs(input,a)),'unprepared pipeline'));cold.destroy();
      const work=edl.execute(device.createCommandEncoder(),edlInputs(input,a));work.discard();work.discard();
      invalidCodes.push(expectError(()=>work.submitted(),'discarded encoding'));assert(edl.pendingSubmissionCount===0,'discarded buffer retired');
      report.cases.push({name:'validation-atomicity-aliases-and-discard',invalidCodes});
      const smallInput=await fixture(rawAt(2,ef),undefined,2,2),smallOutput=allocate('rgba32float',2,2);
      try {
        edl.updateUniforms(edlUniform(ef));const oldEncoder=device.createCommandEncoder(),oldWork=edl.execute(oldEncoder,edlInputs(input,a));
        edl.updateUniforms(edlUniform(ef,{screenSize:[2,2],opacity:.5}));const resizedEncoder=device.createCommandEncoder(),resizedWork=edl.execute(resizedEncoder,edlInputs(smallInput,smallOutput));
        device.queue.submit([resizedEncoder.finish(),oldEncoder.finish()]);await Promise.all([oldWork.submitted(),resizedWork.submitted()]);
        close((await read(a)).slice(16,20),shaded,'retained original extent');close((await read(smallOutput)).slice(0,4),sourceColor.map(x=>x*.5),'resized snapshot');
        report.cases.push({name:'resize-before-submit-reversed-command-order'});
      }finally{smallInput.release();textures.release(smallOutput);}
      const owned=createEDLEffect(device);await owned.warmup('rgba32float');owned.updateUniforms(edlUniform(ef));
      encoder=device.createCommandEncoder();wa=owned.execute(encoder,edlInputs(input,a));device.queue.submit([encoder.finish()]);await wa.submitted();owned.destroy();owned.destroy();
      close((await read(a)).slice(16,20),shaded,'private services preserve borrowed device');report.cases.push({name:'private-service-owner'});
      edl.updateUniforms(edlUniform(ef));
      report.steadyBytes=[];
      for(let i=0;i<10;i++) {
        encoder=device.createCommandEncoder();wa=edl.execute(encoder,edlInputs(input,a));wb=ssao.execute(encoder,aoInputs(input,aoTarget));
        device.queue.submit([encoder.finish()]);await Promise.all([wa.submitted(),wb.submitted()]);report.steadyBytes.push(tracker.totalBytes);
      }
      assert(report.steadyBytes.every(bytes=>bytes===report.steadyBytes[0]),'steady memory growth');
      report.cases.push({name:'repeated-submissions-stable-resources'});
    } finally { input.release();for(const target of [a,b,aoTarget])textures.release(target); }

    const hostBytesBeforeGraph=tracker.totalBytes;
    // Real frame graph: managed depth attachments, EDL/SSAO builder helpers, shared submit and readback.
    const graph=createRenderGraph(device,{bufferPool:pool,textureManager:textures}),builder=createFrameGraphBuilder(graph,device);
    const graphColor=[.5,.25,.125,.5],graphData=new Float32Array(4+9*12);graphData[0]=3;
    for(let i=0;i<9;i++){graphData.set(graphColor,4+i*12);graphData.set([0,0,1,1],8+i*12);graphData[12+i*12]=edlDepths[i];}
    const graphBuffer=pool.acquire(graphData.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);uploader.writeUniform(graphBuffer,graphData);
    const graphPipeline=await device.createRenderPipelineAsync({layout:'auto',vertex:{module:geometryModule,entryPoint:'vs_main'},
      fragment:{module:geometryModule,entryPoint:'fs_main',targets:[{format:'rgba16float'},{format:'rgba16float'}]},
      depthStencil:{format:depthFormat,depthWriteEnabled:true,depthCompare:'greater'}});
    const graphGroup=device.createBindGroup({layout:graphPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:graphBuffer.buffer}}]});
    const graphNoise=allocate('rgba32float',1,1);device.queue.writeTexture({texture:graphNoise.texture},new Float32Array([1,0,0,0]),{bytesPerRow:16},[1,1]);
    const graphA=allocate(),graphB=allocate(),graphAO=allocate('r32float');
    const surface={canvas:document.createElement('canvas'),width:3,height:3,physicalWidth:3,physicalHeight:3,devicePixelRatio:1,format:'rgba8unorm',sampleCount:1};
    const cameraState={projectionMatrix:ef.proj,viewMatrix:new Float32Array(16),vpMatrix:ef.proj,inverseVPMatrix:ef.invProj,
      center:[0,0],position:new Float32Array(3),zoom:5,bearing:0,pitch:0,roll:0,altitude:2,fov:Math.PI/2};
    const ref=(name,format,usage='write')=>({name,type:'texture',format,usage,size:{width:3,height:3}});
    const producer=()=>({id:'producer',type:'render',dependencies:[],inputs:[],outputs:[ref('scene-producer-color','rgba16float'),ref('scene-producer-depth',depthFormat),ref('normals','rgba16float')],execute(ctx){
      const pass=ctx.encoder.beginRenderPass({colorAttachments:['scene-producer-color','normals'].map(name=>({view:ctx.getTextureView(name),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]})),
        depthStencilAttachment:{view:ctx.getTextureView('scene-producer-depth'),depthLoadOp:'clear',depthStoreOp:'store',depthClearValue:0,...stencilClear}});
      pass.setPipeline(graphPipeline);pass.setBindGroup(0,graphGroup);pass.draw(3);pass.end();
    }});
    const buildGraph=(fail=false)=>{
      builder.begin(surface,cameraState);graph.addPass(producer());
      builder.addEDLPass({id:'edl-first',effect:edl,inputPassId:'producer',outputFormat:'rgba32float',updateUniforms:()=>edlUniform(ef)});
      builder.addEDLPass({id:'edl-second',effect:edl,inputPassId:'producer',outputFormat:'rgba32float',updateUniforms:()=>edlUniform(ef,{opacity:0})});
      builder.addSSAOPass({id:'ao',effect:ssao,depthTextureName:'scene-producer-depth',normalTextureName:'normals',noiseTexture:graphNoise.texture,
        outputFormat:'r32float',dependencies:['producer'],updateUniforms:()=>aoUniform(ef,{radius:2})});
      graph.addPass({id:'capture',type:'postprocess',dependencies:['edl-first','edl-second','ao'],
        inputs:[ref('post-edl-first-out','rgba32float','read'),ref('post-edl-second-out','rgba32float','read'),ref('post-ao-out','r32float','read')],outputs:[],execute(ctx){
          if(fail)throw new Error('Injected pass encoding failure');
          for(const [name,target] of [['post-edl-first-out',graphA],['post-edl-second-out',graphB],['post-ao-out',graphAO]])
            ctx.encoder.copyTextureToTexture({texture:ctx.getTexture(name)},{texture:target.texture},[3,3]);
        }});return builder.build();
    };
    try {
      const compiled=buildGraph();builder.begin(surface,cameraState); // A later builder reset must not mutate the compiled pass map.
      await compiled.execute(device.queue);
      close((await read(graphA)).slice(16,20),graphColor.map((x,i)=>i===3?x:x*Math.exp(-1)),'FrameGraph EDL');
      close((await read(graphB)).slice(16,20),[0,0,0,0],'FrameGraph second EDL snapshot');close([(await read(graphAO))[4]],[0],'FrameGraph SSAO');
      assert(edl.pendingSubmissionCount===0&&ssao.pendingSubmissionCount===0,'FrameGraph leases retired');
      const baseline=tracker.totalBytes;let failure;
      try{await buildGraph(true).execute(device.queue);}catch(error){failure=error.message;}
      assert(failure==='Injected pass encoding failure','Graph preserves encoding failure');
      assert(edl.pendingSubmissionCount===0&&ssao.pendingSubmissionCount===0,'Graph failure discards all leases');assert(tracker.totalBytes===baseline,'Graph failure releases transient allocations');
      report.cases.push({name:'real-frame-graph-snapshot-submit-and-failure',stats:compiled.stats,failure});
      let allocations=0;
      const failingGraph=createRenderGraph(device,{bufferPool:pool,textureManager:{...textures,create(descriptor){if(++allocations===2)throw new Error('Injected graph allocation failure');return textures.create(descriptor);}}});
      failingGraph.bindFrame(cameraState,{width:3,height:3,physicalWidth:3,physicalHeight:3,pixelRatio:1},0);failingGraph.addPass(producer());
      let allocationFailure;try{await failingGraph.compile().execute(device.queue);}catch(error){allocationFailure=error.message;}
      assert(allocationFailure==='Injected graph allocation failure'&&tracker.totalBytes===baseline,'Graph partial allocation rollback');
      const existingEncoder=device.createCommandEncoder,encoderGraph=buildGraph();device.createCommandEncoder=()=>{throw new Error('Injected encoder creation failure');};
      let encoderFailure;try{await encoderGraph.execute(device.queue);}catch(error){encoderFailure=error.message;}finally{device.createCommandEncoder=existingEncoder;}
      assert(encoderFailure==='Injected encoder creation failure'&&tracker.totalBytes===baseline,'Encoder creation rollback');
      const validationErrors=[expectError(()=>createRenderGraph(device,{}),'incomplete graph services'),expectError(()=>createEDLEffect(device,{}),'incomplete effect services')];
      for(const override of [{format:'rgba32float'},{type:'buffer'},{size:{width:2,height:3}},{size:{width:NaN,height:3}},{storage:'yes'}]){
        const invalid=createRenderGraph(device,{bufferPool:pool,textureManager:textures});invalid.bindFrame(cameraState,{width:3,height:3,physicalWidth:3,physicalHeight:3,pixelRatio:1},0);invalid.addPass(producer());
        invalid.addPass({id:'conflict',type:'postprocess',dependencies:['producer'],inputs:[{...ref('scene-producer-depth',depthFormat,'read'),...override}],outputs:[],execute(){throw new Error('Invalid graph executed');}});
        validationErrors.push(expectError(()=>invalid.compile(),'conflicting graph resource'));
      }
      for(const bad of [{format:depthFormat,storage:true},{format:'depth24plus'},{format:'rgba8unorm-srgb',storage:true}]){
        const invalid=createRenderGraph(device,{bufferPool:pool,textureManager:textures});invalid.bindFrame(cameraState,{width:3,height:3,physicalWidth:3,physicalHeight:3,pixelRatio:1},0);
        invalid.addPass({id:'bad',type:'render',dependencies:[],inputs:[],outputs:[{...ref('bad',bad.format),...bad}],execute(){throw new Error('Invalid attachment executed');}});
        validationErrors.push(expectError(()=>invalid.compile().execute(device.queue),'invalid texture storage/depth policy'));
      }
      assert(tracker.totalBytes===baseline,'Invalid graph has no allocations left');
      report.cases.push({name:'graph-allocation-encoder-and-descriptor-errors',allocationFailure,encoderFailure,validationErrors});
      // Reject completion only after actual work finishes; no mock pixels or premature resource release.
      const rejectedGraph=buildGraph(),originalFence=device.queue.onSubmittedWorkDone;
      device.queue.onSubmittedWorkDone=()=>originalFence.call(device.queue).then(()=>{throw new Error('Injected graph queue completion failure');});
      let queueFailure;
      try{await rejectedGraph.execute(device.queue);}catch(error){queueFailure={code:error.code,cause:error.cause?.message};}finally{device.queue.onSubmittedWorkDone=originalFence;}
      assert(queueFailure?.code==='GPU_SUBMISSION_FAILED','Graph queue error is structured');
      assert(edl.pendingSubmissionCount===0&&ssao.pendingSubmissionCount===0,'Failed queue retires all host leases');
      assert(tracker.totalBytes===baseline-hostBytesBeforeGraph,'Failed queue destroys hosts and graph transients only');
      report.cases.push({name:'actual-queue-failure-cleanup',queueFailure});
    } finally {pool.destroy(graphBuffer);for(const target of [graphNoise,graphA,graphB,graphAO])textures.release(target);}
    const scope=await device.popErrorScope();if(scope)report.errors.push(scope.message);assert(report.errors.length===0,JSON.stringify(report.errors));
  } finally {ssao.destroy();edl.destroy();textures.destroyAll();pool.destroyAll();report.finalBytes=tracker.totalBytes;device.destroy();}
  assert(report.finalBytes===0,'Resource teardown leak');return report;
};
window.screenSpaceReady=true;
