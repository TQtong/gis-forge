/** 工具栏地名和坐标查询，坐标输入完全在本地处理。 */
import { GeoForgeError, GeoForgeErrorCode } from '../../packages/core/src/infra/errors.ts';

/** 已校验的地点候选，保持工具栏原来的经纬度契约。 */
export interface SearchCandidate {
    /** 当前候选列表内的稳定键。 */
    id: string;
    /** 地点名称。 */
    name: string;
    /** 行政区或国家，服务未提供时为空。 */
    region: string;
    /** 目标中心，经度在前，单位为度。 */
    center: [number, number];
    /** 地名服务建议的缩放级别。 */
    zoom?: number;
}

/** 离线索引与按需启用的自托管服务采用相同的查询签名。 */
export type PlaceLookup = (query: string, limit: number, signal: AbortSignal) => Promise<SearchCandidate[]>;

interface ParsedAxis {
    /** 带符号的十进制度数。 */
    degrees: number;
    /** 显式轴名，未指定方向时留空。 */
    axis: 'lat' | 'lng' | '';
}

/** 只有地点类型可以提交到用户配置的检索服务。 */
export type SearchInput =
    | { /** 空值、地名或不合法的坐标。 */ kind: 'empty' | 'place' | 'invalid' }
    | { /** 合法坐标。 */ kind: 'coordinate'; /** 可直接定位的坐标。 */ candidate: SearchCandidate };

/** 查询结果绑定原始关键词，防止用户继续输入时暂时显示旧数据。 */
export interface PlacePage {
    /** 发起此批查询的关键词。 */
    query: string;
    /** 失败时为空，空结果由 failed 区分。 */
    candidates: SearchCandidate[];
    /** 是否因请求、服务或响应格式错误而失败。 */
    failed: boolean;
}

