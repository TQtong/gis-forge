const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
/** Inspect the actual star draw on a nonfallback native adapter and archive evidence. */
async function main(){const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
 const evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const directory=path.resolve('artifacts/s2-stars.local');await fs.mkdir(directory,{recursive:true});
 try{await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Emulation.setDeviceMetricsOverride',{width:1024,height:720,deviceScaleFactor:1,mobile:false});
  await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-stars.html'});await cdp.send('Page.bringToFront');
  const start=Date.now();while(!await evaluate('window.starsReady')){assert(Date.now()-start<30000,'Fixture not ready');await new Promise(r=>setTimeout(r,100));}
  for(const step of ['startStars','geometryStars','occlusionStars','costStars','lifecycleStars']){
    console.log(step,await evaluate(`window.${step}()`));
    if(step==='startStars'){const shot=await cdp.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(directory,'sirius.png'),Buffer.from(shot.data,'base64'));}
  }
  const result=await evaluate('window.finishStars()'),browser=await(await fetch(endpoint+'/json/version')).json();
  assert.equal(result.adapter.fallback,false);assert.equal(result.afterBytes,0);assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);
  assert.equal(result.apiErrors.filter(e=>e.code==='DATA_EFFECT_ASSET_LOAD').length,1);
  assert(result.apiErrors.every(e=>['DATA_EFFECT_ASSET_LOAD','GPU_DEVICE_LOST'].includes(e.code)));
  await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result},null,2));console.log('PASS: native dated stars, photometry, occlusion, lifecycle, cost and teardown');
 }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}}
main().catch(error=>{console.error(error);process.exitCode=1;});
