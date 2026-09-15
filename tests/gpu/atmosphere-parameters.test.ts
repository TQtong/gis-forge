import {describe,expect,it} from 'vitest';
import {createEarthAtmosphereParameters,validateAtmosphereParameters,writeAtmosphereParameters,ATMOSPHERE_PARAMETER_BYTES,
  type GlobeAtmosphereParameters} from '../../src/packages/core/src/geo/atmosphere-parameters.ts';
import {writeAtmosphereAltitudeCorrection} from '../../src/packages/core/src/geo/atmosphere-origin.ts';
import {geodeticToECEF,WGS84_A,WGS84_B} from '../../src/packages/core/src/geo/ellipsoid.ts';
import {GeoForgeError} from '../../src/packages/core/src/infra/errors.ts';

describe('physical atmosphere parameter boundary',()=>{
 it('provides independent immutable Earth profiles, including ozone absorption',()=>{
  const a=createEarthAtmosphereParameters(),b=createEarthAtmosphereParameters();
  expect(a).not.toBe(b);expect(a.rayleighDensity).not.toBe(b.rayleighDensity);expect(Object.isFrozen(a.absorptionDensity[0])).toBe(true);
  expect(a.topRadius-a.bottomRadius).toBe(60000);expect(a.absorptionDensity[0].width).toBe(25000);
  expect(a.mieExtinction.every((v,i)=>v>a.mieScattering[i]!)).toBe(true);
 });
 it('accepts vacuum and maximum requested density without changing the physical model',()=>{
  const zero=createEarthAtmosphereParameters(0),dense=createEarthAtmosphereParameters(5);
  expect(zero.densityScale).toBe(0);expect(dense.densityScale).toBe(5);expect(zero.rayleighScattering).toEqual(dense.rayleighScattering);
 });
 it('rejects nonfinite, invalid and unrepresentable inputs before overwriting output',()=>{
  const good=createEarthAtmosphereParameters(),out=new Float32Array(80).fill(7);
  const invalid:unknown[]=[null,{...good,densityScale:NaN},{...good,densityScale:-1},{...good,densityScale:6},
   {...good,topRadius:good.bottomRadius},{...good,topRadius:good.bottomRadius+.000001},
   {...good,mieG:1},{...good,minCosLight:0},{...good,groundAlbedo:[1.1,0,0]},
   {...good,mieExtinction:[0,0,0]},{...good,rayleighDensity:[{}]},
   {...good,rayleighScattering:{length:3}},{...good,rayleighScattering:[1,Infinity,1]}];
  for(const candidate of invalid){expect(()=>writeAtmosphereParameters(out,candidate as GlobeAtmosphereParameters)).toThrow(GeoForgeError);expect([...out]).toEqual(Array(80).fill(7));}
  for(const scale of [NaN,Infinity,-1,6])expect(()=>createEarthAtmosphereParameters(scale)).toThrow(GeoForgeError);
 });
 it('packs the exact WGSL byte layout with SI-to-kilometre coefficient conversion',()=>{
  const p=createEarthAtmosphereParameters(2),out=new Float32Array(84).fill(99);
  expect(writeAtmosphereParameters(out,p)).toBe(out);expect(ATMOSPHERE_PARAMETER_BYTES).toBe(320);
  expect([...out.slice(0,2)]).toEqual([6360,6420]);expect(out[7]).toBe(2);expect(out[11]).toBe(-.5);
  expect(out[4]).toBeCloseTo(.005802,8);expect(out[20]).toBeCloseTo(1.474,6);
  expect(out[42]).toBeCloseTo(-.125,7);expect(out[58]).toBeCloseTo(-1/1.2,6);
  expect(out[64]).toBe(25);expect(out[67]).toBeCloseTo(1/15,7);expect(out[68]).toBeCloseTo(-2/3,7);
  expect(out[75]).toBeCloseTo(-1/15,7);expect(out[76]).toBeCloseTo(8/3,6);
  for(const i of [12+3,16+3,20+3,24+3,28,29,30,31,37,38,39,45,46,47,69,70,71])expect(out[i]).toBe(0);
  expect([...out.slice(80)]).toEqual([99,99,99,99]);expect(()=>writeAtmosphereParameters(new Float32Array(79),p)).toThrow(GeoForgeError);
  expect(()=>validateAtmosphereParameters(p)).not.toThrow();
 });
});
describe('WGS84 tangent optical sphere',()=>{
 it('places equatorial and polar ground exactly on the optical radius',()=>{
  const out=new Float64Array(3);writeAtmosphereAltitudeCorrection(out,[WGS84_A,0,0],6360000);
  expect(out[0]).toBeCloseTo(6360000-WGS84_A,8);expect(out[1]).toBe(0);expect(out[2]).toBe(0);
  writeAtmosphereAltitudeCorrection(out,[0,0,WGS84_B],6360000);expect(out[2]).toBeCloseTo(6360000-WGS84_B,8);
 });
 it('preserves geodetic altitude and local zenith continuously from ground to space',()=>{
  const position=new Float64Array(3),offset=new Float64Array(3),radius=6360000;
  for(const lon of [-Math.PI,-1,0,Math.PI])for(const lat of [-Math.PI/2,-.7,0,.7,Math.PI/2])for(const height of [0,1,8000,60000,20000000]){
   geodeticToECEF(position,lon,lat,height);expect(writeAtmosphereAltitudeCorrection(offset,position,radius)).toBe(offset);
   const corrected=position.map((v,i)=>v+offset[i]!);expect(Math.abs(Math.hypot(...corrected)-radius-height)).toBeLessThan(1e-5);
   const expected=[Math.cos(lat)*Math.cos(lon),Math.cos(lat)*Math.sin(lon),Math.sin(lat)];
   for(let i=0;i<3;i++)expect(corrected[i]!/(radius+height)).toBeCloseTo(expected[i]!,11);
  }
 });
 it('handles the zero fallback and rejects invalid origins atomically',()=>{
  const out=new Float64Array(3).fill(7);expect(()=>writeAtmosphereAltitudeCorrection(out,[NaN,0,0],6360000)).toThrow(GeoForgeError);
  expect([...out]).toEqual([7,7,7]);writeAtmosphereAltitudeCorrection(out,[0,0,0],6360000);expect([...out]).toEqual([0,0,0]);
  expect(()=>writeAtmosphereAltitudeCorrection(out,[1,0,0],0)).toThrow(GeoForgeError);
 });
});
