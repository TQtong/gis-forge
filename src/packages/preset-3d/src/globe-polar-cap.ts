/**
 * @module preset-3d/globe-polar-cap
 * @description
 * **极地冰盖（Polar Cap）渲染模块**——Plan B: Natural Earth 极地纹理。
 *
 * 本模块完整管理极地冰盖的 GPU 生命周期：
 * 1. **程序化纹理生成**：在 CPU 侧使用 TypedArray 逐像素生成 Natural Earth 风格的极地冰盖纹理
 *    （纯 RGBA 计算，不使用 Canvas 2D / SVG / DOM）
 * 2. **网格创建**：调用 `tessellateGlobePolarCap` 生成球冠曲面，上传 GPUBuffer
 * 3. **纹理加载**：可选异步加载外部极地纹理 URL（PNG/JPEG/WebP），替换程序化纹理
 * 4. **渲染**：复用 globePipeline（相同 WGSL + 顶点格式），绘制北极和南极冰盖
 * 5. **销毁**：释放所有 GPUBuffer / GPUTexture
 *
 * ## 纹理设计
 * 程序化纹理使用方位等距投影（Azimuthal Equidistant）：
 * - 中心 (size/2, size/2) = 极点
 * - 边缘（单位圆边界）= 85.05° 纬度
 * - 北极：冰盖（白色）+ 海洋（深蓝）+ 大陆轮廓（灰褐色）
 * - 南极：冰盖（白色）+ 海洋（深蓝）
 *
 * ## 与瓦片 pipeline 的复用
 * 极地冰盖复用 `globePipeline`（相同的 vertex layout、bind group layout）：
 * - group(0): 相机 uniform（已由 renderGlobeTiles 设置）
 * - group(3): sampler + texture2d（冰盖纹理）
 * - group(2): tile params（冰盖 UV offset=0, scale=1）
 *
 * @stability experimental
 */

import {
    tessellateGlobePolarCap,
    meshToRTEInto,
} from '../../globe/src/index.ts';
import type { GlobeTileMesh, GlobeCamera } from '../../globe/src/index.ts';
import type { GlobeGPURefs, PolarCapState } from './globe-types.ts';
import { createEmptyPolarCapState } from './globe-types.ts';
import type { TextureHandle } from '../../gpu/src/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/index.ts';
import { _tileParamsData } from './globe-buffers.ts';
import {
    POLAR_TEXTURE_SIZE,
    POLAR_TEXTURE_LOAD_TIMEOUT_MS,
    NORTH_POLE_BASE_COLOR,
    SOUTH_POLE_BASE_COLOR,
    NORTH_POLE_OCEAN_COLOR,
    SOUTH_POLE_OCEAN_COLOR,
    VERTEX_FLOATS,
} from './globe-constants.ts';

// ════════════════════════════════════════════════════════════════
// §1 程序化极地纹理生成
// ════════════════════════════════════════════════════════════════

/**
 * 基于种子值的简单伪随机数生成器（xorshift32）。
 * 用于程序化纹理噪声，保证跨平台/跨帧结果一致。
 *
 * @param seed - 初始种子值（非零正整数）
 * @returns 返回值 ∈ [0, 1) 的伪随机数
 *
 * @example
 * let s = 12345;
 * s = xorshift32(s); // → 0.xxxx
 */
function xorshift32(seed: number): number {
    // 标准 xorshift32 三步变换
    seed ^= seed << 13;
    seed ^= seed >> 17;
    seed ^= seed << 5;
    // 转换为 [0, 1) 范围
    return (seed >>> 0) / 4294967296;
}

/**
 * Smoothstep 平滑插值函数。将 t 从 [edge0, edge1] 线性范围映射为 S 形曲线 [0, 1]。
 * 用于冰盖边缘的平滑过渡，避免锯齿状硬边界。
 *
 * @param edge0 - 下界
 * @param edge1 - 上界
 * @param t - 输入值
 * @returns 平滑后的 [0, 1] 值
 */
function smoothstep(edge0: number, edge1: number, t: number): number {
    const x = Math.max(0, Math.min(1, (t - edge0) / (edge1 - edge0)));
    return x * x * (3 - 2 * x);
}

/**
 * 2D 值噪声（Value Noise），用于生成极地冰盖的自然边缘不规则形态。
 * 使用整数网格哈希 + 双线性插值，无需预计算排列表。
 *
 * @param x - 2D 坐标 x
 * @param y - 2D 坐标 y
 * @returns 噪声值 ∈ [0, 1)
 *
 * @example
 * const n = valueNoise2D(3.14, 2.71); // → 0.xxx
 */
