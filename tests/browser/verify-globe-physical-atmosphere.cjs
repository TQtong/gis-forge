const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
/** Validate the production physical scene and archive fixed camera screenshots. */
async function main(){const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
 const evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const directory=path.resolve('artifacts/s2-atmosphere.local');await fs.mkdir(directory,{recursive:true});
 try{await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
  await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-physical-atmosphere.html'});await cdp.send('Page.bringToFront');
  const start=Date.now();while(!await evaluate('window.physicalReady')){assert(Date.now()-start<30000,'Fixture not ready');await new Promise(r=>setTimeout(r,100));}
  console.log('start',JSON.stringify(await evaluate('window.startPhysicalGlobe()')));
  for(const name of ['space','day','sunset','night','orbit','north','south','dateline']){
   const result=await evaluate(`window.physicalScene('${name}')`);console.log('scene',JSON.stringify(result));
   const shot=await cdp.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(directory,name+'.png'),Buffer.from(shot.data,'base64'));
  }
  console.log('controls',JSON.stringify(await evaluate('window.physicalControls()')));
  console.log('cost',JSON.stringify(await evaluate('window.physicalCost()')));
  console.log('postprocess',JSON.stringify(await evaluate('window.physicalPostprocess()')));
  const horizon=await evaluate("window.physicalHorizonData('medium')");console.log('horizon',JSON.stringify(horizon));
  const clouds=await evaluate('window.physicalClouds()');console.log('clouds',JSON.stringify(clouds));
  const optics=await evaluate('window.physicalOptics()');console.log('optics',JSON.stringify(optics));
  const fog=await evaluate('window.physicalFog()');console.log('fog',JSON.stringify(fog));
  const taa=await evaluate('window.physicalTAA()');console.log('taa',JSON.stringify(taa));
  console.log('recovery',JSON.stringify(await evaluate('window.physicalRecovery()')));
  const result=await evaluate('window.finishPhysicalGlobe()');assert.equal(result.afterBytes,0);assert.deepEqual(result.gpuErrors,[]);assert.deepEqual(cdp.errors,[]);
  assert.equal(result.errors.length,1);assert(result.errors[0].message.includes('Injected atmosphere compilation failure'));assert.equal(result.adapter.fallback,false);
  const browser=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'scene-results.json'),JSON.stringify({browser:browser.Browser,horizon,clouds,optics,fog,taa,...result},null,2));
  console.log('PASS: native physical atmosphere scenes and disposal');
 }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}}
main().catch(error=>{console.error(error);process.exitCode=1;});
