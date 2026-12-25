import { constrainCameraToTerrain, createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { terrainPixelSpace } from '../../src/packages/camera-25d/src/terrain-camera.ts';
import { tileToBBox } from '../../src/packages/core/src/geo/mercator.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';
import { REVERSED_DEPTH_CLEAR, SCENE_DEPTH_FORMAT } from '../../src/packages/core/src/math/depth.ts';
import type { CameraState, Viewport } from '../../src/packages/core/src/types/viewport.ts';
import { createDeviceManager, createGPUMemoryTracker } from '../../src/packages/gpu/src/index.ts';
import { computeRasterCoveringTiles } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { RasterTerrainSurface, type SurfaceTile } from '../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts';
import { terrainPipeline } from '../../src/packages/layer-tile-raster/src/terrain-pipeline.ts';
import { NO_ANCESTOR, TerrainImages } from '../../src/packages/layer-tile-raster/src/terrain-imagery.ts';
import { createLayerShaderServices, createRenderResourceScope, type RenderResourceServices } from '../../src/packages/runtime/src/index.ts';
import type { TerrainSurfaceSource } from '../../src/packages/scene/src/terrain-surface.ts';

/** 固定相机和离屏附件，无需浏览器窗口具备对应的 CSS 尺寸。 */
const VIEW: Viewport = { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 };
const ZOOM = 14;
const WEST = 13488;
const SEAM = 6208;
const HEIGHT = 1200;
const FORMAT = 'rgba8unorm';
/** 红通道的 256 个值逐行编码 V 坐标，透明度专用于区分背景。 */
const ROWS = 256;
const RGBA = 4;
// 该窗口避开外轮廓，并完整覆盖 y6207 南边在 1200 米及 0 米的投影 [396.61, 689.36]。
const ROI = { x: 152, y: 320, width: 896, height: 416 };
const PIXELS = ROI.width * ROI.height;
/** 本窗口内稳态每个纹理行投影不足 3 px，给临时坡面留出余量，旧竖墙长约 293 px。 */
const STRETCH_PX = 32;
/** 回归场景固定六块一批。最后一批过渡耗时 250 ms，额外预留两帧。 */
const BATCH = 6;
const SETTLE_MS = 285;
type Log = (line: string) => void;

/**
 * 使用生产管线的前三组布局，上传真实 VP、无调色样式和行号纹理。
 * @param device 当前设备。
 * @param services 本次验证独有的资源作用域。
 * @param camera 已对准 1200 米高程的相机。
 * @returns 与 RasterTerrainSurface 共用显式布局的绑定组。
 * @example const groups = await bindings(device, scope.services, camera)
 */
async function bindings(device: GPUDevice, services: RenderResourceServices, camera: CameraState) {
  const pipeline = await terrainPipeline(services, device, FORMAT);
  const { bufferPool, uploader } = services;

  /**
   * 为相机或样式创建作用域托管的 Uniform。
   * @param index 生产管线的组号。
   * @param values WGSL 对齐数据。
   * @returns 绘制绑定组和可供后续更新矩阵的 L1 缓冲句柄。
   * @example uniform(0, camera.vpMatrix)
   */
  function uniform(index: number, values: Float32Array) {
    const handle = bufferPool.acquire(values.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    uploader.writeUniform(handle, values);
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(index),
      entries: [{ binding: 0, resource: { buffer: handle.buffer, size: values.byteLength } }] });
    return { group, handle };
  }

  // 每行恰好 256 字节，颜色只随 V 变化，避免透视下 U 的变化掩盖同一行被竖向拉伸。
  const width = 256 / RGBA;
  const data = new Uint8Array(width * ROWS * RGBA);
  for (let row = 0; row < ROWS; row++) {
    for (let x = 0; x < width; x++) {
      const offset = (row * width + x) * RGBA;
      data[offset] = row;
      data[offset + 1] = ROWS - 1 - row;
      data[offset + 2] = row % 2 ? 255 : 0;
      data[offset + 3] = 255;
    }
  }
  const texture = uploader.uploadTextureFromBuffer(data, width, ROWS, { format: FORMAT });
  const images = new TerrainImages(device, device.createSampler({ minFilter: 'nearest', magFilter: 'nearest' }));
  const imagery = images.single(texture.texture).group;
  const view = uniform(0, camera.vpMatrix);
  return { camera: view.group, cameraBuffer: view.handle, style: uniform(1, new Float32Array(4)).group, imagery, images };
}

