import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMap } from './map-fixture.ts';

afterEach(() => vi.unstubAllGlobals());

describe('Map25D 同帧投影', () => {
  it('近地碰撞时公开实际俯仰，离开后仍记住用户目标', async () => {
    const { map } = await createMap({ zoom: 22, pitch: 85 });
    try {
      const frame = map.captureFrame();
      expect(frame.altitude).toBeGreaterThanOrEqual(5);
      expect(frame.pitch).toBeLessThan(85 * Math.PI / 180);
      expect(map.camera.getPitch()).toBeCloseTo(frame.pitch, 8);
      expect(map.getPitch()).toBeCloseTo(frame.pitch * 180 / Math.PI, 6);
      map.setZoom(10);
      expect(map.getPitch()).toBeCloseTo(85, 5);
    } finally {
      map.remove();
    }
  });

  it('跨日期线取最近副本，非法投影参数不会污染后续相机状态', async () => {
    const { map } = await createMap({ center: [179.95, 35], zoom: 9, pitch: 30, bearing: 75 });
    try {
      const [x, y] = map.project([-179.95, 35]);
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(1200);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(800);
      expect(map.project([180.05, 35])).toEqual([x, y]);
      expect(() => map.project([NaN, 35])).toThrow();
      expect(() => map.unproject([Infinity, 0])).toThrow();
      expect(map.project([-179.95, 35])).toEqual([x, y]);
    } finally {
      map.remove();
    }
    expect(() => map.project([0, 0])).toThrow();
    expect(() => map.unproject([0, 0])).toThrow();
  });

  it('首次绘制前也使用透视投影', async () => {
    const { map } = await createMap({ pitch: 45, bearing: 45 });
    try {
      const [x, y] = map.project(map.unproject([800, 500]));
      expect(x).toBeCloseTo(800, 2);
      expect(y).toBeCloseTo(500, 2);
    } finally {
      map.remove();
    }
  });

  it('相机改变后立即投影和反投影，不修改上一帧快照', async () => {
    const { map } = await createMap({ pitch: 45, bearing: 45 });
    try {
      const frame = map.captureFrame();
      map.jumpTo({ center: [117, 40], zoom: 12 });
      const [x, y] = map.project([117, 40]);
      expect(x).toBeCloseTo(600, 2);
      expect(y).toBeCloseTo(400, 2);
      const [lng, lat] = map.unproject([600, 400]);
      expect(lng).toBeCloseTo(117, 6);
      expect(lat).toBeCloseTo(40, 6);
      expect(frame.center).toEqual([116.3974, 39.9093]);
      const m = frame.projectionMatrix;
      expect(frame.nearPlane).toBeCloseTo(m[14] / (m[10] + 1), 3);
      expect(frame.farPlane).toBeCloseTo(m[14] / m[10], 2);
    } finally {
      map.remove();
    }
  });
});
