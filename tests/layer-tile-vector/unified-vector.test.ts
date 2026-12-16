import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnifiedVectorTiles } from '../../src/packages/layer-tile-vector/src/index.ts';
import type { Feature } from '../../src/packages/core/src/types/index.ts';

/** One center point with native ID 7 on source-layer s.
 * @returns Independent response body.
 * @example vector()
 */
function vector():Response {
  return new Response(Uint8Array.of(26,18,10,1,115,18,9,8,7,24,1,34,3,9,16,16,40,16,120,2));
}
const options = {url:'https://tiles.example/{z}/{x}/{y}.mvt',sourceLayer:'s'};
afterEach(() => vi.unstubAllGlobals());

describe('UnifiedVectorTiles', () => {
  it('deduplicates repeated worlds and keeps overzoomed features in the same source', async () => {
    const get = vi.fn(async () => vector());
    vi.stubGlobal('fetch',get);
    const changed = vi.fn(), fail = vi.fn();
    const source = new UnifiedVectorTiles({...options,maxzoom:0},changed,fail);
    try {
      source.update(180,0,0,900,512);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      expect(changed).toHaveBeenCalledWith([expect.objectContaining({id:7,geometry:{type:'Point',coordinates:[0,0]}})]);
      source.update(-179,0,16,900,512);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledTimes(1);
      expect(fail).not.toHaveBeenCalled();
      source.update(-179,0,16,0,0);
      expect(changed).toHaveBeenLastCalledWith([]);
      source.update(-179,0,16,900,512);
      expect(get).toHaveBeenCalledTimes(1);
    } finally { source.destroy(); }
  });

  it('retains one parent while visible children are pending, then promotes them atomically', async () => {
    const gate = Promise.withResolvers<void>();
    vi.stubGlobal('fetch',vi.fn(async (url:string) => {
      if (url.endsWith('/1/1/1.mvt')) await gate.promise;
      return vector();
    }));
    const counts:number[] = [];
    const source = new UnifiedVectorTiles(options,(items:Feature[])=>counts.push(items.length),vi.fn());
    try {
      source.update(0,0,0,300,300);
      await vi.waitFor(() => expect(counts).toEqual([1]));
      source.update(0,0,1,300,300);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
      expect(counts).toEqual([1]);
      gate.resolve();
      await vi.waitFor(() => expect(counts).toEqual([1,4]));
      source.update(0,0,0,300,300);
      expect(counts).toEqual([1,4,1]);
      expect(fetch).toHaveBeenCalledTimes(5);
    } finally { gate.resolve(); source.destroy(); }
  });

  it('cancels in-flight requests at destruction and reports corrupt content only once', async () => {
    const changed = vi.fn(), fail = vi.fn();
    const gate = Promise.withResolvers<Response>();
    const get = vi.fn(async (_url:string,_init:RequestInit) => gate.promise);
    vi.stubGlobal('fetch',get);
    const source = new UnifiedVectorTiles(options,changed,fail);
    source.update(0,0,0,200,200);
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    source.destroy();
    source.destroy();
    expect(get.mock.calls[0][1].signal?.aborted).toBe(true);
    gate.resolve(vector());
    await gate.promise;
    expect(changed).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();

    vi.stubGlobal('fetch',vi.fn(async () => new Response(Uint8Array.of(26,64))));
    const bad = new UnifiedVectorTiles(options,changed,fail);
    try {
      bad.update(0,0,0,200,200);
      await vi.waitFor(() => expect(fail).toHaveBeenCalledTimes(1));
      bad.update(0,0,0,200,200);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(changed).not.toHaveBeenCalled();
    } finally { bad.destroy(); }
  });
  it('rejects invalid templates and viewports', () => {
    expect(() => new UnifiedVectorTiles({url:'/xyz'},vi.fn(),vi.fn())).toThrow();
    const source = new UnifiedVectorTiles(options,vi.fn(),vi.fn());
    try { expect(() => source.update(0,NaN,1,400,400)).toThrow(); }
    finally { source.destroy(); }
  });
});
