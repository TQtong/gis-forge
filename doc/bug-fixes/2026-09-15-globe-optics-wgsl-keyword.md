# 光学 WGSL 保留字导致管线失败

## 复现步骤

1. 启动真实 WebGPU Globe fixture：`$env:TEST_BASE_URL='http://127.0.0.1:3011'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`。
2. 等待 `globe-postprocess:globe-optics` setup。
3. 查看 shader compilation info 和 effects 状态。

## 根因

光学 frame uniform 结构曾使用字段名 `filter`。WGSL 将其视为保留关键字，fragment shader 在解析阶段失败；PostProcessChain 正确隔离了错误，但默认 Globe 无法执行光学链。

## 修复

将 uniform 字段和全部访问改为 `filterParams`，保持 24-f32 ABI 偏移不变，不改变滤镜模式映射或控制语义。

## 验证

修复后执行 `npx tsc --noEmit` 和真实 WebGPU fixture，`globe-optics` 状态为 `ready`，无 GPU/console 错误；光学 pass 以一个全屏 draw 参与 HDR A/B 路由。`physicalOptics` 进一步验证了曝光、ACES 和 threshold filter 的实际像素变化。
