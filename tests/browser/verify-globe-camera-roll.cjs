const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
/** Verify rotation of actual Globe HDR pixels and unchanged ECEF eye, with sky/imagery disabled. */
async function main(){
 const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3011';
 const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
 const evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 try{
  await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-camera-roll.html'});await cdp.send('Page.bringToFront');
  const start=Date.now();while(!await evaluate('window.cameraRollReady')){assert(Date.now()-start<30000);await new Promise(r=>setTimeout(r,100));}
  const result=await evaluate('window.probeCameraRoll()');assert.equal(result.afterBytes,0);assert.deepEqual(result.errors,[]);assert.deepEqual(cdp.errors,[]);
  const directory=path.resolve('artifacts/camera-roll.local');await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,'results.json'),JSON.stringify(result,null,2));
  console.log('PASS: native Globe 180-degree roll, rotated HDR pixels, unchanged eye, queried roll and zero resources',result);
 }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
