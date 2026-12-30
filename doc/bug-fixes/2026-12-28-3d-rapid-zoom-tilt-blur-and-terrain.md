# 3D 工作台缺失地形与快速缩放/中键倾斜导致画面持续模糊卡死修复记录

## 1. 问题概述

- **发现日期**：2026-12-28
- **当前状态**：已修复并验证
- **影响模块**：
  - `src/packages/runtime/src/request-scheduler.ts`（L3 请求调度与 HTTP 重试策略）
  - `src/packages/scene/src/unified-planar-cover.ts`（L4 2.5D/3D 四叉树视锥覆盖、地形局部包围盒与宽屏下载排序）
  - `src/packages/scene/src/unified-raster.ts`（L4 统一多维栅格瓦片调度、两阶段金字塔 LRU、子块保活渲染与回退）
  - `src/packages/scene/src/unified-draw.ts`（L4 影像纹理 Mipmap / 各向异性采样与平坦回退高度基准）
  - `src/packages/scene/src/unified-terrain-gpu.ts`（L4 GPU 顶点位移地形影像采样）
  - `src/packages/preset-25d/src/map-25d.ts`（L6 鼠标中键倾斜输入比率保护）
  - `src/studio/scenes.ts`、`src/studio/WorkbenchPage.tsx`、`src/studio/codegen.ts`（在线工作台基础地球地形挂载与遥测 HUD）
- **原始反馈**：
  1. 在线体验工作台（`#workbench`）不再加载三维地形。
  2. 在 3D 模式下快速滚轮缩放，并按住鼠标中键上下反复改变倾斜角度（`pitch`）时，画面会迅速塌陷为大面积低清模糊涂抹或大倾角水平拉丝糊成一片，且松手等待很久仍无法恢复清晰，而 CesiumJS 无此问题。
  3. 后续追加反馈：快速缩放到大尺度时，仍有若干瓦片块突然闪动（包含地形开启拉远时闪出低清/亮绿父块、倾斜中尺度闪出 `z=1` 橄榄色纯块、直视拉远右下角延迟闪出巨幅糊块）。
- **预期行为**：
  1. `#workbench` 默认基础地球在不新增任何预置案例卡片（保持 `STUDIO_SCENES.length === 0`、`STUDIO_EXAMPLES.length === 0`）的前提下，默认挂载全球 Quantized-Mesh 真实三维地形图层并可在图层抽屉内开关及调节高程夸张（默认 `1.8×`），同时保持冷启动首帧秒开。
  2. 2.5D/3D 快速缩放与中键反复改变倾角时，对标 CesiumJS `QuadtreePrimitive`：已加载的清晰前景瓦片绝不因个别邻居或远景瓦片未就绪而整球回退到 `z=1` 根瓦片；农村/边缘区不存在更高清瓦片（Bing `&n=z` 返回 HTTP 404/空体）时立刻无延迟降级请求可用父级瓦片；倾角微调时不反复中止重发在途瓦片；大倾角远景具备完整硬件 Mipmap 与 16× 各向异性过滤，不产生拉丝模糊。

## 2. 复现环境与前置条件

- **修复前基线提交**：`d88b5fe`（`master` 分支）
- **启动命令**：`npx vite --port 3017 --strictPort`
- **访问入口**：`http://localhost:3017/#workbench`
- **运行环境**：Windows 11 + Node v22.23.2 + Chromium 原生 WebGPU 后端
- **复现视角与数据源**：
  - 初始模式：`3D`（`MapFull`），初始中心 `[108.0°, 34.0°]`，初始缩放 `Z2.60`，`pitch = 0°`，`bearing = 0°`
  - 在线底图：Bing Aerial Quadkey（`https://t{s}.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=14807&n=z`），高缩放农村区域（秦岭 `107.97°E, 34.00°N`）`z=17/18` 触发 `&n=z` 404/空响应
  - 视口尺寸：`700 × 720` CSS 像素（高 DPR），无地形挂载（`DEFAULT_WORKBENCH_SCENE.hasTerrain = false`）

## 3. 复现步骤与证据

### 3.1 问题一：工作台地形缺失

1. 启动开发服务器并打开 `http://localhost:3017/#workbench`。
2. 观察 Network 请求与左侧“图层”抽屉：
   - **实际现象**：未发起任何 `NhBLlMx3/layer.json` 或 `.terrain` 请求；受管图层列表中仅有“全球基础底图”，且无“地形高程夸张”滑块。
   - **对比历史**：`src/UnifiedWorkbench.tsx` 原基础地球始终挂载 `ugis-terrain`（`https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/`），提交 `0f67a72` 清零预置场景案例时连带移除了 `WorkbenchPage.tsx` 中的 `cesium-terrain` 挂载并将 `DEFAULT_WORKBENCH_SCENE.hasTerrain` 设为 `false`。

