/**
 * @module preset-3d/globe-gpu
 * @description
 * **L6 组合入口**：通过 L1 服务管理常驻缓冲、纹理和深度附件，组装现有绑定与渲染管线。
 * 与 {@link import('./globe-types.ts').GlobeGPURefs} 配合，由调用方传入同一 `refs` 对象以**可测、可销毁**。
 *
 * **不负责**：瓦片纹理 LRU、网格缓存（见 `globe-tiles`）；相机数学（见 `globe-camera`）。
 *
 * @stability experimental
 */

import { TERRAIN_TILE_WGSL } from './globe-shaders.ts';
import {
    ATMO_SPHERE_SEGMENTS,
    CAMERA_UNIFORM_SIZE,
    DRAPING_UNIFORM_SIZE,
    SKY_UNIFORM_SIZE,
    TERRAIN_UNIFORM_SIZE,
    TERRAIN_VERTEX_BYTES,
    TILE_PARAMS_SIZE,
    VERTEX_BYTES,
    VERTEX_FLOATS,
} from './globe-constants.ts';
import { tessellateAtmosphereShell } from './globe-atmosphere.ts';
import type { GlobeGPURefs } from './globe-types.ts';
import { REVERSED_DEPTH_COMPARE, SCENE_DEPTH_FORMAT } from '../../core/src/math/index.ts';
import { createGPUMemoryTracker, createBufferPool, createTextureManager, createGPUUploader,
    createShaderAssembler, createUniformLayoutBuilder, registerGlobeSurfaceShaders, GLOBE_SURFACE_VARIANT,
    registerGlobeEnvironmentShaders, GLOBE_SKY_VARIANT, GLOBE_ATMOSPHERE_VARIANT } from '../../gpu/src/index.ts';

/**
 * 一次性分配地球渲染所需的常驻资源，并写入 `refs`。
 *
 * @param device - 已 `requestDevice()` 的实例
 * @param refs - 可变聚合；本函数会填充 layout / buffer / sampler / 大气索引与顶点缓冲占位尺寸
 *
 * @remarks
 * 大气顶点缓冲仅预分配容量；每帧 RTE 数据由 {@link import('./globe-render.ts').renderAtmosphere} 写入。
 */
