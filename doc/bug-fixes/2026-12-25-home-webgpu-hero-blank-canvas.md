# 首页原生 WebGPU 视觉画布（WebGPUHeroFX）全黑不渲染修复记录

## 1. 问题概述

- **问题标题**：首页首屏 `WebGPUHeroFX` 画布持续输出纯黑（`#000000`），未显示星云粒子球、动态飞弧、地形能量波或城市光柱阵
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证
- **影响模块**：`src/studio/home/WebGPUHeroFX.tsx`（首页 `#home` 第一幕全屏 WebGPU 视觉交互背景）
- **预期行为**：首页 `#home` 首屏实时渲染 4,096 实例化发光粒子、10 条全息经纬环、28 条全球枢纽动态流光飞弧、大气菲涅尔光晕，支持三态平滑变形（`globe` / `terrain` / `matrix`）、三套光谱切换（`cyan` / `violet` / `solar`）、鼠标拖拽旋转及点击能量冲击波。
- **实际行为**：页面加载无 JS 异常，顶部遥测显示 `WebGPU WGSL LIVE · 4,096 Particles` 且帧率计数器持续刷新（`13–56 FPS`），但整张 `<canvas>` 呈全黑 `RGB(0, 0, 0)`，所有三种模式和色系均不可见。第二屏 `#workbench?scene=huashan` 在同一浏览器会话中正常渲染 3D 华山地形。

## 2. 复现环境与前置条件

- **修复前提交**：`297323f`（`master` 分支）
- **操作系统**：Windows 11（Dawn / D3D12 WebGPU 后端）
- **启动命令**：`npm run dev`（Vite 监听 `http://localhost:3011/`）
- **访问入口**：`http://localhost:3011/#home`
- **视口与渲染参数**：桌面 `1440×900`（缩放后截图 `1024×640`），Canvas CSS 尺寸 `1434×844`、物理绘制缓冲 `1911×1116`，首选纹理格式 `bgra8unorm`，`alphaMode: 'opaque'`，默认模式 `globe` + 光谱 `cyan`。

## 3. 复现步骤与证据

1. 启动开发服务器 `npm run dev`，使用支持原生 WebGPU 的 Chromium 打开 `http://localhost:3011/#home`（视口 `1440×900`）。
2. 等待 1–2 秒观察顶部状态徽章：右上角显示 `13 FPS | GLOBE SHADER`，左上角显示 `WebGPU WGSL LIVE · 4,096 Particles`，控制台 `console.error = 0`、`pageerror = 0`。
3. 依次点击底部交互坞的 `地形能量波`、`城市光柱阵`、`量子星云紫` 与右侧画布点击冲击波：UI 按钮状态与模式文案均切换，但画布像素保持纯黑。
4. 对真机验收截图 `final_step_126.png` 右侧裸露画布区域（避开左侧阅读渐变暗角）进行 RGB 采样，结果如下：
   - `(942, 160)` → `R=0, G=0, B=0`（即便高于背景光环计算区且未设置暗角遮罩，依然未出现 `clearValue` 对应的 `RGB(3, 5, 9)`）
   - `(768, 192)` / `(768, 320)` / `(870, 288)` → `R=0, G=0, B=1`（仅为外层 CSS 渐变极弱叠加）
5. 同会话跳转 `http://localhost:3011/#workbench?scene=huashan` 后，真实 3D WebGPU 地形与影像以 `22 FPS` 正常渲染，证实系统 WebGPU 驱动正常，问题孤立在 `WebGPUHeroFX.tsx`。

## 4. 定位过程与根因

通过像素数学反推、逐行审查 `src/studio/home/WebGPUHeroFX.tsx` 的 `HERO_FX_WGSL` 着色器，以及在第一轮修复中引入 `shaderModule.getCompilationInfo()` 与 `device.addEventListener('uncapturederror')` 真机诊断，排除了“仅局部像素 NaN”与“WebGPU 设备不可用”假设，最终确认存在四处叠加根因：

1. **根因一（致命 WGSL 词法解析错误，由真机 `getCompilationInfo()` 捕获）：`vs_line` 使用了 WGSL 保留字 `meta`**
   - 文件位置：`src/studio/home/WebGPUHeroFX.tsx` 中 `HERO_FX_WGSL` 的 `vs_line` 函数参数（第 238 行第 16 列）。
   - 真机原始错误：`Error while parsing WGSL: :238:16 error: 'meta' is a reserved keyword @location(1) meta : vec4<f32>`。
   - 机理：`meta` 属于 WGSL 1.0 规范保留字，Tint 在 `createShaderModule` 词法/语法阶段直接判定模块无效。由于 `bgPipeline`、`linePipeline`、`particlePipeline` 共用该模块，三条渲染管线全部无效，`encoder.finish()` 校验失败并被 `device.queue.submit()` 整帧丢弃，连 `clearValue` 都无法写入交换链，最终整块画布为 `#000000`。
2. **根因二（WGSL 语义错误）：`vs_line` 中 `smoothstep` 参数上下界倒置**
   - 问题代码：`smoothstep(1.0, 0.94, meta.x)`。
   - 机理：WGSL 规范要求 `smoothstep(low, high, x)` 的常量下界严格小于上界（`low < high`），否则在着色器编译/校验阶段报错并使模块失效。
