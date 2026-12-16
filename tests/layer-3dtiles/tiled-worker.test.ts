import { describe, expect, it } from 'vitest';
import { createWorkerPool } from '../../src/packages/runtime/src/worker-pool.ts';
import { decodeTiledGeometry } from '../../src/packages/runtime/src/tiled-geometry.ts';
import { create } from '../../src/packages/core/src/math/mat4d.ts';
import type { Feature } from '../../src/packages/core/src/types/index.ts';

/** Construct a real interleaved GLB with indexed triangle and node hierarchy.
 * @param corrupt Test a bad accessor or cyclic hierarchy.
 * @returns GLB bytes.
 * @example fixtureGLB('bounds')
 */
export function fixtureGLB(corrupt = ''): ArrayBuffer {
  const doc = {asset:{version:'2.0'}, scene:0, scenes:[{nodes:[0]}],
    nodes:[{children:[1],translation:[1,0,0]}, {mesh:0,children:corrupt === 'cycle' ? [0] : []}],
    meshes:[{name:'roof',primitives:[{attributes:{POSITION:0},indices:1,material:0}]}],
    materials:[{pbrMetallicRoughness:{baseColorFactor:[1,0,0,1]}}],
    buffers:[{byteLength:56}], bufferViews:[{buffer:0,byteLength:48,byteStride:16},
      {buffer:0,byteOffset:48,byteLength:6}],
    accessors:[{bufferView:0,type:'VEC3',componentType:5126,count:corrupt === 'bounds' ? 4 : 3},
      {bufferView:1,type:'SCALAR',componentType:5123,count:3}]};
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const n = Math.ceil(json.length / 4) * 4;
  const buffer = new ArrayBuffer(28 + n + 56);
  new Uint32Array(buffer,0,5).set([0x46546c67,2,buffer.byteLength,n,0x4e4f534a]);
  new Uint8Array(buffer,20,n).fill(32).set(json);
  new Uint32Array(buffer,20+n,2).set([56,0x004e4942]);
  new Float32Array(buffer,28+n,12).set([0,0,0,99, 0,10,0,99, 0,0,10,99]);
  new Uint16Array(buffer,28+n+48,3).set([0,1,corrupt === 'index' ? 3 : 2]);
  return buffer;
}

/** Embed a GLB in a standard b3dm including an ECEF offset and batch properties.
 * @returns b3dm body.
 * @example b3dm()
 */
function b3dm(): ArrayBuffer {
  const glb = fixtureGLB();
  const feature = new TextEncoder().encode('{"RTC_CENTER":[6378137,0,0],"BATCH_LENGTH":1}'.padEnd(52));
  const batch = new TextEncoder().encode('{"name":["Dock"]}'.padEnd(24));
  const buffer = new ArrayBuffer(104 + glb.byteLength);
  new Uint32Array(buffer,0,7).set([0x6d643362,1,buffer.byteLength,feature.length,0,batch.length,0]);
  new Uint8Array(buffer,28).set(feature);
  new Uint8Array(buffer,80).set(batch);
  new Uint8Array(buffer,104).set(new Uint8Array(glb));
  return buffer;
}

describe('3D Tiles worker', () => {
  it('transfers an interleaved b3dm into georeferenced material triangles', async () => {
    const pool = createWorkerPool();
    await pool.initialize({workerCount:1,taskTimeout:1000,maxQueueSize:2});
    try {
      const buffer = b3dm();
      const {output} = await pool.submit<unknown, Feature[]>({type:'tiles3d-bvh',id:'dock',priority:1,
        input:{buffer,key:'dock'},transferables:[buffer]});
      expect(buffer.byteLength).toBe(0);
      expect(output).toHaveLength(1);
      expect(output[0].properties).toMatchObject({name:'Dock',color:'#ff0000ff'});
      const g = output[0].geometry;
      expect(g.type).toBe('MultiPolygon');
      if (g.type === 'MultiPolygon') {
        const [a,b,c,d] = g.coordinates[0][0];
        expect(a).toEqual([0,0,1]);
        expect(d).toEqual(a);
        expect(b[1]).toBeCloseTo(0.000090437,8);
        expect(c[0]).toBeCloseTo(-0.000089832,8);
      }
    } finally { pool.terminate(); }
  });

  it('respects Z-up and fractional ECEF translation on raw GLB', () => {
    const transform = create();
    transform[12] = 6378137.025;
    const g = decodeTiledGeometry('tiles3d-bvh',{buffer:fixtureGLB(),transform,axis:'Z'})[0].geometry;
    expect(g.type).toBe('MultiPolygon');
    if (g.type === 'MultiPolygon') {
      expect(g.coordinates[0][0][0][2]).toBeCloseTo(1.025,7);
      expect(g.coordinates[0][0][1][0]).toBeGreaterThan(0);
    }
  });

  it.each(['cycle','bounds','index','empty'])('rejects %s input', caseName => {
    const transform = create();
    transform[12] = 6378137;
    const buffer = caseName === 'empty' ? new ArrayBuffer(0) : fixtureGLB(caseName);
    expect(() => decodeTiledGeometry('tiles3d-bvh',{buffer,transform}))
      .toThrowError(expect.objectContaining({code:'DATA_TILE_DECODE'}));
  });
});
