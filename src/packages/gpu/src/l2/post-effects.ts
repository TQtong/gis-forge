/** L2 public post-effect factories; CSM implementation remains here. */
export { createSSAOEffect } from './ssao-effect.ts';
export type { SSAOEffect, SSAOUniforms, SSAOExecuteInputs } from './ssao-effect.ts';
export { createEDLEffect } from './edl-effect.ts';
export type { EDLEffect, EDLUniforms, EDLExecuteInputs } from './edl-effect.ts';
export type { ScreenSpaceEffectServices, ScreenSpaceDepthParameters, PostEffectSubmission } from './screen-space-effect.ts';
import csmFragmentWgsl from '../wgsl/compositor/csm.wgsl?raw';
import { createBufferPool, type BufferPool } from '../l1/buffer-pool.ts';
import { createGPUMemoryTracker } from '../l1/memory-tracker.ts';
import { createShaderAssembler, type ShaderAssembler } from './shader-assembler.ts';
import { createUniformLayoutBuilder } from './uniform-layout.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { assertClipDistances } from '../../../core/src/math/depth.ts';
import { determinant as matrixDeterminant64 } from '../../../core/src/math/mat4d.ts';
const LABEL_CSM = 'gis-forge-csm-apply';
/** CSM uniform: camera inverse VP, four light VPs and three vectors. */
const CSM_UNIFORM_SIZE = 64 + 256 + 48;

// ===================== CSM Apply =====================

export interface CSMApplyUniforms {
    /** 相机逆视图投影矩阵（Float32Array length 16） */
    invViewProj: Float32Array;
    /** 4 级光空间 VP（Float32Array length 64） */
    lightVP: Float32Array;
    /** 4 级末端的视空间分割距离（米） */
    cascadeSplits: [number, number, number, number];
    /** 深度偏差（典型 0.0005） */
    depthBias: number;
    /** 法线偏差（典型 0.01） */
    normalBias: number;
    /** PCF 半径（texels） */
    pcfRadius: number;
    /**
     * 相机 near 平面（米）。用于 shader 里把 NDC 深度反算为视空间 z。
     * 必须为有限反向投影的实际近距离，不能交换 near/far。
     */
    near: number;
    /** 相机 far 平面（米）。 */
    far: number;
    /** Active cascade count, defaults to four; must match the supplied shadow array. */
    numCascades?: 1 | 2 | 3 | 4;
    /** True for a reversed orthographic camera, false for perspective. */
    orthographic?: boolean;
}

export interface CSMApplyExecuteInputs {
    /** Submitted scene depth attachment, at the output's physical size. */
    depthView: GPUTextureView;
    /** 4 级 shadow map 的 texture_depth_2d_array view */
    shadowMapArrayView: GPUTextureView;
    /** Visibility render attachment. */
    outputView: GPUTextureView;
    /** Render target format, matching outputView. */
    outputFormat: GPUTextureFormat;
}

export interface CSMApplyEffect {
    /** Validate and upload one complete set of camera and light uniforms. */
    updateUniforms(u: CSMApplyUniforms): void;
    /** Encode visibility after the scene and caster passes have written their attachments. */
    execute(encoder: GPUCommandEncoder, inputs: CSMApplyExecuteInputs): void;
    /** Release the managed uniform allocation once. */
    destroy(): void;
}

/** Shared services for a CSM pass; omitted services are owned by the pass. */
export interface CSMApplyResources {
    /** L1 uniform allocation and accounting. */
    readonly bufferPool?: BufferPool;
    /** L2 fullscreen shader template assembly. */
    readonly shaderAssembler?: ShaderAssembler;
}

/**
 * Create the reversed-depth CSM receiver pass using managed uniforms and assembled WGSL.
 * @param device GPU device used by all supplied services.
 * @param resources Optional shared L1/L2 services.
 * @returns Receiver effect; destroy it before its shared buffer pool.
 * @example createCSMApplyEffect(device,{bufferPool,shaderAssembler});
 * @stability experimental
 */
