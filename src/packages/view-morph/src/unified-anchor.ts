/** Ground-locked mouse and touch input for the WGS84 endpoint of UnifiedView. */
import { WGS84_A, WGS84_E2, geodeticToECEF } from '../../core/src/geo/ellipsoid.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';
import { UnifiedView } from './unified-view.ts';

/** Preset and geographic angles are degrees, trigonometry uses radians. */
const RAD = Math.PI / 180;
/** Bound the cost of a pointer event at the limb or a polar turning point. */
const MAX_ITERATIONS = 20;
/** Bound minimal-twist 3D rotation refinements on the oblate WGS84 ellipsoid. */
const MAX_GLOBE_ITERATIONS = 16;
/** Halving the proposed step keeps the solution on the local visible branch. */
const MAX_HALVINGS = 10;
/** Damped halvings for spherical frame rotations near oblique limbs. */
const MAX_GLOBE_HALVINGS = 6;
/** Probe roughly one decimetre of the meridian for the local latitude derivative. */
const PROBE_DEGREES = 1e-6;
/** Fraction of a CSS pixel below which the anchor is effectively stationary. */
const PIXEL_EPSILON = 1e-7;
/** Sub-pixel convergence fallback after the full 3D ellipsoid iteration budget. */
const GLOBE_FALLBACK_PIXEL_EPSILON = 1e-4;
/** Float64 round-off allowance for ECEF subtraction, rotation and projection. */
const POSITION_EPSILON = 16 * Number.EPSILON * WGS84_A;
/** Latitude threshold (degrees) where converging meridians require 3D spherical pole continuation. */
const POLAR_ZONE_LAT = 75;
/** Polar singularity cap (degrees) above which fixed-bearing refinement always hands off to 3D frame rotation. */
const POLAR_CAP_LAT = 89;
/** Minimum great-circle step (degrees, ~5.5 km) that counts as macro polar navigation rather than street-scale panning. */
const MACRO_STEP_DEG = 0.05;
/** Maximum allowed single-step screen twist (degrees) in fixed-bearing mode before switching to minimal-twist 3D rotation. */
const MAX_FIXED_TWIST_DEG = 8;
/** Maximum twist-to-translation ratio allowed in fixed-bearing mode before switching to 3D frame rotation. */
const MAX_TWIST_RATIO = 2.5;
/** Horizontal normal length below which longitude is indeterminate and the previous meridian is retained. */
const POLE_RHO_EPSILON = 1e-12;
/** Minimum cross-product magnitude defining a valid 3D rotation axis. */
const ROTATION_SIN_EPSILON = 1e-15;
/**
 * Maximum absolute latitude (degrees) permitted under Cesium-aligned `UNIT_Z` polar-axis locking.
 * Mirrors CesiumJS `Camera.js` `rotateVertical` `EPSILON2 = 1e-2 rad` polar margin (`90° - 0.573° ≈ 89.427°`),
 * keeping both poles viewable while preventing over-the-pole gimbal flips and upside-down inversion.
 */
export const MAX_CONSTRAINED_POLAR_LAT = 90 - (1e-2 * 180) / Math.PI;
/** Bound spherical refinement passes for constrained `UNIT_Z` globe drags (O(1) per pass). */
const MAX_CONSTRAINED_ITERATIONS = 6;
/** Convergence threshold in degrees for constrained polar dragging when latitude hits the polar clamp. */
const CONSTRAINED_ANGLE_EPSILON_DEG = 1e-6;
/** Screen-space radius (CSS px) around the exact polar spindle where azimuthal whips are smoothly attenuated. */
const POLAR_SPINDLE_CORE_PX = 10;
/** Upper bound (radians) on the polar spindle attenuation core so overview circular orbits stay unattenuated. */
const MAX_POLAR_SPINDLE_CORE_RAD = 0.04;
/** Minimum effective lever arm (CSS px) bounding single-event polar spin rate when grazing within 1-3 px of a pole. */
const MIN_POLAR_SPIN_LEVER_PX = 16;
/** Meridional plane projection radius below which equatorial east/west limb drags blend with geocentric latitude delta. */
const MERIDIAN_LIMB_BLEND_RADIUS = 0.35;

/**
 * Wrap an angle in radians into `(-π, π]` using `atan2` to eliminate branch jumps at `±π`.
 * @param radians Angle delta in radians.
 * @returns Principal angle in radians within `(-π, π]`.
 * @example wrapRadians(Math.PI * 1.5)
 */
function wrapRadians(radians: number): number {
  return Math.atan2(Math.sin(radians), Math.cos(radians));
}

