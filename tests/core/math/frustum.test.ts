import { describe, expect, it } from 'vitest';
import { extractPlanes, writeReversedFrustumPlanes, normalizePlane, containsPoint, intersectsSphere, intersectsBBox } from '../../../src/packages/core/src/math/frustum.ts';
import { perspectiveReversedZ } from '../../../src/packages/core/src/math/mat4d.ts';

/**
 * Independent scratch storage for a caller-owned finite frustum.
 * @returns Six disjoint planes.
 * @example const out = planes();
 */
function planes() { return Array.from({length:6},()=>new Float32Array(4)); }

describe('physical reversed frustum planes', () => {
  it('places near at index 4 and far at index 5 with inward unit normals', () => {
    const vp=perspectiveReversedZ(new Float64Array(16),Math.PI/2,1,2,10);
    const result=extractPlanes(vp);
    expect(Array.from(result[4])).toEqual([0,0,-1,-2]);
    expect(Array.from(result[5])).toEqual([0,0,1,10]);
    expect(containsPoint(result,new Float32Array([0,0,-5]))).toBe(true);
    expect(containsPoint(result,new Float32Array([0,0,-1]))).toBe(false);
    expect(containsPoint(result,new Float32Array([0,0,-11]))).toBe(false);
    expect(containsPoint(result,new Float32Array([6,0,-5]))).toBe(false);
  });

  it('extracts the same physical endpoints from a reversed orthographic matrix', () => {
    const vp=new Float64Array([0.5,0,0,0,0,0.25,0,0,0,0,0.125,0,0,0,1.25,1]);
    const result=extractPlanes(vp);
    expect(Array.from(result[4])).toEqual([0,0,-1,-2]);
    expect(Array.from(result[5])).toEqual([0,0,1,10]);
    expect(Array.from(result[0])).toEqual([1,0,0,2]);
    expect(Array.from(result[2])).toEqual([0,1,0,4]);
  });

  it('keeps distant sphere and box culling in world-distance units', () => {
    const vp=perspectiveReversedZ(new Float64Array(16),Math.PI/2,1,1,1e12);
    const result=extractPlanes(vp);
    expect(result[5][2]).toBe(1);
    const far=result[5][3];
    expect(intersectsSphere(result,new Float32Array([0,0,-far*1.01]),1e8)).toBe(false);
    expect(intersectsSphere(result,new Float32Array([0,0,-far*0.99]),1e8)).toBe(true);
    expect(intersectsBBox(result,{west:-1,south:-1,east:1,north:1,minAlt:-far*1.1,maxAlt:-far*1.01})).toBe(false);
  });

  it.each([1e-250,1e250])('is invariant under positive homogeneous scaling %s', scale => {
    const vp=perspectiveReversedZ(new Float64Array(16),Math.PI/2,1,2,10);
    const expected=extractPlanes(vp);
    for(let i=0;i<16;i++)vp[i]*=scale;
    const actual=extractPlanes(vp);
    for(let i=0;i<6;i++)for(let j=0;j<4;j++)expect(actual[i][j]).toBeCloseTo(expected[i][j],6);
  });

  it('reuses caller destinations and preserves them after a late invalid plane', () => {
    const out=planes(), vp=perspectiveReversedZ(new Float64Array(16),Math.PI/2,1,2,10);
    const identities=[...out];
    expect(extractPlanes(vp,out)).toBe(out);
    expect(out).toEqual(identities);
    const before=out.map(p=>Array.from(p));
    vp[2]=0;vp[6]=0;vp[10]=0;vp[14]=0;
    expect(()=>writeReversedFrustumPlanes(out,vp)).toThrowError(expect.objectContaining({code:'CONFIG_INVALID_PROJECTION'}));
    expect(out.map(p=>Array.from(p))).toEqual(before);
  });

  it('rejects invalid matrices and overlapping output without mutation', () => {
    const out=planes(), valid=perspectiveReversedZ(new Float64Array(16),Math.PI/2,1,2,10);
    for(const bad of [new Float32Array(0),new Float32Array(16),new Float64Array(16).fill(Infinity)])
      expect(()=>writeReversedFrustumPlanes(out,bad)).toThrowError(expect.objectContaining({code:'CONFIG_INVALID_PROJECTION'}));
    out[1]=out[0];
    expect(()=>writeReversedFrustumPlanes(out,valid)).toThrow();
    const matrix=new Float32Array(valid), alias=planes();alias[0]=matrix.subarray(0,4);
    expect(()=>writeReversedFrustumPlanes(alias,matrix)).toThrow();
    expect(Array.from(matrix)).toEqual(Array.from(new Float32Array(valid)));
  });

  it('normalizes tiny nonzero coefficients but rejects degenerate planes atomically', () => {
    const plane=new Float32Array([0,0,1e-30,1e-29]);
    expect(normalizePlane(plane)).toBe(plane);expect(plane[2]).toBe(1);expect(plane[3]).toBeCloseTo(10,5);
    for(const bad of [new Float32Array([0,0,0,1]),new Float32Array([1,0,0,NaN]),new Float32Array([0,0,1e-30,1e30])]) {
      const before=Array.from(bad);expect(()=>normalizePlane(bad)).toThrow();expect(Array.from(bad)).toEqual(before);
    }
  });
});
