# S4 光学通道验证

> 验证日期：2026-09-17
>
> 当前范围：线性 HDR 光学 EP5、Hald 调色 LUT 和真实物理大气 LUT 调试；完整多尺度光学、真实阴影调试源和云透射/距离历史仍待后续。

## 环境与命令

- Chrome headless native WebGPU，`--enable-unsafe-webgpu`。
- 输出 1280x720，device pixel ratio 1，`http://127.0.0.1:3010`。
- `$env:TEST_BASE_URL='http://127.0.0.1:3010'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`

## 结果

- `globe-postprocess:globe-optics` 经 ShaderAssembler 组合并真实执行一个全屏 draw；大气、云、光学三条 pass 均 ready，GPU/console 错误为空。
- 关闭云和光学后读取物理 HDR，再设置 `exposureEV=1`，逐通道半精度读回最大线性误差为 `0`。
- ACES 分支的实际输出最大值约 `0.646`，与曝光输入最大差异约 `0.144`；threshold filter 的像素最大差异约 `0.176`，证明不是恒等占位 pass。
- Hald CLUT 替换后的颜色通道差异为 `2`，证明运行时 3D LUT 不是 identity 占位。
- `debug.view='atmosphere-lut'` 现在采样生产物理大气 LUT。`transmittance` 与 `scattering` 调试输出最大差异为 `1.69921875`，并与深度调试输出不同，证明不是旧 UV 伪彩或中间缓冲复用。
- Bloom 强度/阈值/半径、镜头 ghosts/halo/glare、曝光、ACES/none、dithering、threshold/Gaussian/Kawase/mipmap/surface 模式均通过同一 24-f32 uniform ABI 进入 WGSL；关闭分组会移除 optics pass。
- 光学 pass 不写或读取场景深度，保留 Reversed-Z 几何附件；销毁和设备恢复由既有 EP5 scope 释放。

## 尚未覆盖

真实级联阴影调试源、完整多尺度 Bloom/镜头算法和固定示例几何的最终 S6 视觉矩阵仍待后续；镜头效果在无可见太阳时只执行安全的零能量分支。
