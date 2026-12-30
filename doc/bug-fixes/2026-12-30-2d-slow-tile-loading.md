# 2D 模式底图瓦片加载缓慢

## 1. 问题概述

- **发现日期**：2026-12-30
- **当前状态**：已修复并验证
- **用户反馈**：「有问题，为什么2d只加载瓦片这么慢，」
- **影响模块**：
  - `src/packages/scene/src/unified-raster.ts`（`MapFull` 统一 2D/2.5D/3D 栅格调度与渲染）
  - `src/packages/scene/src/unified-draw.ts`（瓦片 GPU 采样器与绘制状态）
  - `src/packages/preset-full/src/map-full.ts`（3D→2D 过渡期间的地形调度）
  - `src/packages/layer-tile-raster/src/RasterTileLayer.ts`（独立 `Map2D` 栅格并发上限）
- **预期行为**：
  - 2D 正交视图无 3D 地形/球体开销，进入 2D、缩放或平移时，屏幕中心可见瓦片应以最高优先级经 HTTP/2 并发下载，单块解码上传后立即渐进变清晰；屏外 1 圈预取边框不抢占可见瓦片带宽，也不阻塞可见瓦片上屏；快速拉远保留已有清晰子瓦片不闪回 `z=1`；命中高缩放 `404`/`&n=z` 空响应时立即降级显示父瓦片且无黑洞。
- **实际行为**：
  - 2D 缩放、冷启动与模式切换沿用「整批原子替换」策略，必须等待含 40%～58% 屏外边框在内的全部目标瓦片 100% 完成后才统一上屏，期间整屏维持模糊祖先（常为 `z=1`），任意单块屏外瓦片慢响应或失败都会把整屏锁死最多 30 秒。
  - `cover()` 按北到南扫描且 2D 跳过中心向外排序，首批下载全部消耗在北侧屏外边框行。
  - 单主机 Bing HTTP/2 影像被 `MAX_PER_HOST = 6` 限流（10 个并发槽浪费 4 个且提前派发 Worker 网格任务），全屏 40～64 块瓦片需 7～10 轮串行网络往返。
  - 从 3D 点击 `2D` 切换的 950 ms 变形期间继续派发新的 `.terrain` 请求并在结束时中止 7 个在途影像请求。

## 2. 复现环境与前置条件

- **基线提交**：`1df79ff`（`master`）
- **操作系统与运行环境**：Windows 11，本地 Vite 开发服务 `npm run dev -- --port 3018`，原生 WebGPU 浏览器环境
- **访问入口**：`http://localhost:3018/#workbench`
- **初始场景参数**：
  - 预设：`MapFull`（工作台默认 3D 球体，中心 `[108.000°, 34.000°]`，初始 `zoom = 2.60`，`pitch = 0°`，`bearing = 0°`）
  - 在线影像：Bing Maps Aerial（单主机 `https://ecn.t0.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=15664&n=z`）
  - 3D 地形：Quantized-Mesh（`https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/`）
  - 视口：`1280×800`（侧栏展开时画布 `609×716` CSS 像素；侧栏收起全屏画布约 `1280×744`～`1920×1080` CSS 像素）

## 3. 复现步骤与基线证据

1. 启动 `npm run dev -- --port 3018` 并访问 `http://localhost:3018/#workbench`，等待 3D 初始底图就绪（状态栏显示 `Z2.60 P0° B0° | WebGPU | 23 tiles | 29.7 MB`）。
2. 点击顶部模式胶囊 `2D` 切换到正交 2D：
   - **基线实测**：点击至稳定耗时约 `2111 ms`，期间产生 `28` 个新请求，包含 **`4` 个新 `.terrain` 请求**（`1/2/1.terrain`、`1/3/1.terrain`、`1/2/0.terrain`、`1/3/0.terrain`）、`20` 个 Bing 瓦片请求（其中 **`7` 个 `net::ERR_ABORTED` 被中止**）以及 `4` 个按需冷启动的 `worker-thread.ts`。
3. 在 2D 下滚轮缩放 `Z4.28 → Z6.68`（画布中心 `(655, 414)`）：
   - **基线实测**：触发 `61` 个 Bing 请求（`z6: 25`, `z7: 36`，`6` 个中止）；屏幕仅需 `15` 块可见瓦片，却为 `z=7` 请求了 `36` 块（**58% 为屏外边框**）。
