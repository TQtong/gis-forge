/** Ground-locked mouse and touch input for the WGS84 endpoint of UnifiedView. */
import { WGS84_A, WGS84_E2 } from '../../core/src/geo/ellipsoid.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';
import { UnifiedView } from './unified-view.ts';

/** Preset and geographic angles are degrees, trigonometry uses radians. */
const RAD = Math.PI / 180;
/** Bound the cost of a pointer event at the limb or a polar turning point. */
const MAX_ITERATIONS = 20;
/** Halving the proposed step keeps the solution on the local visible branch. */
const MAX_HALVINGS = 10;
/** Probe roughly one decimetre of the meridian for the local latitude derivative. */
const PROBE_DEGREES = 1e-6;
/** Fraction of a CSS pixel below which the anchor is effectively stationary. */
const PIXEL_EPSILON = 1e-7;
/** Float64 round-off allowance for ECEF subtraction, rotation and projection. */
const POSITION_EPSILON = 16 * Number.EPSILON * WGS84_A;

/**
 * Estimate the continuous branch by rotating the picked geodetic normal around
 * local east. This is exact on a sphere with uniform scale. Subsequent picks
 * account for WGS84 flattening and any change in camera scale with latitude.
 * @param anchor Ground longitude and latitude in degrees.
 * @param hit Target pixel's current longitude and latitude in degrees.
 * @param lon Starting central meridian in degrees.
 * @param lat Starting centre latitude in degrees.
 * @returns Trial centre latitude in degrees.
 * @example seedLatitude([30, 85], [35, 86], 30, 84)
 */
function seedLatitude(anchor: readonly [number, number], hit: readonly [number, number],
  lon: number, lat: number): number {
  // In the central meridian's frame Y is east. Rotation preserves Y and
  // changes only the normal's meridional X and polar Z components.
  const angle = (hit[0] - lon) * RAD;
  const cos = Math.cos(hit[1] * RAD);
  const x = cos * Math.cos(angle), y = cos * Math.sin(angle);
  // Either sign of X can produce the target latitude. Use the original
  // anchor's side of the pole to avoid a jump to the opposite branch.
  const sign = Math.cos((wrapLongitude(anchor[0]) - lon) * RAD) >= 0 ? 1 : -1;
  const targetX = sign * Math.sqrt(Math.max(0, Math.cos(anchor[1] * RAD) ** 2 - y * y));
  const before = Math.atan2(Math.sin(hit[1] * RAD), x);
  const after = Math.atan2(Math.sin(anchor[1] * RAD), targetX);
  return Math.max(-90, Math.min(90, lat + wrapLongitude((after - before) / RAD)));
}

/**
 * Solve changes of globe centre in a private camera. Trials never affect the
 * rendered matrices, and all projection outputs are reused between events.
 * @example const solver = new UnifiedAnchorSolver()
 * @stability internal
 */
export class UnifiedAnchorSolver {
  /** Scratch camera using exactly the same globe fit, clipping and picking as the scene. */
  private readonly view = new UnifiedView();
  /** Surface intersection, longitude and latitude in degrees. */
  private readonly hit: [number, number] = [0, 0];
  /** Candidate verification in CSS pixels. */
  private readonly pixel: [number, number] = [0, 0];

