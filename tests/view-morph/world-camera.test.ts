import { describe, expect, it } from 'vitest';
import { ecefToGeodetic, geodeticToECEF } from '../../src/packages/core/src/geo/ellipsoid.ts';
import { clampLatitude, lngLatToMercator, mercatorToLngLat } from '../../src/packages/core/src/geo/mercator.ts';
import { UnifiedOrbit } from '../../src/packages/view-morph/src/unified-orbit.ts';
import { WorldCamera } from '../../src/packages/view-morph/src/world-camera.ts';

const RAD = Math.PI / 180;
const target = { center: [-179, 31] as [number, number], zoom: 2.25, bearing: 1, pitch: 0, duration: 1000 };

/**
 * Unproject a clip-space point through inverseVPMatrix back to local ENU metres.
 * @param inv Column-major inverse VP matrix from WorldCamera.snapshot.
 * @param nx NDC X in [-1, 1].
 * @param ny NDC Y in [-1, 1].
 * @param nz Reversed-Z NDC depth in [0, 1] (1 = near, 0 = far).
 * @returns Local ENU coordinates [east, north, up] in metres.
 * @example unprojectClip(state.inverseVPMatrix, -1, -1, 1)
 */
function unprojectClip(inv: Float32Array, nx: number, ny: number, nz: number): [number, number, number] {
  const x = inv[0] * nx + inv[4] * ny + inv[8] * nz + inv[12];
  const y = inv[1] * nx + inv[5] * ny + inv[9] * nz + inv[13];
  const z = inv[2] * nx + inv[6] * ny + inv[10] * nz + inv[14];
  const w = inv[3] * nx + inv[7] * ny + inv[11] * nz + inv[15];
  return [x / w, y / w, z / w];
}

/**
 * Convert a local 2.5D ENU point back to geographic coordinates matching UnifiedView.
 * @param centerLon Target longitude in degrees.
 * @param centerLat Target latitude in degrees.
 * @param east Local east offset in metres.
 * @param north Local north offset in metres.
 * @returns Geographic [lon, lat] in degrees.
 * @example enuToLngLat25D(110.08, 34.485, 0, -500)
 */
