import type { Globe3D } from './packages/preset-3d/src/index.ts';
import type { Map2D } from './packages/preset-2d/src/index.ts';
import type { MapFull } from './packages/preset-full/src/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from './packages/core/src/infra/errors.ts';
import { clampLatitude, groundResolution } from './packages/core/src/geo/index.ts';

/** 与工具栏设计一致，定位点五秒后移除。 */
const MARKER_MS = 5_000;
/** 定位飞行时间，毫秒。 */
const FLIGHT_MS = 1_200;
/** 没有服务缩放提示时采用城市视距。 */
const CITY_ZOOM = 11;
/** 两个平面预设共享的最大 zoom。 */
const MAX_ZOOM = 22;
/** 与实体点一致的标记半径，单位为 CSS 像素。 */
const RADIUS = 8;
/** 白色边线宽度，单位为 CSS 像素。 */
const OUTLINE = 2;

/** 仅依赖各预设的公共方法。 */
type LocationEngine =
    | Pick<Map2D, 'addLayer' | 'removeLayer' | 'getLayer' | 'getSource' | 'flyTo' | 'scene'>
    | Pick<MapFull, 'addLayer' | 'removeLayer' | 'getLayer' | 'getSource' | 'flyTo' | 'scene' | 'currentMode'>
    | Pick<Globe3D, 'addEntity' | 'removeEntity' | 'flyTo' | 'camera'>;

/** 一份定位会话仅绑定一个已就绪的地图实例。 */
export interface SearchNavigation {
    /** 以经度、纬度和可选 zoom 定位，替换上次的临时标记。 */
    readonly locate: (center: [number, number], zoom?: number) => void;
    /** 清理定时器、当前标记及所有权。 */
    readonly dispose: () => void;
}

/**
 * 为已就绪地图绑定地名和坐标定位，生命周期随地图切换结束。
 * @param map 所属地图
 * @param height 当前视口高度，CSS 像素
 * @returns 定位入口和资源释放方法
 * @example const navigation = createSearchNavigation(map, () => container.clientHeight)
 * @stability internal
 */
export function createSearchNavigation(map: LocationEngine, height: () => number): SearchNavigation {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let release: (() => void) | undefined;
    let serial = 0;

    /**
     * 清除旧标记，避免前一次操作的定时器删除新的结果。
     * @returns 无返回值
     * @example clearMarker()
     */
    function clearMarker(): void {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        const remove = release;
        release = undefined;
        remove?.();
    }

    /**
     * 定位前验证目标，不把超出 Mercator 范围的点静默投影到错误纬度。
     * @param center WGS84 经纬度，度
     * @param zoom 建议的地图缩放级别
     * @returns 无返回值
     * @example locate([116.4, 39.9], 15)
     */
    function locate(center: [number, number], zoom = CITY_ZOOM): void {
        if (disposed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, '地图已切换，请重新搜索');
        const [lon, lat] = center;
        if (![lon, lat, zoom].every(Number.isFinite) || Math.abs(lon) > 180 || Math.abs(lat) > 90
            || zoom < 0 || zoom > MAX_ZOOM) {
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, '地点坐标或缩放级别超出范围');
        }
        const isGlobe = 'addEntity' in map || ('currentMode' in map && map.currentMode === '3d');
        if (!isGlobe && clampLatitude(lat) !== lat) {
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, '该纬度超出平面地图范围，请切换到地球模式');
        }
        clearMarker();
        try {
            if ('addEntity' in map) {
                // 地球上的 zoom 需结合当前垂直视场与实际视口高度转换为俯视相机高度。
                const camera = map.camera;
                const focal = height() / (2 * Math.tan(camera.state.fov / 2));
                if (!Number.isFinite(focal) || focal <= 0) {
                    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, '地图视口不可用，请展开后重试');
                }
                const range = focal * groundResolution(clampLatitude(lat), zoom);
                const altitude = Math.min(camera.maximumZoomDistance, Math.max(camera.effectiveMinAltitude, range));
                const entity = map.addEntity({ position: [lon, lat, 0], point: {
                    pixelSize: RADIUS * 2, color: '#1479ff', outlineColor: '#fff', outlineWidth: OUTLINE,
                } });
                release = () => map.removeEntity(entity);
                map.flyTo({ center: [lon, lat], pitch: -90, altitude, duration: FLIGHT_MS });
            } else {
                // 临时图层有独立的内联数据源，不占用用户既有图层或同名源。
                let id: string;
                do { id = 'search-location-' + (++serial); } while (map.getLayer(id) || map.getSource(id));
                map.addLayer({ id, type: 'circle', source: { type: 'geojson', data: {
                    type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lon, lat] },
                } }, paint: { 'circle-radius': RADIUS, 'circle-color': '#1479ff',
                    'circle-stroke-width': OUTLINE, 'circle-stroke-color': '#fff' } });
                const marker = map.scene.layers.get(id);
                release = () => {
                    if (marker && map.scene.layers.get(id) === marker) map.removeLayer(id);
                };
                map.flyTo({ center: [lon, lat], zoom, duration: FLIGHT_MS });
            }
            timer = setTimeout(clearMarker, MARKER_MS);
        } catch (cause) {
            clearMarker();
            throw cause;
        }
    }

    return {
        locate,
        /** @inheritdoc */
        dispose(): void {
            disposed = true;
            clearMarker();
        },
    };
}
