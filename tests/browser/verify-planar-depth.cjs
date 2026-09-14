// Requires Vite and the owned Edge CDP browser. No extra npm/browser package is needed.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';
const output=path.resolve(__dirname,'../../artifacts/planar-depth.local');
const phase=process.env.TEST_PHASE||'all';

/** Instrument the actual app's native GPU objects before any renderer is initialized. */
const instrumentation=`
window.depthAudit={devices:[],textures:[],pipelines:[],errors:[],pending:0,draws:0};
const audit=window.depthAudit, owner=new WeakMap(), views=new WeakMap();
const request=GPUAdapter.prototype.requestDevice;
GPUAdapter.prototype.requestDevice=async function(...args){
  const label=document.querySelector('canvas')?.getAttribute('aria-label');
  audit.pending++;
  try {
    const device=await request.apply(this,args),entry={id:audit.devices.length,label,destroyed:false};
    audit.devices.push(entry);owner.set(device,entry);
    device.addEventListener('uncapturederror',event=>audit.errors.push(event.error.message));
    return device;
  }finally{audit.pending--;}
};
const destroyDevice=GPUDevice.prototype.destroy;
GPUDevice.prototype.destroy=function(){const entry=owner.get(this);if(entry)entry.destroyed=true;return destroyDevice.call(this);};
const create=GPUDevice.prototype.createTexture,textureRecords=new WeakMap();
GPUDevice.prototype.createTexture=function(desc){
  const texture=create.call(this,desc);
  if(desc.format.startsWith('depth')){
    const record={format:desc.format,width:texture.width,height:texture.height,device:owner.get(this)?.id,destroyed:false,frames:0,clear:null};
    audit.textures.push(record);textureRecords.set(texture,record);
  }
  return texture;
};
const view=GPUTexture.prototype.createView;
GPUTexture.prototype.createView=function(...args){const result=view.apply(this,args),record=textureRecords.get(this);if(record)views.set(result,record);return result;};
const destroyTexture=GPUTexture.prototype.destroy;
GPUTexture.prototype.destroy=function(){const entry=textureRecords.get(this);if(entry)entry.destroyed=true;return destroyTexture.call(this);};
const begin=GPUCommandEncoder.prototype.beginRenderPass;
GPUCommandEncoder.prototype.beginRenderPass=function(desc){
  const record=views.get(desc.depthStencilAttachment?.view);
  if(record){record.frames++;record.clear=desc.depthStencilAttachment.depthClearValue;}
  return begin.call(this,desc);
};
for(const method of ['createRenderPipeline','createRenderPipelineAsync']){
  const original=GPUDevice.prototype[method];
  GPUDevice.prototype[method]=function(desc){if(desc.depthStencil)audit.pipelines.push({...desc.depthStencil});return original.call(this,desc);};
}
const draw=GPURenderPassEncoder.prototype.drawIndexed;
GPURenderPassEncoder.prototype.drawIndexed=function(...args){audit.draws++;return draw.apply(this,args);};
`;

/**
 * Verify real planar terrain plus the React StrictMode application's 50 requested transitions.
 * @returns Persistent screenshots and runtime evidence, or an assertion failure.
 * @example node --experimental-websocket tests/browser/verify-planar-depth.cjs
 */