function valueNoise2D(x: number, y: number): number {
    // 整数网格坐标
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    // 小数部分（用于双线性插值）
    const fx = x - ix;
    const fy = y - iy;

    // 四个网格角点的伪随机哈希值
    // 使用大素数乘法哈希（简单但足够用于视觉噪声）
    const hash = (px: number, py: number): number => {
        // 将 2D 整数坐标混合为 1D 种子
        const seed = ((px * 374761393 + py * 668265263 + 1013904223) & 0x7FFFFFFF);
        return (seed >>> 0) / 2147483648;
    };

    const v00 = hash(ix, iy);
    const v10 = hash(ix + 1, iy);
    const v01 = hash(ix, iy + 1);
    const v11 = hash(ix + 1, iy + 1);

    // Hermite 平滑插值因子（替代线性插值，减少格状伪影）
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);

    // 双线性插值
    const top = v00 + (v10 - v00) * sx;
    const bottom = v01 + (v11 - v01) * sx;
    return top + (bottom - top) * sy;
}

/**
 * 分形布朗运动（Fractal Brownian Motion）——多层值噪声叠加。
 * 产生自然界常见的 1/f 噪声分布，用于冰盖边缘的多尺度不规则形态。
 *
 * @param x - 2D 坐标 x
 * @param y - 2D 坐标 y
 * @param octaves - 叠加层数（默认 4），越多细节越丰富但计算越慢
 * @returns 噪声值 ∈ [0, 1) 近似
 */
function fbm(x: number, y: number, octaves: number = 4): number {
    let value = 0;
    let amplitude = 0.5;
    let frequency = 1;
    let maxAmplitude = 0;

    for (let i = 0; i < octaves; i++) {
        value += valueNoise2D(x * frequency, y * frequency) * amplitude;
        maxAmplitude += amplitude;
        amplitude *= 0.5;    // 每层振幅减半（持久度 0.5）
        frequency *= 2;      // 每层频率翻倍（粗糙度 2.0）
    }

    // 归一化到 [0, 1]
    return value / maxAmplitude;
}

/**
 * 生成 Natural Earth 风格的极地冰盖程序化纹理（纯 TypedArray 逐像素计算）。
 *
 * ## 生成原理
 * 使用方位等距投影坐标系（中心=极点，边缘=85.05°纬度圆）：
 * 1. 计算每像素到中心的归一化径向距离 r ∈ [0, 1]
 * 2. 计算方位角 θ ∈ [0, 2π]
 * 3. 用 fBM 噪声扰动冰盖边界半径，生成自然的锯齿状冰缘
 * 4. r < iceBoundary → 冰盖色（白色+噪声纹理）
 *    r >= iceBoundary → 海洋色（深蓝+噪声纹理）
 * 5. 冰盖边缘使用 smoothstep 做 1-2 像素的柔和过渡
 *
 * ## 性能
 * 在 2048×2048 分辨率下约需 50-100ms（单线程），仅在初始化时执行一次。
 *
 * @param isNorth - true 生成北极纹理，false 生成南极纹理
 * @param size - 纹理边长（像素），默认 {@link POLAR_TEXTURE_SIZE}（2048）
 * @returns RGBA8 像素数据，长度 size × size × 4 字节
 *
 * @example
 * const northPixels = generatePolarIceTexture(true, 2048);
 * // 上传到 GPU：device.queue.writeTexture(...)
 *
 * @stability experimental
 */
