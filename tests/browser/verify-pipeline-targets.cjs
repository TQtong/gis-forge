const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Run numeric MRT/HDR checks on a real adapter and archive their unmodified readback results. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/pipeline-targets.html'});
    const start=Date.now();while(!await evaluate('window.pipelineTargetsReady')){
      assert(Date.now()-start<30000,'Pipeline targets page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const result=await evaluate('window.probePipelineTargets()'),after=await evaluate('window.pipelineTargetsAfter');
    assert.equal(result.adapter.fallback,false);assert.equal(result.cases.length,9);assert.equal(result.restoredStats.cacheSize,6);
    assert.deepEqual(result.cases.map(value=>value.name),['mrt','independent-blend-mask','hdr-sampled-without-depth','null-attachment-location',
      'depth-only','synchronous-mrt','legacy-single-target','restored-mrt','native-limit-error']);
    assert.equal(result.cases[0].pixels.hdr.first[0],4);assert.equal(result.cases[0].pixels.velocity.first[1],-.25);
    assert.deepEqual(after,{bytes:0,gpuErrors:[]});assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-pipeline-targets.local');await fs.mkdir(directory,{recursive:true});
    const browser=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result,after},null,2));
    console.log('PASS: native MRT/HDR, signed buffers, independent blend/masks, absent depth, sparse locations, depth-only, warmup and limit errors');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
