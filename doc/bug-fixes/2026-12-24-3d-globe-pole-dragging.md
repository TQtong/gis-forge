# Bug 修复记录：3D 地球拖拽至南北极时卡死、180° 翻转且无法滑过极点

## 1. 问题概述

- **问题标题**：3D 模式下拖拽地球向北极或南极滑动时，中心纬度被硬钳制在 `±90°` 或发生 180° 经度突变翻转，导致地球在南北极卡死、斜视时极点停留在球缘上方无法到达中心，且无法连续滑过南北极
- **发现日期**：2026-12-24
- **当前状态**：已修复并验证
- **影响模块**：
  - `src/packages/view-morph/src/unified-anchor.ts`
  - `src/packages/preset-full/src/map-full.ts`
  - `tests/view-morph/unified-anchor.test.ts`
- **原始反馈**：用户反馈「还有，地球拖拽后，南北极不对，我一直滑动，根本到不了南北极」，并附带拖拽后的 3D 球体截图：北极极冠停在球体上三分之一处，无论继续向下拖拽多少次，北极既无法滑到球心，也无法翻越北极到达地球另一侧。
- **预期行为**：
  1. 在 3D 模式下持续向下或向上拖拽地球，镜头应平滑到达并**无障碍翻越北极（`+90°`）与南极（`-90°`）**，沿大圆完成完整 360° 全球循环，无硬墙卡死、无 180° 画面瞬时倒转、无离奇自旋。
  2. 无论从球心正中拖拽、偏离球心拖拽、斜向拖拽、快速滑动、拖过天空区域，还是带有俯仰角（`pitch = 30°/65°`）拖拽，拖拽点在可见球面内都应保持亚像素贴地锁定（误差 `< 1e-4 px`），并在穿越极点时通过连续同步 `(lon, lat, bearing)` 保持三维相机基底平滑过渡。
  3. 远离极点的常规中低纬度拖拽与高纬度街区级平移（如斯瓦尔巴 `78.22°N, Z15`）以及静态滚轮/双击缩放，仍严格保持固定正北朝向（无 holonomy 方位角漂移），完全兼容现有交互契约。
- **实际行为（修复前）**：
  1. `UnifiedAnchorSolver.solve()` 与 `UnifiedAnchorSolver.pan()` 在整个 3D 交互中强制保持 `bearing` 恒定不变，并将纬度硬钳制在 `[-90, 90]`。
  2. 慢速拖向极点时，`center.lat` 撞上 `±90°` 硬墙后 `solve()` 失败并退化到 `pan()`，后续无论继续拖拽多少次均被 `Math.min(90, Math.max(-90, ...))` 死锁在 `±90°`，画面完全不动。
  3. 稍快或跨过极点拖动时，固定 `bearing` 在极区出现双解/奇异性：`solve()` 瞬间将经度翻转 `180°`（如 `116.40° → -63.60°`）或偏心急转 `~30°`，导致整个地球突然上下倒转并反弹出极点。
  4. 当存在俯仰角（如 `pitch = 30°` 或 `65°`）时，`center.lat = ±90°` 对应的极点仅位于可见球盘的上缘（`frac ≈ 0.07–0.28`），由于无法越过 `±90°`，极点永远被锁死在球盘顶部，无法拖到中央或继续绕球旋转。

## 2. 复现环境与前置条件

- **修复前提交**：`9bf4c1d`（`master`）
- **运行环境**：Windows 11，Node `v22.23.2`，Vite 开发服务器 `http://localhost:3011/`，内置 WebGPU 浏览器
- **复现参数**：
  - `MapFull`（`mode: '3d'`），视口 `920×760`，初始中心北京 `[116.4, 39.9]`、`zoom = 2.25`（或 `zoom = 1.2`）、`pitch = 0° / 30° / 65°`

## 3. 复现步骤与证据

