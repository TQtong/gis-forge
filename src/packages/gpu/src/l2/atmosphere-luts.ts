/** Native, bounded preparation of the six physical atmospheric lookup textures. */
import { ATMOSPHERE_PARAMETER_BYTES, writeAtmosphereParameters, type GlobeAtmosphereParameters } from '../../../core/src/geo/atmosphere-parameters.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import type { GlobeAtmosphereLUTDebugName } from '../../../core/src/types/globe-effects.ts';
import type { BufferHandle, BufferPool } from '../l1/buffer-pool.ts';
import type { GPUUploader } from '../l1/uploader.ts';
import type { TextureHandle, TextureManager } from '../l1/texture-manager.ts';
import type { PipelineCache } from './pipeline-cache.ts';
import type { ShaderAssembler } from './shader-types.ts';
import { registerAtmosphereShaders } from './atmosphere-shaders.ts';

/** Stable texture identities shared by the renderer and debug views. */
export type AtmosphereLUTName = GlobeAtmosphereLUTDebugName;
/** Complete table set; its L3 allocation scope owns all handles. */
export interface GlobeAtmosphereLUTs {
  /** Six compatible, fully submitted lookup textures. */ readonly textures: Readonly<Record<AtmosphereLUTName,TextureHandle>>;
  /** SI parameters from which this set was generated. */ readonly parameters: GlobeAtmosphereParameters;
  /** Immutable physical GPU block, also used for runtime queries. */ readonly uniforms: BufferHandle;
  /** Linear clamp-to-edge filtering without mipmaps. */ readonly sampler: GPUSampler;
}
/** Only downward-facing services are needed to prepare an atmosphere. */
export interface AtmosphereLUTServices {
  /** Scope-owned allocation pool. */ readonly bufferPool: BufferPool;
  /** Scope-owned texture manager. */ readonly textureManager: TextureManager;
  /** Scope-owned GPU uploader. */ readonly uploader: GPUUploader;
  /** Shared generation assembler. */ readonly shaderAssembler: ShaderAssembler;
  /** Shared asynchronous native pipeline cache. */ readonly pipelineCache: PipelineCache;
}
/** Actual preparation progress, not a simulated timer. */
export interface AtmosphereLUTProgress {
  /** Currently submitted algorithm. */ readonly stage: 'transmittance' | 'multiple' | 'scattering' | 'irradiance';
  /** Completed, GPU-confirmed chunks. */ readonly completed: number;
  /** Total bounded chunks for the complete set. */ readonly total: number;
}
/** Reference texture packing: nu8 × muS32, mu128, radius32. */
const DIMENSIONS: Readonly<Record<AtmosphereLUTName,readonly [number,number,number]>> = {
  transmittance:[256,64,1],multipleScattering:[64,64,1],irradiance:[64,16,1],
  scattering:[256,128,32],singleMieScattering:[256,128,32],higherOrderScattering:[256,128,32],
};
/** Eight transmission, eight multiple, 256 scattering and eight irradiance chunks. */
const TOTAL_CHUNKS = 280;

/**
 * Prepare complete tables with bounded dispatches and cancellation between submissions.
 * Allocations roll back on failure; the caller publishes the returned set atomically.
 * @param device Borrowed live device generation.
 * @param services Scope-owned allocation services and shared compilation.
 * @param parameters Complete validated SI model.
 * @param signal Cancellation from the owning parameter/device generation.
 * @param progress Optional notification after each real GPU completion.
 * @returns Six completely initialized textures; no partial set is returned.
 * @stability internal
 * @example const luts=await generateGlobeAtmosphereLUTs(device,scope.services,parameters,signal);
 */
