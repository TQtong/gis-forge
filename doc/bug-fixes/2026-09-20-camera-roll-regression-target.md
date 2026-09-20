# 180° roll 回归夹具读取错误

## 1. 问题概述

- 发现日期：2026-09-20
- 状态：已修复并通过真实 WebGPU 回归
- 影响模块：`tests/browser/globe-camera-roll.html`、Globe3D 相机回归验证
- 用户可见影响：相机实际 roll 已按 Cesium 的方向/up/right 语义翻转，但回归脚本报告旋转像素错误，阻断了对交互修复的验收。
- 预期行为：在禁用环境与后处理的确定性场景中，180° roll 应保持 ECEF 相机位置不变，并使 HDR 画面发生垂直 180° 旋转。
- 实际行为：夹具只关闭了旧的 `atmosphere`/`skybox` 选项，默认云层、TAA、光学后处理仍可启用；脚本固定读取 `targets.hdr`，而后处理链存在时最终颜色可能位于 `targets.hdrB`。因此比较的是中间目标，不是屏幕最终颜色。

## 2. 复现环境与前置条件

- 仓库：`D:\my\code\gis-forge`
- 入口：`http://127.0.0.1:3011/tests/browser/globe-camera-roll.html`
- 浏览器：Chromium WebGPU，通过 CDP 原生输入/读回
- 视口：768 x 512 CSS/物理像素，pixel ratio 1
- 相机：中心 `[12, 38]`，高度 20,000,000 m，bearing 28°，pitch -77°，roll 0° → 180°
- 代码基准：修复前工作树；对应相机实现对照 `D:\my\explore\cesium\packages\engine\Source\Scene\Camera.js` 与 `ScreenSpaceCameraController.js`

## 3. 复现步骤与证据

1. 启动开发服务器 `npm run dev`，使 3011 可访问。
2. 执行 `node tests/browser/verify-globe-camera-roll.cjs`。
3. 修复前脚本失败：

   ```text
   {"changed":378658,"signal":23779.864978313446,
   "rotatedError":9715.065891802311,"ratio":0.408541675937276}
   ```

4. 使用临时调试夹具关闭效果后，读取同一 `hdr` 目标得到：

   ```text
   ratio: 7.186686621469654e-8
   changed: 140205
   targets: ["albedo","normal","velocity","depth","hdr"]
   ```

   这证明画面和矩阵翻转正确，失败来自附件选择而非相机姿态。

## 4. 定位过程与根因

- `Camera3D.setHeadingPitchRoll` 保持 ECEF eye 不变，先按 nadir 构造方向，再按 bearing、pitch、roll 旋转并重新正交化 up/right；这与 Cesium `Camera.setView` 的 HPR 旋转语义一致。
- 实际读出的姿态在 roll 180° 后为：direction 差约 `2e-16`，up 与 right 分别精确取反，eye 未移动；截图显示地球可见区域发生正确的上下翻转。
- `GlobeFrameRenderer.buildGraph` 根据物理大气和后处理数量在 `hdr`/`hdrB` 间 ping-pong。`GlobeFrameTargets.hdr` 的契约是线性 HDR 场景目标，不保证是最终显示目标。
- 原夹具默认 `effects.enabled=true`，只传 `atmosphere:false`、`skybox:false`，没有关闭云层、TAA、bloom、lens flare、tone mapping 等后处理；因此固定读 `hdr` 违反了渲染目标契约。

## 5. 修复过程

- 在回归夹具构造 Globe3D 时显式传入 `effects:{enabled:false}`，让场景在首帧即不创建后处理 ping-pong 目标。
- 保留真实 `hdr` 读回、ECEF eye 不变、roll 查询及 GPU 错误断言；没有放宽像素误差阈值，也没有改动生产矩阵。
- 该场景仍使用真实 WebGPU `GPUTexture` 读回，避免用 DOM 截图替代渲染验证。

## 6. 修复验证与回归

- `node tests/browser/verify-globe-camera-roll.cjs`：通过；验证 180° roll、HDR 像素旋转、eye 不变、roll 查询、资源释放和零 GPU 错误。
- `npx tsc --noEmit`：通过。
- `npm run build`：通过。
- 与 Cesium 交互对照的连续 wheel/middle/left-drag 回归：通过，未观察到 roll 漂移；相机方向基向量和 ECEF 姿态保持有限误差。

## 7. 结论与后续状态

该问题已解决。生产相机矩阵未因测试误报而修改；回归夹具现在明确建立无效果确定性场景，并按其附件契约读取 HDR。后续新增带后处理的像素测试必须读取实际最终 ping-pong 目标，或显式关闭效果后再读取 `hdr`。