export function createGlobeGPUResources(device: GPUDevice, refs: GlobeGPURefs): void {
    // L6 只组合公开 L1 服务；附件与异步读回不再自行创建或释放 GPU 资源。
    const memoryTracker = createGPUMemoryTracker();
    const bufferPool = createBufferPool(device, memoryTracker);
    const textureManager = createTextureManager(device, memoryTracker);
    refs.resources = { memoryTracker, bufferPool, textureManager,
        uploader: createGPUUploader(device, bufferPool, textureManager), readbackAbort: new AbortController() };
    const uploader = refs.resources.uploader;
    refs.shaderAssembler = createShaderAssembler(createUniformLayoutBuilder());
    registerGlobeSurfaceShaders(refs.shaderAssembler);
    registerGlobeEnvironmentShaders(refs.shaderAssembler);
    // 保留 L1 句柄直到本设备代次结束；绘制时只借用其中的 GPUBuffer。
    refs.cameraUniformHandle = bufferPool.acquire(CAMERA_UNIFORM_SIZE,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'Globe3D:cameraUniforms');

    refs.tileParamsHandle = bufferPool.acquire(TILE_PARAMS_SIZE,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'Globe3D:tileParams');

    refs.skyUniformHandle = bufferPool.acquire(SKY_UNIFORM_SIZE,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'Globe3D:skyUniforms');

    refs.atmoMesh = tessellateAtmosphereShell(ATMO_SPHERE_SEGMENTS);

    refs.atmoIndexHandle = uploader.uploadBuffer(refs.atmoMesh.indices,
        GPUBufferUsage.INDEX, 'Globe3D:atmoIndexBuffer');

    const atmoVertBufSize = refs.atmoMesh.vertexCount * VERTEX_FLOATS * 4;
    refs.atmoVertexHandle = bufferPool.acquire(atmoVertBufSize,
        GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, 'Globe3D:atmoVertexBuffer');

    refs.sampler = device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        label: 'Globe3D:tileSampler',
    });

    refs.cameraBindGroupLayout = device.createBindGroupLayout({
        label: 'Globe3D:cameraLayout',
        entries: [{
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
        }],
    });

    refs.tileBindGroupLayout = device.createBindGroupLayout({
        label: 'Globe3D:tileLayout',
        entries: [
            {
                binding: 0,
                visibility: GPUShaderStage.FRAGMENT,
                sampler: { type: 'filtering' },
            },
            {
                binding: 1,
                visibility: GPUShaderStage.FRAGMENT,
                texture: { sampleType: 'float', viewDimension: '2d' },
            },
        ],
    });

    refs.tileParamsBindGroupLayout = device.createBindGroupLayout({
        label: 'Globe3D:tileParamsLayout',
        entries: [{
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
        }],
    });

    // 纯白 fallback：用户偏好白色地球。
    // 视觉上能否区分地面与天空取决于：
    //   (1) 着色器 atmoFactor 的 smoothstep 范围（已收紧到 0.05）
    //   (2) sky 着色器的渐变颜色与白色形成的对比
    refs.fallbackHandle = uploader.uploadTextureFromBuffer(
        new Uint8Array([255, 255, 255, 255]), 1, 1,
        { format: 'rgba8unorm', bytesPerRow: 4, label: 'Globe3D:fallbackTexture' });

    refs.cameraBindGroup = device.createBindGroup({
        layout: refs.cameraBindGroupLayout,
        entries: [{
            binding: 0,
            resource: { buffer: refs.cameraUniformHandle.buffer },
        }],
        label: 'Globe3D:cameraBG',
    });

    refs.tileParamsBindGroup = device.createBindGroup({
        layout: refs.tileParamsBindGroupLayout,
        entries: [{
            binding: 0,
            resource: { buffer: refs.tileParamsHandle.buffer },
        }],
        label: 'Globe3D:tileParamsBG',
    });

    refs.fallbackBindGroup = device.createBindGroup({
        layout: refs.tileBindGroupLayout,
        entries: [
            { binding: 0, resource: refs.sampler },
            { binding: 1, resource: refs.fallbackHandle.view },
        ],
        label: 'Globe3D:fallbackBG',
    });
}

/**
 * 经 L2 模板、RTC 投影、几何和样式模块组装主表面着色器，创建三角列表管线。
 *
 * @param device - GPU 设备
 * @param format - swapchain 颜色格式（如 `bgra8unorm`）
 * @param refs - 已含三个 bind group layout
 * @returns 背面剔除 + `depth32float` + `greater` 深度测试
 */
export function createGlobePipeline(device: GPUDevice, format: GPUTextureFormat, refs: GlobeGPURefs): GPURenderPipeline {
    const assembled = refs.shaderAssembler!.assemble(GLOBE_SURFACE_VARIANT);
    const vertexModule = device.createShaderModule({
        code: assembled.vertexCode, label: 'Globe3D:globeShader:vertex',
    });
    const fragmentModule = device.createShaderModule({
        code: assembled.fragmentCode, label: 'Globe3D:globeShader:fragment',
    });

    const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [
            refs.cameraBindGroupLayout!,
            device.createBindGroupLayout({ entries: [], label: 'Globe3D:unusedLayerLayout' }),
            refs.tileParamsBindGroupLayout!,
            refs.tileBindGroupLayout!,
        ],
        label: 'Globe3D:globePipelineLayout',
    });

    return device.createRenderPipeline({
        layout: pipelineLayout,
        vertex: {
            module: vertexModule,
            entryPoint: 'vs_main',
            buffers: [{
                arrayStride: VERTEX_BYTES,
                stepMode: 'vertex',
                attributes: [
                    { shaderLocation: 0, offset: 0, format: 'float32x3' },
                    { shaderLocation: 1, offset: 12, format: 'float32x3' },
                    { shaderLocation: 2, offset: 24, format: 'float32x2' },
                ],
            }],
        },
        fragment: {
            module: fragmentModule,
            entryPoint: 'fs_main',
            targets: [{
                format,
                blend: {
                    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                },
            }],
        },
        primitive: {
            topology: 'triangle-list',
            frontFace: 'ccw',
            cullMode: 'back',
        },
        depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: REVERSED_DEPTH_COMPARE,
        },
        label: 'Globe3D:globePipeline',
    });
}

