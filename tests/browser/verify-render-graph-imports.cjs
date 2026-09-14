const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Verify one-submit GPU rendering through persistent imports and changing execution frames. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/render-graph-imports.html'});
    const start=Date.now();while(!await evaluate('window.graphImportsReady')){
      assert(Date.now()-start<30000,'Imported graph page did not initialize');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}
    const result=await evaluate('window.probeGraphImports()'),after=await evaluate('window.graphImportsAfter');
    assert.equal(result.adapter.fallback,false);assert.equal(result.cases.length,6);assert.equal(result.stats.texturesAllocated,0);
    assert.equal(result.resizedStats.texturesAllocated,0);assert.deepEqual(result.cases[1].counts,{textures:0,submits:1,encoders:1});
    assert.deepEqual(result.observed,[{frameIndex:3,altitude:2,width:4},{frameIndex:5,altitude:4,width:4},{frameIndex:5,altitude:4,width:4},{frameIndex:6,altitude:3,width:7}]);
    assert.deepEqual(after,{bytes:0,gpuErrors:[]});assert.deepEqual(cdp.errors,[]);
    const directory=path.resolve(__dirname,'../../artifacts/s1-render-graph-imports.local');await fs.mkdir(directory,{recursive:true});
    const browser=await(await fetch(endpoint+'/json/version')).json();await fs.writeFile(path.join(directory,'results.json'),JSON.stringify({browser:browser.Browser,...result,after},null,2));
    console.log('PASS: persistent MRT/HDR imports, current frame state, binding snapshots, single submit, failures, zero size and resized GPU pixels');
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
