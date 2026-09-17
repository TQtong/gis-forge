/** Production HDR surface lighting and aerial perspective from a complete physical LUT set. */
import { writeAtmosphereAltitudeCorrection } from '../../../core/src/geo/atmosphere-origin.ts';
import type { GlobeAtmosphereLUTDebugViews, GlobeEffectsFrameContext } from '../../../core/src/types/globe-effects-frame.ts';
import type { GlobeEffectsOptions } from '../../../core/src/types/globe-effects.ts';
import type { BufferHandle } from '../l1/buffer-pool.ts';
import type { GPUUploader } from '../l1/uploader.ts';
import type { PipelineDescriptor } from './pipeline-cache.ts';
import type { GlobeAtmosphereLUTs } from './atmosphere-luts.ts';
import type { GlobeFrameAtmosphere } from './globe-frame-renderer.ts';
import { CELESTIAL_PHOTOMETRIC_NORMALIZATION } from './globe-celestial-radiometry.ts';

/** Build the complete assembled HDR atmosphere pipeline with explicit texture dimensions.
 * @returns Native pipeline descriptor. @stability internal
 * @example cache.getOrCreateAsync(createPhysicalAtmosphereDescriptor());
 */
export function createPhysicalAtmosphereDescriptor():PipelineDescriptor {
  return {shaderVariant:{template:'atmosphere-physical',projection:'atmosphere-screen',geometry:'atmosphere-screen',
    style:'atmosphere-physical',features:['atmosphere-frame']},topology:'triangle-list',cullMode:'none',depthFormat:null,
    depthCompare:'always',depthWriteEnabled:false,colorFormat:'rgba16float',sampleCount:1,vertexBuffers:[],bindGroupLayouts:[
      {entries:[{binding:0,visibility:2,buffer:{type:'uniform'}},{binding:1,visibility:2,buffer:{type:'uniform'}}]},
      {entries:[]},
      {entries:[0,1,2,3].map(binding=>({binding,visibility:2,texture:{sampleType:binding===3?'depth':'float',viewDimension:'2d'}}))},
      {entries:[{binding:0,visibility:2,sampler:{type:'filtering'}},...[1,2,3,4,5,6].map(binding=>({binding,visibility:2,
        texture:{sampleType:'float' as const,viewDimension:binding>=3&&binding<=5?'3d' as const:'2d' as const}}))]},
    ]};
}

/** One immutable physical set, with frame-only inputs updated without rebuilding its textures.
 * @stability internal @example new GlobePhysicalAtmosphere(device,pipeline,uploader,luts);
 */