export async function generateGlobeAtmosphereLUTs(device:GPUDevice,services:AtmosphereLUTServices,
  parameters:GlobeAtmosphereParameters,signal:AbortSignal,progress?:(state:AtmosphereLUTProgress)=>void):Promise<GlobeAtmosphereLUTs> {
  signal.throwIfAborted();
  const physicalData=writeAtmosphereParameters(new Float32Array(ATMOSPHERE_PARAMETER_BYTES/4),parameters);
  registerAtmosphereShaders(services.shaderAssembler);
  const stages = [
    {id:'transmittance',feature:'atmosphere-mapping',outputs:['transmittance'],inputs:[],rows:8,height:64,depth:1,groups:[32,1,1]},
    {id:'multiple',feature:'atmosphere-transmittance',outputs:['multipleScattering'],inputs:['transmittance'],rows:8,height:64,depth:1,groups:[64,8,1]},
    {id:'scattering',feature:'atmosphere-multiple',outputs:['scattering','singleMieScattering','higherOrderScattering'],inputs:['transmittance','multipleScattering'],rows:16,height:128,depth:32,groups:[32,2,1]},
    {id:'irradiance',feature:'atmosphere-scattering',outputs:['irradiance'],inputs:['scattering','singleMieScattering','higherOrderScattering'],rows:2,height:16,depth:1,groups:[8,1,1]},
  ] as const;
  // No allocations are made until every native kernel has compiled successfully.
  const pipelines=await Promise.all(stages.map(stage=>services.pipelineCache.getOrCreateComputeAsync(
    services.shaderAssembler.assembleCompute({template:`atmosphere-${stage.id}`,features:[stage.feature]}),`Globe3D:atmosphere-${stage.id}`)));
  signal.throwIfAborted();
  const handles:Partial<Record<AtmosphereLUTName,TextureHandle>>={};
  let uniforms:BufferHandle|null=null,job:BufferHandle|null=null,success=false;
  try {
    device.pushErrorScope('out-of-memory');device.pushErrorScope('validation');
    let sampler:GPUSampler;
    try {
      for(const name of Object.keys(DIMENSIONS) as AtmosphereLUTName[]){
        const size=DIMENSIONS[name];
        handles[name]=services.textureManager.create({size:[...size],dimension:size[2]>1?'3d':'2d',format:'rgba16float',
          usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC},`Globe3D:atmosphere:${name}`);
      }
      uniforms=services.uploader.uploadBuffer(physicalData,GPUBufferUsage.UNIFORM,'Globe3D:atmosphere:parameters');
      job=services.uploader.uploadBuffer(new Uint32Array(4),GPUBufferUsage.UNIFORM,'Globe3D:atmosphere:job');
      sampler=device.createSampler({minFilter:'linear',magFilter:'linear',addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge',addressModeW:'clamp-to-edge'});
    } finally {
      // Pop before awaiting so other asynchronous owners cannot inherit these scopes.
      const validation=device.popErrorScope(),allocation=device.popErrorScope();
      const error=(await Promise.all([validation,allocation])).find(value=>value!==null);
      if(error)throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,error.message,{component:'atmosphere-luts'});
    }
    const textures=handles as Record<AtmosphereLUTName,TextureHandle>,offset=new Uint32Array(4);
    const bindings:Readonly<Record<AtmosphereLUTName,number>>={transmittance:1,multipleScattering:2,scattering:3,singleMieScattering:4,higherOrderScattering:5,irradiance:6};
    let completed=0;
    for(let stageIndex=0;stageIndex<stages.length;stageIndex++){
      signal.throwIfAborted();const stage=stages[stageIndex]!,pipeline=pipelines[stageIndex]!;
      const groups=[
        device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uniforms!.buffer}}]}),
        device.createBindGroup({layout:pipeline.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:job!.buffer}}]}),
        device.createBindGroup({layout:pipeline.getBindGroupLayout(2),entries:stage.outputs.map((name,binding)=>({binding,resource:textures[name].view}))}),
      ];
      if(stage.inputs.length)groups.push(device.createBindGroup({layout:pipeline.getBindGroupLayout(3),entries:[
        {binding:0,resource:sampler!},...stage.inputs.map(name=>({binding:bindings[name],resource:textures[name].view})),
      ]}));
      for(let z=0;z<stage.depth;z++)for(let y=0;y<stage.height;y+=stage.rows){
        signal.throwIfAborted();offset[1]=y;offset[2]=z;
        device.pushErrorScope('out-of-memory');device.pushErrorScope('validation');
        try {
          services.uploader.writeUniform(job!,offset);
          const encoder=device.createCommandEncoder({label:`Globe3D:atmosphere:${stage.id}:${z}:${y}`});
          const pass=encoder.beginComputePass();pass.setPipeline(pipeline);
          groups.forEach((group,index)=>pass.setBindGroup(index,group));
          pass.dispatchWorkgroups(stage.groups[0],stage.groups[1],stage.groups[2]);pass.end();
          device.queue.submit([encoder.finish()]);
        } finally {
          const validation=device.popErrorScope(),allocation=device.popErrorScope();
          const error=(await Promise.all([validation,allocation])).find(value=>value!==null);
          if(error)throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,error.message,{stage:stage.id,z,y});
        }
        // Bound in-flight work; an obsolete generation stops at the next completed chunk.
        await device.queue.onSubmittedWorkDone();signal.throwIfAborted();
        progress?.({stage:stage.id,completed:++completed,total:TOTAL_CHUNKS});
      }
    }
    success=true;return Object.freeze({textures:Object.freeze(textures),parameters,uniforms:uniforms!,sampler:sampler!});
  } finally {
    // A failed encoding may still follow a valid submission. Retire only once safe.
    if(!success)await device.queue.onSubmittedWorkDone().catch(()=>{});
    if(job)services.bufferPool.release(job);
    if(!success){if(uniforms)services.bufferPool.release(uniforms);for(const handle of Object.values(handles))services.textureManager.release(handle);}
  }
}
