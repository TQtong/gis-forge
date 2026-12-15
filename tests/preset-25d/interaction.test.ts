import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMap } from './map-fixture.ts';

afterEach(() => vi.unstubAllGlobals());

/**
 * 分派客户端坐标明确的中键鼠标事件。
 * @param target 画布或窗口
 * @param type 鼠标事件类型
 * @param clientX 客户端横坐标，CSS 像素
 * @param clientY 客户端纵坐标，CSS 像素
 * @returns 默认行为是否保留
 * @example mouse(canvas, 'mousedown', 600, 400);
 */
function mouse(target: EventTarget, type: string, clientX: number, clientY: number): boolean {
  return target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { button: 1, clientX, clientY }));
}

describe('Map25D 中键拖动', () => {
  it.each([{ interactive: false }, { dragRotate: false }])('禁用 %j 后不捕获中键或修改相机', async options => {
    const { map, canvas } = await createMap(options);
    try {
      const allowed = mouse(canvas, 'mousedown', 600, 400);
      mouse(window, 'mousemove', 620, 410);
      mouse(window, 'mouseup', 620, 410);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBeCloseTo(30);
      expect(allowed).toBe(true);
      expect(map.setBearing(90).getBearing()).toBeCloseTo(90);
    } finally {
      map.remove();
    }
  });

  it('默认可旋转，在拖动中销毁同时移除画布和窗口监听', async () => {
    const { map, canvas } = await createMap({});
    const detach = vi.spyOn(window, 'removeEventListener');
    expect(mouse(canvas, 'mousedown', 600, 400)).toBe(false);
    mouse(window, 'mousemove', 620, 410);
    expect(map.getBearing()).toBeCloseTo(10);
    expect(map.getPitch()).toBeCloseTo(33);
    map.remove();
    expect(detach).toHaveBeenCalledWith('mousemove', expect.any(Function));
    expect(detach).toHaveBeenCalledWith('mouseup', expect.any(Function));
    expect(mouse(canvas, 'mousedown', 600, 400)).toBe(true);
  });
});
