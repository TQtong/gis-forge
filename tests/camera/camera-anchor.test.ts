import { describe, expect, it } from 'vitest';
import { createCamera3D, createCameraAnchorConstraint, type Camera3D } from '../../src/packages/camera-3d/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { screenToGlobe } from '../../src/packages/globe/src/globe-tile-mesh.ts';
import { geodeticToECEF } from '../../src/packages/core/src/geo/ellipsoid.ts';

const viewport = { width:1280, height:720, physicalWidth:1280, physicalHeight:720, pixelRatio:1 };

/** Project through the production finite Reversed-Z matrix, independently of the constraint solver. */
function project(camera: Camera3D, point: Float64Array): number[] {
    const globe = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
    const m = globe.vpMatrix, p = camera.getPositionECEF();
    const x = point[0] - p[0], y = point[1] - p[1], z = point[2] - p[2];
    const w = m[3]*x + m[7]*y + m[11]*z + m[15];
    return [(1 + (m[0]*x + m[4]*y + m[8]*z + m[12])/w)*640,
        (1 - (m[1]*x + m[5]*y + m[9]*z + m[13])/w)*360];
}

/** Pick a real ellipsoid anchor using the production inverse projection. */
function pick(camera: Camera3D, x = 760, y = 400): Float64Array {
    const globe = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
    const hit = screenToGlobe(x, y, globe.inverseVP_ECEF, 1280, 720);
    expect(hit).not.toBeNull();
    return geodeticToECEF(new Float64Array(3), hit![0]*Math.PI/180, hit![1]*Math.PI/180, 0);
}

/** Require a finite orthonormal camera after repeated corrections. */
function expectOrthonormal(camera: Camera3D): void {
    const basis = [camera.getDirection(), camera.getUp(), camera.getRight()];
    for (let i = 0; i < 3; i++) {
        expect(Math.hypot(...basis[i])).toBeCloseTo(1, 12);
        const next = basis[(i + 1) % 3];
        expect(basis[i].reduce((sum, v, j) => sum + v*next[j], 0)).toBeCloseTo(0, 12);
    }
}

