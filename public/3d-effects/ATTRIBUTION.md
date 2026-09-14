# 三维特效来源

本清单只列已经随项目交付的算法与文件。月球纹理、星表、云噪声与完整大气 LUT 尚未接入。

| 内容 | 来源 | 许可与改动 |
| --- | --- | --- |
| 太阳/月球轨道系数、岁差和时间计算 | ERFA，固定源码版本 `1a8044cde5b7763295d472a6443387239127c6c8`；详见仓库 `doc/3d-effects/validation/celestial-sources.md` | [ERFA 许可](./licenses/ERFA.txt)；移植为原生 TypeScript，使用本项目 UTC 时钟和 Float64 输出 |
| 太阳盘辐射参数、弦长边缘采样参考 | three-geospatial，固定版本 `b012ad06d858fc035d88aacfd73f092f93c994e4`；`packages/atmosphere/src/webgpu/AtmosphereParameters.ts`、`SunNode.ts`、`runtime.ts` | [MIT 许可](./licenses/three-geospatial-MIT.txt)，Copyright (c) 2024 Shota Matsuda；重写为模块化 WGSL 与原生 WebGPU，使用观察者角半径、对称像素覆盖、延迟归一化射线及线性 HDR |

太阳辐照度和辐亮度转换常数来自参考模型。圆盘投影立体角为 `π sin²(角半径)`；不在该源项中应用显示 gamma、大气消光或镜头效果。极端角半径的源辐亮度限制在 `rgba16float` 的有限值域。运行不依赖参考仓库、Three.js 或在线资源。
