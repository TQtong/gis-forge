/**
 * Capture the production planar renderer's 64th frame after imagery and terrain settle.
 * This fixture only controls scheduling; it never replaces geometry, shaders or pixel output.
 * @param map - Ready Map25D instance used by terrain25d.html.
 * @returns Observable readiness status, populated with the final resource snapshots.
 */
export function beginPlanarVisualCapture(map) {
  const state={status:'waiting',startedAt:performance.now(),quietSince:0,signature:'',captureFrame:0,resets:0};
  const snapshot=()=>({terrain:map._layerInstances.get('terrain').getData(),imagery:map._layerInstances.get('imagery').getData(),
    targetElevation:map._cameraState.targetElevation,altitude:map._cameraState.altitude});
  const onFrame=()=>{
    const current=snapshot(),signature=JSON.stringify(current),now=performance.now();
    const ready=current.terrain.providerReady&&current.terrain.loadingCount===0&&current.imagery.loadingCount===0&&current.imagery.visibleCount>0;
    // A resource or camera-height change invalidates both the quiet interval and the capture sequence.
    if(!ready||signature!==state.signature){state.status='waiting';state.quietSince=now;state.signature=signature;state.captureFrame=0;state.resets++;return;}
    if(state.status==='waiting'){
      // The fixture uses 300 ms imagery fading and 250 ms terrain transitions; wait beyond both.
      if(now-state.quietSince<500)return;state.status='capturing';state.captureFrame=0;state.readyAt=now;return;
    }
    if(++state.captureFrame!==64)return;
    state.status='ready';state.completedAt=now;state.resources=current;
    // postrender follows queue.submit; cancel only the next animation frame, keeping this submitted image.
    map._stopFrameLoop();map.off('postrender',onFrame);
  };
  map.on('postrender',onFrame);map._startFrameLoop();return state;
}
