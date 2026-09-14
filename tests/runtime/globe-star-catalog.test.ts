import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { GlobeStarCatalog } from '../../src/packages/runtime/src/globe-star-catalog.ts';
import type { RenderResourceScope } from '../../src/packages/runtime/src/render-resources.ts';
import type { BufferHandle } from '../../src/packages/gpu/src/index.ts';
import type { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';

/** Resolve a specific async boundary without wall-clock dependence. */
function deferred<T>() { let resolve!: (v:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve}; }
/** Flush the real request scheduler and resource-owner continuations. */
async function flush(){for(let i=0;i<36;i++)await Promise.resolve();}
/** Mock only platform/service boundaries; retain the actual catalog loader and renderer construction. */
function setup(){
  const bytes=Uint8Array.from(readFileSync('public/3d-effects/stars.bin'));
  const digest=vi.spyOn(crypto.subtle,'digest').mockImplementation(async()=>Uint8Array.from(createHash('sha256').update(bytes).digest()).buffer);
  const fetcher=vi.fn(async()=>new Response(bytes));vi.stubGlobal('fetch',fetcher);vi.stubGlobal('GPUBufferUsage',{VERTEX:32,UNIFORM:64});
  const retired=deferred<void>(),disposals:ReturnType<typeof vi.fn>[]=[],errors:GeoForgeError[]=[];
  const pop=vi.fn(async():Promise<GPUError|null>=>null),compile=vi.fn(async()=>({getBindGroupLayout:()=>({})}));
  const upload=vi.fn(()=>({buffer:{}})),device={queue:{onSubmittedWorkDone:()=>retired.promise},pushErrorScope:vi.fn(),popErrorScope:pop,createBindGroup:()=>({})} as unknown as GPUDevice;
  const makeScope=()=>{let alive=true;const dispose=vi.fn(()=>{alive=false;});disposals.push(dispose);
    return {get gpuMemoryBytes(){return alive&&upload.mock.calls.length?145664:0;},dispose,
      services:{pipelineCache:{getOrCreateAsync:compile},uploader:{uploadBuffer:upload}}} as unknown as RenderResourceScope;};
  const owner=new GlobeStarCatalog(device,makeScope,'https://local.test/stars.bin',{buffer:{}} as BufferHandle,vi.fn(),error=>errors.push(error));
  return {owner,digest,fetcher,retired,disposals,errors,pop,compile,upload,device};
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('star asset asynchronous ownership',()=>{
  it('does not publish until GPU validation settles, and retires behind queue completion',async()=>{
    const h=setup(),gate=deferred<GPUError|null>();h.pop.mockImplementationOnce(()=>gate.promise);h.owner.setEnabled(true);await flush();
    expect(h.owner.renderer).toBeNull();expect(h.owner.status.status).toBe('initializing');expect(h.device.popErrorScope).toHaveBeenCalledTimes(2);
    gate.resolve(null);await flush();expect(h.owner.renderer?.count).toBe(9096);
    h.owner.setEnabled(false);expect(h.owner.renderer).toBeNull();expect(h.owner.status.gpuMemoryBytes).toBe(145664);
    h.retired.resolve();await flush();expect(h.owner.status.gpuMemoryBytes).toBe(0);h.owner.destroy();expect(h.disposals[0]).toHaveBeenCalledTimes(1);
  });
  it('cancels pending integrity work before allocation',async()=>{
    const h=setup(),gate=deferred<ArrayBuffer>();h.digest.mockImplementationOnce(()=>gate.promise);h.owner.setEnabled(true);await flush();
    h.owner.setEnabled(false);gate.resolve(Uint8Array.from(createHash('sha256').update(readFileSync('public/3d-effects/stars.bin')).digest()).buffer);await flush();
    expect(h.disposals).toHaveLength(0);expect(h.owner.renderer).toBeNull();expect(h.errors).toEqual([]);h.owner.destroy();
  });
  it('cannot publish after destruction while compilation is pending',async()=>{
    const h=setup(),gate=deferred<{getBindGroupLayout:()=>object}>();h.compile.mockImplementationOnce(()=>gate.promise);
    h.owner.setEnabled(true);await flush();h.owner.destroy();gate.resolve({getBindGroupLayout:()=>({})});await flush();
    expect(h.upload).not.toHaveBeenCalled();expect(h.disposals[0]).toHaveBeenCalledTimes(1);expect(h.owner.renderer).toBeNull();expect(h.errors).toEqual([]);
  });
  it.each(['compile','upload','validation','allocation'])('rolls back %s failure and needs explicit retry',async kind=>{
    const h=setup();if(kind==='compile')h.compile.mockRejectedValueOnce(new Error('compile failed'));
    if(kind==='upload')h.upload.mockImplementationOnce(()=>{throw new Error('upload failed');});
    if(kind==='validation')h.pop.mockResolvedValueOnce({message:'GPU validation failed'} as GPUError);
    if(kind==='allocation')h.pop.mockResolvedValueOnce(null).mockResolvedValueOnce({message:'out of memory'} as GPUError);
    h.owner.setEnabled(true);await flush();expect(h.owner.status).toMatchObject({status:'error',gpuMemoryBytes:0});expect(h.errors).toHaveLength(1);
    h.owner.setEnabled(true);await flush();expect(h.fetcher).toHaveBeenCalledTimes(1);h.owner.retry();await flush();expect(h.owner.status.status).toBe('ready');
    h.owner.destroy();expect(h.owner.status.gpuMemoryBytes).toBe(0);expect(h.disposals.every(d=>d.mock.calls.length===1)).toBe(true);
  });
  it('keeps the current generation when the previous retirement finishes',async()=>{
    const h=setup();h.owner.setEnabled(true);await flush();h.owner.setEnabled(false);h.owner.setEnabled(true);await flush();const renderer=h.owner.renderer;
    h.retired.resolve();await flush();expect(h.owner.renderer).toBe(renderer);expect(h.owner.status).toMatchObject({status:'ready',gpuMemoryBytes:145664});h.owner.destroy();
  });
});
