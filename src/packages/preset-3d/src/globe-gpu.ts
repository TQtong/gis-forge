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

import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/index.ts';
import { TERRAIN_TILE_WGSL } from './globe-shaders.ts';
import {
    ATMO_SPHERE_SEGMENTS,
    CAMERA_UNIFORM_SIZE,
    DRAPING_UNIFORM_SIZE,
    SKY_UNIFORM_SIZE,
    TERRAIN_UNIFORM_SIZE,
    TERRAIN_VERTEX_BYTES,
    TILE_PARAMS_SIZE,
    VERTEX_FLOATS,
} from './globe-constants.ts';
import { tessellateAtmosphereShell } from './globe-atmosphere.ts';
import type { GlobeGPURefs } from './globe-types.ts';
import { REVERSED_DEPTH_COMPARE, SCENE_DEPTH_FORMAT } from '../../core/src/math/index.ts';
import { createGPUMemoryTracker, createBufferPool, createTextureManager, createGPUUploader,
    createShaderAssembler, createUniformLayoutBuilder, registerGlobeSurfaceShaders,
    registerGlobeEnvironmentShaders, registerGlobeDeferredShaders, registerGlobeShadowShaders,
    createPipelineCache, createGlobePipelineDescriptor, createShadowMapArray,
    createGlobeShadowPipelineDescriptor } from '../../gpu/src/index.ts';

const CSM_SHADOW_RESOLUTION = 1024;
const CSM_CASCADE_COUNT = 4;
const CSM_UNIFORM_BYTES = 64;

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
    refs.device = device;
    const memoryTracker = createGPUMemoryTracker();
    const bufferPool = createBufferPool(device, memoryTracker);
    const textureManager = createTextureManager(device, memoryTracker);
    refs.resources = { memoryTracker, bufferPool, textureManager,
        uploader: createGPUUploader(device, bufferPool, textureManager), readbackAbort: new AbortController() };
    const uploader = refs.resources.uploader;
    refs.shaderAssembler = createShaderAssembler(createUniformLayoutBuilder());
    registerGlobeSurfaceShaders(refs.shaderAssembler);
    registerGlobeEnvironmentShaders(refs.shaderAssembler);
    registerGlobeDeferredShaders(refs.shaderAssembler);
    registerGlobeShadowShaders(refs.shaderAssembler);
    refs.pipelineCache = createPipelineCache(device, refs.shaderAssembler);
    // Keep the shadow attachment generation-scoped so a toggle never races a
    // texture allocation during the frame loop; the map is released with L1.
    refs.shadowMap = createShadowMapArray(device, { resolution: CSM_SHADOW_RESOLUTION,
        numCascades: CSM_CASCADE_COUNT, format: SCENE_DEPTH_FORMAT }, textureManager);
    refs.shadowUniformHandle = bufferPool.acquire(CSM_UNIFORM_BYTES,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'Globe3D:csmLightVP');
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

    // Resource bind groups and cached pipelines use the same L2 descriptor source.
    const layouts = createGlobePipelineDescriptor('surface', refs.surfaceFormat).bindGroupLayouts!;
    refs.cameraBindGroupLayout = device.createBindGroupLayout({ ...layouts[0]!, label: 'Globe3D:cameraLayout' });
    refs.tileParamsBindGroupLayout = device.createBindGroupLayout({ ...layouts[2]!, label: 'Globe3D:tileParamsLayout' });
    refs.tileBindGroupLayout = device.createBindGroupLayout({ ...layouts[3]!, label: 'Globe3D:tileLayout' });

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

/** Compile the depth-only caster pipeline through the generation cache. @param device Owning device. @param refs Initialized Globe resources. @returns Async caster pipeline. @stability internal @example await createGlobeShadowPipeline(device, refs); */
export async function createGlobeShadowPipeline(device: GPUDevice, refs: GlobeGPURefs): Promise<GPURenderPipeline> {
    if (refs.device !== device || !refs.pipelineCache) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
        'Globe shadow pipeline services are unavailable for this device.');
    return refs.pipelineCache.getOrCreateAsync(createGlobeShadowPipelineDescriptor('rgba16float'));
}

/**
 * Compile the 32-byte RTC surface pipeline using the owning cache.
 * @param device Device of the owning generation.
 * @param format Color target format.
 * @param refs Initialized resources and shader/pipeline services.
 * @returns Native asynchronous pipeline result; rejects if initialization was cancelled.
 * @stability internal
 * @example const pipeline = await createGlobePipeline(device, format, refs);
 */
export async function createGlobePipeline(device: GPUDevice, format: GPUTextureFormat, refs: GlobeGPURefs): Promise<GPURenderPipeline> {
    if (refs.device !== device || !refs.pipelineCache) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
        'Globe pipeline services are unavailable for this device.');
    return refs.pipelineCache.getOrCreateAsync(createGlobePipelineDescriptor('surface', format));
}

/**
 * Compile the fullscreen sky pipeline without vertex buffers or depth writes.
 * @param device Device of the owning generation.
 * @param format Color target format.
 * @param refs Initialized resources and shader/pipeline services.
 * @returns Native asynchronous pipeline result; rejects if initialization was cancelled.
 * @stability internal
 * @example const pipeline = await createSkyPipeline(device, format, refs);
 */
export async function createSkyPipeline(device: GPUDevice, format: GPUTextureFormat, refs: GlobeGPURefs): Promise<GPURenderPipeline> {
    if (refs.device !== device || !refs.pipelineCache) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
        'Globe pipeline services are unavailable for this device.');
    return refs.pipelineCache.getOrCreateAsync(createGlobePipelineDescriptor('sky', format));
}

/**
 * Compile the additive RTC atmosphere shell using the owning cache.
 * @param device Device of the owning generation.
 * @param format Color target format.
 * @param refs Initialized resources and shader/pipeline services.
 * @returns Native asynchronous pipeline result; rejects if initialization was cancelled.
 * @stability internal
 * @example const pipeline = await createAtmoPipeline(device, format, refs);
 */
export async function createAtmoPipeline(device: GPUDevice, format: GPUTextureFormat, refs: GlobeGPURefs): Promise<GPURenderPipeline> {
    if (refs.device !== device || !refs.pipelineCache) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED,
        'Globe pipeline services are unavailable for this device.');
    return refs.pipelineCache.getOrCreateAsync(createGlobePipelineDescriptor('atmosphere', format));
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
    refs.pipelineCache?.clear();
    refs.pipelineCache = null;
    refs.frameRenderer?.destroy();
    refs.frameRenderer = null;
    refs.resources?.readbackAbort.abort();
    // Release the depth-array handle before the shared texture manager is torn down.
    refs.shadowMap?.destroy();
    refs.shadowMap = null;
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
    refs.skyTextureLayout = null;
    refs.skyTextureSampler = null;
    refs.skyTextureGroup = null;
    refs.skyTextureView = null;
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
    refs.shadowPipeline = null;
    refs.shadowUniformHandle = null;
    refs.shadowBindGroup = null;

    refs.device = null;
    refs.gpuContext = null;
}