/**
 * 天穹：无顶点缓冲、全屏三角形，始终通过测试且不写深度。
 *
 * @param device - GPU 设备
 * @param format - 颜色格式
 * @param refs - 已注册环境模块的设备代次资源
 * @returns 内置独立 `skyUniformLayout` 的 pipeline（不写入 `refs` 中的 layout 字段）
 * @stability internal
 * @example refs.skyPipeline = createSkyPipeline(device, format, refs);
 */
export function createSkyPipeline(device: GPUDevice, format: GPUTextureFormat, refs: GlobeGPURefs): GPURenderPipeline {
    const assembled = refs.shaderAssembler!.assemble(GLOBE_SKY_VARIANT);
    const vertexModule = device.createShaderModule({ code: assembled.vertexCode, label: 'Globe3D:skyShader:vertex' });
    const fragmentModule = device.createShaderModule({ code: assembled.fragmentCode, label: 'Globe3D:skyShader:fragment' });

    const skyLayout = device.createBindGroupLayout({
        label: 'Globe3D:skyUniformLayout',
        entries: [{
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
        }],
    });

    const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [skyLayout],
        label: 'Globe3D:skyPipelineLayout',
    });

    return device.createRenderPipeline({
        layout: pipelineLayout,
        vertex: {
            module: vertexModule,
            entryPoint: 'vs_main',
            buffers: [],
        },
        fragment: {
            module: fragmentModule,
            entryPoint: 'fs_main',
            targets: [{ format }],
        },
        primitive: {
            topology: 'triangle-list',
            frontFace: 'ccw',
            cullMode: 'none',
        },
        depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            // Background color does not write depth; clear stays at the reversed far value.
            depthWriteEnabled: false,
            depthCompare: 'always',
        },
        label: 'Globe3D:skyPipeline',
    });
}

/**
 * 大气：复用 `cameraBindGroupLayout`，片元加性混合、不写深度。
 *
 * @param device - GPU 设备
 * @param format - 颜色格式
 * @param refs - 需已创建相机布局并注册环境模块
 * @returns 基础大气壳管线
 * @stability internal
 * @example refs.atmoPipeline = createAtmoPipeline(device, format, refs);
 */
export function createAtmoPipeline(device: GPUDevice, format: GPUTextureFormat, refs: GlobeGPURefs): GPURenderPipeline {
    const assembled = refs.shaderAssembler!.assemble(GLOBE_ATMOSPHERE_VARIANT);
    const vertexModule = device.createShaderModule({ code: assembled.vertexCode, label: 'Globe3D:atmoShader:vertex' });
    const fragmentModule = device.createShaderModule({ code: assembled.fragmentCode, label: 'Globe3D:atmoShader:fragment' });

    const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [refs.cameraBindGroupLayout!],
        label: 'Globe3D:atmoPipelineLayout',
    });

    return device.createRenderPipeline({
        layout: pipelineLayout,
        vertex: {
            module: vertexModule,
            entryPoint: 'vs_main',
            buffers: [{
                arrayStride: VERTEX_BYTES,
                stepMode: 'vertex',
                attributes: [
                    { shaderLocation: 0, offset: 0, format: 'float32x3' as GPUVertexFormat },
                    { shaderLocation: 1, offset: 12, format: 'float32x3' as GPUVertexFormat },
                    { shaderLocation: 2, offset: 24, format: 'float32x2' as GPUVertexFormat },
                ],
            }],
        },
        fragment: {
            module: fragmentModule,
            entryPoint: 'fs_main',
            targets: [{
                format,
                blend: {
                    color: {
                        srcFactor: 'one',
                        dstFactor: 'one',
                        operation: 'add',
                    },
                    alpha: {
                        srcFactor: 'one',
                        dstFactor: 'one',
                        operation: 'add',
                    },
                },
            }],
        },
        primitive: {
            topology: 'triangle-list',
            frontFace: 'ccw',
            cullMode: 'back',
        },
        depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'always',
        },
        label: 'Globe3D:atmoPipeline',
    });
}

