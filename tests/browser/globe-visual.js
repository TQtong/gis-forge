/**
 * Freeze the 64th submitted Globe frame after source, tiles and camera remain stable for 500 ms.
 * This test-only wrapper observes the existing renderer; it does not replace any draw or pixel.
 * @param globe - Ready production Globe3D; clock and camera animations must be paused.
 * @returns Observable capture status and exact source/resource snapshot.
 */
export function beginGlobeVisualCapture(globe) {
    const state = {status:'waiting',startedAt:performance.now(),quietSince:0,signature:'',captureFrame:0,resets:0};
    const render = globe._renderFrame;
    globe._renderFrame = function (dt) {
        const before = globe._frameCount;
        render.call(globe,dt);
        if (globe._frameCount === before) return;
        const tiles = Array.from(globe._tileState.tileCache,([key,tile])=>({key,loading:tile.loading,
            ready:tile.textureReady,error:tile.loadError}));
        const source = globe._tileState.tileSource;
        const current = {tiles,source:source?{url:source.urlTemplate,tmsFlipY:source.tmsFlipY,scheme:source.scheme.name}:null,
            position:globe.getCameraPosition(),width:globe._gpuRefs.depthW,height:globe._gpuRefs.depthH};
        const ready = globe._tileState.imageryEnabled && tiles.length>0 &&
            tiles.every(tile=>tile.ready&&!tile.loading&&!tile.error);
        const signature = JSON.stringify(current), now = performance.now();
        // Changes invalidate both the quiet interval and the frame sequence, including source switches.
        if (!ready || signature!==state.signature) {
            state.status='waiting';state.quietSince=now;state.signature=signature;state.captureFrame=0;state.resets++;
            return;
        }
        if (state.status==='waiting') {
            if(now-state.quietSince<500)return;
            state.status='capturing';state.captureFrame=0;state.readyAt=now;return;
        }
        if (++state.captureFrame!==64) return;
        state.status='ready';state.completedAt=now;state.resources=current;state.submittedFrame=globe._frameCount;
        // _renderFrame returns after submit, while the next RAF has already been scheduled.
        cancelAnimationFrame(globe._rafId);globe._rafId=0;globe._renderFrame=render;
    };
    // The preceding capture may have paused the renderer. Never start a second concurrent loop.
    if (!globe._rafId) globe._startFrameLoop();
    return state;
}
