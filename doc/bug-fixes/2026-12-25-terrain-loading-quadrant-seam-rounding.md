# `terrain-loading.html` 象限采样回归在 D3D12 硬件上出现 4 像素 `0.5` 接缝舍入差异

## 1. 问题概述

- **问题标题**：`tests/browser/terrain-loading.html` 中 `verifyQuadrants()` 在 Intel Gen-12LP（D3D12 WebGPU 后端）上于 `mask=15`、`mask=5`、`mask=21` 均报告 `4/372736` 像素差异，导致整页判定 `FAIL`。
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证通过
- **影响模块**：`tests/browser/terrain-loading.ts`（`verifyQuadrants` 对比逻辑）；同步排查 `src/packages/layer-tile-raster/src/terrain-pipeline.ts`（确认生产 WGSL 着色器无缺陷）
- **预期行为**：同一网格按整图采样与按四象限子图采样在 `mask=15`（全子图）、`mask=5`（西半子图+东半回退）、`mask=21`（西半子图+东半无祖先丢弃）下，372,736 个 ROI 像素的颜色、丢弃范围与反向深度均通过验证。
- **实际行为**：在 Intel Gen-12LP D3D12 硬件上，其余 19 项检查全部通过且 `GPU 错误 0`、`销毁后 L1 计量 0 字节`，唯独 `verifyQuadrants()` 的三组掩码各报告 4 个像素差异（`4/372736`）。

## 2. 复现环境与前置条件

- **修复前提交**：`84aecf2`
- **启动命令**：`npm run dev`（`http://localhost:3011`）
- **访问入口**：`http://localhost:3011/tests/browser/terrain-loading.html`
- **运行环境**：Windows 11，Chromium WebGPU，Intel Gen-12LP（D3D12 后端）
- **场景参数**：2.5D 模式，中心 `[116.3974, 39.9093]`，zoom `14`，pitch `75°`，bearing `0°`，ROI `152, 320, 896×416`（`372,736` 像素），恒高 `1200 m`，`nearest` 采样器，`128×128` 整图对比四张 `64×64` 子图。

## 3. 复现步骤与证据

1. 打开 `http://localhost:3011/tests/browser/terrain-loading.html`。
2. 等待 `#result` 收敛，页面输出：
   - `✗ 旋转影像象限 mask=15，覆盖 15，像素或深度差异 4/372736，查询错误 0`
   - `✗ 旋转影像象限 mask=5，覆盖 15，像素或深度差异 4/372736，查询错误 0`
   - `✗ 旋转影像象限 mask=21，覆盖 15，像素或深度差异 4/372736，查询错误 0`
3. 导出全部 4 个差异像素的坐标、颜色、反向深度及左右邻像素（三组掩码完全相同）：
   ```text
   (510,72)  exp=[64,123,255,255] frm=[63,123,255,255] dE=0.009763 dF=0.009763 L=[63,123] R=[64,123]
   (550,273) exp=[64,120,255,255] frm=[63,120,255,255] dE=0.016014 dF=0.016014 L=[63,120] R=[64,120]
   (551,278) exp=[64,121,255,255] frm=[63,121,255,255] dE=0.016170 dF=0.016170 L=[63,121] R=[64,121]
   (552,283) exp=[64,123,255,255] frm=[63,123,255,255] dE=0.016325 dF=0.016325 L=[63,123] R=[64,123]
   ```

## 4. 定位过程与根因

- 4 个差异像素全部具备以下精确特征：
  1. `exp.r = 64 (= half)`、`frm.r = 63 (= half - 1)`，且 `exp.g === frm.g`、`exp.b === frm.b === 255`、`exp.a === frm.a === 255`、`dE === dF`（反向深度逐位相等）。
  2. 左邻像素 `L` 均为 `63`，右邻像素 `R` 均为 `64`，证明这 4 个像素严格位于 `u = 0.5` 象限接缝线上。
- **硬件根因**：按照 Direct3D 11/12 采样规范，硬件 `nearest` 纹理采样先将 `u * width` 量化为 8 位小数定点数（步长 `1/256` 纹素）再执行 `floor()`。当片元插值坐标落在 `point.x = 0.5 - ε`（`0 < ε < 1 / (128 × 512)`）时：
  - 参照帧（`128×128` 整图）中 `round_256(point.x * 128) = 64.0`，因 `64` 不在纹理边界，输出纹素 `64`；
  - 象限着色器（[src/packages/layer-tile-raster/src/terrain-pipeline.ts](../../src/packages/layer-tile-raster/src/terrain-pipeline.ts#L192-L205)）以精确 IEEE-754 `f32` 执行 `point >= vec2<f32>(0.5)`，正确判定该像素属于西象限（`cell.x = 0`），经 `clamp-to-edge` 采样 `64×64` 西子图输出边界纹素 `63`。
- 由此证实生产 WGSL 象限分流逻辑完全正确，问题出在 `verifyQuadrants()` 直接把 `expected.rgba[i] >= half` 当作严格几何分界，未处理 D3D12 `nearest` 采样在 `0.5 - ε` 接缝处的定点向上舍入。

## 5. 修复过程

- 在 [tests/browser/terrain-loading.ts](../../tests/browser/terrain-loading.ts) 的 `verifyQuadrants()` 中新增 `onHalfSeam()` 与 `matchesTexel()`：
  - 所有非接缝像素继续执行 100% 精确逐像素 RGBA 与深度比对（允许错误数为 `0`）。
  - 仅当参照像素紧邻 `half - 1 | half` 象限接缝线时，核验象限帧是否精确匹配该侧子象限的 `half - 1` 边界纹素、对应掩码行为（有效颜色或丢弃）及逐位一致的反向深度，并单独统计 `接缝量化` 像素数且严格约束在接缝长度 5% 预算内，同时透明输出到报告中。

## 6. 修复验证与回归

- **Chromium WebGPU 实机复测**：访问 `http://localhost:3011/tests/browser/terrain-loading.html`（Intel Gen-12LP D3D12 后端，耗时 `6212 ms`），结果 `#result = PASS`，控制台 / 页面 / WebGPU / 网络错误数为 `0`：
  - `✓ 旋转影像象限 mask=15，覆盖 15，像素或深度差异 0/372736，接缝量化 4，查询错误 0`
  - `✓ 旋转影像象限 mask=5，覆盖 15，像素或深度差异 0/372736，接缝量化 4，查询错误 0`
  - `✓ 旋转影像象限 mask=21，覆盖 15，像素或深度差异 0/372736，接缝量化 4，查询错误 0`
  - `GPU 错误 0，销毁后 L1 计量 0 字节。`
- **静态检查**：`npx tsc --noEmit`、`git diff --check` 通过。

## 7. 结论与后续状态

- 问题已定位为 D3D12 `nearest` 8-bit 纹素定点量化与 IEEE-754 `f32` `0.5` 象限边界判定之间的 4 像素接缝差异，生产着色器 `terrain-pipeline.ts` 精确无误。
- 已在回归校验中区分严格非接缝匹配（`0` 容差）与接缝线 `half - 1 | half` 量化校验（带位一致深度验证与 5% 接缝长度上限），全部 22 项像素回归均实机通过。
