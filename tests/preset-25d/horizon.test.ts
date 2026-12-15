import { afterEach, expect, it, vi } from 'vitest';
import { pointer } from '../fixtures/planar-dom.ts';
import { createMap } from './map-fixture.ts';

afterEach(() => vi.unstubAllGlobals());

it('discards sky segments in both directions and resumes with a fresh ground anchor', async () => {
    const { map, canvas } = await createMap({ pitch: 85 });
    const initial = map.getCenter();
    const moves = vi.fn();
    map.on('move', moves);
    pointer(canvas, 'mousedown', 600, 296);
    pointer(window, 'mousemove', 600, 295);
    expect(map.getCenter()).toEqual(initial);
    pointer(window, 'mousemove', 450, 150);
    pointer(window, 'mousemove', 600, 400);
    expect(map.getCenter()).toEqual(initial);
    expect(moves).not.toHaveBeenCalled();

    pointer(window, 'mousemove', 610, 400);
    expect(map.getCenter()[0]).toBeLessThan(initial[0]);
    expect(moves).toHaveBeenCalledTimes(1);
    pointer(window, 'mouseup', 610, 400);
    map.remove();
});

it('zooms around the center when a sky ray misses', async () => {
    const { map, canvas } = await createMap({ pitch: 85 });
    const initial = map.getCenter();
    pointer(canvas, 'wheel', 500, 20, -100);
    expect(map.getZoom()).toBeCloseTo(10.1);
    pointer(canvas, 'dblclick', 500, 20);
    expect(map.getZoom()).toBeCloseTo(11.1);
    expect(map.getCenter()).toEqual(initial);
    map.remove();
});