/**
 * 将已知平面 z = slope * x + h 变换至裁剪空间，直接核对每个像素中心应有的反向深度。
 * 此基准不读取地表采样结果、顶点缓冲或过渡参数。
 * @param camera 本帧上传的视角。
 * @param depth GPU 实际回读。
 * @param height 中心点的已夸张高程，米。
 * @param slope 对应墨卡托像素坐标系的东西坡度。
 * @returns 检测窗口内最大的相对深度差。
 * @example planeDepthError(camera, depth, 1800, 0.09)
 */
function planeDepthError(camera: CameraState, depth: Float32Array, height: number, slope: number): number {
  const inverse = camera.inverseVPMatrix;
  const h = height * terrainPixelSpace(camera).ppm;
  const normal = [0, 4, 8, 12].map(i => inverse[i + 2] - slope * inverse[i] - h * inverse[i + 3]);
  if (normal.some(n => !Number.isFinite(n)) || normal[2] === 0) return Infinity;

  // 左上角为屏幕原点，纵轴转为 NDC 时反向。z/w 是屏幕坐标的仿射函数。
  let worst = 0;
  for (let row = 0; row < ROI.height; row++) {
    const y = 1 - 2 * (ROI.y + row + 0.5) / VIEW.height;
    for (let col = 0; col < ROI.width; col++) {
      const x = 2 * (ROI.x + col + 0.5) / VIEW.width - 1;
      const expected = -(normal[0] * x + normal[1] * y + normal[3]) / normal[2];
      if (!(expected > 0 && expected <= 1)) return Infinity;
      worst = Math.max(worst, Math.abs(depth[row * ROI.width + col] / expected - 1));
    }
  }
  return worst;
}

/**
 * 按北到南建立 3 列 × 4 行的覆盖，先采样的两行与待处理的两行共享中心边。
 * @param bindGroup 已有影像。
 * @param mixed 是否将紧邻南侧的一行替换为 z15 子瓦片。
 * @returns 无父子重叠的覆盖，子瓦片仍采样相应的父纹理象限。
 * @example const tiles = coverage(imagery, false)
 */
function coverage(bindGroup: GPUBindGroup, mixed: boolean): SurfaceTile[] {
  const tiles: SurfaceTile[] = [];
  for (let y = SEAM - 2; y < SEAM + 2; y++) {
    const split = mixed && y === SEAM;
    const factor = split ? 2 : 1;
    for (let x = WEST; x < WEST + 3; x++) {
      for (let dy = 0; dy < factor; dy++) for (let dx = 0; dx < factor; dx++) {
        tiles.push({
          targetCoord: { z: split ? ZOOM + 1 : ZOOM, x: x * factor + dx, y: y * factor + dy },
          entry: { bindGroup, fadeProgress: 1 },
          uvOffset: [dx / factor, dy / factor], uvScale: [1 / factor, 1 / factor],
        });
      }
    }
  }
  return tiles;
}

/**
 * 比较颜色覆盖与独立的反向深度覆盖，沿屏幕每列测量同一纹理行占据的最长连续区段。
 * @param rgba 实际渲染到颜色附件的紧密 RGBA8 像素。
 * @param depth 同次提交的浮点深度。
 * @param reference 可选恒高稳态帧，统计纹理行发生变化的像素数。
 * @returns 内部裂缝、重复行长度、不同纹理行数及像素差异。
 * @example const stats = measure(rgba, depth)
 */
function measure(rgba: Uint8Array, depth: Float32Array, reference?: Uint8Array) {
  if (rgba.length !== PIXELS * RGBA || depth.length !== PIXELS) {
    throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, '回读范围与检测窗口不匹配');
  }
  const rows = new Set<number>();
  let gaps = 0, invalidDepth = 0, longest = 0, stretched = 0, changed = 0;
  for (let x = 0; x < ROI.width; x++) {
    let previous = -1, run = 0, peak = 0;
    for (let y = 0; y < ROI.height; y++) {
      const i = y * ROI.width + x;
      if (!(depth[i] > REVERSED_DEPTH_CLEAR && depth[i] <= 1)) invalidDepth++;
      if (rgba[i * RGBA + 3] !== 255) { gaps++; run = 0; continue; }

      // UV 到纹理行是离散映射，读回红通道即可精确判别相邻像素是否重复。
      const row = rgba[i * RGBA];
      rows.add(row);
      if (reference && reference[i * RGBA] !== row) changed++;
      run = previous === row ? run + 1 : 1;
      previous = row;
      peak = Math.max(peak, run);
    }
    if (peak >= STRETCH_PX) stretched++;
    longest = Math.max(longest, peak);
  }
  return { gaps, invalidDepth, longest, stretched, changed, rows: rows.size };
}

