import { describe, expect, it } from 'vitest';
import { unprojectNormalized } from '../../../src/packages/core/src/math/unproject.ts';
import { intersectWGS84Segment } from '../../../src/packages/core/src/geo/ellipsoid-segment.ts';
import { WGS84_A, WGS84_B } from '../../../src/packages/core/src/geo/ellipsoid.ts';
import * as mat4d from '../../../src/packages/core/src/math/mat4d.ts';

describe('homogeneous reversed-depth reconstruction', () => {
  it('reconstructs endpoints and small depth using independent expected distances', () => {
    const projection=mat4d.create(), inverse=mat4d.create(), out=new Float64Array(3);
    mat4d.perspectiveReversedZ(projection,Math.PI/2,2,1,1e9);
    mat4d.invert(inverse,projection);
    for (const depth of [1,0.5,1e-5,0]) {
      const distance=1e9/(1+depth*(1e9-1));
      expect(unprojectNormalized(out,0.5,0.25,depth,inverse)).toBe(out);
      expect(out[0]/distance).toBeCloseTo(1,12);
      expect(out[1]/distance).toBeCloseTo(0.25,12);
      expect(out[2]/distance).toBeCloseTo(-1,12);
    }
  });
  it('does not impose an absolute epsilon on homogeneous w', () => {
    const inverse=mat4d.create(); inverse[15]=1e-12;
    const out=unprojectNormalized(new Float64Array(3),1,2,0,inverse);
    expect([...out]).toEqual([1e12,2e12,0]);
  });
  it.each([-1,1.00001,NaN,Infinity])('rejects invalid depth %s before writing', depth => {
    const out=new Float64Array([7,8,9]);
    expect(()=>unprojectNormalized(out,0,0,depth,mat4d.create())).toThrowError(expect.objectContaining({code:'CONFIG_INVALID_PROJECTION'}));
    expect([...out]).toEqual([7,8,9]);
  });
  it.each([new Float64Array(16),new Float64Array(16).fill(NaN),new Float64Array(15)])('rejects an unusable matrix', inverse => {
    expect(()=>unprojectNormalized(new Float64Array(3),0,0,1,inverse)).toThrow();
  });
  it('rejects output overflow while preserving the previous Float32 value', () => {
    const inverse=mat4d.create(); inverse[15]=1e-50;
    const out=new Float32Array([7,8,9]);
    expect(()=>unprojectNormalized(out,1,0,1,inverse)).toThrow();
    expect([...out]).toEqual([7,8,9]);
  });
});

describe('finite WGS84 segment', () => {
  it.each([[0,WGS84_A],[1,WGS84_A],[2,WGS84_B]])('hits axis %i within a millimetre', (axis,radius) => {
    const near=new Float64Array(3),far=new Float64Array(3),out=new Float64Array(3);
    near[axis]=radius+0.001; far[axis]=-radius*2;
    expect(intersectWGS84Segment(out,near,far)).toBe(out);
    expect(Math.abs(out[axis]-radius)).toBeLessThan(1e-6);
  });
  it('returns the exiting surface when the near endpoint is inside the Earth', () => {
    const out=new Float64Array(3);
    expect(intersectWGS84Segment(out,[0,0,0],[2*WGS84_A,0,0])).toBe(out);
    expect(out[0]).toBeCloseTo(WGS84_A,6);
  });
  it('accepts a tangent segment and a surface endpoint', () => {
    const out=new Float64Array(3);
    expect(intersectWGS84Segment(out,[WGS84_A,-100,0],[WGS84_A,100,0])).toBe(out);
    expect(Math.abs(out[1])).toBeLessThan(0.01);
    expect(intersectWGS84Segment(out,[WGS84_A,0,0],[WGS84_A+100,0,0])).toBe(out);
  });
  it.each([
    [[WGS84_A+100,0,0],[WGS84_A+1,0,0]],
    [[WGS84_A+1,0,0],[WGS84_A+100,0,0]],
    [[WGS84_A+1,0,0],[WGS84_A+1,0,0]],
    [[0,0,0],[0,0,0]], [[NaN,0,0],[0,0,0]], [[0,0,0],[Infinity,0,0]],
  ])('rejects misses, invalid values and zero-length segments', (near,far) => {
    const out=new Float64Array([7,8,9]);
    expect(intersectWGS84Segment(out,near,far)).toBeNull();
    expect([...out]).toEqual([7,8,9]);
  });
});
