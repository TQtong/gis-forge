# Bug 修复记录：从 2D 切换到 2.5D / 3D 模式时画面黑屏

## 1. 问题概述

- **问题标题**：统一 2D / 2.5D / 3D 场景（`MapFull` / `UnifiedWorkbench`）中，从 2.5D 或 3D 切换到 2D 全程流畅不黑屏，但从 2D 切换到 2.5D 或 3D 时画布出现 200～550 ms 完整黑屏（仅清屏底色或极区小点）
- **发现日期**：2026-12-24
- **当前状态**：已修复并验证（提交 `069db9f`、`6301e70`；全仓回归与实机 WebGPU 浏览器验证全部通过，全方向切换均 `0 ms` 黑屏、0 控制台/WebGPU 错误）
- **影响模块**：
  - `src/packages/scene/src/unified-terrain.ts`
  - `src/packages/scene/src/unified-raster.ts`
  - `src/packages/preset-full/src/map-full.ts`（调用链协同验证）
- **原始反馈**：用户反馈「为什么2.5，3d切换到2d不黑屏，从2d切换2.5，3d黑屏」「我做的引擎是2，2.5，3d一体，来回应该是无缝的」。
- **预期行为**：
  1. 2D、2.5D、3D 在同一个 `MapFull` 统一场景中任意方向来回切换（`2D ↔ 2.5D`、`2D ↔ 3D`、`2.5D ↔ 3D`、动画中途反向切换、在 2D 平移/缩放后切换、或地形元数据未就绪时切换）必须全程连续出图，**0 ms 黑屏、0 空帧**。
  2. 2D 切往 2.5D/3D 期间，已驻留的清晰双网格影像继续平滑倾斜/弯曲，待首代地形网格构建完成后原子切入真实起伏地表；同时严格保留冷启动（从未绘制过平面时等待首代地形）与 `raster-preload` 门控语义，不破坏已有原子性约束。
- **实际行为（修复前）**：
  1. `3D → 2D` 与 `2.5D → 2D` 全程无黑屏（`0 ms`）。
  2. `2D → 2.5D` 与 `2D → 3D` 在点击切换后瓦片计数骤降至 `⬡ 0`（3D 下 `curvature > 0` 后仅剩极冠底图 `⬡ 16`，主地球区域仍为空），画布呈现完整黑屏（深蓝黑清屏色 `[0.031, 0.078, 0.13, 1]`）约 200～550 ms，直到首代地形网格异步构建完成才突然弹出画面。

## 2. 复现环境与前置条件

- **修复前提交**：`556032f`（`master`，工作区干净）
- **运行环境**：Windows 11，Node `v22.23.2`，Vite 开发服务器 `npm run dev`（`http://localhost:3011/`），内置 WebGPU 浏览器（视口 `1280×800`）
- **访问入口**：`http://localhost:3011/`（`UnifiedWorkbench`，`MapFull`，底图 `Bing Maps Aerial` + `Natural Earth II` 极冠，地形 `https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/`，夸张系数 `1.8`，工具栏按钮调用 `map.setMode(target, { duration: 700, pitch })`）
- **测试场景**：
  - 全局视角：`[116.3974, 39.9093]`，`Z2.25`，`P0°/45°`，`B0°`
  - 山地近景：华山 `[110.08, 34.485]`，`Z15.00`，`P0°/45°`，`B0°`；以及 2D 下水平拖动 `250 px` 后位置 `[110.0987, 34.4849]`

## 3. 复现步骤与证据

