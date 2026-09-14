const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Check native allocations, tracker accounting, production frames and partial-boot cleanup. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json();
  const cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:640,height:480,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-managed-resources.html'});
    const start=Date.now();while(!await evaluate('window.managedResourcesReady')){
      assert(Date.now()-start<30000,'Managed-resource page did not initialize');await new Promise(r=>setTimeout(r,100));
    }
    const result=await evaluate('window.probeManagedResources()');
    assert.equal(result.normal.adapter.isFallbackAdapter,false);
    const frames=result.normal.frames,ids=frames[0].handles.map(handle=>handle.id);
    assert.equal(frames.length,5);assert.equal(ids.length,6);assert.equal(new Set(ids).size,6);assert.equal(result.normal.terrainUnused,true);
    for(const frame of frames){
      assert.deepEqual(frame.handles.map(handle=>handle.id),ids,'Resize reallocated a persistent resource');
      for(const handle of frame.handles){
        assert.equal(handle.tracked.id,handle.id);assert.equal(handle.tracked.size,handle.bytes);
        assert.equal(handle.tracked.label,handle.allocation.label);assert.equal(handle.allocation.destroyCalls,0);
      }
      assert(frame.accounting.bytes>=frame.handles.reduce((sum,handle)=>sum+handle.bytes,0)+frame.width*frame.height*4);
    }
    assert(frames[4].frame>=frames[0].frame+32);
    assert.deepEqual(frames[4].accounting,frames[0].accounting,'Round-trip Resize leaked managed memory');
    const empty={bytes:0,entries:0,buffers:0,textures:0};
    assert.deepEqual(result.normal.after,empty);assert.equal(result.normal.refsCleared,true);
    assert.deepEqual(result.normal.destroyCalls,Array(6).fill(1));
    assert.equal(result.failures.length,3);
    for(const failed of result.failures){
      const expected='Injected managed-resource failure: '+failed.injected.label;
      if(failed.injected.kind==='texture'){
        assert.deepEqual(failed.failure,{message:'Managed texture or view creation failed.',code:'GPU_TEXTURE_CREATE',cause:expected});
      }else assert.deepEqual(failed.failure,{message:expected,code:null,cause:null});
      assert.deepEqual(failed.after,empty);assert.equal(failed.refsCleared,true);assert(failed.allocations.length>=5);
      assert(failed.allocations.every(record=>record.destroyCalls===1),'Partial boot left live or double-destroyed allocations');
    }
    assert.equal(result.canvases,0);assert.deepEqual(result.gpuErrors,[]);
    assert(cdp.errors.every(error=>/Injected managed-resource failure:|GeoForgeError: Managed texture or view creation failed\./.test(JSON.stringify(error))));
    const directory=path.resolve(__dirname,'../../artifacts/s1-managed-resources.local');await fs.mkdir(directory,{recursive:true});
    const browser=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,result,expectedConsoleErrors:cdp.errors},null,2));
    console.log('PASS: six managed persistent resources, unused terrain unallocated, five rendered sizes, three partial boot failures and idempotent teardown');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
