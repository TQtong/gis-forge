import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCamera3D, type Camera3D } from '../../src/packages/camera-3d/src/index.ts';
import { midpoint, surfaceNormal } from '../../src/packages/core/src/geo/index.ts';
import { GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';

const viewport = { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 };
const rad = Math.PI / 180;
const down = -Math.PI / 2;
const beijing = { lon: 116.3974, lat: 39.9093, alt: 1769 };
const shanghai = { lon: 121.4737, lat: 31.2304, alt: 1972, pitch: down, bearing: 0, duration: 1200 };
let now = 0;
let camera: Camera3D;

beforeEach(() => {
    now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    camera = createCamera3D({ position: beijing, pitch: down, minimumZoomDistance: 100 });
});
afterEach(() => { camera.destroy(); vi.restoreAllMocks(); });

/**
 * 测试两个 ECEF 向量的正交性或共向性。
 * @param a 第一个向量。
 * @param b 第二个向量。
 * @returns 三维点积。
 * @example dot(camera.getDirection(), camera.getUp())
 */
function dot(a: Float64Array, b: Float64Array): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * 推进单调时钟并检查渲染所用矩阵和完整的相机正交基。
 * @param time 绝对时间（毫秒）。
 * @returns 眼点经纬度（度）与高度（米）。
 * @example const middle = sample(600)
 */
function sample(time: number) {
    const dt = time - now;
    now = time;
    const state = camera.update(dt, viewport);
    expect(state.vpMatrix.every(Number.isFinite)).toBe(true);
    const dir = camera.getDirection(), up = camera.getUp(), right = camera.getRight();
    for (const axis of [dir, up, right]) expect(Math.hypot(...axis)).toBeCloseTo(1, 11);
    expect(dot(dir, up)).toBeCloseTo(0, 11);
    expect(dot(dir, right)).toBeCloseTo(0, 11);
    expect(dot(up, right)).toBeCloseTo(0, 11);
    return camera.getPosition();
}

describe('globe flight clearance', () => {
    it('keeps the low Beijing–Shanghai flight above ground and follows the local vertical', async () => {
        const animation = camera.flyToPosition(shanghai);
        const first = sample(0);
        expect(first.lon).toBeCloseTo(beijing.lon, 10);
        expect(first.lat).toBeCloseTo(beijing.lat, 10);
        expect(first.alt).toBeCloseTo(beijing.alt, 6);
        // 独立的球面中点公式，不使用动画的法向旋转算法。
        const middle = midpoint(beijing.lon * rad, beijing.lat * rad, shanghai.lon * rad, shanghai.lat * rad);
        for (let time = 10; time <= 1200; time += 10) {
            const { lon, lat, alt } = sample(time);
            expect(alt).toBeGreaterThan(1768.999);
            const normal = surfaceNormal(new Float64Array(3), lon * rad, lat * rad);
            expect(dot(normal, camera.getDirection())).toBeCloseTo(-1, 11);
            if (time === 600) {
                expect(lon).toBeCloseTo(middle.lon / rad, 9);
                expect(lat).toBeCloseTo(middle.lat / rad, 9);
                expect(alt).toBeGreaterThan(shanghai.alt);
            }
        }
        await animation.finished;
        expect(animation.state).toBe('finished');
        expect(camera.isAnimating).toBe(false);
        const end = camera.getPosition();
        expect(end.lon).toBeCloseTo(shanghai.lon, 10);
        expect(end.lat).toBeCloseTo(shanghai.lat, 10);
        expect(end.alt).toBeCloseTo(shanghai.alt, 6);
        const orientation = camera.getOrientation();
        expect(orientation.bearing).toBeCloseTo(0, 10);
        expect(orientation.roll).toBeCloseTo(0, 10);
        expect(orientation.pitch).toBeCloseTo(down, 10);
    });

    it('takes the short arc across the date line and interpolates the shortest local turn', () => {
        camera.setPosition(179, 0, 500);
        camera.setOrientation(170 * rad, -60 * rad, 20 * rad);
        camera.flyTo({ center: [-179, 0], bearing: -170 * rad, pitch: -30 * rad, duration: 1000, easing: t => t });
        // 线性时间参数下，两个四分点关于中点对称，附加高度应为顶点高度的 3/4。
        const quarter = sample(250);
        expect(quarter.lon).toBeCloseTo(179.5, 9);
        const mid = sample(500);
        expect(Math.abs(mid.lon)).toBeCloseTo(180, 9);
        expect(mid.alt).toBeGreaterThan(500);
        expect(Math.abs(camera.getOrientation().bearing)).toBeCloseTo(Math.PI, 9);
        expect(camera.getOrientation().pitch).toBeCloseTo(-45 * rad, 9);
        expect(camera.getOrientation().roll).toBeCloseTo(10 * rad, 9);
        const last = sample(750);
        expect(last.lon).toBeCloseTo(-179.5, 9);
        expect(last.alt).toBeCloseTo(quarter.alt, 6);
        expect((quarter.alt - 500) / (mid.alt - 500)).toBeCloseTo(0.75, 7);
        sample(1000);
        expect(camera.getOrientation().bearing).toBeCloseTo(-170 * rad, 9);
    });

    it.each([1, -1])('transports orientation continuously across the pole with latitude sign %i', sign => {
        camera.setPosition(0, sign * 80, 600);
        camera.setOrientation(0, -40 * rad, 0);
        camera.flyToPosition({ lon: 180, lat: sign * 80, alt: 600, bearing: Math.PI, pitch: -40 * rad, duration: 1000 });
        sample(499);
        const before = camera.getUp().slice(), forward = camera.getDirection().slice();
        expect(sample(500).lat).toBeCloseTo(sign * 90, 7);
        expect(dot(before, camera.getUp())).toBeGreaterThan(0.99999);
        sample(501);
        expect(dot(forward, camera.getDirection())).toBeGreaterThan(0.99999);
        expect(dot(before, camera.getUp())).toBeGreaterThan(0.99999);
        expect(sample(1000).lat).toBeCloseTo(sign * 80, 9);
    });

    it.each([180, 179.99999999])('keeps antipodal and nearly antipodal flights finite at longitude %f', lon => {
        camera.setPosition(0, 0, 100);
        camera.flyToPosition({ lon, lat: 0, alt: 100, pitch: down, duration: 1000 });
        const middle = sample(500);
        expect(middle.lon).toBeCloseTo(lon / 2, 7);
        expect(middle.lat).toBeCloseTo(0, 9);
        expect(middle.alt).toBeGreaterThan(100);
        expect(sample(1000).lon).toBeCloseTo(lon, 9);
    });

    it('handles vertical, stationary and instantaneous paths and uses live terrain clearance', async () => {
        camera.setPosition(0, 0, 800);
        camera.flyToPosition({ lon: 0, lat: 0, alt: 200, pitch: down, duration: 1000 });
        expect(sample(500).alt).toBeCloseTo(500, 7);
        camera.setMinAltitudeAboveTerrain(750);
        expect(sample(750).alt).toBeCloseTo(750, 7);
        expect(sample(1000).alt).toBeCloseTo(750, 7);
        camera.setMinAltitudeAboveTerrain(0);
        const rotate = camera.flyToPosition({ lon: 0, lat: 0, alt: 750, bearing: Math.PI / 2, pitch: down, duration: 500 });
        expect(sample(1250).alt).toBeCloseTo(750, 7);
        expect(camera.getOrientation().bearing).toBeCloseTo(Math.PI / 4, 9);
        sample(1500);
        await rotate.finished;
        const immediate = camera.flyToPosition({ ...shanghai, duration: 0, alt: -30 });
        expect(immediate.state).toBe('finished');
        expect(camera.getPosition().alt).toBeCloseTo(100, 6);
        expect(camera.getPosition().lon).toBeCloseTo(shanghai.lon, 9);
    });

    it('respects maximum altitude throughout a long flight without a clipped plateau', () => {
        camera.destroy();
        camera = createCamera3D({ position: { lon: 0, lat: 0, alt: 100 }, maximumZoomDistance: 500 });
        camera.flyToPosition({ lon: 120, lat: 0, alt: 100, duration: 1000 });
        expect(sample(250).alt).toBeLessThan(500);
        expect(sample(500).alt).toBeCloseTo(500, 6);
        expect(sample(750).alt).toBeLessThan(500);
        expect(sample(1000).alt).toBeCloseTo(100, 6);
    });

    it('freezes the last sampled pose on cancellation and settles each superseded handle once', async () => {
        const first = camera.flyToPosition(shanghai);
        const midway = sample(600);
        const next = camera.flyToPosition({ ...shanghai, lon: -30 });
        await first.finished;
        expect(first.state).toBe('cancelled');
        first.cancel();
        expect(next.state).toBe('running');
        expect(sample(600).lon).toBeCloseTo(midway.lon, 10);
        const before = sample(800);
        next.cancel();
        next.cancel();
        await next.finished;
        expect(sample(9000)).toEqual(before);
        expect(next.state).toBe('cancelled');
        const stopped = camera.flyToPosition(shanghai);
        camera.stop();
        await stopped.finished;
        expect(stopped.state).toBe('cancelled');
        const destroyed = camera.flyToPosition(shanghai);
        camera.destroy();
        await destroyed.finished;
        expect(destroyed.state).toBe('cancelled');
    });

    it('rejects corrupt destinations without interrupting a valid path and cancels invalid easing', async () => {
        const flight = camera.flyToPosition(shanghai);
        for (const invalid of [{ lon: Infinity }, { lat: 91 }, { alt: NaN }, { bearing: NaN }, { pitch: 2 }, { duration: -1 }]) {
            expect(() => camera.flyToPosition({ ...shanghai, ...invalid })).toThrow(
                expect.objectContaining({ code: GeoForgeErrorCode.INVALID_PROJECTION }));
            expect(flight.state).toBe('running');
        }
        const broken = camera.flyTo({ center: [30, 40], duration: 1000, easing: () => NaN });
        expect(() => sample(500)).toThrow(expect.objectContaining({ code: GeoForgeErrorCode.INVALID_PROJECTION }));
        await broken.finished;
        expect(broken.state).toBe('cancelled');
        expect(camera.isAnimating).toBe(false);
        expect(camera.getPosition().alt).toBeCloseTo(beijing.alt, 6);
    });
});
