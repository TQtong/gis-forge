import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMap } from './map-fixture.ts';

afterEach(() => vi.unstubAllGlobals());

/**
 * 分派客户端坐标明确的鼠标事件。
 * @param target 画布或窗口
 * @param type 鼠标事件类型
 * @param clientX 客户端横坐标，CSS 像素
 * @param clientY 客户端纵坐标，CSS 像素
 * @param button 鼠标按键（0=左键，1=中键，2=右键）
 * @param ctrlKey 是否按下 Ctrl 组合键
 * @returns 默认行为是否保留
 * @example mouse(canvas, 'mousedown', 600, 400, 1);
 */
function mouse(
  target: EventTarget,
  type: string,
  clientX: number,
  clientY: number,
  button = 1,
  ctrlKey = false,
): boolean {
  return target.dispatchEvent(
    Object.assign(new Event(type, { cancelable: true }), { button, clientX, clientY, ctrlKey }),
  );
}

describe('Map25D 鼠标交互分工（对标 CesiumJS：中键/Ctrl 倾斜旋转、右键拖拽缩放）', () => {
  it.each([{ interactive: false }, { dragRotate: false }])('禁用 %j 后中键与 Ctrl+拖拽不修改俯仰或方位角', async options => {
    const { map, canvas } = await createMap(options);
    try {
      for (const [button, ctrlKey] of [[1, false], [0, true], [2, true]] as const) {
        const allowed = mouse(canvas, 'mousedown', 600, 400, button, ctrlKey);
        mouse(window, 'mousemove', 620, 410, button, ctrlKey);
        mouse(window, 'mouseup', 620, 410, button, ctrlKey);
        expect(map.getBearing()).toBe(0);
        expect(map.getPitch()).toBeCloseTo(30);
        expect(allowed).toBe(true);
      }
      expect(map.setBearing(90).getBearing()).toBeCloseTo(90);
    } finally {
      map.remove();
    }
  });

  it('默认中键可倾斜旋转，在拖动中销毁同时移除画布和窗口监听', async () => {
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

  it('支持右键垂直拖拽缩放（向下放大、向上缩小）且不修改俯仰/方位，普通右键单击保留 contextmenu', async () => {
    const { map, canvas } = await createMap({});
    try {
      const startZoom = map.getZoom();

      // 普通右键单击（无位移）：不修改缩放与姿态，且保留默认右键菜单。
      mouse(canvas, 'mousedown', 600, 400, 2);
      mouse(window, 'mouseup', 600, 400, 2);
      expect(mouse(canvas, 'contextmenu', 600, 400, 2)).toBe(true);
      expect(map.getZoom()).toBeCloseTo(startZoom, 6);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBeCloseTo(30);

      // 右键向下拖拽：放大（zoom 增大），pitch/bearing 不变，并阻止随后的 contextmenu。
      mouse(canvas, 'mousedown', 600, 400, 2);
      mouse(window, 'mousemove', 600, 480, 2);
      mouse(window, 'mouseup', 600, 480, 2);
      const zoomedIn = map.getZoom();
      expect(zoomedIn).toBeGreaterThan(startZoom + 0.3);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBeCloseTo(30);
      expect(mouse(canvas, 'contextmenu', 600, 480, 2)).toBe(false);

      // 右键向上拖拽：缩小（zoom 减小），pitch/bearing 仍不变。
      mouse(canvas, 'mousedown', 600, 480, 2);
      mouse(window, 'mousemove', 600, 320, 2);
      mouse(window, 'mouseup', 600, 320, 2);
      expect(map.getZoom()).toBeLessThan(zoomedIn - 0.5);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBeCloseTo(30);

      // 窗口失焦应终止右键缩放，避免残留挂起状态。
      const beforeBlurZoom = map.getZoom();
      mouse(canvas, 'mousedown', 600, 400, 2);
      window.dispatchEvent(new Event('blur'));
      mouse(window, 'mousemove', 600, 560, 2);
      expect(map.getZoom()).toBeCloseTo(beforeBlurZoom, 6);
    } finally {
      map.remove();
    }
  });

  it('支持 Ctrl+左键与 Ctrl+右键拖拽倾斜旋转，且 Ctrl+左键不触发左键平移', async () => {
    const { map, canvas } = await createMap({});
    try {
      const startCenter = map.getCenter();
      const startZoom = map.getZoom();

      // Ctrl + 左键拖拽：倾斜旋转，不改变中心点（不触发基类左键平移）与缩放。
      mouse(canvas, 'mousedown', 600, 400, 0, true);
      mouse(window, 'mousemove', 640, 420, 0, true);
      mouse(window, 'mouseup', 640, 420, 0, true);
      expect(map.getBearing()).toBeCloseTo(20);
      expect(map.getPitch()).toBeCloseTo(36);
      expect(map.getZoom()).toBeCloseTo(startZoom, 6);
      expect(map.getCenter()[0]).toBeCloseTo(startCenter[0], 6);
      expect(map.getCenter()[1]).toBeCloseTo(startCenter[1], 6);

      // Ctrl + 右键拖拽：继续倾斜旋转，并抑制随后的 contextmenu。
      mouse(canvas, 'mousedown', 600, 400, 2, true);
      mouse(window, 'mousemove', 620, 410, 2, true);
      mouse(window, 'mouseup', 620, 410, 2, true);
      expect(map.getBearing()).toBeCloseTo(30);
      expect(map.getPitch()).toBeCloseTo(39);
      expect(mouse(canvas, 'contextmenu', 620, 410, 2, true)).toBe(false);
    } finally {
      map.remove();
    }
  });

  it('关闭 scrollZoom 时禁用右键拖拽缩放但保留中键倾斜旋转；关闭 dragRotate 时保留右键缩放', async () => {
    const noZoom = await createMap({ scrollZoom: false });
    try {
      const z0 = noZoom.map.getZoom();
      mouse(noZoom.canvas, 'mousedown', 600, 400, 2);
      mouse(window, 'mousemove', 600, 520, 2);
      mouse(window, 'mouseup', 600, 520, 2);
      expect(noZoom.map.getZoom()).toBeCloseTo(z0, 6);
      expect(mouse(noZoom.canvas, 'contextmenu', 600, 520, 2)).toBe(true);

      mouse(noZoom.canvas, 'mousedown', 600, 400, 1);
      mouse(window, 'mousemove', 620, 420, 1);
      mouse(window, 'mouseup', 620, 420, 1);
      expect(noZoom.map.getBearing()).toBeCloseTo(10);
      expect(noZoom.map.getPitch()).toBeCloseTo(36);
    } finally {
      noZoom.map.remove();
    }

    const noRotate = await createMap({ dragRotate: false });
    try {
      const z0 = noRotate.map.getZoom();
      mouse(noRotate.canvas, 'mousedown', 600, 400, 2);
      mouse(window, 'mousemove', 600, 520, 2);
      mouse(window, 'mouseup', 600, 520, 2);
      expect(noRotate.map.getZoom()).toBeGreaterThan(z0 + 0.4);
      expect(noRotate.map.getBearing()).toBe(0);
    } finally {
      noRotate.map.remove();
    }
  });

  it('当有效 _maxPitchRadians 为 0（如子类切入正交 2D）时禁止中键/Ctrl 倾斜旋转，但仍允许右键拖拽缩放', async () => {
    const { map, canvas } = await createMap({ pitch: 0 });
    Object.defineProperty(map, '_maxPitchRadians', { get: () => 0, configurable: true });
    try {
      const z0 = map.getZoom();
      for (const [button, ctrlKey] of [[1, false], [0, true], [2, true]] as const) {
        const downAllowed = mouse(canvas, 'mousedown', 600, 400, button, ctrlKey);
        mouse(window, 'mousemove', 660, 460, button, ctrlKey);
        mouse(window, 'mouseup', 660, 460, button, ctrlKey);
        expect(downAllowed).toBe(true);
      }
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBe(0);
      expect(mouse(canvas, 'contextmenu', 600, 400, 2)).toBe(true);

      // 2D 模式下右键拖拽仍应支持缩放（对标 Cesium 2D/3D 一致缩放手势）。
      mouse(canvas, 'mousedown', 600, 400, 2);
      mouse(window, 'mousemove', 600, 480, 2);
      mouse(window, 'mouseup', 600, 480, 2);
      expect(map.getZoom()).toBeGreaterThan(z0 + 0.3);
      expect(map.getBearing()).toBe(0);
      expect(map.getPitch()).toBe(0);
      expect(mouse(canvas, 'contextmenu', 600, 480, 2)).toBe(false);
    } finally {
      map.remove();
    }
  });

  it('中键单次超大指针跳变会被按视口比例限幅，不会一帧直接将 pitch 甩到极值', async () => {
    const { map, canvas } = await createMap({ pitch: 0, bearing: 0, maxPitch: 85 });
    try {
      // 1200×800 画布下 TILT_DRAG_MAX_RATIO = 0.25，单步垂直限幅为 200 px（60°），水平限幅为 300 px（150°）。
      mouse(canvas, 'mousedown', 600, 400, 1);
      mouse(window, 'mousemove', 1800, 1600, 1);
      mouse(window, 'mouseup', 1800, 1600, 1);
      expect(map.getPitch()).toBeCloseTo(60, 4);
      expect(map.getPitch()).toBeLessThan(85);
      expect(map.getBearing()).toBeCloseTo(150, 4);
    } finally {
      map.remove();
    }
  });
});
