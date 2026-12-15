/**
 * @module preset-3d/globe-render
 * @description
 * 单帧 **主渲染通道**内的子步骤：天穹 → 地球瓦片（多 draw）→ 大气。
 * 不负责 `beginRenderPass` / `endPass` 之外的全局状态；由 {@link import('./globe-3d.ts').Globe3D} `_renderFrame` 编排。
 *
 * @stability experimental
 */

import type { GlobeTileID, GlobeCamera } from '../../globe/src/index.ts';
import type { TilingScheme } from '../../core/src/geo/tiling-scheme.ts';
import type { GlobeCelestialState } from '../../core/src/index.ts';
import { writeGlobeSolarUniforms, writeGlobeLunarUniforms } from '../../gpu/src/index.ts';
import {
    meshToRTE,
    meshToRTEInto,
    writeGlobeImageryRegion,
} from '../../globe/src/index.ts';
import { _skyUniformData, _tileParamsData } from './globe-buffers.ts';
import type { GlobeGPURefs, TileManagerState } from './globe-types.ts';
import { getOrCreateTileMesh, touchTileLRU, loadTileTexture, flushPendingDestroys } from './globe-tiles.ts';

export { flushPendingDestroys };

/** 当前绘制的原生影像坐标，异步加载前按值复制三个分量，不持有该暂存对象。 */
const _imageryCoord = { z: 0, x: 0, y: 0 };

/** 每帧复用，避免每瓦片 `new Float32Array`；按需扩容以覆盖最大细分顶点数 */
let _rteScratch = new Float32Array(4096 * 8);

/**
 * 绘制全屏天穹：上传 `inverseVP_RTE` 与海拔，每帧新建 sky bind group（layout 来自 pipeline）。
 *
 * @param device - GPU 设备
 * @param pass - 已开始的主 color+depth pass
 * @param gc - 含 `inverseVP_RTE`、`altitude`
 * @param refs - 需含天空管线、Uniform 句柄及 L1 服务
 * @param celestial - 当前观察者和 UTC 时间的共享天体状态
 * @param sunEnabled - 太阳盘可见性，不影响日照方向
 * @param moonTexture - 已就绪的月面颜色；null 时不显示月球
 * @param gradientEnabled - 旧渐变兼容入口；物理大气生产路径关闭此项
 * @param renderInverseVP - Optional inverse VP matching the current jittered raster projection.
 * @returns 无返回值；向当前背景通道编码绘制。
 * @stability experimental
 * @example renderSkyDome(device, pass, camera, refs, frame.celestial, true);
 */
export function renderSkyDome(
    device: GPUDevice,
    pass: GPURenderPassEncoder,
    gc: GlobeCamera,
    refs: GlobeGPURefs,
    celestial?: GlobeCelestialState,
    sunEnabled = true,
    moonTexture: GPUTextureView | null = null,
    gradientEnabled = true,
    renderInverseVP?: ArrayLike<number>,
): void {
    if (!refs.skyPipeline || !refs.skyUniformHandle || !refs.resources) { return; }

    _skyUniformData.set(renderInverseVP ?? gc.inverseVP_RTE, 0);
    _skyUniformData[16] = gc.altitude;
    _skyUniformData[17] = 0;
    _skyUniformData[18] = 0;
    _skyUniformData[19] = 0;
    _skyUniformData[20] = gradientEnabled ? 1 : 0;
    writeGlobeSolarUniforms(_skyUniformData, celestial, sunEnabled);
    writeGlobeLunarUniforms(_skyUniformData, celestial, moonTexture !== null);

    refs.resources.uploader.writeUniform(refs.skyUniformHandle, _skyUniformData);

    const skyBG = device.createBindGroup({
        layout: refs.skyPipeline.getBindGroupLayout(0),
        entries: [{
            binding: 0,
            resource: { buffer: refs.skyUniformHandle.buffer },
        }],
        label: 'Globe3D:skyBG',
    });

    pass.setPipeline(refs.skyPipeline);
    pass.setBindGroup(0, skyBG);
    if (refs.skyTextureLayout && refs.skyTextureSampler) {
        const view = moonTexture ?? refs.fallbackHandle!.view;
        if (view !== refs.skyTextureView || !refs.skyTextureGroup) {
            refs.skyTextureGroup = device.createBindGroup({ layout: refs.skyTextureLayout, label: 'Globe3D:sky-textures', entries: [
                { binding: 0, resource: refs.skyTextureSampler }, { binding: 1, resource: view },
            ] });
            refs.skyTextureView = view;
        }
        pass.setBindGroup(3, refs.skyTextureGroup);
    }
    pass.draw(3);
}

