/** Projection and ground picking for a single continuously deformable WGS84 scene. */
import { WGS84_A, WGS84_E2, geodeticToECEF, ecefToGeodetic } from '../../core/src/geo/ellipsoid.ts';
import { intersectWGS84Segment } from '../../core/src/geo/ellipsoid-segment.ts';
import {
  EARTH_CIRCUMFERENCE, MAX_LATITUDE, TILE_SIZE, clampLatitude, groundResolution, lngLatToMercator, mercatorToLngLat,
} from '../../core/src/geo/mercator.ts';
import type { BBox2D } from '../../core/src/math/bbox.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

/** Public angles use degrees. Ellipsoid trigonometry uses radians. */
const RAD = Math.PI / 180;
/** Taper the unused rear quarter of the projected world before its cut. */
const REAR_INTERVAL = Math.PI / 4;
/** Resolve the wrap over at least two float32 steps at half a world. */
const MIN_REAR_INTERVAL = 2 * Math.PI * 2 ** -23;
/** The polar cap lies outside the planar map. Its longitudes converge at the pole. */
const CAP_COSINE = Math.cos(MAX_LATITUDE * RAD);

/**
 * Smoothly join the two planar edges and the polar vertices while bending.
 * @param t Normalized distance to the cut, clamped to [0,1].
 * @returns Hermite interpolation weight.
 * @example taper(0.5)
 */
function taper(t: number): number { return t * t * (3 - 2 * t); }
/** Vertical field of view at the perspective endpoint, in radians. */
const FOV = 45 * RAD;
/** Global overviews retain a latitude-independent globe diameter. */
const OVERVIEW_ZOOM = 2.5;
/** At this zoom the centre resolution matches Web Mercator at every latitude. */
const LOCAL_ZOOM = 6;
/** Minimum vertical and horizontal margin when framing the globe. */
const OVERVIEW_FILL = 0.92;
/** Fit a complete globe at this zoom even on narrow mobile screens. */
const FIT_ZOOM = 2.25;
/** Accommodate distant overview animations and sub-millimetre target-plane scales. */
const MIN_ZOOM = -8;
/** At larger zoom levels Earth-scale coordinates lose significant subpixel precision. */
const MAX_ZOOM = 32;
/** Near distance in fractions of the camera-to-target distance. */
const NEAR_FRACTION = 1 / 1000;
/** Minimum physical clearance between camera near plane and terrain surface in metres. */
const MIN_TERRAIN_CLEARANCE = 5;
/** Monotonic lift passes guaranteeing expanded near planes remain above terrain. */
const COLLISION_PASSES = 3;
/** Floor for the geodetic normal cosine when projecting globe altitude deficits onto local up. */
const MIN_GLOBE_UP_COSINE = 0.25;
/** Far-plane safety multiplier for deep valleys below an elevated target. */
const RELIEF_FAR_PADDING = 4;
/** At grazing incidence include the horizon beyond the nominal camera footprint. */
const HORIZON_PADDING = 2;
/** Round-off allowance for ellipsoid and mixed-surface intersections in metres. */
const HIT_EPSILON = 1e-6;
/** Maximum number of Newton refinements for one geodetic seed. */
const NEWTON_LIMIT = 24;
/** Bound steps near silhouettes and poles to avoid large jumps between folds. */
const MAX_STEP = Math.PI / 3;
/** Coarse angular interval used only when both analytic endpoints miss a bent patch. */
const SEED_STEP = Math.PI / 4;

/**
 * Choose the nearest copy of the map around its central meridian.
 * @param degrees Longitude or relative longitude in degrees.
 * @returns A longitude in [-180,180).
 * @example wrap(181) // -179
 */
function wrap(degrees: number): number {
  const reduced = degrees % 360;
  return reduced < -180 ? reduced + 360 : reduced >= 180 ? reduced - 360 : reduced;
}

/** Terrain elevation sampler and shift metadata for perspective camera collision avoidance. */
export interface UnifiedTerrainConstraint {
  /**
   * Sample the conservative exaggerated terrain elevation in WGS84 metres at `(lon, lat)`,
   * or return null when no terrain covers the location.
   */
  sample(lon: number, lat: number): number | null;
  /**
   * Vertical offset already subtracted from terrain vertices in local ENU metres
   * (`targetElevation * perspective` for relief meshes, `0` for unshifted baked elevation).
   */
  readonly targetShift: number;
  /**
   * Optional exaggerated terrain `[min, max]` elevation bounds in metres for extending
   * the far plane over deep valleys below an elevated target.
   */
  readonly elevationRange?: readonly [number, number];
}