export function createCSMApplyEffect(device: GPUDevice, resources: CSMApplyResources = {}): CSMApplyEffect {
    if (!device) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG, 'CSM requires a GPU device.');
    }
    const assembler = resources.shaderAssembler ?? createShaderAssembler(createUniformLayoutBuilder());
    const module = device.createShaderModule({
        label: `${LABEL_CSM}-module`,
        code: assembler.assembleFullscreen(csmFragmentWgsl),
    });
    const pool = resources.bufferPool ?? createBufferPool(device, createGPUMemoryTracker());
    const uniformHandle = pool.acquire(CSM_UNIFORM_SIZE, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, `${LABEL_CSM}-uniform`);
    const uniformBuffer = uniformHandle.buffer;
    const uniformData = new Float32Array(CSM_UNIFORM_SIZE / 4);
    const validationMatrix = new Float64Array(16);
    let destroyed = false, initialized = false;

    /**
     * Reject a stale pass without touching pooled resources.
     * @returns Nothing while alive.
     * @example assertAlive();
     */
    function assertAlive(): void {
        if (destroyed) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'CSM pass has been destroyed.');
    }

    const shadowSampler = device.createSampler({
        label: `${LABEL_CSM}-shadow-sampler`,
        magFilter: 'linear',
        minFilter: 'linear',
        compare: 'greater-equal',
    });

    const depthSampler = device.createSampler({
        label: `${LABEL_CSM}-depth-sampler`,
        magFilter: 'nearest',
        minFilter: 'nearest',
    });

    // ─── 显式 BindGroupLayout ───
    // 绑定序与 csm.wgsl 对应：
    //   0: depth_tex       (depth 2d)
    //   1: shadow_maps     (depth 2d-array)
    //   2: shadow_sampler  (sampler_comparison，用于 PCF textureSampleCompareLevel)
    //   3: depth_sampler   (non-filtering，用于 depth 纹理 textureSample)
    //   4: uniforms
    const bindGroupLayout = device.createBindGroupLayout({
        label: `${LABEL_CSM}-bgl`,
        entries: [
            {
                binding: 0,
                visibility: GPUShaderStage.FRAGMENT,
                texture: { sampleType: 'depth', viewDimension: '2d' },
            },
            {
                binding: 1,
                visibility: GPUShaderStage.FRAGMENT,
                texture: { sampleType: 'depth', viewDimension: '2d-array' },
            },
            {
                binding: 2,
                visibility: GPUShaderStage.FRAGMENT,
                sampler: { type: 'comparison' },
            },
            {
                binding: 3,
                visibility: GPUShaderStage.FRAGMENT,
                sampler: { type: 'non-filtering' },
            },
            {
                binding: 4,
                visibility: GPUShaderStage.FRAGMENT,
                buffer: { type: 'uniform' },
            },
        ],
    });

    const pipelineLayout = device.createPipelineLayout({
        label: `${LABEL_CSM}-pl`,
        bindGroupLayouts: [bindGroupLayout],
    });

    const pipelineCache = new Map<GPUTextureFormat, GPURenderPipeline>();

    /**
     * Cache the fullscreen pipeline per output format.
     * @param format Visibility attachment format.
     * @returns The compatible render pipeline.
     * @example getPipeline('r32float');
     */
    function getPipeline(format: GPUTextureFormat): GPURenderPipeline {
        const cached = pipelineCache.get(format);
        if (cached) return cached;
        const p = device.createRenderPipeline({
            label: `${LABEL_CSM}-pipeline-${format}`,
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main' },
            fragment: {
                module,
                entryPoint: 'fs_main',
                targets: [{ format }],
            },
            primitive: { topology: 'triangle-list' },
        });
        pipelineCache.set(format, p);
        return p;
    }

    return {
        updateUniforms(u: CSMApplyUniforms): void {
            assertAlive();
            if (!u?.invViewProj || !u.lightVP || !u.cascadeSplits) {
                throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG, 'CSM camera and cascade data are required.');
            }
            assertClipDistances(u.near, u.far);
            const count = u.numCascades ?? 4;
            if (!Number.isInteger(count) || count < 1 || count > 4 || u.invViewProj.length < 16
                || u.lightVP.length < count * 16 || u.cascadeSplits.length < count
                || !Number.isFinite(u.depthBias) || u.depthBias < 0 || u.depthBias > 1
                || !Number.isFinite(Math.fround(u.normalBias)) || u.normalBias < 0
                || !Number.isFinite(Math.fround(u.pcfRadius)) || u.pcfRadius < 0
                || !(Math.fround(u.near) > 0) || !(Math.fround(u.far) > Math.fround(u.near)) || !Number.isFinite(Math.fround(u.far))
                || (u.orthographic !== undefined && typeof u.orthographic !== 'boolean')) {
                throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG, 'Invalid CSM receiver uniforms.');
            }
            for (let i = 0; i < count * 16; i++) if (!Number.isFinite(Math.fround(u.lightVP[i]))) {
                throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'CSM light matrices must be finite.');
            }
            for (let i = 0; i < 16; i++) if (!Number.isFinite(Math.fround(u.invViewProj[i]))) {
                throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'CSM camera inverse must be finite.');
            }
            // Validate invertibility in persistent Float64 scratch before publishing any new GPU uniform values.
            for (let matrix = -1; matrix < count; matrix++) {
                for (let i = 0; i < 16; i++) validationMatrix[i] = matrix < 0 ? u.invViewProj[i] : u.lightVP[matrix * 16 + i];
                // Large orthographic volumes have very small valid determinants; do not use an absolute epsilon.
                const determinant = matrixDeterminant64(validationMatrix);
                if (determinant === 0 || !Number.isFinite(determinant)
                    || (matrix >= 0 && (validationMatrix[3] !== 0 || validationMatrix[7] !== 0
                        || validationMatrix[11] !== 0 || validationMatrix[15] !== 1))) {
                    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION, 'CSM requires an invertible camera and orthographic light matrices.');
                }
            }
            for (let i = 0; i < count; i++) if (!Number.isFinite(Math.fround(u.cascadeSplits[i]))
                || Math.fround(u.cascadeSplits[i]) <= Math.fround(i === 0 ? u.near : u.cascadeSplits[i - 1]) || u.cascadeSplits[i] > u.far) {
                throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG, 'CSM splits must increase inside the camera range.');
            }
            // Layout:
            //   invViewProj (mat4x4)       offset  0, size 64 → f32 [0..16)
            //   lightVP (array<mat4x4, 4>) offset 64, size 256 → f32 [16..80)
            //   cascadeSplits (vec4)       offset 320, size 16 → f32 [80..84)
            //   params (vec4)              offset 336, size 16 → f32 [84..88)
            //   projParams (vec4)          offset 352, size 16 → f32 [88..92)
            // 所有字段按 16 字节对齐
            const f32 = uniformData;
            f32.fill(0);
            for (let i = 0; i < 16; i++) f32[i] = u.invViewProj[i];
            for (let i = 0; i < count * 16; i++) f32[16 + i] = u.lightVP[i];
            for (let i = 0; i < 4; i++) f32[80 + i] = u.cascadeSplits[Math.min(i, count - 1)];
            // params: x = depthBias, y = normalBias (world metres), z = pcfRadius, w = cascade count
            f32[84] = u.depthBias;
            f32[85] = u.normalBias;
            f32[86] = u.pcfRadius;
            f32[87] = count;
            // projParams: x = near, y = far, z = orthographic flag, w = reserved
            f32[88] = u.near;
            f32[89] = u.far;
            f32[90] = u.orthographic ? 1 : 0;
            f32[91] = 0;
            device.queue.writeBuffer(uniformBuffer, 0, f32);
            initialized = true;
        },

        execute(encoder: GPUCommandEncoder, inputs: CSMApplyExecuteInputs): void {
            assertAlive();
            if (!initialized) throw new GeoForgeError(GeoForgeErrorCode.INVALID_SHADOW_CONFIG, 'Set CSM uniforms before encoding.');
            const pipeline = getPipeline(inputs.outputFormat);
            const bindGroup = device.createBindGroup({
                label: `${LABEL_CSM}-bg`,
                layout: bindGroupLayout,
                entries: [
                    { binding: 0, resource: inputs.depthView },
                    { binding: 1, resource: inputs.shadowMapArrayView },
                    { binding: 2, resource: shadowSampler },
                    { binding: 3, resource: depthSampler },
                    { binding: 4, resource: { buffer: uniformBuffer } },
                ],
            });

            const pass = encoder.beginRenderPass({
                label: `${LABEL_CSM}-pass`,
                colorAttachments: [{
                    view: inputs.outputView,
                    clearValue: { r: 1, g: 1, b: 1, a: 1 },
                    loadOp: 'clear',
                    storeOp: 'store',
                }],
            });
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            pass.draw(3, 1, 0, 0);
            pass.end();
        },

        destroy(): void {
            if (destroyed) return;
            destroyed = true;
            pool.destroy(uniformHandle);
            if (!resources.bufferPool) pool.destroyAll();
            pipelineCache.clear();
        },
    };
}
