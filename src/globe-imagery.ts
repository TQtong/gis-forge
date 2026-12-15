import type { Globe3D, GlobeImageryTileEvent } from './packages/preset-3d/src/index.ts';

/** 各模式共用 256 像素 XYZ 在线底图及其原生上限。 */
export const OSM_BASEMAP = {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maximumLevel: 19,
    attribution: '© OpenStreetMap contributors',
    href: 'https://www.openstreetmap.org/copyright',
} as const;

/** 连续三次尝试失败后停止使用在线源，等待网络恢复或用户主动重试。 */
const FAILURE_LIMIT = 3;

/** 由地图区域控件呈现的当前底图署名及回退操作。 */
export interface BasemapCredit {
    /** 来源署名，始终以普通文本显示。 */
    readonly attribution: string;
    /** 内置来源的版权说明网址。 */
    readonly href?: string;
    /** 正在使用本地底图的原因。 */
    readonly notice?: string;
    /** 在线请求失败后允许手动重新接入。 */
    readonly retry?: () => void;
}

/** 公开的构建期配置，不应填写私有令牌。 */
interface ImageryEnvironment {
    /** 在线 WebMercator XYZ 模板，未设置时使用平面模式同源底图，空串或 off 强制本地。 */
    readonly VITE_GLOBE_IMAGERY_URL?: string;
    /** 自有模板的最高原生层级，整数 0～24，默认 19。 */
    readonly VITE_GLOBE_IMAGERY_MAX_ZOOM?: string;
    /** 自有图源的展示名称及授权署名，缺省展示主机名。 */
    readonly VITE_GLOBE_IMAGERY_ATTRIBUTION?: string;
    /** Vite 发布路径，以斜线结尾。 */
    readonly BASE_URL?: string;
}

/**
 * 验证 URL、坐标占位符和原生层级，避免把错误配置反复发往瓦片服务器。
 * @param url 未展开的影像地址。
 * @param env 部署时设置的公开变量。
 * @returns 可用的在线影像源和署名，配置无效时返回 null。
 * @example readOnlineSource(OSM_BASEMAP.url, {})
 */
function readOnlineSource(url: string, env: ImageryEnvironment): {
    /** 已验证的公开 XYZ 模板。 */
    url: string;
    /** 最高原生层级，0～24。 */
    maximumLevel: number;
    /** 选用该模板时显示的底图署名。 */
    credit: BasemapCredit;
} | null {
    // tileUrl 每个坐标只替换一次。子域模板需要额外配置，主页暂不传入子域名。
    const rest = url.replace('{z}', '').replace('{x}', '').replace(/\{-?y\}/, '');
    if (!url.includes('{z}') || !url.includes('{x}') || !/\{-?y\}/.test(url) || /[{}#]/.test(rest)) return null;
    const level = env.VITE_GLOBE_IMAGERY_MAX_ZOOM?.trim() || String(OSM_BASEMAP.maximumLevel);
    if (!/^\d+$/.test(level) || Number(level) > 24) return null;

    // 仅将可公开的来源名传给 UI。相对地址沿用应用部署的协议和主机。
    if (!URL.canParse(url, window.location.href)) return null;
    const parsed = new URL(url, window.location.href);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    const osm = parsed.hostname === 'tile.openstreetmap.org';
    return {
        url,
        maximumLevel: osm ? Math.min(OSM_BASEMAP.maximumLevel, Number(level)) : Number(level),
        credit: osm ? { attribution: OSM_BASEMAP.attribution, href: OSM_BASEMAP.href }
            : { attribution: env.VITE_GLOBE_IMAGERY_ATTRIBUTION?.trim() || parsed.host },
    };
}

/**
 * 先注册本地底图，再按网络状态启用在线层。切换仅更新影像栈，保留相机与效果面板绑定。
 * @param globe 已完成初始化并由本轮页面持有的三维引擎。
 * @param publish 将活动图源和可用操作交给页面。
 * @param env 可注入的 Vite 构建配置。
 * @returns 在移除引擎之前调用的幂等解绑函数。纹理与在途请求由引擎销毁流程释放。
 * @example const disconnect = connectGlobeImagery(globe, setCredit, import.meta.env);
 * @stability internal
 */
export function connectGlobeImagery(
    globe: Globe3D, publish: (credit: BasemapCredit) => void, env: ImageryEnvironment,
): () => void {
    globe.addImageryLayer({
        id: 'home-natural-earth', url: `${env.BASE_URL ?? '/'}NaturalEarthII/{z}/{x}/{y}.jpg`,
        scheme: 'geographic', type: 'xyz', tmsFlipY: true, maximumLevel: 2,
    });
    const local = { attribution: 'Natural Earth II', href: 'https://www.naturalearthdata.com/' };
    const url = env.VITE_GLOBE_IMAGERY_URL?.trim() ?? OSM_BASEMAP.url;
    const disabled = !url || url.toLowerCase() === 'off';
    const source = disabled ? null : readOnlineSource(url, env);

    let disposed = false;
    let active: string | null = null;
    let generation = -1;
    let failures = 0;

    // 每次重连由引擎分配独立图层 ID，上一轮的成功或错误都不能修改当前计数。
    const enable = (): void => {
        if (disposed || !source || active !== null || navigator.onLine === false) return;
        active = globe.addImageryLayer({
            url: source.url, scheme: 'webmercator', type: 'xyz', maximumLevel: source.maximumLevel,
        });
        failures = 0;
        generation = -1;
        publish(source.credit);
    };

    const fallback = (offline: boolean): void => {
        if (disposed) return;
        const previous = active;
        active = null;
        if (previous !== null) globe.removeImageryLayer(previous);
        publish(offline ? { ...local, notice: '当前离线' } : { ...local, notice: '在线底图不可用', retry: enable });
    };
    const offline = (): void => fallback(true);

    // 设备恢复也会更新请求代次。同一图层的失败计数只在当前代次内累计。
    const accept = (event: GlobeImageryTileEvent): boolean => {
        if (disposed || active === null || event.layerId !== active || event.generation < generation) return false;
        if (event.generation > generation) {
            generation = event.generation;
            failures = 0;
        }
        return true;
    };
    const loaded = (event: GlobeImageryTileEvent): void => {
        if (accept(event)) failures = 0;
    };
    const failed = (event: GlobeImageryTileEvent): void => {
        if (accept(event) && ++failures >= FAILURE_LIMIT) fallback(navigator.onLine === false);
    };

    const disconnect = (): void => {
        if (disposed) return;
        disposed = true;
        if (!source) return;
        window.removeEventListener('online', enable);
        window.removeEventListener('offline', offline);
        globe.off('imageryTile:loaded', loaded);
        globe.off('imageryTile:error', failed);
    };

    // 注册中任一步失败都不能把浏览器监听器留给下一轮地图。无效或禁用配置不会发出在线请求。
    try {
        if (source) {
            globe.on('imageryTile:loaded', loaded);
            globe.on('imageryTile:error', failed);
            window.addEventListener('online', enable);
            window.addEventListener('offline', offline);
            if (navigator.onLine === false) offline();
            else enable();
        } else {
            publish({ ...local, notice: disabled ? '本地底图' : '在线底图配置无效' });
        }
        return disconnect;
    } catch (cause) {
        disconnect();
        throw cause;
    }
}