1. 启动 `npm run dev`，打开 `http://localhost:3011/`，等待 3D 地球与 `Bing Maps Aerial` 就绪（状态栏 `Z2.25 P0.0° B0.0° | ⬡ 39`）。
2. 在 `Z2.25` 依次点击 `2D` → `2.5D` → `2D` → `3D`：
   - **`3D → 2D`**：`⬡ 39 → ⬡ 23 → ⬡ 18`，全程无黑屏（`0 ms`）。
   - **`2D → 2.5D`**：`t = 326 ms`（`P26.8°–29.6°`）至 `t = 466 ms`（`P38.2°–40.4°`）状态栏跌至 **`⬡ 0`**，画布 **100% 黑屏约 350～450 ms**，`t = 621 ms` 恢复至 `⬡ 30 → ⬡ 42`。
   - **`2D → 3D`**：`t = 183 ms` 跌至 **`⬡ 0`**（100% 黑屏），`t = 311–481 ms` 为 **`⬡ 16`**（仅南北极极冠点，主地球 99%–100% 黑屏），**黑屏持续约 450～550 ms**，`t = 612 ms` 恢复至 `⬡ 46 → ⬡ 39`。
3. 飞至华山 `110.08, 34.485`（`Z15.00`，`⬡ 78`），依次点击 `2D` → `2.5D` → `2D`（拖动 `250 px` 等待 1 s）→ `3D`：
   - **`3D → 2D`**：`⬡ 78 → ⬡ 62 → ⬡ 9 → ⬡ 24`，全程无黑屏（`0 ms`）。
   - **`2D → 2.5D`**：`t = 190 ms`（`P15.9°–20.0°`）跌至 **`⬡ 0`**，**100% 黑屏约 200～300 ms**，`t = 342 ms` 恢复至 `⬡ 36`。
   - **`2D（平移 250 px 后）→ 3D`**：模式切至 3D 时跌至 **`⬡ 0` / `⬡ 16`**，**100% 黑屏约 200～350 ms**，随后恢复至 `⬡ 80`。