/**
 * 创建地形管线所需的 GPU 资源：bind group layout、uniform buffer、sampler、pipeline。
 *
 * @param device - GPU 设备
 * @param format - swapchain 颜色格式
 * @param refs - 需已含 cameraBindGroupLayout 和 tileBindGroupLayout
 *
 * @stability experimental
 */
export function createTerrainResources(device: GPUDevice, format: GPUTextureFormat, refs: GlobeGPURefs): void {
    // DrapingParams uniform buffer (group 2)
    const bufferPool = refs.resources!.bufferPool;
    refs.drapingParamsHandle = bufferPool.acquire(DRAPING_UNIFORM_SIZE,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'Globe3D:drapingParams');

    // DrapingParams bind group layout (group 2)
    refs.drapingBindGroupLayout = device.createBindGroupLayout({
        label: 'Globe3D:drapingLayout',
        entries: [{
            binding: 0,
            visibility: GPUShaderStage.VERTEX,
            buffer: { type: 'uniform' },
        }],
    });

    // DrapingParams bind group
    refs.drapingBindGroup = device.createBindGroup({
        layout: refs.drapingBindGroupLayout,
        entries: [{
            binding: 0,
            resource: { buffer: refs.drapingParamsHandle.buffer },
        }],
        label: 'Globe3D:drapingBG',
    });

    // TerrainParams uniform buffer (inside group 3)
    refs.terrainParamsHandle = bufferPool.acquire(TERRAIN_UNIFORM_SIZE,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'Globe3D:terrainParams');

    // 地形高程纹理采样器——双线性插值 + clamp-to-edge
    refs.terrainSampler = device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        label: 'Globe3D:terrainSampler',
    });

    // Terrain bind group layout (group 3): heightMap + sampler + TerrainParams
    refs.terrainBindGroupLayout = device.createBindGroupLayout({
        label: 'Globe3D:terrainLayout',
        entries: [
            {
                binding: 0,
                visibility: GPUShaderStage.VERTEX,
                texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
            },
            {
                binding: 1,
                visibility: GPUShaderStage.VERTEX,
                sampler: { type: 'non-filtering' },
            },
            {
                binding: 2,
                visibility: GPUShaderStage.VERTEX,
                buffer: { type: 'uniform' },
            },
        ],
    });

    // Terrain render pipeline
    const shaderModule = device.createShaderModule({
        code: TERRAIN_TILE_WGSL,
        label: 'Globe3D:terrainShader',
    });

    const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [
            refs.cameraBindGroupLayout!,       // group 0
            refs.tileBindGroupLayout!,          // group 1 (imagery texture)
            refs.drapingBindGroupLayout,        // group 2 (draping params)
            refs.terrainBindGroupLayout,        // group 3 (terrain data)
        ],
        label: 'Globe3D:terrainPipelineLayout',
    });

    refs.terrainPipeline = device.createRenderPipeline({
        layout: pipelineLayout,
        vertex: {
            module: shaderModule,
            entryPoint: 'terrain_vs',
            buffers: [{
                arrayStride: TERRAIN_VERTEX_BYTES,
                stepMode: 'vertex',
                attributes: [
                    { shaderLocation: 0, offset: 0,  format: 'float32x3' },   // posRTE
                    { shaderLocation: 1, offset: 12, format: 'float32x3' },   // normal
                    { shaderLocation: 2, offset: 24, format: 'float32x2' },   // uv
                    { shaderLocation: 3, offset: 32, format: 'float32' },     // lngDeg
                    { shaderLocation: 4, offset: 36, format: 'float32' },     // latDeg
                ],
            }],
        },
        fragment: {
            module: shaderModule,
            entryPoint: 'terrain_fs',
            targets: [{ format }],
        },
        primitive: {
            topology: 'triangle-list',
            frontFace: 'ccw',
            cullMode: 'back',
        },
        depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: REVERSED_DEPTH_COMPARE,
        },
        label: 'Globe3D:terrainPipeline',
    });
}