/** 设计文档 §2.2 限制每次最多 8 个候选。 */
const LIMIT = 8;
/** 坐标跳转延续原有组件的街区级视距。 */
const COORDINATE_ZOOM = 15;
/** 地图允许的最大地名建议缩放。 */
const MAX_ZOOM = 22;
const MAX_LNG = 180;
const MAX_LAT = 90;
const SIXTY = 60;
/** 单轴允许有方向前缀或后缀，也允许省略秒、分秒或单位。 */
const AXIS = /^([NSEW])?\s*([+-]?)(\d+(?:\.\d+)?|\.\d+)(?:\s*°(?:\s*(\d+(?:\.\d+)?)\s*'(?:\s*(\d+(?:\.\d+)?)\s*")?)?)?\s*([NSEW])?$/;
/** 识别时限制异常长的数字串，避免穷举大段粘贴文本中的空白。 */
const MAX_COORDINATE_LENGTH = 128;
/** 站内资源和可选地名服务的单次加载时限，单位毫秒。 */
const LOOKUP_TIMEOUT_MS = 15_000;

/**
 * 校验允许的全球地理坐标范围，拒绝字符串和非有限值。
 * @param lng 经度，度
 * @param lat 纬度，度
 * @returns 两个轴是否均在闭区间内
 * @example validPosition(-180, 90)
 */
function validPosition(lng: unknown, lat: unknown): boolean {
    return typeof lng === 'number' && Number.isFinite(lng) && Math.abs(lng) <= MAX_LNG
        && typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) <= MAX_LAT;
}

/**
 * 将单轴度分秒或十进制度转为带符号的角度，保留显式轴序信息。
 * @param text 归一化后的单轴输入
 * @returns 数值及轴名，未指定方向时轴名为空
 * @example readAxis("39°54'N")
 */
function readAxis(text: string): ParsedAxis | null {
    const match = AXIS.exec(text.trim());
    if (!match) return null;
    const [, prefix, sign, degree, minute, second, suffix] = match;
    const direction = prefix || suffix;
    if ((prefix && suffix) || (direction && sign)) return null;

    // 分数只允许出现在最小的单位中，60 分和 60 秒均不可自动进位。
    if ((minute && degree.includes('.')) || (second && minute.includes('.'))) return null;
    const minutes = Number(minute ?? 0), seconds = Number(second ?? 0);
    if (!(minutes < SIXTY && seconds < SIXTY)) return null;
    const absolute = Number(degree) + (minutes + seconds / SIXTY) / SIXTY;
    const negative = sign === '-' || direction === 'W' || direction === 'S';
    return { degrees: negative && absolute !== 0 ? -absolute : absolute, axis: !direction ? '' : /[EW]/.test(direction) ? 'lng' : 'lat' };
}

/**
 * 解析十进制、度分和度分秒。裸数字固定为经纬顺序，显式方向可交换。
 * @param raw 输入框原文
 * @returns 空输入、坐标、非法坐标或真实地名
 * @example parseSearchInput("39°54'N 116°23'E")
 * @stability internal
 */
export function parseSearchInput(raw: string): SearchInput {
    const text = raw.trim();
    if (!text) return { kind: 'empty' };
    // 在兼容归一化前先保留双撇的秒语义，避免 NFKC 把它变成两枚单撇。
    let normalized = text.replace(/[″“”]/g, '"').replace(/[′‘’]/g, "'").normalize('NFKC').toUpperCase();
    // 坐标也可能从控制台、表格和 WKT 字段中粘贴。未闭合的文本同样不交给远端。
    // 先识别外层记法，再交给单轴解析。方向词或尚未输入的数字不能改变数据去向。
    const wrapped = /^(?:POINT\s*(?:ZM|Z|M)?\s*[\[(]|[\[(]|SRID\s*=)/u.test(normalized);
    if (wrapped) {
        const match = /^(?:SRID\s*=\s*4326\s*;\s*)?(?:POINT\s*)?(?:\(([^()]*)\)|\[([^\[\]]*)\])$/u.exec(normalized);
        if (!match) return { kind: 'invalid' };
        normalized = (match[1] ?? match[2]).trim();
    }
    // 轴名同时给出了轴序。把值还原成裸经纬对，保留负号而不与方向前后缀冲突。
    const named = /^(经度|纬度|LON(?:GITUDE)?|LNG|LAT(?:ITUDE)?)\s*[:=]?\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))[\s,;、]+(经度|纬度|LON(?:GITUDE)?|LNG|LAT(?:ITUDE)?)\s*[:=]?\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))$/u.exec(normalized);
    if (named) {
        const latFirst = /^(?:纬度|LAT)/u.test(named[1]);
        if (latFirst === /^(?:纬度|LAT)/u.test(named[3])) return { kind: 'invalid' };
        normalized = latFirst ? named[4] + ',' + named[2] : named[2] + ',' + named[4];
    } else if (/(?:经度|纬度|LON(?:GITUDE)?|LNG|LAT(?:ITUDE)?)\s*["']?\s*[:=]?\s*[-+.\d]/u.test(normalized)
        || /["']COORDINATES["']\s*:/u.test(normalized)) {
        return { kind: 'invalid' };
    }
    const s = normalized.replace(/[º度]/g, '°')
        .replace(/[、;]/g, ',').replace(/[−﹣]/g, '-')
        .replace(/分/g, "'").replace(/秒/g, '"').replace(/东经|东/g, 'E').replace(/西经|西/g, 'W')
        .replace(/北纬|北/g, 'N').replace(/南纬|南/g, 'S');
    // 非有限数或明显写错的角度也不可原样发送到地名服务。
    if (/^(?:.*[,\s])?[+-]?(?:NAN|INFINITY)(?:[,\s].*)?$/.test(s) && /[,\d]/.test(s)) return { kind: 'invalid' };
    if (!/\d/.test(s) || !/^[\sNSEW\d.,+\-°'"]+$/.test(s)) {
        return { kind: wrapped || /\d\s*°/.test(s) || /\d+\.\d+\s*[,\s]\s*[+-]?\d+\.\d+/.test(s) ? 'invalid' : 'place' };
    }
    if (s.length > MAX_COORDINATE_LENGTH) return { kind: 'invalid' };

    // 空白既可能分隔两轴，也可能紧邻度、分、秒符号。只有两侧都构成完整单轴才接受。
    for (const gap of s.matchAll(/,|\s+|(?<=[NSEW°'"])(?=[NSEW+\-.\d])/g)) {
        const first = readAxis(s.slice(0, gap.index));
        const second = readAxis(s.slice(gap.index + gap[0].length));
        if (!first || !second) continue;
        // 相邻方向标识足以分隔两轴，单个未输完的度分串不能拆成两轴。
        if (!gap[0] && !first.axis && !second.axis) continue;
        if (first.axis || second.axis) {
            if (!first.axis || !second.axis || first.axis === second.axis) continue;
        }
        const lng = first.axis === 'lat' ? second.degrees : first.degrees;
        const lat = first.axis === 'lat' ? first.degrees : second.degrees;
        if (!validPosition(lng, lat)) continue;
        return { kind: 'coordinate', candidate: {
            id: 'coordinate', name: '飞行到此坐标', region: lng.toFixed(5) + ', ' + lat.toFixed(5),
            center: [lng, lat], zoom: COORDINATE_ZOOM,
        } };
    }
    return { kind: 'invalid' };
}

/**
 * 在实际呈现的候选之间循环，尚未获取候选时记录向上打开的末项意图。
 * @param key 键盘方向
 * @param current 当前高亮位置，列表未展开时传 -1
 * @param count 已显示的候选数量
 * @returns 目标序号，-1 表示等待后选末项
 * @example moveHighlight('ArrowUp', 0, 8)
 * @stability internal
 */
export function moveHighlight(key: 'ArrowUp' | 'ArrowDown', current: number, count: number): number {
    const down = key === 'ArrowDown';
    if (current < 0 || count === 0) return down ? 0 : -1;
    return (current + (down ? 1 : -1) + count) % count;
}

/**
 * 把外部 JSON 限定到可读取的字典，避免信任未验证的 GeoJSON 字段。
 * @param value 未知 JSON 值
 * @returns 是否为非数组对象
 * @example isObject({ type: 'Feature' })
 */
function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 选择第一项非空文本，忽略无效属性和空白。
 * @param labels 按优先级排列的服务属性
 * @returns 可安全交由 React 以文本显示的标签
 * @example label(undefined, '北京市')
 */
function label(...labels: unknown[]): string {
    for (const item of labels) if (typeof item === 'string' && item.trim()) return item.trim();
    return '';
}

/**
 * 从服务返回的 FeatureCollection 提取真有地点名的合法 Point。
 * @param payload 已解码的服务响应
 * @param limit 本次允许的最大候选数
 * @returns 保留服务排序的唯一候选
 * @example readPlaces({ type: 'FeatureCollection', features: [] }, 8)
 */
function readPlaces(payload: unknown, limit: number): SearchCandidate[] {
    if (!isObject(payload) || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features)) {
        throw new GeoForgeError(GeoForgeErrorCode.GEOJSON_PARSE_FAILED, '地名服务未返回 GeoJSON FeatureCollection');
    }
    const seen = new Set<string>();
    const results: SearchCandidate[] = [];
    for (const feature of payload.features) {
        if (!isObject(feature) || feature.type !== 'Feature' || !isObject(feature.geometry)
            || feature.geometry.type !== 'Point' || !isObject(feature.properties)) continue;
        const coords = feature.geometry.coordinates;
        if (!Array.isArray(coords) || !validPosition(coords[0], coords[1])) continue;

        const props = feature.properties;
        const name = label(props.name, props.label, props.display_name, props.title);
        if (!name) continue;
        const region = label(props.region, props.state, props.city, props.country);
        const key = JSON.stringify([name, region, coords[0], coords[1]]);
        if (seen.has(key)) continue;
        seen.add(key);
        const zoom = typeof props.zoom === 'number' && Number.isFinite(props.zoom)
            && props.zoom >= 0 && props.zoom <= MAX_ZOOM ? props.zoom : undefined;
        results.push({ id: key, name, region, center: [coords[0], coords[1]], zoom });
        if (results.length >= limit) break;
    }
    return results;
}

/**
 * 只访问显式配置的地名服务，不转发页面地址、凭据或重定向请求。
 * @param endpoint VITE_GEOCODER_URL，支持绝对 HTTP(S) 和站内相对地址
 * @param query 地名原文
 * @param signal 由输入框请求代次控制的取消信号
 * @returns 解析完成的 Point 候选
 * @example await searchRemote('/geocode', '北京', signal)
 */
async function searchRemote(endpoint: string, query: string, signal: AbortSignal): Promise<SearchCandidate[]> {
    const url = new URL(endpoint, globalThis.location?.href);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new GeoForgeError(GeoForgeErrorCode.SOURCE_NOT_FOUND, '地名服务地址不可用');
    }
    url.searchParams.set('q', query);
    url.searchParams.set('limit', String(LIMIT));
    const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        cache: 'no-store', headers: { Accept: 'application/geo+json, application/json' } });
    if (!response.ok) {
        throw new GeoForgeError(GeoForgeErrorCode.SOURCE_NOT_FOUND, '地名服务请求失败', { status: response.status });
    }
    const body = await response.text();
    signal.throwIfAborted();
    return body.trim() ? readPlaces(JSON.parse(body), LIMIT) : [];
}

/**
 * 为一个搜索框创建独立的可取消查询。过期成功和过期失败均不发布结果。
 * @param local 离线索引，不配置服务时默认使用
 * @param endpoint 自托管服务地址，仅非空时启用
 * @returns 可启动一次查询和中止当前查询的控制器
 * @example const places = createPlaceSearch(searchLocalPlaces)
 * @stability internal
 */
export function createPlaceSearch(local: PlaceLookup, endpoint?: string) {
    const configured = endpoint?.trim();
    let active: AbortController | undefined;

    /** 中止当前请求，并让迟到的结果失效。 @returns 无 @example places.cancel() */
    function cancel(): void {
        active?.abort();
        active = undefined;
    }

    /**
     * 启动新查询，仅当前请求可以结束加载状态。
     * @param text 地名关键词
     * @returns 待显示的当前页面，取消或非地名输入返回 undefined
     * @example await places.search('北京市')
     */
    async function search(text: string): Promise<PlacePage | undefined> {
        cancel();
        const query = text.trim();
        if (parseSearchInput(query).kind !== 'place') return undefined;
        const request = new AbortController();
        active = request;
        let expired = false;
        const timer = setTimeout(() => {
            expired = true;
            request.abort();
        }, LOOKUP_TIMEOUT_MS);
        try {
            // 不依赖下载器在中止时兑现 Promise，避免断网或服务卡住后永久显示加载状态。
            const interrupted = new Promise<undefined>(resolve => {
                request.signal.addEventListener('abort', () => resolve(undefined), { once: true });
            });
            const lookup = configured ? searchRemote(configured, query, request.signal)
                : local(query, LIMIT, request.signal);
            const rows = await Promise.race([lookup, interrupted]);
            if (active !== request) return undefined;
            if (expired || !rows) return { query, failed: true, candidates: [] };
            return { query, failed: false, candidates: rows.slice(0, LIMIT) };
        } catch {
            // 当前失败显式转为错误状态，取消和旧代次不应替换新结果。
            if (active !== request) return undefined;
            return { query, failed: true, candidates: [] };
        } finally {
            clearTimeout(timer);
            if (active === request) active = undefined;
        }
    }
    return { search, cancel };
}
