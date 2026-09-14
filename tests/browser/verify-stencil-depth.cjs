const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const { connect } = require('./cdp-connection.cjs');
const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223', base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3010';
/** Verify the native combined attachment and both plain/combined depth consumers. */
async function main() {
  const directory = path.resolve(__dirname, '../../artifacts/stencil-depth.local'); await fs.mkdir(directory, {recursive:true});
  const target = await (await fetch(endpoint + '/json/new?about:blank', {method:'PUT'})).json();
  const cdp = await connect(target.webSocketDebuggerUrl), results = {};
  const evaluate = async expression => {
    const result = await cdp.send('Runtime.evaluate', {expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;
  };
  try {
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Page.navigate',{url:base+'/tests/browser/stencil-depth.html'});
    const start=Date.now();while(!await evaluate('window.stencilReady')){
      assert(Date.now()-start<30000,'Stencil fixture initialization');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));
    }
    results.stencil=await evaluate('window.probeStencil()');
    await evaluate("import('/tests/browser/screen-space-depth.js')");
    results.screenSpaceCombined=await evaluate('window.probeScreenSpace({stencil:true})');
    results.screenSpacePlain=await evaluate('window.probeScreenSpace()');
    await evaluate("import('/tests/browser/compositor-depth.js')");
    results.compositorCombined=await evaluate('window.probeCompositor({stencil:true})');
    results.compositorPlain=await evaluate('window.probeCompositor()');
    for(const [name,result] of Object.entries(results)){
      assert.deepEqual(result.errors,[]);assert.equal(result.finalBytes,0);console.log(name+': '+result.cases.length+' GPU cases, 0 bytes after teardown');
    }
    assert.deepEqual(cdp.errors,[]);results.browser=(await(await fetch(endpoint+'/json/version')).json()).Browser;
    await fs.writeFile(path.join(directory,'results.json'),JSON.stringify(results,null,2));
  }catch(error){await fs.writeFile(path.join(directory,'failure.json'),JSON.stringify({error:error.message,consoleErrors:cdp.errors,results},null,2));throw error;}
  finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