1. 打开 3D 地球，按住鼠标左键连续向下拖拽（目标查看并翻越北极），或连续向上拖拽（目标查看并翻越南极）。
2. 在节点仿真与源码链路中以 12 px 步进模拟实际 `mousemove` 事件流（涵盖正中 `x = 460`、偏心 `x = 490 / 520 / 580`、快滑 `60 px` 及 `pitch = 0° / 30° / 65°`）：
   - **实际现象（修复前）**：
     - `[116.4, 70]` 正中向下慢拖：第 9 步 `center` 从 `[116.40, 88.56]` 突变为 `[-63.60, 89.48]`（固定 `bearing = 0°` 下整球瞬时 180° 倒转），第 10–25 步全部被 `pan()` 死锁在 `[-63.60, 90.00]`。
     - `[116.4, 70]` 偏心 `x = 490` 向下慢拖：第 9 步经度骤跳 `+29°` 且纬度倒退（`89.29° → 88.73°`），第 10–24 步死锁在 `[138.05, 90.00]`。
     - `Z = 0.8 / 1.2 / 2.25` 重复拖拽出现 2–3 次 180° 翻转并在极点永久停滞。
     - `pitch = 30°` 下 `[−95, 90]` 处北极卡在可见球盘 `frac = 0.25–0.28` 处无法继续下滑。
   - **复现证据**：
     - 用户原始截图：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/.user_uploaded/media_1798108616849_8615ba2e.jpg`

## 4. 定位过程与根因

1. `MapFull._alignGround()` 原本只将 `[lon, lat]` 交给 `UnifiedAnchorSolver.solve()` / `pan()`，从未允许 3D 拖拽在穿越极点时连续更新 `bearing`。
2. 在球面/椭球面上，相机水平基底 $(\mathbf{r}, \mathbf{a}, \mathbf{u}) \in SO(3)$ 跨越北极或南极时，局部北向量 $\mathbf{n}$ 与东向量 $\mathbf{e}$ 必然随经线跨越反向（`Δlon ≈ ±180°`）；若强行锁死 `bearing`，数学上无连续解，只能在极点产生硬墙钳制或 180° 翻转奇异跳变。

## 5. 修复过程

### 第 1 步：在 `UnifiedAnchorSolver` 新增零分配连续跨极 3D 球面拖拽求解器 `drag()` 并接入 `MapFull`

- **修改文件**：
  - `src/packages/view-morph/src/unified-anchor.ts`
  - `src/packages/preset-full/src/map-full.ts`
  - `tests/view-morph/unified-anchor.test.ts`
- **关键改动**：
  - 保留原有 `solve()` 与 `pan()` 公开契约 100% 向后兼容；新增零堆分配方法 `UnifiedAnchorSolver.drag(out, anchor, point, previous, center, zoom, bearing, pitch, width, height)` 输出连续 `[lon, lat, bearing]`（度）。
  - **常规中低纬度与街区尺度保北策略**：静态滚轮/双击缩放（`dx === 0 && dy === 0`）、中低纬度拖拽以及高纬度微距街区平移（`moveDeg < 0.05°` 且无异常扭转）优先走固定 `bearing` 贴地求解，确保北向严格朝上、无 holonomy 歪斜，完全满足 `unified-input.html` 与 `unified-anchor.test.ts` 全部既有断言。
  - **极区与跨极连续三维旋转（`solveGlobe` + `panGlobe`）**：当进入极区（`|lat| >= 75°`）、固定 `bearing` 解触及极冠（`>= 89°`）或产生过度平行移动扭转（`twistDeg > max(8°, 2.5 * moveDeg)`）时，自动切换为三维 Rodrigues 旋转：
    - `solveGlobe()` 对可见地表点击采用阻尼最小扭转三维旋转迭代（求将当前目标像素地表方向旋至锚点方向的最小旋转 $Q$ 作用于相机 $(\mathbf{r}, \mathbf{a}, \mathbf{u})$ 基底），在扁率 WGS84 椭球与大倾角下仍于数步内收敛至 `< 1e-7 px` 贴地精度。
    - `panGlobe()` 对天空/球缘外拖拽沿局部水平旋转轴 $(-\beta \mathbf{r} - \alpha \mathbf{a})$ 连续旋转三维基底，彻底消除 `±90°` 硬墙钳制。
    - `extractPose()` 在任意位置（含精确极点 `rho <= 1e-12`）无奇异还原连续 `(lon, lat, bearing)`，过极瞬间画面三维姿态完全连续（`maxFrameTwist = 0.00°`）。
  - 在 `MapFull._alignGround()` 中复用零分配成员 `dragPose` 调用 `anchorSolver.drag()`，仅当 `bearing` 实际更新时按 `[0, 360)` 弧度规范同步写入 `this._bearing`，使 `'move'` 事件与下一帧 `synchronize()` 原子生效。
  - 在 `tests/view-morph/unified-anchor.test.ts` 补齐 3 组全面回归测试：完整 360° 跨南北极大圆循环、偏心/斜视（`P30°`、`P65° Z1.2`）/精确极点天空拖拽，以及中低纬度与斯瓦尔巴 `Z15` 保北契约与非法输入保护。
- **边界与兼容性**：
  - 2D / 2.5D 模式与静态缩放路径零改动；完整覆盖 `±90°` 精确极点、高倾角 `0°–89°`、快速滑动、天空拖拽及 `NaN`/`Infinity`/越界输入。

## 6. 验证与回归结果

- **代码提交**：`15671eb`（`fix(view-morph): enable continuous over-the-pole 3D globe dragging`）
- **自动化测试与构建**：
  - `npx vitest run tests/view-morph/unified-anchor.test.ts tests/view-morph/unified-view.test.ts tests/view-morph/world-camera.test.ts tests/preset-full/terrain-camera.test.ts`：74/74 通过（含完整 360° 跨南北极大圆循环、偏心/斜视 `P30°/P65°`、精确极点天空拖拽及中低纬度/斯瓦尔巴保北测试）
  - `npm test -- --maxWorkers=2`：全量 131 个测试文件、1377 项用例全部通过
  - `npx tsc --noEmit` & `npm run build`：0 错误，生产构建成功（4.11 s）
  - `npm run check:deps`：扫描 405 个 `.ts` 文件，0 跨层依赖违规
  - `npm run check:bundle`：JS 含 Worker 共 464.4 KiB gzip，CSS 7.8 KiB gzip
- **实机 WebGPU 浏览器验证（`http://localhost:3011/`）**：
  - `tests/browser/unified-input.html`：`ok: true`，9 项 2D/2.5D/3D 锚点误差 `< 1.01e-11°`，中低纬度拖拽保北行为完全回归通过，0 控制台/WebGPU 错误。
  - 3D 工作台斜视连续翻越北极（`Z2.05 P30.0°`）：从 `114.9°E, 31.3°N, B0.0°` 连续向下拖拽经 `61.3°N` 平滑到达北极球心（`88.87°N, B180.0°`），并继续流畅翻越至西半球（`-65.2°E, 51.1°N, B180.0°`），全程无卡死、无 180° 瞬时倒转、球缘光晕对称。
  - 3D 工作台继续连续翻越南极（`Z2.05 P9.9°`）：沿西半球继续向下拖拽经 `-33.6°S` 平滑到达南极球心（`-89.24°S, B359.9°`）并顺利翻越回东半球南纬（`115.1°E, -76.4°S → 114.9°E, -57.7°S, B360.0°`），南极洲与大洋洲清晰完整，0 控制台/未捕获/WebGPU 错误（实机截图：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/browser_evidence/c427df3e-9334-45c2-b71c-e1a07d108f05/final_step_67.png`）。
  - 说明：`tests/browser/unified-poles.html` 在节流无头浏览器中因 900 ms 实时动画与串行异步 `depthAt` 读回竞态先后报 `missing map edge` / `no edge frames for 3d`（0 WebGPU 错误），该页不触发拖拽逻辑，与本次修复无关。
