const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Run native cache failure, replacement, retirement and actual-owner cancellation assertions. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:640,height:480,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-cache-resources.html'});
    const start=Date.now();while(!await evaluate('window.cacheResourcesReady')){
      assert(Date.now()-start<30000,'Cache page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));
    }
    const result=await evaluate('window.probeCacheResources()');
    assert.equal(result.failures.length,4);assert.equal(result.meshEviction.createdMeshes,301);
    assert.deepEqual(result.cancelled.after,{bytes:0,count:0});assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-cache-resources.local');await fs.mkdir(directory,{recursive:true});
    const version=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:version.Browser,result},null,2));
    console.log('PASS: native cache accounting, four failure rollbacks, same-key replacement, 301-mesh eviction and owner cancellation');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
