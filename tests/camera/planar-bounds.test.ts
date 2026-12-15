import { afterEach, expect, it, vi } from 'vitest';
import { Map2D } from '../../src/packages/preset-2d/src/map-2d.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

afterEach(() => vi.unstubAllGlobals());

it('matches the viewport corners at the equator and at high latitudes', async () => {
    const map = new Map2D({container: planarContainer(1200, 800), zoom: 4});
    await map.ready();
    expect(map.getBounds().north).toBeCloseTo(17.3086879, 5);
    expect(map.getBounds().south).toBeCloseTo(-17.3086879, 5);
    for (const latitude of [-65, 0, 63]) {
        map.setCenter([179, latitude]);
        const box = map.getBounds();
        expect([box.west, box.north]).toEqual(map.unproject([0, 0]));
        expect([box.east, box.south]).toEqual(map.unproject([1200, 800]));
        map.fitBounds(box);
        expect(map.getCenter()[0]).toBeCloseTo(179, 8);
        expect(map.getCenter()[1]).toBeCloseTo(latitude, 8);
        expect(map.getZoom()).toBeCloseTo(4, 8);
    }
    map.remove();
});

it('fits in projected space with fractional zoom, asymmetric padding and a date-line crossing', async () => {
    const bounds = {west: 175, east: -175, north: 75, south: 60};
    const map = new Map2D({container: planarContainer(1200, 800), bounds});
    await map.ready();
    expect(map.project([175, 75])[1]).toBeCloseTo(0, 6);
    const padding = {left: 220, right: 40, top: 10, bottom: 80};
    map.setBounds(bounds, {padding});
    const [left, top] = map.project([175, 75]);
    const [right, bottom] = map.project([-175, 60]);
    expect((left + right) / 2).toBeCloseTo(690, 6);
    expect(top).toBeCloseTo(10, 6);
    expect(bottom).toBeCloseTo(720, 6);
    map.fitBounds(bounds, {padding, maxZoom: 2.25});
    expect(map.getZoom()).toBe(2.25);
    expect((map.project([175, 75])[1] + map.project([-175, 60])[1]) / 2).toBeCloseTo(365, 6);
    map.remove();
});

it('bounds wide views and rejects invalid requests without corrupting the camera', async () => {
    const map = new Map2D({container: planarContainer(1200, 800), zoom: 0});
    await map.ready();
    const world = {west: -180, east: 180, south: -90, north: 90};
    const box = map.getBounds();
    expect(box.east - box.west).toBe(360);
    expect(box.north).toBeCloseTo(85.05112878);
    for (const options of [{ padding: {left: -1} }, {padding: {right: 1200}}, {maxZoom: NaN}]) {
        expect(() => map.fitBounds(world, options)).toThrow();
    }
    for (const bounds of [{east: -180}, {south: Infinity}, {north: -90}, {north: 91}]) {
        expect(() => map.fitBounds({...world, ...bounds})).toThrow();
    }
    expect(map.getBounds()).toEqual(box);
    map.remove();
});
