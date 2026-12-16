import { describe,it,expect } from 'vitest';
import { handleWorkerMessage } from '../../src/packages/runtime/src/worker-entry.ts';

describe('shared scene Worker protocol',()=>{
  it.each([
    {operation:'dual-grid',options:{x:0,y:0,z:0,geographic:true,segments:1}},
    {operation:'unified-mesh',options:{kind:'circle',color:'#abc',firstId:2},
      features:[{geometry:{type:'Point',coordinates:[116,39]}}]},
  ])('transfers one complete $operation buffer',payload=>{
    const reply=handleWorkerMessage({id:'surface',type:'custom',payload});
    expect(reply.ok).toBe(true);
    if(reply.ok){
      expect(reply.result).toBeInstanceOf(Float32Array);
      expect(reply.result).toHaveLength(120);
      expect(reply.transferables?.[0]).toBe((reply.result as Float32Array).buffer);
    }
  });
  it('rejects malformed geometry input without consuming other custom messages',()=>{
    expect(handleWorkerMessage({id:'bad',type:'custom',payload:{operation:'unified-mesh',options:{}}}).ok).toBe(false);
    expect(handleWorkerMessage({id:'data',type:'custom',payload:23})).toMatchObject({ok:true,result:{echo:23}});
  });
});
