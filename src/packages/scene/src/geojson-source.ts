import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { ParsedGeoJSON, RequestScheduler, WorkerPool } from '../../runtime/src/index.ts';

/** 单个源的一次加载。不同代次有各自的请求号和取消信号。 */
export interface GeoJSONSource {
    /** URL 下载、解析和点索引全部完成前不发布部分数据。 */
    readonly data?: ParsedGeoJSON;
    /** 所有引用同一源的图层共用该任务。 */
    readonly ready: Promise<ParsedGeoJSON>;
    /** 同时取消网络和 Worker 工作。 */
    dispose(): void;
}

/**
 * 将 GeoJSON URL 或内联对象交给调度器，以同一份解析结果供绘制和源查询使用。
 * @param taskId - 在当前地图中唯一的源加载序号
 * @param input - 内联 GeoJSON 对象或非空 URL
 * @param requests - 所属地图的请求调度器
 * @param workers - 已初始化的计算池
 * @returns 该源的只读结果与生命周期
 * @example createGeoJSONSource('geo-3', '/places.json', requests, workers)
 * @stability internal
 */
export function createGeoJSONSource(taskId: string, input: unknown, requests: RequestScheduler, workers: WorkerPool): GeoJSONSource {
    const controller = new AbortController();
    const signal = controller.signal;
    let data: ParsedGeoJSON | undefined;
    let downloading = typeof input === 'string';

    // 使用字节响应，UTF-8 校验、JSON.parse 和坐标索引都在计算线程内完成。
    const ready = (async (): Promise<ParsedGeoJSON> => {
        try {
            const payload = typeof input === 'string'
                ? await requests.schedule<ArrayBuffer>({ id: taskId, url: input, priority: 'normal',
                    responseType: 'arrayBuffer', abortController: controller })
                : input;
            downloading = false;
            signal.throwIfAborted();
            const parsed = await workers.submit<unknown, ParsedGeoJSON>({
                id: taskId, type: 'geojson-parse', input: payload, priority: 1, abortSignal: signal,
                transferables: typeof input === 'string' && payload instanceof ArrayBuffer ? [payload] : undefined,
            });
            // 网络层可能无视中止，旧请求永远不能复活同名的新源。
            signal.throwIfAborted();
            data = parsed.output;
            return data;
        } catch (cause) {
            signal.throwIfAborted();
            if (cause instanceof GeoForgeError) throw cause;
            throw new GeoForgeError(downloading ? GeoForgeErrorCode.TILE_LOAD_FAILED : GeoForgeErrorCode.GEOJSON_PARSE_FAILED,
                downloading ? 'GeoJSON 下载失败' : 'GeoJSON 解析失败', { taskId }, cause instanceof Error ? cause : undefined);
        }
    })();

    return {
        get data() { return data; },
        ready,
        /** 抛弃本代次并释放尚未开始的调度项。 @example source.dispose() */
        dispose(): void {
            if (signal.aborted) return;
            controller.abort();
            if (downloading) requests.cancel(taskId);
            data = undefined;
        },
    };
}
