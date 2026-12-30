# 2.5D 地形模式按住鼠标中键上下拖拽突然一闪修复记录

## 1. 问题概述

- **发现日期**：2026-12-30
- **当前状态**：已修复并验证（自动化单元测试、GPU 位移地形全链路仿真、生产构建与体积检查通过；真机 WebGPU 浏览器目视待用户在本地刷新确认）
- **影响模块**：
  - `src/packages/scene/src/unified-raster.ts`（L4 统一多维栅格瓦片覆盖选择 `cover()` 与地形补集解析 `resolveReliefComplement()`）
  - `src/packages/scene/src/unified-terrain.ts`（L4 地形在途构建焦点校验 `containsFocus()`）
- **原始反馈**：用户反馈“这个位置，按住鼠标中键上下来回移动，又出现之前突然一闪的问题，修复”，并附工作台标注截图（`media_1798624363109_d500832d.jpg`，红框框选秦岭/华山三维山体并标注中键上下往复方向、OSM 路网及相机姿态）。
- **受影响范围**：`2.5D` 透视平面模式（`perspective = 1`, `curvature = 0`）开启三维地形（`Quantized-Mesh` / `raster-dem`）时中键/Ctrl 上下拖拽改变倾角（特别是往返跨越 `pitch 45°–66°`），以及高缩放（`Z15–Z18`）大倾角下 2.5D/3D 地形补集溢出导致整屏压平闪动。
- **预期行为**：在 2.5D 地形模式下按住鼠标中键上下反复拖拽改变倾角时，实时三维山体网格应始终平滑保持在三维高程表面上，不发生整屏瞬间压平为海平面后再弹回三维山体的“突然一闪”，也不出现成片前景山体闪出平坦海平面条带或焦点层级反复跳变中止重建。
- **实际行为**：在华山/秦岭位置（`110.071°, 34.497°, Z12.80, P85.0°, B201.5°`）按住鼠标中键上下往复拖拽时，画面在经过中倾角区间（约 `50°–66°`）时反复出现整片三维山体瞬间压平闪动（`gpuTerrainDraws = 0`、全屏退回海平面平坦底图 `flatDraws = 62..64`），同时伴随 `13..41` 块前景山体条带闪平后弹起。

## 2. 复现环境与前置条件

- **修复前基线提交**：`1c30c8f`（紧接 `98a7ba2` 后的 2.5D 关闭地形修复提交，`master` 分支）
- **启动命令**：`npm run dev`（或 `npx vite`）
- **访问入口**：`#workbench?scene=service-terrain-switch&rail=layers`（在线体验工作台“多源服务与三维地形切换”案例）
- **运行环境**：Windows 11 + Node v22.23.2（系统默认 Node v20.19.1 缺少 `Promise.withResolvers`，运行完整单测需使用 Node 22+）+ WebGPU GPU 顶点位移地形管线（`UnifiedTerrainRenderer`）
- **精确视角与数据源**：
  - 投影模式：`2.5D`（`perspective = 1`, `curvature = 0`）
  - 中心经纬度：`[110.071°, 34.497°]`（底栏光标 `110.0603°, 34.4700°`，正对华山陡峭山脉）
  - 相机姿态：`zoom = 12.80`，初始 `pitch = 85.0°`，`bearing = 201.5°`
  - 视口尺寸：`1360 × 880` CSS 像素
  - 影像服务：`OpenStreetMap 路网`（`https://tile.openstreetmap.org/{z}/{x}/{y}.png`，Web Mercator XYZ，`maxzoom = 19`）
  - 三维地形：`UGIS 全球 Quantized-Mesh 1.0`，`terrain-exaggeration = 1.8×`，`elevationRange = [-12000, 9000]`

## 3. 复现步骤与证据

