# 统一三维太阳解算与天体帧数据

## 1. 问题概述

发现日期：2026-09-15。状态：已修复并验证。

三维主路径和 GlobeRenderer 辅助入口维护两套太阳模型；同一日期得到不同方向，辅助入口还把太阳距离固定成一 AU。设计要求太阳/月球/星空使用同一 UTC 时间和坐标来源。旧 `sun.ts` 对非法 Date 静默使用 J2000，掩盖了错误。

本次范围是公共天体数学和生产太阳照明接入；完整帧上下文、EP5 update、大气 LUT、天体可见渲染仍按 [设计总目录](../3d-effects/README.md) 继续实施。

## 2. 复现环境与前置条件

基线提交 `6a95d82`，Windows、Edge 153.0.4234.32、Intel gen-12lp 原生 WebGPU。启动 Vite 后验证地址为 `http://127.0.0.1:3011`，CDP 为 `http://127.0.0.1:9223`。

日期固定为 `2026-06-21T04:00:00Z`。原生测试使用北京 `[116.3974°,39.9093°]`、高度 20,000,000 m、256×256、DPR 1、暂停时钟、关闭天空和大气，直接读取不透明地球的 G-buffer/HDR。综合深度测试使用原有 1280×720 场景。

## 3. 复现步骤与证据

1. 从基线读取 `globe/src/sun.ts`，运行 `computeSunDirectionECEF(date)`。
2. 运行同基线 `GlobeRenderer.ts` 的 `computeSunPositionECEF(date, out)`，将输出归一化。
3. 比较两个单位方向。夹角为 **0.4550014093°**，已经超过仅由 Float32 输出造成的误差；辅助位置长度为 `149600003693.72852 m`，来自固定的一 AU 常量。
4. 将 `new Date(NaN)` 传给旧主路径助手，仍会返回有限 J2000 方向，未报告输入错误。

原始数值见 [基线证据](../3d-effects/validation/celestial-state/baseline.json)。

## 4. 定位过程与根因

主路径把随时间变化的太阳平近点角与固定近日点黄经相加。辅助入口另行计算太阳平黄经，两者长期演化不一致；两套模块的黄赤交角和时间转换也各自维护。生产相机上传函数又从 Date 重新计算方向，无法给月球、星空和后处理提供统一的数据版本。

## 5. 修复过程

L0 增加完整 EPV00 地日位置周期项、完整 Moon98 月球位置周期项、IAU 2006 岁差/平恒星时，以及 NASA PCK 月面定向。使用实例持有的 Float64 输出，所有天体使用同一 UTC→TT 转换。系数、许可证、时间语义和模型边界见 [来源说明](../3d-effects/validation/celestial-sources.md)。

Globe3D 在构造时创建一份 `GlobeCelestialState`，逐帧更新；相机 Uniform 直接使用其中的太阳单位方向。暂停时复用星历，仍按相机位置更新视差。移除热路径的 Date 转换；旧三个太阳数学入口使用同一 L0 解算，保留原返回类型。非法日期抛出结构化时间错误，避免静默替换日期。

位置、月相、角半径和月面姿态是实际计算结果。新增数据尚未借完整 `GlobeEffectsFrameContext` 提供给 EP5，月球和星表也尚未成为可见渲染通道，不能据此勾选 S2 全部完成。

## 6. 修复验证与回归

数学验收使用 13 对独立 NASA Horizons 几何位置、ERFA 固定参考值、五个独立月面姿态样本，以及坐标正交/右手系、UTC 漂移与闰秒边界、视差、月相、暂停复用、非法输入和 Date 极值。

惯性系样本最大太阳方向误差 `0.028053 arcsec`、月球 `4.616542 arcsec`；最大距离误差分别为 `2509.087 m` 和 `4582.507 m`。这些仅描述实际样本，不代表全时间区间或最终地固方向的精度。逐样本结果见 [精度记录](../3d-effects/validation/celestial-state/accuracy.json)。

