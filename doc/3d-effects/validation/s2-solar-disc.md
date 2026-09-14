# S2 生产太阳盘验收

[返回总目录](../README.md) · [大气与天体设计](../03-atmosphere-and-celestial.md)

日期：2026-09-15。代码基线：`260391e`；本记录随太阳盘实现一同提交。范围是可见太阳源项，不是完整 S2 验收。

## 实际接线

Globe 的 UTC 时钟与观察者位置 → 共享 `GlobeCelestialState` → L2 `writeGlobeSolarUniforms` → 既有 L1 天空 Uniform → ShaderAssembler 的生产天空变体 → 线性 HDR 照明/背景 → 现有显示输出。

太阳盘消费观察者到太阳的方向和实际角半径，与地表太阳照明共用同一时刻的解算。圆盘投影立体角为 `π sin²(角半径)`；归一化辐照度转换为源辐亮度后直接写入 HDR，不再做一次 sRGB 解码。极端输入时辐亮度限制在半精度最大有限值 65504。参考常数与许可见 [来源清单](../../../public/3d-effects/ATTRIBUTION.md)。

新几何模块插值未归一化射线，在片元阶段归一化后测量方向差的弦长；保留旧渐变的原始 varying，避免修改既有艺术背景。屏幕导数在一致控制流中求值，用于对称边缘覆盖。生产天空保留不写深度的背景语义，后绘制的不透明地球自然遮挡太阳。

沿用五条基础异步管线、一个编码器和一次提交。天空 Uniform 的逻辑大小从 96 增为 128 字节，唯一 ABI 由 [02](../02-rendering-pipeline.md) 维护；不增加 GPU 纹理、独立绘制或请求。旧独立渐变 Shader 继续兼容原布局。资源仍由所属 L1 服务和设备代次释放。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| `npm test` | 55 个文件、570 项通过；新增 4 项太阳源测试，覆盖保存旧 ABI、观察者方向、不同半径的辐照度守恒、关闭、非法值原子拒绝和 HDR 边界 |
| `npx tsc --noEmit` | 通过；生产构建也包含类型检查 |
| `npm run check:deps` | 339 个 TS 文件，无依赖边界违规 |
| `npm run build` | 通过，1856 个模块；现有大 chunk 提示仍存在 |
| `npm run check:bundle` | JS gzip 257126 字节 / 358400 预算；CSS gzip 5519 字节 / 15360 预算，均通过；[原始报告](./solar-disc/bundle.json) |
| 太阳原生专项 | 7 个场景通过，包括 HDR 数值与角半径、无深度写入、离轴/滚转、天空关闭/恢复、日期变化、Resize 和地球遮挡 |
| 设备恢复专项 | 9 项通过；资源重建、迟到结果取消、重试及旧/最终所有者资源归零 |
| EP5 后处理专项 | 16 项通过；共享附件、HDR 传递、更新隔离、异步准备、中间纹理、Resize 与释放 |
| 时钟专项 | 9 项通过；复制、UTC 推进、历史失效、地表日照与观察者视差 |

真实环境为 Edge `153.0.4234.32`、Intel `gen-12lp`，`isFallbackAdapter=false`。上述 41 个原生用例未报告未捕获 GPU 错误，所有最终所有者计量均为零。数学测试首次发现手写参考归一化值有误，已按参考物理常数重新独立计算固定期望值；最终完整测试通过，未放宽断言。

太阳专项固定 UTC `2026-06-21T04:00:00Z`、时钟倍率 0、观察者初始经纬度 `[0,0]`、海拔 20000000 米，使用原生生产 Globe；关闭大气、极区、影像和自动预算以隔离源项。初始物理输出 1024 × 720、DPR 1，Resize 后为 896 × 480。读回完整 `rgba16float` HDR；不将 LDR 白色截图当作辐亮度证据。

| 测量 | 实际结果 |
| --- | --- |
| 中心红通道辐亮度 | 29056，与独立期望的相对误差小于 0.2% |
| 盘面积积分 | 1481873.5；按实际投影和角半径的期望 1444669.53，误差约 2.58%，在有限像素覆盖的 4% 容差内 |
| 离轴且滚转的中心 | 读回 `[348.4824,444.0591]`，独立投影 `[348.4847,444.0600]`，误差小于 0.003 像素 |
| Resize 中心 | 读回 `[338.9869,296.0396]`，独立投影 `[338.9898,296.0400]`，误差小于 0.003 像素 |
| 太阳背景深度 / 拾取 | 精确清屏值 0 / null |
| 地球遮挡 | 无太阳高亮残留，中心拾取命中实际不透明地球 |

[太阳数据](./solar-disc/solar.json)、[实际截图](./solar-disc/solar-disc.png)、[恢复结果](./solar-disc/recovery.json)、[EP5 结果](./solar-disc/postprocess.json)、[时钟结果](./solar-disc/clock.json) 和 [源码/资产校验值](./solar-disc/source-manifest.json) 随本记录保存。截图是现有未启用曝光/色调映射的显示输出，太阳高亮会饱和；其真实角半径和辐亮度由 HDR 测量验收。最新帧的逐通道 CPU/GPU 耗时保留在太阳数据中，仅用于确认同一生产图的实际成本；这不是三档性能基准。

## 复现与剩余范围

先运行 `node tests/browser/build-globe-recovery-fixtures.cjs`。开发服务器使用端口 3011；在启用 CDP 9223 和原生 WebGPU 的浏览器环境中，将 `TEST_BASE_URL` 设为 `http://127.0.0.1:3011/artifacts/device-recovery-native.local/site`，使用支持全局 WebSocket 的 Node 运行：

```text
node tests/browser/verify-globe-solar-disc.cjs
node tests/browser/verify-globe-device-recovery.cjs
node tests/browser/verify-globe-postprocess.cjs
node tests/browser/verify-globe-clock.cjs
```

当前太阳源项尚未经过物理大气消光或云段，也未包含 Bloom、镜头和 S4 显示变换；这些仍须接入完整图。月面纹理、月相可见渲染、星表、大气 LUT 和空气透视仍待实现。S2 保持实施中，其复合清单不提前勾选；本专项不替代 S6 的完整截图、50 次切换和三档性能记录。
