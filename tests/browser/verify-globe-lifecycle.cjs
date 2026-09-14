const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Verify cancellation and failure with real allocated devices; only promise delivery/failure is injected. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json();
  const cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-lifecycle.html'});
    const start=Date.now();while(!await evaluate('window.lifecycleReady')){
      assert(Date.now()-start<30000,'Lifecycle page did not initialize');await new Promise(r=>setTimeout(r,100));
    }
    const result=await evaluate('window.probeLifecycle()');
    assert.equal(result.adapterCancelled,'MAP_DESTROYED');assert.equal(result.deviceCancelled,'MAP_DESTROYED');
    assert.equal(result.devicesAfterAdapterCancel,0);assert.equal(result.cancelledDeviceLoss,'destroyed');
    assert.equal(result.failedBoot,'Injected lifecycle configuration failure');
    assert.equal(result.normalLoss,'destroyed');assert.equal(result.lossEvents,0);assert.equal(result.canvases,0);
    assert.deepEqual(result.devices,[{destroyCalls:1},{destroyCalls:1},{destroyCalls:1}]);assert.deepEqual(result.gpuErrors,[]);
    // Expected boot-error reporting stays visible in the evidence; reject every unrelated error.
    assert(cdp.errors.every(error=>JSON.stringify(error).includes('Injected lifecycle configuration failure')));
    const directory=path.resolve(__dirname,'../../artifacts/planar-depth.local');await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,'lifecycle.json'),JSON.stringify({result,expectedConsoleErrors:cdp.errors},null,2));
    console.log('PASS: adapter/device cancellation, partial boot failure and owned-device teardown');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
