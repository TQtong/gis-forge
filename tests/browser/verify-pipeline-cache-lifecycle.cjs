const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Verify real render/compute compilation, cache generations, retry and resulting native pixels. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/pipeline-cache-lifecycle.html'});
    const start=Date.now();while(!await evaluate('window.pipelineLifecycleReady')){
      assert(Date.now()-start<30000,'Pipeline lifecycle page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const result=await evaluate('window.probeNativePipelineLifecycle()');
    assert.equal(result.cases.length,2);assert.equal(result.adapter.fallback,false);assert.deepEqual(result.gpuErrors,[]);assert.equal(result.after,0);
    for(const item of result.cases){assert.equal(item.nativeCompilations,5);assert.equal(item.deduplicated.cacheMisses,1);assert.equal(item.deduplicated.cacheHits,2);
      assert.equal(item.cancelCode,'GPU_RESOURCE_DESTROYED');assert.equal(item.failure.code,'GPU_SHADER_COMPILE');
      for(const sample of [item.firstPixels,item.currentPixels,item.retryPixels]){assert.equal(sample.pixelCount,16);assert.deepEqual(sample.pixel,[51,102,153,255]);}}
    assert.deepEqual(cdp.errors,[]);const directory=path.resolve(__dirname,'../../artifacts/s1-pipeline-cache-lifecycle.local');await fs.mkdir(directory,{recursive:true});
    const version=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:version.Browser,...result},null,2));
    console.log('PASS: native render/compute deduplication, cancelled generations, actual GPUPipelineError retry, six pixel readbacks and zero leaked resources');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
