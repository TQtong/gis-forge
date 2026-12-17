import { describe, expect, it } from 'vitest';
import { GLOBE_PRESETS } from '../../src/components/layout/effects-presets.ts';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { geodeticToECEF } from '../../src/packages/core/src/geo/ellipsoid.ts';
import { GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';
import { wrapLongitude } from '../../src/packages/core/src/math/trigonometry.ts';
import type { Viewport } from '../../src/packages/core/src/types/viewport.ts';
import { globeToScreen, screenToGlobe } from '../../src/packages/globe/src/globe-tile-mesh.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { UnifiedOrbit, type UnifiedEye } from '../../src/packages/view-morph/src/unified-orbit.ts';
import { WorldCamera } from '../../src/packages/view-morph/src/world-camera.ts';

/** The application passes degrees to Globe3D. Camera3D itself takes radians. */
const RAD = Math.PI / 180;
/** All six panel buttons use this observer location. */
const BEIJING = { lon: 116.3974, lat: 39.9093 };
/** Oblique near-horizon pose used to expose scalar altitude and yaw shortcuts. */
const SUNSET = { ...BEIJING, alt: 8_000, bearing: 300, pitch: -5 };

/**
 * Build a viewport whose physical dimensions include raster rounding.
 * @param width CSS width.
 * @param height CSS height.
 * @param pixelRatio Device scale.
 * @returns Viewport for both cameras.
 * @example size(390, 844, 3)
 */
function size(width: number, height: number, pixelRatio: number): Viewport {
  return { width, height, pixelRatio, physicalWidth: Math.round(width * pixelRatio),
    physicalHeight: Math.round(height * pixelRatio) };
}

/**
 * Move the live camera through the same public target as MapFull.
 * @param eye Geographic eye and its orientation in degrees.
 * @param viewport Logical and physical dimensions.
 * @returns Source camera and the corresponding effects frame.
 * @example fromEye(SUNSET, size(1200, 800, 2))
 */
function fromEye(eye: UnifiedEye, viewport: Viewport) {
  const world = new WorldCamera(), orbit = new UnifiedOrbit();
  const target = orbit.targetFromEye(eye, viewport.width, viewport.height);
  world.begin('3d', target, 0);
  const state = world.snapshot(viewport.width, viewport.height);
  orbit.update(world.view, state, viewport);
  return { world, orbit, target, state };
}

/**
 * Apply a homogeneous transform followed by perspective division.
 * @param matrix Column-major matrix.
 * @param point A point in the matrix's source coordinates.
 * @returns Cartesian result, either NDC or metres.
 * @example transform(orbit.inverseVP_RTE, [0, 0, 1])
 */
function transform(matrix: Float64Array, point: ArrayLike<number>): number[] {
  const rows = [0, 1, 2, 3].map(i => matrix[i] * point[0] + matrix[i + 4] * point[1] +
    matrix[i + 8] * point[2] + matrix[i + 12]);
  return rows.slice(0, 3).map(value => value / rows[3]);
}

describe('UnifiedOrbit with the application Globe3D presets', () => {
  it.each(GLOBE_PRESETS)('preserves the $id eye and framing across different CSS sizes and DPR', ({ camera, id }) => {
    const eye = { ...BEIJING, ...camera };
    const original = createCamera3D({});
    original.setPosition(eye.lon, eye.lat, eye.alt);
    original.setOrientation(eye.bearing * RAD, eye.pitch * RAD, 0);
    for (const viewport of [size(1440, 900, 1), size(390, 844, 3), size(1127, 413, 1.25)]) {
      const { width, height } = viewport;
      const { world, orbit, target } = fromEye(eye, viewport);
      const legacy = computeGlobeCamera(original, original.update(0, viewport), viewport);
      expect(orbit.eye.lon).toBeCloseTo(eye.lon, 9);
      expect(orbit.eye.lat).toBeCloseTo(eye.lat, 9);
      expect(orbit.altitude).toBeCloseTo(eye.alt, 5);
      expect(orbit.eye.pitch).toBeCloseTo(eye.pitch, 9);
      expect(wrapLongitude(orbit.eye.bearing - eye.bearing)).toBeCloseTo(0, 9);
      if (id === 'sunset' || id === 'night') expect(target.pitch).toBeGreaterThan(85);
      for (let i = 0; i < 3; i++) {
        expect(orbit.cameraECEF[i]).toBeCloseTo(legacy.cameraECEF[i], 5);
        expect(orbit.direction[i]).toBeCloseTo(original.getDirection()[i], 9);
      }

      // Sample visible ground below the centre. At grazing incidence the upper half is mostly sky.
      const step = Math.min(width, height) / 8;
      for (const [x, y] of [[width / 2, height / 2], [width / 2 - step, height / 2 + step]]) {
        const ll = world.view.unproject(x, y)!;
        const pixel = globeToScreen(...ll, 0, orbit)!;
        const previous = globeToScreen(...ll, 0, legacy)!;
        expect(pixel[0]).toBeCloseTo(x, 6);
        expect(pixel[1]).toBeCloseTo(y, 6);
        // Different ellipsoidal normals at the eye and focus induce a small rotation around the ray.
        expect(Math.hypot(previous[0] - x, previous[1] - y)).toBeLessThan(0.01);
        const inverse = screenToGlobe(x, y, orbit.inverseVP_ECEF, width, height)!;
        expect(inverse[0]).toBeCloseTo(ll[0], 6);
        expect(inverse[1]).toBeCloseTo(ll[1], 6);
      }
    }
    original.destroy();
  });

  it.each([[179.999, 12, 90, -8], [-37, 89.999999, 15, -45], [31, -90, 75, -90], [-42, 90, 48, -90]])(
    'reconstructs an eye at longitude %f latitude %f without losing the polar meridian',
    (lon, lat, bearing, pitch) => {
      const alt = 2_000;
      const { orbit } = fromEye({ lon, lat, alt, bearing, pitch }, size(640, 960, 2));
      const ecef = geodeticToECEF(new Float64Array(3), lon * RAD, lat * RAD, alt);
      for (let i = 0; i < 3; i++) expect(orbit.cameraECEF[i]).toBeCloseTo(ecef[i], 6);
      expect(orbit.eye.alt).toBeCloseTo(alt, 6);
      expect(orbit.eye.lat).toBeCloseTo(lat, 9);
      if (pitch === -90) {
        expect(orbit.eye.lon).toBeCloseTo(lon, 9);
        expect(orbit.eye.bearing).toBeCloseTo(bearing, 9);
      }
    },
  );

  it('retains screen orientation when a nadir roll becomes a change in bearing', () => {
    const eye = { ...BEIJING, alt: 20_000_000, pitch: -90, bearing: 15, roll: -45 };
    const { orbit, target } = fromEye(eye, size(900, 600, 2));
    expect(target.bearing).toBe(60);
    expect(orbit.eye.pitch).toBe(-90);
    expect(orbit.eye.roll).toBe(0);
  });

  it.each([[0, 0.001], [-3, 0.000001], [9, 85.9]])(
    'accepts the measured roll when restoring a real orbit at zoom %f and tilt %f', (zoom, pitch) => {
      const world = new WorldCamera(), orbit = new UnifiedOrbit(), viewport = size(1280, 720, 2);
      world.values.set([BEIJING.lon, BEIJING.lat, zoom, 0, pitch, 1, 1]);
      orbit.update(world.view, world.snapshot(viewport.width, viewport.height), viewport);
      const target = orbit.targetFromEye(orbit.eye, viewport.width, viewport.height);
      expect(target.zoom).toBeCloseTo(zoom, 8);
      expect(target.pitch).toBeCloseTo(pitch, 8);
      expect(target.center[0]).toBeCloseTo(BEIJING.lon, 8);
      expect(target.center[1]).toBeCloseTo(BEIJING.lat, 8);
    },
  );
});

describe('UnifiedOrbit effects frame', () => {
  it.each([size(1024, 768, 1), size(1024, 768, 2), size(991, 631, 1.5)])(
    'uses one finite reversed depth and applies TAA in physical pixels at DPR $pixelRatio', viewport => {
      const { world, state, orbit } = fromEye(SUNSET, viewport);
      const before = orbit.vpMatrix.slice();
      const offsets = [0.375, -0.125];
      expect(orbit.update(world.view, state, viewport, offsets)).toBe(orbit);
      expect(orbit.vpMatrix).toEqual(before);
      expect(orbit.nearPlane).toBe(world.view.near);
      expect(orbit.farPlane).toBe(world.view.far);
      for (const [depth, range] of [[1, world.view.near], [0, world.view.far]]) {
        const point = transform(orbit.inverseVP_RTE, [0, 0, depth]);
        expect(Math.hypot(...point) / range).toBeCloseTo(1, 12);
        expect(transform(orbit.vpMatrix, point)[2]).toBeCloseTo(depth, 12);
      }

      // Geometry stores a scaled ENU matrix, while effects consume unscaled relative ECEF metres.
      const centre = orbit.direction.map(axis => axis * world.view.distance);
      const ndc = transform(orbit.renderVPMatrix, centre);
      expect(ndc[0] * viewport.physicalWidth / 2).toBeCloseTo(-offsets[0], 9);
      expect(ndc[1] * viewport.physicalHeight / 2).toBeCloseTo(offsets[1], 9);
      expect(ndc[2]).toBeCloseTo(state.vpMatrix[14] / state.vpMatrix[15], 9);
      const back = transform(orbit.renderInverseVP_RTE, ndc);
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(centre[i], 7);
      orbit.update(world.view, state, viewport);
      expect(orbit.renderVPMatrix).toEqual(before);
    },
  );

  it('uses the actual elevated target and reuses every frame buffer when moving', () => {
    const viewport = size(960, 540, 2);
    const { world, orbit } = fromEye(SUNSET, viewport);
    const buffers = { ...orbit };
    world.values.set([-173, 70, 14, 24, 73, 1, 1]);
    const targetElevation = 2350;
    const state = world.snapshot(viewport.width, viewport.height, targetElevation);
    orbit.update(world.view, state, viewport);
    const projected = globeToScreen(...state.center, targetElevation, orbit)!;
    expect(projected[0]).toBeCloseTo(viewport.width / 2, 6);
    expect(projected[1]).toBeCloseTo(viewport.height / 2, 6);
    for (const [key, value] of Object.entries(buffers)) {
      if (typeof value === 'object') expect(Reflect.get(orbit, key)).toBe(value);
    }
  });

  it('rejects sky, invisible or invalid eyes and invalid frame inputs without changing the last frame', () => {
    const viewport = size(960, 540, 1);
    const { world, orbit, state } = fromEye(SUNSET, viewport);
    const before = orbit.vpMatrix.slice();
    const error = { code: GeoForgeErrorCode.INVALID_PROJECTION };
    for (const change of [{ alt: 0 }, { alt: -2 }, { alt: 1e18 }, { lat: -91 }, { lon: NaN }, { bearing: Infinity },
      { pitch: 0 }, { pitch: -1 }, { pitch: -91 }, { roll: 5 }, { roll: NaN }]) {
      expect(() => orbit.targetFromEye({ ...SUNSET, ...change }, 960, 540)).toThrowError(expect.objectContaining(error));
    }
    expect(() => orbit.targetFromEye(SUNSET, 0, 540)).toThrowError(expect.objectContaining(error));
    expect(() => orbit.update(world.view, state, viewport, [0, Infinity])).toThrowError(expect.objectContaining(error));
    expect(() => orbit.update(world.view, state, { ...viewport, physicalWidth: 0 })).toThrowError(expect.objectContaining(error));
    world.values[6] = 0.6;
    expect(() => orbit.update(world.view, world.snapshot(960, 540), viewport)).toThrowError(expect.objectContaining(error));
    expect(orbit.vpMatrix).toEqual(before);
  });
});
