# Globe 初始化绕过异步管线缓存

## 1. 问题概述

发现日期：2026-09-14；状态：已修复并验证。修复前 Globe 生产主表面、天空和大气已经使用 ShaderAssembler，但仍直接同步创建 GPU 管线，未接入已修复生命周期的 PipelineCache。`ready()` 没有等待原生异步编译；同步 API 返回的无效管线可能在后续绘制才暴露错误。

## 2. 复现环境与前置条件

基础提交 `d0bf2e7`，Windows、Edge 153.0.4234.32、Intel gen-12lp、fallback=false 的原生 WebGPU。Vite 3010 / CDP 9223。初始化专项在 128×128 容器中创建真实 Globe3D，使用本地 NaturalEarthII geographic/TMS 底图；三个编译都先启动真正的 `createRenderPipelineAsync`，再控制结果交付次序。固定画面沿用七场景与两极显隐脚本：1280×720、DPR 1、UTC 2026-06-21T04:00:00Z、暂停时钟，等待数据和相机稳定后记录第 64 个实际提交帧。

## 3. 复现步骤与证据

1. 查看 `Globe3D._bootstrapAsync`，三个创建入口直接把同步返回对象写入 refs。
2. 查看 `globe-gpu.ts`，这三个入口各自调用 `device.createRenderPipeline`。
3. 查看 PipelineCache，顶点输入固定为 48 字节，不能直接表示生产主表面的 32 字节布局和天空的无顶点输入，也不能描述实例现有的固定绑定组布局。

以上为修复前源码证据。必须补齐描述与生命周期后再接线，不能仅把同步调用包进 Promise 冒充异步编译。

## 4. 定位过程与根因

管线缓存原先只服务默认模板，没有完整表达 Globe 的输入布局。L6 因此保留直接编译分支。异步化后需要让同一实例持有缓存、等待三条有效管线完成后原子发布，并在销毁或失败时清空 pending 编译及 L1 资源。未启用的地形原型也不应继续在默认场景中同步预编译和分配无消费者资源。

## 5. 修复过程

新增 L2 `PipelineInputLayouts`、`PipelineVertexLayout`、`PipelineBindingLayout`，由 PipelineDescriptor 扩展。`vertexBuffers` 未提供时保留旧 48 字节布局，空数组表示无顶点输入；`bindGroupLayouts` 未提供时使用 Assembler 推导，空数组明确表示零绑定组。显式布局使用数组与普通数据字典，先复制为稳定属性顺序的独立快照，再同时用于缓存键和原生创建。拒绝循环、非有限数字、非普通对象、非法基础结构及重复位置/绑定；具体 GPU 格式与设备限制继续由原生编译验证。

缓存的同步/异步入口、has、序列化和预热恢复均保留新字段。变体 features 与混合字典也复制，防止调用方在编译开始后修改输入。L2 `createGlobePipelineDescriptor` 统一三条生产管线的顶点 ABI、混合、反向深度和绑定组：表面/大气 32 字节，天空无顶点缓冲；表面依次为相机 group0、保留的空 group1、对象 group2、纹理 group3。

GlobeGPURefs 现在持有同设备的 PipelineCache，资源绑定与管线使用同一份 L2 描述定义。三个内部创建入口改为 Promise，通过 `getOrCreateAsync` 实际编译。`_bootstrapAsync` 并发启动三条编译，等待全部成功后检查所有者、设备和缓存身份，一次发布完整集合，再启动 RAF、完成 ready 并发送 load。remove 先保留原有 MAP_DESTROYED 公共取消语义，再清空缓存；晚到取消结果不重复报错或启动绘制。任一编译失败会拒绝 ready，并清理当前缓存、L1 资源、Surface 和设备。公共构造及 ready 返回类型保持不变。

默认初始化移除了未启用的地形原型编译与两个无消费者 Uniform，现为五个常驻缓冲加一张白纹理；地形公开接口仍明确未支持，原型源码保留。对应资源回归改为核对六个实际句柄，并额外断言地形管线/缓冲未分配，部分初始化失败仍覆盖缓冲、纹理和绑定组三处。

已有模块/Hook GPU 探针现在在显式重建前 clear 缓存，再等待异步创建；不改变“已编译 GPU 管线不会随模块注册原地更新”的契约。保留无外部依赖、同一帧循环和现有反向深度。完整设备丢失恢复仍属于后续 S1 工作。

## 6. 修复验证与回归

实际通过以下验证：