async function main(){
  await fs.mkdir(output,{recursive:true});
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json();
  const cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{
    const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor=async expression=>{
    const start=Date.now();
    while(!await evaluate(expression)){
      assert(Date.now()-start<60000,'Condition timed out: '+expression);
      assert.deepEqual(cdp.errors,[]);
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  };
  const screenshot=async name=>{
    const value=await cdp.send('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(path.join(output,name+'.png'),Buffer.from(value.data,'base64'));
  };
  const report={phase,terrain:[],switches:[]};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:instrumentation});
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
    if(phase!=='app'){
    await cdp.send('Page.navigate',{url:base+'/tests/browser/terrain25d.html'});
    await waitFor('window.mapReady && depthAudit.draws>10');
    await waitFor('map._terrainSource()?.sampleElevation(115.96,40.46)>0');
    await evaluate('window.planarFrames=0;map.on("postrender",()=>window.planarFrames++)');
    for(const [name,pitch,bearing,zoom] of [['terrain65',65,0,13],['terrain85',85,180,13],['terrain-low',0,270,15]]){
      await evaluate(`map.jumpTo({center:[115.96,40.46],zoom:${zoom}});map.setPitch(${pitch});map.setBearing(${bearing});window.planarFrames=0;`);
      await evaluate('window.planarCapture=window.beginPlanarVisualCapture(map)');
      await waitFor('window.planarCapture.status==="ready"');
      const state=await evaluate(`(async()=>{
        const {createBufferPool,createTextureManager,createGPUMemoryTracker,createGPUUploader}=await import('/src/packages/gpu/src/l1/index.ts');
        const tracker=createGPUMemoryTracker(),pool=createBufferPool(map._device,tracker),textures=createTextureManager(map._device,tracker);
        const uploader=createGPUUploader(map._device,pool,textures);
        try{return {depth:new Float32Array(await uploader.readbackTexture(map._depthTexture,640,360,1,1))[0],format:map._depthTexture.format,
          near:map._cameraState.near,far:map._cameraState.far,altitude:map._cameraState.altitude,targetElevation:map._cameraState.targetElevation,
          terrain:map._layerInstances.get('terrain').getData(),imagery:map._layerInstances.get('imagery').getData(),capture:window.planarCapture,errors:depthAudit.errors};}
        finally{pool.destroyAll();textures.destroyAll();}
      })()`);
      assert.equal(state.format,'depth32float');assert(state.depth>0&&state.depth<=1,'terrain writes actual reversed depth');
      assert.deepEqual(state.errors,[]);assert(state.terrain.surfaceOnly);assert(state.imagery.visibleCount>0);
      assert.equal(state.terrain.loadingCount,0);assert.equal(state.imagery.loadingCount,0);assert.equal(state.capture.captureFrame,64);
      report.terrain.push({name,...state});await screenshot(name);console.log(name+': depth '+state.depth);
    }
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:960,height:600,deviceScaleFactor:1,mobile:false});
    await evaluate('map._startFrameLoop();map.resize()');
    await waitFor('map._depthTexture.width===960 && map._depthTexture.height===600');
    report.resize=await evaluate('({width:map._depthTexture.width,height:map._depthTexture.height,format:map._depthTexture.format})');
    await evaluate('map.remove()');
    report.terrainTeardown=await evaluate('({canvases:document.querySelectorAll("canvas").length,audit:depthAudit})');
    assert.equal(report.terrainTeardown.canvases,0);
    assert(report.terrainTeardown.audit.textures.every(x=>x.destroyed));
    assert.deepEqual(report.terrainTeardown.audit.errors,[]);
    }

    // Use the actual React application and its real mode buttons, not a replacement lifecycle.
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:base+'/'});
    await waitFor('document.querySelectorAll("[aria-label=视图模式] button").length===3');
    const switchTo=async label=>{
      const canvasLabel={'2D':'GIS-Forge 二维地图','2.5D':'GIS-Forge 2.5D 地图',Globe:'GIS-Forge 3D Globe'}[label];
      await evaluate(`window.expectedCanvasLabel='${canvasLabel}';Array.from(document.querySelectorAll('[aria-label=视图模式] button')).find(b=>b.textContent==='${label}').click()`);
      await waitFor(`document.querySelector('[aria-label=视图模式] button[aria-pressed=true]')?.textContent==='${label}'`);
    };
    const stable='document.querySelector("canvas")?.getAttribute("aria-label")===window.expectedCanvasLabel && depthAudit.textures.filter(t=>!t.destroyed).length===1 && depthAudit.textures.filter(t=>!t.destroyed)[0].frames>5';
    await switchTo('Globe');await waitFor(stable);
    for(let i=0;i<50;i++){
      const label=['2D','2.5D','Globe'][i%3],fast=i%10===0;
      await switchTo(label);
      if(!fast)await waitFor(stable);
      const state=await evaluate('({pending:depthAudit.pending,canvases:document.querySelectorAll("canvas").length,textures:depthAudit.textures.filter(t=>!t.destroyed),errors:depthAudit.errors})');
      assert.deepEqual(state.errors,[]);assert.equal(state.canvases,1);
      if(!fast){assert(state.textures.length===1);assert.equal(state.textures[0].format,'depth32float');assert.equal(state.textures[0].clear,0);}
      report.switches.push({index:i+1,mode:label,fast,...state});
      if((i+1)%10===0)console.log('App mode transitions: '+(i+1)+'/50');
    }
    await waitFor(stable);
    await new Promise(resolve=>setTimeout(resolve,3000)); // Let the existing 2.5s application loading overlay complete.
    await screenshot('app-after-50');
    report.app=await evaluate('({audit:depthAudit,canvases:document.querySelectorAll("canvas").length,active:document.querySelector("[aria-label=视图模式] button[aria-pressed=true]")?.textContent})');
    assert.equal(report.app.audit.devices.filter(x=>!x.destroyed).length,1,'only the current app device survives');
    assert(report.app.audit.textures.every(x=>x.format==='depth32float'));
    assert(report.app.audit.pipelines.every(x=>x.format==='depth32float'));
    assert.deepEqual(report.app.audit.errors,[]);assert.deepEqual(cdp.errors,[]);
    report.browser=(await(await fetch(endpoint+'/json/version')).json()).Browser;
    await fs.writeFile(path.join(output,phase+'-results.json'),JSON.stringify(report,null,2));
    console.log('PASS: '+output);
  }catch(error){
    const diagnostics=await evaluate('({frames:window.planarFrames,capture:window.planarCapture,terrain:window.map?._layerInstances?.get("terrain")?.getData(),imagery:window.map?._layerInstances?.get("imagery")?.getData(),audit:window.depthAudit})').catch(()=>null);
    await fs.writeFile(path.join(output,phase+'-failure.json'),JSON.stringify({message:error.message,report,diagnostics,errors:cdp.errors},null,2));
    throw error;
  }finally{
    // Preserve partial diagnostics on a real failure before closing this owned page.
    if(!report.app)await fs.writeFile(path.join(output,'partial.json'),JSON.stringify({report,errors:cdp.errors},null,2));
    cdp.close();await fetch(endpoint+'/json/close/'+target.id);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
