import { describe, expect, it } from 'vitest';
import { writeCascadeLightVP, writeCascadeSplits } from '../../../src/packages/core/src/math/csm.ts';
import * as mat4d from '../../../src/packages/core/src/math/mat4d.ts';
import { computeCSMCascades } from '../../../src/packages/gpu/src/l2/csm-cascades.ts';

/** Build a finite reversed camera; the independent expected corners are specified in tests. */
function cameraInverse(near=1,far=200,aspect=2):Float64Array {
  const projection=mat4d.create(),inverse=mat4d.create();
  mat4d.perspectiveReversedZ(projection,Math.PI/2,aspect,near,far);mat4d.invert(inverse,projection);
  return inverse;
}
/** Apply the matrix with explicit column indices for an independent coverage assertion. */
function project(matrix:Float64Array,x:number,y:number,z:number):number[] {
  return [matrix[0]*x+matrix[4]*y+matrix[8]*z+matrix[12],
    matrix[1]*x+matrix[5]*y+matrix[9]*z+matrix[13],matrix[2]*x+matrix[6]*y+matrix[10]*z+matrix[14]];
}

describe('physical cascade splits',()=>{
  it('computes independently known uniform and logarithmic endpoints',()=>{
    expect([...writeCascadeSplits(new Float64Array(4),4,1,10000,10000,0)]).toEqual([2500.75,5000.5,7500.25,10000]);
    const log=writeCascadeSplits(new Float64Array(4),4,1,10000,10000,1);
    [10,100,1000,10000].forEach((value,i)=>expect(log[i]).toBeCloseTo(value,9));
  });
  it('limits the shadow cutoff and handles a single cascade',()=>{
    expect([...writeCascadeSplits(new Float64Array(1),1,1,100,500,0.5)]).toEqual([100]);
  });
  it.each([[0,1,100,50,0.5],[5,1,100,50,0.5],[1.5,1,100,50,0.5],
    [4,0,100,50,0.5],[4,1,100,1,0.5],[4,1,100,50,-1],[4,1,100,50,NaN]])('rejects invalid split controls without writing',
    (count,near,far,distance,lambda)=>{
      const out=new Float64Array(4).fill(7);
      expect(()=>writeCascadeSplits(out,count,near,far,distance,lambda)).toThrow();
      expect([...out]).toEqual([7,7,7,7]);
    });
});

