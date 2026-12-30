# 2.5D 高倾角视角关闭地形后不渲染细节瓦片修复记录

## 1. 问题概述

- **发现日期**：2026-12-30
- **当前状态**：已修复并验证（自动化单元测试与确定性数值仿真通过；真机 WebGPU 浏览器目视待用户在本地刷新确认）
- **影响模块**：
  - `src/packages/scene/src/unified-raster.ts`（L4 统一多维栅格瓦片覆盖选择 `UnifiedRaster.cover()`）
- **原始反馈**：用户反馈“关闭地形后，还不渲染瓦片数据了”，并附两张工作台实时截图（`media_1798624412485_c1738819.jpg`、`media_1798624426257_06be8014.png`）。
- **受影响范围**：`2.5D` 透视平面模式（`perspective = 1`, `curvature = 0`）下未开启地形（`style.terrain = undefined`）或从开启地形切换至“关闭地形（平滑 WGS84 椭球）”的高倾角视角（顶边命中天空或均匀网格超预算回退超 1 级，典型为 `pitch >= 60°`）。
- **预期行为**：在 2.5D 模式下关闭三维地形后，应立即平稳退回到平滑平面地表并持续调度、绘制当前缩放级别的精细瓦片（例如 `Z12.80` 处近景 `z=13` 路网与中远景自适应四叉树 `z=12..1` 瓦片），不得出现纯色空白或退化到低级世界底图。
- **实际行为**：在 2.5D 高倾角（`Z12.80`, `P73.6°`, `B186°`）将三维地形数据源切换为“关闭地形（平滑 WGS84 椭球）”后，整幅画布仅呈现均一浅米黄色（`#f2efe9`），所有 OpenStreetMap 道路、地名与细节瓦片完全消失。

## 2. 复现环境与前置条件

- **修复前基线提交**：`98a7ba2`（`master` 分支）
- **启动命令**：`npm run dev`（或 `npx vite`）
- **访问入口**：`#workbench?scene=service-terrain-switch&rail=layers`（在线体验工作台“多源服务与三维地形切换”案例）
- **运行环境**：Windows 11 + Node v22.23.2（注意：系统默认 Node v20.19.1 缺少 `Promise.withResolvers`，运行完整单测需切换至 Node 22+）+ WebGPU 桌面端
- **精确视角与数据源**：
  - 投影模式：`2.5D`（`perspective = 1`, `curvature = 0`）
  - 中心经纬度：`[110.071°, 34.497°]`（底栏光标位置 `110.0927°, 34.4919°`）
  - 相机姿态：`zoom = 12.80`，`pitch = 73.6°`（底栏四舍五入显示 `P74°`），`bearing = 186°`
  - 视口尺寸：`1360 × 880` CSS 像素（全屏工作台左右抽屉展开态）
  - 影像服务：`OpenStreetMap 路网`（`https://tile.openstreetmap.org/{z}/{x}/{y}.png`，Web Mercator XYZ，`maxzoom = 19`）
  - 地形配置：由 `UGIS 全球 Quantized-Mesh 1.0`（`exaggeration = 1.8×`）切换为 `关闭地形（平滑 WGS84 椭球）`（`kind: 'none'`，移除地形图层使 `style.terrain === undefined`）

## 3. 复现步骤与证据