export function generatePolarIceTexture(
    isNorth: boolean,
    size: number = POLAR_TEXTURE_SIZE,
): Uint8Array {
    const pixels = new Uint8Array(size * size * 4);

    // 冰盖与海洋的基准色
    const iceColor = isNorth ? NORTH_POLE_BASE_COLOR : SOUTH_POLE_BASE_COLOR;
    const oceanColor = isNorth ? NORTH_POLE_OCEAN_COLOR : SOUTH_POLE_OCEAN_COLOR;

    // 冰盖覆盖半径（归一化）：北极约 0.35（覆盖极点到约 88.3°），南极约 0.85（南极冰盖更大）
    // 这些值模拟 Natural Earth I 中冰盖的视觉比例
    const iceBaseRadius = isNorth ? 0.35 : 0.85;

    // fBM 噪声扰动冰缘的振幅：越大冰缘越不规则
    const iceEdgeNoiseAmplitude = isNorth ? 0.12 : 0.08;

    // 噪声频率基准（与纹理坐标相乘）
    const noiseFreqBase = 6.0;

    // 冰面纹理噪声：细微的明暗变化模拟冰裂纹/积雪分布
    const iceSurfaceNoiseScale = 12.0;
    // 冰面纹理噪声强度 [0,1]：越大冰面明暗变化越明显
    const iceSurfaceNoiseStrength = 0.08;

    // 海洋纹理噪声：模拟洋流/温度变化导致的色调微变
    const oceanNoiseScale = 8.0;
    const oceanNoiseStrength = 0.05;

    // 冰盖边缘过渡宽度（归一化半径单位）
    const edgeTransitionWidth = 0.03;

    // 大陆/岛屿轮廓颜色（仅北极使用，模拟格陵兰/加拿大北极群岛等陆地）
    const landColor: readonly [number, number, number, number] = [140, 135, 115, 255];

    // 北极大陆轮廓参数：使用极坐标下的函数式描述
    // 简化的大陆遮罩——在特定方位角+径向距离范围内标记为陆地
    // 真实 Natural Earth 数据需要矢量文件，此处用参数化近似
    const hasLandMask = isNorth;

    const halfSize = size * 0.5;
    // 随机种子偏移，北极和南极使用不同种子以避免纹理看起来完全对称
    const seedOffset = isNorth ? 0 : 1000;

    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            // 归一化坐标 [-1, 1]，中心为 (0, 0)
            const nx = (px - halfSize) / halfSize;
            const ny = (py - halfSize) / halfSize;

            // 到中心的径向距离
            const r = Math.sqrt(nx * nx + ny * ny);

            // 方位角 [0, 2π]
            const theta = Math.atan2(ny, nx);

            // 像素在纹理数组中的偏移（RGBA，4 字节/像素）
            const offset = (py * size + px) * 4;

            // 单位圆外部 → 透明（纹理正方形的四角不在极冠范围内）
            if (r > 1.0) {
                // 填充海洋色（而非透明），因为 clamp-to-edge 采样会拉伸边缘像素
                pixels[offset] = oceanColor[0];
                pixels[offset + 1] = oceanColor[1];
                pixels[offset + 2] = oceanColor[2];
                pixels[offset + 3] = oceanColor[3];
                continue;
            }

            // ── 冰盖边界计算（用 fBM 噪声扰动）──
            // 将极坐标 (r, θ) 转为噪声采样坐标
            const noiseX = Math.cos(theta) * noiseFreqBase + seedOffset;
            const noiseY = Math.sin(theta) * noiseFreqBase + seedOffset;
            // fBM 扰动值 ∈ [-amplitude, +amplitude]（中心化到 0）
            const edgeNoise = (fbm(noiseX, noiseY, 4) - 0.5) * 2.0 * iceEdgeNoiseAmplitude;
            // 扰动后的冰盖边界半径
            const iceBoundary = iceBaseRadius + edgeNoise;

            // ── 冰盖/海洋混合因子 ──
            // 1.0 = 纯冰盖，0.0 = 纯海洋，中间为过渡
            const iceFactor = 1.0 - smoothstep(
                iceBoundary - edgeTransitionWidth,
                iceBoundary + edgeTransitionWidth,
                r,
            );

            // ── 冰面纹理噪声 ──
            const iceNoiseVal = fbm(
                nx * iceSurfaceNoiseScale + seedOffset + 500,
                ny * iceSurfaceNoiseScale + seedOffset + 500,
                3,
            );
            // 冰面明暗扰动：中心化到 [-strength, +strength]
            const iceBrightness = 1.0 + (iceNoiseVal - 0.5) * 2.0 * iceSurfaceNoiseStrength;

            // ── 海洋纹理噪声 ──
            const oceanNoiseVal = fbm(
                nx * oceanNoiseScale + seedOffset + 1500,
                ny * oceanNoiseScale + seedOffset + 1500,
                3,
            );
            const oceanBrightness = 1.0 + (oceanNoiseVal - 0.5) * 2.0 * oceanNoiseStrength;

            // ── 基础颜色混合 ──
            let finalR = iceFactor * iceColor[0] * iceBrightness + (1 - iceFactor) * oceanColor[0] * oceanBrightness;
            let finalG = iceFactor * iceColor[1] * iceBrightness + (1 - iceFactor) * oceanColor[1] * oceanBrightness;
            let finalB = iceFactor * iceColor[2] * iceBrightness + (1 - iceFactor) * oceanColor[2] * oceanBrightness;

            // ── 北极大陆遮罩（简化参数化）──
            if (hasLandMask) {
                // 格陵兰（方位角 ≈ -40°~0°，即 320°~360°，径向 0.55~0.85）
                const greenlandAngle = theta < 0 ? theta + 2 * Math.PI : theta;
                const greenlandFactor = computeLandFactor(
                    greenlandAngle, r,
                    5.6, 6.28,      // 方位角范围（弧度）：约 320°~360°
                    0.50, 0.90,     // 径向范围
                    noiseFreqBase, seedOffset + 2000,
                );

                // 加拿大北极群岛（方位角 ≈ 210°~280°，径向 0.60~0.90）
                const canadaFactor = computeLandFactor(
                    greenlandAngle, r,
                    3.66, 4.89,     // 方位角范围：约 210°~280°
                    0.55, 0.92,     // 径向范围
                    noiseFreqBase, seedOffset + 3000,
                );

                // 斯瓦尔巴/新地岛（方位角 ≈ 30°~90°，径向 0.70~0.95）
                const svalbardFactor = computeLandFactor(
                    greenlandAngle, r,
                    0.52, 1.57,     // 方位角范围：约 30°~90°
                    0.65, 0.95,     // 径向范围
                    noiseFreqBase, seedOffset + 4000,
                );

                // 西伯利亚沿岸（方位角 ≈ 90°~180°，径向 0.75~0.98）
                const siberiaFactor = computeLandFactor(
                    greenlandAngle, r,
                    1.57, 3.14,     // 方位角范围：约 90°~180°
                    0.72, 0.98,     // 径向范围
                    noiseFreqBase, seedOffset + 5000,
                );

                // 将大陆色混入
                const totalLand = Math.min(1.0,
                    greenlandFactor + canadaFactor + svalbardFactor + siberiaFactor);
                finalR = finalR * (1 - totalLand) + landColor[0] * totalLand;
                finalG = finalG * (1 - totalLand) + landColor[1] * totalLand;
                finalB = finalB * (1 - totalLand) + landColor[2] * totalLand;
            }

            // ── 极点附近亮度渐变（中心略亮，模拟冰盖厚度→反射率梯度）──
            const centerGlow = 1.0 + (1.0 - r) * 0.03 * iceFactor;
            finalR *= centerGlow;
            finalG *= centerGlow;
            finalB *= centerGlow;

            // ── 写入像素 ──
            pixels[offset] = Math.max(0, Math.min(255, Math.round(finalR)));
            pixels[offset + 1] = Math.max(0, Math.min(255, Math.round(finalG)));
            pixels[offset + 2] = Math.max(0, Math.min(255, Math.round(finalB)));
            pixels[offset + 3] = 255;
        }
    }

    return pixels;
}

