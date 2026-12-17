import { describe, expect, it } from 'vitest';
import { UnifiedAnchorSolver, UnifiedView } from '../../src/packages/view-morph/src/index.ts';

/** Reference viewport and pointer reproduce the workbench globe interaction. */
const beijing = [116.3974, 39.9093] as const;

/**
 * Test through the public view and an independent output camera, including visibility.
 * @param center Starting longitude and latitude in degrees.
 * @param from Pointer or touch midpoint before the gesture in CSS pixels.
 * @param to Pointer or touch midpoint after the gesture in CSS pixels.
 * @param zoom Initial zoom.
 * @param nextZoom Destination zoom.
 * @param bearing Clockwise azimuth in degrees.
 * @param pitch Tilt from nadir in degrees.
 * @param width CSS width.
 * @param height CSS height.
 * @returns Solved centre for additional geographic assertions.
 * @example verifyGesture(beijing, [620, 210], [606, 220], 2.25, 2.25)
 */
function verifyGesture(center: readonly [number, number], from: [number, number], to: [number, number],
  zoom: number, nextZoom: number, bearing = 0, pitch = 0, width = 920, height = 760): [number, number] {
  const original = new UnifiedView(), next = new UnifiedView();
  const solver = new UnifiedAnchorSolver();
  original.update(...center, zoom, bearing, pitch, 1, 1, width, height);
  const anchor = original.unproject(...from)!;
  expect(anchor).not.toBeNull();

  // Permit callers to update their existing centre pair without allocating.
  const destination: [number, number] = [...center];
  expect(solver.solve(destination, anchor, to, destination, nextZoom, bearing, pitch, width, height)).toBe(true);
  next.update(...destination, nextZoom, bearing, pitch, 1, 1, width, height);
  const pixel = next.project(...anchor)!;
  expect(pixel).not.toBeNull();
  expect(Math.hypot(pixel[0] - to[0], pixel[1] - to[1])).toBeLessThan(1e-4);
  expect(original.unproject(...from)).toEqual(anchor);
  return destination;
}

describe('UnifiedAnchorSolver on the WGS84 surface', () => {
  it('locks the same point for a wheel step, a double click and a drag near the limb', () => {
    verifyGesture(beijing, [620, 210], [620, 210], 2.25, 2.37);
    verifyGesture(beijing, [620, 210], [620, 210], 2.25, 3.25);
    verifyGesture(beijing, [620, 210], [606, 220], 2.25, 2.25);
  });

  it('keeps the near world copy across the date line and a tilted high-zoom pinch', () => {
    const center = verifyGesture([179.95, 24], [480, 390], [450, 400], 4, 4);
    expect(center[0]).toBeLessThan(-178);
    const close = verifyGesture([179.9999999, 66], [530, 360], [510, 375], 21, 22, 27, 75, 900, 600);
    expect(close[0]).toBeLessThan(-179.999);
    verifyGesture([60, 0], [205, 590], [215, 605], 5.5, 5.65, 120, 80, 390, 800);
  });

  it.each([-1, 1])('keeps the moving pinch midpoint beyond Mercator limits, hemisphere %i', sign => {
    const center = verifyGesture([30, 87 * sign], [215, 400 + 15 * sign], [223, 400 + 20 * sign],
      2.25, 2.55, 0, 0, 390, 800);
    expect(center[1] * sign).toBeGreaterThan(87);
    expect(center[1] * sign).toBeLessThan(90);
  });

  it.each([-1, 1])('uses the correct branch when leaving the pole, hemisphere %i', sign => {
    const view = new UnifiedView(), solver = new UnifiedAnchorSolver();
    const out: [number, number] = [0, 0];
    // This target admits two meridians. It came from a short vertical drag
    // on the original meridian, so a spurious longitude rotation is observable.
    view.update(10, sign * 88, 2.25, 0, 0, 1, 1, 390, 800);
    const point: [number, number] = [215, 400 - 2 * sign];
    const anchor = view.unproject(...point)!;
    expect(solver.solve(out, anchor, point, [10, 90 * sign], 2.25, 0, 0, 390, 800)).toBe(true);
    expect(out[0]).toBeCloseTo(10, 6);
    expect(out[1]).toBeCloseTo(88 * sign, 6);

    // Longitude is undetermined for the pole itself. The old meridian must survive.
    const pole = verifyGesture([30, 90 * sign], [195, 400], [195, 400 - 23 * sign], 4, 4, 0, 0, 390, 800);
    expect(pole[0]).toBe(30);
  });

  it('rejects an unreachable latitude, sky and invalid inputs without writing stale coordinates', () => {
    const solver = new UnifiedAnchorSolver(), view = new UnifiedView();
    const out: [number, number] = [1, 2];
    view.update(...beijing, 2.25, 0, 0, 1, 1, 920, 760);
    const anchor = view.unproject(620, 210)!;
    expect(view.unproject(640, 200)).not.toBeNull();
    // The target intersects Earth, but cannot reach this latitude at a fixed bearing.
    expect(solver.solve(out, anchor, [640, 200], beijing, 2.25, 0, 0, 920, 760)).toBe(false);
    expect(solver.solve(out, anchor, [0, 0], beijing, 2.25, 0, 0, 920, 760)).toBe(false);
    expect(solver.solve(out, anchor, [620, 210], beijing, 1.5, 0, 0, 920, 760)).toBe(false);
    expect(solver.solve(out, anchor, [Infinity, 3], beijing, 3, 0, 0, 920, 760)).toBe(false);
    expect(solver.solve(out, [0, -91], [0, 0], beijing, 3, 0, 0, 920, 760)).toBe(false);
    expect(solver.solve(out, anchor, [0, 0], beijing, NaN, 0, 0, 920, 760)).toBe(false);
    expect(solver.solve(out, anchor, [0, 0], beijing, 3, 0, 0, 0, 760)).toBe(false);
    expect(out).toEqual([1, 2]);
    // A miss must not compromise subsequent use of the same solver.
    expect(solver.solve(out, [0, 0], [460, 380], [0, 0], 0, 0, 0, 920, 760)).toBe(true);
    expect(out).toEqual([0, 0]);
  });
});

