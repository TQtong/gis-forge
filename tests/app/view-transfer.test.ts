import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera3D, type Camera3D } from '../../src/packages/camera-3d/src/index.ts';
import { groundResolution, MAX_LATITUDE, vincentyDistance } from '../../src/packages/core/src/geo/index.ts';
import { globeToScreen, screenToGlobe } from '../../src/packages/globe/src/index.ts';
import { Map2D } from '../../src/packages/preset-2d/src/index.ts';
import { Map25D } from '../../src/packages/preset-25d/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import {
    captureGlobeView, capturePlanarView, planarOptions, restoreGlobeView, watchReadyView, type SurfaceView,
} from '../../src/view-transfer.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

const rad = Math.PI / 180;
const place: SurfaceView = { center: [121.4737, 31.2304], pitch: 45, bearing: 33, resolution: 50 };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * 运行与 Globe3D 渲染相同的相机变换，独立投影中心并反投影水平相邻像素。
 * @param camera 当前地球相机。
 * @param width CSS 宽。
 * @param height CSS 高。
 * @returns 投影视图和中心两侧相隔一像素的椭球测地距离。
 * @example const { frame } = measure(camera, 1200, 800)
 */
function measure(camera: Camera3D, width: number, height: number) {
    const viewport = { width, height, physicalWidth: width * 2, physicalHeight: height * 2, pixelRatio: 2 };
    const frame = computeGlobeCamera(camera, camera.update(0, viewport), viewport);
    const left = screenToGlobe(width / 2 - 0.5, height / 2, frame.inverseVP_ECEF, width, height)!;
    const right = screenToGlobe(width / 2 + 0.5, height / 2, frame.inverseVP_ECEF, width, height)!;
    const metres = vincentyDistance(left[0] * rad, left[1] * rad, right[0] * rad, right[1] * rad);
    return { frame, metres, right };
}

describe('application surface view', () => {
    it('converts the initial globe scale instead of resetting to the default street zoom', () => {
        const camera = createCamera3D({ position: { lon: 116.3974, lat: 39.9093, alt: 20_000_000 }, pitch: -Math.PI / 2 });
        const view = captureGlobeView(camera, 800)!;
        expect(view.center[0]).toBeCloseTo(116.3974, 9);
        expect(view.center[1]).toBeCloseTo(39.9093, 9);
        expect(planarOptions(view).zoom).toBeCloseTo(1.53552587665, 9);
        expect(planarOptions(captureGlobeView(camera, 1600)!).zoom).toBeCloseTo(2.53552587665, 9);
        camera.destroy();
    });

    it.each([[1200, 800, 45], [480, 1120, 60], [1610, 375, 31]])(
        'keeps target, horizontal direction and scale at %d × %d CSS pixels with vertical FOV %d°',
        (width, height, fov) => {
            const camera = createCamera3D({ fov: fov * rad });
            expect(restoreGlobeView(camera, height, place)).toBe(true);
            const { frame, metres, right } = measure(camera, width, height);
            const center = globeToScreen(...place.center, 0, frame)!;
            expect(center[0]).toBeCloseTo(width / 2, 6);
            expect(center[1]).toBeCloseTo(height / 2, 6);
            expect(metres).toBeCloseTo(50, 3);
            expect(right[0]).toBeGreaterThan(place.center[0]);
            expect(right[1]).toBeLessThan(place.center[1]);
            const actual = captureGlobeView(camera, height)!;
            expect(actual.bearing).toBeCloseTo(33, 7);
            expect(actual.pitch).toBeCloseTo(45, 7);
            expect(actual.center[0]).toBeCloseTo(place.center[0], 8);
            expect(actual.center[1]).toBeCloseTo(place.center[1], 8);
            camera.destroy();
        },
    );

    it('uses the current screen direction after roll, even between rendered frames', () => {
        const camera = createCamera3D({ position: { lon: 0, lat: 0, alt: 10000 }, pitch: -Math.PI / 2 });
        camera.setOrientation(0, -Math.PI / 2, -Math.PI / 2);
        const rolled = captureGlobeView(camera, 800)!;
        expect(rolled.bearing).toBeCloseTo(90, 7);
        const { right, metres } = measure(camera, 1200, 800);
        expect(right[1]).toBeLessThan(0);
        expect(rolled.resolution).toBeCloseTo(metres, 4);
        camera.destroy();
    });

    it('retains orientation across north-up mode and handles a tilted high-latitude antimeridian view', async () => {
        const tilted = new Map25D({
            container: planarContainer(1200, 800), center: [179.99999999, 74], zoom: 11.5, pitch: 58, bearing: 37,
        });
        await tilted.ready();
        const view = capturePlanarView(tilted);
        tilted.remove();
        expect(view.resolution).toBeCloseTo(groundResolution(74, 11.5), 3);
        expect(view.bearing).toBeCloseTo(37, 8);
        expect(view.pitch).toBeCloseTo(58, 8);

        const flat = new Map2D({ container: planarContainer(1200, 800), ...planarOptions(view) });
        await flat.ready();
        expect(flat.camera.getBearing()).toBe(0);
        expect(flat.camera.getPitch()).toBe(0);
        expect(flat.getZoom()).toBeCloseTo(11.5, 5);
        flat.jumpTo({ center: [-179.95, -60], zoom: 12.75 });
        const next = capturePlanarView(flat, view);
        flat.remove();
        const camera = createCamera3D({});
        restoreGlobeView(camera, 600, next);
        const actual = captureGlobeView(camera, 600)!;
        expect(actual.center[0]).toBeCloseTo(-179.95, 8);
        expect(actual.center[1]).toBeCloseTo(-60, 8);
        expect(actual.pitch).toBeCloseTo(58, 7);
        expect(actual.bearing).toBeCloseTo(37, 7);
        expect(planarOptions(actual).zoom).toBeCloseTo(12.75, 6);
        camera.destroy();
    });

    it('keeps the target under altitude limits, clamps Mercator and handles sky and hidden views', () => {
        const camera = createCamera3D({
            position: { lon: -61, lat: 20, alt: 10_000 }, pitch: 0, bearing: 24 * rad,
            minimumZoomDistance: 100, maximumZoomDistance: 50_000,
        });
        expect(captureGlobeView(camera, 0)).toBeUndefined();
        expect(restoreGlobeView(camera, NaN, place)).toBe(false);
        const fallback = captureGlobeView(camera, 800)!;
        expect(fallback.center[0]).toBeCloseTo(-61, 8);
        expect(fallback.center[1]).toBeCloseTo(20, 8);
        expect(fallback.pitch).toBe(0);
        expect(fallback.bearing).toBeCloseTo(24, 8);
        expect(planarOptions({ ...place, center: [0, 90], resolution: 1e9 })).toEqual({ center: [0, MAX_LATITUDE], zoom: 0 });
        expect(planarOptions({ ...place, center: [0, -90], resolution: 1e-9 })).toEqual({ center: [0, -MAX_LATITUDE], zoom: 22 });
        for (const [resolution, expectedAltitude] of [[0.001, 100], [3000, 50_000]]) {
            restoreGlobeView(camera, 800, { ...place, pitch: 85, resolution });
            expect(camera.getPosition().alt).toBeCloseTo(expectedAltitude, 5);
            const actual = captureGlobeView(camera, 800)!;
            expect(actual.center[0]).toBeCloseTo(place.center[0], 7);
            expect(actual.center[1]).toBeCloseTo(place.center[1], 7);
        }
        camera.destroy();
    });
});

