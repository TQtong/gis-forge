import { describe, expect, it, vi } from 'vitest';
import { createCamera3D, type Camera3D } from '../../src/packages/camera-3d/src/index.ts';
import { geodeticToECEF } from '../../src/packages/core/src/geo/ellipsoid.ts';
import { createTileSource, Geographic, WebMercator, tileUrl } from '../../src/packages/core/src/geo/index.ts';
import type { Viewport } from '../../src/packages/core/src/index.ts';
import { coveringTilesGlobe, screenToGlobe, writeGlobeImageryRegion, globeToScreen } from '../../src/packages/globe/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { createGlobeMouseHandlers } from '../../src/packages/preset-3d/src/globe-interaction.ts';
import type { GlobeInteractionState } from '../../src/packages/preset-3d/src/globe-types.ts';

const viewport: Viewport = {
  width: 1280, height: 720, physicalWidth: 1280, physicalHeight: 720, pixelRatio: 1,
};
const radians = Math.PI / 180;

/**
 * Exercise the real wheel handler using CSS coordinates and the current camera's ellipsoid pick.
 * @param camera Live camera with its collision and orientation state.
 * @returns Function applying one wheel delta in CSS pixels.
 * @example const wheel = createWheel(camera); wheel(-120);
 */
function createWheel(camera: Camera3D): (deltaY: number, x?: number, y?: number) => void {
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0 }) } as HTMLCanvasElement;
  const state: GlobeInteractionState = {
    isDragging: false, dragButton: -1, orbitPivot: null, orbitDistance: 0, orbitBearing: 0, orbitPitch: 0,
    orbitENU: null, orbitPivotLngRad: 0, orbitPivotLatRad: 0, spinStartScreenX: 0, spinStartScreenY: 0,
    spinLastScreenX: 0, spinLastScreenY: 0, spinStartECEF: null, spinning: false, rotating: false, looking: false,
    tiltLastScreenX: 0, tiltLastScreenY: 0, tiltStartScreenX: 0, tiltStartScreenY: 0, tiltCenter: null,
    tiltOnEllipsoid: false, zoomMouseStartX: -1, zoomMouseStartY: -1, zoomWorldPosition: null,
    useZoomWorldPosition: false, zoomingOnVector: false, rotatingZoom: false,
  };
  const handlers = createGlobeMouseHandlers(camera, { enableRotate: true, enableZoom: true, enableTilt: true },
    state, { isDestroyed: () => false }, (sx, sy) => {
      const frame = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
      const hit = screenToGlobe(sx, sy, frame.inverseVP_ECEF, viewport.width, viewport.height);
      return hit && geodeticToECEF(new Float64Array(3), hit[0] * radians, hit[1] * radians, 0);
    }, () => viewport, canvas);
  return (deltaY, clientX = 640, clientY = 360) => handlers.onWheel({
    deltaY, clientX, clientY, preventDefault: vi.fn(),
  } as unknown as WheelEvent);
}

