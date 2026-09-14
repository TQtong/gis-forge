import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createGlobeCelestialState } from '../../src/packages/core/src/geo/celestial.ts';
import { writeGlobeStarUniforms } from '../../src/packages/gpu/src/l2/globe-stars.ts';
import { validateGlobeStarCatalog } from '../../src/packages/runtime/src/globe-star-catalog.ts';

const asset = readFileSync('public/3d-effects/stars.bin');
const buffer = (): ArrayBuffer => Uint8Array.from(asset).buffer;
describe('local real star catalog', () => {
  it('validates complete GPU-ready data without copying vertices', async () => {
    const data = buffer(), vertices = await validateGlobeStarCatalog(data);
    expect(vertices.buffer).toBe(data); expect(vertices.byteOffset).toBe(16); expect(vertices.byteLength).toBe(9096*16);
  });
  it('matches every source RA/Dec including southern and negative zero declinations', () => {
    const lines = gunzipSync(readFileSync('scripts/data/bsc5-catalog.gz')).toString('ascii').split(/\r?\n/);
    const records = lines.map(line => line.split('\t').map(s => s.trim()))
      .filter(fields => /^\d+$/.test(fields[0]) && fields[1] && fields[2] && fields[3])
      .sort((a,b) => Number(a[3])-Number(b[3]) || Number(a[0])-Number(b[0]));
    expect(records.length).toBe(9096); let negativeZero = 0, maxError = 0;
    for (let i = 0; i < records.length; i++) {
      const r = records[i], [hour,minute,second] = r[1].split(/\s+/).map(Number);
      const [degree,arcmin,arcsec] = r[2].slice(1).split(/\s+/).map(Number);
      const ra = (hour+minute/60+second/3600)*Math.PI/12;
      const dec = (degree+arcmin/60+arcsec/3600)*Math.PI/180*(r[2][0]==='-'?-1:1);
      const x=asset.readFloatLE(16+i*16),y=asset.readFloatLE(20+i*16),z=asset.readFloatLE(24+i*16);
      expect(Math.abs(Math.hypot(x,y,z)-1)).toBeLessThan(6e-8);
      const error = Math.hypot(x-Math.cos(dec)*Math.cos(ra),y-Math.cos(dec)*Math.sin(ra),z-Math.sin(dec));
      maxError=Math.max(maxError,error);if(r[2].startsWith('-00')){negativeZero++;expect(z).toBeLessThan(0);}
      expect(Math.abs(asset[28+i*16]/255*10-2-Number(r[3]))).toBeLessThanOrEqual(10/510+1e-14);
    }
    expect(negativeZero).toBeGreaterThan(50);expect(maxError).toBeLessThan(5e-8);
    expect(records[0][0]).toBe('2491');expect(records[0][2]).toBe('-16 42 58');
    // B−V colors must preserve the warm extreme rather than truncating interpolation halfway.
    const warm = records.findIndex(r=>r[4]&&Number(r[4])>=2);expect(asset[29+warm*16]).toBe(255);expect(asset[31+warm*16]).toBe(0);
  });
  it('rejects empty, truncated, wrong-version and corrupt data', async () => {
    for (const length of [0,15,145551,145553]) await expect(validateGlobeStarCatalog(new ArrayBuffer(length))).rejects.toThrow();
    for (const offset of [0,4,8,12,16,100,145551]) {
      const data=buffer();new Uint8Array(data)[offset]^=1;await expect(validateGlobeStarCatalog(data)).rejects.toThrow();
    }
  });
});
describe('dated star camera and photometry', () => {
  it('packs padded ECI rotation and keeps solid-angle flux invariant under camera roll', () => {
    const state=createGlobeCelestialState(Date.UTC(2026,5,22)),out=new Float32Array(32),vp=new Float64Array(16);
    vp[0]=2;vp[5]=3;vp[10]=1e-7;vp[11]=-1;vp[14]=1;
    expect(writeGlobeStarUniforms(out,vp,state,1024,720)).toBe(out);const flux=out[30];
    const normalization=.2126*98242.786222+.7152*69954.398112+.0722*66475.012354;
    expect(flux).toBeCloseTo(10.8e4/4.25e10*1000/normalization*1024*720*6/4,8);
    for(let column=0;column<3;column++) {
      for(let row=0;row<3;row++)expect(out[16+column*4+row]).toBeCloseTo(state.eciToECEF[column*3+row],7);
      expect(out[19+column*4]).toBe(0);
    }
    vp[0]=0;vp[1]=3;vp[4]=-2;vp[5]=0;writeGlobeStarUniforms(out,vp,state,1024,720);expect(out[30]).toBe(flux);
    writeGlobeStarUniforms(out,vp,state,2048,1440);expect(out[30]).toBe(flux*4);
  });
  it('rejects invalid uniforms atomically', () => {
    const state=createGlobeCelestialState(Date.UTC(2026,5,22)),out=new Float32Array(32).fill(7),vp=new Float64Array(16);vp[0]=vp[5]=1;
    for(const dimension of [0,-1,NaN,Infinity])expect(()=>writeGlobeStarUniforms(out,vp,state,dimension,720)).toThrow();
    for(const field of [0,10,15]){vp[field]=NaN;expect(()=>writeGlobeStarUniforms(out,vp,state,1024,720)).toThrow();vp[field]=0;}
    vp[0]=1;state.eciToECEF[4]=NaN;expect(()=>writeGlobeStarUniforms(out,vp,state,1024,720)).toThrow();
    expect([...out]).toEqual(Array(32).fill(7));
  });
});
