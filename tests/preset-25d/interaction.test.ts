import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMap } from './map-fixture.ts';

afterEach(() => vi.unstubAllGlobals());

/**
 * 分派客户端坐标明确的鼠标事件。
 * @param target 画布或窗口
 * @param type 鼠标事件类型
 * @param clientX 客户端横坐标，CSS 像素
 * @param clientY 客户端纵坐标，CSS 像素
 * @param button 鼠标按键（1=中键，2=右键）
 * @returns 默认行为是否保留
 * @example mouse(canvas, 'mousedown', 600, 400, 1);
 */
function mouse(target: EventTarget, type: string, clientX: number, clientY: number, button = 1): boolean {
  return target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { button, clientX, clientY }));
}

describe('Map25D 中键与右键拖动', () => {
  it.each([{ interactive: false }, { dragRotate: false }])('禁用 %j 后不捕获中键/右键或修改相机', async options => {
    const { map, canvas } = await createMap(options);
    try {
      for (const button of [1, 2]) {
        const allowed = mouse(canvas, 'mousedown', 600, 400, button);
        mouse(window, 'mousemove', 620, 410, button);
        mouse(window, 'mouseup', 620, 410, button);
        expect(map.getBearing()).toBe(0);
        expect(map.getPitch()).toBeCloseTo(30);
        expect(allowed).toBe(true);
      }
      expect(map.setBearing(90).getBearing()).toBeCloseTo(90);
    } finally {
      map.remove();
    }
  });

  it('默认可旋转，在拖动中销毁同时移除画布和窗口监听', async () => {
    const { map, canvas } = await createMap({});
    const detach = vi.spyOn(window, 'removeEventListener');
    expect(mouse(canvas, 'mousedown', 600, 400, 1)).toBe(false);
    mouse(window, 'mousemove', 620, 410, 1);
    expect(map.getBearing()).toBeCloseTo(10);
    expect(map.getPitch()).toBeCloseTo(33);
    map.remove();
    expect(detach).toHaveBeenCalledWith('mousemove', expect.any(Function));
    expect(detach).toHaveBeenCalledWith('mouseup', expect.any(Function));
    expect(detach).toHaveBeenCalledWith('blur', expect.any(Function));
    expect(mouse(canvas, 'mousedown', 600, 400, 1)).toBe(true);
  });

  it('支持右键拖动倾斜旋转，拖动后抑制 contextmenu 而普通右键单击保留默认菜单', async () => {
    const { map, canvas } = await createMap({});
    try {
      // 普通右键单击（无位移）：不修改姿态且不阻止 contextmenu。
      mouse(canvas, 'mousedown', 600, 400, 2);
      mouse(window, 'mouseup', 600, 400, 2);
      const clickContextAllowed = mouse(canvas, 'contextmenu', 600, 400, 2);
      expect(clickContextAllowed).toBe(true);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBeCloseTo(30);

      // 右键拖拽：同步更新 bearing / pitch，并阻止紧随其后的 contextmenu。
      mouse(canvas, 'mousedown', 600, 400, 2);
      mouse(window, 'mousemove', 640, 420, 2);
      mouse(window, 'mouseup', 640, 420, 2);
      expect(map.getBearing()).toBeCloseTo(20);
      expect(map.getPitch()).toBeCloseTo(36);
      const dragContextAllowed = mouse(canvas, 'contextmenu', 640, 420, 2);
      expect(dragContextAllowed).toBe(false);

      // 窗口失焦应终止拖拽，避免残留挂起的旋转状态。
      mouse(canvas, 'mousedown', 600, 400, 2);
      window.dispatchEvent(new Event('blur'));
      mouse(window, 'mousemove', 700, 500, 2);
      expect(map.getBearing()).toBeCloseTo(20);
      expect(map.getPitch()).toBeCloseTo(36);
    } finally {
      map.remove();
    }
  });

  it('当有效 _maxPitchRadians 为 0（如子类切入正交 2D）时忽略中键与右键拖动并保留 contextmenu', async () => {
    const { map, canvas } = await createMap({ pitch: 0 });
    Object.defineProperty(map, '_maxPitchRadians', { get: () => 0, configurable: true });
    try {
      for (const button of [1, 2]) {
        const downAllowed = mouse(canvas, 'mousedown', 600, 400, button);
        mouse(window, 'mousemove', 660, 460, button);
        mouse(window, 'mouseup', 660, 460, button);
        expect(downAllowed).toBe(true);
      }
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBe(0);
      expect(mouse(canvas, 'contextmenu', 600, 400, 2)).toBe(true);
    } finally {
      map.remove();
    }
  });
});
