import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SearchBox, type SearchBoxProps } from '../../src/components/toolbar/SearchBox.tsx';
import { createPlaceSearch, moveHighlight, parseSearchInput, type PlaceLookup, type SearchCandidate } from '../../src/components/toolbar/place-search.ts';

const candidate: SearchCandidate = { id: 'beijing', name: '北京', region: '中国', center: [116.3974, 39.9093] };
const service = 'https://geocoder.example.test/search?lang=zh&limit=100';

/**
 * 手动控制请求完成顺序，无须依赖计时器及网络条件。
 * @returns 独立的 Promise 和成功、失败入口
 * @example const delayed = deferred<Response>()
 */
function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

/** 生成检索端点返回的单点数据，测试经纬顺序、名称和样式字段。 */
function point(i: number) {
    return { type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [i, 10 + i] },
        properties: { name: '地点 ' + i, country: '中国', zoom: 12 } };
}

/** 所有网络行为都在 fetch 边界模拟。 */
function geojson(features: unknown[]): Response {
    return Response.json({ type: 'FeatureCollection', features });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('地图未就绪时禁用输入，定位回调可用后恢复可访问的组合框，不预发网络请求', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const unavailable = renderToStaticMarkup(createElement(SearchBox));
    expect(unavailable).toContain('disabled=""');
    expect(unavailable).toContain('地图就绪后可搜索');
    const ready = renderToStaticMarkup(createElement<SearchBoxProps>(SearchBox, { onFlyTo: vi.fn() }));
    expect(ready).not.toContain('disabled=""');
    expect(ready).toContain('aria-expanded="false"');
    expect(ready).toContain('role="combobox"');
    expect(ready).toContain('aria-autocomplete="list"');
    expect(ready).toContain('role="status"');
    expect(ready).toContain('搜索地点或输入坐标...');
    expect(fetcher).not.toHaveBeenCalled();
});

describe('工具栏经纬度输入', () => {
    it('方向键展开、上下循环和空列表等待时不选中错误的索引', () => {
        expect(moveHighlight('ArrowDown', -1, 8)).toBe(0);
        expect(moveHighlight('ArrowUp', -1, 0)).toBe(-1);
        expect(moveHighlight('ArrowUp', 0, 8)).toBe(7);
        expect(moveHighlight('ArrowDown', 7, 8)).toBe(0);
        expect(moveHighlight('ArrowDown', 0, 1)).toBe(0);
    });
    it.each([
        ['116.4，39.9', 116.4, 39.9],
        ['(116.3974,39.9093)', 116.3974, 39.9093],
        ['[116.3974,39.9093]', 116.3974, 39.9093],
        ['(N39.9093 E116.3974)', 116.3974, 39.9093],
        ['[东经116.3974, 北纬39.9093]', 116.3974, 39.9093],
        ['（ 南纬33.9，西经70.61 ）', -70.61, -33.9],
        ['[ E 116.3974, N 39.9093 ]', 116.3974, 39.9093],
        ['POINT(116.3974 39.9093)', 116.3974, 39.9093],
        ['SRID=4326;POINT(-73.98 40.75)', -73.98, 40.75],
        ['经度116.3974 纬度39.9093', 116.3974, 39.9093],
        ['lat: -39.9, lng: 116.4', 116.4, -39.9],
        ['-73.98 40.75', -73.98, 40.75],
        ['＋１１６．４；－３９．９', 116.4, -39.9],
        ['0,0', 0, 0], ['180, -90', 180, -90],
        ['39.9N 116.4E', 116.4, 39.9],
        ['南纬39.9、西经116.4', -116.4, -39.9],
        ["39°54'N 116°23'E", 116 + 23 / 60, 39.9],
        ["116°23'12\"E 39°54'36\"N", 116 + 23 / 60 + 12 / 3600, 39.91],
        ['116°23′12.5″w，39°54′36″s', -116 - 23 / 60 - 12.5 / 3600, -39.91],
        ['东经116度23分12秒北纬39度54分36秒', 116 + 23 / 60 + 12 / 3600, 39.91],
        ['N 39° 54.6′, E 116° 23.2′', 116 + 23.2 / 60, 39.91],
        ['90°0′0″S 180°0′0″E', 180, -90],
    ] as const)('识别 %s 并保留定位精度', (query, lng, lat) => {
        const input = parseSearchInput(query);
        expect(input.kind).toBe('coordinate');
        if (input.kind !== 'coordinate') return;
        expect(input.candidate.center[0]).toBeCloseTo(lng, 11);
        expect(input.candidate.center[1]).toBeCloseTo(lat, 11);
        expect(input.candidate.zoom).toBe(15);
    });

    it.each(['39.9,116.4', '181,0', '0,-91', '0.1, 0, 0', "39°60'N 116°23'E",
        '116°90′00″E 39°90′00″N', '116°23′60″E 39°0′N', '180°0′1″E 90°0′N',
        '116°0′W 90°0′01″N', "39.5°1'N 116°23'E", "39°54.1'2\"N 116°23'E",
        '39N 35S', '39N -116E', '38，', '90°60′N 180°E', '116°23', '116°23′12', 'NaN,0', '0,Infinity',
        '39°54′Q 116°23′E'])('拒绝越界或矛盾输入 %s', query => {
        expect(parseSearchInput(query).kind).toBe('invalid');
    });

    it('空白和普通中英文地址保持独立分类', () => {
        expect(parseSearchInput('　 ').kind).toBe('empty');
        for (const name of ['北京市', '西安', '42 East St', 'error', 'empty', '南路 321 号']) {
            expect(parseSearchInput(name).kind).toBe('place');
        }
    });
});

