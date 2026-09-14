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
    const probes = await evaluate('window.probeDepth()');
    assert.equal(probes.length, 3);
    for (const probe of probes.slice(0, 2)) {
      assert.deepEqual(probe.color, [0,255,0,255], 'nearest green triangle wins in both draw orders');
      assert(Math.abs(probe.depth - (0.5 - 0.000001) / (1 - 0.000001)) < 1e-6);
      assert.equal(probe.backgroundDepth, 0, 'sky never writes geometry depth');
      for (const [channel,expected] of [179,217,255,255].entries()) {
        assert(Math.abs(probe.backgroundColor[channel]-expected) <= 1, 'sky ray follows the forward view direction');
      }
    }
    assert.deepEqual(probes[2].color, [0,0,255,255]);
    assert(Math.abs(probes[2].depth - 0.00001) < 1e-10);
    for (const [name,lon,lat,alt,pitch] of [
      ['space',116.3974,39.9093,20000000,-90], ['orbit',116.3974,39.9093,2000000,-90],
      ['low',116.3974,39.9093,1000,-90], ['tilted',116.3974,39.9093,1000,-30],
      ['dateline',179.999,0,2000000,-90], ['north',0,89.99,2000000,-90], ['south',0,-89.99,2000000,-90],
    ]) {
      await evaluate(`globe.setCameraPosition(${JSON.stringify({lon,lat,alt,bearing:0,pitch,roll:0})}); window.startFrame=globe._frameCount`);
      await waitFor('globe._frameCount - window.startFrame >= 64');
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
      const screenshot = await cdp.send('Page.captureScreenshot', { format:'png' });
      await fs.writeFile(path.join(output, `${name}.png`), Buffer.from(screenshot.data,'base64'));
      results.push({ name, ...sample });
      console.log(`${name}: round trip within 0.1px, geometry ${sample.attachment.geometryFraction}`);
    }
    // Exercise actual mouse handlers, then re-check the same renderer after Resize.
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseMoved',x:640,y:360 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseWheel',x:640,y:360,deltaX:0,deltaY:-120 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mousePressed',x:640,y:360,button:'middle',buttons:4,clickCount:1 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseMoved',x:700,y:400,button:'middle',buttons:4 });
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseReleased',x:700,y:400,button:'middle',buttons:0,clickCount:1 });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width:900,height:600,deviceScaleFactor:1,mobile:false });
    await waitFor('globe._gpuRefs.depthW===900 && globe._gpuRefs.depthH===600');
    assert.deepEqual(await evaluate('window.gpuErrors'), []);
    assert.deepEqual(cdp.errors, []);
    const info = await evaluate('window.adapterInfo');
    const browser = await (await fetch(`${endpoint}/json/version`)).json();
    await evaluate('globe.remove()');
    assert.equal(await evaluate('document.querySelectorAll("canvas").length'), 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ browser:browser.Browser,adapter:info,probes,results,errors:cdp.errors },null,2));
    console.log(`PASS: ${output}`);
  } finally {
    cdp.close();
    await fetch(`${endpoint}/json/close/${target.id}`);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
