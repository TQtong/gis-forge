import { describe, expect, it } from 'vitest';

import { createCamera3D } from '../../src/packages/camera-3d/src/Camera3D.ts';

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
});
