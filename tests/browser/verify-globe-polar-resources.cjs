const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Verify managed polar resources, actual rendering, atomic failures and native asynchronous teardown. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:640,height:480,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-polar-resources.html'});
    const start=Date.now();while(!await evaluate('window.polarResourcesReady')){
      assert(Date.now()-start<30000,'Polar resource page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));
    }
    const result={};
    for(const [key,method] of [['creation','probePolarCreation'],['normal','probePolarNormal'],['urlFailures','probePolarUrlFailures'],
      ['timeout','probePolarTimeout'],['cancellation','probePolarCancellation']]){
      result[key]=await evaluate('window.'+method+'()');console.log('PASS: '+key);
    }
    assert.equal(result.creation.length,5);assert.equal(result.normal.managedHandles.length,6);assert.equal(result.urlFailures.length,4);
    assert(result.timeout.elapsedMs>=15000);assert.deepEqual(result.cancellation.after,{bytes:0,count:0});assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-polar-resources.local');await fs.mkdir(directory,{recursive:true});
    const version=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:version.Browser,result},null,2));
    console.log('PASS: native polar ownership, delayed URL enable, failure rollback, real timeout and owner cancellation');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
