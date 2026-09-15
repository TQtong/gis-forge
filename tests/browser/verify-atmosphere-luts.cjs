const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
/** Observe real asynchronous GPU preparation and read every generated texel. */
async function main(){const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
 const evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const directory=path.resolve('artifacts/s2-atmosphere.local');await fs.mkdir(directory,{recursive:true});
 try{await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Emulation.setDeviceMetricsOverride',{width:1024,height:830,deviceScaleFactor:1,mobile:false});
  await cdp.send('Page.bringToFront');await cdp.send('Page.navigate',{url:base+'/tests/browser/atmosphere-luts.html'});
  const start=Date.now();while(!await evaluate('window.atmosphereReady')){assert(Date.now()-start<30000,'Fixture not ready');await new Promise(r=>setTimeout(r,100));}
  for(const [density,solarScale] of [[0,1],[1,1],[5,1],[1,2]]){
   console.log('start',density,solarScale,await evaluate(`window.startAtmosphere(${density},${solarScale})`));let previous='';
   for(;;){const job=await evaluate('window.atmosphereJob');
    if(!job)throw new Error('Atmosphere fixture disappeared: '+JSON.stringify({page:await evaluate('({url:location.href,ready:document.readyState,body:document.body.innerText})'),errors:cdp.errors}));
    if(job.state==='error')throw new Error(job.error);if(job.state==='complete')break;
    assert.equal(job.state,'running');const text=JSON.stringify(job.progress);if(text!==previous){console.log('progress',density,text);previous=text;}await new Promise(r=>setTimeout(r,1000));}
   console.log('result',JSON.stringify(await evaluate('window.inspectAtmosphere()')));
   if(density===1&&solarScale===1){await evaluate('window.showAtmosphereLuts()');const shot=await cdp.send('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(path.join(directory,'lut-overview.png'),Buffer.from(shot.data,'base64'));}
  }
  const result=await evaluate('window.finishAtmosphere()');assert.equal(result.afterBytes,0);assert.deepEqual(result.errors,[]);assert.deepEqual(cdp.errors,[]);
  const browser=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'lut-results.json'),JSON.stringify({browser:browser.Browser,...result},null,2));
  console.log('PASS: all six real LUTs, vacuum, Earth, dense limit and complete disposal');
 }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}}
main().catch(error=>{console.error(error);process.exitCode=1;});
