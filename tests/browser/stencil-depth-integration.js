import { createStencilManager, createShaderAssembler, createUniformLayoutBuilder, createRenderGraph, createFrameGraphBuilder, createShadowMapArray, createCSMApplyEffect } from '/src/packages/gpu/src/l2/index.ts';
import { createBufferPool, createTextureManager, createGPUMemoryTracker } from '/src/packages/gpu/src/l1/index.ts';
import { perspectiveReversedZ, ortho, invert } from '/src/packages/core/src/math/mat4.ts';

/** Verify optional feature failure, multisampled depth and CSM through the actual frame builder. */
export async function probeStencilIntegration(device, textures, pool, uploader, report) {
  const assert=(condition,message)=>{if(!condition)throw new Error(message);};
  const assembler=createShaderAssembler(createUniformLayoutBuilder());
  const ms=createStencilManager(device,textures,{sampleCount:4}),depth=ms.createStencilTexture(2,2);
  const color=textures.create({size:[2,2],format:'rgba8unorm',sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT});
  const samples=textures.create({size:[2,2],format:'rgba32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  try {
    const geometry=device.createShaderModule({code:assembler.assembleFullscreen(`
      struct G { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
      @fragment fn fs_main(p:VertexOutput)->G{return G(vec4f(1),.75);}
    `)});
    const sampleModule=device.createShaderModule({code:assembler.assembleFullscreen(`
      @group(0) @binding(0) var depth: texture_depth_multisampled_2d;
      @fragment fn fs_main(p:VertexOutput)->@location(0) vec4f {
        let xy=vec2i(p.position.xy);return vec4f(textureLoad(depth,xy,0),textureLoad(depth,xy,1),textureLoad(depth,xy,2),textureLoad(depth,xy,3));
      }
    `)});
    const drawPipeline=await device.createRenderPipelineAsync({layout:'auto',vertex:{module:geometry,entryPoint:'vs_main'},
      fragment:{module:geometry,entryPoint:'fs_main',targets:[{format:'rgba8unorm'}]},depthStencil:ms.presets.terrainDrape.writeState,multisample:{count:4}});
    const readPipeline=await device.createRenderPipelineAsync({layout:'auto',vertex:{module:sampleModule,entryPoint:'vs_main'},fragment:{module:sampleModule,entryPoint:'fs_main',targets:[{format:'rgba32float'}]}});
    const group=device.createBindGroup({layout:readPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:depth.texture.createView({aspect:'depth-only'})}]});
    for(const draw of [false,true]){
      const encoder=device.createCommandEncoder();let pass=encoder.beginRenderPass({colorAttachments:[{view:color.view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}],depthStencilAttachment:ms.getStencilAttachment(depth)});
      if(draw){pass.setPipeline(drawPipeline);pass.setStencilReference(2);pass.draw(3);}pass.end();
      pass=encoder.beginRenderPass({colorAttachments:[{view:samples.view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});pass.setPipeline(readPipeline);pass.setBindGroup(0,group);pass.draw(3);pass.end();device.queue.submit([encoder.finish()]);
      const values=Array.from(new Float32Array(await uploader.readbackTexture(samples,0,0,2,2)));assert(values.every(value=>value===(draw ? .75 : 0)),'all four samples preserve depth');
      report.cases.push({name:'msaa-four-samples-'+draw,values});
    }
    let code;try{await uploader.readbackTexture(depth,0,0,1,1);}catch(error){code=error.code;}
    assert(code==='GPU_READBACK_FAILED','MSAA cannot use buffer copy');report.cases.push({name:'msaa-rejects-direct-copy',code});
  }finally{ms.destroy();textures.release(color);textures.release(samples);}
  // A device that did not request the optional feature must still initialize a lazy manager safely.
  const adapter=await navigator.gpu.requestAdapter(),withoutFeature=await adapter.requestDevice();
  const tracker=createGPUMemoryTracker(),otherTextures=createTextureManager(withoutFeature,tracker),otherPool=createBufferPool(withoutFeature,tracker);
  const unsupported=createStencilManager(withoutFeature,otherTextures);
  try {
    assert(!unsupported.supported,'feature requires device opt-in');let allocationCode,graphCode;
    try{unsupported.createStencilTexture(2,2);}catch(error){allocationCode=error.code;}
    const graph=createRenderGraph(withoutFeature,{textureManager:otherTextures,bufferPool:otherPool});
    graph.addPass({id:'native-stencil',type:'render',inputs:[],dependencies:[],outputs:[
      {name:'prior-color',type:'texture',usage:'write',format:'rgba8unorm'},
      {name:'stencil',type:'texture',usage:'write',format:'depth32float-stencil8'}],execute(){throw new Error('Unsupported graph encoded');}});
    try{await graph.compile().execute(withoutFeature.queue);}catch(error){graphCode=error.code;}
    assert(allocationCode==='CONFIG_UNSUPPORTED_OPERATION'&&graphCode==='CONFIG_UNSUPPORTED_OPERATION','structured feature error');
    assert(tracker.totalBytes===0,'prior graph allocation rolled back');
    report.cases.push({name:'device-without-feature-manager-and-graph',allocationCode,graphCode,bytes:tracker.totalBytes});
  }finally{unsupported.destroy();otherTextures.destroyAll();otherPool.destroyAll();withoutFeature.destroy();}
  // Use one production CSM receiver in a compiled graph, for both native scene depth formats.
  const projection=new Float32Array(16),inverse=new Float32Array(16),view=new Float32Array(16),light=new Float32Array(16),lights=new Float32Array(64);
  perspectiveReversedZ(projection,Math.PI/2,1,1,101);invert(inverse,projection);view[0]=view[5]=view[10]=view[15]=1;
  ortho(light,-4,4,-4,4,101,1);for(let i=0;i<4;i++)lights.set(light,i*16);
  const camera={projectionMatrix:projection,viewMatrix:view,vpMatrix:projection,inverseVPMatrix:inverse,center:[0,0],position:new Float32Array(3),zoom:5,bearing:0,pitch:0,roll:0,altitude:2,fov:Math.PI/2};
  const surface={canvas:document.createElement('canvas'),width:2,height:2,physicalWidth:2,physicalHeight:2,devicePixelRatio:1,format:'rgba8unorm',sampleCount:1};
  const shadow=createShadowMapArray(device,{resolution:4,numCascades:4},textures),effect=createCSMApplyEffect(device,{bufferPool:pool,shaderAssembler:assembler});
  const output=textures.create({size:[2,2],format:'r32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_DST|GPUTextureUsage.COPY_SRC});
  try{
    for(const format of ['depth32float','depth32float-stencil8'])for(const occluded of [false,true]){
      const graph=createRenderGraph(device,{bufferPool:pool,textureManager:textures}),builder=createFrameGraphBuilder(graph,device);builder.begin(surface,camera);
      graph.addPass({id:'scene',type:'render',dependencies:[],inputs:[],outputs:[{name:'scene-scene-depth',type:'texture',usage:'write',format}],execute(ctx){
        const pass=ctx.encoder.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:ctx.getTextureView('scene-scene-depth'),depthClearValue:.5,depthLoadOp:'clear',depthStoreOp:'store',
          ...(format.endsWith('stencil8')?{stencilClearValue:0,stencilLoadOp:'clear',stencilStoreOp:'store'}:{})}});pass.end();
      }});
      graph.addPass({id:'shadow',type:'render',dependencies:[],inputs:[],outputs:[],execute(ctx){for(let i=0;i<4;i++){
        const pass=ctx.encoder.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:shadow.viewForCascade(i),depthClearValue:occluded?1:0,depthLoadOp:'clear',depthStoreOp:'store'}});pass.end();
      }}});
      builder.addCSMApplyPass({id:'csm',effect,shadowMapArray:shadow,sceneDepthPassId:'scene',shadowPassId:'shadow',outputFormat:'r32float',updateUniforms:()=>({
        invViewProj:inverse,lightVP:lights,cascadeSplits:[25,50,75,100],near:1,far:101,depthBias:0,normalBias:0,pcfRadius:0,numCascades:4})});
      graph.addPass({id:'capture',type:'postprocess',dependencies:['csm'],inputs:[{name:'post-csm-visibility',type:'texture',usage:'read'}],outputs:[],execute(ctx){
        ctx.encoder.copyTextureToTexture({texture:ctx.getTexture('post-csm-visibility')},{texture:output.texture},[2,2]);
      }});
      await builder.build().execute(device.queue);const values=Array.from(new Float32Array(await uploader.readbackTexture(output,0,0,2,2)));
      assert(values.every(value=>value===(occluded?0:1)),'FrameGraph CSM '+format+' '+occluded);report.cases.push({name:'framegraph-csm-'+format+'-'+occluded,values});
    }
  }finally{effect.destroy();shadow.destroy();textures.release(output);}
}