### 3.2 问题二：快速缩放 + 中键上下倾斜导致持续模糊卡死

1. 在 `http://localhost:3017/#workbench` 等待初始 3D 地球加载完成（`Z2.60 P0°`）。
2. 快速连续滚动滚轮放大至 `Z14.36 ~ Z16.40`（秦岭附近 `107.97°E, 34.00°N`）。
3. 按住鼠标中键上下反复拖动改变 `pitch`（`0° ↔ 78° ↔ 89°`），随后松手静置等待 `8.5` 秒。
4. **实测复现证据**（真实 WebGPU 浏览器复现，见会话证据 `browser_evidence/f4bef92f-ae73-4283-9a18-e3c0ac209c67/final_step_19.png` 与用户截图高度一致）：
   - 在 `Z5.00 P78°` 中键上下振荡期间，控制台/网络出现 **43+ 次 `net::ERR_ABORTED`**，同一 Bing quadkey 在数十毫秒内被反复取消并重新发起 3~4 次，整球瞬间退回低清根瓦片。
   - 快速滚轮至 `Z14.36 P0°` 后立即以及 `+1.5s` 画面均为整屏暗绿色低清涂抹；底部 HUD 仍冻结显示旧 `Z14.36` 且状态栏 `8 tiles 26.4 MB` 全程不动（`WorkbenchPage.tsx:669-670` 使用了 `visibleCount * 4` 假公式）。
   - 在 `Z16.40 P89°` 停止操作静置 **8.5 秒** 后，画面依然永久卡死在低清像素块与水平拉丝糊状，期间未再发出任何新瓦片请求（`z=13~16` 此前返回 200，而 `z=17~18` 404/中止导致锁死）。
   - Node 22 数值探测 `unifiedCover()`（`107.968, 34.0`, `700×720`）：
     - `Z5 P78°`：36 叶，层级分布 `{2:1, 4:2, 5:9, 6:24}`
     - `Z14.36 P0°`：23 叶，层级分布 `{10:1, 13:2, 14:4, 15:16}`
     - `Z16.4 P78°`：62 叶，层级分布 `{7:1, 11:3, 12:4, 13:3, 14:9, 15:5, 16:9, 17:28}`
     - `Z16.4 P89°`：62 叶，层级分布 `{12:4, 13:3, 14:10, 15:5, 16:8, 17:32}`

## 4. 定位过程与根因

对照 CesiumJS 源码（`QuadtreePrimitive.js` 与 `ScreenSpaceCameraController.js`）逐层排查，确认共存在 **1 个配置缺失 + 5 个耦合渲染调度根因**：

1. **工作台默认基础地球丢失 `cesium-terrain` 挂载**（`src/studio/scenes.ts`、`src/studio/WorkbenchPage.tsx`）：
   - `0f67a72` 清零预置场景案例时误删基础地球地形挂载并将 `DEFAULT_WORKBENCH_SCENE.hasTerrain` 置 `false`。
2. **`UnifiedRaster` 在 2.5D/3D 非地形模式下采用“全有或全无”原子替换，`ancestors(target)` 遇混合层级缺失直接坍缩回 `z=1` 世界根瓦片**（`src/packages/scene/src/unified-raster.ts:788-945, 1013-1020`）：
   - 透视模式下 `planarPan` 恒为 `false`，导致每次视角使 `target` 变化 1 块瓦片，就立即执行 `this.visible = this.ancestors(target)` 并要求 `pump()` 等待 100% 全部 62~64 块目标瓦片加载完成后才触发 `dirty()` 切图。
   - 快速缩放跳过中间层（缓存中无完整 `z=6..15`），导致 `ancestors()` 直接退回 `z=1` 根层；哪怕 60 块前景高清瓦片已在缓存中，只要远方地平线 1 块瓦片在加载或 404，整个地球就卡死在 `z=1` 糊图。
   - 对照 CesiumJS `QuadtreePrimitive.js`：Cesium 按四叉树逐瓦片渐进细分，未就绪分支独立回退至其最近已就绪祖先，且通过 `canRenderWithoutLosingDetail` 在略微拉远/变倾角时保留已渲染高清子瓦片，绝不因单块未就绪退回全球根层。