/**
 * Clamp a candidate latitude under Cesium-aligned polar-axis locking without forcing an abrupt
 * backward jump when the camera starts programmatically beyond `±MAX_CONSTRAINED_POLAR_LAT`.
 * @param lat Candidate latitude in degrees.
 * @param currentLat Starting camera centre latitude in degrees.
 * @returns Constrained latitude in degrees that never crosses either geographic pole.
 * @example clampConstrainedLatitude(89.9, 89.2)
 */
function clampConstrainedLatitude(lat: number, currentLat: number): number {
  const northLimit = Math.max(MAX_CONSTRAINED_POLAR_LAT, Math.min(90, currentLat));
  const southLimit = Math.min(-MAX_CONSTRAINED_POLAR_LAT, Math.max(-90, currentLat));
  return Math.max(southLimit, Math.min(northLimit, lat));
}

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
 * Build the camera's horizon-level orthonormal right/ahead/up basis in ECEF.
 * @param rOut Destination screen-right unit vector (length 3).
 * @param aOut Destination screen-up/ahead unit vector (length 3).
 * @param uOut Destination geodetic outward normal at centre (length 3).
 * @param lonDeg Centre longitude in degrees.
 * @param latDeg Centre latitude in degrees.
 * @param bearingDeg Clockwise azimuth from local north in degrees.
 * @example buildBasis(r, a, u, 116.4, 39.9, 0)
 */
function buildBasis(
  rOut: Float64Array,
  aOut: Float64Array,
  uOut: Float64Array,
  lonDeg: number,
  latDeg: number,
  bearingDeg: number,
): void {
  const lon = lonDeg * RAD, lat = latDeg * RAD, b = bearingDeg * RAD;
  const sl = Math.sin(lon), cl = Math.cos(lon);
  const sp = Math.sin(lat), cp = Math.cos(lat);
  const sb = Math.sin(b), cb = Math.cos(b);
  const ex = -sl, ey = cl;
  const nx = -sp * cl, ny = -sp * sl, nz = cp;
  uOut[0] = cp * cl; uOut[1] = cp * sl; uOut[2] = sp;
  rOut[0] = cb * ex - sb * nx; rOut[1] = cb * ey - sb * ny; rOut[2] = -sb * nz;
  aOut[0] = sb * ex + cb * nx; aOut[1] = sb * ey + cb * ny; aOut[2] = cb * nz;
}

/**
 * Rotate a 3D vector around a unit axis using Rodrigues' formula without allocating.
 * @param out Destination vector (length 3), may not alias v or axis.
 * @param v Input vector (length 3).
 * @param axis Unit rotation axis (length 3).
 * @param sinA Sine of rotation angle.
 * @param cosA Cosine of rotation angle.
 * @example rotateVector(out, v, axis, Math.sin(a), Math.cos(a))
 */
function rotateVector(
  out: Float64Array,
  v: Float64Array,
  axis: Float64Array,
  sinA: number,
  cosA: number,
): void {
  const ax = axis[0], ay = axis[1], az = axis[2];
  const vx = v[0], vy = v[1], vz = v[2];
  const dot = ax * vx + ay * vy + az * vz;
  const cx = ay * vz - az * vy;
  const cy = az * vx - ax * vz;
  const cz = ax * vy - ay * vx;
  const oneMinusCos = 1 - cosA;
  out[0] = vx * cosA + cx * sinA + ax * dot * oneMinusCos;
  out[1] = vy * cosA + cy * sinA + ay * dot * oneMinusCos;
  out[2] = vz * cosA + cz * sinA + az * dot * oneMinusCos;
}

/**
 * Recover canonical `[lon, lat, bearing]` in degrees from a rotated horizon-level basis.
 * At the exact poles (`rho <= 1e-12`), retains the previous meridian while resolving the
 * continuous tangent azimuth so camera orientation has zero discontinuity.
 * @param out Destination `[lon, lat, bearing]` tuple in degrees.
 * @param ahead Rotated screen-up/ahead unit vector in ECEF.
 * @param up Rotated geodetic outward normal in ECEF.
 * @param fallbackLonDeg Previous longitude in degrees for exact-pole continuity.
 * @example extractPose(out, ahead, up, 116.4)
 */