原生测试已确认：实际 HDR 太阳照明随 UTC 昼夜变化，符合该帧 G-buffer 与统一太阳方向；暂停后移动相机改变月球视差且不增加星历求值次数；日期跳变清除历史，连续推进不清除历史；错误倍率溢出暂停并报告一次错误；销毁后 GPU 跟踪字节和 RAF 均为零。6000 次完整天体更新的首轮原生平均 CPU 时间约 `0.0618 ms/次`，属于单模块吞吐测量，不替代 S6 三档整帧性能验收。

综合深度验证首轮在初始 `globeReady && frameCount > 10` 等待处超时，进程已失败退出。随后独立页面复核在首个三秒采样已经 ready、303 帧，之后持续推进，未发现运行时错误。EP5 首轮也在页面就绪等待处超时；独立复核先观察到模块持续加载，随后一次复核在三秒采样时已经完成 231 个资源请求并就绪。两项原命令重跑均通过，未放宽超时或断言。现有证据不足以精确归因首次加载缓慢，保留 [深度启动观测](../3d-effects/validation/celestial-state/startup-depth.json) 和 [EP5 启动观测](../3d-effects/validation/celestial-state/startup-postprocess.json)。

| 验证入口 | 实际结果 |
| --- | --- |
| `npm test` | 48 个文件、504 项通过；追加旧输出数组容量检查后，12 项天体专题再次通过 |
| `npx tsc --noEmit`、`npm run build` | 类型检查和最终生产构建通过，1833 个模块 |
| `npm run check:deps` | 325 个 TS 文件，无分层违规 |
| `npm run check:bundle` | JS gzip 237.37 KiB、CSS 5.39 KiB，350/15 KiB 门禁通过；仍有既有大 chunk 提示，2D 尚未单独出包 |
| `node --experimental-websocket tests/browser/verify-globe-clock.cjs` | 8 个原生用例通过，含统一太阳 HDR 照明及月球视差；[结果](../3d-effects/validation/celestial-state/globe-clock.json) |
| `node --experimental-websocket tests/browser/verify-globe-postprocess.cjs` | 7 个生产扩展链用例通过；[结果](../3d-effects/validation/celestial-state/globe-postprocess.json) |
| `node --experimental-websocket tests/browser/verify-globe-depth.cjs` | 深度、阴影、拾取、输入、Resize、读回取消及零资源残留通过；[结果](../3d-effects/validation/celestial-state/globe-depth.json) |

原生命令使用 `$env:TEST_BASE_URL='http://127.0.0.1:3011'`。本次七张 1280×720 截图均已查看；与渲染统计基线相比，low/south 完全相同，其余图单通道最大差异为 1/255，几何与轮廓保持一致。差异数值和 SHA-256 见 [截图比较](../3d-effects/validation/celestial-state/visual-comparison.json)。截图：[太空](../3d-effects/validation/celestial-state/space.png)、[近轨](../3d-effects/validation/celestial-state/orbit.png)、[低空](../3d-effects/validation/celestial-state/low.png)、[倾斜](../3d-effects/validation/celestial-state/tilted.png)、[日期变更线](../3d-effects/validation/celestial-state/dateline.png)、[北极](../3d-effects/validation/celestial-state/north.png)、[南极](../3d-effects/validation/celestial-state/south.png)。

代码/测试/数据源版本见 [源文件清单](../3d-effects/validation/celestial-state/source-manifest.json)，包体测量见 [构建报告](../3d-effects/validation/celestial-state/bundle-report.json)。当前构建比前一版增加约 33.09 KiB gzip，主要来自完整太阳周期项；未降低包体门禁，也未删减系数来压缩体积。

## 7. 结论与后续状态

两套太阳解算已统一，太阳距离随实际轨道变化，生产主路径已消费该数据。独立数学、原生照明和综合深度/扩展链回归均已通过。完整天体渲染和 EP5 帧上下文尚未完成，整体 S1—S6 目标保持进行中。