3. **Bing `&n=z` HTTP 404 / 0 字节空响应触发 7 秒无效退避重试 + 30 秒死锁，且从不自动回退请求父级可用层级**（`src/packages/runtime/src/request-scheduler.ts:288, 623`、`src/packages/scene/src/unified-raster.ts:302-322, 914-938`）：
   - `RequestScheduler` 对 HTTP `404/400/403/410` 同样标记 `retryable: true`，每块不存在的 `z=17/18` 瓦片白白重试 3 次（1s+2s+4s = 7s）并霸占全部并发槽位。
   - `UnifiedRaster` 将 404 或 `blob.size === 0` 当作临时失败放进 `30_000 ms` 重试表（`this.retries`），永久卡住 `complete = false`，且从不向 `z-1` 降级下载实际存在的 `z=16` 高清影像。
4. **中键上下变倾角触发疯狂中止重发（Abort Thrashing）且缺少中间层垫脚石预加载**（`src/packages/scene/src/unified-raster.ts:907-938`）：
   - `cancelDetails(this.pinned)` 无差别中止所有不在最新 `target` 中的在途请求，导致中键轻晃产生 43+ 次 `ERR_ABORTED`，同一 quadkey 反复下载到 80% 被杀掉；同时跨 10+ 级快速缩放到高空/低空时无 `preloadAncestors` 中间过渡层，前景加载前只能看 `z=1` 马赛克。
5. **影像纹理缺失硬件 Mipmap 与各向异性过滤，且 Shader 写死 `textureSampleLevel(..., 0.0)` 导致大倾角远景严重拉丝**（`src/packages/scene/src/unified-draw.ts:273, 442, 449`、`src/packages/scene/src/unified-terrain-gpu.ts:508`）：
   - 尽管 `GPUUploader.generateMipmaps()` 已完备实现，但 `UnifiedDraw` 上传瓦片仅分配 `mipLevelCount: 1`，采样器未启用 `mipmapFilter: 'linear'` 与 `maxAnisotropy: 16`，且两处片元着色器均调用 `textureSampleLevel(..., 0.0)` 彻底屏蔽了硬件 LOD 与各向异性过滤。
6. **中键单事件大步长未按视口比例限幅，且 `WorkbenchPage` HUD 未连接真实瓦片/显存与相机移动事件**（`src/packages/preset-25d/src/map-25d.ts`、`src/studio/WorkbenchPage.tsx`）：
   - 偶发高位移鼠标事件可能一步将倾角推至极值；工作台状态栏 `tiles`/`memoryMb` 为静态假值，且缩放停止后 HUD 长时间停留在旧 zoom。
7. **快速缩放至大尺度/大比例尺时仍出现局部块状闪动的 4 个补充根因**（阶段 4 深度排查，对照实时连拍证据 `step_41_shot_1`、`step_66_shot_4`、`step_94_shot_7`）：
   - **全局地形高程包围盒与宽屏边距挤爆预算并倒置下载顺序**（`src/packages/scene/src/unified-planar-cover.ts`）：`elevationRange = [-12000, +9000] × 1.8`（37.8 km 垂直高盒）在近中距将 44~56 块屏幕外瓦片误判为可见，饿死屏幕内 `z=15..17`；且旧版统一使用 `max(width, height) × 1.0` 边距并仅按距中心距离排序，16:9 宽屏下屏幕外上下边距块比屏幕内左右边块更近，反而抢先占用首批并发槽位。
   - **无地形均匀矩形覆盖按北到南扫描，整排屏外顶行抢占首批下载槽位**（`src/packages/scene/src/unified-raster.ts`）：`cover()` 在 `Z6.44 P0°` 等直视中尺度返回均匀矩形阵列，从屏幕外顶行 `y0 = floor(latY(north)) - 1` 开始遍历，导致首批 8 路并发几乎全部用于屏外边栏，右下角屏幕内瓦片最后才到达并出现 `z=1` 糊块闪动。
   - **地形开启拉远时 GPU 网格 16 ms 抢先切换，而无地形拉远要求 4 象限全齐才保活子块**（`src/packages/scene/src/unified-raster.ts`）：开启地形时 `UnifiedTerrain` 在 16 ms 内完成粗网格替换，未等粗父影像到达即以 `z=10` 或 `z=1` 贴图顶替已渲染的高清子网格；无地形时 `collectCachedDescendants` 要求 4/4 子象限全部命中，缺少 1 块就整片丢弃其余 3 块清晰子块。
   - **单轮 LRU 淘汰未刷新命中顺序且不保护低级区域金字塔，叠加 50% 垫脚石阈值断崖**（`src/packages/scene/src/unified-raster.ts`）：活跃祖先纹理从不刷新 `Map` 顺序导致已访问的 `z=2..5` 区域金字塔率先被逐出；当视口中 `>= 50%` 兄弟已缓存时垫脚石预加载被跳过，残留的 1~3 块空洞直接回退到 `z=1` 形成纯橄榄色闪块；同时 `perspectiveResident` 在 `encodePerspective` 刷新后未立即触发超限回收。