/**
 * 若 `refs.depthTexture` 缺失或尺寸与当前 `getCurrentTexture()` 不一致，则销毁并重建。
 *
 * @param device - GPU 设备
 * @param w - 物理像素宽度
 * @param h - 物理像素高度
 * @param refs - 更新 `depthTexture` / `depthW` / `depthH`
 */
export function ensureGlobeDepthTexture(device: GPUDevice, w: number, h: number, refs: GlobeGPURefs): void {
    if (refs.depthTexture && refs.depthW === w && refs.depthH === h) { return; }
    const manager = refs.resources!.textureManager;
    // 先创建替代附件，成功后再交还旧句柄；已经提交的读回使用其独立暂存缓冲。
    const next = manager.create({
        size: { width: w, height: h },
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
        label: 'Globe3D:depthTexture',
    });
    if (refs.depthHandle) manager.release(refs.depthHandle);
    refs.depthHandle = next;
    refs.depthTexture = next.texture;
    refs.depthW = w;
    refs.depthH = h;
}

/**
 * 释放 `refs` 中除管线/布局外的大部分 GPU 资源，并将指针置 `null`。
 * 最后将 `device`、`gpuContext` 置 `null`，表示实例侧不再持有 WebGPU 句柄。
 *
 * @param refs - 由 {@link createGlobeGPUResources} 填充过的聚合
 *
 * @remarks
 * 必须先调用 `clearTileCache` / `clearMeshCache` 等销毁瓦片/网格独占缓冲，再本函数，避免 use-after-free。
 */
export function destroyGlobeGPUResources(refs: GlobeGPURefs): void {
    // 先同步取消 mapAsync，随后释放服务；晚到的 finally 允许幂等释放。
    refs.resources?.readbackAbort.abort();
    refs.resources?.textureManager.destroyAll();
    refs.resources?.bufferPool.destroyAll();
    refs.resources = null;
    refs.depthHandle = null;
    refs.depthTexture = null;

    // 所有底层资源已由 L1 的 destroyAll 释放；这里只清除借用和所有权句柄。
    refs.cameraUniformHandle = null;
    refs.tileParamsHandle = null;
    refs.skyUniformHandle = null;
    refs.atmoIndexHandle = null;
    refs.atmoVertexHandle = null;
    refs.atmoMesh = null;

    refs.fallbackHandle = null;
    refs.fallbackBindGroup = null;

    refs.globePipeline = null;
    refs.shaderAssembler = null;
    refs.skyPipeline = null;
    refs.atmoPipeline = null;

    refs.cameraBindGroup = null;
    refs.tileParamsBindGroup = null;
    refs.cameraBindGroupLayout = null;
    refs.tileBindGroupLayout = null;
    refs.tileParamsBindGroupLayout = null;

    refs.sampler = null;

    // 地形资源
    refs.drapingParamsHandle = null;
    refs.terrainParamsHandle = null;
    refs.terrainPipeline = null;
    refs.drapingBindGroupLayout = null;
    refs.terrainBindGroupLayout = null;
    refs.terrainSampler = null;
    refs.drapingBindGroup = null;

    refs.device = null;
    refs.gpuContext = null;
}
