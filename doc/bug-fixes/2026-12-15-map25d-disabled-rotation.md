# 2.5D 关闭交互后中键仍能旋转

## 问题概述

2026-12-15。用户项目分析第 3.2 节指出，在 Map25D 中关闭交互后中键拖拽仍会改变方向。禁用交互时预期地图不响应鼠标，应仍可通过相机 API 调整视角。

## 复现环境与前置条件

基线 `5b74ac1`，Windows 11、Node 22.23.2、Vitest。使用模拟 DOM 和 GPU 初始化的 1200 × 800 CSS 像素窗口，DPR 1，不加底图或地形，测试独立于网络及浏览器。中心 [116.3974°, 39.9093°]，zoom 10，pitch 30°，bearing 0°。

## 复现步骤与证据

1. 构造 `Map25D({ container, interactive: false, center: [116.3974, 39.9093], zoom: 10, pitch: 30 })`，等待 `ready()`。
2. 在画布 (600,400) 按下中键，拖至 (620,410) 并释放。
3. 检查中键默认行为是否被阻止，读取 pitch 和 bearing。使用 `dragRotate: false` 单独禁用旋转重复操作，再使用默认交互作对照。

修复前两种禁用场景都将 bearing 从 0° 改为 10°。回归用例在这两项报出 `expected 10 to be +0`，默认交互对照通过。

## 定位过程与根因

父类的交互安装函数会检查 `interactive`，2.5D 专用的 `_install25DInteractions` 经独立的 `ready().then` 无条件安装。中键会启动窗口级移动与释放监听，直接调用 `jumpTo`。通过默认交互对照确认问题出在安装时机及开关判断。

## 修复过程

在 [Map25D 构造器](../../src/packages/preset-25d/src/map-25d.ts) 中同时检查总开关和旋转开关，仅在允许时通过一次性 `load` 订阅安装。这样也避免了初始化失败时派生出无人处理的拒绝 Promise。提前销毁使用父类的事件清理，拖动时销毁仍解除画布及窗口监听。

## 修复验证与回归

`npm test -- tests/preset-25d/interaction.test.ts` 通过 3 项，禁用场景保持 bearing 0°、pitch 30°，浏览器默认行为未被阻止，仍能通过 API 旋转。默认交互下读回 bearing 10°、pitch 33°，拖动中移除地图后不再捕获中键。`npx tsc --noEmit` 和 `git diff --check` 通过。

## 结论与后续状态

已修正监听器开关，并通过模拟事件回归。真实浏览器中键操作及 WebGPU 画面未验证，本组 Node 用例不执行 GPU 帧回调。