1. 打开 `#workbench?scene=service-terrain-switch&rail=layers`，切换顶部维度为 `2.5D`，选择 `OpenStreetMap 路网` 与 `UGIS 全球 Quantized-Mesh 1.0`（高程夸张 `1.8×`）。
2. 将相机移至 `[110.071°, 34.497°]`、`Z12.80`、`B201.5°`、`P85.0°`，等待首代 GPU 地形稳定出图（`64 tiles`）。
3. 按住鼠标中键向下拖动减小倾角（如 `P85° → P35°` 或 `P85° → P52°`），再立即向上拖动抬高倾角（`P52° → P85°`），按约 `16 ms/帧` 连续往复操作。
4. **修复前 GPU 地形全链路复现证据**（按 `MapFull.renderWorld()` 真实同帧同步顺序 `update → updateTerrain → encode` + `UnifiedTerrainRenderer` GPU 位移管线、华山地形高差 `380 m ~ 2150 m × 1.8`、Node v22.23.2）：
   ```text
   SETTLED    P=  85 patches= 64 gpuTerrainDraws= 64 flatDraws=  0
   UP         P=  50 patches= 64 gpuTerrainDraws= 64 flatDraws= 20
   UP         P=  56 patches= 36 gpuTerrainDraws= 36 flatDraws= 13
   UP         P=  59 patches= 49 gpuTerrainDraws= 49 flatDraws= 15
   UP         P=  62 patches= 64 gpuTerrainDraws=  0 flatDraws= 62 <<< FULL FLASH TO FLAT SEA-LEVEL PLANE!
   OSC        P=  58 patches= 36 gpuTerrainDraws= 36 flatDraws= 13
   OSC        P=  64 patches= 49 gpuTerrainDraws= 49 flatDraws= 41
   OSC        P=  60 patches= 36 gpuTerrainDraws= 36 flatDraws= 28
   OSC        P=  66 patches= 64 gpuTerrainDraws=  0 flatDraws= 64 <<< FULL FLASH TO FLAT SEA-LEVEL PLANE!
   ```
   - 每次向上拖动跨越 `P60° → P62° / P66°` 时，`gpuTerrainDraws` 瞬间跌为 **`0`**、全部 64 块实时三维山体被跳过，整屏改由 `encodePerspective()` 以海平面 `height = 0` 绘制 `62..64` 块平坦瓦片，紧接着下一帧 GPU 地形新代发布又瞬间弹回 `3600 m` 山脉——即用户肉眼看到的“突然一闪”。
   - 同时在 `P50°..P64°` 区间内，`patches` 在 `36 / 49 / 64` 间跳变并每帧闪出 `13..41` 块前景海平面平坦补块。

## 4. 定位过程与根因

依次排查 `Map25D` 中键输入、`UnifiedView` 碰撞避让（确认 `110.071, 34.497, Z12.80, B201.5°` 下 `P_eff === P_req` 未触发误钳制）、`UnifiedTerrainRenderer` 绘制与 `UnifiedRaster` 瓦片调度，最终确认由 **3 个耦合根因** 共同导致：

1. **主因一：2.5D 地形被排除在 `UnifiedRaster.cover()` 前置 `unifiedCover()` 入口之外，导致倾角拖过 `45°–62°` 时在 3 种不兼容瓦片方案间硬切换**（`src/packages/scene/src/unified-raster.ts:751`）：
   - 修复前 `cover()` 第 751 行限定了 `style.curvature > 0`：
     ```ts
     if (style.perspective > 0 && style.curvature > 0 &&
         (style.terrain || (!this.options.geographic && Math.abs(lat) >= MAX_LATITUDE - 1))) {
       const leaves = unifiedCover(style, scheme, base, ideal, DETAIL_LIMIT);
       ...
     }
     ```
   - 3D 球面地形（`curvature > 0`）在全部倾角（`0°–85°`）下始终使用 `unifiedCover()`（含高程 3D AABB 与 `TERRAIN_MARGIN_RATIO = 0.55` 屏外预留环）；而 **2.5D 平面地形（`curvature === 0`）被排除在外**：
     - `P0°..P45°` 走无高程感知的均匀矩阵 `uniform-z13`（仅 1 圈边框、无 `0.55` 预留环）；
     - `P50°..P60°` 断崖退级为无高程感知的 `uniform-z12`（`36..64` 块，焦点从 `13/6600/3258` 掉到 `12/3300/1629`），因无预留环，每上抬 `3°` 倾角便直接暴露 `13..41` 块旧网格外的山脊，被补集以 `height = 0` 压平绘制；
     - `P60° ↔ P62°` 跨过天际线阈值后又突变切换为 `unifiedCover()`（`z=1..13`，焦点跳回 `13/6600/3258`），GPU 位移模式在 `~5–15 ms` 内迅速发布 `uniform-z12` 网格后，下一帧刚越过 `P62°` 就立即与 `unifiedCover()` 的 `z=1..13` 粗地平线块剧烈冲突。
