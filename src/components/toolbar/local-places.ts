import { GeoForgeError, GeoForgeErrorCode } from '../../packages/core/src/infra/errors.ts';
import type { SearchCandidate } from './place-search.ts';

/** 预先按地图等级与人口排序，保持离线数据源的坐标精度。 */
type PlaceRow = readonly [
    /** Natural Earth 5.1.2 原始记录序号。 */ id: number,
    /** 本地化名称。 */ name: string,
    /** 行政区及国家或地区。 */ region: string,
    /** WGS84 经度，度。 */ longitude: number,
    /** WGS84 纬度，度。 */ latitude: number,
    /** 经过折叠的多语种别名，以竖线包围和分隔。 */ aliases: string,
];

/** 首次查询成功后共享只读数据，取消和失败不写缓存。 */
let loaded: readonly PlaceRow[] | undefined;
/** 城市中心采用城区视距。 */
const CITY_ZOOM = 11;
/** 下拉列表单页上限。 */
const MAX_RESULTS = 8;

/**
 * 拒绝无效的预处理结果，避免把无效经纬度传入相机。
 * @param value 索引中的一条原始记录
 * @returns 是否可用作地名记录
 * @example values.every(isPlace)
 */
function isPlace(value: unknown): value is PlaceRow {
    if (!Array.isArray(value) || value.length !== 6) return false;
    const [id, name, region, lng, lat, aliases] = value;
    return Number.isSafeInteger(id) && id >= 0 && typeof name === 'string' && name.length > 0
        && typeof region === 'string' && Number.isFinite(lng) && Math.abs(lng) <= 180
        && Number.isFinite(lat) && Math.abs(lat) <= 90 && typeof aliases === 'string'
        && aliases.startsWith('|') && aliases.endsWith('|') && aliases.length > 2;
}

/**
 * 按需读取站点自己的地名文件，URL 中从不携带用户输入。
 * @param signal 搜索取消信号
 * @returns 已校验的记录
 * @example await loadPlaces(controller.signal)
 */
async function loadPlaces(signal: AbortSignal): Promise<readonly PlaceRow[]> {
    if (loaded) return loaded;
    const url = import.meta.env.BASE_URL + 'search/places.json';
    const response = await fetch(url, { signal });
    if (!response.ok) {
        throw new GeoForgeError(GeoForgeErrorCode.SOURCE_NOT_FOUND, '无法读取离线地名索引', { url, status: response.status });
    }
    const rows: unknown = await response.json();
    signal.throwIfAborted();
    if (!Array.isArray(rows) || !rows.length || !rows.every(isPlace)) {
        throw new GeoForgeError(GeoForgeErrorCode.SOURCE_NOT_FOUND, '离线地名索引无效', { url });
    }
    loaded = rows;
    return rows;
}

/**
 * 从 Natural Earth 城镇索引查找地名，精确、前缀和包含匹配依次优先。
 * @param query 用户输入的地名
 * @param limit 最多返回的条数
 * @param signal 上一次查询中止或组件卸载的信号
 * @returns 彼此独立的候选位置
 * @example await searchLocalPlaces('São Paulo', 8, controller.signal)
 * @stability internal
 */
export async function searchLocalPlaces(query: string, limit: number, signal: AbortSignal): Promise<SearchCandidate[]> {
    signal.throwIfAborted();
    // 与构建脚本一致，兼容中文、大小写、空格、重音和全角字符。
    const key = query.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const size = Math.min(MAX_RESULTS, Math.floor(limit));
    if (!key || !Number.isFinite(limit) || size <= 0) return [];
    const rows = await loadPlaces(signal);
    signal.throwIfAborted();
    const keys = key.length > 1 && /[市县區区]$/u.test(key) ? [key, key.slice(0, -1)] : [key];
    const found = new Map<number, SearchCandidate>();
    for (const word of keys) {
        for (const term of ['|' + word + '|', '|' + word, word]) {
            // 行顺序在离线生成时已固定，达到上限即停止，避免为每个输入分配并排序所有记录。
            for (const [id, name, region, lon, lat, aliases] of rows) {
                if (!aliases.includes(term) || found.has(id)) continue;
                found.set(id, { id: 'ne-' + id, name, region, center: [lon, lat], zoom: CITY_ZOOM });
                if (found.size === size) return [...found.values()];
            }
        }
    }
    return [...found.values()];
}
