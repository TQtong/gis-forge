# Runtime 公共入口无法解析 Core

## 1. 问题概述

2026-09-14，S1 引用 runtime 公共入口时发现开发服务器无法解析 `@gis-forge/core`。状态：已修复并验证。使用公开 runtime 服务的三维页面因此无法加载。

## 2. 复现环境与前置条件

基础提交 `13c3046`，Windows、Node.js、Vite 8.1.5。当前工作区通过 runtime 公共入口接入受管渲染资源作用域，启动 `npm run dev -- --host 127.0.0.1 --port 3011 --strictPort`。

## 3. 复现步骤与证据

1. 从 `src/packages/runtime/src/index.ts` 导入运行时服务。
2. 启动 Vite 并加载引用该入口的页面。
3. 依赖扫描报告 `@gis-forge/core (imported by .../runtime/src/worker-entry.ts)` 无法解析。

## 4. 定位过程与根因

runtime barrel 重导出 worker-entry，后者使用未安装的工作区包名。当前仓库直接使用 src/packages 目录，Vite 仅配置应用的 `@` 别名，未提供该包名映射。类型检查成功不能证明浏览器能解析这些导入。

## 5. 修复过程

将 worker-entry 的运行时及类型导入统一指向真实 L0 公共入口 `../../core/src/index.ts`，与仓库其余原生模块一致，不添加依赖或修改全局别名。

## 6. 修复验证与回归

公开 runtime 已被实际三维入口成功加载，EP5 的七个原生 GPU 用例通过；具体环境与结果见 [生产后处理验收](../3d-effects/validation/s1-globe-postprocess.md)。`npx tsc --noEmit`、`npm test`（45 文件、484 项）、`npm run build` 和依赖边界检查通过，生产构建没有未解析的包。此项没有改变 Worker 算法，仅修复导入位置，未将后处理用例当作 Worker 调度功能验收。

## 7. 结论与后续状态

此项仅修复模块解析；EP5 和完整特效的状态仍依据各自生产验证。
