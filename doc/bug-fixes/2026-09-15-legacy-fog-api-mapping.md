# 旧版雾效入口与实际渲染状态不一致

## 1. 问题概述

- 发现日期：2026-09-15
- 当前状态：已修复并验证
- 影响模块：`preset-3d/Globe3D` 构造选项和兼容 setter
- 预期行为：已接入的有限距离雾效应可通过 `fog: true` 和 `setFogEnabled(true)` 使用，并与 `effects.fog.enabled` 保持同一状态。
- 实际行为：雾效已经存在于物理大气的有限场景分支，但旧入口仍无条件抛出 `FEATURE_NOT_IMPLEMENTED`，导致面板和新 effects API 与旧 API 行为分裂。

## 2. 复现环境与前置条件

- 修复前基线：提交 `d04411a` 之后的工作树，雾效生产通道已由 `b6b748d` 接入。
- 启动：`npm run dev -- --host 127.0.0.1 --port 3011`
- 浏览器：支持 WebGPU 的 Chromium，通过 `tests/browser/globe-physical-atmosphere.html` 验证。
- 场景：Globe3D，固定北京中心 `[116.3974, 39.9093]`，示例建筑开启，物理尺寸由测试页面确定。

## 3. 复现步骤与证据

1. 创建 `new Globe3D({ container, fog: true })`。
2. 等待 `ready()`。
3. 调用 `globe.setFogEnabled(true)`。

修复前两步中的构造会直接抛出 `FEATURE_NOT_IMPLEMENTED`，第三步也会抛出同类错误；预期是提交新的雾效目标并在下一帧改变有限场景的 HDR 像素。

## 4. 定位过程与根因

`assertSupportedGlobeOptions()` 和 `setFogEnabled()` 仍沿用雾效尚未接入时的拒绝分支。与此同时，`GlobeEffectsState` 已包含 `fog.enabled/density`，`GlobePhysicalAtmosphereRenderer` 已将密度上传到 uniform，WGSL 已在有限几何分支按反向深度重建距离并计算指数雾。因此错误只存在于兼容入口，未出现在 GPU 算法本身。

## 5. 修复过程

- 删除构造选项 `fog: true` 的过时拒绝。
- 用 `options.fog` 初始化 L4 的 effects 目标；显式 `effects` 仍按原有优先级覆盖旧开关。
- 将 `setFogEnabled()` 映射到原子 effects 更新、场景历史失效和物理大气重新配置，避免只修改 CPU 状态而不触发渲染。
- 更新能力契约测试，保留其他真正未实现能力的显式错误。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- `npm test -- tests/camera/globe-capabilities.test.ts`：通过；`fog: true` 不再被错误拒绝，未实现的地形、对象阴影等仍抛结构化错误。
- `node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`：通过；有限场景雾效开启前后 HDR 差异为 `0.5657958984375`，关闭后恢复差异为 `0`，`gpuErrors=[]`，资源回收后 `afterBytes=0`。
- `git diff --check`：通过（仅保留仓库既有 CRLF 警告）。

## 7. 结论与后续状态

旧版雾效入口已与实际有限场景渲染路径统一，构造、setter 和 effects 面板共享同一目标状态。对象级 CSM、完整地形和光束仍属于三维效果设计中的后续能力，不由本修复宣称完成。
