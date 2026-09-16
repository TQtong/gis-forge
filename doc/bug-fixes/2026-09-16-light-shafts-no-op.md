# 光束开关只改变采样预算而未改变云散射

[返回规范](./README.md) · [云与阴影设计](../3d-effects/04-clouds-and-shadows.md) · [S3 验证](../3d-effects/validation/s3-clouds.md)

## 1. 问题概述

发现日期：2026-09-16。状态：已修复并验证。影响 Globe3D 云 EP5 的 `clouds.lightShafts` 控件。预期关闭/开启光束会改变朝向太阳的体积散射；原实现只把光源步数从 1 改为质量档位值，HDR 结果不包含光束项。

## 2. 复现环境与前置条件

Windows、Chromium 原生 WebGPU、Vite `http://127.0.0.1:3011`，运行 `tests/browser/globe-physical-atmosphere.html`。固定北京 `[116.3974,39.9093]`、相机海拔 8000 m、pitch -10°、DPR 1，关闭 TAA、Bloom、镜头效果和色调映射，云覆盖率 0.4。

## 3. 复现步骤与证据

1. 开启云、设 `lightShafts=false`，等待两帧并读取 `rgba16float` HDR。
2. 仅设 `lightShafts=true`，等待一帧并读取同一目标。
3. 修复前两次输出只有采样预算变化，未产生可归因于光束的散射差异。

## 4. 定位过程与根因

云 ABI 的 `sunDirection.w` 原先只表示云影开关，而 `options.z` 同时承担光源采样数。CPU 更新把光束开关错误地映射为采样数选择；WGSL 没有任何光束分支，因此控件没有实际视觉路径。

## 5. 修复过程

`globe-cloud-pass.ts` 现在把 `sunDirection.w` 的 bit 0 用作云影、bit 1 用作光束；光源采样数始终遵循 low/medium/high 预算。`globe-clouds.wgsl` 增加窄前向相位光束项：只有 bit 1 开启时，按观察方向与太阳方向的八次幂前向 lobe 和 Beer 光程增加散射，普通云颜色保持原路径。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- `node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`：通过；云用例 `shaftDifference=0.0078125`，零覆盖恒等 `zeroMax=0`，low/medium/high GPU timing 均可用且质量单调约束通过，GPU 错误为空。
- 该命令同时通过原有大气、光学、雾、TAA、设备恢复和销毁检查。

## 7. 结论与后续状态

光束开关已连接到真实 WGSL 散射并由原生 HDR 差异验证。它仍是屏幕空间云积分中的近似前向光束，不宣称独立半分辨率光束历史或完整体积阴影缓存已完成。
