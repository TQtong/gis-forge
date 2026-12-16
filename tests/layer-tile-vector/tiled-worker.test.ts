import { describe, expect, it } from 'vitest';
import { createWorkerPool } from '../../src/packages/runtime/src/worker-pool.ts';
import { decodeTiledGeometry } from '../../src/packages/runtime/src/tiled-geometry.ts';
import type { Feature } from '../../src/packages/core/src/types/index.ts';

/** Encode a single real protobuf tile with extent 16 and a logical layer 's'.
 * @param kind Numeric geometry enum.
 * @param commands Zigzag geometry commands, each under 128.
 * @returns Serialized tile.
 * @example tile(1,[9,16,16])
 */
function tile(kind: number, commands: number[]): ArrayBuffer {
  const f = [8,7,24,kind,34,commands.length,...commands];
  const layer = [10,1,115,18,f.length,...f,40,16,120,2];
  return Uint8Array.of(26,layer.length,...layer).buffer;
}
const coord = {x:0,y:0,z:0};

describe('MVT worker', () => {
  it('transfers a tile and preserves its native ID and layer', async () => {
    const pool = createWorkerPool();
    await pool.initialize({workerCount:1,maxQueueSize:1,taskTimeout:1000});
    try {
      const buffer = tile(1,[9,16,16]);
      const response = await pool.submit<unknown,Feature[]>({id:'point',type:'mvt-decode',priority:0,
        input:{buffer,coord,sourceLayer:'s'},transferables:[buffer]});
      expect(response.output).toEqual([{type:'Feature',id:7,_tileCoord:coord,
        geometry:{type:'Point',coordinates:[0,0]},properties:{sourceLayer:'s'}}]);
      expect(buffer.byteLength).toBe(0);
    } finally { pool.terminate(); }
  });

  it('separates polygon rings, enclaves and disconnected parts', () => {
    const buffer = tile(3,[9,0,0,26,16,0,0,16,15,0,15,
      9,4,11,26,0,8,8,0,0,7,15, 9,8,16,26,8,0,0,8,7,0,15]);
    const g = decodeTiledGeometry('mvt-decode',{buffer,coord})[0].geometry;
    expect(g.type).toBe('MultiPolygon');
    if (g.type === 'MultiPolygon') {
      expect(g.coordinates.map(p => p.length)).toEqual([2,1]);
      expect(g.coordinates[0][0][0][0]).toBe(-180);
      expect(g.coordinates[0][0][0][1]).toBeCloseTo(85.05112878,7);
    }
  });

  it('retains multipart lines and returns no result for an unrelated layer or empty tile', () => {
    const buffer = tile(2,[9,0,0,10,16,16,9,4,4,10,4,4]);
    expect(decodeTiledGeometry('mvt-decode',{buffer,coord})[0].geometry.type).toBe('MultiLineString');
    expect(decodeTiledGeometry('mvt-decode',{buffer,coord,sourceLayer:'x'})).toEqual([]);
    expect(decodeTiledGeometry('mvt-decode',{buffer:new ArrayBuffer(0),coord})).toEqual([]);
  });

  it('rejects bad coordinates and truncated protobuf payloads', () => {
    expect(() => decodeTiledGeometry('mvt-decode',{buffer:tile(1,[9,0,0]),coord:{...coord,y:2}}))
      .toThrowError(expect.objectContaining({code:'DATA_TILE_DECODE'}));
    expect(() => decodeTiledGeometry('mvt-decode',{buffer:Uint8Array.of(26,64).buffer,coord}))
      .toThrowError(expect.objectContaining({code:'DATA_TILE_DECODE'}));
  });
});
