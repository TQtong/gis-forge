import { describe, expect, it } from 'vitest';
import { WorldCamera } from '../../src/packages/view-morph/src/world-camera.ts';

const target = { center: [-179, 31] as [number, number], zoom: 2.25, bearing: 1, pitch: 0, duration: 1000 };

describe('persistent world camera', () => {
  it('crosses the date line on the short arc and separates the two stages', () => {
    const camera = new WorldCamera();
    camera.values.set([179, 31, 15, 359, 0, 0, 0]);
    camera.begin('3d', target, 200);
    expect(camera.step(700)).toBe(false);
    expect([...camera.values]).toEqual([180, 31, 8.625, 360, 0, 1, 0]);
    expect(camera.step(1200)).toBe(true);
    expect(camera.running).toBe(false);
    expect(camera.values[6]).toBe(1);
    camera.begin('2d', target, 1200);
    camera.step(1450);
    expect(camera.values[5]).toBe(1);
    expect(camera.values[6]).toBeCloseTo(0.6875);
  });

  it('uses the gesture curve for city-to-world flights in both directions', () => {
    const camera = new WorldCamera();
    camera.values.set([121.495, 31.24, 15.45, 24, 53, 1, 0]);
    camera.begin('3d', target, 0);
    for (const now of [500, 650, 720, 830, 1000]) {
      camera.step(now);
      const [, , zoom, , , , curve] = camera.values;
      expect(curve).toBe(WorldCamera.curvatureAt(zoom));
      if (zoom > 6) expect(curve).toBe(0);
    }
    camera.begin('25d', { ...target, zoom: 15.45, pitch: 53 }, 1000);
    for (const now of [1100, 1280, 1450, 2000]) {
      camera.step(now);
      expect(camera.values[6]).toBe(WorldCamera.curvatureAt(camera.values[2]));
    }
    expect(WorldCamera.curvatureAt(4.25)).toBe(0.5);
  });

  it('reverses from the pose on screen and freezes on interruption', () => {
    const camera = new WorldCamera();
    camera.begin('3d', target, 1000);
    camera.step(1700);
    const visible = camera.values.slice();
    camera.begin('25d', { ...target, pitch: 50 }, 1700);
    camera.step(1700);
    expect(camera.values).toEqual(visible);
    camera.stop();
    expect(camera.step(3000)).toBe(false);
    expect(camera.values).toEqual(visible);
    camera.begin('25d', { ...target, pitch: 50, duration: 0 }, 3100);
    expect([...camera.values.slice(4)]).toEqual([50, 1, 0]);
    expect(camera.running).toBe(false);
  });

  it.each([
    [0, 0, 0],
    [0.42, 0, 22],
    [1, 0, 56],
    [1, 0.56, 41],
    [1, 1, 0],
  ])(
    'inverts the mixed homogeneous projection for perspective %f, curvature %f, pitch %f',
    (perspective, curvature, pitch) => {
      const camera = new WorldCamera();
      camera.values.set([121.495, 31.24, 15.45, 24, pitch, perspective, curvature]);
      const s = camera.snapshot(1440, 900);
      for (let row = 0; row < 4; row++)
        for (let col = 0; col < 4; col++) {
          let value = 0,
            expected = 0;
          for (let k = 0; k < 4; k++) {
            value += s.vpMatrix[4 * k + row] * s.inverseVPMatrix[4 * col + k];
            expected += s.projectionMatrix[4 * k + row] * s.viewMatrix[4 * col + k];
          }
          expect(value).toBeCloseTo(Number(row === col), 3);
          expect(s.vpMatrix[4 * col + row]).toBeCloseTo(expected, 6);
        }
      expect(camera.view.unproject(720, 450)?.[0]).toBeCloseTo(121.495, 8);
      expect(camera.view.unproject(720, 450)?.[1]).toBeCloseTo(31.24, 8);
    },
  );
});
