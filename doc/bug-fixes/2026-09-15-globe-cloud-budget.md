# Globe 体积云初版超预算

## 复现步骤

1. 启动 `npm run dev -- --host 127.0.0.1 --port 3011`，在支持 WebGPU 的 Chrome 中打开 `tests/browser/globe-physical-atmosphere.html`。
2. 使用默认多云配置，在 1280x720、pixelRatio=1 下运行 `window.physicalScene('day')`。
3. 读取 `globe.getEffectsStats().passes` 中 `globe-postprocess:globe-clouds` 的 GPU timing。

## 根因

首版云积分每个主步执行五阶 FBM，并为每个有效样本执行八步光源积分。中质量 96 个主步在整屏上重复了过多噪声评估，真实集成 GPU 时间约 35--40 ms，超过项目 12 ms 的 GPU 帧预算。

## 修复过程

- 将云质量档位的主步从 48/96/192 调整为 24/48/96，光源步从 4/8/16 调整为 2/4/8。
- 将程序 FBM 限制为三阶，保留覆盖率、垂直剖面、风位移、Beer--Lambert 消光、太阳方向散射、地球/场景深度裁剪和薄雾路径。
- 质量只改变采样预算，不改变物理密度模型或关闭光照分支。

## 验证结果

命令：

- `npx tsc --noEmit`
- `npm test`
- `$env:TEST_BASE_URL='http://127.0.0.1:3011'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`

真实 WebGPU Chrome 结果：云 pass 低/中/高质量中位 GPU 时间约为 2.32/4.35/10.85 ms；零覆盖与物理 HDR 的最大差异为 0；关闭云层后 effect draw call 为 1；GPU/console 错误为空，销毁后显存为 0。完整原始结果保存在 `artifacts/s2-atmosphere.local/scene-results.json`。

## 当前限制

本修复只解决云积分通道的预算问题。完整云透射/距离历史、云 Beer shadow map 和完整体积阴影仍属于 S3 后续任务。
