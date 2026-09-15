# S2 物理大气生成与生产接线验收

[返回总目录](../README.md) · [大气与天体](../03-atmosphere-and-celestial.md) · [管线约定](../02-rendering-pipeline.md)

日期：2026-09-15。代码基线：`35d029f`；本记录与物理大气实现一同提交。S2.1 的参数、天体/时间基础及完整 LUT 生成/替换已完成；生产大气已接通，S2.2 的跨高度连续性和完整天体透射联合验收继续，S2 整体保持实施中。

## 实际实现与来源

L0 [物理参数](../../../src/packages/core/src/geo/atmosphere-parameters.ts) 与 [高度修正](../../../src/packages/core/src/geo/atmosphere-origin.ts) 提供 SI 物理模型及 Float64 椭球足点计算。L2 [生成器](../../../src/packages/gpu/src/l2/atmosphere-luts.ts) 通过 ShaderAssembler 的 compute 模板与特性依赖生成 WGSL，PipelineCache 异步编译四个核，L1 分配完整六表。L3 [GlobeAtmosphere](../../../src/packages/runtime/src/globe-atmosphere.ts) 管理候选、取消、失败保持、重试与设备代次；L6 将已发布的 [物理通道](../../../src/packages/gpu/src/l2/globe-physical-atmosphere.ts) 放入实际 Globe 渲染图。

参考 three-geospatial 固定版本 `b012ad06d858fc035d88aacfd73f092f93c994e4` 的 WebGPU 大气公式，重写为原生 TypeScript/WGSL。源文件、修改和许可证见 [manifest](../../../public/3d-effects/manifest.json) 与 [ATTRIBUTION](../../../public/3d-effects/ATTRIBUTION.md)，保留 Bruneton/INRIA 的 BSD 声明和参考仓库 MIT 声明，不引入 Three.js 运行时或下载固定 LUT。

模型、纹理维度和映射归 [03](../03-atmosphere-and-celestial.md) 维护；Uniform、分层、颜色空间、A/B 与生命周期归 [02](../02-rendering-pipeline.md) 维护。当前完整准备包含 280 个有界 GPU 块，全部确认完成后才发布。Multiple 表始终表示单位太阳辐照度的传输，地面反射项也不重复乘太阳光谱；最终辐亮度和辐照度随太阳能量线性变化。

生产通道同时计算太阳直射、天空照明、天空散射与有限几何空气透视，消费已有太阳/月球/星空背景。旧大气壳和旧天空渐变均退出生产调用。几何端点来自本帧 Reversed-Z 深度及 RTE inverseVP，未改动深度约定；有限分段用解析常系数积分避免 f16 透射率比值产生 0/0。

## 数学与原生 LUT

新增单元验证包含物理参数不可变性、非有限/无效数组/不可表示半径拒绝、320 字节 SI 到 GPU 布局与 padding、赤道/两极及 100 组位置的高度修正。Compute 模板测试覆盖依赖去重、同名 style 隔离、替换与 Hook、循环和缺失依赖。所有者测试覆盖完整发布、便宜参数更新、候选取代、失败保留/重试、编译/分配/验证回滚、销毁与预算恢复。

原生适配器：Edge `153.0.4234.32`，Intel `gen-12lp`，非软件回退。实际读取全部六张 2D/3D LUT 的每个 texel，包括全部 32 个半径层；没有以 mock 或 CPU 替代 GPU 数据。原始结果：[lut-results.json](./atmosphere/lut-results.json)。

| 检查 | 实际结果 |
| --- | --- |
| 密度 0 / 1 / 5 | 四个核完成 280 块，所有 RGB 有限、非负，alpha 全为 1，证明所有 texel 已写入 |
| 透射率 | 所有样本在 `[0,1]`；顶边界向外为 1 |
| 真空 | 透射全为 1；Rayleigh、Single Mie、Higher order 和 Irradiance 全为 0 |
| 真空 Multiple | 可保留单位地面反射传输，乘零介质散射后最终辐亮度为 0；不是残留天空散射 |
| 独立垂直光程 | 解析积分指数 Rayleigh/Mie 柱和三角臭氧柱，与 GPU 地面天顶透射相比相对误差小于 0.2% |
| 标准地球天顶 RGB | GPU `[0.93994140625, 0.8671875, 0.76220703125]`；独立解析 `[0.9403827290, 0.8676672327, 0.7624208774]` |
| 太阳能量 ×2 | T 和 Multiple 完全不变；其余四表按 ×2 变化，误差符合 f16 量化和传播上限 |
| 完整释放 | 所有生成作用域和设备销毁后，跟踪显存为 0，未捕获 GPU 错误为 0 |