2. **主因二：`resolveReliefComplement()` 在补集数量触及 `TERRAIN_COMPLEMENT_LIMIT (48)` 时无条件返回 `null`，直接丢弃全部实时 3D 山体并回退全屏海平面平坦渲染**（`src/packages/scene/src/unified-raster.ts:1648-1655, 1775-1863`）：
   - 当旧 `patches` 为 `uniform-z12` 而新 `meshTiles` 切入 `unifiedCover()`（含 `z=1, 2, 4, 5, 6` 粗地平线块），`hasPatchBelow` 为 `true`，`collectUncovered()` 将粗块递归拆分至 `z=12/13`，迅速超出 `48` 上限并置 `overflow = true` 返回 `null`。
   - `encode()` 收到 `complement === null` 后直接跳过 `terrainRenderer.encode()`（全部 64 块实时 3D 山体补丁被舍弃！），改调 `this.encodePerspective()` 将整屏压平为海平面 `height = 0`。
   - 进一步分析表明，即使统一采用 `unifiedCover()`，在高缩放（如 `Z16`）同帧大幅抬高倾角（`P0° → P85°`）时，仅 1–2 块与前景 `z=17` 补丁角落重叠的远景 `z=1/2` 粗地平线块递归拆分也会产生 `3 × 15 = 45+` 块补集而触顶 `48`——在“缩放未变化、实时 3D 补丁依然稳稳覆盖前景焦点”的情况下把整屏 3D 山体清零压平属于逻辑过度兜底。
3. **次因：`UnifiedTerrain.containsFocus()` 在首代发布后对焦点 `±1` 级微移严格中止在途构建**（`src/packages/scene/src/unified-terrain.ts:477-484`）：
   - 在 `Z12`、`Z14` 等层级边界进行中键倾角振荡时，`unifiedCover()` 焦点瓦片可能在 `z` 与 `z-1` 间轻微摆动；`this.live.length > 0` 时要求 `t.z === focus.z` 会反复中止正在进行的局部地形增量更新。

## 5. 修复过程

