import { describe, expect, it } from 'vitest';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { Geographic, WebMercator } from '../../src/packages/core/src/geo/index.ts';
import { tileBoundsInto } from '../../src/packages/core/src/geo/tiling-scheme.ts';
import { WGS84_A } from '../../src/packages/core/src/geo/ellipsoid.ts';
import { coveringTilesGlobe, createGlobeTileCover, screenToGlobe, type GlobeCamera } from '../../src/packages/globe/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';

const RAD = Math.PI / 180;

/**
 * Build an actual reversed-Z camera and retain the frame used to encode the globe.
 * @param alt Geodetic camera altitude in metres.
 * @param pitch Angle above the local horizon in degrees.
 * @param lat Camera latitude in degrees.
 * @param lon Camera longitude in degrees.
 * @param scale CSS viewport scale factor at constant aspect and DPR.
 * @returns The exact camera matrices used for covering and ray casting.
 * @example frameAt(100, -90)
 */
function frameAt(alt: number, pitch: number, lat = 39.9093, lon = 116.3974, scale = 1): GlobeCamera {
  const width = 1280 * scale, height = 720 * scale;
  const viewport = { width, height, physicalWidth: width, physicalHeight: height, pixelRatio: 1 };
  const camera = createCamera3D({ position: { lon, lat, alt }, pitch: pitch * RAD, bearing: 0, minimumZoomDistance: 100 });
  try {
    return computeGlobeCamera(camera, camera.update(0, viewport), viewport);
  } finally {
    camera.destroy();
  }
}

describe.each([Geographic, WebMercator])('3D visible surface coverage for scheme $id', scheme => {
  it('resolves the nadir ground pixel size and responds to a larger viewport', () => {
    const frame = frameAt(100, -90);
    const tiles = coveringTilesGlobe(frame, scheme);
    const metresPerPixel = 2 * frame.altitude * Math.tan(frame.fov / 2) / frame.viewportHeight;
    expect(tiles.length).toBeGreaterThan(0);
    for (const tile of tiles) {
      // Compare against the projected ground footprint, independently of camera.zoom.
      const [, south, , north] = tileBoundsInto(scheme, tile.z, tile.x, tile.y);
      const metresPerTexel = WGS84_A * RAD * (north - south) / 256;
      expect(metresPerTexel).toBeLessThanOrEqual(2 * metresPerPixel);
      expect(metresPerTexel).toBeGreaterThan(metresPerPixel / 2);
    }
    const enlarged = coveringTilesGlobe(frameAt(100, -90, 39.9093, 116.3974, 2), scheme);
    expect(Math.max(...enlarged.map(t => t.z))).toBeGreaterThan(Math.max(...tiles.map(t => t.z)));
  });

  it.each([
    [100, -30, 39.9093, 116.3974],
    [100, -10, 39.9093, 116.3974],
    [100, -1, 39.9093, 116.3974],
    [100, -90, 89.99, 116.3974],
    [100, -90, -89.99, 116.3974],
    [100, -1, 89.99, 0],
    [1000, -30, 0, 179.999],
    [20_000_000, -90, 39.9093, 116.3974],
  ])('covers all surface hits at %d m, pitch %d°, latitude %d°, longitude %d°', (alt, pitch, lat, lon) => {
    const frame = frameAt(alt, pitch, lat, lon);
    const tiles = coveringTilesGlobe(frame, scheme);
    expect(tiles.length).toBeLessThanOrEqual(192);
    expect(new Set(tiles.map(t => t.key)).size).toBe(tiles.length);
    if (pitch >= -30) expect(new Set(tiles.map(t => t.z)).size).toBeGreaterThan(1);

    // No parent can coexist with a descendant, even when the draw budget is exhausted.
    const bounds = tiles.map(tile => {
      expect(tiles.some(other => other.z < tile.z && other.x === tile.x >> (tile.z - other.z)
        && other.y === tile.y >> (tile.z - other.z))).toBe(false);
      const [west, south, east, north] = tileBoundsInto(scheme, tile.z, tile.x, tile.y);
      return { west, east, south: tile.y === scheme.numY(tile.z) - 1 ? -90 : south, north: tile.y === 0 ? 90 : north };
    });

    // Ray hits use inverse ECEF matrices, independent of the scheduler's forward frustum planes.
    const { viewportWidth: width, viewportHeight: height } = frame;
    let hits = 0;
    for (let y = 0; y <= 12; y++) for (let x = 0; x <= 16; x++) {
      const hit = screenToGlobe(width * x / 16, height * y / 12, frame.inverseVP_ECEF, width, height);
      if (!hit) continue;
      hits++;
      expect(bounds.some(b => hit[0] >= b.west && hit[0] <= b.east && hit[1] >= b.south && hit[1] <= b.north)).toBe(true);
    }
    expect(hits).toBeGreaterThan(0);
  });

  it('recycles frame records within one scene and preserves independent caller results', () => {
    const frame = frameAt(100, -90);
    const cover = createGlobeTileCover();
    const stable = coveringTilesGlobe(frame, scheme);
    const first = cover(frame, scheme);
    const records = new Set(first);
    const other = createGlobeTileCover()(frame, scheme);

    expect(cover(frame, scheme)).toBe(first);
    expect(first.every(t => records.has(t))).toBe(true);
    expect(other.every(t => !records.has(t))).toBe(true);
    expect(cover({ ...frame, viewportHeight: 0 }, scheme)).toEqual([]);
    expect(cover({ ...frame, fov: Number.NaN }, scheme)).toEqual([]);
    expect(cover(frameAt(100, 90), scheme)).toEqual([]);
    expect(other).toEqual(stable);
    expect(cover(frame, scheme)).toEqual(stable);
  });
});