太阳倍增验证对三个直接散射表采用 f16 次正规数量化界；Irradiance 进一步传播三个量化输入经过相函数及投影半球积分的误差，再计最终 f16 舍入，并保留 0.2% 正规数相对界。Irradiance 最大绝对差为 `3.814697265625e-6`，不能用仅一次输出舍入的界误判多级 LUT 积分。

[六表 GPU 概览](./atmosphere/lut-overview.png) 按行显示 T/Multiple、Irradiance/Rayleigh、Single Mie/Higher order；3D 纹理取半径层 16，X 保留打包的角度切片。T 直接显示，其他面板用 `1-exp(-3L)` 显示数值范围。该测试预览不是 S4 的应用调试面板。

## 生产场景与生命周期

固定 1280×720、DPR 1、UTC 2026-06-21、暂停时钟、关闭自动预算与月球/星空以隔离大气；采用本地 Natural Earth 地理 TMS，最大层级 2，关闭极区素材。相机和各场景时刻保存在 [scene-results.json](./atmosphere/scene-results.json) 及 fixture 中。

| 固定场景 | 验证与截图 |
| --- | --- |
| 太空，北京上空 20000 km | 几何与天空均有有效像素，物理地球轮廓和天空散射可见；[space.png](./atmosphere/space.png) |
| 近地，北京上空 8 km | 天空散射与地表空气透视，HDR 非负且有限；[day.png](./atmosphere/day.png) |
| 日落，8 km、11:35 UTC | 保留太阳高动态源项，HDR 最大值 17024；[sunset.png](./atmosphere/sunset.png) |
| 夜间，16:00 UTC | 隔离配置关闭月球/恒星，所见区域 HDR 为 0；[night.png](./atmosphere/night.png)，不能当作完整夜景预设验收 |
| 低轨，300 km | 穿越有限大气区间后显示地表；[orbit.png](./atmosphere/orbit.png) |
| 北极 / 南极，1000 km | 高纬与夏至昼夜边界无 NaN 或非法深度；[north.png](./atmosphere/north.png)、[south.png](./atmosphere/south.png) |
| 日期变更线，赤道 8 km | 地理边界与大气使用同一相机；[dateline.png](./atmosphere/dateline.png) |

全部场景读回 HDR 和实际几何深度，深度保持 `[0,1]`、背景为 0。日期和视角变化保持同一个已发布 LUT 所有者。

参数与生命周期的真实验证还包括：

- 真空地表使用独立 Lambert 直射公式对照 1780983 个 RGB 分量，最大绝对差 `0.0002441276409314`，小于 `0.0006` 上限；天空散射为 0。
- Resize 到 896×480 后重建屏幕附件，物理 LUT 身份不变；恢复原尺寸后仍可渲染。
- 密度重建期间保留旧 renderer；故意使物理管线编译失败后状态为 error、旧套件可用，`setAtmosphereEnabled(true)` 按最新密度 2 显式重试并恢复。
- 连续提交密度 1→0.5→0，仅最后候选发布；准备中关闭会取消并释放候选，重新打开能够完成生成。
- 独立大气预算暂停后 renderer 为空、实际 draw 为 0、退役后所有者显存为 0，目标开关和参数保持；恢复重新生成。单元测试确认它在两档降分辨率之后暂停，并按逆序恢复。
- 物理大气后接 ×0.5、+0.1 两个真实 EP5 Shader；0/1/2 通道及 EP5 预算暂停/恢复共五次全图对照，最大绝对差 `0.0001159667968750`，几何 depth 句柄保持。关闭 EP5 不关闭大气。
- 发布后销毁真实设备，以及密度 0.7 尚在生成时销毁设备，均恢复最新参数、日期与相机；分别进入设备代次 2/3，旧所有者与旧设备跟踪显存为 0。