/**
 * 遍历可见瓦片：触发异步加载、绑定纹理/RTE 顶点、indexed draw。
 *
 * @param device - GPU 设备
 * @param pass - 主 pass
 * @param gc - 当前帧 Globe 相机（RTE 减相机 ECEF）
 * @param tiles - `coveringTilesGlobe` 输出
 * @param refs - globe pipeline 与 bind group
 * @param tileState - 纹理 LRU 与网格缓存
 * @param isDestroyed - 若实例已销毁则中止异步纹理回调
 * @returns 统计本遍绘制的瓦片数与 draw call 增量
 *
 * @remarks
 * 顶点缓冲来自 {@link CachedMesh.vertexHandle}，每帧仅 `writeBuffer` 更新 RTE。
 */
export function renderGlobeTiles(
    device: GPUDevice,
    pass: GPURenderPassEncoder,
    gc: GlobeCamera,
    tiles: GlobeTileID[],
    refs: GlobeGPURefs,
    tileState: TileManagerState,
    scheme: TilingScheme,
    opacity: number,
    isDestroyed: () => boolean,
): { tilesRendered: number; drawCalls: number } {
    tileState.hasVisibleImagery = false;
    if (!refs.globePipeline || !refs.cameraBindGroup || !refs.tileParamsBindGroupLayout) {
        return { tilesRendered: 0, drawCalls: 0 };
    }

    pass.setPipeline(refs.globePipeline);
    pass.setBindGroup(0, refs.cameraBindGroup);

    let tilesRendered = 0;
    let drawCalls = 0;

    for (let i = 0; i < tiles.length; i++) {
        const tile = tiles[i];
        const source = tileState.imageryEnabled ? tileState.tileSource : null;
        let tileBG = refs.fallbackBindGroup;

        // 几何层级与原生层级独立。共享同一祖先的子网格只触发一次请求。
        if (source) {
            const nativeLevel = Math.min(tile.z, source.maxZoom);
            let targetLevel = nativeLevel;
            let pendingKey: string | undefined;
            let nativeX = 0, nativeY = 0;
            for (let level = nativeLevel; level >= source.minZoom; level--) {
                const request = writeGlobeImageryRegion(_imageryCoord, _tileParamsData, tile, level);
                if (!request) break;
                const key = `${request.z}/${request.x}/${request.y}`;
                // 仅确认空缺才能逐层降低目标。正在加载或退避时继续使用已有祖先，不并发请求中间各级。
                if (tileState.missingQuadkeys?.has(key)) {
                    if (level === targetLevel) targetLevel--;
                    continue;
                }
                const cached = tileState.tileCache.get(key);

                // 先找最近的可用祖先。逐级写入复用的 UV 缓冲，所以只复制原生层坐标值。
                if (!cached || cached.loadError) {
                    if (level === targetLevel) {
                        pendingKey = key;
                        nativeX = request.x;
                        nativeY = request.y;
                    } else if (level === source.minZoom) {
                        // 空缓存每个可见分支只补一张最低有效级别影像，共用祖先的网格由加载器去重。
                        loadTileTexture(key, request.z, request.x, request.y, device, refs, tileState, isDestroyed);
                    }
                }
                if (!cached?.textureReady || !cached.textureHandle || !cached.bindGroup) continue;
                tileBG = cached.bindGroup;
                touchTileLRU(tileState, key);
                break;
            }

            // 先让起始影像进入队列，随后加载目标层。已有可用祖先时只需请求目标层。
            if (pendingKey) {
                loadTileTexture(pendingKey, targetLevel, nativeX, nativeY, device, refs, tileState, isDestroyed);
            }
        }
        if (!tileBG) continue;

        // 纯色地球与暂时缺图使用相同的整幅兜底纹理，不沿用上一个网格的偏移。
        if (tileBG === refs.fallbackBindGroup) {
            _tileParamsData[0] = _tileParamsData[1] = 0;
            _tileParamsData[2] = _tileParamsData[3] = 1;
        }

        const meshData = getOrCreateTileMesh(
            device,
            tile.z, tile.x, tile.y,
            tileState.meshCache,
            scheme,
            refs.tileParamsBindGroupLayout,
            refs.resources!,
            tileState.pendingDestroyBuffers,
        );
        if (!meshData) { continue; }

        const vCount = meshData.mesh.vertexCount;
        const rteFloats = vCount * 8;
        if (_rteScratch.length < rteFloats) {
            _rteScratch = new Float32Array(rteFloats);
        }
        meshToRTEInto(_rteScratch, meshData.mesh, gc.cameraECEF);
        const rteBytes = rteFloats * 4;
        device.queue.writeBuffer(
            meshData.vertexHandle.buffer,
            0,
            _rteScratch.buffer as ArrayBuffer,
            _rteScratch.byteOffset,
            rteBytes,
        );

        _tileParamsData[4] = opacity;
        _tileParamsData[5] = 0;
        _tileParamsData[6] = 0;
        _tileParamsData[7] = 0;
        refs.resources!.uploader.writeUniform(meshData.tileParamsHandle, _tileParamsData);

        pass.setBindGroup(3, tileBG);
        pass.setBindGroup(2, meshData.tileParamsBindGroup);

        pass.setVertexBuffer(0, meshData.vertexHandle.buffer);
        pass.setIndexBuffer(meshData.indexHandle.buffer, 'uint32');
        pass.drawIndexed(meshData.mesh.indexCount);

        // 只计算实际发出的绘制。缓存中存在离屏纹理或绘制纯色网格都不能代表当前视口有图。
        if (tileBG !== refs.fallbackBindGroup) tileState.hasVisibleImagery = true;
        tilesRendered++;
        drawCalls++;
    }

    return { tilesRendered, drawCalls };
}

