const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Verify the actual Globe owner across native compilation completion, failure and removal. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-async-pipelines.html'});
    const start=Date.now();while(!await evaluate('window.asyncGlobeReady')){
      assert(Date.now()-start<30000,'Async Globe page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const result=await evaluate('window.probeAsyncGlobe()');assert.equal(result.scenarios.length,8);assert.equal(result.scenarios[0].adapter.fallback,false);
    const completed=result.scenarios[0].completed;
    // Test all five main stages, the CSM caster and the point pipeline by descriptor. Effects may add their own entries.
    assert.deepEqual(completed.requiredCached,[true,true,true,true,true,true,true]);
    assert.deepEqual(completed.pointVertexStrides,[64]);assert(completed.cacheSize>=completed.requiredCached.length);
    assert.equal(completed.queue,0);assert.equal(completed.terrainUnallocated,true);
    for(const failure of result.scenarios.slice(1,6)){
      assert.deepEqual(failure.error,{code:'GPU_SHADER_COMPILE',causeName:'GPUPipelineError',attempts:4});
    }
    for(const scenario of result.scenarios){assert.deepEqual(scenario.before.vertexStrides,[{kind:'surface',strides:[32]},{kind:'sky',strides:[]},{kind:'atmosphere',strides:[32]},{kind:'lighting',strides:[]},{kind:'display',strides:[]}]);
      assert.equal(scenario.after.bytes,0);assert.equal(scenario.after.destroyCalls,1);assert.equal(scenario.after.refsCleared,true);assert.equal(scenario.after.syncCalls,0);}
    assert.equal(result.canvases,0);assert.deepEqual(result.gpuErrors,[]);
    // DeviceRecovery reports each injected native error via the observed Globe error event.
    assert.deepEqual(cdp.errors,[],'Unexpected errors outside the controlled compilation failures');
    const directory=path.resolve(__dirname,'../../artifacts/s1-globe-async-pipelines.local');await fs.mkdir(directory,{recursive:true});
    const version=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:version.Browser,...result,expectedConsoleErrors:cdp.errors},null,2));
    console.log('PASS: real Globe ready ordering, all five native pipeline failures, removal before/after completion and zero resource resurrection');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