describe('Globe drag outside the projected ellipsoid', () => {
  it('tracks CSS right/down and applies bearing before rotating the centre', () => {
    const solver = new UnifiedAnchorSolver();
    const out: [number, number] = [0, 0];
    expect(solver.pan(out, 10, 10, out, 2.25, 0, 0, 920, 760)).toBe(true);
    expect(out[0]).toBeLessThan(0);
    expect(out[1]).toBeGreaterThan(0);
    expect(solver.pan(out, 10, 10, [0, 0], 2.25, 90, 45, 920, 760)).toBe(true);
    expect(out[0]).toBeGreaterThan(0);
    expect(out[1]).toBeGreaterThan(0);
    expect(solver.pan(out, 0, 0, beijing, 2.25, 180, 0, 920, 760)).toBe(true);
    expect(out).toEqual(beijing);
  });

  it.each([-1, 1])('limits angular speed at a pole and permits reversing, hemisphere %i', sign => {
    const solver = new UnifiedAnchorSolver();
    const center: [number, number] = [0, 90 * sign];
    expect(solver.pan(center, 1, sign, center, 2.25, 0, 85, 390, 800)).toBe(true);
    expect(center[0]).toBeGreaterThan(-1);
    expect(center[0]).toBeLessThan(0);
    expect(center[1]).toBe(90 * sign);
    expect(solver.pan(center, -1, -sign, center, 2.25, 0, 85, 390, 800)).toBe(true);
    expect(center[0]).toBeCloseTo(0, 10);
    expect(center[1] * sign).toBeLessThan(90);
    expect(center[1] * sign).toBeGreaterThan(89);
  });

  it('bounds coalesced motion, wraps longitude and preserves output on invalid input', () => {
    const solver = new UnifiedAnchorSolver();
    const out: [number, number] = [0, 0];
    expect(solver.pan(out, -1e9, 1e9, [179, 5], 1, 0, 0, 920, 760)).toBe(true);
    expect(out[0]).toBeGreaterThan(-180);
    expect(out[0]).toBeLessThan(-90);
    expect(out[1]).toBe(90);
    const previous = [...out];
    expect(solver.pan(out, 0, Infinity, out, 3, 0, 0, 920, 760)).toBe(false);
    expect(solver.pan(out, 0, 2, out, 3, 0, 90, 920, 760)).toBe(false);
    expect(out).toEqual(previous);
  });
});

describe('UnifiedView reusable projection results', () => {
  it('reports actual curvature and reuses outputs only on visible hits', () => {
    const view = new UnifiedView();
    const out: [number, number] = [0, 0];
    view.update(10, 20, 2.25, 0, 0, 1, 0.35, 920, 760);
    expect(view.surfaceCurvature).toBe(0.35);
    view.update(10, 20, 2.25, 0, 0, 1, 1, 920, 760);
    expect(view.surfaceCurvature).toBe(1);
    expect(view.project(10, 20, 0, out)).toBe(out);
    expect(out).toEqual([460, 380]);
    expect(view.unproject(...out, out)).toBe(out);
    expect(out).toEqual([10, 20]);
    expect(view.project(-170, -20, 0, out)).toBeNull();
    expect(view.unproject(0, 0, out)).toBeNull();
    expect(out).toEqual([10, 20]);
  });
});
