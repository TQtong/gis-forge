const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
/** Verify visible solar radiance, projection, UTC motion, Earth occlusion and owner teardown. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1024,height:720,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-solar-disc.html'});
    const start=Date.now();while(!await evaluate('window.globeSolarDiscReady')){
      assert(Date.now()-start<30000,'Solar fixture did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const result=await evaluate('window.probeGlobeSolarDisc()');assert.equal(result.adapter.fallback,false);
    assert.equal(result.cases.length,7);assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(result.apiErrors,[]);
    const directory=path.resolve('artifacts/s2-solar-disc.local');await fs.mkdir(directory,{recursive:true});
    const shot=await cdp.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(directory,'solar-disc.png'),Buffer.from(shot.data,'base64'));
    const finish=await evaluate('window.finishGlobeSolarDisc()');assert.equal(finish.afterBytes,0);
    assert.deepEqual(finish.gpuErrors,[]);assert.deepEqual(finish.apiErrors,[]);assert.deepEqual(cdp.errors,[]);
    const browser=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result,...finish},null,2));
    console.log('PASS: 7 native solar scenarios, linear HDR, observer projection, UTC, sky switch, resize, Earth occlusion and zero-resource teardown');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
