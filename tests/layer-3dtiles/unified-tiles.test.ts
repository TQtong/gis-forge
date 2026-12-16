import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnifiedTileset } from '../../src/packages/layer-3dtiles/src/index.ts';
import type { Feature } from '../../src/packages/core/src/types/index.ts';

const url = 'https://tiles.example/campus/tileset.json';
const sphere = {sphere:[0,0,0,50]};
const identity = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const origin = [...identity];
origin[12] = 6378137;
afterEach(() => vi.unstubAllGlobals());

/** Build a GLB containing a single unindexed roof triangle in Y-up metres.
 * @returns Binary model body.
 * @example roof()
 */
function roof():Response {
  const doc = {asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{byteLength:36}],
    bufferViews:[{buffer:0,byteLength:36}],accessors:[{bufferView:0,type:'VEC3',componentType:5126,count:3}]};
  const text = new TextEncoder().encode(JSON.stringify(doc));
  const n = Math.ceil(text.length/4)*4;
  const body = new ArrayBuffer(n+64);
  new Uint32Array(body,0,5).set([0x46546c67,2,body.byteLength,n,0x4e4f534a]);
  new Uint8Array(body,20,n).fill(32).set(text);
  new Uint32Array(body,20+n,2).set([36,0x004e4942]);
  new Float32Array(body,28+n,9).set([0,0,0, 0,0,10, 0,10,0]);
  return new Response(body);
}

/** Lift a local frame by a known number of metres at the equator.
 * @param metres Height above the reference ellipsoid.
 * @returns Translation matrix.
 * @example lift(40)
 */
function lift(metres:number):number[] {
  const transform = [...identity];
  transform[12] = metres;
  return transform;
}

/** Extract the first vertex altitude for independent placement assertions.
 * @param items Decoded features.
 * @returns Height in metres for each draw.
 * @example altitudes(features)
 */
function altitudes(items:Feature[]):number[] {
  return items.map(({geometry:g}) => g.type === 'MultiPolygon' ? g.coordinates[0][0][0][2] ?? NaN : NaN);
}

describe('explicit 3D Tiles streaming', () => {
  it('keeps the parent visible through asynchronous REPLACE, reuses on zoom-out and culls distant models', async () => {
    const root = {transform:origin, geometricError:100, boundingVolume:sphere, content:{uri:'coarse.glb'},
      children:[{transform:lift(12),geometricError:0,boundingVolume:sphere,content:{uri:'fine.glb'}}]};
    const wait = Promise.withResolvers<void>();
    const get = vi.fn(async (uri:string) => {
      if (uri === url) return Response.json({root});
      if (uri.endsWith('/fine.glb')) await wait.promise;
      return roof();
    });
    vi.stubGlobal('fetch',get);
    const heights:number[][] = [];
    const fail = vi.fn();
    const tiles = new UnifiedTileset({url},items=>heights.push(altitudes(items)),fail);
    try {
      tiles.update(0,0,9,800,600);
      await vi.waitFor(() => expect(heights).toEqual([[0]]));
      expect(get).toHaveBeenCalledTimes(2);
      tiles.update(0,0,16,800,600);
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(3));
      expect(heights).toEqual([[0]]);
      wait.resolve();
      await vi.waitFor(() => expect(heights).toEqual([[0],[12]]));
      tiles.update(0,0,9,800,600);
      tiles.update(80,0,16,800,600);
      tiles.update(0,0,16,800,600);
      expect(heights).toEqual([[0],[12],[0],[],[12]]);
      expect(get).toHaveBeenCalledTimes(3);
      expect(fail).not.toHaveBeenCalled();
    } finally { wait.resolve(); tiles.destroy(); }
  });

  it('resolves external documents, inherited ADD and cumulative transforms', async () => {
    const root = {transform:origin, geometricError:100, boundingVolume:sphere,refine:'ADD',
      content:{url:'base.glb'}, children:[{boundingVolume:sphere,transform:lift(5),geometricError:0,
        content:{uri:'nested/index.json?rev=2'}}]};
    const nested = {transform:lift(3),geometricError:0,
      boundingVolume:{box:[0,0,0,40,0,0,0,40,0,0,0,20]},content:{uri:'roof.glb'}};
    const get = vi.fn(async (uri:string) => {
      if (uri === url) return Response.json({root});
      if (uri.endsWith('nested/index.json?rev=2')) return Response.json({root:nested});
      return roof();
    });
    vi.stubGlobal('fetch',get);
    const heights:number[][] = [];
    const source = new UnifiedTileset({url},items=>heights.push(altitudes(items)),vi.fn());
    try {
      source.update(0,0,16,600,900);
      await vi.waitFor(() => expect(heights.at(-1)).toEqual([0,8]));
      expect(get.mock.calls.map(c=>c[0])).toContain('https://tiles.example/campus/nested/roof.glb');
    } finally { source.destroy(); }
  });

  it('handles a region spanning the date line and does not apply its model transform twice', async () => {
    const root = {transform:origin,geometricError:0,boundingVolume:{sphere:[0,0,0,14000000]},
      children:[{geometricError:0,boundingVolume:sphere,content:{uri:'west.glb'}},
        {geometricError:0,boundingVolume:{region:[3.1415,-0.0001,-3.1415,0.0001,0,8]},content:{uri:'roof.glb'}}]};
    const get = vi.fn(async (uri:string)=>uri===url ? Response.json({root}) : roof());
    vi.stubGlobal('fetch',get);
    const changed = vi.fn();
    const source = new UnifiedTileset({url},changed,vi.fn());
    try {
      source.update(0,0,15,600,900);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      expect(get.mock.calls.map(c=>c[0])).toEqual([url,'https://tiles.example/campus/west.glb']);
      source.update(179.999,0,15,600,900);
      await vi.waitFor(() => expect(get.mock.calls.map(c=>c[0])).toContain('https://tiles.example/campus/roof.glb'));
    } finally { source.destroy(); }
  });

  it('rejects malformed trees and aborts a pending manifest on destruction', async () => {
    const fail = vi.fn(), changed = vi.fn();
    expect(() => new UnifiedTileset({url,maximumScreenSpaceError:0},changed,fail)).toThrow();
    vi.stubGlobal('fetch',vi.fn(async ()=>Response.json({root:{geometricError:0,boundingVolume:{sphere:[0,1]}}})));
    const bad = new UnifiedTileset({url},changed,fail);
    try {
      bad.update(0,0,15,600,900);
      await vi.waitFor(() => expect(fail).toHaveBeenCalledWith(expect.objectContaining({code:'DATA_TILE_DECODE'})));
    } finally { bad.destroy(); }
    const pending = Promise.withResolvers<Response>();
    const get = vi.fn((_url:string,_options:RequestInit)=>pending.promise);
    vi.stubGlobal('fetch',get);
    const source = new UnifiedTileset({url},changed,fail);
    source.update(0,0,15,600,900);
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    source.destroy(); source.destroy();
    pending.resolve(Response.json({}));
    expect(get.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledTimes(1);
  });
});
