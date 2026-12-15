import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCamera3D } from '../../src/packages/camera-3d/src/index.ts';
import { createSearchNavigation } from '../../src/search-navigation.ts';
import { TILE_SIZE } from '../../src/packages/core/src/geo/index.ts';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/**
 * 使用真实地球相机约束，记录应用发送到预设的绘制和飞行动作。
 * @param height 视口高度，CSS 像素
 * @returns 搜索控制器与实体、相机行为记录
 * @example const { navigation } = scene(800)
 */
function scene(height = 800) {
    const camera = createCamera3D({});
    const flyTo = vi.fn();
    const addEntity = vi.fn().mockReturnValueOnce('first').mockReturnValueOnce('second');
    const removeEntity = vi.fn();
    const navigation = createSearchNavigation({ camera, flyTo, addEntity, removeEntity }, () => height);
    return { navigation, camera, flyTo, addEntity, removeEntity };
}

describe('Globe location lifecycle', () => {
    it('uses a vertical view, the current field of view and a true ground marker', () => {
        const { navigation, camera, flyTo, addEntity, removeEntity } = scene();
        navigation.locate([116.4, 39.9], 15);
        expect(addEntity).toHaveBeenCalledWith(expect.objectContaining({
            position: [116.4, 39.9, 0], point: expect.objectContaining({ pixelSize: 16 }),
        }));
        const flight = flyTo.mock.calls[0][0];
        expect(flight).toMatchObject({ center: [116.4, 39.9], pitch: -90 });
        const mpp = flight.altitude * Math.tan(camera.state.fov / 2) / 400;
        // The preset's base world is 512 CSS pixels, independent of the source tile image dimensions.
        expect(mpp).toBeCloseTo(2 * Math.PI * 6378137 * Math.cos(39.9 * Math.PI / 180) / (TILE_SIZE * 2 ** 15), 4);
        vi.advanceTimersByTime(4999);
        expect(removeEntity).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(removeEntity).toHaveBeenCalledExactlyOnceWith('first');
        navigation.dispose();
        camera.destroy();
    });

    it('replaces only its own entity, cancels expiry on teardown and rejects stale actions', () => {
        const { navigation, camera, removeEntity } = scene();
        navigation.locate([0, 0]);
        vi.advanceTimersByTime(1000);
        navigation.locate([-179.99, 80]);
        expect(removeEntity).toHaveBeenCalledExactlyOnceWith('first');
        vi.advanceTimersByTime(4000);
        expect(removeEntity).toHaveBeenCalledTimes(1);
        navigation.dispose();
        navigation.dispose();
        vi.advanceTimersByTime(5000);
        expect(removeEntity.mock.calls).toEqual([['first'], ['second']]);
        expect(() => navigation.locate([0, 0])).toThrow();
        camera.destroy();
    });

    it('leaves no marker on invalid input, missing viewport or failed flight', () => {
        const { navigation, camera, flyTo, addEntity, removeEntity } = scene();
        expect(() => navigation.locate([Infinity, 0])).toThrow();
        expect(() => navigation.locate([0, -91])).toThrow();
        expect(() => navigation.locate([0, 0], NaN)).toThrow();
        expect(addEntity).not.toHaveBeenCalled();
        flyTo.mockImplementationOnce(() => { throw new DOMException('lost'); });
        expect(() => navigation.locate([0, 0])).toThrow('lost');
        expect(removeEntity).toHaveBeenCalledExactlyOnceWith('first');
        expect(vi.getTimerCount()).toBe(0);
        const hidden = scene(0);
        expect(() => hidden.navigation.locate([0, 0])).toThrow();
        expect(hidden.addEntity).not.toHaveBeenCalled();
        hidden.camera.destroy();
        camera.destroy();
    });
});