export class GlobePhysicalAtmosphere implements GlobeFrameAtmosphere {
  /** Actual render graph node, distinct from the user EP5 chain. */ readonly id='globe-atmosphere';
  /** Shared native device. */ private readonly device:GPUDevice;
  /** Ready generation pipeline. */ private readonly pipeline:GPURenderPipeline;
  /** Scope-owned upload service. */ private readonly uploader:GPUUploader;
  /** Complete physical table set. */ readonly luts:GlobeAtmosphereLUTs;
  /** Borrowed LUT views exposed to the optics debug path without transferring ownership. */ readonly debugLuts:GlobeAtmosphereLUTDebugViews;
  /** Reused mat4 and six vec4 frame inputs, including the raster jitter in pixels. */ private readonly data=new Float32Array(40);
  /** Double precision tangent-sphere center correction. */ private readonly correction=new Float64Array(3);
  /** Scope-owned frame allocation. */ private readonly uniforms:BufferHandle;
  /** Immutable physical/frame and LUT bindings. */ private readonly fixedGroups:readonly GPUBindGroup[];
  /** Last source views; invalidated by graph routing or resize. */ private inputViews:readonly GPUTextureView[]=[];
  /** Input binding reused while graph attachments are unchanged. */ private inputGroup:GPUBindGroup|null=null;
  /** Reused output pass attachment. */ private readonly attachment:GPURenderPassColorAttachment;
  /** Reused native pass descriptor. */ private readonly descriptor:GPURenderPassDescriptor;
  /** Whether finite geometry receives aerial perspective. */ private aerial=true;
  /** Whether visible celestial background is enabled. */ private sky=true;
  /** Extra participating-medium extinction in inverse metres; zero keeps the path identical. */ private fogDensity=0;
  /** Requested quality's actual finite-segment sample count. */ private samples=16;
  /** @param device Borrowed device. @param pipeline Compiled shader. @param uploader Scope uploader. @param luts Completed tables.
   * @example new GlobePhysicalAtmosphere(device,pipeline,uploader,luts); */
  constructor(device:GPUDevice,pipeline:GPURenderPipeline,uploader:GPUUploader,luts:GlobeAtmosphereLUTs){
    this.device=device;this.pipeline=pipeline;this.uploader=uploader;this.luts=luts;
    this.uniforms=uploader.uploadBuffer(this.data,GPUBufferUsage.UNIFORM,'Globe3D:atmosphere:frame');
    const textures=luts.textures;
    this.debugLuts=Object.freeze({sampler:luts.sampler,textures:Object.freeze({
      transmittance:textures.transmittance.view,multipleScattering:textures.multipleScattering.view,irradiance:textures.irradiance.view,
      scattering:textures.scattering.view,singleMieScattering:textures.singleMieScattering.view,higherOrderScattering:textures.higherOrderScattering.view,
    })});
    this.fixedGroups=[device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:luts.uniforms.buffer}},{binding:1,resource:{buffer:this.uniforms.buffer}},
    ]}),device.createBindGroup({layout:pipeline.getBindGroupLayout(3),entries:[{binding:0,resource:luts.sampler},
      ...(['transmittance','multipleScattering','scattering','singleMieScattering','higherOrderScattering','irradiance'] as const)
        .map((name,index)=>({binding:index+1,resource:textures[name].view})),
    ]})];
    // Initialize the descriptor with a borrowed view; execute always supplies an HDR output.
    this.attachment={view:textures.transmittance.view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]};
    this.descriptor={label:this.id,colorAttachments:[this.attachment]};
    const n=CELESTIAL_PHOTOMETRIC_NORMALIZATION;
    this.data.set([98242.786222/n,69954.398112/n,66475.012354/n,0],28);
    this.data.set([114974.91644/n,71305.954816/n,65310.548555/n,0],32);
  }
  /** Update cheap query controls independently of the LUT generation.
   * @param options Validated current target. @returns No value. @stability internal @example renderer.configure(effects);
   */
  configure(options:GlobeEffectsOptions):void {
    this.aerial=options.atmosphere.aerialPerspective;this.sky=options.enabled&&options.sky.enabled;
    this.samples=options.quality==='low'?8:options.quality==='high'?32:16;
    this.fogDensity=options.enabled&&options.fog.enabled?options.fog.density:0;
  }
  /** Encode the complete physical scene before temporal and optical postprocessing.
   * @param encoder Shared frame encoder. @param frame Borrowed coherent frame. @param albedo Linear scene surface colors.
   * @param output Distinct HDR output. @returns No value. @stability internal
   * @example renderer.execute(encoder,frame,albedo,hdrB);
   */
  execute(encoder:GPUCommandEncoder,frame:GlobeEffectsFrameContext,albedo:GPUTextureView,output:GPUTextureView):void {
    writeAtmosphereAltitudeCorrection(this.correction,frame.cameraOriginECEF,this.luts.parameters.bottomRadius);
    for(let i=0;i<16;i++)this.data[i]=frame.inverseVPMatrix[i]!;
    for(let i=0;i<3;i++){
      // Subtract the tangent-sphere center in Float64, before conversion to f32 kilometres.
      this.data[16+i]=(frame.cameraOriginECEF[i]!+this.correction[i]!)*.001;
      this.data[20+i]=frame.celestial.sunDirectionECEF[i]!;
    }
    this.data[24]=this.aerial?1:0;this.data[25]=this.sky?1:0;this.data[26]=this.samples;this.data[27]=this.fogDensity;
    this.data[36]=frame.jitter[0]!;this.data[37]=frame.jitter[1]!;this.data[38]=frame.width;this.data[39]=frame.height;
    this.uploader.writeUniform(this.uniforms,this.data);
    if(this.inputViews[0]!==frame.color||this.inputViews[1]!==albedo||this.inputViews[2]!==frame.normal||this.inputViews[3]!==frame.depth){
      this.inputViews=[frame.color,albedo,frame.normal,frame.depth];
      this.inputGroup=this.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(2),entries:this.inputViews.map((resource,binding)=>({binding,resource}))});
    }
    this.attachment.view=output;const pass=encoder.beginRenderPass(this.descriptor);
    pass.setPipeline(this.pipeline);pass.setBindGroup(0,this.fixedGroups[0]!);pass.setBindGroup(2,this.inputGroup!);pass.setBindGroup(3,this.fixedGroups[1]!);
    pass.draw(3);pass.end();
  }
}