3. **根因三（运行期 D3D12/HLSL NaN）：多处 `pow(signedExpr, 2.0)` 与 `pow(max(0.0, 1.0 - d), 2.2)`**
   - 文件位置：`fs_bg`、`vs_particle`、`fs_particle`。
   - 问题代码：`pow((r - 0.54) * 7.5, 2.0)`、`pow((r - 0.62) * 3.1, 2.0)`、`pow((in.uv.y + 0.15) * 2.2, 2.0)`、`pow((length(pVec) - pRadius) * 24.0, 2.0)`、`pow(fract(...) - 0.5, 2.0)` 及 `pow(max(0.0, 1.0 - d), 2.2)`。
   - 机理：WGSL 与 Windows HLSL/DXC 对负底数 `pow(x, y)`（底层等价 `exp2(y * log2(x))`）返回 `NaN`；在球心区域（`r < 0.54`）与下半屏（`uv.y < -0.15`）会导致背景着色写入 `NaN`，随后累加混合（`dstFactor: 'one'`）的飞弧与粒子与 `NaN` 相加仍得 `NaN`，呈现大面积黑洞。
4. **根因四（诊断静默缺失）：未读取 `shaderModule.getCompilationInfo()` 且未监听 `uncapturederror` / `device.lost`**
   - 机理：WebGPU 的着色器编译与管线校验错误不会抛出同步 JS 异常，导致 `requestAnimationFrame` 继续执行并向 HUD 汇报正常 FPS，掩盖了底层黑屏。

## 5. 修复过程

1. **第一轮修复与真机诊断定位**：
   - 修复 `vs_line` 中的 `smoothstep(1.0, 0.94, ...)` 为递增边界 `1.0 - smoothstep(0.94, 1.0, ...)`；
   - 彻底移除 `HERO_FX_WGSL` 中全部 `pow()` 调用，改为显式平方 `d * d` 与 `invD * invD * 0.62`；
   - 补齐 `shaderModule.getCompilationInfo()`、`device.addEventListener('uncapturederror', ...)`、`device.lost` 回退与 `usage: GPUTextureUsage.RENDER_ATTACHMENT`；
   - 为 `<canvas>` 增加 `touch-pan-y` 并优化 `HomePage.tsx` 中 `spatial-ops.ts` 长行折行；
   - 在 Chromium 真机复验时，新增的诊断链路立刻捕获并精准报出 `L238:16 'meta' is a reserved keyword`（同时确认鼠标滚轮在画布上方平滑滚动 600px 且 `spatial-ops.ts` 零水平溢出）。
2. **第二轮根治修复与构图精调**：
   - 将 `vs_line` 参数名 `meta` 重命名为非保留字 `arcMeta`，并核查整个 `HERO_FX_WGSL` 所有标识符均不命中 WGSL 保留字表；
   - 根据首次正常出图（`final_step_155.png`）的视觉检视，进一步微调宽屏球体水平偏移（`shiftX: 0.29 → 0.36`、`zoomScale: 1.04 → 0.98`）、粒子半径与侧缘叠加透明度，以及三态变形插值速率（`lerpK = dt * 7.5`），使球体右侧与左侧大标题留出充足呼吸空间且杜绝边缘加色过曝。

## 6. 修复验证与回归

### 6.1 静态检查、单元测试与产物构建

- `npx tsc --noEmit`：0 错误通过。
- `npm run check:deps`：扫描 406 个 `.ts` 文件，0 跨层违规通过。
- `npx vitest run tests/app/studio-router-i18n.test.ts tests/app/studio-analysis-codegen.test.ts`：2 个测试文件、11/11 用例全部通过。
- `npm run build` & `npm run check:bundle`：生产构建与体积预算检查全部通过。
- `git diff --check`：0 空白/格式问题。

### 6.2 Chromium 原生 WebGPU 实机验收（`http://localhost:3011/#home`，`1440×900`）

1. **零错误验证**：刷新进入 `#home` 深色模式，`console.error = 0`、`pageerror = 0`、`[WebGPUHeroFX]` 编译/校验错误 = `0`，左上徽标显示 `WebGPU WGSL LIVE · 4,096 Particles`。
2. **三态变形与光谱/交互验证（修复前后对比）**：
   - 修复前：整张 `<canvas>` 全黑 `RGB(0, 0, 0)`，无论切换形态还是色系均无像素输出；
   - 修复后：
     - `星云粒子球` + `深海极光青`（`GLOBE SHADER`）：清晰呈现 4,096 颗青蓝/金琥珀大陆粒子、经纬线环、大圆流光飞弧与深空菲涅尔光晕，构图精调后球体完整位于右侧且与 H1 大标题零重叠（实机主机核验截图 `final_step_165.png`）；
     - `地形能量波` + `量子星云紫`（`TERRAIN SHADER`）：平滑变形为紫青起伏地形波峰粒子场（`42–43 FPS`）；
     - `城市光柱阵` + `日冕脉冲琥珀`（`MATRIX SHADER`）+ 点击 `(980, 420)`：平滑变形为琥珀金 3D 城市光柱矩阵，并触发清晰同心圆能量冲击波扩散（`75 FPS`）；
     - 拖拽旋转与画布上方滚轮验证：水平拖拽流畅旋转球体，画布上方 `wheel(0, 600)` 正常驱动 `<main>` 向下滚动 600 px；
     - `spatial-ops.ts` 代码块：`<code>` 宽度 `583.3 px` 完整容纳于 `623.3 px` `<pre>` 容器内，零水平裁切；
     - 第二屏回归：`#workbench?scene=huashan` 真实 3D 华山 WebGPU 地形与 `#docs`、`#telemetry`、移动端 `390×844` 均正常无回归。

## 7. 结论与后续状态

- **结论**：**已修复并验证**。首页 `WebGPUHeroFX` 的 WGSL 保留字解析失败、`smoothstep` 边界错误、`pow` 负底数 `NaN` 与静默诊断缺失四类根因已彻底消除，并完成三态渲染、冲击波/拖拽/滚轮交互、代码台折行与全量构建回归验证。
- **已知限制**：无阻塞性遗留问题；WebGPU 不可用环境自动降级为柔和深空极光 CSS 背景并保持全部交互区块可用。