describe('column-major reversed light fitting',()=>{
  it('has analytically known bounds and near-light depth one',()=>{
    const matrix=writeCascadeLightVP(new Float64Array(16),cameraInverse(),2,20,[0,0,3],{near:1,far:200});
    expect(matrix[0]).toBeCloseTo(1/40,12);expect(matrix[5]).toBeCloseTo(1/20,12);
    expect(matrix[10]).toBeCloseTo(1/18,12);expect(matrix[14]).toBeCloseTo(20/18,12);
    expect(project(matrix,0,0,-2)[2]).toBeCloseTo(1,12);
    expect(project(matrix,0,0,-20)[2]).toBeCloseTo(0,12);
    expect(matrix[3]+matrix[7]+matrix[11]).toBe(0);expect(matrix[15]).toBe(1);
  });
  it.each([[0,0,1],[0,1,0],[0,-1,0],[1,2,3]])('encloses all eight corners for light %j',(x,y,z)=>{
    const matrix=writeCascadeLightVP(new Float64Array(16),cameraInverse(),2,20,[x,y,z],{near:1,far:200});
    for(const distance of [2,20])for(const sx of [-1,1])for(const sy of [-1,1]) {
      const ndc=project(matrix,sx*distance*2,sy*distance,-distance);
      expect(Math.abs(ndc[0])).toBeLessThanOrEqual(1+1e-12);expect(Math.abs(ndc[1])).toBeLessThanOrEqual(1+1e-12);
      expect(ndc[2]).toBeGreaterThanOrEqual(-1e-12);expect(ndc[2]).toBeLessThanOrEqual(1+1e-12);
    }
    const a=project(matrix,0,0,-10),b=project(matrix,x*0.001,y*0.001,-10+z*0.001);
    expect(b[2]).toBeGreaterThan(a[2]);
  });
  it('fits a translated Earth-scale camera without treating translation as a matrix row',()=>{
    const inverse=cameraInverse(),translation=mat4d.create(),shifted=mat4d.create();
    translation[12]=6378137;translation[13]=10000;translation[14]=200000;
    mat4d.multiply(shifted,translation,inverse);
    const matrix=writeCascadeLightVP(new Float64Array(16),shifted,2,20,[0,0,1],{near:1,far:200});
    const near=project(matrix,6378137,10000,199998);
    expect(Math.abs(near[0])+Math.abs(near[1])).toBeLessThan(1e-8);expect(near[2]).toBeCloseTo(1,8);
  });
  it('snaps small lateral movement to the same shadow texel grid',()=>{
    const inverse=cameraInverse(),translation=mat4d.create(),shifted=mat4d.create();
    translation[12]=0.00001;mat4d.multiply(shifted,translation,inverse);
    const options={near:1,far:200,resolution:1024};
    const a=writeCascadeLightVP(new Float64Array(16),inverse,2,20,[0,0,1],options);
    const b=writeCascadeLightVP(new Float64Array(16),shifted,2,20,[0,0,1],options);
    expect([...a]).toEqual([...b]);
  });
  it('supports reversed orthographic input and additional caster depth coverage',()=>{
    const inverse=mat4d.create();inverse[0]=5;inverse[5]=3;inverse[10]=19;inverse[14]=-20;
    const matrix=writeCascadeLightVP(new Float64Array(16),inverse,2,10,[0,0,1],{near:1,far:20,orthographic:true,depthPadding:2});
    expect(project(matrix,5,3,-2)[0]).toBeCloseTo(1,12);
    expect(project(matrix,5,3,-2)[1]).toBeCloseTo(1,12);
    expect(project(matrix,0,0,0)[2]).toBeCloseTo(1,12);
    expect(project(matrix,0,0,-12)[2]).toBeCloseTo(0,12);
  });
  it.each([[0,0,0],[NaN,0,1],[Infinity,0,1]])('rejects invalid light direction %j',(x,y,z)=>{
    const out=new Float64Array(16).fill(7);
    expect(()=>writeCascadeLightVP(out,cameraInverse(),2,20,[x,y,z],{near:1,far:200})).toThrow();
    expect([...out]).toEqual(Array(16).fill(7));
  });
  it('rejects degenerate inverse matrices and slices outside the camera interval',()=>{
    expect(()=>writeCascadeLightVP(new Float64Array(16),new Float64Array(16),2,20,[0,0,1],{near:1,far:200})).toThrow();
    expect(()=>writeCascadeLightVP(new Float64Array(16),cameraInverse(),0.5,20,[0,0,1],{near:1,far:200})).toThrow();
  });
  it('reuses packed output and correctly scales every cascade of a perspective camera',()=>{
    const out={splits:new Float64Array(4),lightViewProj:new Float64Array(64)};
    const result=computeCSMCascades({near:1,far:200,shadowDistance:100,numCascades:4,lambda:0},cameraInverse(),[0,0,1],out);
    expect(result).toBe(out);expect([...out.splits]).toEqual([25.75,50.5,75.25,100]);
    for(let i=0;i<4;i++) {
      const matrix=out.lightViewProj.subarray(i*16,i*16+16),far=out.splits[i];
      const ndc=project(matrix,2*far,far,-far);
      [1,1,0].forEach((value,axis)=>expect(ndc[axis]).toBeCloseTo(value,10));
      expect(project(matrix,0,0,-(i?out.splits[i-1]:1))[2]).toBeCloseTo(1,10);
    }
  });
});
