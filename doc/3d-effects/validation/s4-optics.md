# S4 光学通道验证

> 验证日期：2026-09-15
>
> 当前范围：线性 HDR 光学 EP5；TAA、独立云历史和完整 LUT 调色仍待后续。

## 环境与命令

- Chrome headless native WebGPU，`--enable-unsafe-webgpu`。
- 输出 1280x720，device pixel ratio 1，`http://127.0.0.1:3011`。
- `$env:TEST_BASE_URL='http://127.0.0.1:3011'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`

## 结果

- `globe-postprocess:globe-optics` 经 ShaderAssembler 组合并真实执行一个全屏 draw；大气、云、光学三条 pass 均 ready，GPU/console 错误为空。
- 关闭云和光学后读取物理 HDR，再设置 `exposureEV=1`，逐通道半精度读回最大线性误差为 `0`。
- ACES 分支的实际输出最大值约 `0.646`，与曝光输入最大差异约 `0.144`；threshold filter 的像素最大差异约 `0.176`，证明不是恒等占位 pass。
- Bloom 强度/阈值/半径、镜头 ghosts/halo/glare、曝光、ACES/none、dithering、threshold/Gaussian/Kawase/mipmap/surface 模式均通过同一 24-f32 uniform ABI 进入 WGSL；关闭分组会移除 optics pass。
- 光学 pass 不写或读取场景深度，保留 Reversed-Z 几何附件；销毁和设备恢复由既有 EP5 scope 释放。

## 尚未覆盖

TAA 的独立历史重建、真实 Hald CLUT 纹理采样、调试中间缓冲选择和固定示例几何仍待 S4/S5；镜头效果在无可见太阳时只执行安全的零能量分支。