1. 打开 `#workbench?scene=service-terrain-switch&rail=layers`，切换顶部维度胶囊为 `2.5D`。
2. 在左侧“地图影像服务”选择 `OpenStreetMap 路网`，在“三维地形数据源”开启 `UGIS 全球 Quantized-Mesh 1.0`（夸张 `1.8×`）。
3. 定位至 `[110.071°, 34.497°]`、`Z12.80`、`B186°`，通过鼠标中键抬高倾角至 `P73.6°`（或 `P85°`），此时地形与路网正常渲染。
4. 点击左侧“三维地形数据源”中的 `关闭地形（平滑 WGS84 椭球）`。
5. **修复前实际现象与定量证据**：
   - **用户截图证据**：`media_1798624412485_c1738819.jpg` 与 `media_1798624426257_06be8014.png` 显示在 `110.0927°, 34.4919° | Z12.80 P74° B186°` 状态下整屏为 OpenStreetMap 浅米黄陆地纯色底（`#f2efe9`），无任何道路与街区细节，仅顶部留一条深蓝天空边缘。
   - **Node v22.23.2 端到端 `UnifiedRaster` 确定性复现输出**（在完全一致的 `110.071, 34.497, Z12.80, B186°, P73.6°, 1360×880` 条件下先加载地形再将 `style.terrain = undefined`）：
     ```text
     TERRAIN OFF P73.6 draws=64 zCounts={"3":64}
     ```
     整个 `UnifiedRaster` 退化为请求并绘制全球 `z = 3` 的 64 块瓦片，视口中心 `110.071°, 34.497°` 被放大数千倍的 `3/6/3` 陆地色块铺满，表现为“完全不渲染细节瓦片”。

## 4. 定位过程与根因

1. 检查 [controller.ts](../../src/studio/service-terrain/controller.ts) 与 [map-full.ts](../../src/packages/preset-full/src/map-full.ts)：切换“关闭地形”时正确移除了 `cesium-terrain` 图层，下一帧 `MapFull.synchronize()` 将 `this.pose.terrain` 置为 `undefined`、`targetElevation` 置为 `0`。
2. 追踪 [unified-raster.ts](../../src/packages/scene/src/unified-raster.ts) 中 `update()` 与 `updateTerrain()`：
   - `update()` 检测到 `p[11]`（`Number(!!style.terrain)`）由 `1` 变为 `0`，立即重新调用 `this.cover(lon, lat, zoom, style, this.source.maxZoom)`。
   - `updateTerrain()` 检测到 `!terrain`，安全销毁 `this.relief` 并清理补集缓存，随后 `encode()` 进入 `encodePerspective()` 绘制 `this.desired`。
3. **最终确认根因（`src/packages/scene/src/unified-raster.ts:777`）**：
   - 在 `UnifiedRaster.cover()` 的逐级回退循环中，进入自适应透视四叉树覆盖 `unifiedCover()` 的条件被误写为：
     ```ts
     if (style.perspective > 0 && (style.curvature > 0 || style.terrain) && (globe || z < ideal - 1)) {
       const leaves = unifiedCover(style, scheme, base, ideal, DETAIL_LIMIT);
       if (leaves.length) return leaves.map(t => tile(t.z, t.x, t.y));
     }
     ```
   - 在 **2.5D 关闭地形** 状态下：`style.perspective === 1`，`style.curvature === 0`，`style.terrain === undefined`，导致 `(style.curvature > 0 || style.terrain)` 恒为 **`false`**。
   - 在 `Z12.80, P73.6°` 视角下，视口顶部采样点命中天空（`view.unproject(x, 0) === null`），使 `globe = true`（从而 `fullWidth = true` 且 `y0 = 0, y1 = ny - 1`）。由于永远无法进入 `unifiedCover()`，回退循环被迫从 `z = 13` 一路降级至整幅全球矩阵刚好满足 `(8 × 8 = 64) <= DETAIL_LIMIT (64)` 的 **`z = 3`**。
   - 于是引擎加载并渲染了全球 64 块 `z = 3` 瓦片，在 `Z12.80` 下仅能看到 `3/6/3` 瓦片内部被极度放大的单色陆地像素，完全不再请求或绘制 `z = 12/13` 细节瓦片。
   - `unifiedCover()` 内部的 `candidatePlanar()` 分支本身已完整支持 `curvature === 0 && !terrain`（使用紧致 `FLAT_MARGIN_RATIO = 0.2` 边距与六平面 Reversed-Z 视锥裁剪），仅因 `cover()` 入口条件排除了平坦 2.5D 而从未被调用。

## 5. 修复过程

