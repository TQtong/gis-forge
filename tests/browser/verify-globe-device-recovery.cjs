const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
/**
 * Verify device generation rebuilding against a native production Globe.
 * @returns {Promise<void>} Saves actual recovery cases, GPU outcomes and teardown evidence.
 * @example node --experimental-websocket tests/browser/verify-globe-device-recovery.cjs
 */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-device-recovery.html'});await cdp.send('Page.bringToFront');
    const start=Date.now();while(!await evaluate('window.globeRecoveryReady')){
      assert(Date.now()-start<30000,'Device recovery fixture did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    // Observe one live run rather than putting every native device build behind one 45 s CDP call.
    await evaluate(`window.recoveryJob={state:'running'};
      void window.probeGlobeDeviceRecovery().then(result=>{window.recoveryJob={state:'complete',result};},
        error=>{window.recoveryJob={state:'error',error:error.stack};});true`);
    const deadline=Date.now()+120000;let job,previous='';
    for(;;){
      job=await evaluate('window.recoveryJob');
      if(job.state==='error')throw new Error(job.error);
      if(job.state==='complete')break;
      const diagnostic=await evaluate('window.recoveryDiagnostics()');
      const progress=JSON.stringify({completed:diagnostic.completed,devices:diagnostic.devices});
      if(progress!==previous){console.log('recovery progress',progress);previous=progress;}
      assert(Date.now()<deadline,'Native recovery run stalled: '+JSON.stringify(diagnostic));
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    const result=job.result;
    assert.equal(result.adapter.fallback,false);assert.equal(result.cases.length,9);assert.equal(result.afterBytes,0);
    assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);assert.equal(result.pendingRAFs,0);assert(result.oldBytes.every(bytes=>bytes===0));
    const directory=path.resolve(__dirname,'../../artifacts/s1-globe-device-recovery.local');await fs.mkdir(directory,{recursive:true});
    const browser=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result},null,2));
    console.log('PASS: native Globe device replacement, state/HDR/history, retry, late callbacks and teardown');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