/**
 * 计算参数化大陆遮罩因子。
 * 在指定的方位角 + 径向距离范围内，使用 fBM 噪声扰动边界产生自然轮廓。
 *
 * @param angle - 当前像素的方位角 [0, 2π]
 * @param r - 当前像素的归一化径向距离 [0, 1]
 * @param angleMin - 大陆方位角起始（弧度）
 * @param angleMax - 大陆方位角结束（弧度）
 * @param rMin - 大陆径向距离起始
 * @param rMax - 大陆径向距离结束
 * @param noiseFreq - 噪声采样频率
 * @param seedOff - 噪声种子偏移
 * @returns 大陆覆盖因子 [0, 1]
 */
function computeLandFactor(
    angle: number,
    r: number,
    angleMin: number,
    angleMax: number,
    rMin: number,
    rMax: number,
    noiseFreq: number,
    seedOff: number,
): number {
    // 方位角范围检查（含 fBM 噪声扰动边界）
    const angleMid = (angleMin + angleMax) * 0.5;
    const angleHalf = (angleMax - angleMin) * 0.5;
    const angleDist = Math.abs(angle - angleMid);
    // 噪声扰动角度边界 ±10%
    const angleNoise = (fbm(
        Math.cos(angle) * noiseFreq + seedOff,
        Math.sin(angle) * noiseFreq + seedOff,
        3,
    ) - 0.5) * angleHalf * 0.3;
    const angleThreshold = angleHalf + angleNoise;

    if (angleDist > angleThreshold) { return 0; }

    // 径向范围检查（含 fBM 噪声扰动）
    const rMid = (rMin + rMax) * 0.5;
    const rHalf = (rMax - rMin) * 0.5;
    const rNoise = (fbm(
        r * noiseFreq + seedOff + 100,
        angle * noiseFreq + seedOff + 100,
        3,
    ) - 0.5) * rHalf * 0.4;

    const rLow = rMid - rHalf + rNoise;
    const rHigh = rMid + rHalf + rNoise;

    if (r < rLow || r > rHigh) { return 0; }

    // 角度方向的柔和衰减
    const angleFade = smoothstep(angleThreshold, angleThreshold * 0.7, angleDist);
    // 径向方向的柔和衰减
    const rFade = smoothstep(rLow, rLow + 0.03, r) * (1.0 - smoothstep(rHigh - 0.03, rHigh, r));

    return angleFade * rFade * 0.6;
}

