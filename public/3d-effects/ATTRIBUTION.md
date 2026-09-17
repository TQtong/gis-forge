# 三维特效来源

本清单只列已经随项目交付的算法与文件。物理大气 LUT 由本项目原生 GPU 在线生成，云噪声仍待接入。资产尺寸、字节数、校验值和算法源文件见 [资产清单](./manifest.json)。

| 内容 | 来源 | 许可与改动 |
| --- | --- | --- |
| 大气参数、Bruneton LUT 参数化/预计算、Hillaire 多次散射及查询参考 | three-geospatial，固定版本 `b012ad06d858fc035d88aacfd73f092f93c994e4`，`packages/atmosphere/src/webgpu/`；具体文件见 manifest | 保留 [Bruneton / INRIA BSD 声明](./licenses/atmosphere-BSD.txt) 与 [three-geospatial MIT 声明](./licenses/three-geospatial-MIT.txt)。TSL 公式重写为模块化 WGSL，六表使用原生 compute 生成；单位辐照度的多次散射传输表不重复乘太阳能量；有限空气透视使用解析分段积分以避免 f16 透射率相除下溢。局部椭球高度修正在 Float64 中完成；不引入 Three.js 运行时 |
| 星表 `stars.bin` | Hoffleit, D. and Warren, W. H. Jr. (1991), Bright Star Catalogue, 5th Revised Edition (Preliminary Version)；[CDS/VizieR V/50](https://cdsarc.cds.unistra.fr/viz-bin/cat/V/50) | 从官方 TSV 重建 9096 颗恒星的 J2000 方向、星等和 B−V 颜色；源响应附带 [VizieR 数据使用说明](https://cds.unistra.fr/vizier-org/licences_vizier.html)，数据来源与算法 MIT 许可分开记录。This work has made use of the VizieR catalogue access tool, CDS, Strasbourg, France (DOI: 10.26093/cds/vizier)。压缩源响应和 ReadMe 在仓库 scripts/data；生成步骤及改动见 manifest |
| 星等辐射换算、B−V 颜色样本参考 | three-geospatial，同下固定版本，`apps/data/src/targets/stars.ts`、`packages/atmosphere/src/webgpu/StarsNodeMaterial.ts` | [MIT 许可](./licenses/three-geospatial-MIT.txt)，Copyright (c) 2024 Shota Matsuda；WGSL 原生实例化四边形及子像素滤波，不依赖 Three.js。重新计算南天赤纬，按实际 B−V 键插值，不复制原脚本的角度符号和颜色索引偏差 |
| 月面颜色 `moon-color.webp` | [NASA CGI Moon Kit](https://svs.gsfc.nasa.gov/4720/)；经 three-geospatial 固定版本 `b012ad06d858fc035d88aacfd73f092f93c994e4` 的 `storybook-webgpu/assets/moon/color.webp` 取得 | 署名：NASA's Scientific Visualization Studio；原始资产说明见同版本 `storybook-webgpu/assets/README.md`。遵守 [NASA Images and Media Usage Guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/)，不以参考仓库 MIT 替代素材使用说明。本项目逐字节复制 WebP，不重新编码；GPU 以 sRGB 读取并在线性空间生成 mipmap。NASA Kit 面向可视化用途，素材来源不表示 NASA 对本项目的审核或背书 |
| 云天气、形状、细节和湍流纹理 | three-geospatial 固定版本 `45a1c6c1bb9fd38b3680fd120795ff4c32df68ff`，`packages/clouds/assets/` | [three-geospatial MIT 声明](./licenses/three-geospatial-clouds-MIT.txt)；本项目逐字节复制 `local_weather.png`、`shape.bin`、`shape_detail.bin`、`turbulence.png` 到 `clouds/`，按线性数据上传到原生 WebGPU。尺寸、SHA-256 与格式见 [manifest](./manifest.json)，不依赖参考仓库运行 |
| 月球球面求交、粗糙漫反射和辐射标定参考 | three-geospatial，同上固定版本，`packages/atmosphere/src/webgpu/MoonNode.ts` | [MIT 许可](./licenses/three-geospatial-MIT.txt)，Copyright (c) 2024 Shota Matsuda；移植为模块化 WGSL。使用真实观察者角半径、月球到太阳方向和月面旋转；表面亮度以参考固定角半径 0.0045 标定，不因观察者接近而变暗；未移植可选位移纹理 |
| 太阳/月球轨道系数、岁差和时间计算 | ERFA，固定源码版本 `1a8044cde5b7763295d472a6443387239127c6c8`；详见仓库 `doc/3d-effects/validation/celestial-sources.md` | [ERFA 许可](./licenses/ERFA.txt)；移植为原生 TypeScript，使用本项目 UTC 时钟和 Float64 输出 |
| 太阳盘辐射参数、弦长边缘采样参考 | three-geospatial，固定版本 `b012ad06d858fc035d88aacfd73f092f93c994e4`；`packages/atmosphere/src/webgpu/AtmosphereParameters.ts`、`SunNode.ts`、`runtime.ts` | [MIT 许可](./licenses/three-geospatial-MIT.txt)，Copyright (c) 2024 Shota Matsuda；重写为模块化 WGSL 与原生 WebGPU，使用观察者角半径、对称像素覆盖、延迟归一化射线及线性 HDR |

太阳辐照度和辐亮度转换常数来自参考模型。圆盘投影立体角为 `π sin²(角半径)`；不在该源项中应用显示 gamma、大气消光或镜头效果。极端角半径的源辐亮度限制在 `rgba16float` 的有限值域。运行不依赖参考仓库、Three.js 或在线资源。