/**
 * 从同一生产实例依次切换高程源。每次切换均清空几何缓存，避免旧的命中值掩盖缺测。
 * @param device 当前测试设备。
 * @param services L1 资源管理器和生产着色器服务。
 * @param log 网页可见的证据输出。
 * @returns 所有帧的颜色、深度、有效绘制和分批调度断言是否通过。
 * @example await scenarios(device, scope.services, log)
 */
async function scenarios(device: GPUDevice, services: RenderResourceServices, log: Log): Promise<boolean> {
  const controller = createCamera25D({ center: [116.3974, 39.9093], zoom: ZOOM, pitch: 75 * Math.PI / 180, bearing: 0 });
  let camera = constrainCameraToTerrain(controller.update(0, VIEW), VIEW, () => HEIGHT);
  controller.destroy();
  const groups = await bindings(device, services, camera);
  const { textureManager, uploader } = services;
  const size = { width: VIEW.physicalWidth, height: VIEW.physicalHeight };
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
  const color = textureManager.create({ size, format: FORMAT, usage });
  const depth = textureManager.create({ size, format: SCENE_DEPTH_FORMAT, usage });
  const surface = new RasterTerrainSurface(device, [], services, FORMAT);
  let passed = true;
  let reference: Uint8Array | undefined;

  /**
   * 逐帧回读生产管线。显式额度走预设的先准备、再编码路径，零额度不得在编码时重新采样。
   * @param tiles 覆盖本次窗口的影像。
   * @param source 当前高程源，保持实例以跨帧复用缓存。
   * @param grant 指定共享额度时同步传递同一帧的时刻。
   * @param now 确定性帧时间，毫秒。未指定时使用实际时钟。
   * @returns 剩余网格数及颜色和深度快照。
   * @example const frame = await draw(tiles, source, 0)
   */
  async function draw(tiles: readonly SurfaceTile[], source: TerrainSurfaceSource, grant?: number, now = performance.now()) {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: color.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
      depthStencilAttachment: { view: depth.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: REVERSED_DEPTH_CLEAR },
    });
    if (grant !== undefined) {
      surface.prepare(tiles, source);
      if (!surface.prepareFrame(pass, camera, tiles, source, grant, now)) {
        throw new GeoForgeError(GeoForgeErrorCode.SUBMISSION_FAILED, '地表未能在编码前完成准备');
      }
    }
    surface.encode(pass, camera, tiles, source, groups.camera, groups.style, 1);
    pass.end();
    device.queue.submit([encoder.finish()]);

    const pending = surface.prepare(tiles, source);
    const { x, y, width, height } = ROI;
    const rgba = new Uint8Array(await uploader.readbackTexture(color, x, y, width, height));
    const depths = new Float32Array(await uploader.readbackTexture(depth, x, y, width, height));
    return { pending, rgba, depths };
  }

  /**
   * 单独提交每一帧，先完成当前帧的回读再允许下一批网格或 Uniform 覆盖其资源。
   * @param label 结果行名称。
   * @param sample 高程数据，null 表示当前尚未覆盖。
   * @param mixed 跨级场景允许合法山坡与恒高稳态不同。
   * @returns 最终帧的行号颜色，用作独立场景的参照。
   * @example const flat = await render('恒高', () => HEIGHT, false)
   */
  async function render(label: string, sample: TerrainSurfaceSource['sampleElevation'], mixed: boolean): Promise<Uint8Array> {
    const source: TerrainSurfaceSource = {
      revision: 0, exaggeration: 1, hillshade: 0, elevationRange: [-12000, 9000],
      lightDirection: [0, 0, 1], sampleElevation: sample,
    };
    const tiles = coverage(groups.imagery, mixed);
    const batches = Math.ceil(tiles.length / BATCH);
    for (let frame = 1; frame <= batches + 1; frame++) {
      // 最后一帧独立验收动画已收敛。先前帧仅以真实 GPU 完成为间隔，保留排队和接入时的真实状态。
      if (frame > batches) await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS));
      const { pending, rgba, depths } = await draw(tiles, source);
      const stable = frame === batches + 1;
      const { y, width } = ROI;
      const stats = measure(rgba, depths, reference);

      // 稳态应能看到 y6207 底部和 y6208 顶部的纹理行号从约 255 跳到 0。
      // 这两个屏幕位置来自原始高度投影，若整片地表被错误地画在海平面，行号不可能吻合。
      const above = rgba[((394 - y) * width + width / 2) * RGBA];
      const below = rgba[((399 - y) * width + width / 2) * RGBA];
      const queued = pending === Math.max(0, tiles.length - frame * BATCH) && (!stable || !surface.needsRedraw);
      const covered = stats.gaps === 0 && stats.invalidDepth === 0 && stats.rows > ROWS / 4;
      const heightOK = !stable || mixed || (above > 240 && below < 16);
      const matches = !stable || !reference || (mixed ? stats.changed > 0 : stats.changed === 0);
      const ok = queued && covered && heightOK && matches && (mixed || stats.stretched === 0);
      passed &&= ok;

      const diff = stable && reference ? `，与恒高稳态异行像素 ${stats.changed}` : '';
      log(`${ok ? '✓' : '✗'} ${label} ${stable ? '稳态' : '帧 ' + frame}  排队 ${pending}/${tiles.length}，待重绘 ${surface.needsRedraw}，`
        + `空洞 ${stats.gaps}，无效深度 ${stats.invalidDepth}，纹理行 ${stats.rows}，最长重复 ${stats.longest}px，`
        + `长重复列 ${stats.stretched}，接缝行号 ${above} → ${below}${diff}`);
      if (stable) return rgba;
    }
    throw new GeoForgeError(GeoForgeErrorCode.SUBMISSION_FAILED, '未渲染稳态帧', { label });
  }

  /**
   * 按原图坐标编码 RG，比较一次采样整图和同一网格分象限采样的颜色与深度。
   * @returns 完整图、半图回退、无祖先时可见部分都匹配才成功。
   * @example await verifyQuadrants()
   */
  async function verifyQuadrants(): Promise<boolean> {
    const half = 256 / RGBA; // 最小 256 字节对齐行宽。
    const full = half * 2;
    const source: TerrainSurfaceSource = {
      revision: 0, exaggeration: 1, hillshade: 0, elevationRange: [-12000, 9000],
      lightDirection: [0, 0, 1], sampleElevation: () => HEIGHT,
    };
    /**
     * 上传原图或它的一块裁剪，B 通道区分祖先和子图。
     * @param size 正方形边长，像素。
     * @param left 原图起始列。
     * @param top 原图起始行。
     * @param blue 数据集标记。
     * @returns 本次作用域持有的纹理。
     * @example image(full, 0, 0, 255)
     */
    function image(size: number, left: number, top: number, blue: number): GPUTexture {
      const pixels = new Uint8Array(size * size * RGBA);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        pixels.set([x + left, y + top, blue, 255], (y * size + x) * RGBA);
      }
      return uploader.uploadTextureFromBuffer(pixels, size, size, { format: FORMAT }).texture;
    }
    const tiles = coverage(groups.images.single(image(full, 0, 0, 255)).group, false);
    const all = [image(half, 0, 0, 255), image(half, half, 0, 255),
      image(half, 0, half, 255), image(half, half, half, 255)];
    const fallback = image(full, 0, 0, 0);
    const west = [all[0], fallback, all[2], fallback];
    const complete = 0b1111, partial = 0b0101;
    // 视口有 12 个网格。等两批真实顶点及过渡结束后，所有对照帧共享同一套几何。
    const start = performance.now();
    await draw(tiles, source, BATCH, start);
    await draw(tiles, source, BATCH, start + 16);
    const expected = await draw(tiles, source, 0, start + 16 + SETTLE_MS);
    // D3D12 硬件 nearest 采样先将 u * size 量化为 8 位子纹素定点再取整，
    // 当点坐标位于 0.5 - eps (0 < eps < 1 / (full * 512)) 时，整图 128×128 采样
    // 会向上舍入到 half，而象限分流以精确 f32 的 point >= 0.5 落入子图 clamp-to-edge 的 half - 1。
    const seamBudget = Math.ceil(Math.hypot(ROI.width, ROI.height) * 0.05);
    /**
     * 判断像素是否在预期整图中紧邻 half - 1 | half 象限接缝。
     * @param col 检测窗口列号。
     * @param row 检测窗口行号。
     * @param channel 0 检查 X 接缝，1 检查 Y 接缝。
     * @returns 相邻四邻域中存在 half - 1 纹素时为 true。
     * @example onHalfSeam(510, 72, 0)
     */
    function onHalfSeam(col: number, row: number, channel: 0 | 1): boolean {
      const value = expected.rgba[(row * ROI.width + col) * RGBA + channel];
      if (value !== half) return false;
      const neighbors: readonly [number, number][] = [
        [col - 1, row], [col + 1, row], [col, row - 1], [col, row + 1],
      ];
      return neighbors.some(([nc, nr]) => nc >= 0 && nc < ROI.width && nr >= 0 && nr < ROI.height
        && expected.rgba[(nr * ROI.width + nc) * RGBA + channel] === half - 1);
    }
    /**
     * 核对单个像素在目标整图坐标 (tx, ty) 下的颜色、掩码丢弃与反向深度。
     * @param p 窗口内线性像素索引。
     * @param mask 当前象限掩码。
     * @param frame 象限着色帧回读。
     * @param tx 期望原图列号。
     * @param ty 期望原图行号。
     * @returns 颜色通道与反向深度全部精确一致时为 true。
     * @example matchesTexel(p, mask, frame, x, y)
     */
    function matchesTexel(
      p: number, mask: number, frame: { rgba: Uint8Array; depths: Float32Array }, tx: number, ty: number,
    ): boolean {
      const i = p * RGBA;
      const missing = mask !== complete && tx >= half;
      const skipped = missing && (mask & NO_ANCESTOR) !== 0;
      if (expected.rgba[i + 3] !== 255) return false;
      if (skipped) return frame.rgba[i + 3] === 0 && frame.depths[p] === REVERSED_DEPTH_CLEAR;
      return frame.rgba[i] === tx && frame.rgba[i + 1] === ty
        && frame.rgba[i + 2] === (missing ? 0 : 255)
        && frame.rgba[i + 3] === 255 && frame.depths[p] === expected.depths[p];
    }

    let ok = true;
    for (const mask of [complete, partial, partial | NO_ANCESTOR]) {
      const terrainImage = groups.images.combine('rotating', mask, mask === complete ? all : west, []);
      const frame = await draw(tiles.map(tile => ({ ...tile, terrainImage })), source, 0, start + 16 + SETTLE_MS);
      let seen = 0, errors = 0, seamRounded = 0;
      for (let p = 0; p < PIXELS; p++) {
        const i = p * RGBA;
        const x = expected.rgba[i], y = expected.rgba[i + 1];
        seen |= 1 << (Number(x >= half) + 2 * Number(y >= half));
        if (matchesTexel(p, mask, frame, x, y)) continue;
        // 仅允许位于 0.5 - eps 接缝线上的像素精确匹配相邻的 half - 1 子象限纹素且深度逐位相等。
        const col = p % ROI.width, row = Math.floor(p / ROI.width);
        const sx = onHalfSeam(col, row, 0), sy = onHalfSeam(col, row, 1);
        const seamMatched = (sx && matchesTexel(p, mask, frame, half - 1, y))
          || (sy && matchesTexel(p, mask, frame, x, half - 1))
          || (sx && sy && matchesTexel(p, mask, frame, half - 1, half - 1));
        if (seamMatched) seamRounded++;
        else errors++;
      }
      // 与真实深度写入范围对照，避免查询到被片元着色器丢弃的区域。
      let queryErrors = 0;
      for (const { targetCoord: c } of tiles) {
        for (let q = 0; q < 4; q++) {
          const box = tileToBBox(c.x * 2 + q % 2, c.y * 2 + Math.floor(q / 2), c.z + 1);
          const value = surface.sampleElevation((box.west + box.east) / 2, (box.north + box.south) / 2);
          if (value !== ((mask & NO_ANCESTOR) && q % 2 ? null : HEIGHT)) queryErrors++;
        }
      }
      const match = errors === 0 && seamRounded <= seamBudget && seen === complete && queryErrors === 0;
      log(`${match ? '✓' : '✗'} 旋转影像象限 mask=${mask}，覆盖 ${seen}，像素或深度差异 ${errors}/${PIXELS}，接缝量化 ${seamRounded}，查询错误 ${queryErrors}`);
      ok &&= match;
    }
    return ok;
  }

  try {
    await surface.whenReady();
    log(`每帧回读 ${ROI.width} × ${ROI.height} = ${PIXELS} 个颜色及深度样本，长重复列阈值 ${STRETCH_PX}px。`);
    reference = await render('1200 米', () => HEIGHT, false);
    passed = await verifyQuadrants() && passed;

    // 仅遮去 y6207 南半块。它与北半块共用一张网格，必须实际触发 null 样本。
    const southHalf = tileToBBox(WEST * 2, SEAM * 2 - 1, ZOOM + 1);
    let missing = 0;
    await render('南半块缺测', (_lng, lat) => {
      if (lat > southHalf.south && lat < southHalf.north) { missing++; return null; }
      return HEIGHT;
    }, false);
    log(`南半块缺测样本 ${missing}`);
    passed &&= missing > 0;

    // 粗格顶点每隔 1/64 瓦片恰好落在正弦零点。细格中点相差 ±100 米，可令未衔接的 T 接点漏出背景。
    const cells = 64;
    const amplitude = 100;
    await render('z14/z15 接缝', lng => {
      const tileX = (lng + 180) / 360 * 2 ** ZOOM;
      return HEIGHT + amplitude * Math.sin(Math.PI * cells * (tileX - WEST));
    }, true);

    // 约 5% 东西坡，三角形线性插值应精确再现。保持视矩阵与影像象限不变，
    // 单独把 3 块 z14 网格分成 12 块 z15，比较排队、部分完成和全部完成的 GPU 像素。
    const metresPerDegree = 4200;
    const slope: TerrainSurfaceSource = {
      revision: 0, exaggeration: 1, hillshade: 0, elevationRange: [-12000, 9000],
      lightDirection: [0, 0, 1], sampleElevation: lng => HEIGHT + (lng - camera.center[0]) * metresPerDegree,
    };
    const coarse = coverage(groups.imagery, false);
    const fine = coverage(groups.imagery, true);
    for (let i = 0; i < coarse.length; i += BATCH) await draw(coarse, slope, BATCH);
    await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS));
    const warm = await draw(coarse, slope, 0);
    const children = fine.filter(tile => tile.targetCoord.z > ZOOM).length;
    passed &&= warm.pending === 0 && !surface.needsRedraw;

    const borrowed = await draw(fine, slope, 0);
    const partial = await draw(fine, slope, BATCH);
    const ready = await draw(fine, slope, BATCH);
    await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS));
    const settled = await draw(fine, slope, 0);
    // 必须与水平面明显不同，防止所有帧均绘制同一张水平面而误判通过。
    const nonFlat = measure(settled.rgba, settled.depths, reference).changed;
    passed &&= nonFlat > PIXELS / 4 && !surface.needsRedraw;
    log(`坡面与恒高稳态异行像素 ${nonFlat}，预热剩余 ${warm.pending}，最终待重绘 ${surface.needsRedraw}`);
    for (const [name, frame, expected] of [
      ['借用父网格', borrowed, children], ['部分接入', partial, children - BATCH],
      ['全部接入', ready, 0], ['稳态', settled, 0],
    ] as const) {
      const stats = measure(frame.rgba, frame.depths, settled.rgba);
      let maxRelativeDepth = 0;
      for (let i = 0; i < PIXELS; i++) {
        maxRelativeDepth = Math.max(maxRelativeDepth, Math.abs(frame.depths[i] / settled.depths[i] - 1));
      }
      // 允许 f32 光栅化导致少量最近邻采样恰好跨行，深度单独验证至万分之一。
      const ok = frame.pending === expected && stats.gaps === 0 && stats.invalidDepth === 0 &&
        stats.stretched === 0 && stats.changed <= PIXELS / 1000 && maxRelativeDepth < 1e-4;
      passed &&= ok;
      log(`${ok ? '✓' : '✗'} 放大·${name} 排队 ${frame.pending}/${children}，空洞 ${stats.gaps}，无效深度 ${stats.invalidDepth}，`
        + `长重复列 ${stats.stretched}，异行像素 ${stats.changed}，最大相对深度差 ${maxRelativeDepth.toExponential(3)}`);
    }
    // 反向合并需要全新的源，避免复用上面已经存在的父缓冲。南北坡可检出上下两个子格接反。
    let mergeSamples = 0;
    const mergeSource = {
      ...slope, sampleElevation: (lng: number, lat: number) => {
        mergeSamples++;
        return HEIGHT + (lng - camera.center[0]) * metresPerDegree + (lat - camera.center[1]) * metresPerDegree;
      },
    };
    const mergeStart = performance.now();
    for (let i = 0; i < fine.length; i += BATCH) await draw(fine, mergeSource, BATCH, mergeStart);
    const mergeTime = mergeStart + SETTLE_MS;
    const original = await draw(fine, mergeSource, 0, mergeTime);
    mergeSamples = 0;
    const merged = await draw(coarse, mergeSource, 0, mergeTime);
    const borrowedSamples = mergeSamples;
    await draw(coarse, mergeSource, BATCH, mergeTime);
    const exact = await draw(coarse, mergeSource, 0, mergeTime + SETTLE_MS);
    const mergeStats = measure(merged.rgba, merged.depths, exact.rgba);
    let worstMerge = 0;
    for (let i = 0; i < PIXELS; i++) {
      worstMerge = Math.max(worstMerge, Math.abs(merged.depths[i] / exact.depths[i] - 1));
    }
    const joined = original.pending === 0 && merged.pending === children / 4 && exact.pending === 0 &&
      borrowedSamples === 0 && mergeStats.gaps === 0 && mergeStats.invalidDepth === 0 &&
      mergeStats.changed <= PIXELS / 1000 && worstMerge < 1e-4;
    log(`${joined ? '✓' : '✗'} 旋转合并 ${children} → ${merged.pending}，零额度新增采样 ${borrowedSamples}，`
      + `空洞 ${mergeStats.gaps}，无效深度 ${mergeStats.invalidDepth}，异行像素 ${mergeStats.changed}，最大相对深度差 ${worstMerge.toExponential(3)}`);
    passed &&= joined;
    // 把整个坡面从低 50 米变为高 50 米。正中间的几何应与上一组独立构造的原坡完全一致。
    // 使用固定时刻隔离 GPU 回读耗时，防止慢设备在排队与接入之间自动结束过渡。
    const delta = 50, duration = 250, start = performance.now() + SETTLE_MS;
    let offset = -delta;
    const moving = {
      ...slope, revision: 0, sampleElevation: (lng: number) => HEIGHT + offset + (lng - camera.center[0]) * metresPerDegree,
    };
    for (let i = 0; i < coarse.length; i += BATCH) await draw(coarse, moving, BATCH, start - SETTLE_MS);
    const low = await draw(coarse, moving, 0, start);
    offset = delta;
    moving.revision++;
    for (let i = 0; i < coarse.length; i += BATCH) await draw(coarse, moving, BATCH, start);
    for (const [grant, expected] of [[0, children], [BATCH, children - BATCH], [BATCH, 0]]) {
      const mid = await draw(fine, moving, grant, start + duration / 2);
      const stats = measure(mid.rgba, mid.depths, settled.rgba);
      const ok = surface.needsRedraw && mid.pending === expected && stats.gaps === 0 && stats.invalidDepth === 0 &&
        stats.stretched === 0 && stats.changed <= PIXELS / 1000;
      passed &&= ok;
      log(`${ok ? '✓' : '✗'} 过渡中点 排队 ${mid.pending}/${children}，空洞 ${stats.gaps}，无效深度 ${stats.invalidDepth}，`
        + `相对独立坡面异行像素 ${stats.changed}`);
    }
    const high = await draw(fine, moving, 0, start + duration);
    const before = measure(low.rgba, low.depths, settled.rgba);
    const after = measure(high.rgba, high.depths, settled.rgba);
    const ended = !surface.needsRedraw && before.changed > PIXELS / 4 && after.changed > PIXELS / 4 &&
      before.invalidDepth + before.gaps + after.invalidDepth + after.gaps === 0;
    passed &&= ended;
    log(`${ended ? '✓' : '✗'} ${duration} ms 收敛，起点和终点相对中点异行像素 ${before.changed} / ${after.changed}`);

    // 贴地回放采用连续相机、生产视锥和固定模拟时间步。每次只允许刷新六块，其余必须保留已有坡面。
    const center: [number, number] = [113.7086, 32.542];
    const metres = 2 * Math.PI * 6378137 * Math.cos(center[1] * Math.PI / 180) / 360;
    const grade = 0.05, exaggeration = 1.8, altitude = 1000;
    const near = {
      ...slope, exaggeration, sampleElevation: (lng: number) => altitude + (lng - center[0]) * metres * grade,
    };
    const orbit = createCamera25D({ center, zoom: 20, pitch: 77.9 * Math.PI / 180, bearing: 331.5 * Math.PI / 180 });
    try {
      const step = 0.125, interval = 16;
      let now = start + duration + interval;
      let cover: ReturnType<typeof computeRasterCoveringTiles> | undefined;
      let worst = 0, queuedFrames = 0, frames = 0, gaps = 0, invalid = 0;
      for (let zoom = 20; zoom <= 22; zoom += step) {
        orbit.jumpTo({ zoom });
        camera = constrainCameraToTerrain(orbit.update(0, VIEW), VIEW, lng => near.sampleElevation(lng) * exaggeration,
          [near.elevationRange[0] * exaggeration, near.elevationRange[1] * exaggeration]);
        uploader.writeUniform(groups.cameraBuffer, camera.vpMatrix);
        cover = computeRasterCoveringTiles(camera, VIEW.width, VIEW.height, 1, 25, cover);
        const tiles = cover.map((targetCoord): SurfaceTile => ({
          targetCoord, uvOffset: [0, 0], uvScale: [1, 1], entry: { bindGroup: groups.imagery, fadeProgress: 1 },
        }));
        if (zoom === 20) {
          // 预热完整的初始视口，随后不等待瓦片或动画结束，逐帧检查整个窗口。
          for (let i = 0; i < tiles.length; i += BATCH) {
            now += interval;
            await draw(tiles, near, BATCH, now);
          }
          now += SETTLE_MS;
        }
        const frame = await draw(tiles, near, BATCH, now);
        const stats = measure(frame.rgba, frame.depths);
        const error = planeDepthError(camera, frame.depths, altitude * exaggeration, grade * exaggeration);
        worst = Math.max(worst, error);
        gaps += stats.gaps;
        invalid += stats.invalidDepth;
        if (frame.pending > 0) queuedFrames++;
        frames++;
        now += interval;
      }
      // 近景海拔 1800 米允许单精度和硬件光栅化带来的千分之一相对深度差。
      const stable = queuedFrames > 0 && gaps === 0 && invalid === 0 && worst < 1e-3;
      passed &&= stable;
      log(`${stable ? '✓' : '✗'} 贴地 z20 → z22，${frames} 帧，${queuedFrames} 帧有排队，空洞 ${gaps}，`
        + `无效深度 ${invalid}，相对解析坡面最大深度差 ${worst.toExponential(4)}`);
    } finally {
      orbit.destroy();
    }
    return passed;
  } finally {
    surface.destroy();
  }
}

