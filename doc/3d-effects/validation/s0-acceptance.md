# S0 反向深度独立验收

**2026-09-14：S0 通过，可以进入 S1。** 验收代码为 `c7c0d12`，包含滚轮锚点修复 `773f727`。本结论只覆盖 [01](../01-reversed-z.md) 的深度阶段；HDR 管线、大气、天体、云、后处理、中文面板和三档性能仍按 S1—S6 实施。

## 生产者与消费者核对

| 链路 | 当前行为及证据 |
| --- | --- |
| L0 配置与矩阵 | `EngineConfig.reversedZ` 只允许 true，合并配置及 DepthManager 运行时拒绝关闭；Float32/Float64 有限透视使用共享校验和视距。见 [主链](./s0-globe-main-path.md)、[深度管理器](../../bug-fixes/2026-09-14-depth-manager-contract.md) |
| Camera3D → GlobeCamera | 相同有限 near/far；Float64 ECEF 反投影与相机相对 GPU 矩阵保持一致。近/远端分别为 1/0，保留负 w 的正常裁剪 |
| Globe 几何、已有地形 Shader 与极区 | 几何管线使用浮点反向深度，清屏 0；极区复用相同几何管线。天空/大气覆盖不写深度，不能遮住已有地表。见 [真实生产管线遮挡与七视角](./s0-globe-ready/results.json) |
| CPU 射线、视锥、瓦片覆盖 | 近端 1 指向远端 0；物理 near/far 平面命名与反向矩阵一致；已有 GPU 剔除遍历同一组内向平面。见 [视锥记录](../../bug-fixes/2026-09-14-reversed-frustum.md) |
| Globe Picking / L2 PickingEngine / L1 读回 | 严格零背景，极小正深度保留；按实际采样像素中心重建，绑定提交帧矩阵；异常、Resize、取消和销毁有独立断言。见 [Globe 读回](./s0-readback.md)、[通用拾取](../../bug-fixes/2026-09-14-picking-engine-readback.md) |
| L2 CSM 投射与接收 | 有限反向正交矩阵、浮点附件、清屏 0、比较采样 greater-equal、正向接收端偏移；无效级联/范围外受光，独立级联 Uniform。25 个 GPU 用例见 [CSM](../../bug-fixes/2026-09-14-csm-reversed-depth.md) |
| L2 Compositor / OIT | 使用各输入实际裁剪参数及投影类型比较正视距，零背景不覆盖几何；27 个 GPU 用例覆盖不透明/透明深度、预乘颜色和提交资源。见 [合成器](../../bug-fixes/2026-09-14-compositor-reversed-depth.md) |
| L2 Fog / SSAO / EDL | 共用有限深度重建，明确透视/正交、背景、法线和颜色输入；真实 GPU 与 FrameGraphBuilder 路径已验证。见 [Fog 30 例](../../bug-fixes/2026-09-14-fog-reversed-depth.md)、[SSAO](../../bug-fixes/2026-09-14-ssao-reversed-depth.md)、[EDL](../../bug-fixes/2026-09-14-edl-reversed-depth.md) |
| Stencil / RenderGraph / FrameGraphBuilder | 浮点联合附件的渲染和 depth-only 采样/读回一致；不支持 feature 时显式失败；依赖继承生产者格式，提交/丢弃及资源退休有闭环。30 个专项和 142 个普通/联合消费者回归见 [模板附件](../../bug-fixes/2026-09-14-stencil-reversed-depth.md) |
| Map2D / Map25D / 现有地形表面 | 主附件经 DepthManager 使用浮点深度；同深度叠盖保留明确的 greater-equal/always 语义。三场景实际读回、Resize 和 50 次基础 App 模式切换通过，见 [本次记录](./s0-globe-ready/mode-switches.json) |
| 交互与固定场景 | 204 次滚轮、80 次中键步骤及光标换位、天空回退通过；七张三维、三张平面截图均在资源稳定后取第 64 帧。见 [交互](./s0-globe-ready/interaction.json)、[三维视觉](./s0-globe-ready.md)、[平面视觉](../../bug-fixes/2026-09-14-planar-visual-readiness.md) |

## 审计中的区分

- `src/packages` 的实际原生场景附件/管线未发现清屏 1 或 less/less-equal 的残留。`depth24plus` 名称只留在通用上传器格式表，没有场景附件采用它。完整格式与覆盖规则仍由 [01](../01-reversed-z.md) 定义。
- 通用 `mat4.perspective` / `mat4d.perspective` 和无限远数学函数保留原语义，当前三维场景没有调用普通透视。2D 平面保留已有正交输入范围及高度方向，不把 2D 的抽象 z 范围误当作三维正视距。
- 旧 logDepth Shader 入口均为不改裁剪坐标的兼容入口，深度管理器关闭对数模式；`computeLogDepthBufFC` 仅为已废弃数学导出，不进入场景 Uniform 或着色器写深度路径。
- GPU 深度排序工具是调用方提供浮点键的通用升序排序，不生成或线性化场景深度；GPU 视锥剔除消费已提取平面，不猜测 near/far 下标含义。
- 未接入 Globe 的 CPU Float32Array 后处理原型也已检查：它们不是本次原生 GPU 帧的消费者，仍有近似算法，不能拿来替代效果实现或宣称通过 GPU 深度验收。[05](../05-postprocessing.md) 明确将 SSAO/DOF 原型排除于新增效果范围；Bloom 的原生实现、S3 阴影接线及 S4 后处理继续按原方案推进。当前 L2 原生 SSAO/EDL 与这些 CPU 类是不同入口，前者已完成深度联动。
- 真实三维地形、3D Tiles、模型导入和通用实体系统仍按原计划排除；旧地形 Shader 的深度状态已核对，不将未开放的地形接口记成可用功能。

执行 `git diff --quiet 200f99f HEAD -- src/packages/gpu src/packages/core src/packages/globe` 返回 0，确认本阶段后续相机交互和 TMS 修复没有改动已通过专项的 GPU/数学实现。未为本次纯审计重复无变化的 GPU 用例；其原始证据和复现命令保留在各修复记录中。当前代码的完整测试、原生主链、交互、截图、TMS 与跨模式回归均已执行。

## 工程与退出条件

- `npm test`：38 个文件、440 项通过，原始 283 项基线保留并扩展。
- `npm run build`：TypeScript 与生产构建通过；`npm run check:deps`：308 个 TS 文件，无违规。
- `npm run check:bundle`：JS gzip 174.11kB / 350kB、CSS 5.38kB / 15kB，通过。原有单 chunk >500kB 提示仍存在，各独立 preset 尚未单独计量。
- 原生验证设备为 Intel gen-12lp，非回退适配器；Edge 153.0.4234.32。所有正式记录无 GPU 验证错误或浏览器异常。多窗口浏览器脚本曾因等待首帧超时失败，交互专项已保持原断言在独立页串行重跑通过，失败过程未计入通过结果。
- [01 的全部专项要求](../01-reversed-z.md) 已有对应证据，S0.1—S0.3 可勾选。S1 开始前不需要再次改变深度方向；后续新增通道必须继承该契约并补充自身验证。

**S6 的“全部特效开启后 50 次模式切换”、完整预设截图及三档 CPU/GPU 性能记录仍未完成。** 当前基础渲染验收不替代这些后续交付。

[返回实施与验收](../08-implementation-and-validation.md) · [返回总目录](../README.md)
