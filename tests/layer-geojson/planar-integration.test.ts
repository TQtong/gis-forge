import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSearchNavigation } from '../../src/search-navigation.ts';
import type { FeatureCollection } from '../../src/packages/core/src/types/feature.ts';
import { GeoForgeErrorCode as CoreErrors } from '../../src/packages/core/src/infra/errors.ts';
import { GeoForgeErrorCode, Map2D, type MapMouseEvent } from '../../src/packages/preset-2d/src/index.ts';
import { Map25D } from '../../src/packages/preset-25d/src/index.ts';
import { handleWorkerMessage, type WorkerInboundMessage, type WorkerOutboundMessage } from '../../src/packages/runtime/src/index.ts';
import { planarContainer, pointer } from '../fixtures/planar-dom.ts';

const width = 1200;
const height = 800;
const pixelRatio = 2;
const center: [number, number] = [116.3974, 39.9093];
const middle: [number, number] = [width / 2, height / 2];
const east: [number, number] = [116.4574, 39.9093];
const north: [number, number] = [116.3974, 39.9693];
const points: FeatureCollection = {
    type: 'FeatureCollection',
    features: [
        { type: 'Feature', id: 0, properties: { kind: 'park' }, geometry: { type: 'MultiPoint', coordinates: [east, center] } },
        { type: 'Feature', id: 'a', properties: { kind: 'lake' }, geometry: { type: 'Point', coordinates: north } },
    ],
};

/**
 * 用真实 Worker 分发器处理任务，浏览器消息边界两侧均按所有权转移缓冲。
 * @returns 记录任务和销毁的回调
 * @example const trace = installWorker()
 */
function installWorker() {
    const received = vi.fn<(type: string) => void>();
    const stopped = vi.fn();
    let held: Promise<void> | undefined;
    /** 仅延迟下一次回包。@param gate - 允许回包的信号 @returns 无 @example worker.holdNext(gate.promise) */
    function holdNext(gate: Promise<void>): void {
        held = gate;
    }
    class LocalWorker {
        /** 工作线程消息回调，终止后置空。 */
        onmessage: ((event: MessageEvent<WorkerOutboundMessage>) => void) | null = null;
        /** 模块线程结束时供断言检查。 */
        readonly terminate = stopped;

        /**
         * 让真实解析计算跨过一次异步边界，防止就绪状态依赖同步执行。
         * @param message - 来自 WorkerPool 的入站消息
         * @param transfer - 移交给工作线程的缓冲
         * @returns 无
         * @example worker.postMessage(message, [])
         * @stability internal
         */
        postMessage(message: WorkerInboundMessage, transfer: Transferable[] = []): void {
            const job = structuredClone(message, { transfer });
            received(job.type);
            const gate = held;
            held = undefined;
            queueMicrotask(async () => {
                if (gate) await gate;
                const result = handleWorkerMessage(job);
                const data = structuredClone(result, { transfer: result.ok ? result.transferables ?? [] : [] });
                this.onmessage?.(new MessageEvent('message', { data }));
            });
        }
    }
    vi.stubGlobal('Worker', LocalWorker);
    return { received, stopped, holdNext };
}

/**
 * 保留预设、相机、WorkerPool、资源池和管线组装，仅替换浏览器设备、帧调度和消息端口。
 * @param tilted - 是否使用 45 度俯仰和 30 度方位
 * @param compilation - 用于控制异步 GPU 管线就绪时机的测试信号
 * @param initial - 默认添加测试圆点，empty 由场景指定初始源与挂载时机
 * @returns 地图、帧推进函数与外部 API 调用记录
 * @example const scene = createScene(true)
 */
