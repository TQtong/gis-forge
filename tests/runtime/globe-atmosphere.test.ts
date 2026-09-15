import {afterEach,describe,expect,it,vi} from 'vitest';
import type {GlobeAtmosphereLUTs} from '../../src/packages/gpu/src/l2/atmosphere-luts.ts';
import type {GlobeAtmosphereParameters} from '../../src/packages/core/src/geo/atmosphere-parameters.ts';
import type {RenderResourceScope} from '../../src/packages/runtime/src/render-resources.ts';
import {GlobeEffectsState} from '../../src/packages/scene/src/globe-effects-state.ts';
const generator=vi.hoisted(()=>vi.fn());
vi.mock('../../src/packages/gpu/src/index.ts',async original=>({...await original<object>(),generateGlobeAtmosphereLUTs:generator}));
import {GlobeAtmosphere} from '../../src/packages/runtime/src/globe-atmosphere.ts';

/** Resolve a specific preparation boundary without timing-dependent tests. */
function deferred<T>(){let resolve!:(value:T)=>void,reject!:(error:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
/** Flush the owner's actual continuations. */
async function flush(){for(let i=0;i<20;i++)await Promise.resolve();}
/** Mock native services only; keep actual generation ownership and renderer construction. */
function setup(){
 vi.stubGlobal('GPUBufferUsage',{UNIFORM:64});generator.mockReset();
 const gates:Array<{p:GlobeAtmosphereParameters;signal:AbortSignal;gate:ReturnType<typeof deferred<GlobeAtmosphereLUTs>>}>=[];
 generator.mockImplementation((_device,_services,p,signal)=>{const gate=deferred<GlobeAtmosphereLUTs>();gates.push({p,signal,gate});return gate.promise;});
 const errors:Error[]=[],disposals:ReturnType<typeof vi.fn>[]=[],changed=vi.fn();
 const compile=vi.fn(async()=>({getBindGroupLayout:()=>({})})),pop=vi.fn(async():Promise<GPUError|null>=>null);
 const device={queue:{onSubmittedWorkDone:async()=>{}},pushErrorScope:vi.fn(),popErrorScope:pop,createBindGroup:()=>({})} as unknown as GPUDevice;
 const makeScope=()=>{let live=true;const dispose=vi.fn(()=>{live=false;});disposals.push(dispose);
  return {dispose,get gpuMemoryBytes(){return live?1000:0;},services:{pipelineCache:{getOrCreateAsync:compile},uploader:{uploadBuffer:()=>({buffer:{}})}}} as unknown as RenderResourceScope;};
 const owner=new GlobeAtmosphere(device,makeScope,changed,e=>errors.push(e)),state=new GlobeEffectsState();
 const finish=(index:number)=>{const g=gates[index]!;g.gate.resolve({parameters:g.p,uniforms:{buffer:{}},sampler:{},
  textures:Object.fromEntries(['transmittance','multipleScattering','irradiance','scattering','singleMieScattering','higherOrderScattering'].map(n=>[n,{view:{}}]))} as unknown as GlobeAtmosphereLUTs);};
 return {owner,state,gates,errors,disposals,changed,compile,pop,finish};
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
describe('physical atmosphere generations',()=>{
 it('publishes only a completed native set and keeps query-only changes out of preparation',async()=>{
  const h=setup();h.owner.configure(h.state.current);expect(h.owner.renderer).toBeNull();expect(h.owner.status.state).toBe('initializing');
  h.finish(0);await flush();const renderer=h.owner.renderer;expect(renderer).not.toBeNull();expect(h.owner.status).toMatchObject({state:'ready',nodeId:'globe-atmosphere',gpuMemoryBytes:1000});
  h.state.update({quality:'high',sky:{enabled:false},atmosphere:{aerialPerspective:false}});h.owner.configure(h.state.current);
  expect(h.owner.renderer).toBe(renderer);expect(generator).toHaveBeenCalledTimes(1);expect(h.owner.effectiveQuality).toBe('high');h.owner.destroy();
 });
 it('keeps the last valid set during a rebuild and rejects superseded candidate publication',async()=>{
  const h=setup();h.owner.configure(h.state.current);h.finish(0);await flush();const old=h.owner.renderer;
  h.state.update({atmosphere:{densityScale:2}});h.owner.configure(h.state.current);expect(h.owner.renderer).toBe(old);
  h.state.update({atmosphere:{densityScale:3}});h.owner.configure(h.state.current);expect(h.gates[1]!.signal.aborted).toBe(true);
  h.finish(1);await flush();expect(h.owner.renderer).toBe(old);h.finish(2);await flush();
  expect(h.owner.renderer).not.toBe(old);expect(h.owner.renderer!.luts.parameters.densityScale).toBe(3);
  expect(h.disposals[0]).toHaveBeenCalledTimes(1);expect(h.disposals[1]).toHaveBeenCalledTimes(1);expect(h.errors).toEqual([]);h.owner.destroy();
 });
 it('retains a valid generation after failure and requires an explicit retry',async()=>{
  const h=setup();h.owner.configure(h.state.current);h.finish(0);await flush();const old=h.owner.renderer;
  h.state.update({atmosphere:{densityScale:0}});h.owner.configure(h.state.current);h.gates[1]!.gate.reject(new Error('native compute failure'));await flush();
  expect(h.owner.status.state).toBe('error');expect(h.owner.renderer).toBe(old);expect(h.errors).toHaveLength(1);
  h.owner.configure(h.state.current);expect(generator).toHaveBeenCalledTimes(2);h.owner.retry();h.finish(2);await flush();
  expect(h.owner.status.state).toBe('ready');expect(h.owner.renderer!.luts.parameters.densityScale).toBe(0);h.owner.destroy();
 });
 it.each(['compile','validation','allocation'])('rolls back %s failure before publication',async kind=>{
  const h=setup();if(kind==='compile')h.compile.mockRejectedValueOnce(new Error('compile'));
  if(kind==='validation')h.pop.mockResolvedValueOnce({message:'validation'} as GPUError);
  if(kind==='allocation')h.pop.mockResolvedValueOnce(null).mockResolvedValueOnce({message:'allocation'} as GPUError);
  h.owner.configure(h.state.current);h.finish(0);await flush();expect(h.owner.renderer).toBeNull();expect(h.owner.status).toMatchObject({state:'error',gpuMemoryBytes:0});
  expect(h.errors).toHaveLength(1);expect(h.disposals[0]).toHaveBeenCalledTimes(1);h.owner.destroy();
 });
 it('cannot revive after disabling or destroying while a native candidate is pending',async()=>{
  const h=setup();h.owner.configure(h.state.current);h.state.update({atmosphere:{enabled:false}});h.owner.configure(h.state.current);
  expect(h.gates[0]!.signal.aborted).toBe(true);h.finish(0);await flush();expect(h.owner.renderer).toBeNull();expect(h.owner.status).toMatchObject({state:'disabled',gpuMemoryBytes:0});
  h.state.update({atmosphere:{enabled:true}});h.owner.configure(h.state.current);h.owner.destroy();h.finish(1);await flush();
  expect(h.owner.renderer).toBeNull();expect(h.errors).toEqual([]);expect(h.disposals.every(d=>d.mock.calls.length===1)).toBe(true);
 });
 it('applies and restores a real budget suspension without changing the user target',async()=>{
  const h=setup();h.owner.configure(h.state.current);h.finish(0);await flush();expect(h.owner.canDisable).toBe(true);
  h.owner.setBudgetEnabled(false);await flush();expect(h.owner.renderer).toBeNull();expect(h.owner.status).toMatchObject({state:'disabled',disabledByBudget:true,gpuMemoryBytes:0});
  expect(h.state.current.atmosphere.enabled).toBe(true);h.state.update({quality:'low'});h.owner.configure(h.state.current);
  h.owner.setBudgetEnabled(true);h.finish(1);await flush();expect(h.owner.effectiveQuality).toBe('low');expect(h.owner.status.disabledByBudget).toBe(false);h.owner.destroy();
 });
});