/**
 * RTE 更新大气顶点缓冲并 `drawIndexed`；须在瓦片之后、同一 pass 内调用以叠加混合。
 *
 * @param device - GPU 设备
 * @param pass - 主 pass
 * @param gc - 相机 ECEF 用于 `meshToRTE`
 * @param refs - 大气 pipeline、索引/顶点缓冲、`cameraBindGroup`
 */
export function renderAtmosphere(
    device: GPUDevice,
    pass: GPURenderPassEncoder,
    gc: GlobeCamera,
    refs: GlobeGPURefs,
): void {
    if (!refs.atmoPipeline || !refs.cameraBindGroup
        || !refs.atmoMesh || !refs.atmoIndexHandle || !refs.atmoVertexHandle || !refs.resources) {
        return;
    }

    const rteVerts = meshToRTE(refs.atmoMesh, gc.cameraECEF);

    refs.resources.uploader.updateBuffer(refs.atmoVertexHandle, rteVerts);

    pass.setPipeline(refs.atmoPipeline);
    pass.setBindGroup(0, refs.cameraBindGroup);

    pass.setVertexBuffer(0, refs.atmoVertexHandle.buffer);
    pass.setIndexBuffer(refs.atmoIndexHandle.buffer, 'uint32');

    pass.drawIndexed(refs.atmoMesh.indexCount);
}
