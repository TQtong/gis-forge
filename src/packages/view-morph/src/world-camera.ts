import type { CameraState } from '../../core/src/types/viewport.ts';
import { UnifiedView, type UnifiedTerrainConstraint } from './unified-view.ts';

/** Endpoints share a projection. All intermediate states are valid camera inputs. */
export type WorldMode = '2d' | '25d' | '3d';
/** Spatial interpolation parameters. Angles match the preset's degree-based setters. */
export interface WorldTarget {
  /** Centre in degrees. */ center?: [number, number];
  /** World width 512 × 2^zoom. */ zoom?: number;
  /** Clockwise from north, degrees. */ bearing?: number;
  /** From nadir, degrees. */ pitch?: number;
  /** Milliseconds, defaults to zero. */ duration?: number;
}

const RAD = Math.PI / 180;
/** Smallest signed distance on the longitude circle. @param angle Degrees. @returns Wrapped angle. @example delta(358) */
function delta(angle: number): number {
  return ((((angle + 180) % 360) + 360) % 360) - 180;
}

/** Bind an ENU camera to a reusable authoritative scene snapshot, including its inverse. */
export class WorldCamera {
  readonly view = new UnifiedView();

  /**
   * Finish projection only, without jumping to a cancelled camera destination.
   * @param mode Explicit mode requested by the user.
   * @example camera.settle('3d')
   * @stability internal
   */
  settle(mode: WorldMode): void {
    this.stop();
    this.values[5] = Number(mode !== '2d');
    this.values[6] = Number(mode === '3d');
    if (mode === '2d') this.values[3] = this.values[4] = 0;
  }

  private readonly state = {
    center: [0, 0] as [number, number],
    zoom: 0,
    pitch: 0,
    bearing: 0,
    roll: 0,
    fov: Math.PI / 4,
    altitude: 0,
    targetElevation: 0,
    viewMatrix: new Float32Array(16),
    projectionMatrix: new Float32Array(16),
    vpMatrix: this.view.vp,
    inverseVPMatrix: new Float32Array(16),
    position: new Float32Array(3),
    nearPlane: 0,
    farPlane: 0,
  };
  private animation?: { start: number; duration: number; from: number[]; to: number[] };
  /** [lon, lat, zoom, bearing°, pitch°, perspective, curvature]. */
  readonly values = new Float64Array(7);
  /** True until the endpoint is reached or interrupted. @returns Activity. @example camera.running @stability internal */
  get running(): boolean {
    return this.animation !== undefined;
  }

  /**
   * Begin from the actual last rendered pose, even when reversing an unfinished flight.
   * @param mode Destination.
   * @param options Clamped endpoint.
   * @param now Monotonic start time.
   * @example camera.begin('2d',endpoint,performance.now())
   * @stability internal
   */
  begin(mode: WorldMode, options: Required<WorldTarget>, now: number): void {
    const from = Array.from(this.values);
    const to = [
      from[0] + delta(options.center[0] - from[0]),
      options.center[1],
      options.zoom,
      from[3] + delta(options.bearing - from[3]),
      options.pitch,
      Number(mode !== '2d'),
      Number(mode === '3d'),
    ];
    this.animation = { start: now, duration: options.duration, from, to };
    if (!options.duration) this.step(now);
  }
  /** Stop at the current projection without a discontinuity. @example camera.stop() @stability internal */
  stop(): void {
    this.animation = undefined;
  }

  /**
   * Ease the eye while bending the world. Orthographic transitions separate elevation
   * from bending so a building never moves away from its geodetic footprint.
   * @param now RAF time, milliseconds.
   * @returns Whether this step reached the destination.
   * @example camera.step(performance.now())
   * @stability internal
   */
  step(now: number): boolean {
    const a = this.animation;
    if (!a) return false;
    const t = a.duration ? Math.max(0, Math.min(1, (now - a.start) / a.duration)) : 1;
    const u = t * t * (3 - 2 * t);
    for (let i = 0; i < 7; i++) this.values[i] = a.from[i] + u * (a.to[i] - a.from[i]);
    if (a.from[5] === 0 && a.to[6] === 1) {
      this.values[5] = Math.min(1, 2 * u);
      this.values[6] = Math.max(0, 2 * u - 1);
    } else if (a.from[6] === 1 && a.to[5] === 0) {
      this.values[6] = Math.max(0, 1 - 2 * u);
      this.values[5] = Math.min(1, 2 - 2 * u);
    }
    // Use the requested endpoint exactly, including after a mid-flight reversal.
    if (t === 1) {
      this.values[5] = a.to[5];
      this.values[6] = a.to[6];
    }
    if (t === 1) this.animation = undefined;
    return t === 1;
  }

  /**
   * Derive both the GPU and interaction transforms from the same pose. Invert
   * the scaled projection analytically to avoid a determinant epsilon in metres.
   * @param width CSS pixels.
   * @param height CSS pixels.
   * @param elevation Target height above the ellipsoid in metres, represented by the local ENU origin.
   * @param terrain Optional terrain collision constraint keeping the eye and near plane above ground.
   * @returns Borrowed, current-frame camera state.
   * @example camera.snapshot(1024,768)
   * @stability internal
   */
  snapshot(width: number, height: number, elevation = 0, terrain?: UnifiedTerrainConstraint): CameraState {
    const v = this.values,
      s = this.state,
      view = this.view;
    view.update(v[0], v[1], v[2], v[3], v[4], v[5], v[6], width, height, terrain);
    s.center[0] = v[0];
    s.center[1] = v[1];
    s.zoom = v[2];
    s.bearing = v[3] * RAD;
    // Use the terrain-constrained tilt so view, projection, inverseVP and altitude agree,
    // while keeping this.values[4] untouched as the user's unconstrained target.
    s.pitch = view.pitch * RAD;
    s.nearPlane = view.near;
    s.farPlane = view.far;
    const sb = Math.sin(s.bearing),
      cb = Math.cos(s.bearing),
      sp = Math.sin(s.pitch),
      cp = Math.cos(s.pitch);
    const m = s.viewMatrix,
      p = s.projectionMatrix,
      inv = s.inverseVPMatrix;
    m[0] = cb;
    m[4] = -sb;
    m[8] = 0;
    m[1] = sb * cp;
    m[5] = cb * cp;
    m[9] = sp;
    m[2] = -sb * sp;
    m[6] = -cb * sp;
    m[10] = cp;
    m[14] = -view.distance;
    m[15] = 1;
    p[0] = 2 / (width * view.resolution);
    p[5] = 2 / (height * view.resolution);
    p[10] = (1 - v[5] * (1 - view.near / view.distance)) / (view.far - view.near);
    p[14] = view.far * p[10];
    p[11] = -v[5] / view.distance;
    p[15] = 1 - v[5];
    const det = p[10] * p[15] - p[14] * p[11];
    for (let i = 0; i < 3; i++) {
      const back = m[4 * i + 2];
      s.position[i] = back * view.distance;
      inv[i] = m[4 * i] / p[0];
      inv[4 + i] = m[4 * i + 1] / p[5];
      inv[8 + i] = (back * (p[15] - view.distance * p[11])) / det;
      inv[12 + i] = (back * (view.distance * p[10] - p[14])) / det;
    }
    inv[11] = -p[11] / det;
    inv[15] = p[10] / det;
    s.targetElevation = Number.isFinite(elevation) ? elevation : 0;
    s.altitude = cp * view.distance + s.targetElevation;
    return s;
  }
}
