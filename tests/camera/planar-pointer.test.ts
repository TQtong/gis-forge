import { afterEach, describe, expect, it, vi } from 'vitest';
import { Map2D } from '../../src/packages/preset-2d/src/map-2d.ts';
import { planarContainer, pointer } from '../fixtures/planar-dom.ts';

afterEach(() => vi.unstubAllGlobals());

describe('Map2D Mercator pointer anchors', () => {
    it.each(['dblclick', 'wheel'])('keeps the same landmark under the cursor on %s', async type => {
        const map = new Map2D({container: planarContainer(1024, 512), center: [0, 60], zoom: 3});
        await map.ready();
        const landmark = map.unproject([512, 56]);
        const count = type === 'wheel' ? 10 : 1;
        for (let i = 0; i < count; i++) pointer(map.getCanvas(), type, 512, 56, -100);
        expect(map.getZoom()).toBeCloseTo(4, 10);
        expect(map.project(landmark)[1]).toBeCloseTo(56, 7);
        map.remove();
    });

    it('keeps the dragged point under the cursor in the southern hemisphere', async () => {
        const map = new Map2D({container: planarContainer(1024, 512), center: [0, -60], zoom: 3});
        await map.ready();
        const landmark = map.unproject([200, 120]);
        pointer(map.getCanvas(), 'mousedown', 200, 120);
        pointer(window, 'mousemove', 350, 400);
        pointer(window, 'mouseup', 350, 400);
        expect(map.project(landmark)[0]).toBeCloseTo(350, 7);
        expect(map.project(landmark)[1]).toBeCloseTo(400, 7);
        map.remove();
    });
});

it('wraps the center on both crossings while preserving the closest world copy', async () => {
    const map = new Map2D({container: planarContainer(1024, 512), center: [179, 0], zoom: 4});
    await map.ready();
    pointer(map.getCanvas(), 'mousedown', 900, 256);
    pointer(window, 'mousemove', 100, 256);
    expect(map.getCenter()[0]).toBeCloseTo(-145.84375, 10);
    expect(map.project([179, 0])[0]).toBeCloseTo(-288, 7);
    pointer(window, 'mousemove', 900, 256);
    expect(map.getCenter()[0]).toBeCloseTo(179, 10);
    pointer(window, 'mouseup', 900, 256);
    expect(map.project([-179, 0])[0]).toBeCloseTo(557.511111, 5);
    map.remove();
});
