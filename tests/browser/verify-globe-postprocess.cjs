const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.bringToFront');await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-postprocess.html'});
    const start=Date.now();while(!await evaluate('window.globePostprocessReady')){
      assert(Date.now()-start<30000,'Frame graph page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const result=await evaluate('window.probeGlobePostprocess()');
    assert.equal(result.adapter.fallback,false);assert.equal(result.cases.length,16);assert.equal(result.afterBytes,0);
    assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-globe-postprocess.local');await fs.mkdir(directory,{recursive:true});
    const browser=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result},null,2));
    console.log('PASS: production EP5 shared frames, native attachment sampling, update isolation, HDR ordering, async setup, intermediate textures, error isolation, resize, cancellation and resource scopes');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
