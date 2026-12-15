import { vi } from 'vitest';

/**
 * 为平面预设安装独立的 DOM 事件目标和 GPU 启动桩，保留真实地图事件处理器和投影代码。
 * @param width - 视口 CSS 宽度
 * @param height - 视口 CSS 高度
 * @returns 新容器，清理时调用 map.remove 和 vi.unstubAllGlobals
 * @example new Map2D({container: planarContainer(1024, 512)})
 */
export function planarContainer(width: number, height: number): HTMLElement {
    class ElementTarget extends EventTarget {
        readonly style = {};
        readonly clientWidth = width;
        readonly clientHeight = height;
        readonly appendChild = vi.fn();
        readonly setAttribute = vi.fn();
        readonly remove = vi.fn();
        readonly getBoundingClientRect = () => ({ width, height, left: 0, top: 0 });
        readonly getContext = () => ({ configure: vi.fn(), unconfigure: vi.fn() });
    }
    vi.stubGlobal('HTMLElement', ElementTarget);
    vi.stubGlobal('document', { createElement: () => new ElementTarget() });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
    // 本组只测试事件处理和投影，不调度绘制。原生 WebGPU 另由浏览器测试覆盖。
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('navigator', { gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async () => ({ requestDevice: async () => Object.assign(new EventTarget(), {
            lost: Promise.withResolvers<GPUDeviceLostInfo>().promise, destroy: vi.fn(),
        }) }),
    } });
    return document.createElement('div');
}

/**
 * 在地图画布或窗口上发送定位到 CSS 像素的可取消事件。
 * @param target - 当前阶段的鼠标事件监听目标
 * @param type - 鼠标或滚轮事件类型
 * @param x - 横坐标
 * @param y - 纵坐标
 * @param deltaY - 滚轮像素增量
 * @example pointer(window, 'mousemove', 100, 50)
 */
export function pointer(target: EventTarget, type: string, x: number, y: number, deltaY = 0): void {
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
        clientX: x, clientY: y, deltaY, button: 0,
    }));
}
