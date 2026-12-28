import { describe, expect, it } from 'vitest';

import { altitudeFromZoom, createCamera3D, zoomFromAltitude } from '../../src/packages/camera-3d/src/Camera3D.ts';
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
    // 45° 斜视的视线斜距大于正俯视海拔，因此 zoom 位于合理的中空区间而非 0。
    expect(state.zoom).toBeGreaterThan(3);
    expect(state.zoom).toBeLessThan(zoomFromAltitude(2_000_000, 39.9093, 800));
    camera.destroy();
  });

  it('maps orbital and street altitudes to continuous Web Mercator zoom levels and round-trips setZoom', () => {
    const vp800 = { width: 1280, height: 800, physicalWidth: 1280, physicalHeight: 800, pixelRatio: 1 };
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 20_000_000 },
      pitch: -90 * DEG2RAD,
    });

    // 与 view-transfer.ts 在 H=800、FOV=45°、北京 20,000 km 处的尺度完全一致（不再被截断为 0）。
    const orbitalState = camera.update(0, vp800);
    expect(orbitalState.zoom).toBeCloseTo(1.53552587665, 6);

    // 高度减半时 zoom 严格增加 1 级，且 getZoom() 在 update() 之前就已实时同步。
    camera.setPosition(116.3974, 39.9093, 10_000_000);
    expect(camera.getZoom(800) - orbitalState.zoom).toBeCloseTo(1.0, 6);
    const halfAltState = camera.update(0, vp800);
    expect(halfAltState.zoom - orbitalState.zoom).toBeCloseTo(1.0, 6);
    expect(camera.getZoom()).toBeCloseTo(halfAltState.zoom, 6);

    // 滚轮直进（zoomIn）后无需等待下一帧 update()，getZoom() 立即更新。
    camera.zoomIn(5_000_000);
    expect(camera.getZoom(800) - halfAltState.zoom).toBeCloseTo(1.0, 6);
    expect(camera.update(0, vp800).zoom).toBeCloseTo(camera.getZoom(), 6);

    // 全缩放区间内 setZoom -> update -> state.zoom 精确往返。
    for (const targetZoom of [1.5, 4, 8, 12.5, 15, 18]) {
      camera.setZoom(targetZoom);
      const state = camera.update(0, vp800);
      expect(state.zoom).toBeCloseTo(targetZoom, 5);
    }

    // 视口高度翻倍时相同高度对应缩放 +1 级；斜视时按地表交点斜距计算缩放。
    camera.setPosition(116.3974, 39.9093, 20_000_000);
    const vp1600 = { width: 1280, height: 1600, physicalWidth: 1280, physicalHeight: 1600, pixelRatio: 1 };
    expect(camera.update(0, vp1600).zoom).toBeCloseTo(2.53552587665, 6);

    // 非有限 zoom 参数抛结构化错误，零/极端高度边界稳定钳制在 [0, 22]。
    expect(() => altitudeFromZoom(Number.NaN)).toThrow();
    expect(() => camera.setZoom(Number.POSITIVE_INFINITY)).toThrow();
    expect(zoomFromAltitude(0, 0, 800)).toBe(22);
    expect(zoomFromAltitude(1e12, 0, 800)).toBe(0);
    camera.destroy();
  });

  it('enforces Cesium UNIT_Z polar stop on rotateUp and allows reversing back toward the equator', () => {
    const camera = createCamera3D({
      position: { lon: 116.4, lat: 80, alt: 10_000_000 },
      bearing: 0,
      pitch: -90 * DEG2RAD,
    });
    try {
      // 默认 constrainedAxis 为 UNIT_Z，向北极连续旋转会被钳制在极点前，不可翻越至对侧经线。
      for (let i = 0; i < 10; i++) {
        camera.rotateUp(-0.15);
      }
      const atNorth = camera.getPosition();
      expect(atNorth.lat).toBeGreaterThan(89);
      expect(atNorth.lat).toBeLessThan(90);
      expect(Math.abs(atNorth.lon - 116.4)).toBeLessThan(1e-3);

      // 反向向南旋转可顺畅离开北极。
      camera.rotateUp(0.2);
      expect(camera.getPosition().lat).toBeLessThan(85);

      // 对称验证南极钳制与离开。
      camera.setPosition(116.4, -80, 10_000_000);
      for (let i = 0; i < 10; i++) {
        camera.rotateUp(0.15);
      }
      const atSouth = camera.getPosition();
      expect(atSouth.lat).toBeLessThan(-89);
      expect(atSouth.lat).toBeGreaterThan(-90);
      expect(Math.abs(atSouth.lon - 116.4)).toBeLessThan(1e-3);

      camera.rotateUp(-0.2);
      expect(camera.getPosition().lat).toBeGreaterThan(-85);
    } finally {
      camera.destroy();
    }
  });
});
