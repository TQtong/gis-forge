/** Convert a WGS84 observer to the unified globe orbit and back to an effects frame. */
import { ecefToGeodetic, geodeticToECEF, surfaceNormal, WGS84_B } from '../../core/src/geo/ellipsoid.ts';
import { intersectWGS84Segment } from '../../core/src/geo/ellipsoid-segment.ts';
import { computeGlobeClipPlanes } from '../../core/src/geo/globe-depth.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { create, invert, multiply, perspectiveReversedZ } from '../../core/src/math/mat4d.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';
import { cross, distance, dot } from '../../core/src/math/vec3d.ts';
import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import { UnifiedView } from './unified-view.ts';
import type { WorldTarget } from './world-camera.ts';

/** Globe3D and WorldTarget use degrees. CameraState and geodetic functions use radians. */
const RAD = Math.PI / 180;
/** Full domain accepted by UnifiedView.update, including overviews and close detail. */
const MIN_ZOOM = -8, MAX_ZOOM = 32;
/** Resolve the forty-level interval to Float64 precision even near zoom zero. */
const ZOOM_STEPS = 60;
/** Round-off allowance when reapplying the eye's measured local roll, in degrees. */
const ROLL_EPSILON = 1e-8;
/** Floating error of two ENU rotations and a direction cross product on a unit sphere. */
const AXIS_EPSILON = 16 * Number.EPSILON;
/** No temporal offset unless the host supplies one for this submission. */
const ZERO_JITTER = [0, 0] as const;

/** Physical observer in the degree-based Globe3D camera convention. @stability experimental */
export interface UnifiedEye {
  /** Geodetic longitude in degrees, periodic. */
  readonly lon: number;
  /** Geodetic latitude in degrees, [-90, 90]. */
  readonly lat: number;
  /** Height above the WGS84 ellipsoid in metres, positive for a surface-facing preset. */
  readonly alt: number;
  /** Bearing clockwise from local north in degrees. */
  readonly bearing: number;
  /** Degrees above the local horizontal. Nadir is -90, the horizon is 0. */
  readonly pitch: number;
  /** Roll about the optical axis in degrees, default zero. An orbit has no independent bank. */
  readonly roll?: number;
}

/**
 * A reusable relative-to-eye camera for the WGS84 endpoint. Own one instance per
 * frame slot so the next update cannot overwrite a pending submission's matrices.
 * @example const frame = new UnifiedOrbit().update(world.view, state, viewport)
 * @stability internal
 */
export class UnifiedOrbit {
  /** Absolute observer ECEF in metres, retained as a double-precision tuple for Globe consumers. */
  readonly cameraECEF: [number, number, number] = [0, 0, 0];
  /** Forward unit vector in ECEF. */
  readonly direction = new Float64Array(3);
  /** Screen-right unit vector in ECEF. */
  readonly right = new Float64Array(3);
  /** Screen-up unit vector in ECEF. */
  readonly up = new Float64Array(3);
  /** Borrowed geographic observer and orientation in degrees and metres. */
  readonly eye = { lon: 0, lat: 0, alt: 0, bearing: 0, pitch: -90, roll: 0 };
  /** Finite reversed projection before temporal jitter, column-major. */
  readonly projectionMatrix = create();
  /** Unjittered ECEF relative to the eye → clip space. */
  readonly vpMatrix = create();
  /** Unjittered clip space → ECEF relative to the eye, metres. */
  readonly inverseVP_RTE = create();
  /** Unjittered clip space → absolute ECEF for picking, metres. */
  readonly inverseVP_ECEF = create();
  /** Relative-to-eye VP with the current physical-pixel jitter for rasterization. */
  readonly renderVPMatrix = create();
  /** Inverse raster VP for reconstructing sky rays with the same jitter. */
  readonly renderInverseVP_RTE = create();
  /** Geographic orbit focus in degrees. */
  readonly center: [number, number] = [0, 0];
  /** Continuous world zoom, 512 CSS pixels at zoom zero. */
  zoom = 0;
  /** True ellipsoidal observer height in metres. */
  altitude = 0;
  /** Globe horizon distance in metres for visibility tests. */
  horizonDist = 0;
  /** Geometry near plane in metres, depth one. */
  nearPlane = 0;
  /** Geometry far plane in metres, depth zero. */
  farPlane = 0;
  /** Vertical field of view in radians. */
  fov = 0;
  /** Logical viewport width in CSS pixels. */
  viewportWidth = 0;
  /** Logical viewport height in CSS pixels. */
  viewportHeight = 0;