  /**
   * Fit a visible ground point to the pointer or pinch midpoint at the new zoom.
   * An oblate ellipsoid is invariant under rotation around its polar axis. The
   * picked latitude therefore depends only on centre latitude. Solve that one
   * equation, then turn the central meridian to match longitude exactly.
   * @param out Destination centre in degrees. May alias any input pair.
   * @param anchor WGS84 ground location in degrees before the gesture.
   * @param point Desired position from the top left in CSS pixels.
   * @param center Last displayed centre, longitude and latitude in degrees.
   * @param zoom Target zoom.
   * @param bearing Clockwise from north in degrees.
   * @param pitch Tilt from nadir in degrees.
   * @param width CSS viewport width.
   * @param height CSS viewport height.
   * @returns False without writing for invalid input, sky, occlusion or an unreachable target.
   * @example solver.solve(out, [117, 40], [470, 350], [116, 39], 3, 0, 0, 920, 760)
   * @stability internal
   */
  solve(out: [number, number], anchor: readonly [number, number], point: readonly [number, number],
    center: readonly [number, number], zoom: number, bearing: number, pitch: number,
    width: number, height: number): boolean {
    if (!out || !point || !anchor || !Number.isFinite(anchor[0]) || !Number.isFinite(anchor[1]) ||
        Math.abs(anchor[1]) > 90 || !this.prepare(center, zoom, bearing, pitch, width, height)) return false;
    const x = point[0], y = point[1], view = this.view;
    if (!view.unproject(x, y, this.hit)) return false;

    // Near a pole the latitude derivative can vanish or reverse sign between
    // events. Choose the branch geometrically before refining the intersection.
    const base = wrapLongitude(center[0]);
    const trial = seedLatitude(anchor, this.hit, base, center[1]);
    if (trial !== center[1] && this.refine(out, anchor, x, y, base, trial, zoom, bearing, pitch, width, height)) {
      return true;
    }
    // A trial at the limb may see sky. Retry from the last known visible ray.
    return this.refine(out, anchor, x, y, base, center[1], zoom, bearing, pitch, width, height);
  }

