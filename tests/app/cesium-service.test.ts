import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createCesiumImagery } from '../../server/cesium-imagery.ts';
import { aerialTemplate, isCesiumSource } from '../../src/cesium-source.ts';

const token = 'test-only-ion';
const key = 'test-only-private';
const path = '/maps/api/cesium/imagery';

/**
 * 给每个用例单独的模拟端点，方便在第一次请求结束前控制并发与坏数据。
 * @returns 可变上游响应和调用记录。
 * @example const { handler } = service()
 */
function service() {
    const endpoint = {
        externalType: 'BING', type: 'IMAGERY',
        options: { url: 'https://dev.virtualearth.net', key, mapStyle: 'Aerial' },
        attributions: [{ html: '<a href="https://cesium.com/pricing/">Upgrade for commercial use.</a>' }],
    };
    const image = {
        imageWidth: 256, imageHeight: 256, zoomMin: 1, zoomMax: 21,
        imageUrl: 'https://ecn.{subdomain}.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=18432',
        imageUrlSubdomains: ['t1', 't2'], imageryProviders: [{ attribution: '© Microsoft' }],
    };
    const read = vi.fn(async (url: URL, _signal: AbortSignal, _auth?: string): Promise<unknown> =>
        url.host === 'api.cesium.com' ? endpoint : { resourceSets: [{ resources: [image] }] });
    const handler = createCesiumImagery({ token, base: '/maps/' }, read);
    return { endpoint, image, read, handler };
}

/**
 * 模拟 Connect 可观察的 HTTP 行为，不绑定本机端口。
 * @param handler 待验证的中间件。
 * @param overrides 模拟来访请求字段。
 * @returns 状态、响应正文、头和下游调用记录。
 * @example await request(handler)
 */
async function request(handler: ReturnType<typeof createCesiumImagery>, overrides: Partial<IncomingMessage> = {}) {
    const req = { url: path, method: 'GET', headers: {}, ...overrides } as IncomingMessage;
    const next = vi.fn();
    const res = { statusCode: 200, setHeader: vi.fn(), end: vi.fn() };
    await handler(req, res as unknown as ServerResponse, next);
    return { status: res.statusCode, body: res.end.mock.calls[0]?.[0], next, headers: res.setHeader.mock.calls };
}

describe('Cesium ion aerial metadata', () => {
    it('shares one asset lookup, separates credentials and only exports public tile data', async () => {
        const { handler, read } = service();
        const [a, b] = await Promise.all([request(handler), request(handler, { url: path + '?asset=8' })]);
        expect(a.status).toBe(200);
        expect(b.body).toBe(a.body);
        expect((await request(handler)).body).toBe(a.body);
        expect(read).toHaveBeenCalledTimes(2);
        const [ion, bing] = read.mock.calls;
        expect(ion[0].href).toBe('https://api.cesium.com/v1/assets/2/endpoint');
        expect(ion[2]).toBe('Bearer ' + token);
        expect(bing[0].origin).toBe('https://dev.virtualearth.net');
        expect(bing[0].searchParams.get('key')).toBe(key);
        expect(bing[2]).toBeUndefined();
        expect(bing[1]).toBe(ion[1]);
        expect(a.headers).toContainEqual(['Cache-Control', 'no-store']);
        expect(a.body).not.toContain(key);
        expect(a.body).not.toContain(token);
        const result = JSON.parse(a.body);
        expect(isCesiumSource(result)).toBe(true);
        expect(result).toEqual({ generation: '18432', subdomain: 't1', providers: ['© Microsoft'],
            maximumLevel: 21, upgrade: true });
        expect(aerialTemplate(result)).toBe('https://ecn.t1.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=18432&n=z');
    });

    it('rejects cross-origin reads, writes and missing tokens before going upstream', async () => {
        const { handler, read } = service();
        expect((await request(handler, { method: 'POST' })).status).toBe(405);
        expect((await request(handler, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
        expect((await request(handler, { headers: { host: 'app', origin: 'https://untrusted' } })).status).toBe(403);
        expect((await request(createCesiumImagery({ base: '/maps' }, read))).status).toBe(503);
        expect((await request(handler, { url: path + '/unknown' })).next).toHaveBeenCalledOnce();
        expect(read).not.toHaveBeenCalled();
    });

    it('rejects substituted endpoints and redacts upstream errors without poisoning retries', async () => {
        const { handler, read, endpoint } = service();
        endpoint.options.url = 'https://dev.virtualearth.net.attacker.invalid';
        expect((await request(handler)).status).toBe(502);
        expect(read).toHaveBeenCalledTimes(1);
        endpoint.options.url = 'https://dev.virtualearth.net/';
        read.mockRejectedValueOnce(new TypeError(token + key));
        expect((await request(handler)).body).toBe('{"available":false}');
        expect((await request(handler)).status).toBe(200);
    });

    it.each([
        { imageWidth: 512 }, { zoomMin: 0 }, { zoomMax: 25 },
        { imageUrlSubdomains: ['t0.invalid'] },
        { imageUrl: 'https://ecn.{subdomain}.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&key=' + key },
        { imageryProviders: [{ attribution: key }] }, { imageryProviders: [{ attribution: token }] },
        { imageryProviders: [{ attribution: '<script>unexpected</script>' }] },
    ])('fails closed on incompatible or unsafe metadata %j', async override => {
        const { handler, image } = service();
        Object.assign(image, override);
        expect(await request(handler)).toMatchObject({ status: 502, body: '{"available":false}' });
    });
});
