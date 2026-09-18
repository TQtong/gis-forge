# HDR 光学鬼影与光环错误

## 1. 问题概述

- 发现日期：2026-09-18
- 当前状态：亮部阈值、多尺度 bloom、镜头鬼影、色差光环和太阳轴向眩光已改为从亮部信号生成；独立低分辨率 threshold/blur 资源仍可继续拆分为正式 RenderGraph pass。
- 影响模块：`src/packages/gpu/src/wgsl/style/globe-optics.wgsl`。
- 用户可见影响：场景中的建筑和地表亮面会被当作镜头鬼影复制，光环半径固定在整幅画面而不跟随太阳，Bloom 只有单尺度九点采样，结果出现不符合参考项目的重复圆斑和大片雾状光晕。
- 预期行为：只有超过阈值的 HDR 亮部参与 bloom/镜头特征；多尺度采样形成宽窄不同的能量层，鬼影沿光轴衰减，光环保留圆环和 RGB 色差，眩光沿太阳轴向扩散。

## 2. 复现步骤与根因

1. 打开 `http://localhost:3010/`，进入 Globe 3D 的“建筑阴影”或“日落”预设。
2. 保持 Bloom、镜头光晕和曝光开启，观察太阳进入视口后的高亮区域。
3. 原实现 `opticsBloom()` 只对原始 HDR 做九点单尺度取样；镜头部分把原始 `opticsColor` 的任意像素直接作为 ghost source，未执行亮部阈值。
4. `halo` 使用固定 `distance - 0.18`，没有根据太阳位置构造光轴，也没有色差采样，导致太阳移动后光环仍停留在固定画面半径。

## 3. 修复过程

1. 增加 soft-knee HDR 亮部提取，阈值以下的像素不再进入 bloom、ghost、halo 和 glare。
2. Bloom 使用 1、2、4、8 像素尺度的加权邻域，并对每一层独立阈值，近似参考实现的 threshold → Gaussian/mipmap blur 能量分层。
3. 鬼影使用参考项目的九个光轴 offset 和不同颜色权重；每个 ghost 采样都经过亮部阈值、边缘衰减和屏幕边界裁剪。
4. 光环改为以太阳屏幕坐标为轴心的色差环；眩光沿太阳到屏幕中心的方向采样亮部，避免把建筑轮廓复制为光晕。

## 4. 验证

- `npx tsc --noEmit`：通过。
- `npm test -- tests/effects/globe-cloud-pass.test.ts tests/components/effects-presets.test.ts tests/preset-3d/globe-demo.test.ts`：通过，云和预设回归保持 11 项通过。
- `npm run build`：通过，Vite 生产构建完成。
- 真实 WebGPU 浏览器：在 `http://localhost:3010/` 选择“日落”，关闭“体积云”以隔离后处理，确认橙色天空和太阳保持连续渐变，不再出现白色十字或贯穿画面的白色竖条；浏览器控制台无 GPU/Shader 错误。随后重新开启体积云，确认后处理仍能正常合成。

## 5. 结论

修复解决了镜头特征直接复制整张场景和固定半径光环两个根因。完整独立的低分辨率 threshold/blur 纹理资源仍属于后续 RenderGraph 优化项，不能据此宣称参考项目的全部后处理实现已经完成。