8. **地形开启快速拉远时上一代局部地形网格未覆盖新暴露外缘导致暗蓝/黑色缺块闪动**（阶段 5 实时连拍定位，证据 `step_204_shot_7.png`）：
   - `UnifiedTerrain` 的 `live` 仅覆盖上一视角的局部视锥+边距范围，当用户快速滚轮拉远（如 `Z6.62 -> Z5.42 -> Z4.22` 或 `Z14 -> Z2.6`），新地形代尚在 16 ms 分片采样构建期间，`UnifiedRaster.encode()` 仅绘制旧 `live` 补丁即返回，导致超出旧网格边界的新暴露地块直接透出深蓝/黑色背景空洞。

## 5. 修复过程

### 阶段 1：修复 L3 `RequestScheduler` 4xx 无效重试与 L4 `UnifiedRaster` 3D 渐进渲染、404/`&n=z` 父级回退与防中止抖动

1. **`src/packages/runtime/src/request-scheduler.ts`**：
   - 新增 `isRetryableHttpError()`：对不可恢复的 HTTP 4xx 客户端错误（除 `408 Request Timeout` 与 `429 Too Many Requests` 外，含 `400/401/403/404/410/451`）立即返回 `retryable = false`，跳过 `errorRecovery.shouldRetry()` 与指数退避等待；对 `408/429/5xx` 及网络中断保持既有退避重试策略。
2. **`src/packages/scene/src/unified-draw.ts`**：
   - 区分真实高程地形补丁（`relief.heights.length > 0`）与平坦渐进回退补丁（`heights.length === 0`），确保平坦回退补丁与常驻平坦瓦片共用 `targetElevation` 偏移 `0`，避免混画出现高度台阶。
3. **`src/packages/scene/src/unified-raster.ts`**：
   - **保留 2D 正交既有语义**：`style.perspective === 0` 继续沿用既有的缩放原子替换与同级平移裁剪策略，确保全部 2D 回归测试与行为零破坏。
   - **2.5D/3D 透视四叉树渐进渲染（`encodePerspective`）**：
     - 对 `desired` 执行自顶向下不重叠四叉树划分：已驻留叶节点直接原生绘制；略微拉远/变倾角时对标 Cesium `canRenderWithoutLosingDetail` 复用最多 2 层完整已缓存子瓦片；若某已缓存内部祖先下无任何已缓存子孙，直接原生绘制该祖先一次（零额外缓冲、零重复绘制）；仅当同祖先下已有部分更细清晰瓦片时，才对缺失叶节点生成轻量级平坦 `SurfacePatch`（`<= 16` 分段、`z>=6` 仅 `4×4` 网格 7.6 KB，受有界 LRU `96` 管理并在淘汰/`rebuild`/`suspend`/`destroy` 时成对释放 `vertices` 与 `frame.uniform`），通过 `textureUV` 子矩形精确借用最近已缓存祖先纹理，彻底消除父子重叠 Z-fighting 与整球回退 `z=1`。
     - 透视模式下每到达一块瓦片立即调用 `this.options.dirty()` 局部提锐，不再死等 64 块全部就绪。
   - **`&n=z` / HTTP 404 / 204 / 410 / 空 Blob 永久缺失记录与父级自动回退**：
     - 非根瓦片命中 404/410/204 或 0 字节响应体时记录进有界 `this.missing`（上限 `4096`），不进入 30 秒 `this.retries` 锁死，并在 `pump()` 中自动向上定位最近可用未缓存祖先（如 `z=17` 缺失立刻拉取 `z=16`）高优先级下载。
   - **中止防抖（Retain In-Flight Ancestors/Near-Children）与垫脚石预加载（Stepping-Stone `preloadAncestors`）**：
     - 透视模式下 `cancelDetails()` 额外保留最多 `4` 个作为新 `target` 祖先或 1 级子节点的在途请求，消除中键轻晃导致的反复 `ERR_ABORTED`，同时远距跳转仍立即中止陈旧瓦片。
     - 将并发调度调整为全局 `8`、单主机 `6`；当大跨度缩放导致前景与最近缓存祖先差距 `>= 4` 级且视口已缓存目标不足一半时，为焦点预加载最多 `2` 块中间过渡祖先（约 `coord.z - 4`），约 100 ms 内即以清晰区域图替代 `z=1` 马赛克。

