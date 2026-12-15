import { afterEach, describe, expect, it, vi } from 'vitest';
import { pointer } from '../fixtures/planar-dom.ts';
import { createMap } from './map-fixture.ts';

afterEach(() => vi.unstubAllGlobals());

describe('Map25D 临近地平线的有效交点', () => {
  it.each([[296, 297], [297, 296]])('保持 y=%i 到 y=%i 的真实交点，手势不跨区平移', async (from, to) => {
    const { map, canvas } = await createMap({ pitch: 85 });
    try {
      const initial = map.getCenter(), moves = vi.fn(), clicks = vi.fn();
      map.on('move', moves);
      map.on('click', clicks);
      for (const y of [from, to]) {
        const hit = map.unproject([600, y]);
        expect(hit[1]).toBeGreaterThan(initial[1] + 5);
        expect(map.project(hit)[1]).toBeCloseTo(y, 2);
        pointer(canvas, 'click', 600, y);
        expect(clicks.mock.lastCall?.[0].lngLat).toEqual(hit);
      }

      pointer(canvas, 'mousedown', 600, from);
      pointer(window, 'mousemove', 600, to);
      expect(map.getCenter()).toEqual(initial);
      pointer(window, 'mousemove', 600, 400);
      expect(moves).not.toHaveBeenCalled();
      pointer(window, 'mousemove', 610, 400);
      expect(moves).toHaveBeenCalledTimes(1);
      expect(map.getCenter()[0]).toBeLessThan(initial[0]);
      pointer(window, 'mouseup', 610, 400);
    } finally {
      map.remove();
    }
  });

  it.each([-100, 100])('轮量 %i 与双击在病态交点采用中心缩放', async delta => {
    const { map, canvas } = await createMap({ pitch: 85 });
    try {
      const initial = map.getCenter();
      pointer(canvas, 'wheel', 600, 296, delta);
      expect(map.getCenter()).toEqual(initial);
      expect(map.getZoom()).toBeCloseTo(10 - delta / 1000);
      pointer(canvas, 'dblclick', 600, 297);
      expect(map.getCenter()).toEqual(initial);
      expect(map.getZoom()).toBeCloseTo(11 - delta / 1000);
    } finally {
      map.remove();
    }
  });

  it.each([0, 85])('pitch %i° 时正常锚点在跨日期线拖动和缩放后仍与指针对齐', async pitch => {
    const { map, canvas } = await createMap({ center: [179.99, 40], pitch, bearing: 30 });
    try {
      const hit = map.unproject([650, 440]);
      pointer(canvas, 'mousedown', 650, 440);
      pointer(window, 'mousemove', 570, 440);
      pointer(window, 'mouseup', 570, 440);
      expect(map.getCenter()[0]).toBeLessThan(-179);
      for (const delta of [0, -100, 100]) {
        if (delta) pointer(canvas, 'wheel', 570, 440, delta);
        const [x, y] = map.project(hit);
        expect(x).toBeCloseTo(570, 2);
        expect(y).toBeCloseTo(440, 2);
      }
    } finally {
      map.remove();
    }
  });
});
