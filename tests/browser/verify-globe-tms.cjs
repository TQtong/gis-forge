// node --experimental-websocket tests/browser/verify-globe-tms.cjs
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {connect}=require('./cdp-connection.cjs');
const endpoint=process.env.CDP_ENDPOINT||'http://127.0.0.1:9223';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3010';
const output=path.resolve(__dirname,'../../artifacts/globe-tms.local');

/** Exercise the public imagery API, real HTTP requests, GPU uploads and delayed-source cancellation. */
async function main(){
    await fs.mkdir(output,{recursive:true});
    const target=await(await fetch(`${endpoint}/json/new?about:blank`,{method:'PUT'})).json();
    const cdp=await connect(target.webSocketDebuggerUrl),report={cases:[]};
    const evaluate=async expression=>{
        const response=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
        if(response.exceptionDetails)throw Error(JSON.stringify(response.exceptionDetails));
        return response.result.value;
    };
    const waitFor=async expression=>{
        const start=Date.now();
        while(!await evaluate(expression)){
            assert.deepEqual(cdp.errors,[]);assert(Date.now()-start<40000,expression);
            await new Promise(resolve=>setTimeout(resolve,30));
        }
    };
    const capture=async name=>{
        await evaluate('window.capture=beginGlobeVisualCapture(globe)');
        await waitFor('window.capture.status === "ready"');
        const result=await evaluate('({capture:window.capture,requests:window.imageryRequests.slice(),generation:globe._tileState.requestGeneration})');
        assert.equal(result.capture.captureFrame,64);
        assert(result.capture.resources.tiles.every(tile=>tile.ready&&!tile.loading&&!tile.error));
        const png=await cdp.send('Page.captureScreenshot',{format:'png'});
        await fs.writeFile(path.join(output,`${name}.png`),Buffer.from(png.data,'base64'));
        report.cases.push({name,...result});
        return png.data;
    };
    const add=async(name,tmsFlipY,negative=false)=>{
        const config={id:name,url:`/NaturalEarthII/{z}/{x}/{${negative?'-y':'y'}}.jpg?case=${name}`,
            scheme:'geographic',maximumLevel:2,tmsFlipY};
        await evaluate(`window.imageryRequests=[];globe.addImageryLayer(${JSON.stringify(config)})`);
    };
    try{
        await cdp.send('Runtime.enable');await cdp.send('Page.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
        await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`
            window.imageryRequests=[];window.heldImagery=[];window.holdImagery=false;
            const nativeFetch=window.fetch;
            window.fetch=async function(input,init){
                const url=typeof input==='string'?input:input.url;
                const imagery=url.includes('/NaturalEarthII/');
                if(imagery)window.imageryRequests.push(url);
                const response=await nativeFetch.call(this,input,init);
                // Fetch real bytes, but hold selected completions so an older source finishes after replacement.
                if(imagery&&window.holdImagery&&url.includes('case=held')&&window.heldImagery.length===0)
                    await new Promise(resolve=>window.heldImagery.push(resolve));
                return response;
            };`});
        await cdp.send('Page.navigate',{url:`${base}/tests/browser/globe-depth.html`});
        await waitFor('window.globeReady');
        report.adapter=await evaluate('window.adapterInfo');report.browser=await cdp.send('Browser.getVersion');
        assert.equal(report.adapter.fallback,false);
        await evaluate('globe.setCameraPosition({lon:116.3974,lat:39.9093,alt:1000,bearing:0,pitch:-30,roll:0})');
        await capture('constructor');
        assert(report.cases.at(-1).requests.includes('/NaturalEarthII/2/6/2.jpg'),'TMS metadata maps northern row 1 to asset row 2');

        await add('tms',true);await capture('tms');
        assert(report.cases.at(-1).requests.includes('/NaturalEarthII/2/6/2.jpg?case=tms'));
        await add('xyz',false);await capture('xyz');
        assert(report.cases.at(-1).requests.includes('/NaturalEarthII/2/6/1.jpg?case=xyz'));
        await add('negative',true,true);await capture('negative');
        assert(report.cases.at(-1).requests.includes('/NaturalEarthII/2/6/2.jpg?case=negative'),'explicit {-y} flips once');

        await evaluate('window.imageryRequests=[];globe.removeImageryLayer("negative")');await capture('restore-xyz');
        assert.equal(report.cases.at(-1).capture.resources.source.tmsFlipY,false);
        assert(report.cases.at(-1).requests.includes('/NaturalEarthII/2/6/1.jpg?case=xyz'));
        await evaluate('window.imageryRequests=[];globe.removeImageryLayer("xyz")');await capture('restore-tms');
        assert.equal(report.cases.at(-1).capture.resources.source.tmsFlipY,true);
        assert(report.cases.at(-1).requests.includes('/NaturalEarthII/2/6/2.jpg?case=tms'));

        report.invalid=await evaluate(`(() => {
            const source=globe._tileState.tileSource,size=globe._imageryLayers.size;
            let code;try{globe.addImageryLayer({url:'/bad',tmsFlipY:'true'});}catch(error){code=error.code;}
            return {code,unchanged:source===globe._tileState.tileSource&&size===globe._imageryLayers.size};
        })()`);
        assert.equal(report.invalid.code,'CONFIG_INVALID_LAYER');assert.equal(report.invalid.unchanged,true);

        await evaluate('window.holdImagery=true');await add('held',false);
        await evaluate('globe._startFrameLoop()');await waitFor('window.heldImagery.length>0');
        report.held=await evaluate('({count:window.heldImagery.length,generation:globe._tileState.requestGeneration})');
        await evaluate('window.holdImagery=false');await add('replacement',true);
        const before=await capture('replacement');
        await evaluate('for(const resolve of window.heldImagery.splice(0))resolve()');
        const after=await capture('after-stale-completion');
        assert.equal(after,before,'older XYZ bytes cannot overwrite replacement TMS pixels');
        assert(report.cases.at(-1).generation>report.held.generation);

        await evaluate('window.imageryRequests=[];globe.removeImageryLayer("replacement");globe.removeImageryLayer("held");globe.removeImageryLayer("tms");window.beforeFrame=globe._frameCount;globe._startFrameLoop()');
        await waitFor('globe._frameCount>beforeFrame+8');
        report.empty=await evaluate('({source:globe._tileState.tileSource,enabled:globe._tileState.imageryEnabled,cache:globe._tileState.tileCache.size,requests:window.imageryRequests})');
        assert.deepEqual(report.empty,{source:null,enabled:false,cache:0,requests:[]});
        report.errors=cdp.errors;report.gpuErrors=await evaluate('window.gpuErrors');
        assert.deepEqual(report.errors,[]);assert.deepEqual(report.gpuErrors,[]);
        await fs.writeFile(path.join(output,'results.json'),JSON.stringify(report,null,2));
        console.log(`PASS: ${report.cases.length} stable GPU captures, URL conventions, layer restoration, invalid input, stale response isolation and empty-source cleanup`);
    }catch(error){
        await fs.writeFile(path.join(output,'failure.json'),JSON.stringify({error:String(error),report,errors:cdp.errors},null,2));throw error;
    }finally{
        await evaluate('globe.remove()').catch(()=>{});cdp.close();await fetch(`${endpoint}/json/close/${target.id}`);
    }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
