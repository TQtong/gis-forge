const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
/**
 * Verify clock API isolation and history against a native production Globe.
 * @returns {Promise<void>} Saves actual timing inputs, GPU outcomes and teardown evidence.
 * @example node --experimental-websocket tests/browser/verify-globe-clock.cjs
 */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-clock.html'});
    const start=Date.now();while(!await evaluate('window.globeClockReady')){
      assert(Date.now()-start<30000,'Clock fixture did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const result=await evaluate('window.probeGlobeClock()');
    assert.equal(result.adapter.fallback,false);assert.equal(result.cases.length,8);assert.equal(result.afterBytes,0);
    assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);assert.equal(result.apiErrors.length,1);
    const directory=path.resolve(__dirname,'../../artifacts/s1-globe-clock.local');await fs.mkdir(directory,{recursive:true});
    const browser=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result},null,2));
    console.log('PASS: native Globe clock, Date isolation, history, RAF rate, overflow, celestial HDR lighting/parallax and teardown');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
