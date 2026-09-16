# 预设切换重置用户画质档位

[返回规范](./README.md) · [预设设计](../3d-effects/07-presets-and-assets.md)

## 1. 问题概述

发现日期：2026-09-16。状态：已修复并验证。影响应用右侧三维特效面板的预设切换；用户先选择 low 或 high 后切换任意预设，画质会被悄悄改回 medium。预期是预设重置艺术参数但保留用户请求的 quality；“恢复默认”才显式回到 medium。

## 2. 复现环境与前置条件

Windows、Vite 开发入口 `http://127.0.0.1:3011`，React 应用的 `RightPanel`，Globe3D 已 ready。先在“三维特效”面板把“采样档位”设为 high，再点击“晴空”或“建筑阴影”。

## 3. 复现步骤与证据

1. `setEffects({ quality: 'high' })`，确认 `getEffects().quality === 'high'`。
2. 点击预设；修复前 `applyPreset()` 直接调用 `createDefaultGlobeEffectsOptions()`，目标 quality 变成 `medium`。
3. 预期预设覆盖云/雾等艺术字段但保持 high，实际画质采样预算下降且面板显示 medium。

## 4. 定位过程与根因

`RightPanel.tsx` 的预设处理把完整默认对象写入 L4 状态，默认对象固定为 medium；随后再写预设局部字段。由于质量字段已在第一步被覆盖，局部更新没有恢复它。这是应用协调层的状态合并错误，不是 GPU budget 自动降级。

## 5. 修复过程

新增 `effects-presets.ts`，用 `GlobeEffectsState` 在同一个完整候选上应用预设局部更新，并把调用前的 quality 作为构造初值。`applyPreset()` 现在一次提交完整候选；`reset()` 明确使用 medium。预设仍重置未列出的艺术参数，数组由 L4 按整体替换规则验证。

## 6. 修复验证与回归

- `npm test -- tests/components/effects-presets.test.ts`：2 项通过，覆盖 high 保留、完整默认字段和冻结快照。
- `npx tsc --noEmit`：通过。
- 后续完整测试与生产构建将随本提交执行；未改变 GPU 资源所有权或渲染管线。

## 7. 结论与后续状态

预设切换现在保留 low/medium/high 请求档位，恢复默认仍回到 medium。自动预算在运行时降低的是 effectiveQuality，不会改写此用户目标；该限制与本 Bug 分开记录在性能验收文档。
