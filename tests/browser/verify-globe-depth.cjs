// Start Vite and a Chromium browser with --remote-debugging-port=9223 first.
// Run: node --experimental-websocket tests/browser/verify-globe-depth.cjs
// Node's built-in WebSocket keeps this verification free of extra npm dependencies.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3010';
const output = path.resolve(__dirname, '../../artifacts/globe-depth.local');

/**
 * Connect to a single browser target and correlate commands with timeout/error handling.
 * @param {string} url Debugger WebSocket URL.
 * @returns {Promise<object>} Command transport and captured runtime exceptions.
 * @example const cdp = await connect(target.webSocketDebuggerUrl)
 */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 0;
  const pending = new Map(), errors = [];
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map(arg => arg.description ?? arg.value));
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('CDP target closed')); }
    pending.clear();
  });
  return { errors, close: () => socket.close(), send: (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 45000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  }) };
}

/**
 * Verify known GPU depth results, geographic round trips, inputs, and resized rendering.
 * @returns {Promise<void>} Writes evidence; rejects any assertion or browser failure.
 * @example await main()
 */
async function main() {
  await fs.mkdir(output, { recursive: true });
  const target = await (await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' })).json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  const evaluate = async expression => {
    const response = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  const waitFor = async expression => {
    const start = Date.now();
    while (!(await evaluate(expression))) {
      assert(Date.now() - start < 40000, `Browser condition timed out: ${expression}`);
      assert.deepEqual(cdp.errors, []);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  const results = [];
  try {
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width:1280,height:720,deviceScaleFactor:1,mobile:false });
    await cdp.send('Page.navigate', { url: `${base}/tests/browser/globe-depth.html` });
    await waitFor('window.globeReady && globe._frameCount > 10');
    // Resource deltas require a quiet owner: ready() does not finish imagery uploads.
    // Reuse the fixed-capture gate so background tiles/timestamp flights cannot enter a probe's budget.
    await evaluate('window.initialCapture=beginGlobeVisualCapture(globe)');
    await waitFor('window.initialCapture.status === "ready"');
    const initialCapture = await evaluate('window.initialCapture');
    assert.equal(initialCapture.captureFrame,64);
    assert(initialCapture.resources.tiles.every(tile=>tile.ready&&!tile.loading&&!tile.error));
    assert.equal(await evaluate('globe._rafId'),0);
    await evaluate('globe._gpuRefs.device.queue.onSubmittedWorkDone()');
    const depthManager=await evaluate('window.probeDepthManager()');
    await fs.writeFile(path.join(output,'depth-manager.json'),JSON.stringify(depthManager,null,2));
    assert.deepEqual(depthManager.errors,[]);
    assert.deepEqual(depthManager.bytes,{single:1024,msaa:4096});
    assert.equal(depthManager.finalBytes,0);assert.equal(depthManager.finalEntries,0);
    assert.equal(depthManager.sharedManagerSurvives,true);assert.equal(depthManager.msaaCopySource,false);
    assert.deepEqual(depthManager.msaaSamples,[0.75,0.75,0.75,0.75]);
    for(const entry of depthManager.clips) {
      const expected=entry.w>0?entry.raw:0;
      assert(Math.abs(entry.depth-expected)<=Math.max(expected*1e-5,1e-35),entry.name+': actual attachment depth');
      for(const value of entry.fragment.slice(0,3))
        assert(Math.abs(value-expected)<=Math.max(expected*1e-5,1e-35),entry.name+': clip and builtin fragment depth');
    }
    for(const entry of depthManager.reconstruction) for(let i=0;i<4;i++)
      assert(Math.abs(entry.actual[i]-entry.expected[i])<=Math.max(Math.abs(entry.expected[i])*1e-5,1e-35),entry.name+': distance channel '+i);
    const shadows=await evaluate('window.probeShadowDepth()');
    for(const entry of shadows.results) {
      assert(Math.abs(entry.visibility-(entry.expected??1))<1e-6,entry.name+': reversed shadow visibility');
    }
    assert.deepEqual(shadows.invalid,Array(3).fill('CONFIG_INVALID_SHADOW'));
    assert.deepEqual(shadows.invalidUniforms,['CONFIG_INVALID_PROJECTION','CONFIG_INVALID_PROJECTION',...Array(5).fill('CONFIG_INVALID_SHADOW')]);
    assert.equal(shadows.stale,'GPU_RESOURCE_DESTROYED');
    shadows.resourceDelta=await evaluate('window.shadowResourceDelta');assert.equal(shadows.resourceDelta,0);
    const picking = await evaluate('window.probePickingEngine()');
    assert.equal(picking.point.featureId,7);
    assert.deepEqual(picking.region,[7,7,7,7]);
    assert.equal(picking.rect.length,1);assert.equal(picking.rect[0].featureId,7);
    assert.equal(picking.depth,0.75);assert(Math.abs(picking.tiny-1e-5)<1e-10);
    assert.deepEqual(picking.mixed,[7,9]);assert.equal(picking.dpr,9);assert.equal(picking.outside,null);
    assert.equal(picking.invalidDepth,'GPU_READBACK_FAILED');
    assert.deepEqual(picking.boundWorld,[100.015625,-0.015625,0.75]);assert.equal(picking.boundDepth,0.75);
    assert.equal(picking.empty,null);
    assert.equal(picking.cleared,0);
    for(const entry of picking.geo) {
      assert(entry.actual,'reversed near-to-far segment must hit the ellipsoid');
      assert(Math.abs(entry.actual[1]-entry.expected[1])<1e-6);
      if(Math.abs(entry.expected[1])<89)assert(Math.abs(entry.actual[0]-entry.expected[0])<1e-6);
      assert(Math.abs(entry.actual[2])<0.001);
    }
    assert.equal(picking.raycast,'CONFIG_UNSUPPORTED_OPERATION');
    assert.equal(picking.cancelled,'GPU_READBACK_CANCELLED');assert.equal(picking.afterDestroy,'GPU_READBACK_CANCELLED');
    assert.equal(picking.resourceDelta,0);
    const probes = await evaluate('window.probeDepth()');
    assert.equal(probes.length, 3);
    for (const probe of probes.slice(0, 2)) {
      assert.deepEqual(probe.color, [0,255,0,255], 'nearest green triangle wins in both draw orders');
      assert(Math.abs(probe.depth - (0.5 - 0.000001) / (1 - 0.000001)) < 1e-6);
      assert.equal(probe.backgroundDepth, 0, 'sky never writes geometry depth');
      assert.equal(probe.sampledDepth, probe.depth, 'production readback preserves the actual attachment value');
      for (const [channel,expected] of [179,217,255,255].entries()) {
        assert(Math.abs(probe.backgroundColor[channel]-expected) <= 1, 'sky ray follows the forward view direction');
      }
    }
    assert.deepEqual(probes[2].color, [0,0,255,255]);
    assert(Math.abs(probes[2].depth - 0.00001) < 1e-10);
    assert.equal(probes[2].sampledDepth, probes[2].depth, 'production readback retains tiny geometry depth');
    const resources = await evaluate('window.verifyReadbackResources()');
    assert.match(resources.originalError,/entire subresource/,'the original partial depth copy must reproduce the validation failure');
    assert.equal(resources.destroyedSource,'GPU_READBACK_FAILED','GPU validation failure must not become fake background');
    assert.deepEqual(resources.codes, Array(5).fill('GPU_READBACK_FAILED').concat('GPU_READBACK_CANCELLED'));
    assert.deepEqual(resources.subrectangle, [4,5,6,7,8,9,10,11,16,17,18,19,20,21,22,23]);
    assert.equal(resources.before,resources.after,'temporary readback memory must be released after failure and cancellation');
    for (const [name,lon,lat,alt,pitch] of [
      ['space',116.3974,39.9093,20000000,-90], ['orbit',116.3974,39.9093,2000000,-90],
      ['low',116.3974,39.9093,1000,-90], ['tilted',116.3974,39.9093,1000,-30],
      ['dateline',179.999,0,2000000,-90], ['north',0,89.99,2000000,-90], ['south',0,-89.99,2000000,-90],
    ]) {
      await evaluate(`globe.setCameraPosition(${JSON.stringify({lon,lat,alt,bearing:0,pitch,roll:0})}); window.globeVisual=beginGlobeVisualCapture(globe)`);
      await waitFor('window.globeVisual.status === "ready"');
      const capture=await evaluate('window.globeVisual');
      assert.equal(capture.captureFrame,64);
      assert.equal(capture.resources.source.tmsFlipY,true);
      assert(capture.resources.tiles.every(tile=>tile.ready&&!tile.loading&&!tile.error));
      const sample = await evaluate(`(() => {
        const width=globe._viewport.width,height=globe._viewport.height;
        const hit=globe.screenToCartographic(width/2,height/2);
        return { hit, roundTrip:hit && globe.cartographicToScreen(...hit),
          tiles:globe.renderer, gpuErrors:window.gpuErrors,
          near:globe._lastGlobeCam.nearPlane,far:globe._lastGlobeCam.farPlane };
      })()`);
      assert(sample.hit && sample.roundTrip, `${name}: center must hit the globe`);
      assert(Math.abs(sample.roundTrip[0] - 640) < 0.1 && Math.abs(sample.roundTrip[1] - 360) < 0.1, `${name}: screen round trip`);
      assert.deepEqual(sample.gpuErrors, []);
      sample.attachment = await evaluate('window.inspectGlobeDepth()');
      assert(sample.attachment.center > 0, `${name}: actual center pixel must contain geometry`);
      sample.pick = await evaluate('globe.pickGlobe(640,360)');
      assert(sample.pick && sample.pick.every(Number.isFinite), `${name}: GPU pick returns real geometry`);
      const gpuRoundTrip = await evaluate(`globe.cartographicToScreen(...${JSON.stringify(sample.pick)})`);
      assert(Math.abs(gpuRoundTrip[0]-640.5)<0.1 && Math.abs(gpuRoundTrip[1]-360.5)<0.1,'GPU pick reconstructs the sampled pixel center');
      const screenshot = await cdp.send('Page.captureScreenshot', { format:'png' });
      await fs.writeFile(path.join(output, `${name}.png`), Buffer.from(screenshot.data,'base64'));
      results.push({ name, capture, ...sample });
      console.log(`${name}: round trip within 0.1px, geometry ${sample.attachment.geometryFraction}`);
    }
    // Exercise actual mouse handlers, then re-check the same renderer after Resize.
    await evaluate('globe._startFrameLoop()');
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseMoved',x:640,y:360 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseWheel',x:640,y:360,deltaX:0,deltaY:-120 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mousePressed',x:640,y:360,button:'middle',buttons:4,clickCount:1 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseMoved',x:700,y:400,button:'middle',buttons:4 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseReleased',x:700,y:400,button:'middle',buttons:0,clickCount:1 });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width:900,height:600,deviceScaleFactor:1,mobile:false });
    await waitFor('globe._gpuRefs.depthW===900 && globe._gpuRefs.depthH===600');
    assert.deepEqual(await evaluate('window.gpuErrors'), []);
    assert.deepEqual(cdp.errors, []);
    const frameBinding = await evaluate(`(async () => {
      // Drive the next frames explicitly so inertia cannot change the reference between awaits.
      cancelAnimationFrame(globe._rafId); globe._rafId=0;
      const original = await globe.pickGlobe(450,300);
      const pending = globe.pickGlobe(450,300);
      globe.setCameraPosition({lon:-74,lat:40,alt:20000000,bearing:0,pitch:-90,roll:0});
      globe._renderFrame(0);
      return { original, delayed: await pending };
    })()`);
    assert(frameBinding.original && frameBinding.delayed);
    for (let axis=0;axis<3;axis++) assert(Math.abs(frameBinding.original[axis]-frameBinding.delayed[axis])<1e-6,'pending pick must use the captured frame');
    const resizeBinding = await evaluate(`(async () => {
      const original=await globe.pickGlobe(450,300);
      const pending=globe.pickGlobe(450,300);
      document.getElementById('map').style.width='840px';
      globe.resize(); globe._renderFrame(0);
      return {original,delayed:await pending,width:globe._gpuRefs.depthTexture.width};
    })()`);
    assert.equal(resizeBinding.width,840);
    assert(resizeBinding.original && resizeBinding.delayed);
    for (let axis=0;axis<3;axis++) assert(Math.abs(resizeBinding.original[axis]-resizeBinding.delayed[axis])<1e-6,'resize must preserve a submitted readback');
    const skippedFrame = await evaluate(`(async () => {
      const original=await globe.pickGlobe(420,300);
      const frame=globe._lastGlobeCam, count=globe._frameCount;
      const context=globe._gpuRefs.gpuContext, acquire=context.getCurrentTexture;
      globe.setCameraPosition({lon:116.39,lat:39.91,alt:2000000,bearing:0,pitch:-90,roll:0});
      // Exercise the production surface-acquisition failure branch with a controlled failure.
      context.getCurrentTexture=() => { throw new DOMException('Unavailable surface', 'InvalidStateError'); };
      try { globe._renderFrame(0); } finally { context.getCurrentTexture=acquire; }
      return {original,after:await globe.pickGlobe(420,300),sameFrame:frame===globe._lastGlobeCam,sameCount:count===globe._frameCount};
    })()`);
    assert(skippedFrame.sameFrame && skippedFrame.sameCount,'a skipped frame must not publish a new camera');
    assert.deepEqual(skippedFrame.original,skippedFrame.after);
    const info = await evaluate('window.adapterInfo');
    const browser = await (await fetch(`${endpoint}/json/version`)).json();
    const teardown = await evaluate(`(async () => {
      const pool=globe._gpuRefs.resources.bufferPool;
      const tracker=globe._gpuRefs.resources.memoryTracker;
      const pending=globe.pickGlobe(450,300).then(()=> 'unexpected-success',error=>error.code);
      globe.remove();
      return {code:await pending,bytes:pool.stats.totalAllocated,trackedBytes:tracker.totalBytes,entries:tracker.entryCount};
    })()`);
    assert.equal(teardown.code,'GPU_READBACK_CANCELLED');
    assert.equal(teardown.bytes,0);
    assert.equal(teardown.trackedBytes,0);
    assert.equal(teardown.entries,0);
    assert.equal(await evaluate('document.querySelectorAll("canvas").length'), 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ browser:browser.Browser,adapter:info,initialCapture,depthManager,shadows,picking,probes,results,resources,frameBinding,resizeBinding,skippedFrame,teardown,errors:cdp.errors },null,2));
    console.log(`PASS: ${output}`);
  } finally {
    cdp.close();
    await fetch(`${endpoint}/json/close/${target.id}`);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
