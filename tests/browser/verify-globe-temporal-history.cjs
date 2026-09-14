const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011/artifacts/device-recovery-native.local/site';
/** Exercise native history shaders through the production Globe graph and lifecycle. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.bringToFront');await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-temporal-history.html'});
    const start=Date.now();while(!await evaluate('window.globeTemporalHistoryReady')){
      assert(Date.now()-start<30000,'Temporal history fixture did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(r=>setTimeout(r,100));}
    const result=await evaluate('window.probeGlobeTemporalHistory()');
    assert.equal(result.adapter.fallback,false);assert.equal(result.cases.length,11);assert.equal(result.afterBytes,0);
    assert.equal(result.pendingRAFs,0);assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-globe-temporal-history.local');await fs.mkdir(directory,{recursive:true});
    const browser=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result},null,2));
    console.log('PASS: independent native histories, previous-bank sampling, whole-frame discard, queue failures, resize, retirement and device rebuild');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
