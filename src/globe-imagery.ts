import type { Globe3D, GlobeImageryTileEvent } from './packages/preset-3d/src/index.ts';
import { aerialTemplate, CESIUM_PATH, isCesiumSource } from './cesium-source.ts';
import type { Map2D } from './packages/preset-2d/src/map-2d.ts';

/** 未配置 ion 时使用的 256 像素 XYZ 底图，也用于平面影像故障恢复。 */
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
    /** 使用世界航空影像时展示 ion、Bing 图标和各供应商的署名。 */
    readonly ion?: {
        /** 当前账号是否需显示商业升级提示。 */
        readonly upgrade: boolean;
        /** 服务端返回的所有数据供应商署名。 */
        readonly providers: readonly string[];
    };
}

/** 同一次启动的底图选择，未配置时继续使用既有底图。 */
export interface HomeImagery {
    /** 已通过校验的 ion 影像源。 */
    readonly aerial?: OnlineSource;
    /** 服务故障或离线时的提示。 */
    readonly notice?: string;
}

/** 通过白名单校验的线上图源，适用于三种视图。 */
export interface OnlineSource {
    /** 公开瓦片模板。 */
    readonly url: string;
    /** 原生瓦片的最高层级。 */
    readonly maximumLevel: number;
    /** 选用该模板时显示的底图署名。 */
    readonly credit: BasemapCredit;
}

/** 服务端总期限为 12 秒，额外留 3 秒用于同源请求的网络往返。 */
const METADATA_TIMEOUT_MS = 15_000;

/**
 * 在地图首次请求之前选择影像。切走视图时释放请求，禁止迟到的响应启动旧地图。
 * @param globe 当前视图是否为三维地球。
 * @param env 应用公开环境。显式设置三维模板或 off 时优先保留部署选择。
 * @param signal 当前地图的生命周期。
 * @returns 影像选择，取消时保留取消异常。
 * @example await selectHomeImagery(true, import.meta.env, controller.signal)
 * @stability internal
 */
export async function selectHomeImagery(
    globe: boolean, env: ImageryEnvironment, signal: AbortSignal,
): Promise<HomeImagery> {
    signal.throwIfAborted();
    if (globe && env.VITE_GLOBE_IMAGERY_URL !== undefined) return {};
    if (navigator.onLine === false) return { notice: '当前离线' };
    const unavailable = { notice: 'Cesium ion 影像暂不可用' };
    try {
        const response = await fetch((env.BASE_URL ?? '/') + CESIUM_PATH, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(METADATA_TIMEOUT_MS)]),
            mode: 'same-origin', redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' },
        });
        signal.throwIfAborted();
        // 没有配置服务器令牌的开发环境仍保留原来的公开图源。
        if (response.status === 503) return {};
        if (!response.ok) return unavailable;
        const data: unknown = await response.json();
        signal.throwIfAborted();
        if (!isCesiumSource(data)) return unavailable;
        return { aerial: {
            url: aerialTemplate(data), maximumLevel: data.maximumLevel,
            credit: {
                attribution: 'Bing Maps Aerial', href: 'https://cesium.com/platform/cesium-ion/content/bing-maps-imagery/',
                ion: { providers: data.providers, upgrade: data.upgrade },
            },
        } };
    } catch {
        signal.throwIfAborted();
        return unavailable;
    }
}

/**
 * 平面两种模式在 ready 前注册相同的底图，保留地形和上层业务的初始化顺序。
 * @param map 正射或透视平面地图。
 * @param imagery 已为本轮解析的影像。
 * @param beforeId 热切换时插入旧底图之前，避免覆盖已有标记。
 * @returns 当前底图的署名。
 * @example addPlanarBasemap(map, imagery)
 * @stability internal
 */
export function addPlanarBasemap(map: Map2D, imagery: HomeImagery, beforeId?: string): BasemapCredit {
    const source = imagery.aerial ?? { ...OSM_BASEMAP, credit: OSM_BASEMAP };
    const name = imagery.aerial ? 'ion' : 'osm';
    const id = name + '-raster';
    map.addSource(id, {
        type: 'raster', tiles: [source.url], tileSize: 256,
        maxzoom: source.maximumLevel, attribution: source.credit.attribution,
    });
    try {
        map.addLayer({
            id: name + '-tiles', type: 'raster', source: id, beforeId,
            paint: { 'raster-opacity': 1, 'raster-fade-duration': 300 },
        });
    } catch (error) {
        map.removeSource(id);
        throw error;
    }
    return source.credit;
}

/** 允许连续无图的期限，避免移动过程及暂时缺图时误切图源。 */
const AERIAL_LOAD_TIMEOUT_MS = 30_000;

/**
 * 计量连续无覆盖的时间。恢复后取消当前计时，下一次跨区域移动仍可重新开始。
 * @param empty 当前视图没有可绘制影像且需要监测。
 * @param timeout 超时后的回退操作。
 * @returns 每帧或切换图层时调用的检查函数。
 * @example const check = coverageMonitor(isEmpty, fallback)
 */
