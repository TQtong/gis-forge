import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeoForgeErrorCode, Map2D } from '../../src/packages/preset-2d/src/index.ts';
import { Map25D } from '../../src/packages/preset-25d/src/index.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

afterEach(() => vi.unstubAllGlobals());

describe.each([['Map2D', false], ['Map25D', true]] as const)('%s 图层排序原子性', (_mode, tilted) => {
    it.each([
        ['missing', GeoForgeErrorCode.CONFIG_NOT_FOUND],
        ['poi', GeoForgeErrorCode.CONFIG_INVALID_ID],
    ])('拒绝 beforeId=%s 后仍能合法移动原图层', async (beforeId, code) => {
        const options = { container: planarContainer(1200, 800), center: [116.3974, 39.9093] as [number, number], zoom: 10 };
        const map = tilted ? new Map25D({ ...options, pitch: 45, bearing: 30 }) : new Map2D(options);
        try {
            await map.ready();
            // 两个无数据源的背景层隔离排序状态，不让网络、管线或异步渲染掩盖错误。
            map.addLayer({ id: 'poi', type: 'background' });
            map.addLayer({ id: 'other', type: 'background' });
            expect(() => map.moveLayer('poi', beforeId)).toThrowError(expect.objectContaining({ code }));
            expect(map.getLayer('poi')).toMatchObject({ id: 'poi' });

            // getLayer 只证明规格仍存在，后续合法排序才能验证顺序表里也有同一个图层。
            expect(map.moveLayer('poi', 'other')).toBe(map);
            expect(map.moveLayer('poi')).toBe(map);
            expect(map.moveLayer('other', 'poi')).toBe(map);
        } finally { map.remove(); }
    });
});