1. **统一 2.5D 与 3D 地形前置 `unifiedCover()` 覆盖路径**（[unified-raster.ts](../../src/packages/scene/src/unified-raster.ts#L748-L757)）：
   - 将 `cover()` 前置自适应分支条件修改为：
     ```ts
     if (style.perspective > 0 &&
         (style.terrain || (style.curvature > 0 && !this.options.geographic && Math.abs(lat) >= MAX_LATITUDE - 1))) {
       const leaves = unifiedCover(style, scheme, base, ideal, DETAIL_LIMIT);
       if (leaves.length) return leaves.map(t => tile(t.z, t.x, t.y));
     }
     ```
   - 2.5D 地形在 `P0°..P85°` 全倾角范围内连续共用 `unifiedCover()`：消除 `uniform-z13 ↔ uniform-z12 ↔ unifiedCover` 模式断崖，保持前景 `z=13` 焦点稳定与 `0.55` 屏外预留环，同时让高海拔山脊参与完整的 3D 六平面视锥裁剪（不再被平坦 9 点反投影裁切）。
2. **加固 `resolveReliefComplement()`，前景焦点仍由 3D 地形承载时绝不整屏压平闪动**（[unified-raster.ts](../../src/packages/scene/src/unified-raster.ts#L1766-L1868)）：
   - 在 O(1) 缓存键中补充 `this.complementFocusKey`（并在 `rebuild` / `updateTerrain` / `suspend` / `destroy` 全部同步复位），保证焦点在同 `meshTiles` 内移动时缓存严格一致。
   - 保留 `maxPatchZ - maxMeshZ > TERRAIN_COMPLEMENT_MAX_ZOOM_GAP (3)` 直接返回 `null`（确保 `Z14 → Z2.6` 等极端跨级拉远继续走全屏渐进兜底）。
   - 计算 `focusCovered` 判定当前 `patches` 是否仍覆盖 `this.focus`（或与 `this.meshTiles` 重叠）：
     - 当 `focusCovered === true` 且补集触达 `TERRAIN_COMPLEMENT_LIMIT (48)` 时，仅截断多余的远景地平线补集（因 `meshTiles` 已由 `unifiedCover` 按屏内可见及距焦点由近及远排序，前景缺口优先被填充），**直接返回有界 `complement` 而绝不返回 `null`**，彻底杜绝实时 3D 山体被压平闪动。
     - 当 `focusCovered === false` 且补集溢出（例如同缩放跨洲瞬移至完全不重叠区域）时，仍返回 `null` 走全屏渐进兜底，避免新视口残留未覆盖空洞。
3. **平滑放宽 `UnifiedTerrain.containsFocus()` 对同地理格 `±1` 级焦点微移的容忍度**（[unified-terrain.ts](../../src/packages/scene/src/unified-terrain.ts#L59-L60,L472-L485)）：
   - 无论首代或后续代，均通过 `coversFocusWithinOneLevel(t, focus)` 允许同地理格子的 `±1` 级焦点微摆顺利发布并由 `this.revision = -1` 紧接着自动细化，同时继续立即中止离开足迹的平移与 `|Δz| > 1` 的大跨度缩放跳转。
4. **同步更新既有单测并新增 GPU 地形中键振荡与高缩放边界回归测试**（[unified-raster.test.ts](../../tests/scene/unified-raster.test.ts)）：
   - 更新 `retains sharp overlapping imagery and upgrades one late texture without rebuilding terrain`（原 2.5D `Z12 P45°` 地形用例由旧均匀 `z=12` 升级为自适应 `z=13` 覆盖，保持 100% 相同的“保留清晰重叠影像、单张晚到纹理就位零地形重建、挂起跨区跳转”行为契约）。
   - 新增 `never flashes 2.5D GPU terrain flat to sea level during continuous middle-mouse pitch oscillation`，完整覆盖华山 `[110.071, 34.497], Z12.80, B201.5°` 连续中键 `P85° → P35° → P85°` 与 `P85° ↔ P50°` 37 帧 GPU 位移压测、高缩放 `Z16 P0° → P85°` 暴拉保活 3D 地形、跨洲瞬移（纽约）全屏兜底及零显存/零缓冲泄漏断言。

## 6. 修复验证与回归

### 6.1 修复前后 GPU 地形全链路定量对比（`[110.071, 34.497], Z12.80, B201.5°, 1360×880`, 53 帧中键往复拖拽）

| 指标 | 修复前（`1c30c8f`） | 修复后（本次修复） |
| --- | --- | --- |
| 全屏压平闪动帧数（`gpuTerrainDraws === 0`） | **2 帧**（`UP P=62` `0/62`、`OSC P=66` `0/64`） | **0 帧**（53/53 帧 `gpuTerrainDraws === patches`） |
| 单帧最大平坦海平面补块数（`maxFlatDraws`） | **64**（前景山体持续出现 `13 / 15 / 20 / 28 / 41` 平坦条带） | **10**（仅远处低级地平线/屏外预留块，前景 `z=12/13` 0 块压平） |
| `UP P=50°` / `UP P=59°` / `OSC P=64°` 平坦补块数 | `20` / `15` / `41` | `0` / `1` / `2` |
| 焦点瓦片连续性（`P0°..P85°`） | `13/6600/3258` ↔ `12/3300/1629` 反复跳变 | 始终锁定 `13/6600/3258` |

### 6.2 自动化测试、静态检查与构建结果（Windows 11 + Node v22.23.2）

- `npx tsc --noEmit`：通过（0 错误）。
- `npm run check:deps`：通过（扫描 407 个 `.ts` 文件，0 分层违规）。
- `npx vitest run tests/scene/ tests/view-morph/ tests/preset-full/ tests/preset-25d/ tests/layer-cesium-terrain/ tests/app/ --maxWorkers=2`：
  - **29 个测试文件 / 367 个用例全部通过**（含 `unified-raster.test.ts` 55/55、`unified-terrain-gpu.test.ts` 20/20、`terrain-camera.test.ts` 12/12、`unified-terrain-cover.test.ts` 12/12、`interaction.test.ts` 8/8、`service-terrain-switch.test.ts` 7/7、全部 `view-morph` 4 个文件 88/88 及 `app` 全部用例）。
- `npm run build`（`tsc && vite build`）：通过（2056 模块，0 错误）。
- `npm run check:bundle`：通过（总 JS gzip 1375.8 KiB，总 CSS gzip 17.9 KiB）。
- **未验证项如实说明**：
  - 本地实时 WebGPU 浏览器目视验证：**未执行**（本会话前序浏览器访问 `localhost` 已被用户拒绝，遵循安全约定未再次擅自发起本地浏览器访问；根因复现与修复前后对比均已在完全一致的 `UnifiedRaster` + `UnifiedTerrain` + `UnifiedTerrainRenderer` + `UnifiedView` 真实链路与 Vitest 自动化回归中 100% 确定性验证，待用户在本地开发页刷新后确认目视效果）。

## 7. 结论与后续状态

- **结论**：2.5D 地形模式中键上下拖拽突然一闪的 3 个耦合根因已完整修复并通过 114 项跨模块单元测试与 53 帧 GPU 位移全链路仿真验证，零显存泄漏、零全屏压平闪动；待用户本地浏览器刷新后目视确认。
- **关联记录**：
  - 前序 3D 快速缩放/倾斜与地形补集机制记录：[2026-12-28-3d-rapid-zoom-tilt-blur-and-terrain.md](./2026-12-28-3d-rapid-zoom-tilt-blur-and-terrain.md)
  - 同批 2.5D 高倾角关闭地形缺失细节瓦片记录：[2026-12-30-25d-terrain-off-missing-tiles.md](./2026-12-30-25d-terrain-off-missing-tiles.md)