describe('globe imagery and wheel constraints', () => {
  it.each([0, 2, 17])('holds the 100 m floor with maximum imagery level %s', maximumLevel => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 100 }, pitch: -Math.PI / 2, minimumZoomDistance: 100,
    });
    try {
      const frame = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
      const tiles = coveringTilesGlobe(frame, Geographic);
      const source = createTileSource({
        scheme: Geographic, urlTemplate: '/{z}/{x}/{y}.jpg', maxZoom: maximumLevel, tmsFlipY: true,
      });

      // Even when source imagery stops at the root the same near-camera geometry must remain.
      expect(tiles.length).toBeGreaterThan(0);
      expect(tiles[0].z).toBeGreaterThan(2);
      const address = { x: 0, y: 0, z: 0 }, uv = new Float32Array(4);
      const requests = new Set<string>();
      for (const tile of tiles) {
        const native = writeGlobeImageryRegion(address, uv, tile, Math.min(tile.z, source.maxZoom));
        expect(native).not.toBeNull();
        expect(native!.z).toBeLessThanOrEqual(source.maxZoom);
        requests.add(tileUrl(source, native!.z, native!.x, native!.y));
      }
      if (maximumLevel === 2) expect([...requests]).toEqual(['/2/6/2.jpg']);
      if (maximumLevel === 0) expect([...requests]).toEqual(['/0/1/0.jpg']);
      const wheel = createWheel(camera);
      wheel(-120);
      expect(camera.getPosition().alt).toBeCloseTo(100, 5);
      expect(camera.effectiveMinAltitude).toEqual(100);
      wheel(120);
      expect(camera.getPosition().alt).toBeGreaterThan(100);
    } finally {
      camera.destroy();
    }
  });

  it.each([0.25, 1, 100])('keeps small positive clearances and clamps a large step to %s m', floor => {
    const camera = createCamera3D({
      position: { lon: 0, lat: 0, alt: floor + 0.5 }, pitch: -Math.PI / 2, minimumZoomDistance: floor,
    });
    try {
      const wheel = createWheel(camera);
      expect(camera.effectiveMinAltitude).toBe(floor);
      wheel(-120);
      expect(camera.getPosition().alt).toBeCloseTo(floor, 6);
      wheel(-120);
      expect(camera.getPosition().alt).toBeCloseTo(floor, 6);
    } finally {
      camera.destroy();
    }
  });

  it('never reverses a forward step when the newly supplied collision floor exceeds the current altitude', () => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 100 }, pitch: -Math.PI / 2, minimumZoomDistance: 100,
    });
    try {
      camera.setMinAltitudeAboveTerrain(720.39);
      const wheel = createWheel(camera);
      wheel(-120);
      expect(camera.getPosition().alt).toBeCloseTo(100, 5);
    } finally {
      camera.destroy();
    }
  });

  it('maintains the off-centre anchor while reaching the configured floor on a tilted camera', () => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 1000 }, pitch: -Math.PI / 6, minimumZoomDistance: 100,
    });
    try {
      const start = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
      const anchor = screenToGlobe(820, 400, start.inverseVP_ECEF, viewport.width, viewport.height);
      expect(anchor).not.toBeNull();
      const wheel = createWheel(camera);
      let previous = camera.getPosition().alt;
      for (let i = 0; i < 40; i++) {
        wheel(-30, 820, 400);
        const current = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
        expect(current.altitude).toBeLessThanOrEqual(previous + 1e-6);
        expect(current.altitude).toBeGreaterThanOrEqual(100 - 1e-6);
        const screen = globeToScreen(anchor![0], anchor![1], 0, current);
        expect(screen?.[0]).toBeCloseTo(820, 2);
        expect(screen?.[1]).toBeCloseTo(400, 2);
        previous = current.altitude;
      }
      expect(previous).toBeCloseTo(100, 2);
    } finally {
      camera.destroy();
    }
  });

  it('maps a mesh to its native UV quadrant and a coarser fallback without mutating the mesh', () => {
    const tile = { x: 27, y: 5, z: 4, schemeId: Geographic.id, distToCamera: 0, key: '4/27/5' };
    const address = { x: 0, y: 0, z: 0 }, uv = new Float32Array(4);
    expect(writeGlobeImageryRegion(address, uv, tile, 2)).toEqual({ x: 6, y: 1, z: 2 });
    expect([...uv]).toEqual([0.75, 0.25, 0.25, 0.25]);
    expect(writeGlobeImageryRegion(address, uv, tile, 1)).toEqual({ x: 3, y: 0, z: 1 });
    expect([...uv]).toEqual([0.375, 0.625, 0.125, 0.125]);
    expect(writeGlobeImageryRegion(address, uv, tile, 4)).toEqual({ x: 27, y: 5, z: 4 });
    expect([...uv]).toEqual([0, 0, 1, 1]);
    expect(writeGlobeImageryRegion(address, uv, tile, 5)).toBeNull();
    expect(writeGlobeImageryRegion(address, uv, tile, NaN)).toBeNull();
    expect(writeGlobeImageryRegion(address, new Float32Array(3), tile, 2)).toBeNull();
    const end = { ...tile, schemeId: WebMercator.id, x: 2 ** 24 - 1, z: 24, y: 0 };
    expect(writeGlobeImageryRegion(address, uv, end, 0)).toEqual({ x: 0, y: 0, z: 0 });
    expect(uv[0] + uv[2]).toBe(1);
  });
});