function coverageMonitor(empty: () => boolean, timeout: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return (): void => {
        if (!empty()) {
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
        } else if (timer === undefined) {
            timer = setTimeout(() => {
                timer = undefined;
                if (empty()) timeout();
            }, AERIAL_LOAD_TIMEOUT_MS);
        }
    };
}

/**
 * 以当前视口可绘制栅格为准判断空图。超时后只切换栅格源，不改地形、相机或搜索标记。
 * @param map 已启动的平面地图。
 * @param fallback 切换成功时发布新署名和重试入口。
 * @param fail 切换图层时的引擎异常。
 * @returns 切换模式时解绑监听并取消计时。
 * @example const stop = watchAerialTiles(map, publish, fail)
 * @stability internal
 */
export function watchAerialTiles(
    map: Map2D, fallback: (credit: BasemapCredit) => void, fail: (error: unknown) => void,
): () => void {
    let stopped = false;
    const layer = map.scene.layers.get('ion-tiles');
    const stop = (): void => {
        if (stopped) return;
        stopped = true;
        check();
        map.off('render', check);
    };
    const empty = (): boolean => !stopped && !(layer && 'hasVisibleImagery' in layer && layer.hasVisibleImagery);
    const check = coverageMonitor(empty, () => {
        stop();
        try {
            const credit = addPlanarBasemap(map, {}, 'ion-tiles');
            map.removeLayer('ion-tiles');
            map.removeSource('ion-raster');
            map.triggerRepaint();
            fallback(credit);
        } catch (error) {
            fail(error);
        }
    });
    map.on('render', check);
    check();
    return stop;
}

/** 公开的构建期配置，不应填写私有令牌。 */
export interface ImageryEnvironment {
    /** 显式指定的三维 WebMercator XYZ 模板，空串或 off 强制本地。 */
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
 * @stability internal
 */
export function readOnlineSource(url: string, env: ImageryEnvironment): OnlineSource | null {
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
 * @param imagery 当前地图启动时的影像解析结果。
 * @returns 在移除引擎之前调用的幂等解绑函数。纹理与在途请求由引擎销毁流程释放。
 * @example const disconnect = connectGlobeImagery(globe, setCredit, import.meta.env);
 * @stability internal
 */
export function connectGlobeImagery(
    globe: Globe3D, publish: (credit: BasemapCredit) => void, env: ImageryEnvironment,
    imagery: HomeImagery = {},
): () => void {
    globe.addImageryLayer({
        id: 'home-natural-earth', url: `${env.BASE_URL ?? '/'}NaturalEarthII/{z}/{x}/{y}.jpg`,
        scheme: 'geographic', type: 'xyz', tmsFlipY: true, maximumLevel: 2,
    });
    const local = { attribution: 'Natural Earth II', href: 'https://www.naturalearthdata.com/' };
    const url = env.VITE_GLOBE_IMAGERY_URL?.trim() ?? OSM_BASEMAP.url;
    const disabled = !url || url.toLowerCase() === 'off';
    const source = disabled || imagery.notice ? null : imagery.aerial ?? readOnlineSource(url, env);

    let disposed = false;
    let active: string | null = null;
    let generation = -1;
    let failures = 0;
    const check = coverageMonitor(
        () => !disposed && active !== null && !!imagery.aerial && !globe.hasVisibleImagery,
        () => fallback(navigator.onLine === false),
    );

    // 每次重连由引擎分配独立图层 ID，上一轮的成功或错误都不能修改当前计数。
    const enable = (): void => {
        if (disposed || !source || active !== null || navigator.onLine === false) return;
        active = globe.addImageryLayer({
            url: source.url, scheme: 'webmercator', type: 'xyz', maximumLevel: source.maximumLevel,
        });
        failures = 0;
        generation = -1;
        check();
        publish(source.credit);
    };

    const fallback = (offline: boolean): void => {
        if (disposed) return;
        const previous = active;
        active = null;
        check();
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
        check();
        if (!source) return;
        window.removeEventListener('online', enable);
        window.removeEventListener('offline', offline);
        if (imagery.aerial) globe.off('render', check);
        else {
            globe.off('imageryTile:loaded', loaded);
            globe.off('imageryTile:error', failed);
        }
    };

    // 注册中任一步失败都不能把浏览器监听器留给下一轮地图。无效或禁用配置不会发出在线请求。
    try {
        if (source) {
            // 相机移走后才返回的旧瓦片不代表当前视口。航空影像仅按实际覆盖决定是否切换。
            if (imagery.aerial) globe.on('render', check);
            else {
                globe.on('imageryTile:loaded', loaded);
                globe.on('imageryTile:error', failed);
            }
            window.addEventListener('online', enable);
            window.addEventListener('offline', offline);
            if (navigator.onLine === false) offline();
            else enable();
        } else {
            publish({ ...local, notice: imagery.notice ?? (disabled ? '本地底图' : '在线底图配置无效') });
        }
        return disconnect;
    } catch (cause) {
        disconnect();
        throw cause;
    }
}
