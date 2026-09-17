# 大气 LUT 调试视图仍显示占位渐变

## 1. 问题概述

- 发现日期：2026-09-17
- 当前状态：已修复并通过真实 WebGPU 回归；完整阴影调试源与完整多尺度滤镜仍属后续阶段
- 影响模块：`src/packages/extensions/src/globe-optics-pass.ts`、`src/packages/gpu/src/wgsl/style/globe-optics.wgsl`、`src/packages/gpu/src/l2/globe-physical-atmosphere.ts`、`src/packages/gpu/src/l2/globe-frame-renderer.ts`
- 用户可见影响：三维特效面板选择“大气 LUT”调试时，画面与 `D:\my\explore\three-geospatial` 的真实物理 LUT 查看不一致，显示的是屏幕 UV 伪彩而不是当前物理大气生成的 transmittance、scattering 等查找表。

预期行为：`debug.view='atmosphere-lut'` 应采样生产物理大气 pass 发布的六张 LUT，并根据 `debug.lutTexture` 与 `debug.lutSlice` 显示对应 2D 表或 3D 表切片；未就绪时只能显示明确的空 fallback，不能复用伪彩占位。

实际行为：旧 `globe-optics.wgsl` 在 LUT 调试分支直接返回 `vec4<f32>(uv, 1.0 - uv.x, 1.0)`。这会让调试 UI 看似有彩色输出，但输出和大气参数、物理 LUT、切片选择均无关系。

## 2. 复现环境与前置条件

- 修复前基线：`662841e feat(globe): add cloud temporal history`
- 工作区：`D:\my\code\gis-forge`
- 参考项目：`D:\my\explore\three-geospatial`
- 入口：`http://localhost:3010/`
- 专项 fixture：`tests/browser/globe-physical-atmosphere.html`
- 浏览器：Chrome 152 headless native WebGPU，CDP `http://127.0.0.1:9223`，Intel `gen-12lp`，`fallback=false`
- 场景：1280 × 720，device pixel ratio 1，固定 Globe3D 物理大气、体积云和光学链路

## 3. 复现步骤与证据

1. 启动开发服务器，打开 `http://localhost:3010/`。
2. 等待 Globe3D、物理大气、云和光学 pass ready。
3. 在效果状态中设置 `debug.view='atmosphere-lut'`。
4. 切换 `debug.lutTexture` 为 `transmittance`、`scattering` 等不同表，并调整 `debug.lutSlice`。

修复前源码证据：`src/packages/gpu/src/wgsl/style/globe-optics.wgsl` 的 LUT 分支未绑定任何大气 LUT 纹理，直接按屏幕坐标生成颜色。切换 `lutTexture` 或 `lutSlice` 不可能改变采样源，因此画面不具备参考项目的物理 LUT 可视化含义。

## 4. 定位过程与根因

排查从用户反馈“效果完全不一样”开始，先核对参考仓库的大气路径。参考项目的 `packages/atmosphere` 明确使用 transmittance、scattering、single mie、higher order 等预计算纹理驱动天空和空气透视。

当前 GIS-Forge 已经在 `GlobePhysicalAtmosphere` 内生成同名六张物理 LUT，但该资源没有随 `GlobeEffectsFrameContext` 发布给后续 EP5；`globe-optics` 的 group(3) 只绑定调色用 3D LUT。于是调试视图只能返回占位 UV 渐变。根因是生产大气 LUT 与调试可视化之间缺少公开的借用视图契约和 bind group 接线，shader 分支用假输出掩盖了未接线状态。

## 5. 修复过程

本次修复按实际 GPU 数据流接通，不保留占位输出：

- 在 L0 类型中新增 `GlobeAtmosphereLUTDebugName` 和 `GlobeAtmosphereLUTDebugViews`，让帧上下文能发布只读借用的物理大气 LUT sampler 与纹理视图。
- `GlobePhysicalAtmosphere` 将生成完成的六张 LUT 以只读 debug views 暴露给帧渲染器，不转移资源所有权。
- `GlobeFrameRenderer` 在重建附件时把 `atmosphere.debugLuts` 写入 `GlobeEffectsAttachments`，禁用或未就绪时为 `null`。
- `globe-optics` pass 扩展 group(3) 布局，绑定调色 LUT 以及三张 2D 大气 LUT、三张 3D 大气 LUT；当大气未就绪时使用 L1 管理的黑色 2D/3D fallback，避免采样旧资源。
- `globe-optics.wgsl` 根据 uniform 中的 LUT 索引和切片选择真实纹理采样，删除 UV 伪彩分支。
- 浏览器 fixture 增加 `transmittance` 与 `scattering` 两种 LUT 输出对比，并与深度调试输出对比，确保不是同一占位画面。

## 6. 修复验证与回归

已执行并通过：

- `npx tsc --noEmit`
- `npm test -- tests/gpu/globe-frame-state.test.ts tests/scene/globe-effects-state.test.ts tests/runtime/globe-atmosphere.test.ts`：3 个文件、25 个测试通过。
- `$env:TEST_BASE_URL='http://127.0.0.1:3010'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`

真实 WebGPU 回归结果：

- 综合脚本输出 `PASS: native physical atmosphere scenes and disposal`，`gpuErrors` 与 CDP errors 均为空。
- `physicalOptics()` 返回 `lutDebugDifference: 1.69921875`，证明 `transmittance` 与 `scattering` 调试输出不同；`debugDifference: 0.6444168090820312` 和 `lutDepthDifference` 断言证明 LUT 输出不是深度调试或原光学输出复用。
- 固定场景截图重新生成到 `artifacts/s2-atmosphere.local/`，已查看 `space.png` 与 `sunset.png`，确认主画面仍有地球、大气、云层和日落光学输出。

尚未执行的全量门禁：完整 `npm test`、`npm run build`、`npm run check:deps` 和 `npm run check:bundle` 将在本小步提交前继续执行。

## 7. 结论与后续状态

本 Bug 已解决：大气 LUT 调试视图不再显示假 UV 渐变，而是从生产物理大气资源采样真实 LUT。该修复只覆盖 LUT 调试源链路，不代表参考项目的完整视觉效果已经全部对齐。仍需继续实现和验收完整阴影调试源、完整多尺度光学滤镜、云透射/距离历史、完整体积阴影和最终 S6 视觉/性能矩阵。
