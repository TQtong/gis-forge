import { describe, expect, it } from 'vitest';

import { createCamera3D } from '../../src/packages/camera-3d/src/Camera3D.ts';
import { geodeticToECEF } from '../../src/packages/core/src/geo/ellipsoid.ts';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function expectAngleDeg(actualRad: number, expectedDeg: number, precision = 5): void {
  expect(actualRad * RAD2DEG).toBeCloseTo(expectedDeg, precision);
}

describe('Camera3D orientation contract', () => {
  it.each([-135, -45, 0, 45, 180])('applies and reports roll %s without changing the eye or viewing direction', degrees => {
    const camera = createCamera3D({ position: { lon: 12, lat: 38, alt: 1000000 } });
    camera.setOrientation(.4, -.6, 0);
    const eye = camera.getPositionECEF().slice(), direction = camera.getDirection().slice();
    const up = camera.getUp().slice(), right = camera.getRight().slice(), angle = degrees * DEG2RAD;
    camera.setOrientation(.4, -.6, angle);
    for (let i = 0; i < 3; i++) {
      expect(camera.getPositionECEF()[i]).toBe(eye[i]); expect(camera.getDirection()[i]).toBeCloseTo(direction[i], 13);
      // Positive roll rotates up toward -right under the existing Camera.look convention.
      expect(camera.getUp()[i]).toBeCloseTo(up[i] * Math.cos(angle) - right[i] * Math.sin(angle), 13);
    }
    const orientation = camera.getOrientation();
    expect(Math.sin(orientation.roll)).toBeCloseTo(Math.sin(angle), 12);
    expect(Math.cos(orientation.roll)).toBeCloseTo(Math.cos(angle), 12);
    const state = camera.update(0, { width: 800, height: 600, physicalWidth: 800, physicalHeight: 600, pixelRatio: 1 });
    expect(state.roll).toBeCloseTo(orientation.roll, 12);
  });
  it.each([-90, 0, 90])('round-trips roll for vertical and horizon views at latitude %s', latitude => {
    const camera = createCamera3D({ position: { lon: 47, lat: latitude, alt: 1000000 } });
    for (const pitch of [-Math.PI / 2, 0, Math.PI / 2]) {
      camera.setOrientation(.7, pitch, -.9); const before = camera.getUp().slice();
      const result = camera.getOrientation(); expect(result.roll).toBeCloseTo(-.9, 9);
      camera.setOrientation(result.bearing, result.pitch, result.roll);
      for (let i = 0; i < 3; i++) expect(camera.getUp()[i]).toBeCloseTo(before[i], 7);
    }
  });
  it('rejects nonfinite angles before changing orientation', () => {
    const camera = createCamera3D({ position: { lon: 0, lat: 0, alt: 1000 } }), before = camera.getUp().slice();
    expect(() => camera.setOrientation(0, -.5, NaN)).toThrow();
    expect(() => camera.setOrientation(Infinity, -.5, 0)).toThrow();
    expect(camera.getUp()).toEqual(before);
  });
  it('reports nadir as pitch -90 and preserves the configured bearing', () => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 20_000_000 },
      bearing: 0,
      pitch: -90 * DEG2RAD,
    });

    const orientation = camera.getOrientation();
    expectAngleDeg(orientation.pitch, -90);
    expectAngleDeg(orientation.bearing, 0);
  });

  it('setting bearing and pitch does not move the camera position', () => {
    const camera = createCamera3D({
      position: { lon: 12.5, lat: 48.25, alt: 750_000 },
      bearing: 30 * DEG2RAD,
      pitch: -45 * DEG2RAD,
    });

    const position = camera.getPosition();
    const orientation = camera.getOrientation();

    expect(position.lon).toBeCloseTo(12.5, 8);
    expect(position.lat).toBeCloseTo(48.25, 8);
    expect(position.alt).toBeCloseTo(750_000, 4);
    expectAngleDeg(orientation.bearing, 30);
    expectAngleDeg(orientation.pitch, -45);
  });

  it('setOrientation changes only orientation and CameraState exposes the same values', () => {
    const camera = createCamera3D({
      position: { lon: -73.9857, lat: 40.7484, alt: 120_000 },
      bearing: 0,
      pitch: -90 * DEG2RAD,
    });
    const before = camera.getPositionECEF().slice();

    camera.setOrientation(125 * DEG2RAD, -35 * DEG2RAD, 0);

    const after = camera.getPositionECEF();
    expect(Array.from(after)).toEqual(Array.from(before));

    const orientation = camera.getOrientation();
    expectAngleDeg(orientation.bearing, 125);
    expectAngleDeg(orientation.pitch, -35);

    const state = camera.update(0, {
      width: 1280,
      height: 720,
      physicalWidth: 1280,
      physicalHeight: 720,
      pixelRatio: 1,
    });
    expectAngleDeg(state.bearing, 125);
    expectAngleDeg(state.pitch, -35);
  });

  it('places a negative-pitch lookAt camera above the target and aims at it', () => {
    const target: [number, number, number] = [116.3974, 39.9093, 0];
    const camera = createCamera3D({ position: { lon: 0, lat: 0, alt: 1_000_000 } });
    camera.lookAt(target, { bearing: 0, pitch: -30 * DEG2RAD, range: 100_000 });

    const targetECEF = geodeticToECEF(new Float64Array(3), target[0] * DEG2RAD, target[1] * DEG2RAD, target[2]);
    const position = camera.getPositionECEF();
    const direction = camera.getDirection();
    const toTarget = new Float64Array([
      targetECEF[0] - position[0], targetECEF[1] - position[1], targetECEF[2] - position[2],
    ]);
    const targetDistance = Math.hypot(...toTarget);
    const directionError = Math.hypot(
      direction[0] - toTarget[0] / targetDistance,
      direction[1] - toTarget[1] / targetDistance,
      direction[2] - toTarget[2] / targetDistance,
    );

    expect(camera.getPosition().alt).toBeGreaterThan(0);
    expect(directionError).toBeLessThan(1e-12);
    const state = camera.update(0, { width: 800, height: 600, physicalWidth: 800, physicalHeight: 600, pixelRatio: 1 });
    expect(state.center[0]).toBeCloseTo(target[0], 8);
    expect(state.center[1]).toBeCloseTo(target[1], 8);
  });

  it('keeps lookAt orientation orthonormal at both poles', () => {
    for (const lat of [-90, 90]) {
      const camera = createCamera3D({ position: { lon: 0, lat: 0, alt: 1_000_000 } });
      camera.lookAt([37, lat, 0], { bearing: 25 * DEG2RAD, pitch: -45 * DEG2RAD, range: 200_000 });
      const basis = [camera.getDirection(), camera.getUp(), camera.getRight()];
      for (const vector of basis) expect(Math.hypot(...vector)).toBeCloseTo(1, 12);
      expect(basis[0].reduce((sum, value, i) => sum + value * basis[1][i], 0)).toBeCloseTo(0, 12);
      expect(basis[0].reduce((sum, value, i) => sum + value * basis[2][i], 0)).toBeCloseTo(0, 12);
      expect(basis[1].reduce((sum, value, i) => sum + value * basis[2][i], 0)).toBeCloseTo(0, 12);
      camera.destroy();
    }
  });

  it('rejects non-positive lookAt ranges', () => {
    const camera = createCamera3D({ position: { lon: 0, lat: 0, alt: 1_000_000 } });
    expect(() => camera.lookAt([0, 0, 0], { range: 0 })).toThrow();
    expect(() => camera.lookAt([0, 0, 0], { range: Number.NaN })).toThrow();
    camera.destroy();
  });

  it('updates bearing and pitch without moving the ECEF eye', () => {
    const camera = createCamera3D({ position: { lon: 12.5, lat: 48.25, alt: 750_000 } });
    camera.setOrientation(0.4, -0.6, 0.2);
    const position = camera.getPositionECEF().slice();

    camera.setBearing(1.1);
    camera.setPitch(-0.25);

    expect(Array.from(camera.getPositionECEF())).toEqual(Array.from(position));
    expect(camera.getOrientation().bearing).toBeCloseTo(1.1, 12);
    expect(camera.getOrientation().pitch).toBeCloseTo(-0.25, 12);
    expect(camera.state.position).toHaveLength(3);
    camera.destroy();
  });

  it('exposes an initialized state before the first viewport update', () => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 2_000_000 },
      pitch: -45 * DEG2RAD,
    });
    const state = camera.state;

    expect(state.position.every(Number.isFinite)).toBe(true);
    expect(state.position[0]).toBeCloseTo(camera.getPositionECEF()[0], 0);
    expect(state.position[1]).toBeCloseTo(camera.getPositionECEF()[1], 0);
    expect(state.position[2]).toBeCloseTo(camera.getPositionECEF()[2], 0);
    expect(state.viewMatrix).toHaveLength(16);
    expect(state.vpMatrix.every(Number.isFinite)).toBe(true);
    expect(state.inverseVPMatrix.every(Number.isFinite)).toBe(true);
    expect(state.altitude).toBeCloseTo(2_000_000, 3);
    camera.destroy();
  });
});
