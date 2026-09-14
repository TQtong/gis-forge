// ============================================================
// l2/shadow-map-pass.ts — CSM Shadow Map 渲染辅助
// ============================================================
// 层级：L2
// 职责：管理 N 级 shadow map 的 `texture_depth_2d_array`，并为每级编码
//       独立的 render pass（从光源视角渲染所有 caster 图层的深度）。
//
// 使用流程：
//   const sm = createShadowMapArray(device, { resolution: 2048, numCascades: 4 });
//   // 每帧：
//   sm.encodeCascades(encoder, {
//     cascadeVPs, // Float32Array length 4*16
//     casters: [...layers],
//     camera, // shared scene camera state; the callback receives the light matrix separately
//   });
//   // 后续传 sm.view() 给 CSMApply
// ============================================================

import type { CameraState } from '../../../core/src/types/viewport.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { SCENE_DEPTH_FORMAT, REVERSED_DEPTH_CLEAR } from '../../../core/src/math/depth.ts';
import { createTextureManager, type TextureManager } from '../l1/texture-manager.ts';
import { createGPUMemoryTracker } from '../l1/memory-tracker.ts';

/**
 * CSM Shadow Map Array 配置。
 */
export interface ShadowMapArrayOptions {
    /** 每级 shadow map 的分辨率（正方形，2 的幂） */
    readonly resolution: number;
    /** 级联数（通常 4） */
    readonly numCascades: number;
    /** 深度纹理格式，默认 depth32float */
    readonly format?: typeof SCENE_DEPTH_FORMAT;
}

/**
 * 阴影投射者图层接口（最小抽象）。
 * 必须提供一个 `encodeShadow(encoder, cascadeVP)` 方法，在其内部
 * 使用给定光空间 VP 矩阵把几何写入 depth-only 管线。
 */
export interface ShadowCaster {
    /** Identifier attached to encoding errors. */
    readonly id: string;
    /** Encode geometry with greater testing; the column-major matrix is valid during this callback. */
    encodeShadow(pass: GPURenderPassEncoder, cascadeVP: Float32Array, camera: CameraState): void;
}

/**
 * 每帧编码参数。
 */
export interface EncodeCascadesOptions {
    /** 各级列主序光空间 VP 矩阵（Float32Array length = 16 * numCascades） */
    readonly cascadeVPs: Float32Array;
    /** 参与阴影投射的图层列表 */
    readonly casters: readonly ShadowCaster[];
    /** 当前相机状态 */
    readonly camera: CameraState;
}

export interface ShadowMapArray {
    /** 底层数组纹理（texture_depth_2d_array） */
    readonly texture: GPUTexture;
    /** 整个 array 的 view（供 CSMApply 用） */
    view(): GPUTextureView;
    /** 某一级的 view（渲染时用） */
    viewForCascade(cascadeIdx: number): GPUTextureView;
    /** 每级分辨率 */
    readonly resolution: number;
    /** 级联数 */
    readonly numCascades: number;
    /** 深度格式 */
    readonly format: GPUTextureFormat;
    /** 为每级创建 depth-only render pass 并调用 casters.encodeShadow */
    encodeCascades(encoder: GPUCommandEncoder, options: EncodeCascadesOptions): void;
    /** 释放 */
    destroy(): void;
}

/**
 * Allocate reversed-depth cascade attachments through an optional shared L1 manager.
 * @param device GPU device used by the manager and caster pipelines.
 * @param options Power-of-two resolution, one to four cascades and mandatory depth32float format.
 * @param manager Optional shared manager; absent calls own a private L1 manager.
 * @returns Shadow array with cached views and idempotent teardown.
 * @example createShadowMapArray(device,{resolution:1024,numCascades:4},textures);
 * @stability experimental
 */
export function createShadowMapArray(device:GPUDevice,options:ShadowMapArrayOptions,manager?:TextureManager):ShadowMapArray {
  const resolution=options?.resolution,numCascades=options?.numCascades;
  if(!device || !Number.isInteger(resolution) || resolution<=0 || (resolution&(resolution-1))!==0
    || resolution>device.limits.maxTextureDimension2D || !Number.isInteger(numCascades) || numCascades<1 || numCascades>4
    || (options.format!==undefined && options.format!==SCENE_DEPTH_FORMAT)) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG,'Invalid reversed shadow array configuration.');
  }
  const textures=manager ?? createTextureManager(device,createGPUMemoryTracker());
  const handle=textures.create({label:'csm-shadow-array',size:{width:resolution,height:resolution,depthOrArrayLayers:numCascades},
    format:SCENE_DEPTH_FORMAT,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC});
  let destroyed=false;
  const views:GPUTextureView[]=[],matrices:Float32Array[]=[];
  let arrayView:GPUTextureView;
  try {
    for(let i=0;i<numCascades;i++) {
      views.push(handle.texture.createView({dimension:'2d',baseArrayLayer:i,arrayLayerCount:1}));
      matrices.push(new Float32Array(16));
    }
    arrayView=handle.texture.createView({dimension:'2d-array',baseArrayLayer:0,arrayLayerCount:numCascades});
  } catch(cause) {
    textures.release(handle); if(!manager)textures.destroyAll();
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG,'Could not create shadow attachment views.',{},
      cause instanceof Error?cause:undefined);
  }
  /**
   * Reject access to released views.
   * @returns Nothing while alive.
   * @example assertAlive();
   */
  function assertAlive():void {
    if(destroyed)throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,'Shadow array has been destroyed.');
  }
  return {
    texture:handle.texture,resolution,numCascades,format:SCENE_DEPTH_FORMAT,
    view():GPUTextureView { assertAlive(); return arrayView; },
    viewForCascade(index:number):GPUTextureView {
      assertAlive();
      if(!Number.isInteger(index) || index<0 || index>=numCascades) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG,'Cascade index is out of range.',{index});
      }
      return views[index];
    },
    encodeCascades(encoder:GPUCommandEncoder,opts:EncodeCascadesOptions):void {
      assertAlive();
      if(!encoder || !opts?.cascadeVPs || opts.cascadeVPs.length<16*numCascades || !opts.casters || !opts.camera) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG,'Incomplete cascade encoding inputs.');
      }
      for(let i=0;i<16*numCascades;i++)if(!Number.isFinite(opts.cascadeVPs[i])) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Shadow matrix must be finite.');
      }
      for(let i=0;i<numCascades;i++) {
        // The fixed scratch matrix stays valid for the synchronous caster callback; no per-frame views are allocated.
        for(let j=0;j<16;j++)matrices[i][j]=opts.cascadeVPs[i*16+j];
        const pass=encoder.beginRenderPass({label:'csm-cascade-'+i,colorAttachments:[],
          depthStencilAttachment:{view:views[i],depthClearValue:REVERSED_DEPTH_CLEAR,depthLoadOp:'clear',depthStoreOp:'store'}});
        try {
          for(const caster of opts.casters) {
            if(!caster)continue;
            try { caster.encodeShadow(pass,matrices[i],opts.camera); }
            catch(cause) {
              throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG,'Shadow caster encoding failed.',{caster:caster.id,cascade:i},
                cause instanceof Error?cause:undefined);
            }
          }
        } finally { pass.end(); }
      }
    },
    destroy():void {
      if(destroyed)return;
      destroyed=true; textures.release(handle);
      if(!manager)textures.destroyAll();
    },
  };
}
