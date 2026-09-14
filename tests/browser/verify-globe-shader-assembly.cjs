const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Verify native production shader registration, Hook pixels and template-aware cached warmup. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-shader-assembly.html'});
    const start=Date.now();while(!await evaluate('window.shaderAssemblyReady')){
      assert(Date.now()-start<30000,'Shader page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const pixels=await evaluate('window.probeGlobeModules()');
    const cache=await evaluate('window.probeTemplatePipelineCache()'),teardown=await evaluate('window.finishShaderProbe()');
    assert.deepEqual(pixels.samples.map(sample=>sample.pixel),[[255,255,255,255],[255,255,255,255],[255,255,255,255],[255,255,255,255],
      [51,102,153,255],[0,255,0,255],[51,102,153,255],[255,255,255,255]]);
    assert.deepEqual(pixels.samples.map(sample=>sample.depth),[.5,.75,.25,.5,.5,.5,.5,.5]);
    assert.equal(cache.cached.cacheSize,2);assert.equal(cache.cached.cacheHits,1);assert.equal(cache.restored.cacheSize,2);
    assert.deepEqual(teardown,{gpuErrors:[],after:0});assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-globe-shaders.local');await fs.mkdir(directory,{recursive:true});
    const version=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:version.Browser,pixels,cache,teardown},null,2));
    console.log('PASS: eight native module/Hook pixel cases, template-aware pipeline cache and persisted warmup');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