### 阶段 2：修复 Mipmap Blit 顶点裁切缺陷并启用完整 Mipmap + 16× 各向异性过滤（`textureSampleGrad`）

1. **`src/packages/gpu/src/wgsl/mipmap-gen.wgsl`**（排查顺带发现的隐患修复）：
   - 原 `vs_main` 对 `x/y` 重复执行了两次 `* 2 - 1`，把 `triangle-strip` 顶点映射到了 `[-3, +1]²` 而非 `[-1, +1]²`，导致生成出的 Mipmap 级别被裁切为右上四分之一区域。现修复为标准 `u = vertexIndex & 1u`、`v = (vertexIndex >> 1u) & 1u`、`position = vec4f(u * 2.0 - 1.0, v * 2.0 - 1.0, 0.0, 1.0)` 与 `uv = vec2f(u, 1.0 - v)`。
2. **`src/packages/gpu/src/l1/uploader.ts`**：
   - `getMipmapSampler()` 显式设置 `addressModeU/V: 'clamp-to-edge'`，防止 Mipmap 下采样边缘渗色；`generateMipmaps()` 对 `1×1` 纹理提前返回避免空提交。
3. **`src/packages/scene/src/unified-draw.ts` 与 `src/packages/scene/src/unified-terrain-gpu.ts`**：
   - `UnifiedDraw` 上传瓦片位图时按 `floor(log2(max(w, h))) + 1` 分配完整 `mipLevelCount` 并调用 `services.uploader.generateMipmaps(this.texture)`；影像采样器开启 `addressModeU/V: 'clamp-to-edge'`、`minFilter/magFilter/mipmapFilter: 'linear'` 与 `maxAnisotropy: 16`。
   - 平坦着色器（`STYLE`）与 GPU 地形着色器（`TERRAIN_STYLE_MODULE`）均在片元入口的统一控制流（满足 W3C WGSL §12.5.1 均匀性分析）中先求 `dpdx`/`dpdy`，再使用 `textureSampleGrad(imagery, linearSampler, sampleUv, uvDx, uvDy)` 替代写死 LOD 0 的 `textureSampleLevel(..., 0.0)`，在大倾角地平线与陡坡区域激活完整硬件三线性 + 16× 各向异性过滤。

### 阶段 3：恢复工作台默认 Quantized-Mesh 3D 地形、真实 HUD 遥测与平滑倾角限幅

1. **`src/studio/scenes.ts` 与 `src/studio/codegen.ts`**：
   - 导出 `DEFAULT_TERRAIN_URL`（`https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/`），并将 `DEFAULT_WORKBENCH_SCENE.hasTerrain` 恢复为 `true`，同时保持 `STUDIO_SCENES`、`STUDIO_EXAMPLES` 与 `WORKBENCH_BOOKMARKS` 严格为 `0`（零预置案例卡片）。
   - `codegen.ts` 改为依据受管 `layers` 中是否存在 `cesium-terrain` 图层按需输出真实 `DEFAULT_TERRAIN_URL` 地形挂载代码，确保空图层配置仍生成干净基础 `MapFull` 代码。
2. **`src/studio/WorkbenchPage.tsx`**：
   - 在 `map.ready()` 解析后（保持冷启动首帧零网络阻塞）自动挂载 `ugis-terrain` 数据源与 `terrain-3d` 图层（默认 `terrain-exaggeration: 1.8`、`terrain-ambient: 0.3`、`terrain-max-screen-space-error: 4`），并将其注册到左侧“图层”抽屉受管列表与“地形高程夸张”滑块（支持一键开关与 `0×–3×` 实时调节）。
   - 移除 `onRender` 中的静态假公式（`visibleCount * 4` / `18 + visibleCount * 4.2`），改为遍历 `map.scene.layers.values()` 读取真实 `visibleTiles` 与 `cacheBytes`。
   - 挂载节流 `move`/`zoom` 与尾部 `moveend` 监听同步更新底部 `Z / P / B` 与瓦片/显存遥测，避免按需渲染停帧后 HUD 冻结在旧缩放级别。
3. **`src/packages/preset-25d/src/map-25d.ts` 与 `src/packages/scene/src/unified-raster.ts`**：
   - 对标 CesiumJS `maximumMovementRatio`，为中键/Ctrl 倾斜旋转增加单次指针事件视口比例限幅（`TILT_DRAG_MAX_RATIO = 0.25`，保底 `120 px`），防止离屏指针跳变一步把 `pitch` 甩至极值。
   - 在 `UnifiedRaster.focusReady()` 中补充对 `this.missing` 焦点的非缺失祖先判定，防止 2.5D 地形模式在农村高频 `&n=z` 404 区域等待已缺失焦点。