4. 在 2D 下继续滚轮缩放 `Z6.68 → Z11.48`：
   - **基线实测**：共触发 **`146` 个 Bing 请求**（`z8: 30, z9: 30, z10: 27, z11: 23, z12: 36`，其中 **`28` 个 `net::ERR_ABORTED`**）；屏幕仅可见 `15` 块 `z=12` 瓦片，但状态栏停留在 `8 tiles`（旧祖先层），直到全部 `36` 块（含 `21` 块屏外边框）完成后才一次性从 `8 tiles` 原子跳变到 `15 tiles`。在大屏/全屏视口下（可见 30～45 块、总目标 48～64 块）或单块慢响应时，原子阻塞时间放大至数秒甚至 30 秒。
5. 复核 `UnifiedRaster` 2D `&n=z` 高缩放 404/空体路径：
   - `pump()` 将缺失叶节点回退到已缓存父块并置 `complete = true` 后清空 `panParents` 并设置 `visible = desired`，但 2D `encode()` 只查 `cache.get(coord.key)`，缺失叶节点无缓存且 `panParents` 为空，导致 2D 高缩放无图区域出现黑洞。

## 4. 定位过程与根因

排查范围覆盖 `UnifiedRaster`、`UnifiedDraw`、`MapFull`、`TerrainElevationLayer`、`RequestScheduler`、`GPUUploader` 与 `RasterTileLayer`。

- **已排除原因**：
  - 稳态 2D 模式下持续拉取 3D 地形：经查阅 `TerrainElevationLayer.ts` L527–531 与实时抓包确认，正交帧（`projectionMatrix[11] === 0`）会触发 `flat = true` 并通过 `syncVisibility()` 挂起地形；稳态 2D 缩放与平移期间 `.terrain` 请求数为 `0`。仅 3D→2D 变形动画期间存在 4 个多余 `.terrain` 请求。
- **已证实根因**：
  1. **2D 原子整批阻塞与缺失 404 黑洞（`src/packages/scene/src/unified-raster.ts`）**：`perspectiveMode = style.perspective > 0` 在 2D 为 `false`，`pump()` 仅在 `relief || panParents.size || perspectiveMode` 时触发 `dirty()`，`encode()` 仅在同级平移时使用 `drawGap()`，缩放/冷启动/切换模式必须等包含屏外边框的全部 `desired` 完成才替换 `visible`。
  2. **屏外 1 圈边框抢占首批请求与无中心向外排序（`src/packages/scene/src/unified-raster.ts`）**：`cover()` 附带 1 圈屏外预取边框并按北到南枚举，2D 未执行 `sortUniformTargetCenterOut()`，也未区分屏内可见与屏外预取优先级，且未在快速缩放时保留有用的在途祖先/子瓦片。
  3. **单主机并发上限 `MAX_PER_HOST = 6` 与 Worker 提前派发（`src/packages/scene/src/unified-raster.ts`）**：Bing Aerial 走单主机 HTTP/2，`MAX_PER_HOST = 6` 限制并发流并造成额外 `CONCURRENCY - MAX_PER_HOST = 4` 个槽提前派发 `dual-grid` Worker 任务。独立 `Map2D` 的 `RasterTileLayer` 同样硬编码 `MAX_CONCURRENT_REQUESTS = 6`。
  4. **每瓦片重复创建 `GPUSampler`（`src/packages/scene/src/unified-draw.ts`）**：每次构造 `UnifiedDraw` 都调用 `device.createSampler()`，未按 `GPUDevice` 复用。
  5. **3D→2D 变形期间继续触发地形调度（`src/packages/preset-full/src/map-full.ts`）**：`MapFull.renderWorld()` 在 `this.mode === '2d' && this.world.running` 期间仍调用 `terrain.onUpdate()`，触发多余 `.terrain` 请求。

## 5. 修复过程

### 5.1 2D 渐进渲染、屏内中心优先、屏外延后预取与 HTTP/2 并发优化（`UnifiedRaster`）