/**
 * 浏览器入口。编译、编码、设备或读回失败均显式报告失败，并清理本次运行的全部资源。
 * @param log 输出适配器、逐帧像素统计和销毁结果。
 * @returns 仅所有场景、GPU 检查及资源释放均达标时为 true。
 * @example await runTerrainLoading(console.log)
 * @stability internal
 */
export async function runTerrainLoading(log: Log): Promise<boolean> {
  const manager = createDeviceManager();
  try {
    await manager.initialize();
    const { device, capabilities } = manager;
    const errors: string[] = [];
    log(`WebGPU  ${capabilities.vendor} ${capabilities.architecture} ${capabilities.description}`);
    manager.onDeviceLost(reason => errors.push(reason));
    device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    device.pushErrorScope('validation');

    const tracker = createGPUMemoryTracker();
    const { shaderAssembler, pipelineCache } = createLayerShaderServices(device);
    const scope = createRenderResourceScope(device, tracker, shaderAssembler, pipelineCache);
    let passed: boolean;
    try {
      passed = await scenarios(device, scope.services, log);
      await device.queue.onSubmittedWorkDone();
    } finally {
      scope.dispose();
      pipelineCache.clear();
      const validation = await device.popErrorScope();
      if (validation) errors.push(validation.message);
      for (const error of errors) log(`GPU 错误  ${error}`);
      log(`GPU 错误 ${errors.length}，销毁后 L1 计量 ${tracker.totalBytes} 字节。`);
    }
    return passed && errors.length === 0 && tracker.totalBytes === 0;
  } finally {
    manager.destroy();
  }
}
