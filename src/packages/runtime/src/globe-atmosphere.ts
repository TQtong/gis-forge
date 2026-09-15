/** L3 parameter/device generations for the production physical atmosphere. */
import { createEarthAtmosphereParameters } from '../../core/src/geo/atmosphere-parameters.ts';
import type { GlobeEffectsOptions, GlobeEffectsPassState, GlobeEffectsQuality } from '../../core/src/types/globe-effects.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { generateGlobeAtmosphereLUTs, GlobePhysicalAtmosphere, createPhysicalAtmosphereDescriptor,
  type AtmosphereLUTProgress } from '../../gpu/src/index.ts';
import type { RenderResourceScope } from './render-resources.ts';

/** Own complete LUT candidates and retain the last valid set during parameter changes.
 * @stability internal @example new GlobeAtmosphere(device,makeScope,changed,failed);
 */
export class GlobeAtmosphere {
  /** Borrowed device generation. */ private readonly device:GPUDevice;
  /** Factory for isolated candidates. */ private readonly makeScope:()=>RenderResourceScope;
  /** Notify scene changes after publication, failure or removal. */ private readonly changed:()=>void;
  /** Structured error delivery. */ private readonly failed:(error:GeoForgeError)=>void;
  /** Live and queue-retiring candidates. */ private readonly scopes=new Set<RenderResourceScope>();
  /** Last complete physical renderer. */ private published:GlobePhysicalAtmosphere|null=null;
  /** Published allocation owner. */ private owner:RenderResourceScope|null=null;
  /** Pending candidate cancellation. */ private request:AbortController|null=null;
  /** Version fence includes parameter updates and disable. */ private version=0;
  /** Most recent validated target. */ private options:GlobeEffectsOptions|null=null;
  /** Most recently requested physical density. */ private density:number|null=null;
  /** Effective enable state. */ private enabled=false;
  /** Budget permission independent of user options. */ private budgetEnabled=true;
  /** Terminal generation guard. */ private alive=true;
  /** Actual preparation state. */ private state:GlobeEffectsPassState['state']='disabled';
  /** Explicit failure or preparation reason. */ private reason:string|null=null;
  /** Last confirmed compute chunk. */ private progress:AtmosphereLUTProgress|null=null;
  /** @param device Borrowed device. @param makeScope Candidate ownership. @param changed Scene revision. @param failed Error delivery.
   * @example new GlobeAtmosphere(device,makeScope,changed,failed); */
  constructor(device:GPUDevice,makeScope:()=>RenderResourceScope,changed:()=>void,failed:(error:GeoForgeError)=>void){
    this.device=device;this.makeScope=makeScope;this.changed=changed;this.failed=failed;
  }
  /** Complete renderer or null, never a partially generated set. @stability internal */
  get renderer():GlobePhysicalAtmosphere|null{return this.published;}
  /** Actual active finite-segment sampling quality. @stability internal */
  get effectiveQuality():GlobeEffectsQuality|null{return this.published?this.options!.quality:null;}
  /** Whether budget can suspend currently active work. @stability internal */
  get canDisable():boolean{return this.budgetEnabled&&this.published!==null;}
  /** Independent snapshot whose node id matches actual RenderGraph measurements. @stability internal */
  get status():GlobeEffectsPassState {
    let bytes=0;for(const scope of this.scopes)bytes+=scope.gpuMemoryBytes;
    return Object.freeze({id:'atmosphere',nodeId:'globe-atmosphere',state:this.state,gpuMemoryBytes:bytes,
      disabledByBudget:!this.budgetEnabled&&!!this.options?.enabled&&!!this.options?.atmosphere.enabled,
      reason:this.state==='initializing'&&this.progress?`Preparing atmosphere ${this.progress.stage}: ${this.progress.completed}/${this.progress.total}.`:this.reason});
  }
  /** Apply the current target; camera, time, resize and query controls never regenerate physical tables.
   * @param options Validated target snapshot. @returns No value. @stability internal @example atmosphere.configure(effects);
   */
  configure(options:GlobeEffectsOptions):void {
    if(!this.alive)return;this.options=options;
    const enabled=options.enabled&&options.atmosphere.enabled&&this.budgetEnabled;
    if(!enabled){if(this.enabled)this.disable();return;}
    this.published?.configure(options);
    if(!this.enabled||this.density!==options.atmosphere.densityScale){
      this.enabled=true;this.density=options.atmosphere.densityScale;this.start();
    }
  }
  /** Suspend/rebuild real resources without overwriting the saved target.
   * @param enabled Budget permission. @returns No value. @stability internal @example atmosphere.setBudgetEnabled(false);
   */
  setBudgetEnabled(enabled:boolean):void {
    if(!this.alive||this.budgetEnabled===enabled)return;this.budgetEnabled=enabled;if(this.options)this.configure(this.options);
  }
  /** Explicit bounded retry; unchanged frame inputs never retry a failed generation.
   * @returns No value. @stability internal @example atmosphere.retry();
   */
  retry():void {if(this.alive&&this.enabled&&this.state==='error')this.start();}
  /** Cancel and release this complete device generation.
   * @returns No value. @stability internal @example atmosphere.destroy();
   */
  destroy():void {
    if(!this.alive)return;this.alive=false;this.version++;this.request?.abort();this.request=null;
    for(const scope of this.scopes)scope.dispose();this.scopes.clear();this.owner=null;this.published=null;this.state='disabled';
  }
  /** Remove published content and fence outstanding work. @returns No value. @example this.disable(); */
  private disable():void {
    this.enabled=false;this.version++;this.request?.abort();this.request=null;this.progress=null;
    const old=this.owner;this.owner=null;this.published=null;this.state='disabled';this.reason=this.budgetEnabled?null:'Disabled by performance budget.';
    if(old)this.retire(old);this.changed();
  }
  /** Release after all already-submitted uses. @param scope Retiring owner. @returns No value. @example this.retire(scope); */
  private retire(scope:RenderResourceScope):void {void this.device.queue.onSubmittedWorkDone().then(()=>this.release(scope),()=>this.release(scope));}
  /** Idempotent release of one scope. @param scope Candidate or old published owner. @returns No value. @example this.release(scope); */
  private release(scope:RenderResourceScope):void {if(this.scopes.delete(scope))scope.dispose();}
  /** Start an observed candidate, canceling any superseded work. @returns No value. @example this.start(); */
  private start():void {
    this.request?.abort();const controller=new AbortController(),version=++this.version;this.request=controller;
    this.state='initializing';this.progress=null;this.reason='Preparing physical atmosphere.';this.changed();
    void this.prepare(version,controller,this.density!);
  }
  /** Generate, validate and publish one complete physical set.
   * @param version Candidate revision. @param controller Cancellation. @param density Validated target density.
   * @returns Settled internally observed attempt. @example await this.prepare(version,controller,density);
   */
  private async prepare(version:number,controller:AbortController,density:number):Promise<void> {
    let scope:RenderResourceScope|null=null;
    try {
      scope=this.makeScope();this.scopes.add(scope);
      const luts=await generateGlobeAtmosphereLUTs(this.device,scope.services,createEarthAtmosphereParameters(density),controller.signal,
        progress=>{if(this.alive&&version===this.version)this.progress=progress;});
      controller.signal.throwIfAborted();
      const pipeline=await scope.services.pipelineCache.getOrCreateAsync(createPhysicalAtmosphereDescriptor());
      controller.signal.throwIfAborted();if(!this.alive||version!==this.version)return;
      let renderer:GlobePhysicalAtmosphere;
      this.device.pushErrorScope('out-of-memory');this.device.pushErrorScope('validation');
      try{renderer=new GlobePhysicalAtmosphere(this.device,pipeline,scope.services.uploader,luts);}
      finally{
        const validation=this.device.popErrorScope(),allocation=this.device.popErrorScope();
        const error=(await Promise.all([validation,allocation])).find(value=>value!==null);
        if(error)throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,error.message,{component:'physical-atmosphere'});
      }
      controller.signal.throwIfAborted();if(!this.alive||version!==this.version)return;
      renderer.configure(this.options!);const old=this.owner;this.owner=scope;scope=null;this.published=renderer;
      this.state='ready';this.reason=null;this.request=null;this.changed();if(old)this.retire(old);
    }catch(cause){
      if(this.alive&&version===this.version&&!controller.signal.aborted){
        const error=new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
          `Unable to prepare physical atmosphere: ${cause instanceof Error?cause.message:String(cause)}`,
          {density,version},cause instanceof Error?cause:undefined);
        this.state='error';this.reason=error.message;this.request=null;this.changed();this.failed(error);
      }
    }finally{if(scope)this.release(scope);}
  }
}
