import { afterEach, describe, expect, it, vi } from 'vitest';
import { Map2D } from '../../src/packages/preset-2d/src/map-2d.ts';
import { Map25D } from '../../src/packages/preset-25d/src/map-25d.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe.each([['Map2D', Map2D], ['Map25D', Map25D]] as const)('%s WebGPU readiness', (_name, MapClass) => {
    it.each(['unsupported', 'adapter', 'device', 'context', 'configuration', 'raf'])(
        'rejects once and releases partial resources at %s', async stage => {
            const container = planarContainer(1024, 512);
            const destroy = vi.fn();
            const device = Object.assign(new EventTarget(), {lost: Promise.withResolvers<GPUDeviceLostInfo>().promise, destroy});
            const failure = new DOMException('GPU unavailable');
            const requestDevice = vi.fn(async () => {
                if (stage === 'device') throw failure;
                return device;
            });
            const requestAdapter = vi.fn(async () => stage === 'adapter' ? null : { requestDevice });
            vi.stubGlobal('navigator', stage === 'unsupported' ? {} : {gpu: {
                requestAdapter, getPreferredCanvasFormat: () => 'bgra8unorm',
            }});
            if (stage === 'raf') vi.stubGlobal('requestAnimationFrame', () => { throw failure; });

            const map = new MapClass({container});
            const unconfigure = vi.fn();
            const configure = vi.fn(() => { if (stage === 'configuration') throw failure; });
            Object.assign(map.getCanvas(), {getContext: () => stage === 'context' ? null : { configure, unconfigure }});
            const ready = vi.fn(), error = vi.fn();
            map.on('load', ready).on('idle', ready).on('error', error);
            await expect(map.ready()).rejects.toMatchObject({name: 'GeoForgeError'});
            expect(ready).not.toHaveBeenCalled();
            expect(error).toHaveBeenCalledTimes(1);
            await expect(map.ready()).rejects.toBe(error.mock.calls[0][0].error);
            expect(map.loaded()).toBe(false);
            expect(map.scheduler.isRunning).toBe(false);
            expect(map.renderer.device).toBeNull();
            expect(map.renderer.context).toBeNull();
            map.remove();
            expect(destroy).toHaveBeenCalledTimes(['context', 'configuration', 'raf'].includes(stage) ? 1 : 0);
            expect(unconfigure).toHaveBeenCalledTimes(['configuration', 'raf'].includes(stage) ? 1 : 0);
            if (stage === 'adapter') expect(requestAdapter).toHaveBeenCalledTimes(3);
        },
    );

    it('disposes a late device and never emits readiness after removal', async () => {
        const container = planarContainer(1024, 512);
        const incoming = Promise.withResolvers<GPUDevice>();
        const requested = Promise.withResolvers<void>();
        vi.stubGlobal('navigator', {gpu: {requestAdapter: async () => ({
            requestDevice: () => { requested.resolve(); return incoming.promise; },
        })}});
        const map = new MapClass({container});
        const onLoad = vi.fn();
        map.on('load', onLoad);
        await requested.promise;
        map.remove();
        const destroy = vi.fn();
        incoming.resolve({destroy} as unknown as GPUDevice);
        await expect(map.ready()).rejects.toMatchObject({ code: 'MAP_DESTROYED' });
        expect(destroy).toHaveBeenCalledOnce();
        expect(onLoad).not.toHaveBeenCalled();
        expect(requestAnimationFrame).not.toHaveBeenCalled();
    });

    it('stops the scheduler and reports an unexpected device loss exactly once', async () => {
        const container = planarContainer(1024, 512);
        const lost = Promise.withResolvers<GPUDeviceLostInfo>();
        const destroy = vi.fn();
        const device = Object.assign(new EventTarget(), { lost: lost.promise, destroy });
        vi.stubGlobal('navigator', { gpu: {
            getPreferredCanvasFormat: () => 'bgra8unorm',
            requestAdapter: async () => ({ requestDevice: async () => device }),
        } });
        const map = new MapClass({container});
        const error = vi.fn();
        map.on('error', error);
        await map.ready();
        lost.resolve({reason: 'unknown', message: 'lost in test'} as GPUDeviceLostInfo);
        await lost.promise;
        expect(map.loaded()).toBe(false);
        expect(map.scheduler.isRunning).toBe(false);
        expect(map.renderer.device).toBeNull();
        expect(error).toHaveBeenCalledOnce();
        expect(error.mock.calls[0][0].error.code).toEqual('GPU_DEVICE_LOST');
        map.remove();
        expect(destroy).toHaveBeenCalledOnce();
    });

    it('publishes success exactly once after scheduling a frame', async () => {
        const container = planarContainer(1024, 512);
        const map = new MapClass({container});
        const events: string[] = [];
        map.on('load', () => events.push('load-' + map.scheduler.isRunning));
        map.on('idle', () => events.push('idle'));
        await map.ready();
        expect(map.loaded()).toBe(true);
        expect(events).toEqual(['load-true', 'idle']);
        map.remove();
    });

    it('falls back to low-power adapter when high-performance requestDevice rejects', async () => {
        const container = planarContainer(1024, 512);
        const destroy = vi.fn();
        const device = Object.assign(new EventTarget(), {
            lost: Promise.withResolvers<GPUDeviceLostInfo>().promise,
            destroy,
        });
        const requestedOptions: GPURequestAdapterOptions[] = [];
        const requestAdapter = vi.fn(async (opts: GPURequestAdapterOptions = {}) => {
            requestedOptions.push(opts);
            if (opts.powerPreference === 'high-performance') {
                return {
                    requestDevice: vi.fn(async () => {
                        throw new DOMException('Discrete GPU busy', 'OperationError');
                    }),
                };
            }
            return {
                requestDevice: vi.fn(async () => device),
            };
        });
        vi.stubGlobal('navigator', {
            gpu: {
                requestAdapter,
                getPreferredCanvasFormat: () => 'bgra8unorm',
            },
        });
        const map = new MapClass({ container });
        try {
            await map.ready();
            expect(map.loaded()).toBe(true);
            expect(requestedOptions).toEqual([
                { powerPreference: 'high-performance' },
                { powerPreference: 'low-power' },
            ]);
        } finally {
            map.remove();
        }
        expect(destroy).toHaveBeenCalledOnce();
    });

    it('preserves failure stage and underlying cause details in bootstrap rejection message', async () => {
        const container = planarContainer(1024, 512);
        const cause = new DOMException('Device limit exceeded', 'OperationError');
        const requestAdapter = vi.fn(async () => ({
            requestDevice: vi.fn(async () => {
                throw cause;
            }),
        }));
        vi.stubGlobal('navigator', {
            gpu: {
                requestAdapter,
                getPreferredCanvasFormat: () => 'bgra8unorm',
            },
        });
        const map = new MapClass({ container });
        try {
            await expect(map.ready()).rejects.toMatchObject({
                name: 'GeoForgeError',
                context: {
                    stage: 'device',
                    causeCode: 'OperationError',
                    causeMessage: 'Device limit exceeded',
                },
                cause,
            });
            await expect(map.ready()).rejects.toThrow(/阶段: device.*OperationError.*Device limit exceeded/);
            expect(requestAdapter).toHaveBeenCalledTimes(3);
        } finally {
            map.remove();
        }
    });
});
