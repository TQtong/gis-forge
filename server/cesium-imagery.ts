import { Agent, get } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CESIUM_PATH, isCesiumSource, type CesiumSource } from '../src/cesium-source.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../src/packages/core/src/infra/errors.ts';

/** Cesium ion 全球航空影像，固定资产防止把本站变成任意资产的代理。 */
const AERIAL = 'https://api.cesium.com/v1/assets/2/endpoint';
/** 覆盖两次握手的总期限。 */
const LOOKUP_TIMEOUT_MS = 12_000;
/** 只在单个服务实例中短暂复用公开参数，用户切换模式无需重复获取密钥。 */
const CACHE_MS = 10 * 60_000;
/** 接口只读小型 JSON，不允许意外响应无界占用内存。 */
const MAX_JSON_BYTES = 1024 * 1024;

/** 服务侧配置，绝不通过 Vite define 注入。 */
interface ServiceOptions {
    /** 只需对资产 2 有读取权限的 ion 令牌。 */
    readonly token?: string;
    /** 可选的出站 HTTPS 代理，仅作用于元数据请求。 */
    readonly proxy?: string;
    /** Vite 或部署环境的应用根路径。 */
    readonly base?: string;
}

/** 上游响应只有白名单字段可以进入浏览器。 */
type JsonReader = (url: URL, signal: AbortSignal, authorization?: string) => Promise<unknown>;

/**
 * 上游错误可能含有请求 URL、令牌或密钥，因此只保留固定原因类别。
 * @param stage 出错的处理步骤。
 * @returns 可安全记录的业务错误。
 * @example throw failure('endpoint')
 */
function failure(stage: string): GeoForgeError {
    return new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED, 'Cesium ion 影像服务不可用', { stage });
}

/**
 * 只读取固定 HTTPS 站点的 JSON，不跟随重定向。代理连接保留原站 TLS 校验。
 * @param proxy 可选的 HTTPS 出站代理。
 * @returns 受大小和调用方时间限制的读取器。
 * @example const read = createReader(options.proxy)
 */
function createReader(proxy?: string): JsonReader {
    const options = { keepAlive: false, ...(proxy && { proxyEnv: { HTTPS_PROXY: proxy } }) };
    const agent = new Agent(options);
    return (url, signal, authorization) => new Promise<unknown>((resolve, reject) => {
        const headers = authorization ? { Authorization: authorization } : {};
        const request = get(url, { agent, signal, headers }, response => {
            response.on('error', () => reject(failure('read')));
            if (response.statusCode !== 200) {
                response.destroy();
                reject(failure('status'));
                return;
            }

            // 先按字节累计再解码，避免跨数据块的署名字符被截断。
            const chunks: Buffer[] = [];
            let bytes = 0;
            response.on('data', (chunk: Buffer) => {
                bytes += chunk.length;
                if (bytes > MAX_JSON_BYTES) {
                    response.destroy();
                    reject(failure('size'));
                    return;
                }
                chunks.push(chunk);
            });
            response.on('end', () => {
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                } catch {
                    reject(failure('parse'));
                }
            });
        });
        request.on('error', () => reject(failure('network')));
    });
}

/**
 * 校验未知的嵌套 JSON，拒绝缺失对象和数组。
 * @param value 上游字段。
 * @returns 可按字段名继续校验的记录。
 * @example const options = record(endpoint.options)
 */
function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('format');
    return value as Record<string, unknown>;
}

/**
 * 仅接受 ion 返回的 Bing Aerial。凭据只发往各自的官方服务，模板和署名逐项提取。
 * @param token 服务端环境变量。
 * @param read HTTPS 读取器。
 * @returns 浏览器可直接使用的瓦片版本、子域、等级和署名。
 * @example const source = await resolveAerial(token, read)
 */