// ════════════════════════════════════════════════════════════════
// §2 GPU 资源生命周期
// ════════════════════════════════════════════════════════════════

/**
 * 创建极地冰盖的全部 GPU 资源：网格 + 程序化纹理 + 缓冲区 + bind group。
 *
 * ## 创建顺序
 * 1. `tessellateGlobePolarCap` → CPU 网格（Float64 ECEF + Float32 normals/uvs + Uint32 indices）
 * 2. 索引缓冲（静态，上传一次）
 * 3. 顶点缓冲（预分配容量，每帧 RTE 更新数据）
 * 4. 程序化纹理（`generatePolarIceTexture` → GPU Texture）
 * 5. bind group（sampler + texture，复用 `refs.tileBindGroupLayout`）
 *
 * @param device - 已 `requestDevice()` 的 GPU 设备
 * @param refs - 已初始化的 globe GPU 资源（需含 sampler、tileBindGroupLayout）
 * @param state - 待填充的 PolarCapState
 * @returns 无返回值；失败保留原状态并传播结构化错误
 * @example createPolarCapResources(device, refs, state);
 *
 * @stability experimental
 */
export function createPolarCapResources(
    device: GPUDevice,
    refs: GlobeGPURefs,
    state: PolarCapState,
): void {
    if (!refs.resources || !refs.sampler || !refs.tileBindGroupLayout) return;
    if (state.northReady && state.southReady) return;
    const pending = createEmptyPolarCapState();
    try {
        // 两极在临时组中装配；任一极失败都不发布半套正式状态。
        pending.northMesh = tessellateGlobePolarCap(true);
        pending.northRTE = new Float32Array(pending.northMesh.vertexCount * VERTEX_FLOATS);
        uploadPolarCapMesh(refs, pending.northMesh, pending, true);
        uploadPolarCapTexture(device, refs, pending, true, generatePolarIceTexture(true), POLAR_TEXTURE_SIZE);
        pending.northReady = true;

        pending.southMesh = tessellateGlobePolarCap(false);
        pending.southRTE = new Float32Array(pending.southMesh.vertexCount * VERTEX_FLOATS);
        uploadPolarCapMesh(refs, pending.southMesh, pending, false);
        uploadPolarCapTexture(device, refs, pending, false, generatePolarIceTexture(false), POLAR_TEXTURE_SIZE);
        pending.southReady = true;
    } catch (cause) {
        destroyPolarCapResources(pending, refs.resources);
        throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED,
            'Polar cap resources could not be created.', {}, cause instanceof Error ? cause : undefined);
    }
    destroyPolarCapResources(state, refs.resources);
    Object.assign(state, pending);
}

/**
 * 分配极区网格，先保存 L1 所有权句柄，再上传索引，保证失败时可由临时组回滚。
 * @param refs - 本设备代次的 L1 服务
 * @param mesh - CPU ECEF 网格
 * @param state - 临时极区资源组
 * @param isNorth - true 为北极，false 为南极
 * @returns 无返回值
 * @example uploadPolarCapMesh(refs, mesh, pending, true);
 */
function uploadPolarCapMesh(refs: GlobeGPURefs, mesh: GlobeTileMesh, state: PolarCapState, isNorth: boolean): void {
    const resources = refs.resources!;
    const indexHandle = resources.bufferPool.acquire(mesh.indices.byteLength,
        GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        `Globe3D:polarCap:${isNorth ? 'north' : 'south'}:indexBuffer`);
    if (isNorth) state.northIndexHandle = indexHandle;
    else state.southIndexHandle = indexHandle;
    resources.uploader.updateBuffer(indexHandle, mesh.indices);

    const vertexHandle = resources.bufferPool.acquire(mesh.vertexCount * VERTEX_FLOATS * 4,
        GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        `Globe3D:polarCap:${isNorth ? 'north' : 'south'}:vertexBuffer`);
    if (isNorth) state.northVertexHandle = vertexHandle;
    else state.southVertexHandle = vertexHandle;
}

