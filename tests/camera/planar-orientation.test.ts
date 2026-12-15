import { afterEach, expect, it, vi } from 'vitest';
import { Map2D } from '../../src/packages/preset-2d/src/map-2d.ts';
import { Map25D } from '../../src/packages/preset-25d/src/map-25d.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps the orthographic camera level through jumps and animation', async () => {
    const map = new Map2D({container: planarContainer(1200, 800), zoom: 4});
    await map.ready();
    map.jumpTo({bearing: 1, pitch: 0.5});
    expect(map.camera.getBearing()).toBe(0);
    expect(map.camera.getPitch()).toBe(0);
    map.easeTo({center: [1, 90], bearing: -1, pitch: 0.7, duration: 0});
    expect(map.getCenter()[1]).toBeCloseTo(85.05112878);
    expect(map.camera.getBearing()).toBe(0);
    expect(map.camera.getPitch()).toBe(0);
    expect(map.isMoving()).toBe(false);
    map.remove();
});

it('interpolates along the short arc over the antimeridian and finishes on the target', async () => {
    const map = new Map2D({container: planarContainer(1200, 800), center: [179, 0]});
    await map.ready();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => frames.push(step));
    map.flyTo({center: [-179, 0], pitch: 1, bearing: 2, duration: 100});
    frames.shift()!(150);
    expect(Math.abs(map.getCenter()[0])).toBeCloseTo(180, 8);
    expect(map.camera.getPitch()).toBe(0);
    frames.shift()!(200);
    expect(map.camera.getBearing()).toBe(0);
    expect(map.getCenter()).toEqual([-179, 0]);
    clock.mockRestore();
    map.remove();
});

it('preserves perspective rotation and validates angles before updating position', async () => {
    const map = new Map25D({container: planarContainer(1200, 800), zoom: 4, maxPitch: 60});
    await map.ready();
    map.jumpTo({bearing: 1, pitch: Math.PI / 2});
    expect(map.camera.getBearing()).toBe(1);
    expect(map.getPitch()).toBeCloseTo(60);
    expect(() => map.jumpTo({center: [12, 23], pitch: NaN})).toThrow();
    expect(map.getCenter()).toEqual([0, 0]);
    map.flyTo({pitch: -1, duration: 0});
    expect(map.getPitch()).toBe(0);
    map.remove();
});