  /** Private zoom trials must never change the currently displayed camera. */
  private readonly trial = new UnifiedView();
  /** ECEF → camera rotation, with translation removed for relative rendering. */
  private readonly rotation = create();
  /** Float64 ENU frame, shared by the focus and observer calculations. */
  private readonly east = new Float64Array(3);
  private readonly north = new Float64Array(3);
  private readonly normal = new Float64Array(3);
  /** Scratch storage reused for the eye, ray, surface hit and geodetic conversion. */
  private readonly origin = new Float64Array(3);
  private readonly ray = new Float64Array(3);
  private readonly hit = new Float64Array(3);
  private readonly geo = new Float64Array(3);
  private readonly clips = new Float64Array(3);
  /** Zero-roll reference at the observer, distinct from the focus's tangent plane. */
  private readonly referenceRight = new Float64Array(3);
  private readonly referenceUp = new Float64Array(3);

  /**
   * Intersect the observer's principal ray with WGS84 and fit the resulting
   * range using UnifiedView's own viewport-dependent overview scale.
   * @param eye Globe3D observer in degrees and metres.
   * @param width CSS width, independent of the backing store's device scale.
   * @param height CSS height.
   * @returns Independent zero-duration target with bearing and tilt from nadir in degrees.
   * @throws GeoForgeError for sky, unreachable zoom or an independent oblique roll.
   * @example orbit.targetFromEye({ lon: 116.4, lat: 39.9, alt: 8000, bearing: 300, pitch: -5 }, 1280, 720)
   * @stability internal
   */
  targetFromEye(eye: UnifiedEye, width: number, height: number): Required<WorldTarget> {
    if (!eye || !Number.isFinite(eye.lon) || !Number.isFinite(eye.lat) || Math.abs(eye.lat) > 90 ||
      !Number.isFinite(eye.alt) || eye.alt <= 0 || !Number.isFinite(eye.bearing) ||
      !Number.isFinite(eye.pitch) || eye.pitch < -90 || eye.pitch >= 0 || !Number.isFinite(eye.roll ?? 0)) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Invalid surface-facing globe observer.', { eye });
    }
    const lon = wrapLongitude(eye.lon), bearing = wrapLongitude(eye.bearing), roll = wrapLongitude(eye.roll ?? 0);
    // At nadir yaw and roll share an axis. Keeping the original meridian avoids
    // an arbitrary spin at either pole, where the hit longitude is undefined.
    if (eye.pitch === -90) {
      return { center: [lon, eye.lat], bearing: wrapLongitude(bearing - roll), pitch: 0,
        zoom: this.fitRange(eye.alt, eye.lat, width, height), duration: 0 };
    }