/**
 * 将完整绑定的新纹理交给状态，随后通过 L1 释放旧纹理。
 * @param refs - 当前设备服务
 * @param state - 极区状态
 * @param isNorth - 目标极区
 * @param handle - 已上传且完整绑定的新纹理所有权
 * @param bindGroup - 引用新纹理的绑定组
 * @returns 无返回值
 * @example publishPolarTexture(refs, state, true, handle, bindGroup);
 */
function publishPolarTexture(refs: GlobeGPURefs, state: PolarCapState, isNorth: boolean,
    handle: TextureHandle, bindGroup: GPUBindGroup): void {
    const previous = isNorth ? state.northTextureHandle : state.southTextureHandle;
    if (isNorth) {
        state.northTextureHandle = handle;
        state.northBindGroup = bindGroup;
    } else {
        state.southTextureHandle = handle;
        state.southBindGroup = bindGroup;
    }
    refs.sceneVersion++; // Publish a visual revision only after the complete texture/binding replacement.
    if (previous) refs.resources!.textureManager.release(previous);
}

/**
 * 通过 L1 创建并上传程序纹理，绑定失败时回收未发布的句柄。
 * @param device - 当前 GPU 设备
 * @param refs - 本设备 L1 服务及采样布局
 * @param state - 临时极区状态
 * @param isNorth - 目标极区
 * @param pixels - RGBA8 像素
 * @param size - 正方形边长，单位像素
 * @returns 无返回值
 * @example uploadPolarCapTexture(device, refs, pending, true, pixels, size);
 */
function uploadPolarCapTexture(device: GPUDevice, refs: GlobeGPURefs, state: PolarCapState,
    isNorth: boolean, pixels: Uint8Array, size: number): void {
    const manager = refs.resources!.textureManager;
    const handle = manager.create({ size: { width: size, height: size }, format: 'rgba8unorm-srgb',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST },
        `Globe3D:polarCap:${isNorth ? 'north' : 'south'}:texture`);
    try {
        device.queue.writeTexture({ texture: handle.texture }, pixels.buffer as ArrayBuffer,
            { bytesPerRow: size * 4, offset: pixels.byteOffset }, { width: size, height: size });
        const bindGroup = device.createBindGroup({
            layout: refs.tileBindGroupLayout!,
            entries: [{ binding: 0, resource: refs.sampler! }, { binding: 1, resource: handle.view }],
            label: `Globe3D:polarCap:${isNorth ? 'north' : 'south'}:bindGroup`,
        });
        publishPolarTexture(refs, state, isNorth, handle, bindGroup);
    } catch (cause) {
        manager.release(handle);
        throw cause;
    }
}

/**
 * 加载并原子替换极区纹理；请求失败保留旧纹理并传播结构化错误，销毁取消不报故障。
 * @param url - 正方形 PNG/JPEG/WebP 影像 URL
 * @param isNorth - 目标极区
 * @param device - 当前 GPU 设备
 * @param refs - 本设备服务和采样布局
 * @param state - 持有请求身份的极区状态
 * @param isDestroyed - 实例已销毁检查
 * @returns 完成、取消或失败的异步结果
 * @stability internal
 * @example await loadPolarCapTextureFromUrl(url, true, device, refs, state, isDestroyed);
 */