### 阶段 4：根治快速缩放至大尺度/大比例尺的局部瓦片闪动（视锥预算分层、中心向外调度、子网格保活与金字塔 LRU）

1. **`src/packages/scene/src/unified-planar-cover.ts`**：
   - **区分保守剔除（`inFrustum`）与紧致局部可见判定（`onScreen`）**：新增 `computeLocalSurfaceBounds()` 对 `z >= 3` 瓦片采样 4 角 + 中心高程并包含 `targetRaw` 与按瓦片水平宽度自适应缩放的局部起伏留白（`[30 m, 600 m]`），在不削弱深谷保守防漏洞剔除的前提下，彻底阻止 `[-21.6 km, +16.2 km]` 全局高盒将屏外瓦片误判为 `onScreen`。
   - **按视口宽高分离边距并区分地形/平坦边距**：按裁剪轴 `axis === 0`（宽）与 `axis === 1`（高）分别乘以 `TERRAIN_MARGIN_RATIO = 0.55` 或 `FLAT_MARGIN_RATIO = 0.2`，消除 16:9 宽屏纵向过度预留边距导致的 `z=6/8/15` 边缘降级。
   - **两级细分与屏幕优先排序**：细分循环优先细化全部 `onScreen` 叶节点，再在预算充裕（`<= 75%`）时细化保守屏外叶；输出严格按 `onScreen` → `inFrustum` → `distance` 排序，确保屏幕内左右边缘瓦片永远先于屏外上下边距瓦片下载。
2. **`src/packages/scene/src/unified-raster.ts`**：
   - **均匀矩形透视覆盖中心向外排序（`sortUniformTargetCenterOut`）**：无地形直视中尺度（如 `Z6.44 P0°`）按环绕距离由视口中心向外排序下载队列，避免屏外顶行抢占首批并发槽位。
   - **地形拉远清晰子网格保活（`holdCachedReliefChildren` / `expandReliefChildren`）与无地形局部象限保活（`expandCachedDescendants`）**：
     - 对标 Cesium `canRenderWithoutLosingDetail`，地形开启拉远时当未缓存粗父瓦片下方存在清晰子瓦片（深度 `<= 2`，支持局部象限保留，独立网格上限 `RELIEF_HOLD_LEAF_CAP = 120` 复用 `UnifiedTerrain` 缓存补丁），继续持有子网格与子影像，并在父影像到达或标记缺失后清空 `this.previous` 自动无缝折叠为父网格。
     - 无地形 3D 透视拉远时将 `encodePerspective()` 升级为最多 3 层深度、128 叶上限的局部象限展开，不再因 4 象限缺 1 块而丢弃其余 3 块清晰影像。
   - **显眼落差优先调度、无断崖中点垫脚石与两阶段金字塔 LRU**：
     - 并发提升至 `CONCURRENCY = 10`（保留在途有用祖先/子块上限 `RETAINED_INFLIGHT_LIMIT = 6`），`pump()` 将落差 `>= 3` 级的显眼空洞排在常规 1~2 级提锐之前，且只要存在 `>= 3` 个显眼空洞或任一 `>= 5` 级极端空洞即插入最多 3 块几何中点垫脚石（移除旧版 50% 兄弟缓存断崖）。
     - 在 `bindImagery()`、`update()` 与 `encodePerspective()` 中调用 `touchCache()` 刷新真实 LRU 访问顺序；`evictCache()` 实行两阶段淘汰（第一轮优先回收深层陈旧叶瓦片、保护 `roots.z + 4` 以内的区域金字塔祖先 `z <= 5`，第二轮严格执行 `96 MiB` 硬上限），并在 `encodePerspective()` 更新完当帧 `perspectiveResident` 后立即回收已不再引用的旧视角纹理。

### 阶段 5：消除地形开启快速拉远时的外缘黑色缺块闪动（严格不重叠地形补集与跨级全屏兜底）

1. **`src/packages/scene/src/unified-raster.ts`**：
   - 新增 `resolveReliefComplement(patches)`：对当前视口地形覆盖 `this.meshTiles` 计算相对正在绘制的 `patches` 的严格不重叠补集（`meshTiles \ patches`，按 `patches` 与 `meshTiles` 引用 O(1) 缓存，稳态帧零开销）。
   - **中等拉远/快速平移**（`maxPatchZ - maxMeshZ <= 3` 且补集数 `<= 48`）：继续保留全部实时 3D 地形网格起伏不压平，同时由 `encodeReliefComplement()` 追加绘制严格不重叠的补集瓦片，借用缓存中最近影像纹理（走有界 LRU `fallbackPatches`）瞬时补满外缘缺失区，数学上零重叠、零 Z-fighting、零黑洞。
   - **极端跨级拉远**（`maxPatchZ - maxMeshZ > 3` 或补集溢出 `48`，如 `Z14 -> Z2.6`）：避免围绕极小旧地形岛生成数十个嵌套环形网格，自动切由 `encodePerspective` / `encodeBridge` 全屏无缝兜底，直至 `UnifiedTerrain` 新代发布。