    const start = geodeticToECEF(this.origin, lon * RAD, eye.lat * RAD, eye.alt);
    this.axes(lon * RAD, eye.lat * RAD);
    this.orient(this.ray, this.referenceRight, bearing * RAD, (90 + eye.pitch) * RAD);
    // The shared globe bound covers the full visible horizon even on a grazing ray.
    const far = computeGlobeClipPlanes(this.clips, eye.alt)[1];
    for (let i = 0; i < 3; i++) this.hit[i] = start[i] + far * this.ray[i];
    if (!intersectWGS84Segment(this.hit, start, this.hit)) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'The observer looks above the globe.', { eye });
    }

    // Yaw and pitch are defined at the focus. Reusing local angles at the
    // observer would miss the target by kilometres for the low-sun presets.
    const range = distance(start, this.hit);
    const geo = ecefToGeodetic(this.geo, this.hit[0], this.hit[1], this.hit[2]);
    this.axes(geo[0], geo[1]);
    const east = dot(this.ray, this.east), north = dot(this.ray, this.north);
    const tilt = Math.atan2(Math.hypot(east, north), -dot(this.ray, this.normal)) / RAD;
    if (!(tilt >= 0 && tilt < 90)) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'A tangent ray has no visible orbit focus.', { eye });
    }

    // The two ellipsoidal tangent frames can differ by a small optical roll.
    // Accept a measured round trip as well as the usual zero-bank preset.
    if (roll !== 0) {
      cross(this.referenceUp, this.referenceRight, this.ray);
      const side = cross(this.hit, this.ray, this.normal);
      const induced = Math.atan2(dot(side, this.referenceUp), dot(side, this.referenceRight)) / RAD;
      // Near nadir yaw and roll share almost the same axis. A small error in the
      // projected direction grows like 1/sin(tilt) when expressed as an angle.
      const difference = Math.abs(wrapLongitude(roll - induced));
      const transverse = difference * RAD * Math.sin((90 + eye.pitch) * RAD);
      if (difference > ROLL_EPSILON && transverse > AXIS_EPSILON) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Orbit cannot represent independent bank.', { roll });
      }
    }
    const latitude = geo[1] / RAD;
    return { center: [geo[0] / RAD, latitude], zoom: this.fitRange(range, latitude, width, height),
      bearing: Math.atan2(east, north) / RAD, pitch: tilt, duration: 0 };
  }

  /**
   * Derive the effects camera from the live ENU pose. All arrays are borrowed
   * and reused. The near and far planes are the geometry pass's actual distances.
   * @param view Unified WGS84 view updated by the same snapshot.
   * @param state Orbit snapshot with radian angles and optional target elevation in metres.
   * @param viewport CSS dimensions for aspect and physical dimensions for jitter.
   * @param jitter TAA projection offset in physical pixels, x right and y down.
   * @returns This frame slot, suitable for Globe motion history and reconstruction.
   * @example orbit.update(world.view, state, viewport, jitter)
   * @stability internal
   */
  update(view: UnifiedView, state: CameraState, viewport: Viewport, jitter: ArrayLike<number> = ZERO_JITTER): this {
    const elevation = state?.targetElevation ?? 0;
    if (!view || view.surfaceCurvature !== 1 || !state?.center || state.projectionMatrix?.[15] !== 0 ||
      !Number.isFinite(state.center[0]) || !Number.isFinite(state.center[1]) || Math.abs(state.center[1]) > 90 ||
      !Number.isFinite(state.zoom) || !Number.isFinite(state.bearing) || state.roll !== 0 ||
      !Number.isFinite(state.pitch) || state.pitch < 0 || state.pitch >= Math.PI / 2 ||
      !Number.isFinite(elevation) || elevation <= -WGS84_B || !viewport ||
      !Number.isFinite(viewport.width) || viewport.width < 1 || !Number.isFinite(viewport.height) || viewport.height < 1 ||
      !Number.isSafeInteger(viewport.physicalWidth) || viewport.physicalWidth < 1 ||
      !Number.isSafeInteger(viewport.physicalHeight) || viewport.physicalHeight < 1 ||
      !Number.isFinite(viewport.pixelRatio) || viewport.pixelRatio <= 0 || jitter?.length !== 2 ||
      !Number.isFinite(jitter[0]) || !Number.isFinite(jitter[1]) ||
      !Number.isFinite(Math.fround(jitter[0])) || !Number.isFinite(Math.fround(jitter[1]))) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Expected a perspective WGS84 orbit frame.',
        { curvature: view?.surfaceCurvature, elevation, viewport });
    }

    // UnifiedView's homogeneous local matrix is divided by range. Globe effects
    // require the equivalent metre-based projection whose clip.w is view depth.
    perspectiveReversedZ(this.projectionMatrix, state.fov, viewport.width / viewport.height, view.near, view.far);
    this.center[0] = wrapLongitude(state.center[0]);
    this.center[1] = state.center[1];
    this.zoom = state.zoom;
    this.nearPlane = view.near;
    this.farPlane = view.far;
    this.fov = state.fov;
    this.viewportWidth = viewport.width;
    this.viewportHeight = viewport.height;

    // Rebuild ENU in double precision. Multiplying the GPU's rounded basis by
    // orbital distances would displace a space observer by a fraction of a metre.
    const lon = this.center[0] * RAD, lat = this.center[1] * RAD;
    this.axes(lon, lat);
    this.orient(this.direction, this.right, state.bearing, state.pitch);
    cross(this.up, this.right, this.direction);
    geodeticToECEF(this.origin, lon, lat, elevation);
    for (let i = 0; i < 3; i++) {
      this.cameraECEF[i] = this.origin[i] - this.direction[i] * view.distance;
      this.rotation[4 * i] = this.right[i];
      this.rotation[4 * i + 1] = this.up[i];
      this.rotation[4 * i + 2] = -this.direction[i];
    }
    this.readEye(state, view.distance + elevation);
    this.altitude = this.eye.alt;
    this.horizonDist = computeGlobeClipPlanes(this.clips, this.altitude)[2];

    // Translating the inverse analytically avoids constructing a look-at point
    // by adding a unit direction to a multi-million-metre absolute position.
    multiply(this.vpMatrix, this.projectionMatrix, this.rotation);
    if (!invert(this.inverseVP_RTE, this.vpMatrix)) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Non-invertible orbit projection.', { viewport });
    }
    this.inverseVP_ECEF.set(this.inverseVP_RTE);
    for (let column = 0; column < 16; column += 4) {
      const w = this.inverseVP_RTE[column + 3];
      for (let i = 0; i < 3; i++) this.inverseVP_ECEF[column + i] += w * this.cameraECEF[i];
    }

    // Keep motion history and picking unjittered. Only raster and sky passes
    // receive the physical-pixel displacement used by the Globe frame ABI.
    if (jitter[0] === 0 && jitter[1] === 0) {
      this.renderVPMatrix.set(this.vpMatrix);
      this.renderInverseVP_RTE.set(this.inverseVP_RTE);
    } else {
      this.renderVPMatrix.set(this.projectionMatrix);
      this.renderVPMatrix[8] += 2 * jitter[0] / viewport.physicalWidth;
      this.renderVPMatrix[9] -= 2 * jitter[1] / viewport.physicalHeight;
      multiply(this.renderVPMatrix, this.renderVPMatrix, this.rotation);
      if (!invert(this.renderInverseVP_RTE, this.renderVPMatrix)) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Non-invertible jittered orbit.', { viewport });
      }
    }
    return this;
  }

  /**
   * Invert the continuous view scale, including the overview-to-local transition.
   * @param range Optical-axis distance to the focus, metres.
   * @param latitude Focus latitude in degrees.
   * @param width CSS width.
   * @param height CSS height.
   * @returns Continuous zoom for this viewport.
   * @example this.fitRange(20_000_000, 39.9, 1024, 768)
   */
  private fitRange(range: number, latitude: number, width: number, height: number): number {
    let lower = MIN_ZOOM, upper = MAX_ZOOM;
    // The scale decreases strictly as zoom increases. Query the same camera
    // used by the renderer so mobile fit and polar latitude clamping agree.
    for (let step = 0; step < ZOOM_STEPS; step++) {
      const zoom = (lower + upper) / 2;
      this.trial.update(0, latitude, zoom, 0, 0, 1, 1, width, height);
      const error = this.trial.distance - range;
      if (Math.abs(error) <= 8 * Number.EPSILON * range) return zoom;
      if (zoom === lower || zoom === upper) break;
      if (error > 0) lower = zoom;
      else upper = zoom;
    }
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'Observer is outside the unified zoom range.',
      { range, latitude, width, height });
  }

  /**
   * Build the current geodetic tangent frame, including a meridian at both poles.
   * @param lon Longitude in radians.
   * @param lat Geodetic latitude in radians.
   * @returns Nothing. The three scratch axes are overwritten.
   * @example this.axes(0, Math.PI / 2)
   */
  private axes(lon: number, lat: number): void {
    this.east[0] = -Math.sin(lon);
    this.east[1] = Math.cos(lon);
    surfaceNormal(this.normal, lon, lat);
    cross(this.north, this.normal, this.east);
  }

  /**
   * Rotate the local frame into a zero-bank camera.
   * @param forward Destination unit direction.
   * @param right Destination screen-right unit vector.
   * @param bearing Clockwise from local north in radians.
   * @param tilt Radians from nadir.
   * @returns Nothing. Both output axes are written in ECEF.
   * @example this.orient(this.direction, this.right, 0, Math.PI / 4)
   */
  private orient(forward: Float64Array, right: Float64Array, bearing: number, tilt: number): void {
    const sb = Math.sin(bearing), cb = Math.cos(bearing);
    const sp = Math.sin(tilt), cp = Math.cos(tilt);
    for (let i = 0; i < 3; i++) {
      const ahead = sb * this.east[i] + cb * this.north[i];
      forward[i] = sp * ahead - cp * this.normal[i];
      right[i] = cb * this.east[i] - sb * this.north[i];
    }
  }

  /**
   * Measure geographic position and optical orientation at the observer itself.
   * @param state Current orbit pose with angles in radians.
   * @param nadirHeight Exact height in metres for the degenerate vertical ray.
   * @returns Nothing. Updates the borrowed geographic eye.
   * @example this.readEye(state, view.distance)
   */
  private readEye(state: CameraState, nadirHeight: number): void {
    const eye = this.eye, position = this.cameraECEF;
    if (state.pitch === 0) {
      eye.lon = this.center[0]; eye.lat = this.center[1]; eye.alt = nadirHeight;
      eye.bearing = wrapLongitude(state.bearing / RAD); eye.pitch = -90; eye.roll = 0;
      return;
    }

    const geo = ecefToGeodetic(this.geo, position[0], position[1], position[2]);
    eye.lon = geo[0] / RAD;
    eye.lat = geo[1] / RAD;
    this.axes(geo[0], geo[1]);
    // Project the residual on the geodetic normal. Dividing by cos(latitude)
    // amplifies even sub-nanometre rounding close to the polar axis.
    geodeticToECEF(this.origin, geo[0], geo[1], 0);
    for (let i = 0; i < 3; i++) this.origin[i] = position[i] - this.origin[i];
    eye.alt = dot(this.origin, this.normal);

    const east = dot(this.direction, this.east), north = dot(this.direction, this.north);
    const bearing = Math.atan2(east, north);
    eye.bearing = bearing / RAD;
    eye.pitch = Math.atan2(dot(this.direction, this.normal), Math.hypot(east, north)) / RAD;
    // Compare screen up against an unbanked camera at the observer, as Camera3D does.
    this.orient(this.ray, this.referenceRight, bearing, (90 + eye.pitch) * RAD);
    cross(this.referenceUp, this.referenceRight, this.direction);
    eye.roll = Math.atan2(-dot(this.up, this.referenceRight), dot(this.up, this.referenceUp)) / RAD;
  }
}