function createScene(tilted: boolean, compilation?: Promise<void>, initial: 'places' | 'empty' = 'places') {
    const container = planarContainer(width, height);
    Object.defineProperty(window, 'devicePixelRatio', { value: pixelRatio });
    const worker = installWorker();
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.set(++frameId, callback);
        return frameId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));

    // 采用 WebGPU 的标准位掩码，避免让不同 usage 的缓冲误入同一复用池。
    vi.stubGlobal('GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 });
    vi.stubGlobal('GPUTextureUsage', { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUMapMode', { READ: 1, WRITE: 2 });

    const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), draw: vi.fn(), end: vi.fn() };
    const encoder = { beginRenderPass: vi.fn(() => pass), finish: vi.fn(() => ({})), copyBufferToBuffer: vi.fn() };
    const queue = { submit: vi.fn(), writeBuffer: vi.fn(), onSubmittedWorkDone: vi.fn(async () => undefined) };
    const pipeline = { getBindGroupLayout: vi.fn(() => ({})) };
    const compile = vi.fn(async (_descriptor: GPURenderPipelineDescriptor) => {
        if (compilation) await compilation;
        return pipeline;
    });
    const texture = { createView: vi.fn(() => ({})), destroy: vi.fn() };

    // 保留每个真实分配句柄自己的销毁记录，预设移除时逐个验证。
    const createBuffer = vi.fn(({ size, usage }: GPUBufferDescriptor) => ({
        size, usage, getMappedRange: () => new ArrayBuffer(size), unmap: vi.fn(), mapAsync: vi.fn(async () => undefined), destroy: vi.fn(),
    }));
    // 正常 destroy 后浏览器会异步通知设备丢失，确认不会引发额外的地图错误。
    let release!: (info: Pick<GPUDeviceLostInfo, 'reason' | 'message'>) => void;
    const lost = new Promise<Pick<GPUDeviceLostInfo, 'reason' | 'message'>>(resolve => { release = resolve; });
    const device = Object.assign(new EventTarget(), {
        lost, destroy: vi.fn(() => release({ reason: 'destroyed', message: 'removed' })), queue, createBuffer,
        limits: { maxTextureDimension2D: 8192, maxBufferSize: 256 * 1024 * 1024 },
        createCommandEncoder: vi.fn(() => encoder), createTexture: vi.fn(() => texture),
        createPipelineLayout: vi.fn(() => ({})), createBindGroupLayout: vi.fn(() => ({})), createBindGroup: vi.fn(() => ({})),
        createShaderModule: vi.fn(() => ({})), createRenderPipelineAsync: compile,
    });
    vi.stubGlobal('navigator', { gpu: {
        requestAdapter: async () => ({ requestDevice: async () => device }), getPreferredCanvasFormat: () => 'bgra8unorm',
    } });

    const options = { container, center, zoom: 10 };
    const map = tilted ? new Map25D({ ...options, pitch: 45, bearing: 30 }) : new Map2D(options);
    const canvas = map.getCanvas();
    const surface = {
        configure: vi.fn(), unconfigure: vi.fn(),
        getCurrentTexture: () => ({ width: canvas.width, height: canvas.height, createView: vi.fn(() => ({})) }),
    };
    Object.assign(canvas, { getContext: () => surface });
    const error = vi.fn();
    map.on('error', error);
    // 应用在构造和 ready 之间添加图层，真实接入不得假设 GPU 已存在。
    if (initial === 'places') {
        map.addSource('places', { type: 'geojson', data: points });
        map.addLayer({ id: 'poi', type: 'circle', source: 'places', paint: { 'circle-radius': 8 } });
    }

    /** 执行本次调度的全部帧回调，保留下一帧请求。 @returns 无 @example render() */
    function render(): void {
        const pending = [...frames.values()];
        frames.clear();
        expect(pending.length).toBeGreaterThan(0);
        for (const callback of pending) callback(performance.now());
        expect(error).not.toHaveBeenCalled();
    }
    return { map, canvas, worker, pass, encoder, queue, compile, createBuffer, device, texture, surface, frames, render, error };
}

/**
 * 在测试端控制一次异步任务的履约或拒绝，避免用超时猜测执行先后。
 * @returns 独立的任务与其完成回调
 * @example const gate = taskGate(); gate.resolve()
 */
function taskGate() {
    let resolve!: () => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
}

/**
 * 等 GPU 表面创建后再送达 Worker 结果，复现 sourcedata 在异步边界后挂载图层。
 * @param tilted - 选择 2D 或旋转俯仰的 2.5D 预设
 * @returns 可控制初始管线的地图及 load 触发瞬间的图层就绪记录
 * @example const scene = createLateLayerScene(false); await scene.begin()
 */
function createLateLayerScene(tilted: boolean) {
    const source = taskGate();
    const pipeline = taskGate();
    const scene = createScene(tilted, pipeline.promise, 'empty');
    const { map, worker, surface, compile } = scene;
    const loaded = vi.fn<(ready: boolean | undefined) => void>();
    map.on('load', () => loaded(map.scene.layers.get('pts')?.isLoaded));
    map.on('sourcedata', async event => {
        if (event.sourceId !== 'data') return;
        await map.whenSourceReady('data');
        map.addLayer({ id: 'pts', type: 'circle', source: 'data' });
    });
    worker.holdNext(source.promise);
    map.addSource('data', { type: 'geojson', data: points });

    /** 在启动进入源等待后交付解析结果。@returns 图层发起编译的信号 @example await scene.begin() */
    async function begin(): Promise<void> {
        await vi.waitFor(() => expect(surface.configure).toHaveBeenCalledOnce());
        expect(worker.received).toHaveBeenCalledOnce();
        source.resolve();
        await vi.waitFor(() => expect(compile).toHaveBeenCalledOnce());
    }
    /** 释放所有仍在等待的替身，避免失败用例污染后续地图。@returns 无 @example scene.dispose() */
    function dispose(): void {
        map.remove();
        source.resolve();
        pipeline.resolve();
    }
    return { ...scene, loaded, pipeline, begin, dispose };
}

afterEach(() => vi.unstubAllGlobals());

