# 扩展连续失败后的执行隔离

## 1. 问题概述

发现日期：2026-09-14；状态：已修复并验证。S1 接入生产 EP5 前检查公开的 ExtensionLifecycle，发现连续五次失败后仍会执行用户回调，违背扩展错误隔离契约。同步与异步入口均受影响。

## 2. 复现环境与前置条件

修复前提交 `89989f0`，Windows / Node.js，使用 `src/packages/extensions/src/index.ts` 的公开工厂。该问题是纯 JavaScript 控制流问题，不依赖浏览器或 GPU。

## 3. 复现步骤与证据

1. 创建 registry 和 lifecycle，注册 id 为 test 的后处理工厂。
2. 对 `postProcess:test` 连续调用五次 safeExecute，每次回调抛出错误。
3. 第六次提供会增加计数器的回调及 fallback。
4. 预期返回 fallback 且计数器不增加；修复前入口直接调用 fn，没有检查 disabled 集合。safeExecuteAsync 同样如此。

## 4. 定位过程与根因

公开 barrel 自行实现生命周期，未使用同目录 lifecycle.ts 的实现。失败分支写入 disabled，但两个执行入口均未读取该集合。另有裸 id 与 type:id 的清理不一致，以及异步回调完成时没有确认所属执行代次的问题；销毁或重新启用后，旧失败可能污染新实例。

## 5. 修复过程

先建立公开入口的行为回归，再统一同步与异步执行的隔离状态。执行状态以独立记录标识代次，销毁和重新启用淘汰旧记录；失效的异步结果不能重写新状态。保留返回值、fallback 和手动重新启用的既有签名。

## 6. 修复验证与回归

`npm test -- tests/extensions/execution-isolation.test.ts`：9 项通过，覆盖同步/异步五次禁用、成功重置连续计数、键隔离、监听器异常与重入、重新启用、裸 id 清理，以及 destroy/destroyAll/reenable 后的异步完成。第六次调用返回 fallback，回调和错误报告均只发生五次；过期结果不改变新计数或发出旧错误。

`npx tsc --noEmit` 与 `npm run check:deps` 通过（315 个 TS 文件，无依赖违规）；`npm test` 通过（45 个文件、484 项）；`npm run build` 通过，保留既有大 chunk 提示。测试使用公开入口，未用未导出的另一份 lifecycle.ts 代替。本次控制流修复不需 GPU，EP5 生产接线仍须单独执行真实渲染验收。

## 7. 结论与后续状态

公开入口的错误禁用及代次污染已修复并通过回归；新增只读 isDisabled 查询供生产链路跳过被禁用扩展。S1 仍需完整帧上下文、生产后处理链路和原生 GPU 验证。