describe('工具栏真实地名查询', () => {
    it('配置远程服务时也不发送粘贴、未输完或无法解读的坐标', async () => {
        const fetcher = vi.fn(async () => geojson([]));
        vi.stubGlobal('fetch', fetcher);
        const local = vi.fn<PlaceLookup>();
        const places = createPlaceSearch(local, service);
        for (const query of ['(116.3974,39.9093)', '[116.3974,39.9093]', 'POINT(116.3974 39.9093)',
            '经度116.3974 纬度39.9093', 'POINT(116.3974 ', '[116.4,', '纬度39.9 经度', 'lat:39.9',
            '(N39.9093 E116.3974)', '[东经116.3974, 北纬39.9093]', '(N39.9093 E', '[东经116.3974, 北',
            '（南纬', '(N39.9', '[西经70.61]', '(W 181 S 91)', '[ E 116.3974,N 39.9093',
            'SRID=3857;POINT(1111 2222)', '{"type":"Point","coordinates":[116.4,39.9]}']) {
            expect(await places.search(query)).toBeUndefined();
        }
        expect(local).not.toHaveBeenCalled();
        expect(fetcher).not.toHaveBeenCalled();
        await places.search('中山路116号');
        expect(fetcher).toHaveBeenCalledTimes(1);
    });
    it('下载器忽略中止时仍在 15 秒后显示失败并允许再次查询', async () => {
        vi.useFakeTimers();
        try {
            const pending = deferred<SearchCandidate[]>();
            const local = vi.fn<PlaceLookup>().mockReturnValueOnce(pending.promise).mockResolvedValue([candidate]);
            const places = createPlaceSearch(local);
            const first = places.search('上海');
            await vi.advanceTimersByTimeAsync(15_000);
            expect(local.mock.calls[0][2].aborted).toBe(true);
            expect(await first).toEqual({ query: '上海', failed: true, candidates: [] });
            expect((await places.search('北京'))?.candidates).toEqual([candidate]);
            pending.resolve([]);
            expect(vi.getTimerCount()).toBe(0);
        } finally { vi.useRealTimers(); }
    });
    it('未配置服务只调用离线索引，坐标、错误坐标和空输入均不发请求', async () => {
        const fetcher = vi.fn();
        vi.stubGlobal('fetch', fetcher);
        const local = vi.fn<PlaceLookup>().mockResolvedValue([candidate]);
        const places = createPlaceSearch(local, '  ');
        expect(await places.search('  北京 ')).toEqual({ query: '北京', candidates: [candidate], failed: false });
        expect(local).toHaveBeenCalledWith('北京', 8, expect.any(AbortSignal));
        for (const q of ['', '116.4，39.9', '0,120', '39°54′N 116°23′E']) {
            expect(await places.search(q)).toBeUndefined();
        }
        expect(local).toHaveBeenCalledTimes(1);
        expect(fetcher).not.toHaveBeenCalled();
    });

    it('带 q 与 limit 调用指定服务，校验 Point 和属性，去重后最多 8 项', async () => {
        const malformed = [null, {}, { ...point(0), properties: { name: '   ' } },
            { ...point(0), geometry: { type: 'Point', coordinates: [181, 0] } },
            { ...point(0), geometry: { type: 'Point', coordinates: ['0', 0] } },
            { ...point(0), geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }];
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(geojson([...malformed, point(0),
            ...Array.from({ length: 11 }, (_, i) => point(i))]));
        vi.stubGlobal('fetch', fetcher);
        const local = vi.fn<PlaceLookup>();
        const result = await createPlaceSearch(local, service).search('市民中心 & 站 #1');
        expect(result?.failed).toBe(false);
        expect(result?.candidates).toHaveLength(8);
        expect(result?.candidates[0]).toMatchObject({ name: '地点 0', region: '中国', center: [0, 10], zoom: 12 });
        expect(result?.candidates[7].name).toBe('地点 7');
        const [target, init] = fetcher.mock.calls[0];
        const url = new URL(String(target));
        expect(url.searchParams.get('q')).toBe('市民中心 & 站 #1');
        expect(url.searchParams.getAll('limit')).toEqual(['8']);
        expect(url.searchParams.get('lang')).toBe('zh');
        expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal) });
        expect(local).not.toHaveBeenCalled();
    });

    it('支持站内服务，区分真实空结果、空响应、服务不可用及格式错误', async () => {
        vi.stubGlobal('location', { href: 'https://forge.example.test/app/map' });
        const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(geojson([]))
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
            .mockResolvedValueOnce(Response.json({ features: [] }))
            .mockResolvedValueOnce(new Response('{'))
            .mockRejectedValueOnce(new TypeError('offline'));
        vi.stubGlobal('fetch', fetcher);
        const places = createPlaceSearch(vi.fn<PlaceLookup>(), '/places');
        expect(await places.search('error')).toEqual({ query: 'error', candidates: [], failed: false });
        expect(await places.search('empty')).toEqual({ query: 'empty', candidates: [], failed: false });
        expect(String(fetcher.mock.calls[0][0])).toBe('https://forge.example.test/places?q=error&limit=8');
        for (let i = 0; i < 4; i++) {
            expect(await places.search('北京')).toEqual({ query: '北京', candidates: [], failed: true });
        }
    });

    it('禁止非 HTTP 地址与带凭据的地址，错误配置不向其他服务回退', async () => {
        const fetcher = vi.fn();
        vi.stubGlobal('fetch', fetcher);
        const local = vi.fn<PlaceLookup>();
        for (const url of ['file:///places', 'https://username:password@example.test']) {
            expect((await createPlaceSearch(local, url).search('北京'))?.failed).toBe(true);
        }
        expect(fetcher).not.toHaveBeenCalled();
        expect(local).not.toHaveBeenCalled();
    });

    it('旧请求即使无视取消信号，迟到的成功和失败都不能发布', async () => {
        const old = deferred<Response>(), slow = deferred<Response>();
        const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(old.promise).mockReturnValueOnce(slow.promise)
            .mockResolvedValueOnce(geojson([point(3)]));
        vi.stubGlobal('fetch', fetcher);
        const places = createPlaceSearch(vi.fn<PlaceLookup>(), service);
        const first = places.search('北京'), second = places.search('南京'), last = places.search('西安');
        expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
        expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true);
        expect((await last)?.candidates[0].name).toBe('地点 3');
        old.resolve(geojson([point(0)]));
        slow.reject(new TypeError('stale'));
        expect(await first).toBeUndefined();
        expect(await second).toBeUndefined();
    });

    it('关闭或卸载时取消离线查询，当前索引加载错误可以重试', async () => {
        const pending = deferred<SearchCandidate[]>();
        const local = vi.fn<PlaceLookup>().mockReturnValueOnce(pending.promise)
            .mockRejectedValueOnce(new TypeError('index missing')).mockResolvedValueOnce([candidate]);
        const places = createPlaceSearch(local);
        const first = places.search('北京');
        places.cancel();
        expect(local.mock.calls[0][2].aborted).toBe(true);
        pending.resolve([candidate]);
        expect(await first).toBeUndefined();
        expect((await places.search('北京'))?.failed).toBe(true);
        expect((await places.search('北京'))?.candidates).toEqual([candidate]);
    });
});