2. **`src/packages/scene/src/unified-draw.ts`**：
   - 将平坦补集/桥接瓦片的 `targetElevation` 基准判定更新为 `Boolean(style.terrain) || isElevationRelief || terrainClamped`，确保开启地形时平坦补集与相邻 3D 地形补丁共用完全一致的 `view.vp` 高程基准，消除接缝台阶。

## 6. 修复验证与回归

### 阶段 1 验证（已完成）

- `npx vitest run tests/runtime/request-cancellation.test.ts tests/scene/unified-raster.test.ts tests/scene/unified-terrain-gpu.test.ts`：**3 个测试文件 / 73 个用例全部通过**（含新增 HTTP 404 不退避 + HTTP 429 保持退避测试，以及 3D 渐进渲染、Bing `&n=z` 404/空体父级回退、中键倾角振荡保活与零显存泄漏回归测试）。
- `npx tsc --noEmit`：通过（0 错误）。
- `npm run check:deps`：通过（扫描 406 个 `.ts` 文件，0 分层违规）。
- `git diff --check`：通过（无尾随空格或格式错误）。

### 阶段 2 验证（已完成）

- `npx vitest run tests/gpu/uploader-3d-texture.test.ts tests/scene/unified-terrain-gpu.test.ts tests/scene/unified-raster.test.ts`：**3 个测试文件 / 66 个用例全部通过**（含新增 `mipmap-gen.wgsl` 精确 `[-1, 1]²` 顶点与 `clamp-to-edge` 8 级 Blit 通道测试，以及平坦/地形着色器 `dpdx`/`dpdy` + `textureSampleGrad` 与 16× 各向异性三线性采样器测试）。
- `npx tsc --noEmit`：通过（0 错误）。
- `npm run check:deps`：通过（扫描 406 个 `.ts` 文件，0 分层违规）。
- `git diff --check`：通过。

### 阶段 3 验证（已完成）

- `npx vitest run tests/preset-25d/interaction.test.ts tests/app/studio-router-i18n.test.ts tests/app/studio-analysis-codegen.test.ts tests/scene/unified-raster.test.ts tests/scene/unified-terrain-gpu.test.ts tests/runtime/request-cancellation.test.ts tests/gpu/uploader-3d-texture.test.ts`：**7 个测试文件 / 99 个用例全部通过**（含新增中键超大位移单步限幅测试、`DEFAULT_WORKBENCH_SCENE.hasTerrain === true` 与零预置案例断言）。
- `npx tsc --noEmit`：通过（0 错误）。
- `npm run check:deps`：通过（扫描 406 个 `.ts` 文件，0 分层违规）。
- `npm run build`：生产构建通过（3.00s）。
- `git diff --check`：通过。

### 阶段 4 验证（已完成单元测试与构建，待实时 WebGPU 浏览器回归）

- `npx vitest run tests/scene/unified-raster.test.ts tests/scene/unified-terrain-gpu.test.ts tests/runtime/request-cancellation.test.ts tests/gpu/uploader-3d-texture.test.ts tests/preset-25d/interaction.test.ts tests/app/studio-router-i18n.test.ts tests/app/studio-analysis-codegen.test.ts`：**7 个测试文件 / 103 个用例全部通过**（新增 4 组阶段 4 专项回归：宽屏地形 AABB 满级与 `onScreen` 排序、均匀透视覆盖中心向外首批下载、无地形局部象限保活与地形拉远子网格保活及无缝折叠、中点垫脚石与两阶段金字塔 LRU `<= 96 MiB` 约束）。
- `npx tsc --noEmit`：通过（0 错误）。
- `npm run check:deps`：通过（扫描 406 个 `.ts` 文件，0 分层违规）。
- `npm run build`：生产构建通过（14.90s）。
- `git diff --check`：通过。

### 阶段 5 验证（已完成单元测试、构建与最终实时 WebGPU 连拍回归）

