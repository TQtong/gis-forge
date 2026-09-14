# ShaderAssembler 同名模块丢失根节点类型

## 1. 问题概述

发现日期：2026-09-14；状态：已修复并验证。ShaderAssembler 支持按 `(type, id)` 注册和查询模块，但展开依赖时把根节点重新按裸 id 查找。当 projection 和 geometry 同名时，几何插槽错误地得到投影代码，产生重复函数并缺少 `processVertex`。

## 2. 复现环境与前置条件

修复前基础提交 `c98d792`；当前正在迁移天空模块。Windows、Edge 153.0.4234.32、原生 WebGPU，Vite 3010 / CDP 9223。同一 assembler 注册 projection `globe-sky` 与 geometry `globe-sky`，通过包含两类插槽的渲染模板组装。

## 3. 复现步骤与证据

1. 注册两个不同类型、相同 id 的有效模块。
2. 以该 id 分别选择 projection 和 geometry 并组装。
3. `createSkyPipeline` 使用组装结果创建真实 ShaderModule。

实际 GPU 错误：`redeclaration of 'projectPosition'`，并报告 `reconstructSkyRay` 重复；后续管线无效，像素读回为 0。预期两个模块分别出现在对应插槽。类型检查在此前通过，不能检测动态 WGSL 重复定义。

## 4. 定位过程与根因

`assembleInner` 已按类型查到正确的 proj/geom/style；`expandModuleWithDependencies` 随后只将 `root.id` 传给拓扑排序和 `findModuleByIdAny`，丢失该已确认的根节点对象。任意类型查找总先命中 projection，故 geometry 再次展开成 projection。

## 5. 修复过程

已让根节点 id 始终解析到传入的 `root` 对象，其余依赖仍遵守现有依赖 id 查找；拓扑排序、循环检测和依赖顺序保持不变。增加同名根模块及依赖的独立回归测试。

## 6. 修复验证与回归

`npx vitest run tests/gpu/shader-module-roots.test.ts tests/gpu/shader-render-templates.test.ts`：2 个文件、6 项测试通过。同名的 projection/geometry/style 各自只出现一次；正确几何依赖先于根节点；缺失依赖与循环均继续报错。

在本次天空迁移工作区同时执行真实 WebGPU 探针：14 个天空/大气像素场景通过，每场景完整检查 16 个 RGBA 像素与 16 个深度值，GPU 错误为空，销毁后计量归零。此前重复函数的错误消失。天空迁移及其固定场景回归将作为独立改动提交，不计入此根节点修复的代码范围。

## 7. 结论与后续状态

已修复并通过独立回归。修复仅针对已按类型选定的根模块；依赖字段的现有裸 id 契约不在本项改为另一套 API。