4. 全程控制台和 WebGPU 均无报错（0 error）。
- **复现证据**：
  - 实机复现会话及最终宿主验证截图：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/browser_evidence/4a924f53-2795-4672-a0ce-14bb984434d4/final_step_81.png`（完整 6 组过渡毫秒级时间线见本节记录）。

## 4. 定位过程与根因

对照实机时间线与源码数据流，证实双向表现不对称来自 4 个叠加根因：

1. **根因 1（主因）：进入 2D 时销毁 `this.relief`，切回 2.5D / 3D 首帧新建空 `UnifiedTerrain` 且 `encode()` 硬性禁止绘制平面底图**
   - `2.5D / 3D → 2D` 期间，`perspective` 直到终点帧（`t = 1`）才变为 `0`；动画全程 `this.relief` 持有现成 `patches`，终点帧销毁 `this.relief` 后同帧即回退常驻平面缓存，零空帧。
   - `2D → 2.5D / 3D` 首帧（`t > 0`），`MapFull.synchronize()` 立刻激活 `this.pose.terrain`，`UnifiedRaster.updateTerrain()` 新建空的 `UnifiedTerrain`（`patches = []`）。`UnifiedRaster.encode()` 只要看到 `this.relief` 存在且 `!patches?.length` 便直接 `return`，阻断了已驻留双网格底图的渲染，导致画面瞬间只剩清屏深蓝黑色（`⬡ 0`；3D `curvature > 0` 后极冠层渲染 16 块极冠瓦片形成 `⬡ 16` 黑屏）。
2. **根因 2：`UnifiedTerrain` 首代网格在 700 ms 过渡动画中因 `focus` 差一级（±1 LOD）被反复中止/丢弃**
   - `UnifiedTerrain.containsFocus()` 严格要求 `t.z === focus.z`。在 `2D → 2.5D` 抬高倾角或 `2D → 3D` 平面转曲面的过渡期间，同一地理焦点的目标瓦片可能出现 ±1 级变化，导致尚无任何已发布网格（`this.live.length === 0`）的首代 `stage()` 被 `pending.abort()` 中止或发布前丢弃，拉长等待时间。
3. **根因 3：混合层级 `target` 使 `UnifiedRaster.ancestors()` 直接退回 `this.roots`（`z = 1`）**
   - 切往 2.5D/3D 后 `unifiedCover()` 返回多级叶块，`ancestors(target)` 遇到混合层级直接返回 `this.roots`，即便缓存中已存有完整精细 2D 瓦片或中间祖先层也无法在过渡期复用。
4. **根因 4：2D 下 `TerrainElevationLayer` 挂起调度导致平移后切换或元数据未就绪时 `waiting = true` 延长黑屏**
   - 在 2D 移动后切回 2.5D/3D，DEM 需重新流式拉取（或离线时元数据未就绪），若无无缝过渡桥接画面会持续黑屏。

## 5. 修复过程

### 第 1 步：`UnifiedTerrain` 允许首代网格在 ±1 级过渡变化中完成发布再细化（提交 `069db9f`）

- **修改文件**：
  - `src/packages/scene/src/unified-terrain.ts`
  - `tests/scene/unified-raster.test.ts`
- **关键改动**：
  - 在 `UnifiedTerrain` 中区分首次发布（`this.live.length === 0`）与稳态替换（`this.live.length > 0`）：首代尚未产生任何可绘制地形网格时，`containsFocus()` 允许在建/待发布集合以 ±1 级父子关系覆盖同一地理焦点（`coversFocusWithinOneLevel`），避免 2D→2.5D/3D 过渡动画中因视角倾斜/弯曲触发的 ±1 级调整反复中止首代网格构建；发布后因 `this.cover !== tiles` 保持 `this.revision = -1`，紧接着自动细化到最终目标覆盖。
  - 平移离开地理区域（无父子重合）或大跨度跳转（`|Δz| > 1`）仍立即中止过时任务；稳态已有地形网格时保持严格同级焦点匹配。

### 第 2 步：`UnifiedRaster` 2D→2.5D/3D 双网格无缝桥接与混合层级祖先回退（提交 `6301e70`）

- **修改文件**：
  - `src/packages/scene/src/unified-raster.ts`
  - `tests/scene/unified-raster.test.ts`
  - `tests/preset-full/terrain-camera.test.ts`
- **关键改动**：
  - 引入 `flatBridge` 标志与 `bridgeTiles` 完整 2D 快照：每当平面路径实际绘制出瓦片，或从已出图 2.5D/3D 销毁 `this.relief` 切入 2D 时，标记 `flatBridge = true`；在首代 `UnifiedTerrain.patches` 尚未发布前（含 DEM 挂起、元数据未就绪或同帧往返），`encode()` 调用 `encodeBridge()` 使用单组完整无重叠双网格瓦片无缝渲染，直到首代地形网格原子就绪后清零 `flatBridge` 并切入真实起伏曲面。
  - 保留冷启动原子门控与 `raster-preload` 预热语义：冷启动直入 2.5D/3D 且从未绘制过平面时 `flatBridge === false`，仍严格等待首代地形；`preload === true` 照常执行 `bindImagery(patches)` 但不提交绘制；`suspend()` / `rebuild()` / `destroy()` 清理桥接状态与引用。
  - 在 `update()` 首代地形构建期间钉住 `bridgeTiles`，并通过 `coversViewport()` 对 5×5 视口网格（含 8 步天空/球缘二分与墨卡托极缘行校验）验证覆盖完整性：若精细 2D 快照覆盖当前全部可见地面则保持高清晰度无闪烁；一旦抬升倾角或球体弯曲露出更广地平线/半球，立即切换完整祖先层或世界根层，杜绝边缘缺口与重叠混画。
  - 推广 `ancestors(target)` 支持混合层级四叉树目标：不再遇到混合层级就直接退回 `z = 1` 世界根层，而是统一查找 `minZ` 到 `base + 1` 间最精细的完整已缓存统一祖先层。

## 6. 修复验证与回归

### 第 1 步验证（`UnifiedTerrain` 首代 ±1 级过渡连续性）

- `npx tsc --noEmit`：通过（0 errors）。
- `npm run check:deps`：通过（403 个 `.ts` 文件，0 层级依赖违规）。
- `npx vitest run tests/scene/ --maxWorkers=2`：4 个测试文件、58 项测试全部通过（含新增用例 `publishes the first relief generation across a ±1 LOD morph shift and then refines while still aborting teleports`）。

### 第 2 步验证（`UnifiedRaster` 无缝桥接与混合层级祖先回退）

- `npx tsc --noEmit`：通过（0 errors）。
- `npm run check:deps`：通过（403 个 `.ts` 文件，0 层级依赖违规）。
- `npx vitest run tests/scene/ tests/preset-full/ --maxWorkers=2`：5 个测试文件、67 项测试全部通过（含新增 `bridges 2D imagery seamlessly into 2.5D and 3D with zero blank frames while terrain stages or DEM is pending`、`generalizes mixed-zoom ancestors to the finest uniform cached level without overlap` 及 `keeps 2D, 2.5D, and 3D mode transitions continuous when terrain metadata is unready or DEM is pending`）。

### 全仓回归与实机 WebGPU 验证（`6301e70`）

- `npx tsc --noEmit`：通过（0 errors）。
- `npm run check:deps`：通过（403 个 `.ts` 文件，0 层级依赖违规）。
- `npm test -- --maxWorkers=2`：129 个测试文件、1350 项测试全部通过。
- `npm run build` & `npm run check:bundle`：通过（`dist/` 构建 4.43 s，总 JS 1385.6 KiB raw / 452.7 KiB gzip）。
- **自动化 WebGPU 浏览器测试页（`http://localhost:3011`，`1280×800`，控制台/WebGPU 错误均为 `0`）**：
  - `tests/browser/unified-terrain.html`：`ok: true`, `altitude: 2313.24 m`, `patches: 56`, `cachedTiles: 47`, `surfaceOnly: true`。
  - `tests/browser/unified-scene.html`：`status: PASS`, `frames: 97`, `samples: 21`, `errors: []`。
  - `tests/browser/workbench-imagery.html`：`ok: true`, `source: Bing Maps Aerial`, `visibleTiles: 22`, `surfaceReady: true`, `depths: 48`。
