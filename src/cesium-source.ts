/** 仅包含可公开的 Bing 航空影像参数。客户端和服务端都从白名单重建模板。 */
export interface CesiumSource {
    /** Bing 影像版本号，来自元数据中的 g 参数。 */
    readonly generation: string;
    /** 服务当前公布的瓦片子域，例如 t0。 */
    readonly subdomain: string;
    /** 原生 Web Mercator 最大层级。 */
    readonly maximumLevel: number;
    /** 供应商原文，始终用 React 文本节点呈现。 */
    readonly providers: readonly string[];
    /** 当前 ion 端点是否要求展示商业升级入口。 */
    readonly upgrade: boolean;
}

/** 固定资产接口，相对于部署根路径。 */
export const CESIUM_PATH = 'api/cesium/imagery';

/**
 * 拒绝无效元数据及意外的 URL、密钥字段。客户端不会把响应拼成任意主机的请求。
 * @param data 待核验的 JSON 数据。
 * @returns 是否满足资产 2 的公开参数契约。
 * @example isCesiumSource(await response.json())
 * @stability internal
 */
export function isCesiumSource(data: unknown): data is CesiumSource {
    if (!data || typeof data !== 'object') return false;
    const source = data as Partial<CesiumSource>;
    return Object.keys(source).length === 5
        && typeof source.generation === 'string' && /^\d{1,12}$/.test(source.generation)
        && typeof source.subdomain === 'string' && /^t\d{1,2}$/.test(source.subdomain)
        && typeof source.maximumLevel === 'number' && Number.isInteger(source.maximumLevel)
        && source.maximumLevel >= 1 && source.maximumLevel <= 21
        && typeof source.upgrade === 'boolean'
        && Array.isArray(source.providers) && source.providers.length > 0
        && source.providers.every((label: unknown) => typeof label === 'string'
            && label.trim() && !/[<>\u0000-\u001f]/.test(label));
}

/**
 * 生成无密钥、北向行号的航空影像模板。n=z 让无图区域返回空响应，供引擎取祖先图。
 * @param source 已校验的服务描述。
 * @returns 仅含 quadkey 待替换的 HTTPS 模板。
 * @example aerialTemplate(source)
 * @stability internal
 */
export function aerialTemplate(source: CesiumSource): string {
    return `https://ecn.${source.subdomain}.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=${source.generation}&n=z`;
}
