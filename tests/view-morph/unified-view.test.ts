import { describe, expect, it } from 'vitest';
import { UnifiedView } from '../../src/packages/view-morph/src/index.ts';
import { EARTH_CIRCUMFERENCE, MAX_LATITUDE, WGS84_A, WGS84_B } from '../../src/packages/core/src/geo/index.ts';

/**
 * Apply the actual column-major matrix using homogeneous coordinates.
 * @param m Uploaded projection.
 * @param x East metres.
 * @param y North metres.
 * @param z Up metres.
 * @returns Post-division NDC coordinates.
 * @example clip(view.vp, 0, 0, 0)
 */
function clip(m: Float32Array, x: number, y: number, z: number): number[] {
  const v = [0, 1, 2, 3].map(i => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]);
  return v.slice(0, 3).map(value => value / v[3]);
}

describe('UnifiedView camera and the uploaded clip transform', () => {
  it('hits every visible horizontal copy and clips only at the Mercator latitude limits', () => {
    const view = new UnifiedView();
    view.update(179, 0, 0, 0, 0, 0, 0, 2048, 800);
    expect(view.planarBounds()).toEqual({ west: -180, east: 180, north: MAX_LATITUDE, south: -MAX_LATITUDE });
    for (const x of [0, 512, 1024, 1536, 2048]) {
      expect(view.unproject(x, 400)?.[0]).toBeCloseTo(179, 10);
      expect(view.unproject(x, 143)).toBeNull();
      expect(view.unproject(x, 657)).toBeNull();
    }
    view.update(-179, 60, 2, 0, 0, 0, 0, 1024, 800);
    expect(view.planarBounds()).toMatchObject({ west: -269, east: -89 });
    expect(view.unproject(0, 400)?.[0]).toBeCloseTo(91, 10);
    expect(view.planarBounds()?.south).toBeCloseTo(view.unproject(512, 800)![1], 10);
    view.update(0, 0, 0, 0, 0, 1, 0, 2048, 800);
    expect(view.planarBounds()).toBeNull();
    expect(view.unproject(0, 400)).toBeNull();
  });

  it('uses the orthographic world width, positive north and the nearest world copy', () => {
    const view = new UnifiedView();
    view.update(179.5, 0, 2, 0, 0, 0, 0, 1200, 800);
    const x = 600 + 2048 / 360;
    expect(view.project(-179.5, 0)).toEqual([x, 400]);
    expect(view.project(180.5, 0, 100)).toEqual([x, 400]);
    expect(view.unproject(x, 400)?.[0]).toBeCloseTo(-179.5, 10);
    // Mercator's northern edge lies exactly half a world above the equator.
    expect(view.project(179.5, MAX_LATITUDE)?.[1]).toBeCloseTo(400 - 1024, 7);
    expect(view.unproject(600, 400 - 1025)).toBeNull();
    expect(view.unproject(600 + 1025, 400)).toBeNull();
    expect(Array.from(view.vp).filter((_, i) => i % 4 === 3)).toEqual([0, 0, -0, 1]);
  });

  it('matches the WGS84 prime meridian, polar radius and ellipsoid surface normal', () => {
    const view = new UnifiedView();
    view.update(0, 0, 1.5, 0, 0, 1, 1, 1200, 800);
    expect(Array.from(view.origin.slice(2))).toEqual([WGS84_A, 0, 0]);
    expect(view.east[1]).toBe(1);
    expect(view.north[2]).toBe(1);
    expect(view.up[0]).toBe(1);
    view.update(90, 90, 1.5, 0, 0, 1, 1, 1200, 800);
    expect(view.origin[4]).toBeCloseTo(WGS84_B, 6);
    expect(view.origin[1]).toBeCloseTo(EARTH_CIRCUMFERENCE / 2, 5);
    expect(view.up[2]).toBe(1);
    expect(view.project(90, 90)).toEqual([600, 400]);
    expect(view.unproject(600, 400)).toEqual([90, 90]);
    expect(view.project(90, -90)).toBeNull();
    expect(view.project(90, 60)?.[1]).toBeGreaterThan(400);
  });

  it.each([0, 0.3, 0.8, 1])('maps near to one and far to zero for perspective weight %f', perspective => {
    const view = new UnifiedView();
    view.update(0, 0, 1.5, 0, 0, perspective, perspective, 1200, 800);
    const { vp, near, far, distance } = view;
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(distance);
    expect(Number.isFinite(far)).toBe(true);
    // Evaluate the uploaded f32 matrix, including homogeneous division close to the eye.
    expect(clip(vp, 0, 0, distance - near)[2]).toBeCloseTo(1, 4);
    expect(clip(vp, 0, 0, distance - far)[2]).toBeCloseTo(0, 7);
    expect(clip(vp, 0, 0, 2000)[2]).toBeGreaterThan(clip(vp, 0, 0, 0)[2]);
    expect(clip(vp, view.resolution * 600, 0, 0)[0]).toBeCloseTo(1, 6);
  });

  it('keeps the same uniforms across frames and handles a clockwise bearing in a tilted view', () => {
    const view = new UnifiedView();
    const { vp, origin, east, north, up } = view;
    view.update(118, 30, 13, 90, 55, 1, 0, 960, 540);
    const eastPoint = view.project(118.01, 30)!;
    expect(eastPoint[0]).toBeCloseTo(480, 7);
    expect(eastPoint[1]).toBeLessThan(270);
    expect(view.project(118, 30.01)![0]).toBeLessThan(480);
    expect(view.project(118, 30, 200)![1]).toBeLessThan(270);
    view.update(122, -35, 14, -61, 45, 1, 1, 400, 720);
    expect(view.vp).toBe(vp);
    expect(view.origin).toBe(origin);
    expect(view.east).toBe(east);
    expect(view.north).toBe(north);
    expect(view.up).toBe(up);
  });

  it('frames a globe in portrait, rejects the far side and finds the equatorial silhouette', () => {
    const view = new UnifiedView();
    view.update(0, 0, 1.5, 0, 0, 1, 1, 400, 800);
    const radius = WGS84_A, eye = radius + view.distance;
    // The limb ray is tangent to the circle in the equatorial plane.
    const halfWidth = view.distance / view.resolution * radius / Math.sqrt(eye * eye - radius * radius);
    expect(halfWidth).toBeLessThan(200);
    expect(view.unproject(200 + halfWidth - 0.01, 400)).not.toBeNull();
    expect(view.unproject(200 + halfWidth + 0.01, 400)).toBeNull();
    const horizon = Math.acos(radius / eye) * 180 / Math.PI;
    expect(view.project(horizon - 0.001, 0)).not.toBeNull();
    expect(view.project(horizon + 0.001, 0)).toBeNull();
    expect(view.project(horizon + 0.001, 0, 1000)).not.toBeNull();
    expect(view.project(180, 0, 1000)).toBeNull();
    expect(view.unproject(0, 0)).toBeNull();
  });

  it('changes resolution monotonically through the overview fit and the local zoom range', () => {
    const view = new UnifiedView();
    let previous = Infinity;
    for (let i = 10; i <= 70; i++) {
      view.update(0, 74, i / 10, 0, 0, 1, 1, 390, 800);
      expect(view.resolution).toBeLessThan(previous);
      previous = view.resolution;
    }
  });

  it.each([0, 0.05, 0.4, 0.75, 0.99, 1])('inverts the actual deformed surface at curvature %f', c => {
    const view = new UnifiedView();
    for (const zoom of [4, 11, 21]) {
      view.update(179.9999999, 66, zoom, 27, 53, 1, c, 900, 600);
      for (const [x, y] of [[450, 300], [530, 360], [390, 245]]) {
        const target = view.unproject(x, y)!;
        expect(target).not.toBeNull();
        const pixel = view.project(...target)!;
        expect(pixel[0]).toBeCloseTo(x, 4);
        expect(pixel[1]).toBeCloseTo(y, 4);
      }
    }
  });

  it.each([-157.5, 157.5])('keeps the visible map edge continuous near zero curvature at %f°', longitude => {
    const view = new UnifiedView();
    const x = 520 + longitude * 512 / 360;
    for (const c of [0, 1e-6, 0.0001, 0.001, 0.0001, 0]) {
      view.update(0, 0, 0, 0, 0, 1, c, 1040, 780);
      const point = view.project(longitude, 0);
      expect(point).not.toBeNull();
      expect(Math.abs(point![0] - x)).toBeLessThan(0.5);
      expect(view.unproject(...point!)?.[0]).toBeCloseTo(longitude, 6);
    }
  });

  it.each([0.8, 0.9487343207, 0.999, 1])('joins longitudes at the polar caps for curvature %f', c => {
    const view = new UnifiedView();
    for (const sign of [-1,1]) {
      view.update(92, sign*63, 2.98, 0, 0, 1, c, 1040, 780);
      const a=view.project(92,sign*90);
      const b=view.project(-87,sign*90);
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      expect(a![0]).toBeCloseTo(b![0],5);
      expect(a![1]).toBeCloseTo(b![1],5);
      const point=view.unproject(520,sign===1?85:695);
      expect(point).not.toBeNull();
      const pixel=view.project(...point!);
      expect(pixel?.[0]).toBeCloseTo(520,4);
      expect(pixel?.[1]).toBeCloseTo(sign===1?85:695,4);
    }
  });

  it('matches an independently transformed dual-coordinate vertex throughout the morph', () => {
    const view = new UnifiedView();
    const longitude = 8, angle = longitude * Math.PI / 180;
    for (const c of [0, 0.1, 0.35, 0.5, 0.8, 1]) {
      view.update(0, 0, 3, 23, 37, 1, c, 1024, 768);
      // On the equator the ellipsoid is an exact circle, and Mercator X is arc length.
      const x = WGS84_A * ((1 - c) * angle + c * Math.sin(angle));
      const z = WGS84_A * c * (Math.cos(angle) - 1);
      const projected = clip(view.vp, x, 0, z);
      const screen = view.project(longitude, 0)!;
      expect(screen[0]).toBeCloseTo((1 + projected[0]) * 512, 4);
      expect(screen[1]).toBeCloseTo((1 - projected[1]) * 384, 4);
      expect(view.unproject(...screen)?.[0]).toBeCloseTo(longitude, 9);
    }
  });

  it('rejects invalid snapshots atomically and never returns coordinates before the first frame', () => {
    const view = new UnifiedView();
    expect(view.project(0, 0)).toBeNull();
    expect(view.unproject(0, 0)).toBeNull();
    const initial: Parameters<UnifiedView['update']> = [109, 21, 12, 32, 33, 1, 0.5, 800, 600];
    view.update(...initial);
    const vp = view.vp.slice();
    for (const [index, value] of [[0, NaN], [1, -91], [2, Infinity], [3, NaN], [4, 90], [5, -0.1], [6, 2], [7, 0], [8, -1]]) {
      const next: typeof initial = [...initial];
      next[index] = value;
      expect(() => view.update(...next)).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID_PROJECTION' }));
      expect(view.vp).toEqual(vp);
    }
    expect(view.project(NaN, 0)).toBeNull();
    expect(view.project(118, 91)).toBeNull();
    expect(view.project(118, 45, Infinity)).toBeNull();
    expect(view.unproject(0, Infinity)).toBeNull();
    expect(view.unproject(400, 300)).toEqual([109, 21]);
  });
});