function extractPose(
  out: [number, number, number],
  ahead: Float64Array,
  up: Float64Array,
  fallbackLonDeg: number,
): void {
  const uLen = Math.hypot(up[0], up[1], up[2]);
  const ux = up[0] / uLen, uy = up[1] / uLen;
  const uz = Math.max(-1, Math.min(1, up[2] / uLen));
  const latRad = Math.asin(uz);
  const rho = Math.hypot(ux, uy);
  const lonRad = rho > POLE_RHO_EPSILON ? Math.atan2(uy, ux) : wrapLongitude(fallbackLonDeg) * RAD;
  const sl = Math.sin(lonRad), cl = Math.cos(lonRad);
  const sp = Math.sin(latRad), cp = Math.cos(latRad);
  // Express rotated screen-up in the new local ENU tangent plane to recover bearing exactly.
  const ae = -sl * ahead[0] + cl * ahead[1];
  const an = -sp * cl * ahead[0] - sp * sl * ahead[1] + cp * ahead[2];
  out[0] = wrapLongitude(lonRad / RAD);
  out[1] = latRad / RAD;
  out[2] = wrapLongitude(Math.atan2(ae, an) / RAD);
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
  /** Reusable `[lon, lat]` scratch pair for fixed-bearing trials inside `drag`. */
  private readonly pair: [number, number] = [0, 0];
  /** Reusable `[lon, lat]` scratch pair for constrained pan fallback inside `drag`. */
  private readonly panPair: [number, number] = [0, 0];
  /** Reusable `[lon, lat, bearing]` scratch pose for 3D spherical rotation trials. */
  private readonly trialPose: [number, number, number] = [0, 0, 0];
  /** Scratch ECEF vectors for zero-allocation Rodrigues frame rotations. */
  private readonly ecef = new Float64Array(3);
  private readonly anchorDir = new Float64Array(3);
  private readonly hitDir = new Float64Array(3);
  private readonly rotAxis = new Float64Array(3);
  private readonly r0 = new Float64Array(3);
  private readonly a0 = new Float64Array(3);
  private readonly u0 = new Float64Array(3);
  private readonly r1 = new Float64Array(3);
  private readonly a1 = new Float64Array(3);
  private readonly u1 = new Float64Array(3);
  private readonly rPt = new Float64Array(3);
  private readonly aPt = new Float64Array(3);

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
   * Solve a 3D globe gesture (`[lon, lat, bearing]` in degrees).
   *
   * When `constrainPolarAxis` is `true` (default, matching CesiumJS `camera.constrainedAxis = UNIT_Z`),
   * horizontal motion rotates around Earth's polar axis and vertical motion clamps smoothly before
   * crossing the North or South Pole (`±MAX_CONSTRAINED_POLAR_LAT`) while keeping `bearing` locked
   * (no over-the-pole inversion, no 180° meridian snap, and no roll drift).
   *
   * When `constrainPolarAxis` is explicitly set to `false` (matching CesiumJS `constrainedAxis = undefined`),
   * mid-latitudes remain fixed-bearing while polar navigation switches seamlessly to minimal-twist 3D
   * Rodrigues frame rotation across `±90°`.
   *
   * @param out Destination `[lon, lat, bearing]` in degrees, untouched on failure.
   * @param anchor Ground location under `previous` before the gesture, or null for sky.
   * @param point New pointer position in CSS pixels.
   * @param previous Previous pointer position in CSS pixels.
   * @param center Previous geographic centre in degrees.
   * @param zoom Target zoom level.
   * @param bearing Current clockwise bearing from north in degrees.
   * @param pitch Current tilt from nadir in degrees.
   * @param width CSS viewport width.
   * @param height CSS viewport height.
   * @param constrainPolarAxis Lock rotation to Earth's N-S axis (`true`, Cesium default) or allow free over-the-pole trackball (`false`).
   * @returns True when `out` received a valid updated pose; false leaves `out` untouched.
   * @example solver.drag(pose, anchor, [460, 400], [460, 380], [116.4, 88], 2.25, 0, 0, 920, 760)
   * @stability internal
   */
  drag(
    out: [number, number, number],
    anchor: readonly [number, number] | null,
    point: readonly [number, number],
    previous: readonly [number, number],
    center: readonly [number, number],
    zoom: number,
    bearing: number,
    pitch: number,
    width: number,
    height: number,
    constrainPolarAxis = true,
  ): boolean {
    if (
      !out ||
      !point ||
      !previous ||
      !Number.isFinite(point[0]) ||
      !Number.isFinite(point[1]) ||
      !Number.isFinite(previous[0]) ||
      !Number.isFinite(previous[1]) ||
      (anchor !== null && (!Number.isFinite(anchor[0]) || !Number.isFinite(anchor[1]) || Math.abs(anchor[1]) > 90)) ||
      !this.prepare(center, zoom, bearing, pitch, width, height)
    ) {
      return false;
    }

    const dx = point[0] - previous[0];
    const dy = point[1] - previous[1];
    // Pure wheel or double-click zoom must never rotate bearing or invent lateral pan over sky.
    if (dx === 0 && dy === 0) {
      if (!anchor) return false;
      if (!this.solve(this.pair, anchor, point, center, zoom, bearing, pitch, width, height)) return false;
      out[0] = this.pair[0];
      out[1] = this.pair[1];
      out[2] = bearing;
      return true;
    }

    // Default Cesium-aligned UNIT_Z polar axis lock: decompose surface drags directly into
    // spherical (deltaPhi around UNIT_Z, deltaLat around local east) so spinning above, below,
    // around, or diagonally against either pole tracks the cursor smoothly without sign flips
    // or expensive Newton fallback stalls. Fall back to clamped screen-space pan only over sky.
    if (constrainPolarAxis) {
      if (anchor !== null && this.dragConstrained(this.pair, anchor, point, previous, center, zoom, bearing, pitch, width, height)) {
        out[0] = this.pair[0];
        out[1] = this.pair[1];
        out[2] = bearing;
        return true;
      }

      if (!this.pan(this.panPair, dx, dy, center, zoom, bearing, pitch, width, height)) return false;
      out[0] = this.panPair[0];
      out[1] = clampConstrainedLatitude(this.panPair[1], center[1]);
      out[2] = bearing;
      return true;
    }

    // Unconstrained mode (constrainPolarAxis === false): away from polar singularities prefer
    // fixed-bearing ground lock so mid-latitude and street-scale pans keep North upright.
    if (anchor !== null && Math.abs(center[1]) < POLAR_CAP_LAT) {
      if (this.solve(this.pair, anchor, point, center, zoom, bearing, pitch, width, height)) {
        const [moveDeg, twistDeg] = this.measureMotion(center[0], center[1], bearing, this.pair[0], this.pair[1], bearing);
        const nearPoleMacro =
          Math.max(Math.abs(center[1]), Math.abs(this.pair[1])) >= POLAR_ZONE_LAT && moveDeg >= MACRO_STEP_DEG;
        const excessiveTwist = twistDeg > Math.max(MAX_FIXED_TWIST_DEG, MAX_TWIST_RATIO * moveDeg);
        if (!nearPoleMacro && !excessiveTwist && Math.abs(this.pair[1]) < POLAR_CAP_LAT) {
          out[0] = this.pair[0];
          out[1] = this.pair[1];
          out[2] = bearing;
          return true;
        }
      }
    }

    // Determine whether the drag enters or acts within a polar cap where fixed-bearing
    // clamping would stall or cause a 180° flip; mid-latitude sky/limb drags stay fixed-bearing.
    const panFixedOk = this.pan(this.pair, dx, dy, center, zoom, bearing, pitch, width, height);
    const polarDrag =
      Math.abs(center[1]) >= POLAR_ZONE_LAT ||
      (anchor !== null && Math.abs(anchor[1]) >= POLAR_ZONE_LAT) ||
      !panFixedOk ||
      Math.abs(this.pair[1]) >= POLAR_ZONE_LAT;

    if (!polarDrag) {
      out[0] = this.pair[0];
      out[1] = this.pair[1];
      out[2] = bearing;
      return true;
    }

    // Inside unconstrained polar navigation, prefer exact ground-locked 3D spherical rotation and fall back
    // to smooth unbounded 3D Rodrigues pan when the pointer moves onto sky or beyond the limb.
    if (anchor !== null && this.solveGlobe(out, anchor, point, center, zoom, bearing, pitch, width, height)) {
      return true;
    }
    return this.panGlobe(out, dx, dy, center, zoom, bearing, pitch, width, height);
  }

  /**
   * Compute both the great-circle angular travel and spurious parallel-transport screen
   * twist (both in degrees) between two camera poses.
   * @param lon0 Starting longitude in degrees.
   * @param lat0 Starting latitude in degrees.
   * @param bearing0 Starting bearing in degrees.
   * @param lon1 Candidate longitude in degrees.
   * @param lat1 Candidate latitude in degrees.
   * @param bearing1 Candidate bearing in degrees.
   * @returns Tuple `[moveDeg, twistDeg]` using reusable `this.hit` storage.
   * @example this.measureMotion(116, 88, 0, -64, 89, 0)
   */
  private measureMotion(
    lon0: number,
    lat0: number,
    bearing0: number,
    lon1: number,
    lat1: number,
    bearing1: number,
  ): readonly [number, number] {
    buildBasis(this.r0, this.a0, this.u0, lon0, lat0, bearing0);
    buildBasis(this.r1, this.a1, this.u1, lon1, lat1, bearing1);
    const cx = this.u0[1] * this.u1[2] - this.u0[2] * this.u1[1];
    const cy = this.u0[2] * this.u1[0] - this.u0[0] * this.u1[2];
    const cz = this.u0[0] * this.u1[1] - this.u0[1] * this.u1[0];
    const sinM = Math.hypot(cx, cy, cz);
    const cosM = Math.max(-1, Math.min(1, this.u0[0] * this.u1[0] + this.u0[1] * this.u1[1] + this.u0[2] * this.u1[2]));
    const moveDeg = Math.atan2(sinM, cosM) / RAD;

    if (sinM > ROTATION_SIN_EPSILON) {
      this.rotAxis[0] = cx / sinM;
      this.rotAxis[1] = cy / sinM;
      this.rotAxis[2] = cz / sinM;
      rotateVector(this.rPt, this.r0, this.rotAxis, sinM, cosM);
      rotateVector(this.aPt, this.a0, this.rotAxis, sinM, cosM);
    } else if (cosM >= 0) {
      this.rPt.set(this.r0);
      this.aPt.set(this.a0);
    } else {
      // Antipodal jump: maximal twist forces immediate handoff to 3D frame rotation.
      this.hit[0] = 180;
      this.hit[1] = 180;
      return this.hit;
    }

    const cosT = this.r1[0] * this.rPt[0] + this.r1[1] * this.rPt[1] + this.r1[2] * this.rPt[2];
    const sinT = this.r1[0] * this.aPt[0] + this.r1[1] * this.aPt[1] + this.r1[2] * this.aPt[2];
    this.hit[0] = moveDeg;
    this.hit[1] = Math.abs(Math.atan2(sinT, cosT) / RAD);
    return this.hit;
  }

  /**
   * Solve a single constrained `UNIT_Z` globe drag step using CesiumJS-aligned spherical
   * `(deltaPhi, deltaLat)` decomposition with zero-branch meridional elevation angles.
   *
   * Because the WGS84 ellipsoid is axially symmetric around `UNIT_Z`, rotating centre longitude by
   * `deltaPhi` aligns the current cursor hit onto the anchor's meridian regardless of `bearing`,
   * while comparing the meridian-plane angles `atan2(p_z, p_m)` in `(lonNew, lonOld)` handles
   * near-side, far-side, 3/9-o'clock circular orbits, and across-pole drags continuously without
   * branch discontinuities. Latitude is clamped independently at `±MAX_CONSTRAINED_POLAR_LAT` so
   * azimuthal spinning remains fully responsive even while pressed against either pole stop.
   *
   * @param out Destination `[lon, lat]` pair in degrees, untouched when `point` misses Earth on step 0.
   * @param anchor Grabbed WGS84 surface location in degrees before the pointer moved.
   * @param point New CSS pixel coordinates.
   * @param previous Previous CSS pixel coordinates used to bound pole-grazing spin velocity.
   * @param center Starting centre `[lon, lat]` in degrees.
   * @param zoom Target zoom level.
   * @param bearing Current bearing in degrees (preserved strictly).
   * @param pitch Current pitch in degrees.
   * @param width CSS viewport width.
   * @param height CSS viewport height.
   * @returns `true` when `out` was updated from a valid ellipsoid intersection; `false` triggers sky pan fallback.
   * @example this.dragConstrained(this.pair, [10, 82], [650, 260], [640, 260], [0, 88], 2.6, 0, 0, 1280, 720)
   */
  private dragConstrained(
    out: [number, number],
    anchor: readonly [number, number],
    point: readonly [number, number],
    previous: readonly [number, number],
    center: readonly [number, number],
    zoom: number,
    bearing: number,
    pitch: number,
    width: number,
    height: number,
  ): boolean {
    const view = this.view;
    const x = point[0], y = point[1];
    const startLon = wrapLongitude(center[0]);
    let lon = startLon;
    let lat = center[1];
    // Screen chord length bounds angular velocity when a drag grazes within pixels of a pole spindle.
    const dragPx = Math.hypot(x - previous[0], y - previous[1]);
    const maxStepPhiDeg = Math.atan(dragPx / MIN_POLAR_SPIN_LEVER_PX) / RAD;

    this.unitSurfaceDir(this.anchorDir, anchor[0], anchor[1]);
    const p0x = this.anchorDir[0], p0y = this.anchorDir[1], p0z = this.anchorDir[2];
    const rho0 = Math.hypot(p0x, p0y);
    const lat0Geo = Math.asin(Math.max(-1, Math.min(1, p0z)));

    for (let iter = 0; iter < MAX_CONSTRAINED_ITERATIONS; iter++) {
      view.update(lon, lat, zoom, bearing, pitch, 1, 1, width, height);
      if (!view.unproject(x, y, this.hit)) {
        // Off-globe drag on the initial sample delegates to smooth clamped screen-space pan.
        if (iter === 0) return false;
        break;
      }

      this.unitSurfaceDir(this.hitDir, this.hit[0], this.hit[1]);
      const p1x = this.hitDir[0], p1y = this.hitDir[1], p1z = this.hitDir[2];
      const rho1 = Math.hypot(p1x, p1y);

      // Azimuthal rotation deltaPhi = wrap(phi(p0) - phi(p1)) computed directly in the equatorial plane.
      let deltaPhiRad = 0;
      let poleDamped = false;
      if (rho0 > POLE_RHO_EPSILON && rho1 > POLE_RHO_EPSILON) {
        const invRho = 1 / (rho0 * rho1);
        const cosD = Math.max(-1, Math.min(1, (p0x * p1x + p0y * p1y) * invRho));
        const sinD = (p0y * p1x - p0x * p1y) * invRho;
        const rawPhi = Math.atan2(sinD, cosD);
        let weight = 1;
        // C1 Hermite damper suppresses sudden 180° flips when dragging head-on across a pole while
        // leaving all normal circular/horizontal/diagonal orbits (|rawPhi| <= 90°) 100% untouched.
        if (cosD < 0) {
          const s = 1 + cosD;
          weight *= s * s * (3 - 2 * s);
          poleDamped = true;
        }
        // Soft polar spindle core prevents 1-3 px near-pole grazing drags from whipping the globe.
        const coreRad = Math.min(MAX_POLAR_SPINDLE_CORE_RAD, (POLAR_SPINDLE_CORE_PX * view.resolution) / WGS84_A);
        const rMin = Math.min(rho0, rho1);
        if (coreRad > 0 && rMin < coreRad * 2.5) {
          const ratio = rMin / coreRad;
          const coreWeight = (ratio * ratio) / (1 + ratio * ratio);
          weight *= coreWeight;
          if (coreWeight < 0.85) poleDamped = true;
        }
        deltaPhiRad = rawPhi * weight;
      }

      const lonOldRad = lon * RAD;
      let totalPhiDeg = wrapLongitude(lon - startLon + deltaPhiRad / RAD);
      if (Math.abs(totalPhiDeg) > maxStepPhiDeg) {
        totalPhiDeg = Math.sign(totalPhiDeg) * maxStepPhiDeg;
        poleDamped = true;
      }
      const lonNew = wrapLongitude(startLon + totalPhiDeg);
      const lonNewRad = lonNew * RAD;

      // Project p0 into the post-spin meridian frame and p1 into the pre-spin meridian frame.
      // Because spin maps p1's azimuth onto p0's, atan2(p_z, p_m) yields the exact signed
      // latitude rotation continuously across near-side, far-side, and 3/9-o'clock pole orbits.
      const p0m = p0x * Math.cos(lonNewRad) + p0y * Math.sin(lonNewRad);
      const p1m = p1x * Math.cos(lonOldRad) + p1y * Math.sin(lonOldRad);
      const rawAlpha = wrapRadians(Math.atan2(p0z, p0m) - Math.atan2(p1z, p1m));
      const rMerid = Math.min(Math.hypot(p0m, p0z), Math.hypot(p1m, p1z));
      let deltaLatRad = rawAlpha;
      if (rMerid < MERIDIAN_LIMB_BLEND_RADIUS) {
        // Near the equatorial east/west limb (the fixed axis of local-east rotation), blend smoothly
        // with direct geocentric latitude difference so grazing limb drags never amplify latitude.
        const t = rMerid / MERIDIAN_LIMB_BLEND_RADIUS;
        const wMerid = t * t * (3 - 2 * t);
        const lat1Geo = Math.asin(Math.max(-1, Math.min(1, p1z)));
        deltaLatRad = wMerid * rawAlpha + (1 - wMerid) * (lat0Geo - lat1Geo);
      }

      const nextLat = clampConstrainedLatitude(lat + deltaLatRad / RAD, center[1]);
      const dLon = Math.abs(wrapLongitude(lonNew - lon));
      const dLat = Math.abs(nextLat - lat);
      lon = lonNew;
      lat = nextLat;

      // When pole-core regularization engaged, accept the regularized single step without re-amplifying it.
      if (poleDamped) break;

      view.update(lon, lat, zoom, bearing, pitch, 1, 1, width, height);
      const tolerance = Math.max(GLOBE_FALLBACK_PIXEL_EPSILON, POSITION_EPSILON / view.resolution);
      const proj = view.project(anchor[0], anchor[1], 0, this.pixel);
      if (
        (proj && Math.hypot(proj[0] - x, proj[1] - y) <= tolerance) ||
        (dLon < CONSTRAINED_ANGLE_EPSILON_DEG && dLat < CONSTRAINED_ANGLE_EPSILON_DEG)
      ) {
        break;
      }
    }

    out[0] = lon;
    out[1] = lat;
    return true;
  }

  /**
   * Convert a geodetic sea-level point into a unit geocentric ECEF direction vector.
   * @param out Destination unit vector (length 3).
   * @param lonDeg Longitude in degrees.
   * @param latDeg Latitude in degrees.
   * @example this.unitSurfaceDir(this.anchorDir, 0, 90)
   */
  private unitSurfaceDir(out: Float64Array, lonDeg: number, latDeg: number): void {
    geodeticToECEF(this.ecef, lonDeg * RAD, latDeg * RAD, 0);
    const len = Math.hypot(this.ecef[0], this.ecef[1], this.ecef[2]);
    out[0] = this.ecef[0] / len;
    out[1] = this.ecef[1] / len;
    out[2] = this.ecef[2] / len;
  }

  /**
   * Solve an exact minimal-twist 3D rotation of the camera frame `(right, ahead, up)`
   * so `anchor` lands at `point` on the oblate WGS84 ellipsoid, smoothly crossing both
   * geographic poles with continuous `(lon, lat, bearing)`.
   * @param out Destination `[lon, lat, bearing]` in degrees, written only on convergence.
   * @param anchor Grabbed WGS84 location in degrees.
   * @param point Desired CSS pixel location.
   * @param center Starting geographic centre in degrees.
   * @param zoom Target zoom.
   * @param bearing Starting bearing in degrees.
   * @param pitch Tilt from nadir in degrees.
   * @param width CSS viewport width.
   * @param height CSS viewport height.
   * @returns True when converged to sub-pixel accuracy; false leaves `out` untouched.
   * @example this.solveGlobe(out, [0, 90], [460, 420], [0, 88], 2.25, 0, 0, 920, 760)
   */
  private solveGlobe(
    out: [number, number, number],
    anchor: readonly [number, number],
    point: readonly [number, number],
    center: readonly [number, number],
    zoom: number,
    bearing: number,
    pitch: number,
    width: number,
    height: number,
  ): boolean {
    const view = this.view;
    const x = point[0], y = point[1];
    let lon = wrapLongitude(center[0]);
    let lat = center[1];
    let b = wrapLongitude(bearing);
    this.unitSurfaceDir(this.anchorDir, anchor[0], anchor[1]);

    for (let iter = 0; iter < MAX_GLOBE_ITERATIONS; iter++) {
      view.update(lon, lat, zoom, b, pitch, 1, 1, width, height);
      const tolerance = Math.max(PIXEL_EPSILON, POSITION_EPSILON / view.resolution);
      const proj = view.project(anchor[0], anchor[1], 0, this.pixel);
      const currentErr = proj ? Math.hypot(proj[0] - x, proj[1] - y) : Infinity;
      if (currentErr <= tolerance) {
        out[0] = lon;
        out[1] = lat;
        out[2] = b;
        return true;
      }
      if (!view.unproject(x, y, this.hit)) return false;
      this.unitSurfaceDir(this.hitDir, this.hit[0], this.hit[1]);

      // Minimal rotation Q mapping current pixel hit direction -> grabbed anchor direction.
      const cx = this.hitDir[1] * this.anchorDir[2] - this.hitDir[2] * this.anchorDir[1];
      const cy = this.hitDir[2] * this.anchorDir[0] - this.hitDir[0] * this.anchorDir[2];
      const cz = this.hitDir[0] * this.anchorDir[1] - this.hitDir[1] * this.anchorDir[0];
      const sinA = Math.hypot(cx, cy, cz);
      const cosA = Math.max(
        -1,
        Math.min(
          1,
          this.hitDir[0] * this.anchorDir[0] + this.hitDir[1] * this.anchorDir[1] + this.hitDir[2] * this.anchorDir[2],
        ),
      );
      if (sinA <= ROTATION_SIN_EPSILON) {
        if (cosA > 0 && currentErr <= GLOBE_FALLBACK_PIXEL_EPSILON) {
          out[0] = lon;
          out[1] = lat;
          out[2] = b;
          return true;
        }
        return false;
      }

      this.rotAxis[0] = cx / sinA;
      this.rotAxis[1] = cy / sinA;
      this.rotAxis[2] = cz / sinA;
      const fullAngle = Math.atan2(sinA, cosA);
      buildBasis(this.r0, this.a0, this.u0, lon, lat, b);

      // Damped line search guarantees monotonic pixel convergence even near oblique limbs.
      let accepted = false;
      let scale = 1;
      for (let h = 0; h <= MAX_GLOBE_HALVINGS; h++, scale *= 0.5) {
        const ang = fullAngle * scale;
        const sa = Math.sin(ang), ca = Math.cos(ang);
        rotateVector(this.a1, this.a0, this.rotAxis, sa, ca);
        rotateVector(this.u1, this.u0, this.rotAxis, sa, ca);
        extractPose(this.trialPose, this.a1, this.u1, lon);
        view.update(this.trialPose[0], this.trialPose[1], zoom, this.trialPose[2], pitch, 1, 1, width, height);
        const nextProj = view.project(anchor[0], anchor[1], 0, this.pixel);
        const nextErr = nextProj ? Math.hypot(nextProj[0] - x, nextProj[1] - y) : Infinity;
        if (nextErr < currentErr) {
          lon = this.trialPose[0];
          lat = this.trialPose[1];
          b = this.trialPose[2];
          accepted = true;
          break;
        }
      }
      if (!accepted) return false;
    }

    view.update(lon, lat, zoom, b, pitch, 1, 1, width, height);
    const finalProj = view.project(anchor[0], anchor[1], 0, this.pixel);
    if (finalProj && Math.hypot(finalProj[0] - x, finalProj[1] - y) <= GLOBE_FALLBACK_PIXEL_EPSILON) {
      out[0] = lon;
      out[1] = lat;
      out[2] = b;
      return true;
    }
    return false;
  }

  /**
   * Rotate the 3D camera frame continuously via Rodrigues rotation when dragging over sky
   * or beyond the silhouette near a pole, eliminating the hard `±90°` latitude clamp.
   * @param out Destination `[lon, lat, bearing]` in degrees.
   * @param dx Pointer delta X in CSS pixels, right positive.
   * @param dy Pointer delta Y in CSS pixels, down positive.
   * @param center Previous geographic centre in degrees.
   * @param zoom Current zoom.
   * @param bearing Current bearing in degrees.
   * @param pitch Current tilt from nadir in degrees.
   * @param width CSS viewport width.
   * @param height CSS viewport height.
   * @returns True on success; false leaves `out` untouched.
   * @example this.panGlobe(out, 0, 20, [116.4, 90], 2.25, 0, 30, 920, 760)
   */
  private panGlobe(
    out: [number, number, number],
    dx: number,
    dy: number,
    center: readonly [number, number],
    zoom: number,
    bearing: number,
    pitch: number,
    width: number,
    height: number,
  ): boolean {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !this.prepare(center, zoom, bearing, pitch, width, height)) {
      return false;
    }
    const latRad = center[1] * RAD;
    const e = 1 - WGS84_E2 * Math.sin(latRad) ** 2;
    const pxPerRad = WGS84_A / Math.sqrt(e) / this.view.resolution;
    const cp = Math.cos(pitch * RAD);
    const radius = Math.min(width, height) / 2;
    // Rightward drag rotates camera toward -right (around -ahead); downward drag rotates toward +ahead (around -right).
    const alpha = Math.atan(dx / Math.max(radius, pxPerRad));
    const beta = Math.atan(dy / Math.max(radius, pxPerRad * cp));
    const angle = Math.hypot(alpha, beta);
    if (!Number.isFinite(angle)) return false;
    if (angle <= ROTATION_SIN_EPSILON) {
      out[0] = wrapLongitude(center[0]);
      out[1] = center[1];
      out[2] = wrapLongitude(bearing);
      return true;
    }
    buildBasis(this.r0, this.a0, this.u0, center[0], center[1], bearing);
    this.rotAxis[0] = (-beta * this.r0[0] - alpha * this.a0[0]) / angle;
    this.rotAxis[1] = (-beta * this.r0[1] - alpha * this.a0[1]) / angle;
    this.rotAxis[2] = (-beta * this.r0[2] - alpha * this.a0[2]) / angle;
    const sa = Math.sin(angle), ca = Math.cos(angle);
    rotateVector(this.a1, this.a0, this.rotAxis, sa, ca);
    rotateVector(this.u1, this.u0, this.rotAxis, sa, ca);
    extractPose(out, this.a1, this.u1, center[0]);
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
