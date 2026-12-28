import { describe, expect, it } from 'vitest';
import {
  MAX_CONSTRAINED_POLAR_LAT,
  UnifiedAnchorSolver,
  UnifiedView,
} from '../../src/packages/view-morph/src/index.ts';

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

describe('3D globe polar axis locking (CesiumJS UNIT_Z default & opt-in unconstrained)', () => {
  /** Simulate repeated incremental pointer drags and track anchor error, pole crossings, and bearing continuity. */
  function simulateGlobeDrags(
    startCenter: readonly [number, number],
    zoom: number,
    pitch: number,
    x0: number,
    y0: number,
    dx: number,
    dy: number,
    stepsPerDrag: number,
    drags: number,
    constrainPolarAxis = true,
    width = 920,
    height = 760,
  ) {
    const view = new UnifiedView();
    const solver = new UnifiedAnchorSolver();
    let center: [number, number] = [startCenter[0], startCenter[1]];
    let bearing = 0;
    const pose: [number, number, number] = [0, 0, 0];
    let maxAnchorError = 0;
    let maxSingleLonJump = 0;
    let minLat = center[1];
    let maxLat = center[1];
    let crossedNorth = false;
    let crossedSouth = false;

    for (let d = 0; d < drags; d++) {
      let px = x0, py = y0;
      for (let s = 0; s < stepsPerDrag; s++) {
        const nx = px + dx, ny = py + dy;
        view.update(center[0], center[1], zoom, bearing, pitch, 1, 1, width, height);
        const anchor = view.unproject(px, py);
        const ok = solver.drag(
          pose,
          anchor,
          [nx, ny],
          [px, py],
          center,
          zoom,
          bearing,
          pitch,
          width,
          height,
          constrainPolarAxis,
        );
        expect(ok).toBe(true);
        if (anchor) {
          view.update(pose[0], pose[1], zoom, pose[2], pitch, 1, 1, width, height);
          const nextPixel = view.project(anchor[0], anchor[1]);
          if (nextPixel && view.unproject(nx, ny)) {
            const err = Math.hypot(nextPixel[0] - nx, nextPixel[1] - ny);
            // Only measure lock when ground target itself lies inside the visible ellipsoid.
            if (err < 5) maxAnchorError = Math.max(maxAnchorError, err);
          }
        }
        const rawLonDelta = ((pose[0] - center[0] + 540) % 360) - 180;
        maxSingleLonJump = Math.max(maxSingleLonJump, Math.abs(rawLonDelta));
        // Detect continuous crossing onto the opposite hemisphere without clamping at ±90°.
        if (center[1] > 80 && pose[1] > 80 && Math.abs((((pose[2] - bearing + 540) % 360) - 180)) > 60) {
          crossedNorth = true;
        }
        if (center[1] < -80 && pose[1] < -80 && Math.abs((((pose[2] - bearing + 540) % 360) - 180)) > 60) {
          crossedSouth = true;
        }
        center = [pose[0], pose[1]];
        bearing = ((pose[2] % 360) + 360) % 360;
        minLat = Math.min(minLat, center[1]);
        maxLat = Math.max(maxLat, center[1]);
        px = nx;
        py = ny;
      }
    }
    return { center, bearing, maxAnchorError, maxSingleLonJump, minLat, maxLat, crossedNorth, crossedSouth };
  }

  it('locks rotation at both North and South Poles by default without flipping bearing or meridian', () => {
    // Dragging downward toward the North Pole stops cleanly at +MAX_CONSTRAINED_POLAR_LAT.
    const north = simulateGlobeDrags(beijing, 2.25, 0, 460, 220, 0, 12, 25, 6, true);
    expect(north.crossedNorth).toBe(false);
    expect(north.bearing).toBe(0);
    expect(north.maxLat).toBeCloseTo(MAX_CONSTRAINED_POLAR_LAT, 4);
    expect(north.center[1]).toBeCloseTo(MAX_CONSTRAINED_POLAR_LAT, 4);
    expect(north.maxSingleLonJump).toBeLessThan(1e-6);

    // Dragging upward toward the South Pole stops cleanly at -MAX_CONSTRAINED_POLAR_LAT.
    const south = simulateGlobeDrags(beijing, 2.25, 0, 460, 540, 0, -12, 25, 6, true);
    expect(south.crossedSouth).toBe(false);
    expect(south.bearing).toBe(0);
    expect(south.minLat).toBeCloseTo(-MAX_CONSTRAINED_POLAR_LAT, 4);
    expect(south.center[1]).toBeCloseTo(-MAX_CONSTRAINED_POLAR_LAT, 4);
    expect(south.maxSingleLonJump).toBeLessThan(1e-6);

    // Off-center and pitched drags also stop smoothly at the North Pole with zero bearing flip or 180° leap.
    const offCenter = simulateGlobeDrags(beijing, 2.25, 0, 520, 220, 0, 12, 25, 4, true);
    expect(offCenter.bearing).toBe(0);
    expect(offCenter.maxLat).toBeLessThanOrEqual(MAX_CONSTRAINED_POLAR_LAT + 1e-9);
    expect(offCenter.maxSingleLonJump).toBeLessThan(45);

    const pitched30 = simulateGlobeDrags([-95, 70], 2.25, 30, 460, 220, 0, 12, 25, 4, true);
    expect(pitched30.bearing).toBe(0);
    expect(pitched30.maxLat).toBeCloseTo(MAX_CONSTRAINED_POLAR_LAT, 4);
    expect(pitched30.maxSingleLonJump).toBeLessThan(1e-6);

    // At the polar stop, horizontal drag spins around the pole and reversing drag smoothly leaves the pole.
    const solver = new UnifiedAnchorSolver();
    const pose: [number, number, number] = [0, 0, 0];
    const atNorth: [number, number] = [116.4, MAX_CONSTRAINED_POLAR_LAT];
    expect(solver.drag(pose, null, [490, 380], [460, 380], atNorth, 2.25, 0, 0, 920, 760)).toBe(true);
    expect(pose[1]).toBeCloseTo(MAX_CONSTRAINED_POLAR_LAT, 6);
    expect(pose[0]).toBeLessThan(116.4);
    expect(pose[2]).toBe(0);

    expect(solver.drag(pose, null, [460, 350], [460, 380], atNorth, 2.25, 0, 0, 920, 760)).toBe(true);
    expect(pose[1]).toBeLessThan(MAX_CONSTRAINED_POLAR_LAT - 1);
    expect(pose[0]).toBeCloseTo(116.4, 6);
    expect(pose[2]).toBe(0);
  });

  it('rolls continuously across both the North and South Poles when constrainPolarAxis is explicitly false', () => {
    const down = simulateGlobeDrags(beijing, 2.25, 0, 460, 220, 0, 12, 25, 8, false);
    expect(down.crossedNorth).toBe(true);
    expect(down.crossedSouth).toBe(true);
    expect(down.maxLat).toBeGreaterThan(85);
    expect(down.minLat).toBeLessThan(-85);
    expect(down.maxAnchorError).toBeLessThan(1e-4);

    // Dragging upward reaches and smoothly rolls past the South Pole too.
    const up = simulateGlobeDrags(beijing, 2.25, 0, 460, 540, 0, -12, 25, 6, false);
    expect(up.crossedSouth).toBe(true);
    expect(up.crossedNorth).toBe(true);
    expect(up.maxAnchorError).toBeLessThan(1e-4);
  });

  it('rolls smoothly past poles in unconstrained mode for off-center, pitched, and exact-pole sky drags', () => {
    // Off-center drag (x = 520) passes close to both poles with sub-pixel lock and zero freeze.
    const offCenter = simulateGlobeDrags(beijing, 2.25, 0, 520, 220, 0, 12, 25, 6, false);
    expect(offCenter.maxLat).toBeGreaterThan(85);
    expect(offCenter.minLat).toBeLessThan(-75);
    expect(offCenter.maxAnchorError).toBeLessThan(1e-4);

    // Pitched 3D globe (P=30° and P=65° Z=1.2) rolls freely across poles when unconstrained.
    const pitched30 = simulateGlobeDrags([-95, 70], 2.25, 30, 460, 220, 0, 12, 25, 4, false);
    expect(pitched30.crossedNorth).toBe(true);
    expect(pitched30.crossedSouth).toBe(true);
    expect(pitched30.maxAnchorError).toBeLessThan(1e-4);

    const pitched65 = simulateGlobeDrags([0, 70], 1.2, 65, 460, 420, 0, 10, 25, 4, false);
    expect(pitched65.crossedNorth).toBe(true);
    expect(pitched65.crossedSouth).toBe(true);
    expect(pitched65.maxAnchorError).toBeLessThan(1e-4);

    // Dragging over sky starting directly on either exact pole moves smoothly off the pole onto the opposite meridian.
    const solver = new UnifiedAnchorSolver();
    const pose: [number, number, number] = [0, 0, 0];
    expect(solver.drag(pose, null, [10, 40], [10, 10], [116.4, 90], 2.25, 0, 30, 920, 760, false)).toBe(true);
    expect(pose[1]).toBeLessThan(89);
    expect(pose[0]).toBeCloseTo(-63.6, 5);
    expect(Math.abs(pose[2])).toBeCloseTo(180, 5);

    expect(solver.drag(pose, null, [10, 10], [10, 40], [116.4, -90], 2.25, 0, 0, 920, 760, false)).toBe(true);
    expect(pose[1]).toBeGreaterThan(-89);
    expect(pose[0]).toBeCloseTo(-63.6, 5);
    expect(Math.abs(pose[2])).toBeCloseTo(180, 5);
  });

  it('preserves strict fixed bearing for mid-latitude drags, high-latitude street pans, wheel zoom, and invalid inputs', () => {
    const view = new UnifiedView();
    const solver = new UnifiedAnchorSolver();
    const pose: [number, number, number] = [9, 9, 9];

    // Beijing limb and sky drags keep bearing strictly zero (matching unified-input.html contract).
    view.update(...beijing, 2.25, 0, 0, 1, 1, 920, 760);
    const limbAnchor = view.unproject(620, 210)!;
    expect(solver.drag(pose, limbAnchor, [606, 220], [620, 210], beijing, 2.25, 0, 0, 920, 760)).toBe(true);
    expect(pose[2]).toBe(0);
    expect(solver.drag(pose, limbAnchor, [640, 200], [620, 210], beijing, 2.25, 0, 0, 920, 760)).toBe(true);
    expect(pose[2]).toBe(0);
    expect(solver.drag(pose, null, [27, 36], [1, 1], beijing, 2.25, 0, 0, 920, 760)).toBe(true);
    expect(pose[2]).toBe(0);

    // Street-scale pan in Svalbard (78.22°N, Z15) stays North-up with zero bearing drift.
    const svalbard: [number, number] = [15.63, 78.22];
    view.update(...svalbard, 15, 0, 0, 1, 1, 920, 760);
    const svAnchor = view.unproject(460, 380)!;
    expect(solver.drag(pose, svAnchor, [490, 380], [460, 380], svalbard, 15, 0, 0, 920, 760)).toBe(true);
    expect(pose[2]).toBe(0);

    // Stationary wheel zoom over sky returns false without modifying output; invalid inputs leave output intact.
    const saved: [number, number, number] = [1, 2, 3];
    expect(solver.drag(saved, null, [10, 10], [10, 10], beijing, 2.5, 0, 0, 920, 760)).toBe(false);
    expect(solver.drag(saved, [0, 95], [460, 380], [450, 380], beijing, 2.25, 0, 0, 920, 760)).toBe(false);
    expect(solver.drag(saved, limbAnchor, [NaN, 200], [620, 210], beijing, 2.25, 0, 0, 920, 760)).toBe(false);
    expect(saved).toEqual([1, 2, 3]);
  });

  it('spins smoothly in opposite directions above vs below each pole and orbits 360° without slipping', () => {
    const view = new UnifiedView();
    const solver = new UnifiedAnchorSolver();
    const pose: [number, number, number] = [0, 0, 0];
    const width = 1280, height = 720, zoom = 2.6;

    // 1. Grabbing ABOVE the North Pole (far side) and dragging right spins longitude positively (clockwise view);
    //    grabbing BELOW the North Pole (near side) and dragging right spins longitude negatively (counter-clockwise).
    view.update(0, 88, zoom, 0, 0, 1, 1, width, height);
    const aboveNorth = view.unproject(640, 260)!;
    const belowNorth = view.unproject(640, 460)!;
    expect(aboveNorth).not.toBeNull();
    expect(belowNorth).not.toBeNull();

    let centerAbove: [number, number] = [0, 88];
    let pxAbove = 640;
    for (let s = 0; s < 8; s++) {
      view.update(centerAbove[0], centerAbove[1], zoom, 0, 0, 1, 1, width, height);
      const anc = view.unproject(pxAbove, 260)!;
      expect(solver.drag(pose, anc, [pxAbove + 10, 260], [pxAbove, 260], centerAbove, zoom, 0, 0, width, height, true)).toBe(true);
      const dLon = ((pose[0] - centerAbove[0] + 540) % 360) - 180;
      expect(dLon).toBeGreaterThan(3);
      expect(pose[2]).toBe(0);
      centerAbove = [pose[0], pose[1]];
      pxAbove += 10;
    }

    expect(solver.drag(pose, belowNorth, [650, 460], [640, 460], [0, 88], zoom, 0, 0, width, height, true)).toBe(true);
    expect(((pose[0] + 540) % 360) - 180).toBeLessThan(-3);
    expect(pose[2]).toBe(0);

    // 2. Full 360° circular orbit around both North and South Poles at the polar clamp tracks the cursor accurately.
    for (const sign of [1, -1] as const) {
      let c: [number, number] = [0, sign * MAX_CONSTRAINED_POLAR_LAT];
      let totalLon = 0;
      let maxErr = 0;
      view.update(c[0], c[1], zoom, 0, 0, 1, 1, width, height);
      const polePx = view.project(0, sign * 90)!;
      expect(polePx).not.toBeNull();
      const radius = 100;
      for (let s = 0; s < 24; s++) {
        const a0 = (s / 24) * Math.PI * 2;
        const a1 = ((s + 1) / 24) * Math.PI * 2;
        const x0 = polePx[0] + radius * Math.cos(a0);
        const y0 = polePx[1] + radius * Math.sin(a0);
        const x1 = polePx[0] + radius * Math.cos(a1);
        const y1 = polePx[1] + radius * Math.sin(a1);
        view.update(c[0], c[1], zoom, 0, 0, 1, 1, width, height);
        const anc = view.unproject(x0, y0)!;
        expect(solver.drag(pose, anc, [x1, y1], [x0, y0], c, zoom, 0, 0, width, height, true)).toBe(true);
        totalLon += ((pose[0] - c[0] + 540) % 360) - 180;
        view.update(pose[0], pose[1], zoom, 0, 0, 1, 1, width, height);
        const nextPx = view.project(anc[0], anc[1])!;
        maxErr = Math.max(maxErr, Math.hypot(nextPx[0] - x1, nextPx[1] - y1));
        expect(pose[2]).toBe(0);
        expect(Math.abs(pose[1])).toBeLessThanOrEqual(MAX_CONSTRAINED_POLAR_LAT + 1e-9);
        c = [pose[0], pose[1]];
      }
      expect(Math.abs(totalLon)).toBeGreaterThan(355);
      expect(Math.abs(totalLon)).toBeLessThan(365);
      expect(Math.sign(totalLon)).toBe(sign);
      expect(maxErr).toBeLessThan(0.5);
    }

    // 3. Diagonal drag pushing directly into the North Pole never reverses spin direction at the polar clamp.
    let diagCenter: [number, number] = [0, 85];
    let dxPx = 640, dyPx = 260;
    for (let s = 0; s < 12; s++) {
      view.update(diagCenter[0], diagCenter[1], zoom, 0, 0, 1, 1, width, height);
      const anc = view.unproject(dxPx, dyPx)!;
      expect(solver.drag(pose, anc, [dxPx + 10, dyPx + 10], [dxPx, dyPx], diagCenter, zoom, 0, 0, width, height, true)).toBe(true);
      const dLon = ((pose[0] - diagCenter[0] + 540) % 360) - 180;
      expect(dLon).toBeGreaterThan(0);
      expect(pose[1]).toBeLessThanOrEqual(MAX_CONSTRAINED_POLAR_LAT + 1e-9);
      expect(pose[2]).toBe(0);
      diagCenter = [pose[0], pose[1]];
      dxPx += 10;
      dyPx += 10;
    }

    // 4. Straight vertical drags passing dead-center or 1 px beside the North Pole cause no 180° meridian whip.
    for (const offPx of [0, 1, 3]) {
      let c: [number, number] = [20, 88];
      view.update(c[0], c[1], zoom, 0, 0, 1, 1, width, height);
      const polePx = view.project(0, 90)!;
      let py = polePx[1] - 40;
      let maxJump = 0;
      for (let s = 0; s < 10; s++) {
        view.update(c[0], c[1], zoom, 0, 0, 1, 1, width, height);
        const anc = view.unproject(polePx[0] + offPx, py)!;
        expect(solver.drag(pose, anc, [polePx[0] + offPx, py + 10], [polePx[0] + offPx, py], c, zoom, 0, 0, width, height, true)).toBe(true);
        maxJump = Math.max(maxJump, Math.abs(((pose[0] - c[0] + 540) % 360) - 180));
        expect(pose[1]).toBeLessThanOrEqual(MAX_CONSTRAINED_POLAR_LAT + 1e-9);
        c = [pose[0], pose[1]];
        py += 10;
      }
      expect(maxJump).toBeLessThan(offPx === 0 ? 1e-6 : 10);
    }

    // 5. Oblique polar drag (pitch 45°, bearing 35°) and equatorial eastern-limb drag stay sub-pixel accurate.
    view.update(30, 86, zoom, 35, 45, 1, 1, 900, 600);
    const obliqueAnc = view.unproject(480, 320)!;
    expect(solver.drag(pose, obliqueAnc, [495, 310], [480, 320], [30, 86], zoom, 35, 45, 900, 600, true)).toBe(true);
    view.update(pose[0], pose[1], zoom, 35, 45, 1, 1, 900, 600);
    const obliqueProj = view.project(obliqueAnc[0], obliqueAnc[1])!;
    expect(Math.hypot(obliqueProj[0] - 495, obliqueProj[1] - 310)).toBeLessThan(1e-2);

    view.update(0, 0, zoom, 0, 0, 1, 1, width, height);
    const eastLimbPx = view.project(65, 0)!;
    const eastLimbAnc = view.unproject(eastLimbPx[0], eastLimbPx[1])!;
    expect(solver.drag(pose, eastLimbAnc, [eastLimbPx[0], eastLimbPx[1] - 12], eastLimbPx, [0, 0], zoom, 0, 0, width, height, true)).toBe(true);
    view.update(pose[0], pose[1], zoom, 0, 0, 1, 1, width, height);
    const eastLimbProj = view.project(eastLimbAnc[0], eastLimbAnc[1])!;
    expect(Math.hypot(eastLimbProj[0] - eastLimbPx[0], eastLimbProj[1] - (eastLimbPx[1] - 12))).toBeLessThan(1e-2);
  });
});
