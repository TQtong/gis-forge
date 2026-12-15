// Run with Vite on 3010 and a real WebGPU Chromium browser exposing CDP on 9223.
// node --experimental-websocket tests/browser/verify-globe-interaction.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { connect } = require('./cdp-connection.cjs');
const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3010';
const output = path.resolve(__dirname, '../../artifacts/globe-interaction.local');
const pixelTolerance = 0.001;
const scenes = [
    ['orbit',116.3974,39.9093,2000000,-90,820,400,8],
    ['low',116.3974,39.9093,1000,-90,820,400,8],
    ['tilted',116.3974,39.9093,1000,-30,820,400,8],
    ['space',116.3974,39.9093,20000000,-90,670,370,8],
    ['north',0,89.99,2000000,-90,800,370,8],
    ['south',0,-89.99,2000000,-90,800,370,8],
    ['dateline',179.999,0,2000000,-90,800,370,8],
    ['dateline-west',-179.999,0,2000000,-90,800,370,8],
    ['minimum',116.3974,39.9093,1000,-30,820,400,40],
    ['maximum',116.3974,39.9093,48000000,-90,645,365,20],
];

/** Verify native inputs and independent projection/readback; each page is closed even on failure. */
async function main() {
    await fs.mkdir(output, {recursive:true});
    const target = await (await fetch(`${endpoint}/json/new?about:blank`, {method:'PUT'})).json();
    const cdp = await connect(target.webSocketDebuggerUrl);
    const report = {pixelTolerance, viewport:[1280,720,1], scenes:[]};
    const evaluate = async expression => {
        const response = await cdp.send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true});
        if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
        return response.result.value;
    };
    const waitFor = async expression => {
        const start = Date.now();
        while (!await evaluate(expression)) {
            assert.deepEqual(cdp.errors, [], 'browser input/render exceptions');
            assert(Date.now()-start < 40000, expression);
            await new Promise(resolve => setTimeout(resolve, 30));
        }
    };
    const reset = async position => {
        await evaluate(`globe.setCameraPosition(${JSON.stringify({...position,bearing:0,roll:0})}); window.startFrame=globe._frameCount`);
        await waitFor('globe._frameCount>startFrame+5');
    };
    const clearAnchor = async (x,y) => {
        await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
        await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
    };
    const wheel = async (x,y,deltaY) => {
        await evaluate('window.startFrame=globe._frameCount');
        await cdp.send('Input.dispatchMouseEvent', {type:'mouseWheel',x,y,deltaX:0,deltaY});
        await waitFor('globe._frameCount>startFrame+1');
    };
    const sample = async (anchor,x,y) => {
        const result = await evaluate(`({position:globe.getCameraPosition(), screen:globe.cartographicToScreen(...${JSON.stringify(anchor)}),
            min:globe.camera.effectiveMinAltitude,max:globe.camera.maximumZoomDistance,
            frame:globe._frameCount,basis:[...globe.camera.getDirection(),...globe.camera.getUp(),...globe.camera.getRight()]})`);
        assert(result.screen && result.screen.every(Number.isFinite), 'anchor remains projectable');
        assert(Object.values(result.position).every(Number.isFinite), 'finite camera');
        assert(result.basis.every(Number.isFinite), 'finite orientation');
        result.drift = Math.hypot(result.screen[0]-x,result.screen[1]-y);
        assert(result.drift < pixelTolerance, `anchor drift ${result.drift}px`);
        assert(result.position.alt >= result.min-0.01 && result.position.alt <= result.max+0.01, 'altitude limits');
        assert.deepEqual(cdp.errors, [], 'browser input/render exceptions');
        return result;
    };
    try {
        await cdp.send('Runtime.enable');
        await cdp.send('Page.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', {width:1280,height:720,deviceScaleFactor:1,mobile:false});
        await cdp.send('Page.navigate', {url:`${base}/tests/browser/globe-depth.html`});
        await waitFor('window.globeReady&&globe._frameCount>30');
        report.adapter = await evaluate('window.adapterInfo');
        report.browser = await cdp.send('Browser.getVersion');
        assert.equal(report.adapter.fallback, false, 'real hardware adapter required');

        // Geographic L2 imagery must cover finer low-altitude geometry without changing camera clearance.
        await reset({lon:116.3974,lat:39.9093,alt:100,pitch:-90});
        await clearAnchor(640,360);
        await waitFor("globe._tileState.tileCache.get('2/6/1')?.textureReady");
        await wheel(640,360,-120);
        report.imageryFloor = await evaluate(`(async()=>({
            altitude:globe.getCameraPosition().alt, floor:globe.camera.effectiveMinAltitude,
            meshes:globe._frameGlobeTiles.map(tile => tile.z),
            images:Array.from(globe._tileState.tileCache.keys()),
            depth:await globe._readDepthAtPixel(640,360)
        }))()`);
        assert(Math.abs(report.imageryFloor.altitude - 100) < 0.001, 'forward zoom must not move away');
        assert.equal(report.imageryFloor.floor,100);
        assert(report.imageryFloor.meshes.some(z => z > 2), 'low-altitude geometry must refine beyond L2');
        assert(report.imageryFloor.images.every(key => Number(key.split('/')[0]) <= 2), 'only native imagery levels');
        assert(report.imageryFloor.depth > 0, 'the centre keeps valid surface depth');
        await wheel(640,360,120);
        assert(await evaluate('globe.getCameraPosition().alt > 100'), 'opposite motion must remain available');

        for (const [name,lon,lat,alt,pitch,x,y,count] of scenes) {
            await reset({lon,lat,alt,pitch});
            await clearAnchor(x,y);
            const anchor = await evaluate(`globe.screenToCartographic(${x},${y})`);
            assert(anchor, `${name}: surface under cursor`);
            const initial = await evaluate('globe.getCameraPosition()');
            const entries = [], delta = name === 'maximum' ? 30 : -30;
            for (let i = 0; i < count; i++) {
                await wheel(x,y,delta);
                entries.push(await sample(anchor,x,y));
            }
            const moved = entries.at(-1).position.alt - initial.alt;
            assert(delta > 0 ? moved > 1 : moved < -1, `${name}: zoom must actually move the camera`);
            if (name === 'minimum') assert(Math.abs(entries.at(-1).position.alt-entries.at(-1).min)<0.01, 'minimum reached');
            if (name === 'maximum') assert(Math.abs(entries.at(-1).position.alt-entries.at(-1).max)<0.01, 'maximum reached');
            // Reverse the same gesture without resetting its persistent anchor.
            const reversed = [];
            for (let i = 0; i < 8; i++) { await wheel(x,y,-delta); reversed.push(await sample(anchor,x,y)); }
            const reverseMove = reversed.at(-1).position.alt - entries.at(-1).position.alt;
            assert(delta > 0 ? reverseMove < -1 : reverseMove > 1, `${name}: opposite wheel direction moves`);
            const depth = await evaluate(`globe._readDepthAtPixel(${x},${y})`);
            assert(depth > 0 && depth <= 1, `${name}: real reversed depth at cursor`);
            if (['orbit','tilted','minimum'].includes(name)) {
                const screenshot = await cdp.send('Page.captureScreenshot', {format:'png'});
                await fs.writeFile(path.join(output,`${name}.png`),Buffer.from(screenshot.data,'base64'));
            }

            await reset({lon,lat,alt,pitch});
            const center = await evaluate('globe.screenToCartographic(640,360)'), middle = [];
            const middleInitial = await evaluate('[...globe.camera.getDirection(),...globe.camera.getUp(),...globe.camera.getRight()]');
            assert(center, `${name}: center pivot`);
            await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',x:640,y:360,button:'middle',buttons:4,clickCount:1});
            for (let i = 1; i <= 8; i++) {
                await evaluate('window.startFrame=globe._frameCount');
                await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:640+4*i,y:360+3*i,button:'middle',buttons:4});
                await waitFor('globe._frameCount>startFrame+1');
                middle.push(await sample(center,640,360));
            }
            await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',x:672,y:384,button:'middle',buttons:0,clickCount:1});
            // At nadir the vertical component can be constrained; the full basis still records horizontal rotation.
            assert(Math.hypot(...middle.at(-1).basis.map((v,i)=>v-middleInitial[i]))>0.001, 'middle button rotates the camera basis');
            report.scenes.push({name,initial,cursor:[x,y],anchor,entries,reversed,depth,center,middleInitial,middle});
            console.log(`${name}: ${count+8} wheel and 8 middle steps; max drift ${Math.max(...entries.concat(reversed,middle).map(item=>item.drift))}px`);
        }

        // Cesium tilt3DOnEllipsoid uses a grazing pivot when the center ray sees the horizon.
        // At low altitude it switches to look3D instead of rotating around a guessed ground point.
        for (const [name, alt] of [['horizon-high', 20_000_000], ['horizon-low', 1_000]]) {
            await reset({lon:116.3974,lat:39.9093,alt,pitch:0});
            assert.equal(await evaluate('globe.screenToCartographic(640,360)'), null, `${name}: center sees sky`);
            const before = await evaluate('[...globe.camera.getDirection(),...globe.camera.getUp(),...globe.camera.getRight()]');
            await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',x:640,y:360,button:'middle',buttons:4,clickCount:1});
            await evaluate('window.startFrame=globe._frameCount');
            await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:676,y:392,button:'middle',buttons:4});
            await waitFor('globe._frameCount>startFrame+1');
            const result = await evaluate('({position:globe.getCameraPosition(),basis:[...globe.camera.getDirection(),...globe.camera.getUp(),...globe.camera.getRight()]})');
            await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',x:676,y:392,button:'middle',buttons:0,clickCount:1});
            assert(Object.values(result.position).every(Number.isFinite), `${name}: finite camera`);
            assert(result.basis.every(Number.isFinite), `${name}: finite basis`);
            assert(Math.hypot(...result.basis.map((v,i)=>v-before[i]))>0.001, `${name}: middle drag changes basis`);
            report[name] = result;
            console.log(`${name}: middle drag changed the camera basis`);
        }

        // A large near-surface tilt must not rotate the ECEF eye below the collision floor.
        await reset({lon:116.3974,lat:39.9093,alt:1_000,pitch:-90});
        const undergroundInitial = await evaluate('({position:globe.getCameraPosition(),min:globe.camera.effectiveMinAltitude})');
        await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',x:640,y:360,button:'middle',buttons:4,clickCount:1});
        for (let i = 1; i <= 10; i++) {
            await evaluate('window.startFrame=globe._frameCount');
            await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:640+10*i,y:360-8*i,button:'middle',buttons:4});
            await waitFor('globe._frameCount>startFrame+1');
            const position = await evaluate('globe.getCameraPosition()');
            assert(position.alt >= undergroundInitial.min - 0.01, `near-surface tilt step ${i}: camera below collision floor`);
        }
        await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',x:740,y:280,button:'middle',buttons:0,clickCount:1});
        report.nearSurfaceTilt = await evaluate('({position:globe.getCameraPosition(),min:globe.camera.effectiveMinAltitude})');
        assert(report.nearSurfaceTilt.position.alt >= report.nearSurfaceTilt.min - 0.01, 'near-surface tilt remains above collision floor');
        const terrainOrientation = await evaluate('({orientation:globe.camera.getOrientation(),basis:[...globe.camera.getDirection(),...globe.camera.getUp(),...globe.camera.getRight()]})');
        assert(Object.values(terrainOrientation.orientation).every(Number.isFinite), 'near-surface tilt orientation remains finite');
        assert(terrainOrientation.basis.every(Number.isFinite), 'near-surface tilt basis remains finite');
        // Cesium terrain tilt keeps the basis aligned to the fixed pivot's up axis;
        // the camera may move a few milliradians away from that pivot's geodetic frame.
        assert(Math.abs(terrainOrientation.orientation.roll) < 0.01, `near-surface tilt keeps roll constrained: ${terrainOrientation.orientation.roll}`);
        console.log('near-surface tilt: camera remained above the collision floor');

        // Left drag uses the Cesium trackball axis so the grabbed surface point follows the cursor.
        await reset({lon:116.3974,lat:39.9093,alt:2_000_000,pitch:-45});
        const dragStart = {x:520,y:350}, dragAnchor = await evaluate(`globe.screenToCartographic(${dragStart.x},${dragStart.y})`);
        assert(dragAnchor, 'left drag start surface anchor');
        await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',x:dragStart.x,y:dragStart.y,button:'left',buttons:1,clickCount:1});
        const leftDrag = [];
        for (let i = 1; i <= 12; i++) {
            const x = dragStart.x + 8 * i, y = dragStart.y + 4 * i;
            await evaluate('window.startFrame=globe._frameCount');
            await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x,y,button:'left',buttons:1});
            await waitFor('globe._frameCount>startFrame+1');
            const screen = await evaluate(`globe.cartographicToScreen(...${JSON.stringify(dragAnchor)})`);
            assert(screen, `left drag step ${i}: anchor remains visible`);
            const drift = Math.hypot(screen[0] - x, screen[1] - y);
            assert(drift < 0.5, `left drag step ${i}: anchor drift ${drift}px`);
            leftDrag.push({i,x,y,screen,drift});
        }
        await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',x:dragStart.x+96,y:dragStart.y+48,button:'left',buttons:0,clickCount:1});
        report.leftDrag = {anchor:dragAnchor,steps:leftDrag};
        console.log(`left drag: max anchor drift ${Math.max(...leftDrag.map(item=>item.drift))}px`);

        // Centered wheel zoom is a pure range change and must preserve all orientation angles.
        await reset({lon:116.3974,lat:39.9093,alt:2_000_000,pitch:-90});
        const zoomOrientationBefore = await evaluate('globe.camera.getOrientation()');
        for (let i = 0; i < 8; i++) await wheel(640,360,-30);
        const zoomOrientationAfter = await evaluate('globe.camera.getOrientation()');
        assert(Math.abs(zoomOrientationAfter.bearing - zoomOrientationBefore.bearing) < 1e-8, 'center wheel changes bearing');
        assert(Math.abs(zoomOrientationAfter.pitch - zoomOrientationBefore.pitch) < 1e-8, 'center wheel changes pitch');
        assert(Math.abs(zoomOrientationAfter.roll - zoomOrientationBefore.roll) < 1e-8, 'center wheel changes roll');
        report.zoomOrientation = {before:zoomOrientationBefore,after:zoomOrientationAfter};
        console.log('center wheel: orientation remained unchanged');

        // An oblique center zoom must keep the picked surface point centered as well.
        // This catches the Cesium SCENE3D path that restores HPR after moving the eye;
        // without the anchor correction the globe visibly slides/rotates under the cursor.
        await evaluate("globe.setCameraPosition({lon:116.3974,lat:39.9093,alt:2000000,bearing:20,pitch:-45,roll:0}); window.startFrame=globe._frameCount");
        await waitFor('globe._frameCount>startFrame+5');
        await clearAnchor(640,360);
        const obliqueAnchor = await evaluate('globe.screenToCartographic(640,360)');
        assert(obliqueAnchor, 'oblique center zoom surface anchor');
        const obliqueOrientationBefore = await evaluate('globe.camera.getOrientation()');
        for (let i = 0; i < 3; i++) await wheel(640,360,-40);
        const obliqueOrientationAfter = await evaluate('globe.camera.getOrientation()');
        const obliqueScreen = await evaluate(`globe.cartographicToScreen(...${JSON.stringify(obliqueAnchor)})`);
        assert(obliqueScreen && Math.hypot(obliqueScreen[0]-640,obliqueScreen[1]-360) < 0.01,
            `oblique center anchor drift ${JSON.stringify(obliqueScreen)}`);
        assert(Math.abs(obliqueOrientationAfter.bearing-obliqueOrientationBefore.bearing) < 1e-8,
            'oblique center wheel changes bearing');
        assert(Math.abs(obliqueOrientationAfter.pitch-obliqueOrientationBefore.pitch) < 1e-8,
            'oblique center wheel changes pitch');
        assert(Math.abs(obliqueOrientationAfter.roll-obliqueOrientationBefore.roll) < 1e-8,
            'oblique center wheel changes roll');
        report.obliqueZoom = {anchor:obliqueAnchor,screen:obliqueScreen,before:obliqueOrientationBefore,after:obliqueOrientationAfter};
        console.log('oblique center wheel: anchor and orientation remained unchanged');

        // A moved cursor starts a fresh anchor without requiring a mouse button reset.
        await reset({lon:116.3974,lat:39.9093,alt:2000000,pitch:-90});
        await clearAnchor(800,400);
        await wheel(800,400,-30);
        const changed = await evaluate('globe.screenToCartographic(560,320)');
        await wheel(560,320,-30);
        report.changedCursor = await sample(changed,560,320);
        // Sky must clear the old anchor and use the established view-direction fallback.
        await reset({lon:116.3974,lat:39.9093,alt:20000000,pitch:-90});
        assert.equal(await evaluate('globe.screenToCartographic(10,10)'), null);
        const skyBefore = await evaluate('globe.getCameraPosition()');
        await wheel(10,10,-30);
        report.sky = await evaluate('({position:globe.getCameraPosition(),anchor:globe._interactionState.useZoomWorldPosition})');
        report.sky.depth = await evaluate('globe._readDepthAtPixel(10,10)');
        report.sky.rawDepth = await evaluate(`(async () => {
            const {resources,depthHandle}=globe._gpuRefs;
            return new Float32Array(await resources.uploader.readbackTexture(depthHandle,10,10,1,1))[0];
        })()`);
        assert.equal(report.sky.anchor,false);
        assert.equal(report.sky.depth,null);
        assert.equal(report.sky.rawDepth,0);
        assert(report.sky.position.alt < skyBefore.alt-1);
        report.gpuErrors = await evaluate('window.gpuErrors');
        report.errors = cdp.errors;
        assert.deepEqual(report.gpuErrors,[]);
        assert.deepEqual(report.errors,[]);
        await fs.writeFile(path.join(output,'verified.json'),JSON.stringify(report,null,2));
    } catch (error) {
        await fs.writeFile(path.join(output,'failure.json'),JSON.stringify({report,error:String(error),errors:cdp.errors},null,2));
        throw error;
    } finally {
        await evaluate('globe.remove()').catch(()=>{});
        cdp.close();
        await fetch(`${endpoint}/json/close/${target.id}`);
    }
}
main().catch(error => { console.error(error); process.exitCode=1; });
