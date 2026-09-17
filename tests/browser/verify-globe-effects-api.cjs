const assert=require('node:assert/strict');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json();
  const cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:640,height:360,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-effects-api.html'});
    const started=Date.now();while(!await evaluate('window.effectsApiReady')){assert(Date.now()-started<30000,'Effects API fixture not ready');await new Promise(resolve=>setTimeout(resolve,50));}
    const result=await evaluate('window.runEffectsApi()');
    assert(result.demoDraws>result.baseDraws);assert(result.restoredDraws<result.demoDraws);assert(result.snapshotFrozen);
    assert.equal(result.cloudStatus,'ready');assert.equal(result.cloudDraws,2);assert.equal(result.cloudPasses,2);assert(result.cloudBytes>2000000);
    assert.equal(result.csmDraws,2);assert.equal(result.csmPasses,2);
    assert.equal(result.demoVertexCount,17*17+4*6*4);assert.equal(result.demoIndexCount,16*16*6+4*6*6);
    assert.deepEqual(cdp.errors,[]);console.log('PASS: public effects API and demo scene');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
