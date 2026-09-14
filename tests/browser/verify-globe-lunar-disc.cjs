const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
/** Run the real production Moon, saving fixed-date screenshots and HDR geometry measurements. */
async function main(){
 const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
 const evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
   if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const directory=path.resolve('artifacts/s2-lunar-disc.local');await fs.mkdir(directory,{recursive:true});
 try{
  await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Emulation.setDeviceMetricsOverride',{width:1024,height:720,deviceScaleFactor:1,mobile:false});
  await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-lunar-disc.html'});await cdp.send('Page.bringToFront');
  const start=Date.now();while(!await evaluate('window.lunarReady')){assert(Date.now()-start<30000,'Fixture did not initialize');await new Promise(r=>setTimeout(r,100));}
  console.log(await evaluate('window.startLunar()'));
  for(const [date,label] of [['2026-06-29T00:00:00Z','full'],['2026-06-22T00:00:00Z','quarter'],['2026-06-18T00:00:00Z','crescent'],['2026-06-15T00:00:00Z','new']]){
   console.log(await evaluate(`window.phaseLunar(${JSON.stringify(date)},${JSON.stringify(label)})`));
   const shot=await cdp.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(directory,label+'.png'),Buffer.from(shot.data,'base64'));
  }
  console.log(await evaluate('window.inspectLunar()'));
  console.log(await evaluate('window.eclipseLunar()'));
  console.log(await evaluate('window.lifecycleLunar()'));
  const result=await evaluate('window.finishLunar()'),browser=await(await fetch(endpoint+'/json/version')).json();
  assert.equal(result.adapter.fallback,false);assert.equal(result.afterBytes,0);assert.deepEqual(result.gpuErrors,[]);
  assert.equal(result.apiErrors.filter(e=>e.code==='DATA_EFFECT_ASSET_LOAD').length,1);
  assert(result.apiErrors.every(e=>['DATA_EFFECT_ASSET_LOAD','GPU_DEVICE_LOST'].includes(e.code)));assert.deepEqual(cdp.errors,[]);
  await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result},null,2));
  console.log('PASS: lunar phase HDR, depth/picking, real mipmaps, failure/retry, 10 toggles, Earth occlusion, device recovery, zero-byte teardown');
 }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
