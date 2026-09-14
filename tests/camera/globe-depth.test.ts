import { describe, expect, it } from 'vitest';
import { createCamera3D } from '../../src/packages/camera-3d/src/Camera3D.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { computeGlobeClipPlanes } from '../../src/packages/core/src/geo/globe-depth.ts';
import { screenToGlobe, coveringTilesGlobe } from '../../src/packages/globe/src/globe-tile-mesh.ts';
import type { Viewport } from '../../src/packages/core/src/types/viewport.ts';

const viewport: Viewport = { width:1280, height:720, physicalWidth:1280, physicalHeight:720, pixelRatio:1 };

/**
 * Project an independent view/ray point to WebGPU depth.
 * @param matrix Column-major view-projection matrix.
 * @param x Point X in the matrix input space.
 * @param y Point Y in the matrix input space.
 * @param z Point Z in the matrix input space.
 * @returns Homogeneous depth after perspective division.
 * @example depthAt(projection, 0, 0, -near)
 */
function depthAt(matrix: ArrayLike<number>, x: number, y: number, z: number): number {
  return (matrix[2]*x + matrix[6]*y + matrix[10]*z + matrix[14]) /
    (matrix[3]*x + matrix[7]*y + matrix[11]*z + matrix[15]);
}

describe('public and rendering globe depth agree', () => {
  it.each([10, 1000, 2000000, 20000000])('uses the same reversed near/far at altitude %s', alt => {
    const camera = createCamera3D({position:{lon:116.3974,lat:39.9093,alt},bearing:0,pitch:-Math.PI/2});
    const state = camera.update(0,viewport);
    const globe = computeGlobeCamera(camera,state,viewport);
    const [near,far] = computeGlobeClipPlanes(new Float64Array(3),state.altitude);
    expect(depthAt(state.projectionMatrix,0,0,-near)).toBeCloseTo(1,6);
    expect(depthAt(state.projectionMatrix,0,0,-far)).toBeCloseTo(0,6);
    const direction = camera.getDirection();
    expect(depthAt(globe.vpMatrix,direction[0]*near,direction[1]*near,direction[2]*near)).toBeCloseTo(1,9);
    expect(depthAt(globe.vpMatrix,direction[0]*far,direction[1]*far,direction[2]*far)).toBeCloseTo(0,9);
    camera.destroy();
  });

  it.each([[116.3974,39.9093],[179.999,0],[-179.999,0],[0,89.99],[0,-89.99]])(
    'keeps a nadir picking ray and tile coverage at %j', (lon,lat) => {
      const camera = createCamera3D({position:{lon,lat,alt:2000000},bearing:0,pitch:-Math.PI/2});
      const state = camera.update(0,viewport);
      const globe = computeGlobeCamera(camera,state,viewport);
      const hit = screenToGlobe(640,360,globe.inverseVP_ECEF,1280,720);
      expect(hit).not.toBeNull();
      expect(hit![0]).toBeCloseTo(lon,4);
      expect(hit![1]).toBeCloseTo(lat,4);
      expect(coveringTilesGlobe(globe).length).toBeGreaterThan(0);
      camera.destroy();
    },
  );

  it.each([
    [NaN, 360, 1280, 720], [640, Infinity, 1280, 720],
    [640, 360, 0, 720], [640, 360, 1280, 0],
    [640, 360, -1, 720], [640, 360, 1280, NaN],
  ])('rejects invalid screen or viewport inputs %j', (x,y,width,height) => {
    const camera = createCamera3D({position:{lon:0,lat:0,alt:1000},bearing:0,pitch:-Math.PI/2});
    const globe = computeGlobeCamera(camera,camera.update(0,viewport),viewport);
    expect(screenToGlobe(x,y,globe.inverseVP_ECEF,width,height)).toBeNull();
    camera.destroy();
  });

  it.each([new Float64Array(15), new Float64Array(16), new Float64Array(16).fill(NaN)])(
    'rejects missing or singular inverse matrices', matrix => {
      expect(screenToGlobe(640,360,matrix,1280,720)).toBeNull();
    },
  );
});
