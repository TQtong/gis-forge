import { createShadowMapArray, createCSMApplyEffect, computeCSMCascades } from '/src/packages/gpu/src/l2/index.ts';
import { mat4d } from '/src/packages/core/src/math/index.ts';

/**
 * Render known caster planes through the production CSM array and receiver effects.
 * @param globe Ready Globe providing the actual test device and managed L1 services.
 * @returns Measured visibility, validation codes and resource accounting.
 * @example await probeShadowDepth(globe);
 */
export async function probeShadowDepth(globe) {
  const {device,resources}=globe._gpuRefs, before=resources.memoryTracker.totalBytes;
  const buffers=[],textures=[];
  const buffer=(size,usage)=>{const value=resources.bufferPool.acquire(size,usage);buffers.push(value);return value;};
  const texture=desc=>{const value=resources.textureManager.create(desc);textures.push(value);return value;};
  const shadow=createShadowMapArray(device,{resolution:64,numCascades:4},resources.textureManager);
  const effect=createCSMApplyEffect(device,{bufferPool:resources.bufferPool});
  try {
    const projection=mat4d.create(),inverse=mat4d.create();
    mat4d.perspectiveReversedZ(projection,Math.PI/2,1,1,200);mat4d.invert(inverse,projection);
    const cascades=computeCSMCascades({numCascades:4,near:1,far:200,shadowDistance:100,lambda:0,depthPadding:100},inverse,[0,0,1]);
    const matrices=new Float32Array(cascades.lightViewProj);
    const orthoInverse=mat4d.create();orthoInverse[0]=100;orthoInverse[5]=100;orthoInverse[10]=199;orthoInverse[14]=-200;
    const orthoCascades=computeCSMCascades({numCascades:4,near:1,far:200,shadowDistance:100,lambda:0,depthPadding:100,orthographic:true},orthoInverse,[0,0,1]);
    const orthoMatrices=new Float32Array(orthoCascades.lightViewProj);
    const largeProjection=mat4d.create(),largeInverse=mat4d.create();
    mat4d.perspectiveReversedZ(largeProjection,Math.PI/2,1,1e5,200e5);mat4d.invert(largeInverse,largeProjection);
    const largeCascades=computeCSMCascades({numCascades:4,near:1e5,far:200e5,shadowDistance:100e5,lambda:0,depthPadding:100e5},largeInverse,[0,0,1]);
    const largeMatrices=new Float32Array(largeCascades.lightViewProj);
    const casterShader=device.createShaderModule({code:`
      struct Caster { vp:mat4x4f, heights:vec4f }
      @group(0) @binding(0) var<uniform> u:Caster;
      @vertex fn vs(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->@builtin(position) vec4f {
        var xy=array<vec2f,3>(vec2f(-1000,-1000),vec2f(3000,-1000),vec2f(-1000,3000));
        return u.vp*vec4f(xy[vertex]*u.heights.y,u.heights.x,1);
      }
    `});
    const casterPipeline=device.createRenderPipeline({layout:'auto',vertex:{module:casterShader,entryPoint:'vs'},
      depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'greater'}});
    const casterUniforms=Array.from({length:4},()=>buffer(80,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST));
    const casterGroups=casterUniforms.map(handle=>device.createBindGroup({layout:casterPipeline.getBindGroupLayout(0),
      entries:[{binding:0,resource:{buffer:handle.buffer}}]}));
    const casterData=new Float32Array(20);
    let cascadeIndex=0,onlyLayer=-1;
    const caster={id:'known-planes',encodeShadow(pass,matrix){
      const index=cascadeIndex++;casterData.set(matrix);
      if(onlyLayer>=0 && index!==onlyLayer)return;
      device.queue.writeBuffer(casterUniforms[index].buffer,0,casterData);
      pass.setPipeline(casterPipeline);pass.setBindGroup(0,casterGroups[index]);pass.draw(3);
    }};
    const scene=texture({size:[64,64],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    const output=texture({size:[64,64],format:'r32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
    const sceneUniform=buffer(16,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
    const sceneShader=device.createShaderModule({code:`
      @group(0) @binding(0) var<uniform> depth:vec4f;
      @vertex fn vs(@builtin(vertex_index) vertex:u32)->@builtin(position) vec4f {
        var xy=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
        return vec4f(xy[vertex],depth.x,1);
      }
    `});
    const scenePipeline=device.createRenderPipeline({layout:'auto',vertex:{module:sceneShader,entryPoint:'vs'},
      depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'greater'}});
    const sceneGroup=device.createBindGroup({layout:scenePipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:sceneUniform.buffer}}]});
    const cases=[
      {name:'empty',distance:20,empty:true},
      ...[20,45,70,95].map((distance,i)=>({name:'occluded-'+i,distance,casterDistance:distance-5,expected:0})),
      ...[5,30,55,80].map((distance,i)=>({name:'front-'+i,distance,casterDistance:distance+5})),
      ...[20,45,70,95].flatMap((distance,i)=>[
        {name:'selected-layer-'+i,distance,casterDistance:distance-5,onlyLayer:i,expected:0},
        {name:'unselected-layer-'+i,distance,casterDistance:distance-5,onlyLayer:(i+1)%4},
      ]),
      {name:'caster-outside-camera-slice',distance:95,casterDistance:10,expected:0},
      {name:'self-with-depth-bias',distance:10.001,casterDistance:10,depthBias:0.001},
      {name:'self-with-normal-bias',distance:10.001,casterDistance:10,normalBias:0.01},
      {name:'outside-shadow-distance',distance:150,casterDistance:10},
      {name:'orthographic-selected-layer',distance:70,casterDistance:60,orthographic:true,onlyLayer:2,expected:0},
      {name:'orthographic-unselected-layer',distance:70,casterDistance:60,orthographic:true,onlyLayer:0},
      {name:'large-cascade',distance:70,casterDistance:60,scale:1e5,onlyLayer:2,expected:0},
      {name:'sky',distance:200,sky:true},
    ];
    const results=[];
    for(const entry of cases) {
      const scale=entry.scale??1;
      casterData[16]=-(entry.casterDistance??10)*scale;casterData[17]=scale;onlyLayer=entry.onlyLayer??-1;
      const value=entry.orthographic?(200-entry.distance)/199:(1/entry.distance-1/200)/(1-1/200);
      const activeMatrices=entry.scale?largeMatrices:entry.orthographic?orthoMatrices:matrices;
      device.queue.writeBuffer(sceneUniform.buffer,0,new Float32Array([value,0,0,0]));
      effect.updateUniforms({invViewProj:new Float32Array(entry.scale?largeInverse:entry.orthographic?orthoInverse:inverse),lightVP:activeMatrices,
        cascadeSplits:Array.from(entry.scale?largeCascades.splits:cascades.splits),near:scale,far:200*scale,
        depthBias:entry.depthBias??0,normalBias:entry.normalBias??0,pcfRadius:1,numCascades:4,orthographic:entry.orthographic});
      const encoder=device.createCommandEncoder();cascadeIndex=0;
      shadow.encodeCascades(encoder,{cascadeVPs:activeMatrices,casters:entry.empty?[]:[caster],camera:globe._lastCamState});
      const pass=encoder.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:scene.view,depthClearValue:0,depthLoadOp:'clear',depthStoreOp:'store'}});
      if(!entry.sky){pass.setPipeline(scenePipeline);pass.setBindGroup(0,sceneGroup);pass.draw(3);}pass.end();
      effect.execute(encoder,{depthView:scene.view,shadowMapArrayView:shadow.view(),outputView:output.view,outputFormat:'r32float'});
      device.queue.submit([encoder.finish()]);
      const visibility=new Float32Array(await resources.uploader.readbackTexture(output,32,32,1,1))[0];
      results.push({...entry,visibility});
    }
    const invalid=[];
    for(const options of [{resolution:63,numCascades:4},{resolution:64,numCascades:1.5},{resolution:64,numCascades:4,format:'depth24plus'}]) {
      try {createShadowMapArray(device,options,resources.textureManager);invalid.push('unexpected-success');}
      catch(error){invalid.push(error.code);}
    }
    const invalidUniforms=[];
    const validUniforms={invViewProj:new Float32Array(inverse),lightVP:matrices,cascadeSplits:Array.from(cascades.splits),
      near:1,far:200,depthBias:0,normalBias:0,pcfRadius:1,numCascades:4};
    for(const patch of [{invViewProj:new Float32Array(16)},{lightVP:new Float32Array(64)},
      {depthBias:-0.1},{normalBias:Infinity},{numCascades:0},{near:1e10,far:1e10+1},
      {cascadeSplits:[10,9,50,100]}]) {
      try {effect.updateUniforms({...validUniforms,...patch});invalidUniforms.push('unexpected-success');}
      catch(error){invalidUniforms.push(error.code);}
    }
    effect.destroy();effect.destroy();shadow.destroy();shadow.destroy();
    let stale;
    try {shadow.view();}catch(error){stale=error.code;}
    return {results,splits:Array.from(cascades.splits),invalid,invalidUniforms,stale,
      // Other fixture-owned attachments and uniforms are released in finally below.
      resourceDelta:resources.memoryTracker.totalBytes-before};
  } finally {
    effect.destroy();shadow.destroy();
    for(const handle of buffers)resources.bufferPool.destroy(handle);
    for(const handle of textures)resources.textureManager.release(handle);
    window.shadowResourceDelta=resources.memoryTracker.totalBytes-before;
  }
}