- `npx vitest run tests/scene/unified-raster.test.ts tests/scene/unified-terrain-gpu.test.ts tests/runtime/request-cancellation.test.ts tests/gpu/uploader-3d-texture.test.ts tests/preset-25d/interaction.test.ts tests/app/studio-router-i18n.test.ts tests/app/studio-analysis-codegen.test.ts`：**7 个测试文件 / 104 个用例全部通过**（新增阶段 5 专项回归：稳态零补集、中等拉远 `Z7.2 -> Z5.42` 保留 3D 地形并由不重叠补集填满外缘、极端拉远 `Z14 -> Z2.6` 自动切全屏兜底与零显存泄漏）。
- `npx tsc --noEmit`：通过（0 错误）。
- `npm run check:deps`：通过（扫描 406 个 `.ts` 文件，0 分层违规）。
- `npm run build`：生产构建通过（10.24s）。
- `git diff --check`：通过。

### 端到端真实 WebGPU 浏览器连拍验证（`http://localhost:3017/#workbench`，`1280×720`）

1. **默认 3D 地形与 HUD 遥测验证**：
   - 冷启动加载后，左侧“图层”抽屉默认开启 `全球 3D 地形 (Quantized-Mesh)` 且高程夸张为 `1.8×`，“精选”面板保持零预置案例卡片（`STUDIO_SCENES = []`、`STUDIO_EXAMPLES = []`、`WORKBENCH_BOOKMARKS = []`）。
   - `sooncps.xwbuilders.com` 地形服务 `layer.json` 与 `.terrain` 瓦片均返回 **HTTP 200**（稳态窗口 `50/50`、`48/48` 成功），全程 **0 控制台错误、0 未捕获异常、0 WebGPU 校验错误**。
   - 底部状态栏随缩放/倾斜实时更新真实经纬度、`Z / P / B`、瓦片数（`17 → 64 / 99`）与缓存显存占用（`17.6 MB → 31.6 MB`）。
2. **快速缩放 + 中键倾斜振荡回归（地形开启 & 关闭）**：
   - **快速放大与中键倾斜（`Z2.60 → Z16.04`，`Z14.84 P8° ↔ P65°`）**：秦岭 3D 山脊起伏立体清晰，大倾角地平线平滑无拉丝，中键快速振荡未发生坍缩或卡死。
   - **快速拉远至大尺度（Sweep 1 `Z15.68 → Z8.96 → Z6.44 → Z5.66 → Z4.82 → Z2.76 P0°`；Sweep 2a 单次暴拉 `Z16.20 → Z6.60 → Z3.72 P0°`；Sweep 2b 倾斜暴拉 `Z15.24 → Z12.36 → Z7.56 → Z5.64 → Z4.04 P40°`）**：每 ~85 ms 连拍全部过渡帧均 **零暗蓝/黑色缺块空洞、零 `z=1` 纯橄榄色闪块、零右下角巨幅糊块**；极端单次暴拉触发全屏溢流兜底无缝过渡，中等拉远由不重叠补集无缝补齐外缘，主机校验最终帧（`Z4.04 P40°`）渲染完好。
   - **真实环境限制如实记录**：本次最终连拍时段内，上游 Cesium ion 影像代理 `/api/cesium/imagery` 返回 `HTTP 502`（外部网络/上游瞬时不可用），引擎自动稳定回落至离线 `NaturalEarthII` 影像叠加载线 3D Quantized-Mesh 地形完成全部压测；在线 Bing Aerial 高缩放 `&n=z` 404/空体回退、中心向外并发排序、子块保活与金字塔 LRU 均已由自动化单测（104/104）及前序在线时段实测完整覆盖。

## 7. 结论与后续状态

- **最终状态**：**已修复并验证**。
- **相关本地提交（`master` 分支，按小步提交规范落地）**：
  - `e28c190`：`fix(scene,runtime): progressive 3D tile rendering, 404 parent fallback, and abort stability`
  - `ae55579`：`perf(gpu,scene): fix mipmap blit quad and enable 16x anisotropic textureSampleGrad`
  - `b81777b`：`feat(studio,preset-25d): restore default 3D terrain on Workbench with real HUD telemetry`
  - `534b5c2`：`fix(scene): eliminate rapid-zoom tile flashing via cover budget, pyramid LRU, and child reuse`
  - `765ea1c`：`fix(scene): fill uncovered terrain perimeter via disjoint complement on rapid zoom-out`
- **2026-12-30 2.5D 延伸复现与补充修复**：在 2.5D 地形模式下中键上下拖拽仍因 `cover()` 未对 2.5D 地形前置 `unifiedCover()` 及 `resolveReliefComplement()` 溢出上限误丢弃实时 3D 补丁引发整屏压平闪动，完整复现与修复记录见独立文档 [2026-12-30-25d-pitch-drag-terrain-flash.md](./2026-12-30-25d-pitch-drag-terrain-flash.md)。