describe.each([['Map2D', false], ['Map25D', true]] as const)('%s GeoJSON 圆点公开接口', (_mode, tilted) => {
    it('创建真实图层、等待解析与管线、在首帧绘制并查询，不重复计算同一源', async () => {
        const scene = createScene(tilted);
        const { map, pass, worker, queue, compile, render } = scene;
        try {
            await map.ready();
            expect(map.getLayer('poi')).toMatchObject({ type: 'circle', source: 'places' });
            expect.soft(map.scene.layers.get('poi')).toMatchObject({ type: 'circle', source: 'places' });
            expect.soft(map.querySourceFeatures('places').map(f => f.id)).toEqual([0, 'a']);
            expect.soft(worker.received.mock.calls).toEqual([['geojson-parse']]);
            expect.soft(compile).toHaveBeenCalledOnce();
            expect(await map.queryRenderedFeatures(middle)).toEqual([]);

            render();
            expect(queue.submit).toHaveBeenCalledOnce();
            expect.soft(pass.draw).toHaveBeenCalledWith(6, 3);
            expect.soft(pass.setVertexBuffer).toHaveBeenCalledOnce();
            expect.soft(pass.setPipeline).toHaveBeenCalledOnce();
            const selection = map.queryRenderedFeatures(middle);
            expect(selection).toBeInstanceOf(Promise);
            expect.soft(await selection).toMatchObject([{ id: 0, _layerId: 'poi', _sourceId: 'places' }]);
            expect.soft(await map.queryRenderedFeatures([middle[0] + 7, middle[1]])).toHaveLength(1);
            expect(await map.queryRenderedFeatures([middle[0] + 10, middle[1]])).toEqual([]);
            expect.soft(await map.queryRenderedFeatures(map.project(east))).toMatchObject([{ id: 0 }]);
            expect.soft(await map.queryRenderedFeatures(map.project(north))).toMatchObject([{ id: 'a' }]);

            // 在 DPR 2 的画布上检查 CSS 坐标，框内同一 MultiPoint 的两个圆只返回一个要素。
            const box = await map.queryRenderedFeatures([[0, 0], [width, height]]);
            expect.soft(box.map(f => f.id)).toEqual(['a', 0]);
            expect.soft(scene.canvas.width).toEqual(width * pixelRatio);
            expect.soft(scene.canvas.height).toEqual(height * pixelRatio);
            expect.soft(queue.writeBuffer).toHaveBeenCalled();
            render();
            expect.soft(worker.received).toHaveBeenCalledOnce();
        } finally {
            map.remove();
        }
        await scene.device.lost;
        expect(scene.error).not.toHaveBeenCalled();
        expect(scene.frames.size).toBe(0);
        expect(scene.device.destroy).toHaveBeenCalledOnce();
        expect(scene.texture.destroy).toHaveBeenCalledOnce();
        expect(scene.surface.unconfigure).toHaveBeenCalledOnce();
        expect(worker.stopped).toHaveBeenCalledOnce();
        for (const buffer of scene.createBuffer.mock.results) {
            expect(buffer.type).toBe('return');
            expect(buffer.value.destroy).toHaveBeenCalledOnce();
        }
    });

    it('未完成的异步管线不能触发 load 或启动首帧', async () => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const { map, frames, compile, pass, render } = createScene(tilted, gate);
        const loaded = vi.fn();
        map.on('load', loaded);
        try {
            // 收到编译请求说明数据已经过 Worker，刻意保持异步管线未完成。
            await vi.waitFor(() => expect(compile).toHaveBeenCalledOnce());
            expect(loaded).not.toHaveBeenCalled();
            expect(map.loaded()).toBe(false);
            expect(frames.size).toBe(0);

            release();
            await map.ready();
            expect(loaded).toHaveBeenCalledOnce();
            render();
            expect(pass.draw).toHaveBeenCalledWith(6, 3);
        } finally {
            release();
            map.remove();
        }
    });

    it('启动等待 sourcedata 异步回调添加的图层，load 时已可在首帧绘制', async () => {
        const scene = createLateLayerScene(tilted);
        const { map, loaded, pipeline, frames, render, pass } = scene;
        try {
            await scene.begin();
            expect(map.scene.layers.get('pts')?.isLoaded).toBe(false);
            expect(loaded).not.toHaveBeenCalled();
            expect(map.loaded()).toBe(false);
            expect(frames.size).toBe(0);

            pipeline.resolve();
            await map.ready();
            expect(loaded).toHaveBeenCalledExactlyOnceWith(true);
            render();
            expect(pass.draw.mock.calls).toEqual([[6, 3]]);
            expect(await map.queryRenderedFeatures(middle)).toMatchObject([{ id: 0, _layerId: 'pts' }]);
        } finally { scene.dispose(); }
    });

    it('启动期间后加图层编译拒绝时 ready 失败一次，禁止先发 load 再报错', async () => {
        const scene = createLateLayerScene(tilted);
        const { map, pipeline, error, loaded, frames, device } = scene;
        try {
            await scene.begin();
            pipeline.reject(new DOMException('pipeline rejected'));
            await expect(map.ready()).rejects.toMatchObject({
                code: GeoForgeErrorCode.GPU_INIT_FAILED, context: { stage: 'layers' },
                cause: { code: CoreErrors.SHADER_COMPILE_FAILED },
            });
            expect(error).toHaveBeenCalledOnce();
            expect(loaded).not.toHaveBeenCalled();
            expect(frames.size).toBe(0);
            expect(device.destroy).toHaveBeenCalledOnce();
        } finally { scene.dispose(); }
    });

    it('管线等待期间同名替换源和图层，旧任务完成不能让新代次提前就绪', async () => {
        const scene = createLateLayerScene(tilted);
        const { map, loaded, worker, pipeline, render, pass, frames } = scene;
        const replacement = taskGate();
        try {
            await scene.begin();
            map.removeLayer('pts').removeSource('data');
            worker.holdNext(replacement.promise);
            map.addSource('data', { type: 'geojson', data: points.features[1] });
            await vi.waitFor(() => expect(worker.received).toHaveBeenCalledTimes(2));

            // 原管线完成，跨过本轮微任务后新源仍受控挂起。
            pipeline.resolve();
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            expect(loaded).not.toHaveBeenCalled();
            expect(frames.size).toBe(0);
            replacement.resolve();
            await map.ready();
            expect(loaded).toHaveBeenCalledExactlyOnceWith(true);
            render();
            expect(pass.draw.mock.calls).toEqual([[6, 1]]);
            expect(await map.queryRenderedFeatures(middle)).toEqual([]);
            expect(await map.queryRenderedFeatures(map.project(north))).toMatchObject([{ id: 'a', _layerId: 'pts' }]);
        } finally {
            replacement.resolve();
            scene.dispose();
        }
    });

    it('销毁等待后加图层的地图，ready 拒绝且迟到的编译结果不能启动帧', async () => {
        const scene = createLateLayerScene(tilted);
        const { map, loaded, pipeline, error, device, worker, frames } = scene;
        const ready = map.ready();
        try {
            await scene.begin();
            map.remove();
            pipeline.resolve();
            await expect(ready).rejects.toMatchObject({ code: GeoForgeErrorCode.MAP_DESTROYED });
            expect(loaded).not.toHaveBeenCalled();
            expect(error).not.toHaveBeenCalled();
            expect(frames.size).toBe(0);
            expect(device.destroy).toHaveBeenCalledOnce();
            expect(worker.stopped).toHaveBeenCalledOnce();
        } finally { scene.dispose(); }
    });

    it('初次管线编译失败时只派发一次错误，停止帧循环并归还设备资源', async () => {
        const { map, compile, error, frames, worker, device, surface } = createScene(tilted);
        const load = vi.fn();
        map.on('load', load);
        compile.mockRejectedValueOnce(new DOMException('pipeline rejected'));
        try {
            await expect(map.ready()).rejects.toMatchObject({
                code: GeoForgeErrorCode.GPU_INIT_FAILED, context: { stage: 'layers' },
                cause: { code: CoreErrors.SHADER_COMPILE_FAILED },
            });
            expect(error).toHaveBeenCalledOnce();
            expect(load).not.toHaveBeenCalled();
            expect(map.loaded()).toBe(false);
            expect(map.scene.layers.size).toBe(0);
            expect(frames.size).toBe(0);
            expect(surface.unconfigure).toHaveBeenCalledOnce();
            expect(device.destroy).toHaveBeenCalledOnce();
            expect(worker.stopped).toHaveBeenCalledOnce();
        } finally { map.remove(); }
        expect(device.destroy).toHaveBeenCalledOnce();
    });

    it('管线仍在编译时销毁地图，完成回调不得复活资源或重新登记帧', async () => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const { map, frames, compile, device, createBuffer, worker, error } = createScene(tilted, gate);
        const loaded = vi.fn();
        map.on('load', loaded);
        const ready = map.ready();
        try {
            await vi.waitFor(() => expect(compile).toHaveBeenCalledOnce());
            map.remove();
            const allocations = createBuffer.mock.calls.length;
            release();
            await expect(ready).rejects.toMatchObject({ code: GeoForgeErrorCode.MAP_DESTROYED });
            expect(createBuffer).toHaveBeenCalledTimes(allocations);
            expect(loaded).not.toHaveBeenCalled();
            expect(error).not.toHaveBeenCalled();
            expect(frames.size).toBe(0);
            expect(device.destroy).toHaveBeenCalledOnce();
            expect(worker.stopped).toHaveBeenCalledOnce();
        } finally {
            release();
            map.remove();
        }
    });

    it('动态添加失败只影响该层，删除后可用相同 ID 重试', async () => {
        const { map, compile, error, render, pass } = createScene(tilted);
        try {
            // 保留已排队的源，移除初始图层使首次编译推迟到 ready 之后。
            map.removeLayer('poi');
            await map.ready();
            expect(compile).not.toHaveBeenCalled();
            compile.mockRejectedValueOnce(new DOMException('pipeline rejected'));
            const spec = { id: 'poi', type: 'circle', source: 'places' } as const;
            map.addLayer(spec);
            await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
            expect(error.mock.calls[0][0].error).toMatchObject({
                code: GeoForgeErrorCode.GPU_INIT_FAILED, context: { layerId: 'poi' },
                cause: { code: CoreErrors.SHADER_COMPILE_FAILED },
            });
            expect(map.loaded()).toBe(true);
            error.mockClear();
            render();
            expect(pass.draw).not.toHaveBeenCalled();
            expect(await map.queryRenderedFeatures(middle)).toEqual([]);

            map.removeLayer('poi').addLayer(spec);
            await vi.waitFor(() => expect(map.scene.layers.get('poi')?.isLoaded).toBe(true));
            render();
            expect(compile).toHaveBeenCalledTimes(2);
            expect(pass.draw).toHaveBeenCalledWith(6, 3);
            expect(await map.queryRenderedFeatures(middle)).toMatchObject([{ _layerId: 'poi', id: 0 }]);
        } finally { map.remove(); }
    });

    it('共享图层和内联图层可动态增删，卸载内联图层只释放自有数据源', async () => {
        const { map, worker, compile, render, pass } = createScene(tilted);
        try {
            await map.ready();
            map.addLayer({ id: 'copy', type: 'circle', source: 'places', beforeId: 'poi' });
            map.addLayer({ id: 'overlay', type: 'circle', source: { type: 'geojson', data: points } });
            await vi.waitFor(() => {
                expect(map.scene.layers.get('copy')?.isLoaded).toBe(true);
                expect(map.scene.layers.get('overlay')?.isLoaded).toBe(true);
                expect(map.querySourceFeatures('overlay')).toHaveLength(2);
            });
            render();
            expect((await map.queryRenderedFeatures(middle)).map(f => f._layerId)).toEqual(['overlay', 'poi', 'copy']);
            expect(pass.draw.mock.calls).toEqual([[6, 3], [6, 3], [6, 3]]);
            expect(worker.received.mock.calls).toEqual([['geojson-parse'], ['geojson-parse']]);
            expect(compile).toHaveBeenCalledOnce();

            map.removeLayer('overlay').removeLayer('copy');
            expect(map.getSource('overlay')).toBeUndefined();
            expect(map.querySourceFeatures('places')).toHaveLength(2);
            pass.draw.mockClear();
            render();
            expect(pass.draw.mock.calls).toEqual([[6, 3]]);
            expect(await map.queryRenderedFeatures(middle)).toMatchObject([{ _layerId: 'poi', id: 0 }]);
        } finally { map.remove(); }
    });

    it('内联数据源被原图层使用期间拒绝直接移除，且保留绘制与命中', async () => {
        const { map, render } = createScene(tilted);
        try {
            map.addLayer({ id: 'overlay', type: 'circle', source: { type: 'geojson', data: points } });
            await map.ready();
            expect(() => map.removeSource('overlay')).toThrowError(
                expect.objectContaining({ code: GeoForgeErrorCode.CONFIG_INVALID_ID }));
            expect(map.querySourceFeatures('overlay')).toHaveLength(2);
            render();
            expect(await map.queryRenderedFeatures(middle, { layers: ['overlay'] })).toMatchObject([{ id: 0 }]);
        } finally { map.remove(); }
    });

    it('先卸载内联源的所有者时保留共享图层，最后一个引用移除后回收源', async () => {
        const { map, render, pass } = createScene(tilted);
        try {
            map.addLayer({ id: 'overlay', type: 'circle', source: { type: 'geojson', data: points } });
            map.addLayer({ id: 'sibling', type: 'circle', source: 'overlay' });
            await map.ready();
            render();
            expect((await map.queryRenderedFeatures(middle)).map(f => f._layerId)).toEqual(['sibling', 'overlay', 'poi']);

            // 原所有者先离开，兄弟图层仍持有该源及要素状态。
            map.setFeatureState({ source: 'overlay', id: 0 }, { selected: true });
            map.removeLayer('overlay');
            expect(map.getLayer('overlay')).toBeUndefined();
            expect(map.querySourceFeatures('overlay')).toHaveLength(2);
            expect(() => map.removeSource('overlay')).toThrowError(
                expect.objectContaining({ code: GeoForgeErrorCode.CONFIG_INVALID_ID }));
            pass.draw.mockClear();
            render();
            expect(pass.draw.mock.calls).toEqual([[6, 3], [6, 3]]);
            expect(await map.queryRenderedFeatures(middle)).toMatchObject([
                { _layerId: 'sibling', _sourceId: 'overlay', id: 0, _state: { selected: true } },
                { _layerId: 'poi', _sourceId: 'places', id: 0 },
            ]);

            // 最后一个引用移除后清理数据和状态，允许使用原 ID 再次注册。
            map.removeLayer('sibling');
            expect(map.getSource('overlay')).toBeUndefined();
            map.addLayer({ id: 'overlay', type: 'circle', source: { type: 'geojson', data: points } });
            await vi.waitFor(() => {
                expect(map.scene.layers.get('overlay')?.isLoaded).toBe(true);
                expect(map.querySourceFeatures('overlay')).toHaveLength(2);
            });
            expect(map.getFeatureState({ source: 'overlay', id: 0 })).toEqual({});
            render();
            expect((await map.queryRenderedFeatures(middle)).map(f => f._layerId)).toEqual(['overlay', 'poi']);
        } finally { map.remove(); }
    });

    it('同源图层按绘制逆序命中，排序、可见性、属性、过滤和删除均影响下一帧', async () => {
        const { map, render, pass, worker } = createScene(tilted);
        try {
            map.addLayer({ id: 'parks', type: 'circle', source: 'places', filter: ['==', ['get', 'kind'], 'park'] });
            await map.ready();
            render();
            expect(worker.received).toHaveBeenCalledOnce();
            expect(pass.draw.mock.calls).toEqual([[6, 3], [6, 2]]);
            expect((await map.queryRenderedFeatures(middle)).map(f => f._layerId)).toEqual(['parks', 'poi']);
            expect(await map.queryRenderedFeatures(middle, { layers: ['poi'] })).toMatchObject([{ _layerId: 'poi' }]);
            expect(await map.queryRenderedFeatures(middle, { filter: ['==', ['get', 'kind'], 'lake'] })).toEqual([]);

            // 只变更图层顺序和过滤，不改变底层源记录。
            map.moveLayer('parks', 'poi');
            render();
            expect((await map.queryRenderedFeatures(middle)).map(f => f._layerId)).toEqual(['poi', 'parks']);
            map.setFilter('poi', ['==', ['get', 'kind'], 'lake']);
            const lake = map.project(north);
            render();
            expect(await map.queryRenderedFeatures(middle)).toMatchObject([{ _layerId: 'parks' }]);
            expect(await map.queryRenderedFeatures(lake)).toMatchObject([{ id: 'a', _layerId: 'poi' }]);

            // 样式切换从可见到不可见时也必须剔除上一帧的命中。
            map.setLayerVisibility('parks', false);
            map.setLayoutProperty('poi', 'visibility', 'none');
            pass.draw.mockClear();
            render();
            expect(pass.draw).not.toHaveBeenCalled();
            expect(await map.queryRenderedFeatures()).toEqual([]);
            expect(map.querySourceFeatures('places')).toHaveLength(2);
            map.setLayerVisibility('parks', true);
            map.setLayoutProperty('poi', 'visibility', 'visible');
            map.setPaintProperty('poi', 'circle-radius', 20);
            render();
            expect(await map.queryRenderedFeatures([lake[0] + 17, lake[1]])).toMatchObject([{ id: 'a' }]);
            expect(await map.queryRenderedFeatures(middle)).toMatchObject([{ id: 0 }]);

            map.removeLayer('parks');
            map.removeLayer('poi');
            render();
            expect(map.scene.layers.size).toBe(0);
            expect(await map.queryRenderedFeatures()).toEqual([]);
            map.removeSource('places');
            expect(map.getSource('places')).toBeUndefined();
        } finally { map.remove(); }
    });

    it('在多点图层按实际子点派发 click，空白处不消耗 once，off 不影响其他层', async () => {
        const { map, canvas, render } = createScene(tilted);
        const clicks = vi.fn<(event: MapMouseEvent) => void>();
        const first = vi.fn<(event: MapMouseEvent) => void>();
        const lake = vi.fn<(event: MapMouseEvent) => void>();
        const anyClick = vi.fn();
        try {
            map.addLayer({ id: 'lakes', type: 'circle', source: 'places', filter: ['==', ['get', 'kind'], 'lake'] });
            await map.ready();
            render();
            map.on('click', anyClick);
            map.on('click', 'poi', clicks);
            map.once('click', 'poi', first);
            map.on('click', 'lakes', lake);

            // 首个空白点击只应进入普通事件，后续中心点击才消费一次性图层监听。
            pointer(canvas, 'click', 20, 20);
            pointer(canvas, 'click', ...middle);
            await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
            expect(clicks).toHaveBeenCalledOnce();
            expect(lake).not.toHaveBeenCalled();
            const picked = first.mock.calls[0][0].features;
            expect(picked).toMatchObject([{
                featureId: 0, layerId: 'poi', sourceId: 'places', coordinates: center,
                screenPosition: middle, properties: { kind: 'park' },
            }]);
            expect(picked![0].depth).toBeGreaterThan(0);
            expect(picked![0].depth).toBeLessThan(1);
            if (!tilted) expect(picked![0].depth).toBeCloseTo(0.5, 6);

            // 同一个 MultiPoint 的另一端不能复用第一条命中坐标。
            const right = map.project(east);
            pointer(canvas, 'click', ...right);
            await vi.waitFor(() => expect(clicks).toHaveBeenCalledTimes(2));
            expect(clicks.mock.calls[1][0].features).toMatchObject([{
                featureId: 0, coordinates: east, screenPosition: right,
            }]);
            map.off('click', 'poi', clicks);
            pointer(canvas, 'click', ...map.project(north));
            await vi.waitFor(() => expect(lake).toHaveBeenCalledOnce());
            expect(lake.mock.calls[0][0].features).toMatchObject([{ featureId: 'a', layerId: 'lakes' }]);
            expect(first).toHaveBeenCalledOnce();
            expect(clicks).toHaveBeenCalledTimes(2);
            expect(anyClick).toHaveBeenCalledTimes(4);
        } finally { map.remove(); }
    });

    it('同一回调分图层注销，点击回调重新订阅只对下一次事件有效', async () => {
        const { map, canvas, render } = createScene(tilted);
        const shared = vi.fn<(event: MapMouseEvent) => void>();
        const persistent = vi.fn();
        const repeat = vi.fn<(event: MapMouseEvent) => void>(() => {
            // 限制一次重订阅，避免错误实现导致无限派发。
            if (repeat.mock.calls.length === 1) map.once('click', 'poi', repeat);
        });
        try {
            map.addLayer({ id: 'copy', type: 'circle', source: 'places' });
            await map.ready();
            render();
            map.once('click', 'poi', shared).once('click', 'copy', shared);
            map.off('click', 'poi', shared);
            map.on('click', 'poi', persistent).once('click', 'poi', repeat);
            pointer(canvas, 'click', ...middle);
            expect(shared).toHaveBeenCalledOnce();
            expect(shared.mock.calls[0][0].features).toMatchObject([{ layerId: 'copy' }]);
            expect(repeat).toHaveBeenCalledOnce();

            pointer(canvas, 'click', ...middle);
            expect(repeat).toHaveBeenCalledTimes(2);
            map.off('click', 'poi');
            pointer(canvas, 'click', ...middle);
            expect(persistent).toHaveBeenCalledTimes(2);
            expect(shared).toHaveBeenCalledOnce();
        } finally { map.remove(); }
    });

    it('要素状态按来源与 ID 区分，查询副本不会污染源数据或下一次命中', async () => {
        const { map, render } = createScene(tilted);
        const key = { source: 'places', id: 0 };
        try {
            await map.ready();
            map.setFeatureState(key, { selected: true, rank: 4 });
            map.setFeatureState(key, { rank: 5 });
            render();
            const hit = await map.queryRenderedFeatures(middle);
            expect(hit).toMatchObject([{ id: 0, _state: { selected: true, rank: 5 } }]);
            expect(map.getFeatureState({ ...key, id: 'a' })).toEqual({});
            hit[0].properties.kind = 'changed';
            hit[0]._state!.selected = false;
            expect(map.getFeatureState(key)).toEqual({ selected: true, rank: 5 });
            expect(map.querySourceFeatures('places')[0].properties.kind).toBe('park');

            map.removeFeatureState(key, 'rank');
            render();
            const [next] = await map.queryRenderedFeatures(middle);
            expect(next._state).toEqual({ selected: true });
            expect(next.properties.kind).toBe('park');
            map.removeFeatureState(key);
            expect(map.getFeatureState(key)).toEqual({});
        } finally { map.remove(); }
    });

    it('点击回调修改嵌套对象和数组不应污染源、同源图层或后续查询', async () => {
        const { map, canvas, render } = createScene(tilted, undefined, 'empty');
        const original = { district: { name: 'West' }, tags: ['park', 'river'] };
        const received = vi.fn<(event: MapMouseEvent) => void>();
        const changed = vi.fn<(properties: typeof original) => void>();
        try {
            map.addSource('places', { type: 'geojson', data: {
                type: 'Feature', id: 0, properties: original, geometry: { type: 'Point', coordinates: center },
            } });
            map.addLayer({ id: 'base', type: 'circle', source: 'places' });
            map.addLayer({ id: 'top', type: 'circle', source: 'places' });
            await map.ready();
            render();

            // 顶层回调先执行，读取同一要素的底层回调应得到独立的 JSON 快照。
            map.on('click', 'top', event => {
                const attributes = event.features?.[0].properties as typeof original;
                attributes.district.name = 'East';
                attributes.tags.push('added');
                changed(attributes);
            });
            map.on('click', 'base', received);
            pointer(canvas, 'click', ...middle);
            expect(changed).toHaveBeenCalledExactlyOnceWith({ district: { name: 'East' }, tags: ['park', 'river', 'added'] });
            expect(received).toHaveBeenCalledOnce();
            expect.soft(received.mock.calls[0][0].features?.[0].properties).toEqual(original);
            expect.soft(map.querySourceFeatures('places')[0].properties).toEqual(original);
            expect((await map.queryRenderedFeatures(middle)).map(f => f.properties)).toEqual([original, original]);
        } finally { map.remove(); }
    });

    describe('搜索定位', () => {
        const flightMs = 1_200;
        const markerMs = 5_000;

        /**
         * 只接管超时和相机时间，地图仍通过真实 Worker 分发器解析并逐帧执行飞行。
         * @returns 已绑定导航的地图及资源释放方法
         * @example const scene = await navigationScene()
         */
        async function navigationScene() {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
            const scene = createScene(tilted, undefined, 'empty');
            const { map } = scene;
            try {
                await map.ready();
                const navigation = createSearchNavigation(map, () => height);
                /** 清理计时器、定位标记和地图。@returns 无 @example scene.dispose() */
                function dispose(): void {
                    navigation.dispose();
                    map.remove();
                }
                return { ...scene, navigation, dispose };
            } catch (cause) {
                map.remove();
                throw cause;
            }
        }

        afterEach(() => vi.useRealTimers());

        it('定位飞行结束后中心命中临时圆点，满五秒同时移除图层和内联源', async () => {
            const { map, worker, navigation, render, pass, dispose } = await navigationScene();
            try {
                navigation.locate(east, 15);
                const [id] = map.scene.layers.keys();
                expect(map.scene.layers.size).toBe(1);
                expect(map.getLayer(id)).toMatchObject({ type: 'circle', paint: {
                    'circle-radius': 8, 'circle-color': '#1479ff', 'circle-stroke-width': 2, 'circle-stroke-color': '#fff',
                } });
                expect(map.isMoving()).toBe(true);
                await map.whenSourceReady(id);
                expect(worker.received.mock.calls).toEqual([['geojson-parse']]);
                expect(map.querySourceFeatures(id)).toMatchObject([{ geometry: { type: 'Point', coordinates: east } }]);

                // 第一轮帧回调推进相机，下一轮才会以终点视图重新提交圆点。
                await vi.advanceTimersByTimeAsync(flightMs);
                render();
                expect(map.isMoving()).toBe(false);
                expect(map.getCenter()[0]).toBeCloseTo(east[0], 8);
                expect(map.getCenter()[1]).toBeCloseTo(east[1], 8);
                expect(map.getZoom()).toBe(15);
                pass.draw.mockClear();
                render();
                expect(pass.draw.mock.calls).toEqual([[6, 1]]);
                expect(await map.queryRenderedFeatures(middle)).toMatchObject([
                    { _layerId: id, _sourceId: id, geometry: { type: 'Point', coordinates: east } },
                ]);

                await vi.advanceTimersByTimeAsync(markerMs - flightMs - 1);
                expect(map.getLayer(id)).toBeDefined();
                await vi.advanceTimersByTimeAsync(1);
                expect(map.getLayer(id)).toBeUndefined();
                expect(map.getSource(id)).toBeUndefined();
                pass.draw.mockClear();
                render();
                expect(pass.draw).not.toHaveBeenCalled();
                expect(await map.queryRenderedFeatures(middle)).toEqual([]);
            } finally { dispose(); }
        });

        it('重定位避让已有源和图层，越界纬度保留当前结果，释放后禁止再次定位', async () => {
            const { map, navigation, render, dispose } = await navigationScene();
            try {
                // 同名源与背景层都属于应用，生命周期不受定位会话管理。
                const sourceId = 'search-location-1';
                const layerId = 'search-location-2';
                map.addSource(sourceId, { type: 'geojson', data: points });
                map.addLayer({ id: layerId, type: 'background' });
                navigation.locate(east, 15);
                const [first] = map.scene.layers.keys();
                expect([sourceId, layerId]).not.toContain(first);
                await map.whenSourceReady(first);

                // 相机尚未结束第一次飞行就发起第二次定位，旧定时器不可清除新结果。
                const elapsed = 1_000;
                await vi.advanceTimersByTimeAsync(elapsed);
                render();
                navigation.locate(north, 15);
                const [second] = map.scene.layers.keys();
                expect(second).not.toBe(first);
                expect(map.getLayer(first)).toBeUndefined();
                expect(map.getSource(first)).toBeUndefined();
                await map.whenSourceReady(second);
                for (const latitude of [-86, 86]) {
                    expect(() => navigation.locate([east[0], latitude], 15)).toThrowError(
                        expect.objectContaining({ code: CoreErrors.INVALID_PROJECTION }));
                }
                await vi.advanceTimersByTimeAsync(markerMs - elapsed);
                render();
                render();
                expect(await map.queryRenderedFeatures(middle)).toMatchObject([
                    { _layerId: second, geometry: { coordinates: north } },
                ]);

                navigation.dispose();
                expect(map.getLayer(second)).toBeUndefined();
                expect(map.getSource(second)).toBeUndefined();
                expect(() => navigation.locate(center, 15)).toThrowError(
                    expect.objectContaining({ code: CoreErrors.RESOURCE_DESTROYED }));
                await vi.advanceTimersByTimeAsync(markerMs);
                expect(map.querySourceFeatures(sourceId)).toHaveLength(2);
                expect(map.getLayer(layerId)).toMatchObject({ type: 'background' });
            } finally { dispose(); }
        });

        it.each(['timeout', 'dispose'])('用户移除标记并同名重建，%s 不得误删新实例', async end => {
            const { map, navigation, render, dispose } = await navigationScene();
            try {
                navigation.locate(center, 15);
                const [id] = map.scene.layers.keys();
                const marker = map.scene.layers.get(id);
                await map.whenSourceReady(id);
                map.removeLayer(id);
                expect(map.getSource(id)).toBeUndefined();

                // 同名的新实例由应用持有，过期回调须校验实例身份。
                map.addLayer({ id, type: 'circle', source: { type: 'geojson', data: points } });
                await map.whenSourceReady(id);
                const replacement = map.scene.layers.get(id);
                expect(replacement).not.toBe(marker);
                if (end === 'dispose') navigation.dispose();
                await vi.advanceTimersByTimeAsync(markerMs);
                expect(map.scene.layers.get(id)).toBe(replacement);
                expect(map.querySourceFeatures(id)).toHaveLength(2);
                render();
                render();
                expect(await map.queryRenderedFeatures(middle)).toMatchObject([{ id: 0, _layerId: id }]);
            } finally { dispose(); }
        });
    });
});