- **实机 UnifiedWorkbench 双向切换验证（`http://localhost:3011/`，`1280×800`，约 25～30 ms 轮询状态栏并采集 150～400 ms 窗口截图）**：
  - **全局 `Z2.25`**：`3D → 2D`（`⬡ 39 → 18`）、`2D → 2.5D`（最低 `⬡ 18`，从未归 `0`）、`2.5D → 2D`（`⬡ 42 → 18`）、`2D → 3D`（最低 `⬡ 18`，从未归 `0` 或 `16`）、`3D → 2.5D`（最低 `⬡ 23`）、`2.5D → 3D`（最低 `⬡ 42`）均实现 **`0 ms` 黑屏**。
  - **华山近景 `Z15.00`（`110.08, 34.485`）**：`3D → 2D`（最低 `⬡ 24`）、`2D → 2.5D`（最低 `⬡ 24`）、`2.5D → 2D`（最低 `⬡ 24`）、`2D 水平拖动 250 px 后 → 3D`（最低 `⬡ 24`，从未掉至 `⬡ 0` / `⬡ 16`）、连续快速反向切换 `2D → 3D → 2.5D → 2D → 3D`（最低 `⬡ 24`，稳态 `⬡ 80`）均实现 **`0 ms` 黑屏**、0 控制台/WebGPU 错误。
  - **宿主验证截图**：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/browser_evidence/4a924f53-2795-4672-a0ce-14bb984434d4/final_step_195.png`（已核验华山 `Z15.00` 3D 地形与影像清晰无黑屏）。

## 7. 结论与后续状态

- 问题已彻底修复并通过全仓单元测试、构建检查与实机 WebGPU 验证，归档状态为 **已修复并验证**。