export async function loadPolarCapTextureFromUrl(url: string, isNorth: boolean, device: GPUDevice,
    refs: GlobeGPURefs, state: PolarCapState, isDestroyed: () => boolean): Promise<void> {
    const resources = refs.resources;
    if (!resources || isDestroyed() || (isNorth ? state.northLoading : state.southLoading)) return;
    const controller = new AbortController();
    if (isNorth) { state.northRequest = controller; state.northLoading = true; }
    else { state.southRequest = controller; state.southLoading = true; }
    const isCurrent = (): boolean => !isDestroyed() && refs.resources === resources
        && (isNorth ? state.northRequest : state.southRequest) === controller;
    let bitmap: ImageBitmap | null = null;
    let handle: TextureHandle | null = null;
    // 超时覆盖 body 与解码；原生解码不可取消，晚到结果仍须关闭且不得发布。
    let timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(() => controller.abort(
        new DOMException('Polar texture loading timed out.', 'TimeoutError')), POLAR_TEXTURE_LOAD_TIMEOUT_MS);
    const clearRequestTimeout = (): void => {
        if (timeoutId !== null) { clearTimeout(timeoutId); timeoutId = null; }
    };
    // 销毁时立即清除计时器，不等待不可取消的原生解码结束。
    controller.signal.addEventListener('abort', clearRequestTimeout, { once: true });
    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!isCurrent()) return;
        controller.signal.throwIfAborted();
        if (!response.ok) throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED,
            'Polar texture HTTP request failed.', { url, status: response.status });
        const blob = await response.blob();
        if (!isCurrent()) return;
        controller.signal.throwIfAborted();
        bitmap = await createImageBitmap(blob);
        if (!isCurrent()) return;
        controller.signal.throwIfAborted();

        handle = resources.textureManager.create({
            size: { width: bitmap.width, height: bitmap.height }, format: 'rgba8unorm-srgb',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        }, `Globe3D:polarCap:${isNorth ? 'north' : 'south'}:urlTexture`);
        device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: handle.texture },
            { width: bitmap.width, height: bitmap.height });
        const bindGroup = device.createBindGroup({
            layout: refs.tileBindGroupLayout!,
            entries: [{ binding: 0, resource: refs.sampler! }, { binding: 1, resource: handle.view }],
            label: `Globe3D:polarCap:${isNorth ? 'north' : 'south'}:urlBindGroup`,
        });
        publishPolarTexture(refs, state, isNorth, handle, bindGroup);
        handle = null;
    } catch (cause) {
        if (isCurrent()) throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED,
            'Polar texture could not be loaded.', { url, pole: isNorth ? 'north' : 'south' },
            cause instanceof Error ? cause : undefined);
    } finally {
        if (handle) resources.textureManager.release(handle);
        bitmap?.close();
        clearRequestTimeout();
        controller.signal.removeEventListener('abort', clearRequestTimeout);
        // 只清除本请求的标志，防止旧 finally 覆盖重建后新请求的状态。
        if (isNorth && state.northRequest === controller) { state.northRequest = null; state.northLoading = false; }
        if (!isNorth && state.southRequest === controller) { state.southRequest = null; state.southLoading = false; }
    }
}

/**
 * 在当前渲染通道中绘制北极和南极冰盖。
 * 复用 `globePipeline`（相同的顶点 layout + bind group layout），
 * 每帧将 CPU 侧 ECEF 网格转为 RTE Float32 后上传顶点缓冲。
 *
 * ## 调用时序
 * 必须在 `renderGlobeTiles` 之后、`renderAtmosphere` 之前调用，
 * 冰盖与瓦片同用 `greater` 反向深度测试；边缘交叠按实际几何深度遮挡。
 *
 * ## 每帧开销
 * - 2× `meshToRTEInto`（复用预分配数组完成 CPU Float64→Float32）
 * - 2× `writeBuffer`（GPU 上传，约 16KB/极）
 * - 2× `drawIndexed`（GPU 绘制，约 3000 三角形/极）
 *
 * @param pass - 已开始的主渲染通道（已 setPipeline + setBindGroup(0)）
 * @param gc - 当前帧 Globe 相机（含 cameraECEF 用于 RTE 减法）
 * @param refs - globe pipeline 和 camera/tileParams bind group
 * @param state - PolarCapState（含网格和纹理）
 * @returns 本次绘制的 draw call 数（0、1 或 2）
 *
 * @stability experimental
 * @example const draws = renderPolarCaps(pass, camera, refs, state);
 */
export function renderPolarCaps(
    pass: GPURenderPassEncoder,
    gc: GlobeCamera,
    refs: GlobeGPURefs,
    state: PolarCapState,
): number {
    if (!refs.globePipeline || !refs.cameraBindGroup || !refs.tileParamsBindGroup || !refs.resources) {
        return 0;
    }

    // 确保 pipeline 和 group(0)/(2) 已设置
    // renderGlobeTiles 已设置过，但如果极地冰盖在其他位置被调用也需要兜底
    pass.setPipeline(refs.globePipeline);
    pass.setBindGroup(0, refs.cameraBindGroup);
    pass.setBindGroup(2, refs.tileParamsBindGroup);

    // TileParams: UV 偏移 (0,0) + 缩放 (1,1) — 极地冰盖使用全纹理 UV [0,1]
    _tileParamsData[0] = 0;
    _tileParamsData[1] = 0;
    _tileParamsData[2] = 1;
    _tileParamsData[3] = 1;
    _tileParamsData[4] = 1;
    _tileParamsData[5] = 0;
    _tileParamsData[6] = 0;
    _tileParamsData[7] = 0;
    refs.resources!.uploader.writeUniform(refs.tileParamsHandle!, _tileParamsData);

    let drawCalls = 0;

    // ── 北极冰盖 ──
    drawCalls += renderSinglePolarCap(refs.resources, pass, gc, state, true);

    // ── 南极冰盖 ──
    drawCalls += renderSinglePolarCap(refs.resources, pass, gc, state, false);

    return drawCalls;
}