function enuToLngLat25D(centerLon: number, centerLat: number, east: number, north: number): [number, number] {
  const origin = lngLatToMercator(new Float64Array(2), centerLon, clampLatitude(centerLat));
  const flatScale = Math.cos(clampLatitude(centerLat) * RAD);
  const geo = mercatorToLngLat(new Float64Array(2), east / flatScale, origin[1] + north / flatScale);
  const lon = ((((centerLon + geo[0] + 180) % 360) + 360) % 360) - 180;
  return [lon, clampLatitude(geo[1])];
}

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

  it.each([
    [10, 0], [10, 45], [10, 85],
    [16, 0], [16, 65], [16, 85],
    [22, 0], [22, 65], [22, 85],
  ])('keeps eye and all near-plane corners above a 4000m plateau at zoom %i, pitch %i', (zoom, pitch) => {
    const camera = new WorldCamera();
    camera.values.set([116, 40, zoom, 35, pitch, 1, 0]);
    const sampler = () => 4000;
    const s = camera.snapshot(1200, 800, 4000, { sample: sampler, targetShift: 4000, elevationRange: [0, 4000] });
    expect(s.altitude).toBeGreaterThanOrEqual(4005);
    expect(s.pitch).toBeLessThanOrEqual(pitch * RAD + 1e-9);
    // All four corners of the near clipping plane (Reversed-Z NDC z = 1) stay strictly above ground.
    for (const nx of [-1, 1]) {
      for (const ny of [-1, 1]) {
        const corner = unprojectClip(s.inverseVPMatrix, nx, ny, 1);
        expect(corner[2] + 4000).toBeGreaterThanOrEqual(4004.5);
      }
    }
    // Constrained VP, view, projection, and analytical inverse stay algebraically exact.
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        let identity = 0, prod = 0;
        for (let k = 0; k < 4; k++) {
          identity += s.vpMatrix[4 * k + row] * s.inverseVPMatrix[4 * col + k];
          prod += s.projectionMatrix[4 * k + row] * s.viewMatrix[4 * col + k];
        }
        expect(identity).toBeCloseTo(Number(row === col), 3);
        expect(s.vpMatrix[4 * col + row]).toBeCloseTo(prod, 5);
      }
    }
    expect(camera.view.project(116, 40, 0)?.[0]).toBeCloseTo(600, 4);
    expect(camera.view.project(116, 40, 0)?.[1]).toBeCloseTo(400, 4);
    // Requested unconstrained target pitch is never overwritten.
    expect(camera.values[4]).toBe(pitch);
  });

  it('prevents going underground behind a steep exaggerated ridge at 45° and 85°, and restores pitch on exit', () => {
    const camera = new WorldCamera();
    // Valley at [110.08, 34.485] (500m exaggerated) with a steep 2600m ridge immediately south.
    const ridgeSample = (_lon: number, lat: number) => (lat < 34.483 ? 2600 : 500);
    for (const pitch of [45, 85]) {
      camera.values.set([110.08, 34.485, 14, 0, pitch, 1, 0]);
      const s = camera.snapshot(1280, 720, 500, { sample: ridgeSample, targetShift: 500, elevationRange: [0, 3000] });
      const [eyeLon, eyeLat] = enuToLngLat25D(110.08, 34.485, s.position[0], s.position[1]);
      const groundAtEye = ridgeSample(eyeLon, eyeLat);
      expect(s.altitude).toBeGreaterThanOrEqual(groundAtEye + 5);
      for (const nx of [-1, 1]) {
        for (const ny of [-1, 1]) {
          const corner = unprojectClip(s.inverseVPMatrix, nx, ny, 1);
          const [cLon, cLat] = enuToLngLat25D(110.08, 34.485, corner[0], corner[1]);
          expect(corner[2] + 500).toBeGreaterThan(ridgeSample(cLon, cLat));
        }
      }
      if (pitch === 85) expect(camera.view.pitch).toBeLessThan(85);
      expect(camera.values[4]).toBe(pitch);
    }
    // Panning out of the ridge restores the full requested 85° pitch automatically.
    camera.values.set([110.08, 34.55, 14, 0, 85, 1, 0]);
    const clear = camera.snapshot(1280, 720, 500, { sample: ridgeSample, targetShift: 500 });
    expect(camera.view.pitch).toBeCloseTo(85, 5);
    expect(clear.pitch).toBeCloseTo(85 * RAD, 5);
  });

  it('lifts straight-down zoom-22 cameras above steep canyon walls while keeping the canyon floor in frustum', () => {
    const camera = new WorldCamera();
    camera.values.set([116, 40, 22, 0, 0, 1, 0]);
    const canyon = (lon: number, lat: number) =>
      Math.abs(lon - 116) < 1e-8 && Math.abs(lat - 40) < 1e-8 ? 0 : 10000;
    const s = camera.snapshot(1200, 800, 0, { sample: canyon, targetShift: 0, elevationRange: [0, 10000] });
    expect(s.altitude).toBeGreaterThanOrEqual(10005);
    expect(camera.view.pitch).toBe(0);
    // Focus (canyon floor at local ENU 0,0,0) stays strictly inside the reversed-Z depth range (0, 1).
    const zNdc = s.vpMatrix[14] / s.vpMatrix[15];
    expect(zNdc).toBeGreaterThan(0);
    expect(zNdc).toBeLessThan(1);
  });

  it('guards unshifted baked elevation (targetShift = 0), below-sea-level basins, antimeridian, and non-finite samples', () => {
    const camera = new WorldCamera();
    // Unshifted 2000m terrain baked directly into mesh vertices (targetShift = 0).
    camera.values.set([179.999, 30, 16, 90, 80, 1, 0]);
    const unshifted = camera.snapshot(1000, 600, 0, { sample: () => 2000, targetShift: 0 });
    expect(unshifted.altitude).toBeGreaterThanOrEqual(2005);
    expect(camera.view.pitch).toBeLessThan(80);

    // Below-sea-level Dead Sea basin (-430m): no spurious snap up to sea level.
    camera.values.set([35.5, 31.5, 18, 0, 45, 1, 0]);
    const basin = camera.snapshot(1000, 600, -430, { sample: () => -430, targetShift: -430 });
    expect(camera.view.pitch).toBeCloseTo(45, 5);
    expect(basin.altitude).toBeLessThan(0);
    expect(basin.altitude).toBeGreaterThan(-430);
    // Even when lifted by clearance at zoom 22 / 85°, it hovers ~5m above -430m rather than snapping to 0m.
    camera.values.set([35.5, 31.5, 22, 0, 85, 1, 0]);
    const lowBasin = camera.snapshot(1000, 600, -430, { sample: () => -430, targetShift: -430 });
    expect(lowBasin.altitude).toBeGreaterThanOrEqual(-425);
    expect(lowBasin.altitude).toBeLessThan(-400);

    // Non-finite and null terrain samples are safely ignored without corrupting matrices.
    camera.values.set([116, 40, 14, 20, 60, 1, 0]);
    const bad = camera.snapshot(1000, 600, 0, {
      sample: (lon) => (lon > 116 ? NaN : lon < 116 ? Infinity : null),
      targetShift: 0,
    });
    expect(camera.view.pitch).toBeCloseTo(60, 5);
    expect(Array.from(bad.vpMatrix).every(Number.isFinite)).toBe(true);
  });

  it('keeps 3D globe and morph cameras above mountains without disturbing high-altitude sunset views', () => {
    const camera = new WorldCamera();
    const viewport = { width: 1280, height: 720, physicalWidth: 1280, physicalHeight: 720, pixelRatio: 1 };
    const orbit = new UnifiedOrbit();

    // 3D sunset view (8000m altitude over 200m lowland) must remain completely untouched.
    const sunset = orbit.targetFromEye({ lon: 116.3974, lat: 39.9093, alt: 8000, bearing: 270, pitch: -5 }, 1280, 720);
    camera.values.set([sunset.center[0], sunset.center[1], sunset.zoom, sunset.bearing, sunset.pitch, 1, 1]);
    const untouched = camera.snapshot(1280, 720, 200, { sample: () => 200, targetShift: 200 });
    expect(camera.view.pitch).toBeCloseTo(sunset.pitch, 6);
    expect(orbit.update(camera.view, untouched, viewport).eye.alt).toBeCloseTo(8200, 0);

    // 3D close-up where a 3500m peak sits directly beneath the eye lifts the eye safely above 3500m.
    camera.values.set([110.08, 34.485, 14, 0, 85, 1, 1]);
    const lifted3d = camera.snapshot(1280, 720, 500, {
      sample: (_lon, lat) => (lat < 34.483 ? 3500 : 500),
      targetShift: 500,
    });
    const eye3d = orbit.update(camera.view, lifted3d, viewport).eye;
    expect(eye3d.alt).toBeGreaterThanOrEqual(3505);
    expect(camera.view.pitch).toBeLessThan(85);

    // Mid-morph (curvature = 0.5) over a mountain ridge also lifts eye above the blended terrain surface.
    camera.values.set([110.08, 34.485, 14, 0, 85, 1, 0.5]);
    const morph = camera.snapshot(1280, 720, 500, {
      sample: (_lon, lat) => (lat < 34.483 ? 3000 : 500),
      targetShift: 500,
    });
    expect(camera.view.pitch).toBeLessThan(85);
    expect(morph.position[2] + 500).toBeGreaterThanOrEqual(3005);
    // Verify ECEF conversion sanity helper import is exercised.
    const ecef = geodeticToECEF(new Float64Array(3), eye3d.lon * RAD, eye3d.lat * RAD, eye3d.alt);
    const geo = ecefToGeodetic(new Float64Array(3), ecef[0], ecef[1], ecef[2]);
    expect(geo[2]).toBeCloseTo(eye3d.alt, 2);
  });

  it('guards 3D close-zoom near-plane corners above mountains, keeps uncovered null probes above WGS84 ellipsoid, and extends far plane to elevated horizon', () => {
    const camera = new WorldCamera();
    const viewport = { width: 1280, height: 720, physicalWidth: 1280, physicalHeight: 720, pixelRatio: 1 };
    const orbit = new UnifiedOrbit();

    // 1. 3D close-zoom Z19.2 P89° on a 4140m summit with an adjacent 4600m peak behind the eye.
    const mountainSample = (_lon: number, lat: number) => (lat < 34.4845 ? 4600 : 4140);
    camera.values.set([110.08, 34.485, 19.2, 0, 89, 1, 1]);
    const summit = camera.snapshot(1280, 720, 4140, {
      sample: mountainSample,
      targetShift: 4140,
      elevationRange: [0, 4600],
    });
    const eye = orbit.update(camera.view, summit, viewport).eye;
    expect(eye.alt).toBeGreaterThanOrEqual(mountainSample(eye.lon, eye.lat) + 5);
    expect(camera.view.pitch).toBeLessThan(89);
    // All four near-plane corners (Reversed-Z NDC z = 1) stay strictly above local terrain in WGS84.
    const origin = camera.view.origin;
    const sinLon = Math.sin(110.08 * RAD), cosLon = Math.cos(110.08 * RAD);
    const sinLat = Math.sin(34.485 * RAD), cosLat = Math.cos(34.485 * RAD);
    for (const nx of [-1, 1]) {
      for (const ny of [-1, 1]) {
        const corner = unprojectClip(summit.inverseVPMatrix, nx, ny, 1);
        const upShift = corner[2] + 4140;
        const radial = upShift * cosLat - corner[1] * sinLat;
        const ex = origin[2] + radial * cosLon - corner[0] * sinLon;
        const ey = origin[3] + radial * sinLon + corner[0] * cosLon;
        const ez = origin[4] + corner[1] * cosLat + upShift * sinLat;
        const geo = ecefToGeodetic(new Float64Array(3), ex, ey, ez);
        expect(geo[2]).toBeGreaterThan(mountainSample(geo[0] / RAD, geo[1] / RAD));
      }
    }
    // Far plane from a 4140 m summit must reach past the ~235 km geometric horizon.
    expect(camera.view.far).toBeGreaterThan(235_000);

    // 2. Uncovered null DEM area in 3D at Z22 P89° must still protect the WGS84 ellipsoid (h = 0).
    camera.values.set([110.08, 34.485, 22, 0, 89, 1, 1]);
    const ocean = camera.snapshot(1280, 720, 0, { sample: () => null, targetShift: 0 });
    const oceanEye = orbit.update(camera.view, ocean, viewport).eye;
    expect(oceanEye.alt).toBeGreaterThanOrEqual(5);
    expect(camera.view.pitch).toBeLessThan(89);
  });

  it('rejects invalid terrain constraints without mutating the existing view', () => {
    const camera = new WorldCamera();
    camera.values.set([116, 40, 12, 0, 45, 1, 0]);
    camera.snapshot(1000, 600);
    expect(() =>
      camera.snapshot(1000, 600, 0, { sample: () => 0, targetShift: NaN }),
    ).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID_PROJECTION' }));
    expect(camera.view.pitch).toBe(45);
  });
});
