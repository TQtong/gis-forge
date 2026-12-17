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

  it.each([2.25, 2.98, 4.25, 6, 15.45])('switches by elapsed time at a fixed zoom of %f', (zoom) => {
    const camera = new WorldCamera();
    const center: [number, number] = [92, 63];
    camera.values.set([...center, zoom, 0, 0, 1, 0]);
    camera.begin('3d', { ...target, center, zoom, bearing: 0 }, 0);
    camera.step(500);
    expect(camera.values[6]).toBeCloseTo(0.5);
    camera.step(1000);
    expect([...camera.values]).toEqual([...center, zoom, 0, 0, 1, 1]);
    for (const scale of [15.45, 4.25, 2.98, 2.25]) {
      camera.values[2] = scale;
      camera.snapshot(1040, 780);
      expect(camera.values[6]).toBe(1);
      if (scale <= 2.98) {
        expect(camera.view.project(0, 90)?.[0]).toBeCloseTo(camera.view.project(160, 90)?.[0] ?? NaN, 5);
      }
    }
  });

  it('settles a cancelled projection at the current location with a valid endpoint', () => {
    const camera = new WorldCamera();
    camera.values.set([92, 63, 2.98, 15, 32, 1, 0]);
    camera.begin('3d', target, 0);
    camera.step(720);
    const location = camera.values.slice(0, 3);
    camera.settle('3d');
    expect(camera.running).toBe(false);
    expect(camera.values.slice(0, 3)).toEqual(location);
    expect([...camera.values.slice(5)]).toEqual([1, 1]);
    camera.begin('2d', target, 800);
    camera.step(950);
    camera.settle('2d');
    expect([...camera.values.slice(3)]).toEqual([0, 0, 0, 0]);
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
