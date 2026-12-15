import { afterEach, describe, expect, it, vi } from 'vitest';
import { Map2D } from '../../src/packages/preset-2d/src/map-2d.ts';
import { Map25D } from '../../src/packages/preset-25d/src/map-25d.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe.each([['2D', Map2D], ['2.5D', Map25D]] as const)('camera longitude round trip %s', (_, MapClass) => {
    it.each([1, -1])('accepts the adjacent world at sign %i', async sign => {
        const map = new MapClass({ container: planarContainer(1024, 512), center: [179 * sign, 0], zoom: 4 });
        try {
            await map.ready();
            // 2D 保留世界副本，2.5D 可以返回已规范化的经度。两种输入都必须可写回。
            const hit = map.unproject([512 + 100 * sign, 256]);
            if (MapClass === Map2D) expect(hit[0] * sign).toBeCloseTo(183.39453125, 8);
            map.setCenter(hit);
            expect(map.project(hit)[0]).toBeCloseTo(512, 3);
            const target = map.getCenter();
            expect(target[0] * sign).toBeLessThan(-170);
            for (const offset of [-720, 360]) {
                const center: [number, number] = [target[0] + offset, target[1]];
                map.jumpTo({ center });
                expect(map.getCenter()[0]).toBeCloseTo(target[0], 9);
                map.flyTo({ center, duration: 0 });
                expect(map.getCenter()[0]).toBeCloseTo(target[0], 9);
                map.easeTo({ center, duration: 0 });
                expect(map.getCenter()[0]).toBeCloseTo(target[0], 9);
            }
        } finally { map.remove(); }
    });

    it('wraps the initial center and rejects invalid coordinates without moving', async () => {
        const map = new MapClass({ container: planarContainer(1024, 512), center: [725, 0] });
        try {
            await map.ready();
            expect(map.getCenter()).toEqual([5, 0]);
            for (const center of [[NaN, 0], [Infinity, 0], [0, -91], [0, 91], [0, NaN]] as [number, number][]) {
                expect(() => map.setCenter(center)).toThrow();
                expect(() => map.jumpTo({center})).toThrow();
                expect(() => map.flyTo({center})).toThrow();
                expect(map.getCenter()).toEqual([5, 0]);
            }
        } finally { map.remove(); }
    });
});
