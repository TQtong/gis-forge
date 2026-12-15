import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedGeoJSON } from '../../src/packages/runtime/src/index.ts';
import { createWorkerPool, type WorkerPool } from '../../src/packages/runtime/src/worker-pool.ts';
import { handleWorkerMessage, type WorkerInboundMessage } from '../../src/packages/runtime/src/worker-entry.ts';

let pool: WorkerPool;
const task = { id: 'square', type: 'triangulate', priority: 1, input: { data: [0,0,2,0,2,2,0,2] } } as const;

/** 初始化独立单槽以固定优先级和取消顺序。 @returns 就绪信号 @example await start() */
async function start(): Promise<void> {
    pool = createWorkerPool();
    await pool.initialize({ workerCount: 1, maxQueueSize: 8, taskTimeout: 5000 });
}

afterEach(() => { pool?.terminate(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('scheduled computation', () => {
    it('isolates local execution from edits before the next microtask', async () => {
        await start();
        const input = { type: 'Point', coordinates: [116, 40] };
        const result = pool.submit<typeof input, ParsedGeoJSON>({ ...task, type: 'geojson-parse', input });
        input.coordinates[0] = 10;
        expect(Array.from((await result).output.circlePoints)).toEqual([0, 116, 40]);
    });
    it('transfers encoded GeoJSON and returns an owned point index with stable source ids', async () => {
        await start();
        const input = new TextEncoder().encode(JSON.stringify({type: 'Feature', id: 0,
            geometry: { type: 'MultiPoint', coordinates: [[116.3974,39.9093], [10,20]] }, properties: {name:'北京'} })).buffer;
        const result = await pool.submit<ArrayBuffer, ParsedGeoJSON>({
            type: 'geojson-parse', id: 'points', priority: 1, input, transferables: [input],
        });
        expect(input.byteLength).toBe(0);
        expect(result.output.features[0]).toMatchObject({id: 0, properties: {name:'北京'}});
        expect(Array.from(result.output.circlePoints)).toEqual([0,116.3974,39.9093,0,10,20]);
        expect(result.transferables?.[0]).toBe(result.output.circlePoints.buffer);
        await expect(pool.submit({type:'geojson-parse', id:'bad', priority:0, input:'{'}))
            .rejects.toMatchObject({code:'DATA_GEOJSON_PARSE'});
    });
    it('runs algorithms and propagates structured failures in a workerless host', async () => {
        await start();
        const { output } = await pool.submit<typeof task.input, {triangles: number[]}>(task);
        expect(output.triangles).toHaveLength(6);
        await expect(pool.submit({ ...task, type: 'simplify', input: null })).rejects.toHaveProperty('code');
        expect(pool.stats).toMatchObject({ completedTasks: 1, failedTasks: 1, activeWorkers: 0 });
    });
});

/** 可控的线程边界，使用真实消息协议和结构化克隆，断言槽位生命周期。 */
class Thread {
    static readonly created: Thread[] = [];
    readonly terminate = vi.fn();
    request?: WorkerInboundMessage;
    onmessage?: (e: {data: ReturnType<typeof handleWorkerMessage>}) => void;
    onerror?: (e: Event) => void;

    /** 将按需创建的线程加入本轮记录。 @example new Thread() */
    constructor() { Thread.created.push(this); }

    /** 接管任务内存。 @param message - 入站包 @param transfers - 移交的缓冲 @example thread.postMessage(task, []) */
    postMessage(message: WorkerInboundMessage, transfers: Transferable[] = []): void {
        this.request = structuredClone(message, { transfer: transfers });
    }

    /** 使用实际计算入口完成挂起任务。 @example thread.reply() */
    reply(): void { this.onmessage?.({data: handleWorkerMessage(this.request)}); }
}

describe('module worker slots', () => {
    /** 创建可控线程环境。 @returns 就绪信号 @example await threads() */
    async function threads(): Promise<void> {
        Thread.created.length = 0;
        vi.stubGlobal('Worker', Thread);
        await start();
    }

    it('retries the submitted point even if the caller edits its coordinates after dispatch', async () => {
        await threads();
        const input = { type: 'Point', coordinates: [116, 40] };
        const result = pool.submit<typeof input, ParsedGeoJSON>({ ...task, type: 'geojson-parse', input });
        input.coordinates[0] = 10;
        const initial = Thread.created[0];
        expect(initial.request?.payload).toMatchObject({ coordinates: [116, 40] });
        initial.onerror!(new Event('error'));
        Thread.created[1].reply();
        expect(Array.from((await result).output.circlePoints)).toEqual([0, 116, 40]);
    });

    it('owns the input and the transfer list while waiting for the first free slot', async () => {
        await threads();
        const blocker = pool.submit(task);
        const input = { type: 'Point', coordinates: [116, 40] };
        const queued = pool.submit<typeof input, ParsedGeoJSON>({ ...task, id: 'point', type: 'geojson-parse', input });
        const bytes = new TextEncoder().encode(JSON.stringify(input)).buffer;
        const transferables = [bytes];
        const binary = pool.submit<ArrayBuffer, ParsedGeoJSON>({
            ...task, id: 'binary', type: 'geojson-parse', input: bytes, transferables,
        });
        // 提交后调用方可复用原数组，队列中已保存的数据及所有权不受影响。
        const afterSubmit = bytes.byteLength;
        transferables.length = 0;
        input.coordinates[0] = 10;
        const worker = Thread.created[0];
        worker.reply();
        await blocker;
        worker.reply();
        worker.onerror!(new Event('error'));
        Thread.created[1].reply();
        const [point, encoded] = await Promise.all([queued, binary]);
        expect(Array.from(point.output.circlePoints)).toEqual([0, 116, 40]);
        expect(Array.from(encoded.output.circlePoints)).toEqual([0, 116, 40]);
        expect(afterSubmit).toBe(0);
    });

    it('rejects uncloneable input before allocating a thread and leaves the task ID reusable', async () => {
        await threads();
        const buffer = new ArrayBuffer(8);
        await expect(pool.submit({ ...task, input: { buffer, fn: Math.abs }, transferables: [buffer] }))
            .rejects.toMatchObject({ code: 'WORKER_CRASH', context: { taskId: task.id, taskType: task.type } });
        expect(buffer.byteLength).toBe(8);
        expect(pool.stats).toMatchObject({ activeWorkers: 0, queuedTasks: 0, failedTasks: 1 });
        expect(Thread.created).toHaveLength(0);
        const valid = pool.submit(task);
        Thread.created[0].reply();
        await expect(valid).resolves.toMatchObject({ taskId: task.id });
    });

    it('replays transferred coordinates once and ignores replies from retired workers', async () => {
        await threads();
        const data = new Float64Array(task.input.data);
        const result = pool.submit({ ...task, input: { data }, transferables: [data.buffer] });
        expect(data.byteLength).toBe(0);
        const first = Thread.created[0], late = first.onmessage;
        first.onerror!(new Event('error'));
        expect(first.terminate).toHaveBeenCalledOnce();
        late!({data: { id: task.id, ok: true, result: null }});
        expect(pool.stats.activeWorkers).toBe(1);
        Thread.created[1].reply();
        expect((await result).output).toHaveProperty('triangles.length', 6);
        pool.terminate();
        expect(Thread.created[1].terminate).toHaveBeenCalledOnce();
    });

    it('cancels queued and active requests immediately and recycles a live slot by priority', async () => {
        await threads();
        const active = pool.submit(task);
        const source = new AbortController();
        const pending = pool.submit({ ...task, id: 'waiting', abortSignal: source.signal });
        const low = pool.submit({ ...task, id: 'low', priority: 0 });
        const high = pool.submit({ ...task, id: 'high', priority: 9 });
        source.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(pool.cancel(task.id)).toBe(true);
        await expect(active).rejects.toMatchObject({ name: 'AbortError' });
        const next = Thread.created[1];
        expect(next.request?.id).toBe('high');
        next.reply();
        await expect(high).resolves.toMatchObject({ taskId: 'high' });
        expect(next.request?.id).toBe('low');
        next.reply();
        await expect(low).resolves.toMatchObject({ taskId: 'low' });
        expect(pool.stats).toMatchObject({ completedTasks: 2, failedTasks: 2, activeWorkers: 0, queuedTasks: 0 });
    });

    it('bounds crash retries, times out stalled work and terminates outstanding work', async () => {
        vi.useFakeTimers();
        await threads();
        const crash = pool.submit(task);
        Thread.created[0].onerror!(new Event('error'));
        Thread.created[1].onerror!(new Event('error'));
        await expect(crash).rejects.toMatchObject({ code: 'WORKER_CRASH' });
        // 同一任务重试两次失败仅结算一次。
        expect(pool.stats.failedTasks).toBe(1);
        const stale = pool.submit(task);
        vi.advanceTimersByTime(5000);
        await expect(stale).rejects.toMatchObject({ code: 'WORKER_TIMEOUT' });
        expect(pool.stats.failedTasks).toBe(2);
        const running = pool.submit(task);
        const queued = pool.submit({ ...task, id: 'queued' });
        pool.terminate();
        await expect(running).rejects.toMatchObject({name: 'AbortError'});
        await expect(queued).rejects.toMatchObject({name: 'AbortError'});
        expect(pool.stats).toMatchObject({ activeWorkers: 0, queuedTasks: 0, failedTasks: 4 });
    });
});