| 检查 | 结果 |
| --- | --- |
| `npx vitest run tests/gpu/pipeline-input-layouts.test.ts tests/gpu/pipeline-cache-lifecycle.test.ts` | 19 项通过：48/32/空输入、显式组号、独立快照、属性顺序、非法布局及缓存生命周期 |
| `node --experimental-websocket tests/browser/verify-globe-async-pipelines.cjs` | 6 个真实实例场景：全部完成才 ready、三个分别失败、交付前 remove、部分完成后 remove |
| `node --experimental-websocket tests/browser/verify-globe-shader-assembly.cjs` | 8 个主表面像素场景；新增 32 字节/四组布局的持久化与原生预热恢复通过 |
| `node --experimental-websocket tests/browser/verify-globe-environment-shaders.cjs` | 14 个天空/大气实际像素与不写深度检查通过 |
| `node --experimental-websocket tests/browser/verify-pipeline-cache-lifecycle.cjs` | 渲染/计算取消、去重、真实 GPUPipelineError 重试和 6 次像素读回通过 |
| `node --experimental-websocket tests/browser/verify-globe-managed-resources.cjs` | 六个句柄、五个尺寸、三类部分初始化失败和幂等销毁通过 |
| `node --experimental-websocket tests/browser/verify-globe-cache-resources.cjs` | 四类失败、同 key 替换、301 网格淘汰及取消通过 |
| `node --experimental-websocket tests/browser/verify-globe-polar-resources.cjs` | 五处创建失败、URL 替换、四类加载失败、真实 15 秒超时及销毁通过 |
| `node --experimental-websocket tests/browser/verify-globe-depth.cjs` | 七相机、深度、拾取、阴影、Resize 等原生回归通过 |
| `node --experimental-websocket tests/browser/verify-globe-polar-visual.cjs` | 两极各启用/禁用的四个固定场景通过 |
| `npm test` | 42 文件 / 465 项测试通过 |
| `npx tsc --noEmit`、`npm run build` | 类型检查与生产构建通过 |
| `npm run check:deps` | 312 个 TS 文件，无分层违规 |
| `npm run check:bundle` | JS gzip 186.83 KiB / 350，CSS 5.38 KiB / 15，通过 |

初始化专项实际观察：两个编译先交付时，缓存条目为 2、剩余编译为 1、三个 refs 仍全部为空，ready 仍 pending；第三个完成后才发送一次 load 并开始真实绘制。三种失败均由原生驱动返回 GPUPipelineError，ready 错误 code 为 GPU_SHADER_COMPILE 且 cause 是原生对象；其中大气失败发生在另外两条已成功之后。两个销毁场景均以 MAP_DESTROYED 拒绝 ready。所有场景同步管线创建次数为 0，设备仅销毁一次，最终缓存、编译队列和托管资源计量都为 0，GPU 未捕获错误为空。

验证过程中修正了两个测试执行问题：CDP 的 Error.description 仅包含 message/stack，脚本最初错误地要求 console 文本包含自定义 code；现在仍直接断言 ready 错误的 code/cause，并精确核对三次故障各两条既有 bootstrap 日志。极区截图曾在编辑另一测试 HTML 时丢失页面 capture 状态，疑似 Vite 重载；该次未通过结果未用于验收，在文件保持静止后重新运行通过。

所有数据归档于 [初始化结果](../3d-effects/validation/s1-globe-async-pipelines/results.json)、[主表面与预热](../3d-effects/validation/s1-globe-async-pipelines/surface-shaders.json)、[天空/大气](../3d-effects/validation/s1-globe-async-pipelines/environment-shaders.json)、[缓存生命周期](../3d-effects/validation/s1-globe-async-pipelines/pipeline-cache-lifecycle.json)、[常驻资源](../3d-effects/validation/s1-globe-async-pipelines/persistent-resources.json)、[瓦片缓存](../3d-effects/validation/s1-globe-async-pipelines/cache-resources.json)、[极区资源](../3d-effects/validation/s1-globe-async-pipelines/polar-resources.json)、[地球回归](../3d-effects/validation/s1-globe-async-pipelines/globe-depth.json) 和 [极区画面](../3d-effects/validation/s1-globe-async-pipelines/polar-visual.json)。

11 张固定 PNG 经完整读取后进行严格 SHA256 比对，与已提交的七张 S0 地球图、四张 S1 极区图全部相同，见 [图片比较](../3d-effects/validation/s1-globe-async-pipelines/visual-comparison.json)，不重复归档相同图片。[包体报告](../3d-effects/validation/s1-globe-async-pipelines/bundle-report.json) 较上次 JS 增加约 2.03 KiB，来自缓存正式进入主应用及布局描述；现有大于 500 kB 的单 chunk 警告仍存在，预算未放宽。独立 preset 包体和完整三档性能尚未验收。

## 7. 结论与后续状态

Globe 三条生产管线已正式接通原生异步缓存，布局、预热恢复、ready、失败、remove 和现有画面均通过验收。此项完成不代表 S1 全部完成；HDR/MRT、帧上下文、EP5、设备恢复及 S2—S6 仍保持原范围继续实施。