async function resolveAerial(token: string, read: JsonReader): Promise<CesiumSource> {
    const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    const endpoint = record(await read(new URL(AERIAL), signal, `Bearer ${token}`));
    const options = record(endpoint.options);
    if (endpoint.type !== 'IMAGERY' || endpoint.externalType !== 'BING' || options.mapStyle !== 'Aerial'
        || typeof options.key !== 'string' || !options.key.trim()
        || !['https://dev.virtualearth.net', 'https://dev.virtualearth.net/'].includes(String(options.url))
        || !Array.isArray(endpoint.attributions)) throw failure('endpoint');

    // 解析已知的 ion 署名类型，不向应用传递任意 HTML。
    const credits = endpoint.attributions.map((item: unknown) => record(item).html);
    const upgrade = credits.some(html => typeof html === 'string' && html.includes('https://cesium.com/pricing/'));
    const key = options.key;
    const url = new URL('https://dev.virtualearth.net/REST/v1/Imagery/Metadata/Aerial');
    url.search = new URLSearchParams({
        incl: 'ImageryProviders', uriScheme: 'https', c: 'zh-CN', key,
    }).toString();
    const data = record(await read(url, signal));
    if (!Array.isArray(data.resourceSets)) throw failure('metadata');
    const resources = record(data.resourceSets[0]).resources;
    if (!Array.isArray(resources)) throw failure('resources');

    // 全球 Web Mercator 的首级是 2×2。严格检查模板，禁止上游额外参数携带 key。
    const image = record(resources[0]);
    const match = typeof image.imageUrl === 'string'
        && /^https:\/\/ecn\.\{subdomain\}\.tiles\.virtualearth\.net\/tiles\/a\{quadkey\}\.jpeg\?g=(\d+)$/.exec(image.imageUrl);
    if (!match || image.imageWidth !== 256 || image.imageHeight !== 256 || image.zoomMin !== 1
        || !Array.isArray(image.imageUrlSubdomains) || !Array.isArray(image.imageryProviders)) throw failure('template');

    const result = {
        generation: match[1], subdomain: image.imageUrlSubdomains[0], maximumLevel: image.zoomMax,
        providers: image.imageryProviders.map((item: unknown) => record(item).attribution), upgrade,
    };
    if (!isCesiumSource(result) || result.providers.some(label => label.includes(token) || label.includes(key))) {
        throw failure('credits');
    }
    return result;
}

/**
 * 创建同源元数据接口。并发请求共享一次查询，失败后允许立即重试，未配置时明确返回 503。
 * @param options 服务侧配置。
 * @param read 可注入的上游读取器，测试时不使用真实凭据。
 * @returns 可用于开发、预览及生产 Node HTTP 服务的中间件。
 * @example server.middlewares.use(createCesiumImagery({ token: process.env.CESIUM_ION_TOKEN }))
 * @stability internal
 */
export function createCesiumImagery(options: ServiceOptions, read: JsonReader = createReader(options.proxy)) {
    const token = options.token?.trim();
    const path = (options.base ?? '/').replace(/\/?$/, '/') + CESIUM_PATH;
    let pending: Promise<CesiumSource> | undefined;
    let cached: CesiumSource | undefined;
    let expires = 0;

    return async (req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> => {
        if (req.url?.split('?')[0] !== path) return next();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        const site = req.headers['sec-fetch-site'];
        const origin = req.headers.origin;
        const foreign = (site && site !== 'same-origin' && site !== 'none')
            || (origin && (!URL.canParse(origin) || new URL(origin).host !== req.headers.host));
        if (req.method !== 'GET' || !token || foreign) {
            res.statusCode = req.method !== 'GET' ? 405 : !token ? 503 : 403;
            res.end('{"available":false}');
            return;
        }

        try {
            // 同一轮共享一个超时信号。任一页面取消都不能使其他页面的请求失败。
            if (!cached || Date.now() >= expires) {
                pending ??= resolveAerial(token, read).then(source => {
                    cached = source;
                    expires = Date.now() + CACHE_MS;
                    return source;
                }).finally(() => { pending = undefined; });
                await pending;
            }
            if (!res.destroyed) res.end(JSON.stringify(cached));
        } catch {
            if (res.destroyed) return;
            res.statusCode = 502;
            res.end('{"available":false}');
        }
    };
}