/**
 * 渲染单个极地冰盖（北极或南极）。
 * 将 ECEF 网格转为 RTE 交错格式并上传到预分配的顶点缓冲，然后 drawIndexed。
 *
 * @param resources - 本设备代次的 L1 服务
 * @param pass - 渲染通道
 * @param gc - Globe 相机
 * @param state - PolarCapState
 * @param isNorth - true=北极，false=南极
 * @returns 0 或 1（是否执行了 draw call）
 * @example renderSinglePolarCap(resources, pass, camera, state, true);
 */
function renderSinglePolarCap(
    resources: NonNullable<GlobeGPURefs['resources']>,
    pass: GPURenderPassEncoder,
    gc: GlobeCamera,
    state: PolarCapState,
    isNorth: boolean,
): number {
    const mesh = isNorth ? state.northMesh : state.southMesh;
    const indexBuffer = isNorth ? state.northIndexHandle : state.southIndexHandle;
    const vertexBuffer = isNorth ? state.northVertexHandle : state.southVertexHandle;
    const bindGroup = isNorth ? state.northBindGroup : state.southBindGroup;
    const ready = isNorth ? state.northReady : state.southReady;
    const rteVerts = isNorth ? state.northRTE : state.southRTE;

    // 任一资源缺失则跳过
    if (!mesh || !indexBuffer || !vertexBuffer || !bindGroup || !ready || !rteVerts) {
        return 0;
    }

    // CPU 侧 ECEF → RTE 转换（Float64 减相机 ECEF，输出 Float32 交错数组）
    meshToRTEInto(rteVerts, mesh, gc.cameraECEF);

    // 上传 RTE 顶点数据到预分配的缓冲
    resources.uploader.updateBuffer(vertexBuffer, rteVerts);

    // 纹理统一放在 group(3)，与 Globe 表面模块保持相同 ABI。
    pass.setBindGroup(3, bindGroup);

    // 绑定顶点与索引缓冲
    pass.setVertexBuffer(0, vertexBuffer.buffer);
    pass.setIndexBuffer(indexBuffer.buffer, 'uint32');

    // 绘制
    pass.drawIndexed(mesh.indexCount);

    return 1;
}

// ════════════════════════════════════════════════════════════════
// §5 销毁
// ════════════════════════════════════════════════════════════════

/**
 * 释放极地冰盖的所有 GPU 资源，并将 state 字段重置为 null/false。
 * 必须在 `destroyGlobeGPUResources` 之前调用。
 *
 * @param state - 待清理的 PolarCapState
 * @param resources - 创建句柄的 L1 服务；null 表示该设备服务已整体销毁
 * @returns 无返回值；重复销毁不重复释放原生资源
 * @example destroyPolarCapResources(state, refs.resources);
 *
 * @stability experimental
 */
export function destroyPolarCapResources(state: PolarCapState, resources: GlobeGPURefs['resources']): void {
    // 先撤销请求身份，再取消网络；旧 finally 不得清理重建后新请求的标志。
    const northRequest = state.northRequest;
    const southRequest = state.southRequest;
    state.northRequest = null;
    state.southRequest = null;
    northRequest?.abort();
    southRequest?.abort();

    // 索引缓冲
    if (state.northIndexHandle) {
        resources?.bufferPool.destroy(state.northIndexHandle);
        state.northIndexHandle = null;
    }
    if (state.southIndexHandle) {
        resources?.bufferPool.destroy(state.southIndexHandle);
        state.southIndexHandle = null;
    }

    // 顶点缓冲
    if (state.northVertexHandle) {
        resources?.bufferPool.destroy(state.northVertexHandle);
        state.northVertexHandle = null;
    }
    if (state.southVertexHandle) {
        resources?.bufferPool.destroy(state.southVertexHandle);
        state.southVertexHandle = null;
    }

    // 纹理
    if (state.northTextureHandle) {
        resources?.textureManager.release(state.northTextureHandle);
        state.northTextureHandle = null;
    }
    if (state.southTextureHandle) {
        resources?.textureManager.release(state.southTextureHandle);
        state.southTextureHandle = null;
    }

    // bind group 无需手动销毁（WebGPU 规范：bind group 生命周期由关联资源管理）
    state.northBindGroup = null;
    state.southBindGroup = null;

    // CPU 网格释放引用
    state.northMesh = null;
    state.southMesh = null;
    state.northRTE = null;
    state.southRTE = null;

    // 重置标志
    state.northLoading = false;
    state.southLoading = false;
    state.northReady = false;
    state.southReady = false;
}
