# 天空与基础大气绕过 ShaderAssembler

## 1. 问题概述

发现日期：2026-09-14。状态：已修复并验证。影响 `preset-3d` 的实际天空背景与大气壳绘制。修复前主表面已接入模块服务，但这两条生产路径仍直接编译 L6 内联 WGSL，无法使用同一设备代次的模块替换和 Hook。

预期：投影、几何、样式由 L2 ShaderAssembler 组合，L6 只创建绑定与管线；保持有限反向深度和现有画面。此次迁移不等同于 S2 物理大气实现。

## 2. 复现环境与前置条件

修复前提交 `c98d792`。Windows，Edge 153.0.4234.32、Intel gen-12lp、原生 WebGPU、fallback=false。开发入口 `npm run dev -- --port 3010`；真实浏览器测试通过 CDP 9223 运行。固定场景使用现有 `tests/browser/globe-depth.html` 和本地 NaturalEarthII 数据，1280×720、DPR 1、UTC 2026-06-21T04:00:00Z、暂停时钟，具体相机由现有七场景脚本给定。极区显隐额外使用纬度 ±89.99°、高度 2,000,000 米、俯视相机。

## 3. 复现步骤与证据

1. 搜索 `SKY_DOME_WGSL`、`ATMOSPHERE_WGSL` 的定义及调用。
2. 检查 `createSkyPipeline`、`createAtmoPipeline`：各自把整段字符串直接传给 `device.createShaderModule`，没有调用 `refs.shaderAssembler.assemble`。
3. 检查 `createGlobeGPUResources`：仅注册主表面模块。天空和大气的输出不受该服务的样式模块和 Hook 控制。

以上为修复前实际源代码证据；尚未将缺失的 Hook 效果描述为已有 GPU 测试结果。

## 4. 定位过程与根因

`globe-shaders.ts` 仍拥有天空和大气的完整入口、Uniform、投影与颜色逻辑；`globe-gpu.ts` 直接编译，因而绕开 L2 的模块及 Hook 注册和失效机制。天空还使用独立创建入口，没有收到实例的 ShaderAssembler。

## 5. 修复过程

已新增 L2 `registerGlobeEnvironmentShaders`、`GLOBE_SKY_VARIANT` 和 `GLOBE_ATMOSPHERE_VARIANT`，通过 GPU 包公开入口在 `createGlobeGPUResources` 注册。实际天空、基础大气各自使用自定义模板及投影/几何/样式模块；大气复用主表面的 `globe-rtc` 投影。天空创建入口现在接收当前实例 refs，两个管线均按当前注册状态组装 vertex/fragment 模块。

保留天空顶点射线插值、96 字节天空 Uniform、大气 32 字节 RTC 顶点和原有混合方式。大气只读取相机 Uniform 的 64 字节 VP 前缀。两个背景通道继续 `depthCompare: always`、不写深度；几何仍由有限 Reversed-Z VP 裁剪。七个渲染 Hook 使用与主表面相同的可见变量与插入顺序。

首次真实 GPU 测试失败，原因是 Assembler 将同名不同类型根节点重新按裸 id 查找，导致投影代码注入两次。该根因已在独立提交 `d9cffe7` 修复，保留 [单独记录](./2026-09-14-shader-module-root-resolution.md) 与依赖/循环回归；随后重新运行全部像素检查。

删除 L6 中旧天空、大气 WGSL，保留公开 `LOG_DEPTH_WGSL` 恒等兼容入口和未启用的地形原型。此改动无新增每帧 Pass、GPU 分配或采样次数；模块组装在初始化或显式重建管线时执行，不自动改变已创建的 GPU 管线。异步编译生命周期仍属于 S1 下一项工作。

## 6. 修复验证与回归

实际执行并通过：

| 检查 | 结果 |
| --- | --- |
| `node --experimental-websocket tests/browser/verify-globe-environment-shaders.cjs` | 14 组原生像素检查，每组完整核对 16 个 RGBA 像素及 16 个 Float32 深度值 |
| `node --experimental-websocket tests/browser/verify-globe-shader-assembly.cjs` | 主表面八组模块/Hook、管线缓存和持久化预热回归通过 |
| `node --experimental-websocket tests/browser/verify-globe-depth.cjs` | 七个固定相机、实际深度、拾取、阴影与 Resize 等既有专项通过 |
| `node --experimental-websocket tests/browser/verify-globe-managed-resources.cjs` | 常驻资源、五个尺寸、三个部分初始化失败及幂等销毁通过 |
| `node --experimental-websocket tests/browser/verify-globe-cache-resources.cjs` | 四类失败、同 key 替换、301 网格淘汰及真实实例取消通过 |
| `node --experimental-websocket tests/browser/verify-globe-polar-visual.cjs` | 两极各启用/禁用四张图；等待源与相机稳定、64 个实际提交帧 |
| `npm test` | 40 文件 / 446 项测试通过 |
| `npx tsc --noEmit`、`npm run build` | 类型检查与生产构建通过 |
| `npm run check:deps` | 310 个 TS 文件，零依赖边界违规 |
| `npm run check:bundle` | 总 JS gzip 184.80 KiB / 350，CSS 5.38 KiB / 15，通过；JS 较上次 184.13 增加约 0.67 KiB |

天空检查覆盖反向近远端、逆 VP 朝向、250/500 km 高度过渡、样式和 Hook 替换及恢复。大气检查按已知三角形和像素中心独立计算路径密度，验证正常输出、已有前景深度、位置 Hook、裁剪 Hook、样式/颜色 Hook 及恢复。深度清值分别为 0 与 0.75，所有像素均保持原值。GPU 错误为空，探针临时资源释放后恢复原计量，实例销毁后计量归零且 ShaderAssembler 引用清空。

原始数据归档于 [像素证据](../3d-effects/validation/s1-environment-shaders/results.json)、[地球回归](../3d-effects/validation/s1-environment-shaders/globe-depth.json)、[主表面回归](../3d-effects/validation/s1-environment-shaders/surface-shaders.json)、[常驻资源](../3d-effects/validation/s1-environment-shaders/persistent-resources.json)、[缓存资源](../3d-effects/validation/s1-environment-shaders/cache-resources.json)、[极区画面](../3d-effects/validation/s1-environment-shaders/polar-visual.json) 和 [包体报告](../3d-effects/validation/s1-environment-shaders/bundle-report.json)。

11 张 PNG 逐文件读取后进行 SHA256 严格断言，与已提交的七张 S0 地球图和四张 S1 极区图完全一致，见 [截图比较](../3d-effects/validation/s1-environment-shaders/visual-comparison.json)，没有重复保存相同图片。既有大于 500 kB 的单 chunk 构建警告仍存在；独立 preset 包体和完整三档性能属于后续验收，本次没有将其记为通过。

## 7. 结论与后续状态

实际天空和基础大气已接通同一设备代次的模块服务，并通过像素、深度、画面、资源及工程回归。S1 的异步管线与 HDR/MRT 等工作仍需继续；S2 的大气散射与天体功能不在此项宣称完成。未启用的地形原型继续保留，不据此开放真实地形能力。