  /**
   * Refine a latitude by damped Newton steps, accepting only a forward-projected hit.
   * @param out Destination in degrees, written on convergence only.
   * @param anchor Ground longitude and latitude in degrees.
   * @param x Target horizontal CSS pixel.
   * @param y Target vertical CSS pixel.
   * @param base Starting central meridian in degrees.
   * @param lat Trial centre latitude in degrees.
   * @param zoom Target zoom.
   * @param bearing Azimuth in degrees.
   * @param pitch Tilt in degrees.
   * @param width CSS width.
   * @param height CSS height.
   * @returns Whether the anchor is visible at the target pixel.
   * @example this.refine(out, anchor, 470, 350, 116, 39, 3, 0, 0, 920, 760)
   */
  private refine(out: [number, number], anchor: readonly [number, number], x: number, y: number,
    base: number, lat: number, zoom: number, bearing: number, pitch: number, width: number, height: number): boolean {
    const view = this.view;
    view.update(base, lat, zoom, bearing, pitch, 1, 1, width, height);
    if (!view.unproject(x, y, this.hit)) return false;
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const residual = this.hit[1] - anchor[1];
      // At either pole all meridians represent the same point. Keeping the old
      // one prevents a spurious spin from atan2 on a near-zero horizontal vector.
      const lon = Math.abs(anchor[1]) === 90 ? base :
        wrapLongitude(base + wrapLongitude(wrapLongitude(anchor[0]) - this.hit[0]));
      view.update(lon, lat, zoom, bearing, pitch, 1, 1, width, height);
      const pixel = view.project(anchor[0], anchor[1], 0, this.pixel);
      const tolerance = Math.max(PIXEL_EPSILON, POSITION_EPSILON / view.resolution);
      if (pixel && Math.hypot(pixel[0] - x, pixel[1] - y) <= tolerance) {
        out[0] = lon;
        out[1] = lat;
        return true;
      }

      // Include the camera's latitude-dependent resolution in the derivative.
      // Probe inward at the poles and reverse the probe if it falls in the sky.
      let probe = lat + (lat > 0 ? -PROBE_DEGREES : PROBE_DEGREES);
      view.update(base, probe, zoom, bearing, pitch, 1, 1, width, height);
      if (!view.unproject(x, y, this.hit)) {
        probe = 2 * lat - probe;
        if (Math.abs(probe) > 90) return false;
        view.update(base, probe, zoom, bearing, pitch, 1, 1, width, height);
        if (!view.unproject(x, y, this.hit)) return false;
      }
      const slope = (this.hit[1] - anchor[1] - residual) / (probe - lat);
      if (!Number.isFinite(slope) || slope === 0) return false;

      // Backtrack if Newton overshoots a turning point or loses the silhouette.
      // A fixed bearing can make the requested latitude physically unreachable.
      // Keep the next latitude in range even when adding the rounded delta
      // to a large latitude would go just beyond a pole.
      let step = Math.min(90, Math.max(-90, lat - residual / slope)) - lat;
      let improved = false;
      for (let j = 0; j <= MAX_HALVINGS && lat + step !== lat; j++, step /= 2) {
        const next = Math.max(-90, Math.min(90, lat + step));
        view.update(base, next, zoom, bearing, pitch, 1, 1, width, height);
        if (view.unproject(x, y, this.hit) && Math.abs(this.hit[1] - anchor[1]) < Math.abs(residual)) {
          lat = next;
          improved = true;
          break;
        }
      }
      if (!improved) return false;
    }
    return false;
  }

  /**
   * Rotate continuously for a drag starting over sky or leaving the visible globe.
   * @param out Destination centre in degrees. May alias center.
   * @param dx Current minus previous pointer X in CSS pixels, right positive.
   * @param dy Current minus previous pointer Y in CSS pixels, down positive.
   * @param center Previous geographic centre in degrees.
   * @param zoom Current zoom.
   * @param bearing Clockwise from north in degrees.
   * @param pitch Tilt from nadir in degrees.
   * @param width CSS viewport width.
   * @param height CSS viewport height.
   * @returns True on success. Invalid input leaves out untouched.
   * @example solver.pan(out, 10, -5, [120, 87], 2.25, 0, 0, 920, 760)
   * @stability internal
   */
  pan(out: [number, number], dx: number, dy: number, center: readonly [number, number],
    zoom: number, bearing: number, pitch: number, width: number, height: number): boolean {
    if (!out || !Number.isFinite(dx) || !Number.isFinite(dy) ||
        !this.prepare(center, zoom, bearing, pitch, width, height)) return false;
    const latitude = center[1] * RAD;
    const e = 1 - WGS84_E2 * Math.sin(latitude) ** 2;
    const n = WGS84_A / Math.sqrt(e) / this.view.resolution;
    // Parallel and meridian radii in pixels per radian, using the local
    // WGS84 tangent. Pitch foreshortens only the vertical screen component.
    const parallel = n * Math.cos(latitude), meridian = n * (1 - WGS84_E2) / e;
    const angle = wrapLongitude(bearing) * RAD, cb = Math.cos(angle), sb = Math.sin(angle);
    const cp = Math.cos(pitch * RAD);
    // A half-screen minimum radius bounds rotation over the poles or horizon.
    // atan limits coalesced or very large pointer moves to a quarter turn.
    const radius = Math.min(width, height) / 2;
    const east = -dx * cb / Math.max(radius, parallel) + dy * sb / Math.max(radius, parallel * cp);
    const north = dx * sb / Math.max(radius, meridian) + dy * cb / Math.max(radius, meridian * cp);
    if (Number.isNaN(east) || Number.isNaN(north)) return false;
    out[0] = wrapLongitude(wrapLongitude(center[0]) + Math.atan(east) / RAD);
    out[1] = Math.min(90, Math.max(-90, center[1] + Math.atan(north) / RAD));
    return true;
  }

  /**
   * Validate the camera against the actual endpoint contract before any iteration.
   * @param center Previous centre in degrees.
   * @param zoom Target zoom.
   * @param bearing Azimuth in degrees.
   * @param pitch Tilt in degrees.
   * @param width CSS width.
   * @param height CSS height.
   * @returns False on invalid camera parameters. Other failures propagate.
   * @example this.prepare([0, 0], 3, 0, 0, 800, 600)
   */
  private prepare(center: readonly [number, number], zoom: number, bearing: number, pitch: number,
    width: number, height: number): boolean {
    if (!center) return false;
    try {
      this.view.update(center[0], center[1], zoom, bearing, pitch, 1, 1, width, height);
      return true;
    } catch (error) {
      if (error instanceof GeoForgeError && error.code === GeoForgeErrorCode.INVALID_PROJECTION) return false;
      throw error;
    }
  }
}