/**
 * A camera anchored at one geographic point. Both endpoints use metres in its
 * east/north/up frame. The GPU receives the matrix and the basis, the CPU keeps
 * the same operations in Float64 for inverse queries and high-zoom input.
 * @stability experimental
 * @example
 * const view = new UnifiedView();
 * view.update(120, 30, 12, 0, 45, 1, 0.5, 1200, 800);
 * const centre = view.unproject(600, 400);
 */
export class UnifiedView {
  /** Column-major local ENU metres to WebGPU clip space, finite reversed Z. */
  readonly vp = new Float32Array(16);
  /** Centre [Mercator X, Mercator Y, ECEF X, ECEF Y, ECEF Z] in metres. */
  readonly origin = new Float64Array(5);
  /** ECEF east unit vector, perpendicular to the central meridian. */
  readonly east = new Float32Array(3);
  /** ECEF north unit vector, tangent to the WGS84 ellipsoid. */
  readonly north = new Float32Array(3);
  /** WGS84 geodetic normal at the centre in ECEF. */
  readonly up = new Float32Array(3);

  private readonly centreECEF = this.origin.subarray(2);
  private readonly right = new Float64Array(3);
  private readonly vertical = new Float64Array(3);
  private readonly forward = new Float64Array(3);
  private readonly local = new Float64Array(3);
  private readonly ecef = new Float64Array(3);
  private readonly rayStart = new Float64Array(3);
  private readonly rayEnd = new Float64Array(3);
  private readonly mercator = new Float64Array(2);
  private readonly geographic = new Float64Array(2);
  private longitude = 0;
  private latitude = 0;
  private sinLon = 0;
  private cosLon = 1;
  private sinLat = 0;
  private cosLat = 1;
  private flatScale = 1;
  private metresPerPixel = 0;
  private range = 0;
  private effectivePitchDeg = 0;
  private nearLimit = 0;
  private farLimit = 0;
  private halfWidth = 0;
  private halfHeight = 0;
  /** 正北向正交视口的宽度，以完整世界为单位。透视和弯曲帧为零。 */
  private span = 0;
  private curvature = 0;
  private rearInterval = MIN_REAR_INTERVAL;
  private inverseFocalDistance = 0;
  private hitLongitude = 0;
  private hitLatitude = 0;
  private hitDepth = Infinity;

  /** Centre scale converting Mercator deltas to local metres. @returns Scale. @example view.scale @stability experimental */
  get scale(): number { return this.flatScale; }
  /**
   * 获取可横向平铺的视口跨度，供栅格和要素共用同一实例范围。
   * @returns 视口覆盖的世界数，非正交地图返回零。
   * @example view.planarWorldSpan
   * @stability internal
   */
  get planarWorldSpan(): number { return this.span; }

  /**
   * 直接由正交视口求地理范围，避免把宽视口两端折回中心后遗漏中间的列。
   * @returns 连续经度范围，达到一周时返回全球经度。其他投影仍需以射线求交。
   * @example view.planarBounds()
   * @stability internal
   */
  planarBounds(): BBox2D | null {
    if (!this.span) return null;
    const half = this.span * 180;
    const dy = this.halfHeight * this.metresPerPixel / this.flatScale;
    // 墨卡托仅在东西方向周期延拓，上下超出正方形的部分不参与瓦片调度。
    const north = clampLatitude(mercatorToLngLat(this.geographic, 0, this.origin[1] + dy)[1]);
    const south = clampLatitude(mercatorToLngLat(this.geographic, 0, this.origin[1] - dy)[1]);
    return { west: half >= 180 ? -180 : this.longitude - half,
      east: half >= 180 ? 180 : this.longitude + half, north, south };
  }
  /** Current surface blend, including in-flight frames.
   * @returns Zero on Mercator, one on WGS84. @example view.surfaceCurvature @stability internal
   */
  get surfaceCurvature(): number { return this.curvature; }
  /** Rear taper in fractions of one turn, shared with WGSL.
   * @returns Normalized angular width. @example view.rearWidth @stability internal
   */
  get rearWidth(): number { return this.rearInterval / (2 * Math.PI); }
  /** Target-plane metres per CSS pixel. @returns Resolution. @example view.resolution @stability experimental */
  get resolution(): number { return this.metresPerPixel; }
  /** Distance along the principal ray to the target in metres. @returns Range. @example view.distance @stability experimental */
  get distance(): number { return this.range; }
  /** Actual camera tilt from nadir in degrees after terrain collision avoidance. @returns Pitch in degrees. @example view.pitch @stability experimental */
  get pitch(): number { return this.effectivePitchDeg; }
  /** Near plane in metres, depth one. @returns Near distance. @example view.near @stability experimental */
  get near(): number { return this.nearLimit; }
  /** Finite far plane in metres, depth zero. @returns Far distance. @example view.far @stability experimental */
  get far(): number { return this.farLimit; }

