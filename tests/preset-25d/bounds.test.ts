import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMap } from './map-fixture.ts';

afterEach(() => vi.unstubAllGlobals());

const district = { west: 116, south: 39.82, east: 117, north: 39.98 };

describe('Map25D 透视视口', () => {
  it('宽屏高俯仰不会让目标挤在地平线上', async () => {
    const { map, canvas } = await createMap({ pitch: 75, bearing: 45 });
    try {
      Object.assign(canvas, { clientWidth: 2048, clientHeight: 512 });
      map.fitBounds({ west: -0.5, east: 0.5, south: -80.1, north: -79.9 },
        { padding: { top: 40, right: 30, bottom: 110, left: 80 } });
      const [x, y] = map.project([0, -80]);
      // 沿目标对角线相隔四分之一区间，错误的远景解把这两点压到不足一个像素。
      const [left, top] = map.project([-0.25, -80.05]);
      expect(Math.hypot(x - left, y - top)).toBeGreaterThan(50);
    } finally {
      map.remove();
    }
  });

  it('无效初始视图不会残留地图控件或画布', async () => {
    await expect(createMap({ maxPitch: -1 })).rejects.toThrow();
    expect(document.createElement).not.toHaveBeenCalled();
    await expect(createMap({ bounds: { ...district, east: district.west } })).rejects.toThrow();
    const elements = vi.mocked(document.createElement).mock.results;
    expect(elements.length).toBeGreaterThan(0);
    for (const result of elements) expect(result.value.remove).toHaveBeenCalledOnce();
  });

  it('动画完成时沿用即时适配的中心和缩放，不改变姿态', async () => {
    const { map } = await createMap({ pitch: 45, bearing: 45 });
    try {
      map.fitBounds(district);
      const center = map.getCenter(), zoom = map.getZoom();
      map.jumpTo({ center: [0, 0], zoom: 2 });
      map.fitBounds(district, { duration: 400 });
      expect(map.isMoving()).toBe(true);
      const step = vi.mocked(requestAnimationFrame).mock.lastCall![0];
      step(performance.now() + 400);
      expect(map.isMoving()).toBe(false);
      expect(map.getCenter()).toEqual(center);
      expect(map.getZoom()).toBe(zoom);
      expect(map.getPitch()).toBeCloseTo(45);
      expect(map.getBearing()).toBeCloseTo(45);
    } finally {
      map.remove();
    }
  });

  it.each([0, 30, 65, 85])('pitch %i° 时可跨线适配，初始 bounds、setBounds 与非对称留白都生效', async pitch => {
    const bounds = { west: 179.65, south: 59.9, east: -179.75, north: 60.1 };
    const { map } = await createMap({ pitch, bearing: 125, bounds });
    try {
      expect(Math.abs(map.getCenter()[0])).toBeGreaterThan(178);
      const firstZoom = map.getZoom();
      const moves = vi.fn();
      map.on('move', moves);
      map.setBounds(bounds, { padding: { left: 180, top: 40, right: 30, bottom: 110 } });
      expect(moves).toHaveBeenCalledTimes(1);
      expect(map.getZoom()).toBeLessThan(firstZoom);
      for (const lon of [bounds.west, bounds.east]) for (const lat of [bounds.south, bounds.north]) {
        const [x, y] = map.project([lon, lat]);
        expect(x).toBeGreaterThanOrEqual(180);
        expect(x).toBeLessThanOrEqual(1170);
        expect(y).toBeGreaterThanOrEqual(40);
        expect(y).toBeLessThanOrEqual(690);
      }
      const extent = map.getBounds();
      expect(extent.south).toBeLessThanOrEqual(bounds.south);
      expect(extent.north).toBeGreaterThanOrEqual(bounds.north);
      expect(extent.west).toBeLessThan(extent.east);
      expect(extent.east - extent.west).toBeLessThanOrEqual(360);
    } finally {
      map.remove();
    }
  });

  it('上限限制缩放时目标中心仍在可用区域中心', async () => {
    const { map } = await createMap({ pitch: 45, bearing: 45 });
    try {
      map.fitBounds({ west: -0.1, east: 0.1, south: -0.1, north: 0.1 }, {
        padding: { left: 240, bottom: 80 }, maxZoom: 8.5,
      });
      expect(map.getZoom()).toBe(8.5);
      const [x, y] = map.project([0, 0]);
      expect(x).toBeCloseTo(720, 2);
      expect(y).toBeCloseTo(360, 2);
    } finally {
      map.remove();
    }
  });

  it('部分天空的视口裁剪至世界边界，日期线保持连续', async () => {
    const { map } = await createMap({ pitch: 85, bearing: 0, center: [179.99, 40] });
    try {
      const b = map.getBounds();
      expect(b.north).toBeCloseTo(85.05112878, 6);
      expect(b.south).toBeLessThan(40);
      expect(b.east).toBeGreaterThan(180);
      expect(b.west).toBeLessThan(179.99);
      expect(b.east - b.west).toBeLessThanOrEqual(360);
    } finally {
      map.remove();
    }
  });

  it('地形高差参与范围适配，取景范围覆盖真实地表的屏幕交点', async () => {
    const { map } = await createMap({ pitch: 55, bearing: 25 });
    try {
      map.useTerrain((lon, lat) => 2000 + 8000 * (lon - 116.4) + 1000 * (lat - 40));
      const target = { west: 116.35, east: 116.45, south: 39.95, north: 40.05 };
      map.fitBounds(target, { padding: { top: 30, right: 50 } });
      for (const lon of [target.west, target.east]) for (const lat of [target.south, target.north]) {
        const [x, y] = map.project([lon, lat]);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1150);
        expect(y).toBeGreaterThanOrEqual(30);
        expect(y).toBeLessThanOrEqual(800);
      }
      const visible = map.getBounds();
      for (const x of [0, 600, 1200]) for (const y of [0, 400, 800]) {
        const [lon, lat] = map.unproject([x, y]);
        expect(lon).toBeGreaterThanOrEqual(visible.west - 1e-6);
        expect(lon).toBeLessThanOrEqual(visible.east + 1e-6);
        expect(lat).toBeGreaterThanOrEqual(visible.south - 1e-6);
        expect(lat).toBeLessThanOrEqual(visible.north + 1e-6);
      }
    } finally {
      map.remove();
    }
  });

  it('无效输入不改变视角，目标过大时遵守 minZoom', async () => {
    const { map } = await createMap({ minZoom: 6 });
    try {
      expect(() => map.fitBounds({ ...district, east: district.west })).toThrow();
      expect(() => map.fitBounds({ ...district, north: 91 })).toThrow();
      expect(() => map.fitBounds({ ...district, east: NaN })).toThrow();
      expect(() => map.fitBounds(district, { padding: { left: 1200 } })).toThrow();
      expect(() => map.fitBounds(district, { padding: { bottom: -1 } })).toThrow();
      expect(() => map.fitBounds(district, { maxZoom: Infinity })).toThrow();
      expect(map.getZoom()).toBe(10);
      map.fitBounds({ west: -180, south: -90, east: 180, north: 90 });
      expect(map.getZoom()).toBe(6);
      expect(map.getCenter()[0]).toBeCloseTo(0);
      expect(map.getCenter()[1]).toBeCloseTo(0);
    } finally {
      map.remove();
    }
  });

  it('在旋转和俯仰均为 45° 时四角均在屏幕内', async () => {
    const { map } = await createMap({ pitch: 45, bearing: 45 });
    try {
      map.fitBounds(district);
      map.captureFrame();
      for (const lon of [district.west, district.east]) for (const lat of [district.south, district.north]) {
        const [x, y] = map.project([lon, lat]);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1200);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(800);
      }
    } finally {
      map.remove();
    }
  });

  it('角点反投影的极值等于平地可见范围', async () => {
    const { map } = await createMap({ pitch: 45, bearing: 45 });
    try {
      const hits = [0, 1200].flatMap(x => [0, 800].map(y => map.unproject([x, y])));
      const bounds = map.getBounds();
      expect(bounds.west).toBeCloseTo(Math.min(...hits.map(p => p[0])), 5);
      expect(bounds.east).toBeCloseTo(Math.max(...hits.map(p => p[0])), 5);
      expect(bounds.north).toBeCloseTo(Math.max(...hits.map(p => p[1])), 5);
      expect(bounds.south).toBeCloseTo(Math.min(...hits.map(p => p[1])), 5);
    } finally {
      map.remove();
    }
  });
});