1. **放开平坦 2.5D 高倾角透视视图进入 `unifiedCover()`**（[unified-raster.ts](../../src/packages/scene/src/unified-raster.ts#L774-L780)）：
   - 将 `cover()` 循环内的自适应覆盖触发条件从 `style.perspective > 0 && (style.curvature > 0 || style.terrain) && (globe || z < ideal - 1)` 修改为 `style.perspective > 0 && (globe || z < ideal - 1)`。
   - **兼容性与边界分析**：
     - 2D 正交模式（`style.perspective === 0`）完全不受影响，继续保持既有 `planarBounds()` 均匀矩阵逻辑。
     - 2.5D 低倾角平坦视图（顶边未命中天空 `globe === false` 且 `z >= ideal - 1` 均匀网格未超 `DETAIL_LIMIT`）继续保持既有均匀矩阵行为。
     - 2.5D 高倾角平坦视图（`globe === true` 或回退超过 1 级）立即走 `unifiedCover()` 的 `candidatePlanar()` 自适应四叉树：在 `Z12.80 P73.6° B186°` 返回 63 块瓦片（含焦点 `13/6600/3258`、27 块近景 `z=13`、13 块中景 `z=12` 及远景分级过渡）；在 `Z12.80 P85° B186°` 返回 62 块瓦片（含焦点 `13/6600/3258`、23 块 `z=13`、14 块 `z=12`）。
     - 关闭地形同帧由 `encodePerspective()` 立即复用已缓存的 `z=13/12` 影像并渐进补齐剩余细节，零黑屏、零退回 `z=3`、零显存泄漏。
2. **补充自动化回归测试**（[unified-raster.test.ts](../../tests/scene/unified-raster.test.ts)）：
   - 新增用例 `keeps adaptive detail tiles rendered in flat 2.5D high-pitch views and after disabling terrain`，复现 `[110.071, 34.497], Z12.80, B186°, P73.6°` 先开启地形再动态关闭地形，以及 `P85°, B201.5°` 掠射角平坦 2.5D 视图，断言关闭地形瞬间及稳态均保持 `z=13` 细节瓦片（`>= 20` 块）、绝不退化到 `z=3` 且 GPU 资源释放严格平衡（`gpu.releases === gpu.uploads`）。

## 6. 修复验证与回归

- **修复前 vs 修复后定量对比（`[110.071, 34.497], Z12.80, B186°, P73.6°, 1360×880`，2.5D 关闭地形）**：
  - 修复前：`64` 块全部为 `z = 3` 全球瓦片（`zCounts = {"3": 64}`），焦点分辨率退化 `10` 级，画布呈纯米黄色。
  - 修复后：`63` 块自适应四叉树瓦片（`focus = 13/6600/3258`，`byZ = {"1":2,"2":1,"4":2,"5":3,"8":4,"9":5,"10":6,"12":13,"13":27}`），关闭地形瞬间即复用已驻留高清瓦片并完整渲染 `z=13/12` 细节。
- **实际执行验证命令（Windows 11 + Node v22.23.2）**：
  - `npx tsc --noEmit`：通过（0 错误）。
  - `npm run check:deps`：通过（扫描 407 个 `.ts` 文件，0 分层违规）。
  - `npx vitest run tests/scene/unified-raster.test.ts`：**1 个测试文件 / 54 个用例全部通过**（含新增 `keeps adaptive detail tiles rendered in flat 2.5D high-pitch views and after disabling terrain`）。
- **未验证项如实说明**：
  - 本地实时 WebGPU 浏览器目视验证：**未执行**（本会话前序浏览器访问 `localhost` 已被用户拒绝，遵循安全约定未再次擅自发起本地浏览器访问；上述根因与修复已通过真实 `UnifiedRaster` + `UnifiedView` + `unifiedCover` 完整链路仿真与 Vitest 回归测试 100% 确定性验证，待用户在本地开发页刷新后确认目视效果）。

## 7. 结论与后续状态

- **结论**：根因已彻底定位并修复，全部 54 项 `unified-raster` 单元测试、类型检查与架构分层检查通过；待用户本地浏览器刷新后可同步确认关闭地形后的 2.5D 高倾角路网渲染效果。
- **关联记录**：同批发现的 2.5D 中键上下拖拽地形闪动问题见 [2026-12-30-25d-pitch-drag-terrain-flash.md](./2026-12-30-25d-pitch-drag-terrain-flash.md)。