  /**
   * Recompute the camera without replacing any of its uniform storage.
   * @param lon Centre longitude in degrees, periodic.
   * @param lat Centre latitude in degrees, [-90,90].
   * @param zoom Continuous zoom, 512 CSS pixels around the equator at zero.
   * @param bearing Clockwise from north in degrees.
   * @param pitch Tilt away from nadir in degrees, [0,90).
   * @param perspective Perspective weight, zero orthographic and one pinhole.
   * @param curvature Surface weight, zero Mercator and one WGS84.
   * @param width Positive CSS viewport width.
   * @param height Positive CSS viewport height.
   * @param terrain Optional terrain elevation constraint preventing eye or near-plane penetration.
   * @returns Nothing. Invalid inputs leave the previous camera intact.
   * @example view.update(118, 32, 16, 25, 45, 1, 0, 1000, 600)
   * @stability experimental
   */
  update(lon: number, lat: number, zoom: number, bearing: number, pitch: number,
    perspective: number, curvature: number, width: number, height: number,
    terrain?: UnifiedTerrainConstraint): void {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 ||
        !Number.isFinite(zoom) || zoom < MIN_ZOOM || zoom > MAX_ZOOM || !Number.isFinite(bearing) ||
        !Number.isFinite(pitch) || pitch < 0 || pitch >= 90 ||
        !Number.isFinite(perspective) || perspective < 0 || perspective > 1 ||
        !Number.isFinite(curvature) || curvature < 0 || curvature > 1 ||
        !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 ||
        width > Number.MAX_SAFE_INTEGER || height > Number.MAX_SAFE_INTEGER ||
        (terrain !== undefined && (typeof terrain.sample !== 'function' || !Number.isFinite(terrain.targetShift)))) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Invalid unified view parameters',
        { lon, lat, zoom, bearing, pitch, perspective, curvature, width, height });
    }

    // The globe retains its polar caps. Only the Mercator branch saturates at the square map boundary.
    this.longitude = wrap(lon);
    this.latitude = curvature === 0 ? clampLatitude(lat) : lat;
    this.curvature = curvature;
    // Start at the map cut and expand the seam only as the world bends.
    // An immediate 45-degree fold would hide visible edges at low zoom.
    this.rearInterval = Math.max(MIN_REAR_INTERVAL, curvature * REAR_INTERVAL);
    this.halfWidth = width / 2;
    this.halfHeight = height / 2;
    this.span = !perspective && !curvature && !wrap(bearing) && !pitch ? width / (TILE_SIZE * 2 ** zoom) : 0;
    lngLatToMercator(this.origin, this.longitude, this.latitude);
    geodeticToECEF(this.centreECEF, this.longitude * RAD, this.latitude * RAD, 0);

    // Geodetic up differs from the geocentric radial direction on an oblate ellipsoid.
    this.sinLon = Math.sin(this.longitude * RAD);
    this.cosLon = Math.cos(this.longitude * RAD);
    this.sinLat = Math.sin(this.latitude * RAD);
    this.cosLat = Math.cos(this.latitude * RAD);
    this.east[0] = -this.sinLon;
    this.east[1] = this.cosLon;
    this.east[2] = 0;
    this.north[0] = -this.sinLat * this.cosLon;
    this.north[1] = -this.sinLat * this.sinLon;
    this.north[2] = this.cosLat;
    this.up[0] = this.cosLat * this.cosLon;
    this.up[1] = this.cosLat * this.sinLon;
    this.up[2] = this.sinLat;

    // Keep a globe overview stable as its centre crosses latitudes. Fade to the local
    // Mercator scale smoothly so the surface remains continuous while zooming in.
    this.flatScale = Math.cos(clampLatitude(lat) * RAD);
    const local = groundResolution(lat, zoom);
    // Apply one scale multiplier per viewport, not a hard resolution floor. The
    // latter would make the wheel unresponsive around the overview threshold.
    const fit = 2 * WGS84_A / (OVERVIEW_FILL * Math.min(width, height));
    const overview = groundResolution(0, zoom) * Math.max(1, fit / groundResolution(0, FIT_ZOOM));
    const t = Math.min(1, Math.max(0, (LOCAL_ZOOM - zoom) / (LOCAL_ZOOM - OVERVIEW_ZOOM)));
    const tanHalfFov = Math.tan(FOV / 2);
    const baseResolution = local + curvature * (t * t * (3 - 2 * t)) * (overview - local);
    const baseRange = baseResolution * this.halfHeight / tanHalfFov;
    const sb = Math.sin(wrap(bearing) * RAD), cb = Math.cos(wrap(bearing) * RAD);
    let sp = Math.sin(pitch * RAD), cp = Math.cos(pitch * RAD);
    let effectivePitch = pitch;
    let range = baseRange;
    let metresPerPixel = baseResolution;

    if (terrain && perspective > 0) {
      // Lift the eye vertically above terrain while keeping its horizontal footprint
      // fixed over the same ground, preventing feedback oscillation on steep ridges.
      const aspect = width / height;
      const back = baseRange * sp;
      const eyeE = -sb * back, eyeN = -cb * back;
      const baseZ = baseRange * cp;
      let z = baseZ;
      const nearW = 1 - perspective * (1 - NEAR_FRACTION);
      for (let pass = 0; pass < COLLISION_PASSES; pass++) {
        const currentRange = Math.hypot(back, z);
        const near = currentRange * NEAR_FRACTION;
        const sinP = currentRange > 0 ? back / currentRange : 0;
        const cosP = currentRange > 0 ? z / currentRange : 1;
        // Exact near-plane extents match UnifiedView.rayPoint across all perspective values.
        const nearHalfH = currentRange * tanHalfFov * nearW;
        const nearHalfW = nearHalfH * aspect;
        const nearDrop = near * cosP + nearHalfH * sinP;
        const nearRadius = near * (1 + tanHalfFov * Math.hypot(1, aspect));
        const pad = Math.max(MIN_TERRAIN_CLEARANCE, nearRadius);
        const clearance = nearDrop + Math.max(MIN_TERRAIN_CLEARANCE, nearRadius);

        let requiredZ = -Infinity;
        // Guard a camera-aligned 3x3 halo around the eye plus both near-plane edges.
        for (let iu = -1; iu <= 1; iu++) {
          const u = iu * pad;
          for (let iv = -1; iv <= 1; iv++) {
            const v = iv * pad;
            const req = this.requiredEyeZ(
              eyeE + u * cb + v * sb,
              eyeN - u * sb + v * cb,
              z, terrain.targetShift, perspective, clearance, pad, terrain.sample,
            );
            if (req > requiredZ) requiredZ = req;
          }
        }
        const vBottom = near * sinP - nearHalfH * cosP;
        const vTop = near * sinP + nearHalfH * cosP;
        for (let edge = 0; edge < 2; edge++) {
          const v = edge === 0 ? vBottom : vTop;
          for (let iu = -1; iu <= 1; iu++) {
            const u = iu * nearHalfW;
            const req = this.requiredEyeZ(
              eyeE + u * cb + v * sb,
              eyeN - u * sb + v * cb,
              z, terrain.targetShift, perspective, clearance, pad, terrain.sample,
            );
            if (req > requiredZ) requiredZ = req;
          }
        }
        if (requiredZ > z) z = requiredZ;
        else break;
      }
      if (z > baseZ) {
        range = Math.hypot(back, z);
        const pitchRad = Math.atan2(back, z);
        effectivePitch = pitchRad / RAD;
        sp = back / range;
        cp = z / range;
        metresPerPixel = range * tanHalfFov / this.halfHeight;
      }
    }

    this.effectivePitchDeg = effectivePitch;
    this.metresPerPixel = metresPerPixel;
    this.range = range;
    this.inverseFocalDistance = perspective / this.range;

    // The depth interval is finite at both endpoints. Cover the visible horizon from
    // the camera's true elevated altitude, deep valleys below elevated targets, and grazing rays.
    const minRelief = terrain?.elevationRange?.[0];
    const reliefDrop = minRelief !== undefined && Number.isFinite(minRelief)
      ? Math.max(0, terrain!.targetShift - minRelief)
      : 0;
    const horizonHeight = this.range + Math.max(0, terrain?.targetShift ?? 0);
    const horizon = Math.sqrt(horizonHeight * (horizonHeight + 2 * WGS84_A));
    this.nearLimit = this.range * NEAR_FRACTION;
    this.farLimit = this.range + Math.max(
      this.range,
      reliefDrop * RELIEF_FAR_PADDING,
      Math.min(2 * EARTH_CIRCUMFERENCE, (1 - curvature) * EARTH_CIRCUMFERENCE + HORIZON_PADDING * horizon),
    );

    this.right[0] = cb; this.right[1] = -sb; this.right[2] = 0;
    this.vertical[0] = sb * cp; this.vertical[1] = cb * cp; this.vertical[2] = sp;
    this.forward[0] = sb * sp; this.forward[1] = cb * sp; this.forward[2] = -cp;

    // The homogeneous denominator is 1 + perspective * (Z - range) / range.
    // Solve the two linear constraints zClip(near)=w(near), zClip(far)=0.
    const nearW = 1 - perspective * (1 - NEAR_FRACTION);
    const depthSlope = nearW / (this.farLimit - this.nearLimit);
    for (let axis = 0; axis < 3; axis++) {
      this.vp[axis * 4] = this.right[axis] / (this.halfWidth * this.metresPerPixel);
      this.vp[axis * 4 + 1] = this.vertical[axis] / (this.halfHeight * this.metresPerPixel);
      this.vp[axis * 4 + 2] = -this.forward[axis] * depthSlope;
      this.vp[axis * 4 + 3] = this.forward[axis] * this.inverseFocalDistance;
    }
    this.vp[12] = this.vp[13] = 0;
    this.vp[14] = (this.farLimit - this.range) * depthSlope;
    this.vp[15] = 1;
  }

  /**
   * Compute the minimum local ENU eye Z required to stay clear of terrain at one
   * horizontal probe point, across planar, morph, and WGS84 curved modes.
   * @param sampleE East offset from target in local ENU metres.
   * @param sampleN North offset from target in local ENU metres.
   * @param z Current candidate eye height in local ENU metres.
   * @param targetShift Vertical offset subtracted from terrain vertices in local ENU metres.
   * @param perspective Active perspective weight, (0, 1].
   * @param clearance Required vertical distance from terrain surface to eye, metres.
   * @param pad Horizontal guard radius in metres for Mercator latitude bounds.
   * @param sample Terrain height sampler in WGS84 metres.
   * @returns Minimum safe local ENU Z, or -Infinity when no terrain exists at the probe.
   * @example this.requiredEyeZ(0, -1000, 500, 1000, 1, 10, 10, sample)
   */
  private requiredEyeZ(
    sampleE: number,
    sampleN: number,
    z: number,
    targetShift: number,
    perspective: number,
    clearance: number,
    pad: number,
    sample: (lon: number, lat: number) => number | null,
  ): number {
    const c = this.curvature;
    let required = -Infinity;
    if (c < 1) {
      const mx = sampleE / this.flatScale;
      const my = this.origin[1] + sampleN / this.flatScale;
      const halfMerc = EARTH_CIRCUMFERENCE / 2;
      if (Math.abs(my) <= halfMerc + pad / this.flatScale) {
        const clampedMy = Math.max(-halfMerc, Math.min(halfMerc, my));
        mercatorToLngLat(this.geographic, mx, clampedMy);
        const lon = wrap(this.longitude + this.geographic[0]);
        const lat = clampLatitude(this.geographic[1]);
        const raw = sample(lon, lat);
        // Outside DEM coverage (null), UnifiedDraw still renders a sea-level surface at 0 m.
        // Explicit finite negative elevations (e.g. Dead Sea) remain exact.
        const h = raw === null ? 0 : raw;
        if (Number.isFinite(h)) {
          let surfaceZ: number;
          if (c === 0) {
            surfaceZ = h * perspective - targetShift;
          } else {
            // Replicate UnifiedDraw's mix(flat, globe, curvature) - targetShift vertically.
            geodeticToECEF(this.ecef, lon * RAD, lat * RAD, h);
            const dx = this.ecef[0] - this.origin[2];
            const dy = this.ecef[1] - this.origin[3];
            const dz = this.ecef[2] - this.origin[4];
            const radial = dx * this.cosLon + dy * this.sinLon;
            const globeZ = dz * this.sinLat + radial * this.cosLat;
            surfaceZ = (1 - c) * h * perspective + c * globeZ - targetShift;
          }
          if (surfaceZ + clearance > required) required = surfaceZ + clearance;
        }
      }
    }
    if (c > 0) {
      // Add back targetShift so ECEF altitude matches terrain heights directly above WGS84.
      const upShift = z + targetShift;
      const radial = upShift * this.cosLat - sampleN * this.sinLat;
      const ex = this.origin[2] + radial * this.cosLon - sampleE * this.sinLon;
      const ey = this.origin[3] + radial * this.sinLon + sampleE * this.cosLon;
      const ez = this.origin[4] + sampleN * this.cosLat + upShift * this.sinLat;
      ecefToGeodetic(this.ecef, ex, ey, ez);
      const gLon = wrap(this.ecef[0] / RAD);
      const gLat = this.ecef[1] / RAD;
      const gAlt = this.ecef[2];
      const raw = sample(gLon, gLat);
      // Guard the WGS84 ellipsoid floor (0 m) when DEM coverage is absent (null),
      // while preserving explicit finite negative elevations and ignoring NaN/Infinity.
      const h = raw === null ? 0 : raw;
      if (Number.isFinite(h) && Number.isFinite(gAlt)) {
        const deficit = h + clearance - gAlt;
        if (deficit > 0) {
          const sinG = Math.sin(gLat * RAD), cosG = Math.cos(gLat * RAD);
          const cosAng = this.sinLat * sinG + this.cosLat * cosG * Math.cos((gLon - this.longitude) * RAD);
          const lift = deficit / Math.max(MIN_GLOBE_UP_COSINE, cosAng);
          const candidate = z + (c === 1 ? lift : c * lift);
          if (candidate > required) required = candidate;
        }
      }
    }
    return required;
  }

  /**
   * Project a geographic point, rejecting points hidden by the active surface.
   * @param lon Longitude in degrees.
   * @param lat Latitude in degrees.
   * @param height Ellipsoid height in metres, default zero.
   * @param out Optional reusable CSS coordinates, untouched on a miss.
   * @returns CSS coordinates, including off-screen locations, or null when occluded or clipped in depth.
   * @example view.project(121.5, 31.2, 80)
   * @stability experimental
   */
  project(lon: number, lat: number, height = 0, out?: [number, number]): [number, number] | null {
    if (!this.range || !Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(height) ||
        Math.abs(lat) > 90 || (this.curvature === 0 && Math.abs(lat) > MAX_LATITUDE)) return null;
    this.position(wrap(wrap(lon) - this.longitude), lat, height);
    const along = this.dot(this.forward);
    const depth = this.range + along;
    if (!(depth >= this.nearLimit && depth < this.farLimit)) return null;

    const w = 1 + this.inverseFocalDistance * along;
    const x = this.dot(this.right) / w, y = this.dot(this.vertical) / w;
    if (this.curvature === 0) {
      if (height < 0) return null;
    } else if (this.curvature === 1 && height === 0) {
      // At the limb two roots coalesce and comparing depths loses precision. For a
      // convex ellipsoid the geodetic normal distinguishes the visible half exactly.
      const delta = wrap(wrap(lon) - this.longitude) * RAD;
      const sin = Math.sin(lat * RAD), cos = Math.cos(lat * RAD), radial = cos * Math.cos(delta);
      this.local[0] = cos * Math.sin(delta);
      this.local[1] = sin * this.cosLat - radial * this.sinLat;
      this.local[2] = sin * this.sinLat + radial * this.cosLat;
      const facing = this.dot(this.forward) + this.inverseFocalDistance * (x * this.dot(this.right) + y * this.dot(this.vertical));
      if (facing > 8 * Number.EPSILON) return null;
    } else if (this.intersect(x, y) && this.hitDepth < depth - HIT_EPSILON) {
      // Elevated objects can still be visible above a limb that hides their base.
      return null;
    }
    const point: [number, number] = out ?? [0, 0];
    point[0] = this.halfWidth + x / this.metresPerPixel;
    point[1] = this.halfHeight - y / this.metresPerPixel;
    return point;
  }

  /**
   * Find the first intersection with the active sea-level surface on the finite viewing ray.
   * @param x CSS pixels from the left.
   * @param y CSS pixels from the top.
   * @param out Optional reusable geographic coordinates, untouched on a miss.
   * @returns Longitude and latitude in degrees, or null for sky or invalid input.
   * @example view.unproject(400, 300)
   * @stability experimental
   */
  unproject(x: number, y: number, out?: [number, number]): [number, number] | null {
    if (!this.range || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const u = (x - this.halfWidth) * this.metresPerPixel;
    const v = (this.halfHeight - y) * this.metresPerPixel;
    if (!this.intersect(u, v)) return null;
    const location: [number, number] = out ?? [0, 0];
    location[0] = this.hitLongitude;
    location[1] = this.hitLatitude;
    return location;
  }

  /**
   * Evaluate the vertex transform relative to the central meridian.
   * @param delta Longitude offset in degrees on the current world copy.
   * @param latitude Geodetic latitude in degrees.
   * @param height Ellipsoid height in metres.
   * @returns Nothing. Writes the local position scratch vector.
   * @example this.position(0, 32, 0)
   */
  private position(delta: number, latitude: number, height: number): void {
    const c = this.curvature;
    const flat = (1 - c) * this.flatScale;
    lngLatToMercator(this.mercator, delta, latitude);
    geodeticToECEF(this.ecef, (this.longitude + delta) * RAD, latitude * RAD, height);
    const dx = this.ecef[0] - this.origin[2], dy = this.ecef[1] - this.origin[3], dz = this.ecef[2] - this.origin[4];

    // Rotate only after the Float64 subtraction, equivalent to the split GPU positions.
    const radial = dx * this.cosLon + dy * this.sinLon;
    // The entire meridian has the same ECEF coordinates at ±π. A residual
    // Mercator X would still leave a strip of sky through a nearly closed globe.
    let x = this.mercator[0];
    if (c > 0 && c < 1) {
      const rear = Math.min(1, Math.max(0, (Math.PI - Math.abs(delta * RAD)) / this.rearInterval));
      const cap = Math.min(1, Math.cos(latitude * RAD) / CAP_COSINE);
      x *= taper(rear) * taper(cap);
    }
    this.local[0] = flat * x + c * (dy * this.cosLon - dx * this.sinLon);
    this.local[1] = flat * (this.mercator[1] - this.origin[1]) + c * (dz * this.cosLat - radial * this.sinLat);
    this.local[2] = (1 - c) * height + c * (dz * this.sinLat + radial * this.cosLat);
  }

  /**
   * Project the local scratch point onto one camera basis vector.
   * @param axis Unit vector in local ENU coordinates.
   * @returns Signed distance in metres.
   * @example this.dot(this.right)
   */
  private dot(axis: Float64Array): number {
    return this.local[0] * axis[0] + this.local[1] * axis[1] + this.local[2] * axis[2];
  }

  /**
   * Convert one point on a viewing ray into ECEF.
   * @param out Destination in metres.
   * @param x Target-plane horizontal offset in metres.
   * @param y Target-plane vertical offset in metres.
   * @param depth Forward distance in metres.
   * @returns The destination.
   * @example this.rayPoint(this.rayStart, 0, 0, this.near)
   */
  private rayPoint(out: Float64Array, x: number, y: number, depth: number): Float64Array {
    const z = depth - this.range;
    const w = 1 + z * this.inverseFocalDistance;
    for (let i = 0; i < 3; i++) {
      this.local[i] = (x * this.right[i] + y * this.vertical[i]) * w + this.forward[i] * z;
    }
    const radial = this.local[2] * this.cosLat - this.local[1] * this.sinLat;
    out[0] = this.origin[2] + radial * this.cosLon - this.local[0] * this.sinLon;
    out[1] = this.origin[3] + radial * this.sinLon + this.local[0] * this.cosLon;
    out[2] = this.origin[4] + this.local[1] * this.cosLat + this.local[2] * this.sinLat;
    return out;
  }

  /**
   * Solve both analytic endpoints and use their intersections to seed the intermediate surface.
   * @param x Target-plane horizontal offset in metres.
   * @param y Target-plane vertical offset in metres.
   * @returns Whether a visible root was found. Stores the nearest root without allocation.
   * @example this.intersect(0, 0)
   */
  private intersect(x: number, y: number): boolean {
    this.hitDepth = Infinity;
    const c = this.curvature;
    if (x === 0 && y === 0) {
      this.hitLongitude = this.longitude;
      this.hitLatitude = this.latitude;
      this.hitDepth = this.range;
      return true;
    }

    if (c < 1) {
      // The orthographic map repeats horizontally. Tilted views retain their finite patch.
      const z = y * this.vertical[2];
      const slope = this.forward[2] + this.inverseFocalDistance * z;
      const along = -z / slope;
      const w = 1 + along * this.inverseFocalDistance;
      if (this.range + along >= this.nearLimit && this.range + along < this.farLimit) {
        const mx = ((x * this.right[0] + y * this.vertical[0]) * w + along * this.forward[0]) / this.flatScale;
        const my = ((x * this.right[1] + y * this.vertical[1]) * w + along * this.forward[1]) / this.flatScale + this.origin[1];
        const half = EARTH_CIRCUMFERENCE / 2;
        mercatorToLngLat(this.geographic, mx, my);
        if (c === 0) {
          const horizontalLimit = half * Math.max(1, this.span);
          if (Math.abs(mx) > horizontalLimit + HIT_EPSILON || Math.abs(my) > half + HIT_EPSILON) return false;
          this.hitLongitude = wrap(this.longitude + this.geographic[0]);
          this.hitLatitude = clampLatitude(this.geographic[1]);
          this.hitDepth = this.range + along;
          return true;
        }
        this.refine(x, y, Math.min(180, Math.max(-180, this.geographic[0])), this.geographic[1]);
      }
      if (c === 0) return false;
    }

    // A segment avoids reporting the far side when the pixel actually sees sky.
    this.rayPoint(this.rayStart, x, y, this.nearLimit);
    this.rayPoint(this.rayEnd, x, y, this.farLimit);
    if (intersectWGS84Segment(this.ecef, this.rayStart, this.rayEnd)) {
      ecefToGeodetic(this.ecef, this.ecef[0], this.ecef[1], this.ecef[2]);
      const lon = this.ecef[0] / RAD, lat = this.ecef[1] / RAD;
      if (c === 1) {
        this.hitLongitude = wrap(lon);
        this.hitLatitude = lat;
        this.position(wrap(lon - this.longitude), lat, 0);
        this.hitDepth = this.range + this.dot(this.forward);
        return true;
      }
      this.refine(x, y, wrap(lon - this.longitude), lat);
    }
    if (c === 1) return false;

    // Near the silhouette a bent patch can extend outside both endpoint outlines.
    // A bounded restart avoids snapping to the sky when an endpoint seed is singular.
    if (!Number.isFinite(this.hitDepth)) {
      this.refine(x, y, 0, this.latitude);
      if (!Number.isFinite(this.hitDepth)) {
        for (let lat = -Math.PI / 2 + SEED_STEP / 2; lat < Math.PI / 2; lat += SEED_STEP) {
          for (let delta = -Math.PI + SEED_STEP / 2; delta < Math.PI; delta += SEED_STEP) {
            this.refine(x, y, delta / RAD, lat / RAD);
          }
        }
      }
    }
    return Number.isFinite(this.hitDepth);
  }

  /**
   * Newton intersection in the geographic chart. Solve the two ray-plane residuals
   * before perspective division, using analytic WGS84 parallel and meridian tangents.
   * @param x Target-plane horizontal offset in metres.
   * @param y Target-plane vertical offset in metres.
   * @param delta Initial longitude offset in degrees.
   * @param lat Initial latitude in degrees.
   * @returns Nothing. A nearer converged solution replaces the previous hit.
   * @example this.refine(0, 0, 0, this.latitude)
   */
  private refine(x: number, y: number, delta: number, lat: number): void {
    const c = this.curvature, flat = (1 - c) * WGS84_A * this.flatScale;
    const qx = x * this.inverseFocalDistance, qy = y * this.inverseFocalDistance;
    const ax = this.right[0] - qx * this.forward[0], ay = this.right[1] - qx * this.forward[1];
    const az = -qx * this.forward[2], bx = this.vertical[0] - qy * this.forward[0];
    const by = this.vertical[1] - qy * this.forward[1], bz = this.vertical[2] - qy * this.forward[2];
    for (let step = 0; step < NEWTON_LIMIT; step++) {
      this.position(delta, lat, 0);
      const rx = ax * this.local[0] + ay * this.local[1] + az * this.local[2] - x;
      const ry = bx * this.local[0] + by * this.local[1] + bz * this.local[2] - y;
      if (Math.max(Math.abs(rx), Math.abs(ry)) < HIT_EPSILON / 100) {
        const depth = this.range + this.dot(this.forward);
        if (depth >= this.nearLimit && depth < this.farLimit && depth < this.hitDepth) {
          this.hitDepth = depth;
          this.hitLongitude = wrap(this.longitude + delta);
          this.hitLatitude = lat;
        }
        return;
      }

      // WGS84 tangent lengths per radian are N cos(phi) and M respectively.
      const sd = Math.sin(delta * RAD), cd = Math.cos(delta * RAD);
      const sl = Math.sin(lat * RAD), cl = Math.cos(lat * RAD);
      const e = 1 - WGS84_E2 * sl * sl;
      const n = c * WGS84_A / Math.sqrt(e), m = n * (1 - WGS84_E2) / e;
      // Differentiate both factors in position() so that a pointer follows
      // the same cap and rear meridian as the raster vertices in transit.
      const angle = delta * RAD;
      const rear = Math.min(1, Math.max(0, (Math.PI - Math.abs(angle)) / this.rearInterval));
      const cap = Math.min(1, cl / CAP_COSINE);
      const rearSlope = -Math.sign(angle) * 6 * rear * (1 - rear) / this.rearInterval;
      const capSlope = -sl * 6 * cap * (1 - cap) / CAP_COSINE;
      const lx = flat * taper(cap) * (taper(rear) + angle * rearSlope) + n * cl * cd;
      const ly = n * cl * sd * this.sinLat, lz = -n * cl * sd * this.cosLat;
      const px = flat * angle * taper(rear) * capSlope - m * sl * sd;
      const pz = m * (cl * this.sinLat - sl * cd * this.cosLat);
      const py = m * (cl * this.cosLat + sl * cd * this.sinLat) + (Math.abs(lat) <= MAX_LATITUDE ? flat / cl : 0);

      // A singular Jacobian represents a tangent ray. Do not divide by its determinant.
      const a = ax * lx + ay * ly + az * lz, b = ax * px + ay * py + az * pz;
      const d = bx * lx + by * ly + bz * lz, f = bx * px + by * py + bz * pz;
      const det = a * f - b * d;
      if (!Number.isFinite(det) || Math.abs(det) <= Number.EPSILON * (Math.abs(a * f) + Math.abs(b * d))) return;
      const dl = (b * ry - f * rx) / det, dp = (d * rx - a * ry) / det;
      const damp = MAX_STEP / Math.max(MAX_STEP, Math.abs(dl), Math.abs(dp));
      const nextDelta = Math.min(180, Math.max(-180, delta + dl * damp / RAD));
      const nextLat = Math.min(90, Math.max(-90, lat + dp * damp / RAD));
      if (delta === nextDelta && lat === nextLat) return;
      delta = nextDelta;
      lat = nextLat;
    }
  }
}
