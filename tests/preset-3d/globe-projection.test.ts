import { describe, expect, it } from 'vitest';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { WGS84_A } from '../../src/packages/core/src/geo/ellipsoid.ts';
import type { Viewport } from '../../src/packages/core/src/index.ts';
import { Globe3D } from '../../src/packages/preset-3d/src/globe-3d.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';

const viewport: Viewport = {
  width: 1280, height: 720, physicalWidth: 1280, physicalHeight: 720, pixelRatio: 1,
};
const orbitAltitude = 20_000_000;

/**
 * Isolate the public projection method with the same frame snapshot as the renderer.
 * @param lon Camera longitude in degrees.
 * @param lat Camera latitude in degrees.
 * @param alt Camera altitude in metres.
 * @returns A projection receiver with no GPU, DOM or frame loop.
 * @example const globe = createProjectionGlobe(0, 0, 1000);
 */
function createProjectionGlobe(lon = 0, lat = 0, alt = orbitAltitude): Globe3D {
  const camera = createCamera3D({ position: { lon, lat, alt }, pitch: -Math.PI / 2, bearing: 0, roll: 0 });
  try {
    const frame = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
    return Object.create(Globe3D.prototype, { _lastGlobeCam: { value: frame } });
  } finally {
    camera.destroy();
  }
}

describe('Globe3D.cartographicToScreen', () => {
  it('keeps the near surface at the centre of the last rendered frame', () => {
    const pixel = createProjectionGlobe().cartographicToScreen(0, 0);
    expect(pixel?.[0]).toBeCloseTo(640, 6);
    expect(pixel?.[1]).toBeCloseTo(360, 6);
  });

  it.each([100, 180])('rejects longitude %s even inside the frustum', lon => {
    expect(createProjectionGlobe().cartographicToScreen(lon, 0)).toBeNull();
  });

  it('keeps the equatorial tangent and points high enough to clear the limb', () => {
    const globe = createProjectionGlobe();
    const horizon = Math.acos(WGS84_A / (WGS84_A + orbitAltitude)) * 180 / Math.PI;
    expect(globe.cartographicToScreen(horizon, 0)).not.toBeNull();
    expect(globe.cartographicToScreen(horizon + 0.001, 0)).toBeNull();
    expect(globe.cartographicToScreen(90, 0, 100_000)).toBeNull();
    expect(globe.cartographicToScreen(90, 0, 400_000)).not.toBeNull();
    expect(globe.cartographicToScreen(180, 0, 400_000)).toBeNull();
  });

  it('keeps negative elevations from front-facing GPU mesh picks only', () => {
    const globe = createProjectionGlobe();
    expect(globe.cartographicToScreen(0, 0, -100)).not.toBeNull();
    expect(globe.cartographicToScreen(180, 0, -100)).toBeNull();
  });

  it.each([[179.99, 0], [43, 89.99], [0, -89.99], [116.3974, 39.9093]])(
    'round-trips a low-altitude ground pick at (%s, %s)', (lon, lat) => {
      const globe = createProjectionGlobe(lon, lat, 100);
      const hit = globe.screenToCartographic(640, 360);
      expect(hit).not.toBeNull();
      const pixel = globe.cartographicToScreen(...hit!);
      expect(pixel?.[0]).toBeCloseTo(640, 3);
      expect(pixel?.[1]).toBeCloseTo(360, 3);
    },
  );

  it('rejects invalid coordinates and points behind or outside the camera', () => {
    const globe = createProjectionGlobe(0, 0, 1000);
    expect(globe.cartographicToScreen(NaN, 0)).toBeNull();
    expect(globe.cartographicToScreen(0, 91)).toBeNull();
    expect(globe.cartographicToScreen(0, 0, Infinity)).toBeNull();
    expect(globe.cartographicToScreen(0, 0, 1200)).toBeNull();
    expect(globe.cartographicToScreen(0.05, 0)).toBeNull();
  });
});
