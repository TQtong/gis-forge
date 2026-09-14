const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223',base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';

/** Capture actual polar-cap pixels on/off after 64 settled production frames at each pole. */
async function main(){
  const target=await(await fetch(endpoint+'/json/new?about:blank',{method:'PUT'})).json(),cdp=await connect(target.webSocketDebuggerUrl);
  const evaluate=async expression=>{const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  const wait=async expression=>{const start=Date.now();while(!await evaluate(expression)){
    assert(Date.now()-start<40000,'Polar visual wait timed out');assert.deepEqual(cdp.errors,[]);await new Promise(resolve=>setTimeout(resolve,100));}};
  const directory=path.resolve(__dirname,'../../artifacts/s1-polar-resources.local');await fs.mkdir(directory,{recursive:true});
  try{
    await cdp.send('Runtime.enable');await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:base+'/tests/browser/globe-depth.html'});await wait('window.globeReady');
    const adapter=await evaluate('window.adapterInfo');assert.equal(adapter.fallback,false);
    const results=[];
    for(const [pole,lat] of [['north',89.99],['south',-89.99]]){
      const pair=[];
      for(const enabled of [true,false]){
        const camera={lon:0,lat,alt:2000000,bearing:0,pitch:-90,roll:0};
        await evaluate('globe.setCameraPosition('+JSON.stringify(camera)+');globe.setPolarCapsEnabled('+enabled+');window.polarVisual=beginGlobeVisualCapture(globe)');
        await wait('window.polarVisual.status === "ready"');const capture=await evaluate('window.polarVisual');assert.equal(capture.captureFrame,64);
        const depth=await evaluate('window.inspectGlobeDepth()');assert(depth.center>0&&depth.geometryFraction>0.9,'Polar geometry is absent');
        const sample=await evaluate('({ids:[globe._polarCapState.northIndexHandle.id,globe._polarCapState.southIndexHandle.id,globe._polarCapState.northVertexHandle.id,globe._polarCapState.southVertexHandle.id,globe._polarCapState.northTextureHandle.id,globe._polarCapState.southTextureHandle.id],errors:window.gpuErrors})');
        assert.deepEqual(sample.errors,[]);
        const png=Buffer.from((await cdp.send('Page.captureScreenshot',{format:'png'})).data,'base64'),file=pole+(enabled?'-enabled.png':'-disabled.png');
        await fs.writeFile(path.join(directory,file),png);
        pair.push({enabled,file,sha256:crypto.createHash('sha256').update(png).digest('hex'),capture,depth,...sample});
      }
      assert.notEqual(pair[0].sha256,pair[1].sha256,'Polar visibility did not affect the actual fixed image');
      assert.deepEqual(pair[0].ids,pair[1].ids,'Visibility switch replaced managed resources');
      results.push({pole,frames:pair});console.log('PASS: '+pole+' actual polar visibility and fixed frames');
    }
    await evaluate('globe.remove()');assert.deepEqual(cdp.errors,[]);
    const version=await(await fetch(endpoint+'/json/version')).json();
    await fs.writeFile(path.join(directory,'polar-visual.json'),JSON.stringify({browser:version.Browser,adapter,results},null,2));
  }finally{cdp.close();await fetch(endpoint+'/json/close/'+target.id);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