describe('Camera3D screen anchor constraint', () => {
    it.each([
        [116.3974,39.9093,2000000,-90], [116.3974,39.9093,1000,-90],
        [116.3974,39.9093,1000,-30], [116.3974,39.9093,20000000,-90],
        [0,89.99,2000000,-90], [179.999,0,2000000,-90],
    ])('preserves the projected point through 24 movements at %j', (lon,lat,alt,pitch) => {
        const camera = createCamera3D({position:{lon,lat,alt}, pitch:pitch*Math.PI/180});
        const point = pick(camera, 670, 370), before = project(camera, point);
        const constraint = createCameraAnchorConstraint(camera);
        for (let i = 0; i < 24; i++) {
            expect(constraint.capture(point)).toBe(true);
            camera.rotate(camera.getUp(), 0.001);
            camera.zoomIn(camera.getPosition().alt * (i%2 ? -0.08 : 0.08));
            const position = camera.getPositionECEF().slice();
            expect(constraint.restore()).toBe(true);
            expect(camera.getPositionECEF()).toEqual(position);
            const actual = project(camera, point);
            expect(Math.hypot(actual[0]-before[0], actual[1]-before[1])).toBeLessThan(0.00001);
            expectOrthonormal(camera);
        }
        camera.destroy();
    });

    it.each(['minimum', 'maximum'] as const)('respects the final %s altitude correction', bound => {
        const camera = createCamera3D({position:{lon:116,lat:40,alt:1000}, pitch:-Math.PI/6,
            minimumZoomDistance:900, maximumZoomDistance:1100});
        const point = pick(camera), before = project(camera, point);
        const constraint = createCameraAnchorConstraint(camera);
        expect(constraint.capture(point)).toBe(true);
        camera.zoomIn(bound === 'minimum' ? 1500 : -1500);
        const position = camera.getPositionECEF().slice();
        expect(constraint.restore()).toBe(true);
        expect(camera.getPositionECEF()).toEqual(position);
        expect(camera.getPosition().alt).toBeCloseTo(bound === 'minimum' ? 900 : 1100, 5);
        const actual = project(camera, point);
        expect(Math.hypot(actual[0]-before[0], actual[1]-before[1])).toBeLessThan(0.00001);
        camera.destroy();
    });

    it('copies borrowed picking storage and consumes each capture exactly once', () => {
        const camera = createCamera3D({position:{lon:0,lat:0,alt:2000000}, pitch:-Math.PI/2});
        const point = pick(camera), saved = point.slice(), before = project(camera, point);
        const constraint = createCameraAnchorConstraint(camera);
        expect(constraint.restore()).toBe(false);
        expect(constraint.capture(point)).toBe(true);
        point.fill(NaN);
        camera.zoomIn(100000);
        expect(constraint.restore()).toBe(true);
        expect(project(camera, saved)[0]).toBeCloseTo(before[0], 8);
        expect(project(camera, saved)[1]).toBeCloseTo(before[1], 8);
        expect(constraint.restore()).toBe(false);
        camera.destroy();
    });

    it('clears stale captures on sky, invalid, coincident, or behind-camera targets', () => {
        const camera = createCamera3D({position:{lon:0,lat:0,alt:2000000}, pitch:-Math.PI/2});
        const point = pick(camera), constraint = createCameraAnchorConstraint(camera);
        const behind = camera.getPositionECEF().map((v,i) => v - camera.getDirection()[i]*100);
        for (const bad of [null, new Float64Array(2), new Float64Array([NaN,0,0]),
            new Float64Array([Infinity,0,0]), camera.getPositionECEF().slice(), behind]) {
            expect(constraint.capture(point)).toBe(true);
            const before = camera.getDirection().slice();
            expect(constraint.capture(bad)).toBe(false);
            expect(constraint.restore()).toBe(false);
            expect(camera.getDirection()).toEqual(before);
        }
        camera.destroy();
    });

    it('handles coincident and exactly opposite rays without NaN or position changes', () => {
        const camera = createCamera3D({position:{lon:0,lat:0,alt:2000000}, pitch:-Math.PI/2});
        const constraint = createCameraAnchorConstraint(camera), position = camera.getPositionECEF().slice();
        const point = new Float64Array([position[0]-10, position[1], position[2]]);
        expect(constraint.capture(point)).toBe(true);
        camera.getPositionECEF().set(point);
        expect(constraint.restore()).toBe(false);
        camera.getPositionECEF().set(position);
        expect(constraint.capture(point)).toBe(true);
        camera.getPositionECEF()[0] -= 20;
        const finalPosition = camera.getPositionECEF().slice();
        expect(constraint.restore()).toBe(true);
        expect(camera.getPositionECEF()).toEqual(finalPosition);
        expect(camera.getDirection()[0]).toBeCloseTo(1, 12);
        expectOrthonormal(camera);
        camera.destroy();
    });

    it('keeps two interleaved camera constraints independent', () => {
        const cameras = [createCamera3D({position:{lon:0,lat:40,alt:2000000},pitch:-Math.PI/2}),
            createCamera3D({position:{lon:120,lat:-40,alt:5000000},pitch:-Math.PI/2})];
        const points = cameras.map(camera => pick(camera));
        const screens = cameras.map((camera,i) => project(camera, points[i]));
        const constraints = cameras.map(createCameraAnchorConstraint);
        cameras.forEach((camera,i) => { expect(constraints[i].capture(points[i])).toBe(true); camera.zoomIn(100000); });
        for (const i of [1,0]) {
            expect(constraints[i].restore()).toBe(true);
            expect(project(cameras[i],points[i])[0]).toBeCloseTo(screens[i][0],8);
            expect(project(cameras[i],points[i])[1]).toBeCloseTo(screens[i][1],8);
            cameras[i].destroy();
        }
    });
});
