const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Verify production sky/shell assembly with complete native RGBA/depth readbacks and teardown. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-environment-shaders.html'});
    const start=Date.now();while(!await evaluate('window.environmentShadersReady')){
      assert(Date.now()-start<30000,'Environment shader page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const pixels=await evaluate('window.probeEnvironmentModules()'),teardown=await evaluate('window.finishEnvironmentProbe()');
    assert.equal(pixels.samples.length,14);assert(pixels.samples.every(sample=>sample.pixelCount===16&&sample.pixels.length===64));
    assert.deepEqual(pixels.samples.map(sample=>sample.depth),[0,.75,0,.75,0,.75,0,0,.75,0,.75,0,.75,0]);
    assert.deepEqual(teardown,{gpuErrors:[],after:0});assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-environment-shaders.local');await fs.mkdir(directory,{recursive:true});
    const version=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:version.Browser,pixels,teardown},null,2));
    console.log('PASS: 14 native sky/atmosphere pixel cases, registered styles/Hooks, unchanged scene depth and zero resources after teardown');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
