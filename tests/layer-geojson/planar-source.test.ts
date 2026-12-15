import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Map2D } from '../../src/packages/preset-2d/src/map-2d.ts';
import { handleWorkerMessage, type WorkerInboundMessage } from '../../src/packages/runtime/src/worker-entry.ts';
import { planarContainer } from '../fixtures/planar-dom.ts';

const point = { type: 'Feature', id: 0, properties: { kind: 'station' },
    geometry: { type: 'Point', coordinates: [116.3974,39.9093] } };

let map: Map2D;
beforeEach(() => {
    vi.stubGlobal('Worker', class {
        onmessage?: (event: {data: ReturnType<typeof handleWorkerMessage>}) => void;
        terminate = vi.fn();
        /** 保持异步回包时序。 @param message - 解析任务 @example worker.postMessage(request) */
        postMessage(message: WorkerInboundMessage): void {
            queueMicrotask(() => this.onmessage?.({data: handleWorkerMessage(message)}));
        }
    });

});
afterEach(() => { map?.remove(); vi.unstubAllGlobals(); });

it('loads source data before ready and preserves id 0, state and independent query copies', async () => {
    map = new Map2D({container: planarContainer(1024,512)});
    map.addSource('points', {type:'geojson', data:point});
    await map.ready();
    const found = map.querySourceFeatures('points');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({...point, _sourceId:'points'});
    found[0].properties.kind = 'other';
    map.setFeatureState({source:'points', id:0}, {selected:true});
    expect(map.querySourceFeatures('points', {filter:['==', ['get','kind'], 'station']})[0])
        .toMatchObject({_state:{selected:true}});
    expect(map.querySourceFeatures('points', {filter:['==', ['get','kind'], 'other']})).toEqual([]);
    expect(map.querySourceFeatures('points', {sourceLayer:'missing'})).toEqual([]);
    map.removeSource('points');
    expect(map.querySourceFeatures('points')).toEqual([]);
    map.addSource('points', {type:'geojson', data:point});
    await map.whenSourceReady('points');
    expect(map.getFeatureState({source:'points', id:0})).toEqual({});
});

it('shares a URL load, publishes completion and suppresses a removed generation', async () => {
    map = new Map2D({container: planarContainer(1024,512)});
    await map.ready();
    const late = Promise.withResolvers<Response>();
    const fetch = vi.fn().mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(new Response(JSON.stringify(point)));
    vi.stubGlobal('fetch', fetch);
    const data = vi.fn(), error = vi.fn();
    map.on('sourcedata', data).on('error',error);
    map.addSource('remote', {type:'geojson', data:'https://fixture.invalid/first'});
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const cancelled = map.whenSourceReady('remote');
    map.removeSource('remote');
    map.addSource('remote', {type:'geojson', data:'https://fixture.invalid/latest'});
    late.resolve(new Response(JSON.stringify({...point, id:1})));
    await expect(cancelled).rejects.toHaveProperty('name','AbortError');
    await Promise.all([map.whenSourceReady('remote'), map.whenSourceReady('remote')]);
    expect(map.querySourceFeatures('remote')[0].id).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
    expect(data).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({sourceId:'remote'}));
});

it('reports dynamic decode failure once without replacing it with successful empty data', async () => {
    map = new Map2D({container: planarContainer(1024,512)});
    await map.ready();
    const error = vi.fn();
    map.on('error', error);
    map.addSource('invalid', {type:'geojson', data:{type:'Point',coordinates:[120,91]}});
    await expect(map.whenSourceReady('invalid')).rejects.toMatchObject({code:'DATA_GEOJSON_PARSE'});
    expect(error).toHaveBeenCalledTimes(1);
    expect(map.querySourceFeatures('invalid')).toEqual([]);
    expect(map.loaded()).toBe(true);
});

it('rejects initial invalid data exactly once and never emits load', async () => {
    map = new Map2D({container: planarContainer(1024,512)});
    const error = vi.fn(), load = vi.fn();
    map.on('error', error).on('load', load);
    map.addSource('invalid', {type:'geojson', data:{type:'Point',coordinates:[120,91]}});
    await expect(map.ready()).rejects.toMatchObject({code:'DATA_GEOJSON_PARSE'});
    expect(error).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
    expect(map.loaded()).toBe(false);
});