最终 Globe 销毁后显存为 0。物理 fixture 唯一预期 API 错误为注入的管线编译失败；无未捕获 GPU 或 CDP 错误。

## 成本、回归与工程门禁

六表合计 25337856 字节。已发布物理作用域为 25338336 字节，含物理/逐帧 Uniform 及池保留的 16 字节任务缓冲。1280×720 HDR B 为 7372800 字节，隔离配置中的效果显存合计 32711136 字节；全量 LUT 读回测试另有暂存池，不能把它的内存当作生产常驻消耗。

固定近地日间场景，每档预热 20 帧、采样 60 帧；时间来自 `globe-atmosphere` 实际 GPU timestamp，单位 ms：

| 质量 | 实际空气透视样本 | GPU 中位数 / P95 | CPU 编码中位数 / P95 |
| --- | --- | --- | --- |
| 低 | 8 | 5.308416 / 5.373952 | 0 / 0.1 |
| 中 | 16 | 9.043968 / 9.175040 | 0 / 0.1 |
| 高 | 32 | 12.582912 / 12.779520 | 0 / 0.1 |

CPU 的零值来自浏览器计时量化，不表示没有编码工作。前期场景切换样本曾出现大气 GPU 18—34 ms；同一核显测量会波动，不能用表中中位数宣布最终性能达标。高档已超过现有 12 ms 整帧 GPU 预算；已注册真实降级/恢复路径。完整六预设、三档 120 帧预热和 600 帧采样仍按 S6 验收。

626 项测试、62 个测试文件通过；`npx tsc --noEmit`、`npm run check:deps`（351 个 TS 文件）、`npm run build`（1888 个模块）和 `npm run check:bundle` 均通过。JS gzip 为 275159 / 358400 字节，CSS gzip 为 5519 / 15360 字节；原有大 chunk 提示仍存在，详见 [包体报告](./atmosphere/bundle.json)。

相邻八类原生回归共 73 组通过，最终所有者内存均为 0：[EP5](./atmosphere/postprocess.json)、[时域历史](./atmosphere/history.json)、[设备恢复](./atmosphere/recovery.json)、[预算](./atmosphere/performance.json)、[时钟](./atmosphere/clock.json)、[太阳](./atmosphere/solar.json)、[月球](./atmosphere/moon.json)、[星空](./atmosphere/stars.json)。EP5 环境断言按新语义先验证 initializing 和历史失效，再等待完整物理套件并读取 HDR B。设备恢复测试改为观察同一次运行的阶段进度，避免将多次原生重建全部放进单个 45 秒 CDP 调用；原有九组恢复断言和各阶段期限保留。

## 复现与尚未验收范围

启动开发服务器 3011 和原生 WebGPU 浏览器 CDP 9223，使用支持全局 WebSocket 的 Node：

```powershell
node tests/browser/build-atmosphere-luts.cjs
$env:TEST_BASE_URL='http://127.0.0.1:3011/artifacts/s2-atmosphere.local/site'
node tests/browser/verify-atmosphere-luts.cjs
node tests/browser/verify-globe-physical-atmosphere.cjs
```

相邻回归由 `build-globe-recovery-fixtures.cjs` 构建七类 fixture，TEST_BASE_URL 使用 `/artifacts/device-recovery-native.local/site`；星空单独使用 `build-globe-stars.cjs` 和 `/artifacts/s2-stars.local/site`。命令均位于 `tests/browser`。[证据与源代码哈希](./atmosphere/source-manifest.json) 固定本次实现、fixture 和验证结果。

近地截图的地平线有细微颜色接缝，有限采样与局部光学球对远处椭球轮廓的连续性需继续量化；当前无效值检查和固定截图不能代替该验收。月球/恒星透射与天空亮度的联合定量验证也未完成，因此 S2.2 不勾选。云段合成、云/物体阴影、完整光学与 TAA、中文面板、六预设及最终 50 次全效果模式切换仍按 S3—S6 实施，本专项不缩减这些范围。
