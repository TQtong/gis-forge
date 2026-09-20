# 云层天气纹理在球面上重复平铺

## 1. 问题概述

- 标题：全球天气覆盖纹理被错误放大 100 倍
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/gpu/src/wgsl/style/globe-clouds.wgsl`
- 用户可见影响：3011 主页面的地球表面出现规则重复的白色斜纹，云层不再对应全球天气分布。

## 2. 复现步骤与证据

1. 启动 `http://localhost:3011/`，等待三维特效面板 ready。
2. 保持默认“多云”预设，等待地球首帧稳定。
3. 观察地球表面的云层覆盖；修复前可看到许多等间距重复的白色纹理条带。
4. 真实 Chrome/WebGPU 截图为 `.tmp-3011-cesium-final.png`；修复后截图为 `.tmp-3011-cloud-global-weather-ready.png`。

## 3. 根因

`cloudWeatherUV()` 已经把 ECEF 球面位置转换为单个全局 `[0,1]` 覆盖坐标，但 `cloudDensity`、`cloudSampleMedia` 和 `cloudMarchSegment` 又使用 `weatherUv * 100.0` 采样。该倍率适用于局部 turbulence/detail 噪声，不适用于全球天气图，因此把天气图沿球面重复平铺 100 次。Cesium 的云实现将全局云属性与局部三维噪声分开，频率提升只作用于后者。

## 4. 修复

- 三个天气采样点移除 `*100.0`，保留风场偏移和 mip 选择。
- 三维 shape、detail 和二维 turbulence 的高频采样保持不变，避免把细节噪声错误降频。
- 仅修改天气覆盖坐标，不改变大气、光照或相机交互路径。

## 5. 验证

- `npx tsc --noEmit`：通过。
- `npm run build`：通过。
- 3011 真实页面首帧：重复白色斜纹消失，云层呈单一全球覆盖分布。
- 3011 真实鼠标回放：连续中心滚轮、偏心滚轮和中键拖拽完成，最终状态 `P-52.2° B119.7° Alt1252km`，浏览器/GPU 错误为空。