describe('application view lifetime', () => {
    it('drops late startup completions and failures without overwriting the last connected view', async () => {
        const callbacks = { connect: vi.fn(), remember: vi.fn(), release: vi.fn(), fail: vi.fn() };
        const late = Promise.withResolvers<void>();
        const stale = watchReadyView(late.promise, callbacks);
        stale.teardown();
        stale.teardown();
        late.resolve();
        await late.promise;
        stale.fail(new Event('error'));
        expect(callbacks.connect).not.toHaveBeenCalled();
        expect(callbacks.remember).not.toHaveBeenCalled();
        expect(callbacks.fail).not.toHaveBeenCalled();
        expect(callbacks.release).toHaveBeenCalledOnce();

        const active = watchReadyView(Promise.resolve(), callbacks);
        await Promise.resolve();
        active.teardown();
        active.teardown();
        expect(callbacks.connect).toHaveBeenCalledOnce();
        expect(callbacks.remember).toHaveBeenCalledOnce();
        expect(callbacks.remember.mock.invocationCallOrder[0]).toBeLessThan(callbacks.release.mock.invocationCallOrder[1]);
        expect(callbacks.release).toHaveBeenCalledTimes(2);
    });

    it('reports startup or device failure once, releases the failed instance and preserves the previous view', async () => {
        const callbacks = { connect: vi.fn(), remember: vi.fn(), release: vi.fn(), fail: vi.fn() };
        const failure = new Event('error');
        const failed = watchReadyView(Promise.reject(failure), callbacks);
        await Promise.resolve();
        await Promise.resolve();
        failed.teardown();
        const lost = watchReadyView(Promise.resolve(), callbacks);
        await Promise.resolve();
        lost.fail(failure);
        lost.teardown();
        expect(callbacks.connect).toHaveBeenCalledOnce();
        expect(callbacks.fail).toHaveBeenCalledTimes(2);
        expect(callbacks.release).toHaveBeenCalledTimes(2);
        expect(callbacks.remember).not.toHaveBeenCalled();
    });
});