- 已完成并提交：
  - `src/packages/scene/src/unified-raster.ts`：
    - 将 2D 渲染升级为无重叠渐进绘制 `encodePlanar()`：任意屏内目标瓦片（或高缩放 404/`&n=z` 升级拉取的父瓦片、缩放期间保留的在途祖先）到达即通过 `dirty()` 立即上屏，仅对尚未到达的屏内瓦片执行子孙复用（拉远保留清晰子块，`PLANAR_DESCENDANT_REUSE_DEPTH = 2`）或精确亚像素 `drawGap()` 祖先裁剪；0 块细节就绪时保持零 scissor 的完整祖先快路径；当全部可见叶节点 404 缺失时正确校验 `fallbackValid` 并经 `drawPlanarMissing()` 渲染升级后的父块，彻底消除黑洞。
    - 在 `cover()` 中精确记录 `planarVisibleKeys`（屏内可见瓦片），保持 `this.desired` 规范行序稳定，同时经 `sortTargetForDownload()` 生成 `this.downloadOrder` 对屏内瓦片按距视口中心由近及远优先下载；屏外 1 圈预取边框在全部非退避屏内瓦片完成前不抢占并发槽，且屏外边框完成不触发无意义重绘帧；小幅平移在 `sameDesired` 下重新提升新入屏瓦片优先级而不中止在途请求。
    - 2D 快速缩放同样启用 `RETAINED_INFLIGHT_LIMIT` 保留有用的在途祖先/子瓦片，减少重复中止。
    - 引入主机感知并发策略 `resolveSourceConcurrency()`：通用 HTTP/2 影像源提升至 `CONCURRENCY = 16`、`MAX_PER_HOST = 12`（OpenStreetMap 主机保持礼貌上限 `6`），单主机模板将 `maxActive` 与 `maxPerHost` 对齐，避免 Worker 任务先于限流网络请求空转；`rebuild()` 改为每槽独立子 `AbortController` 扇出，避免高并发重建时在单一 `AbortSignal` 上累积过多监听器。
    - 合并 `perspectiveResident` 为 `frameResident`，保护 2D 与 2.5D/3D 当前绘制中的全部纹理与祖先不被 LRU 淘汰。
  - `tests/scene/unified-raster.test.ts`：更新旧原子等待用例并新增 5 项 2D 渐进渲染、屏内中心优先/屏外静默预取、拉远子块保活、2D 404/`&n=z` 父块升级与防黑洞、主机感知并发（12 vs 6）及小幅平移无中止提权单元测试。

### 5.2 按 `GPUDevice` 复用共享 `GPUSampler`（`UnifiedDraw`）

- 已完成并提交：
  - `src/packages/scene/src/unified-draw.ts`：通过模块级 `WeakMap<GPUDevice, DeviceSamplerCache>` 与 `acquireSharedSampler(device, isImagery)` 按设备懒创建并复用三线性 16× 各向异性影像采样器及纯色双线性采样器，消除每瓦片上传重复调用 `device.createSampler()` 的驱动开销，同时在设备丢失重建时自动随旧设备释放且严格不跨设备共享。
  - `tests/scene/unified-terrain-gpu.test.ts`：新增单元测试验证同设备多影像瓦片与矢量批次分别仅创建 1 次采样器、不同设备严格隔离。

### 5.3 3D/2.5D → 2D 变形期间跳过新地形请求（`MapFull`）

- 已完成并提交：
  - `src/packages/preset-full/src/map-full.ts`：在 `renderWorld()` 中当 `this.mode === '2d' && this.world.running` 时跳过 `terrain.onUpdate(dt, camera)`，避免 3D→2D 展平动画期间继续发起注定被中止的 `.terrain` 网络请求；动画结束进入 2D 正交态后立即正常调用 `terrain.onUpdate`，由 `TerrainElevationLayer` 检测 `projectionMatrix[11] === 0` 并挂起地形；反向切回 2.5D/3D 时保持即时恢复。
  - `tests/preset-full/terrain-camera.test.ts`：新增单元测试覆盖 3D 稳态、3D→2D 变形帧跳过、2D 正交收敛挂起及 2D→3D 立即恢复完整路径。

### 5.4 独立 `Map2D` 主机感知 HTTP/2 并发上限（`RasterTileLayer`）

- 已完成并提交：
  - `src/packages/layer-tile-raster/src/RasterTileLayer.ts`：新增 `resolveRasterConcurrency(templates)` 替换硬编码的 `MAX_CONCURRENT_REQUESTS = 6`；OpenStreetMap 公共主机保持礼貌上限 `6`，通用单主机 HTTP/2 影像源提升至 `12`，多模板或 `{s}` 分片源提升至 `16`，并在 `updateTemplates()` 切源时同步更新并发上限。
  - `tests/camera/raster-world-copies.test.ts`：新增单元测试实测并发峰值严格符合 OSM=6、单主机 HTTP/2=12、多模板分片=16。

## 6. 修复验证与回归

### 6.1 自动化测试、依赖检查与构建

- **单元与集成测试**：`npx vitest run tests/scene tests/preset-full tests/camera tests/app` — **52 个测试文件、545 项测试全部通过**（含本次新增 8 项专项测试）：
  - Step 1（`b8de5d7`）：`tests/scene/unified-raster.test.ts`（53/53 通过）、`tests/scene/unified-terrain-gpu.test.ts`（19/19 通过）
  - Step 2（`08b61c3`）：`tests/scene/unified-terrain-gpu.test.ts`（20/20 通过）、`tests/scene/unified-raster.test.ts`（53/53 通过）
  - Step 3（`9b5b992`）：`tests/preset-full/terrain-camera.test.ts`（12/12 通过）
  - Step 4（`134a49e`）：`tests/camera/raster-world-copies.test.ts`（36/36 通过）
- **类型与分层依赖检查**：`npx tsc --noEmit` 通过；`npm run check:deps` 扫描 `406` 个 `.ts` 文件，零跨层/循环依赖违规。
- **生产构建**：`npm run build`（`tsc && vite build`）通过（`2041 modules transformed`，耗时 `8.49 s`）。

### 6.2 实时 WebGPU 浏览器前后对比（`http://localhost:3018/#workbench`，`1280×800`）

| 验证场景 | 修复前基线（`1df79ff`） | 修复后实测（`134a49e`） | 改善说明 |
| --- | --- | --- | --- |
| `3D → 2D` 模式切换耗时 | `2111 ms` | **`790 ms`** | 缩短约 **62.6%** |
| `3D → 2D` 新增 `.terrain` 请求 | `4` 次 | **`0` 次** | 彻底消除变形期多余地形拉取 |
| `3D → 2D` 中止影像请求（`ERR_ABORTED`） | `7` 次 | **`0` 次** | 零重复中止浪费 |
| 2D `Z4.2 → Z6.7` 缩放响应 | 原子阻塞至全含屏外 36 块就绪 | **`235 ms` 首次渐进上屏，`408 ms` 收敛**，`0` `.terrain` | 屏内中心优先 + 12 路 HTTP/2 并发 |
| 2D `Z6.7 → Z11.5` 连续放大 | `146` 次请求、`28` 次中止；状态栏锁死 `8 tiles` 直至含 21 块屏外边框全部完成 | 未缓存实测 **`42` 次请求**，`645 ms` 渐进提交 `1 → 9 tiles`（剩余 12 块后台到达），`869 ms` 全收敛；`Z11.5 → Z15.5` 渐进 `2 → 9 → 15 tiles` | 消除原子整批锁死与大量屏外抢占 |
| 2D 快速拉远 & 350px 平移 & `Z15.48` 高缩放 | 易闪回低清根层；高缩放 404/`&n=z` 存在黑洞风险 | 拉远即时复用缓存零黑屏（`0` 网络请求）；平移 `5` 请求 `0` 中止 `0` 接缝；`Z15.48` 清晰无黑洞、`0` `.terrain` | 拉远子块保活 + 亚像素裁剪 + 404 父块升级 |
| `2D → 2.5D → 3D` 回归 | 正常 | 2.5D 倾斜地形与 3D 球体/大气/地形均正常恢复，零报错 | 零回归 |
| 浏览器 2D 平移专项测试 `unified-2d-pan.html` | 基线通过 | **`{"ok":true,"samples":15,"memory":24475085}`** | 亚像素裁剪与内存约束全部通过 |

## 7. 结论与后续状态

- 2D 模式底图瓦片加载缓慢的全部 5 项根因（2D 原子整批阻塞与 404 黑洞、屏外边框抢占与无中心优先排序、单主机并发上限 6 及 Worker 提前空转、每瓦片重复创建 `GPUSampler`、3D→2D 变形期多余 `.terrain` 请求）已完整修复，并通过全量相关单测（545/545）、分层依赖检查、生产构建及实时 WebGPU 浏览器验证。
- 后续持续关注全屏/高分屏 2D 场景下的视口显存占用与瓦片缓存命中率，无未闭环遗留阻塞。
