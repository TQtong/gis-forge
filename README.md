# GIS-Forge

**统一 2D / 2.5D / 3D 纯 WebGPU GIS 引擎。零 npm 依赖，所有算法自研。**

---

## 特性

- **纯 WebGPU** — 无 WebGL 回退，面向下一代浏览器 GPU API
- **零依赖** — 数学库、三角剖分、空间索引、投影变换全部自研
- **三种维度** — 同一引擎支持 2D 地图、2.5D 倾斜、3D 数字地球，运行时可切换
- **七层架构** — L0 基础 → L1 GPU → L2 渲染 → L3 调度 → L4 场景 → L5 扩展 → L6 预设
- **Tree-Shakable** — 按需引入预设。运行 `npm run check:bundle` 可查看构建产物的原始与 gzip 大小，文件大小不影响退出码。
- **6 个扩展点** — 自定义图层、投影、数据源、Shader Hook、后处理、交互工具

## 快速开始

运行 `npm run dev`，用启用了 WebGPU 的浏览器访问终端显示的本机地址。默认首页为[江湾港](./src/native-scene/HarborScene.tsx)。全球影像取自仓库内 Natural Earth II，港区、桥梁与周边区域是虚构的设计数据。场景不需要影像令牌。

- 点击一栋建筑，再点右下角的 **2D、2.5D、3D** 按钮原地切换。三个模式保留当前中心、缩放级别和选中要素。数字键 `1`、`2`、`3` 对应三个按钮。
- 查看完整地球时先点 **3D**，再点 **全景**。点 **近景** 或按 Home 返回江湾港。近景、全景、巡航、滚轮、双指缩放和加减按钮均保持当前模式。选中建筑在远景显示为同一要素的圆点。
- 拖动平移，2.5D 和 3D 中按住中键拖动可旋转、倾斜。空格在当前模式下开始或停止巡航，Esc 结束动画。
- 从「图层」开关区域底图、街区、水系、绿地、道路、建筑、立体桥梁及地标。四座桥的三角网格与建筑、道路共用场景深度。
- 右上角「经典版」或 `/?classic=1` 可进入原有工作台。以下影像和地名搜索配置适用于经典版。

开发服务器提供[首页按钮回归](./tests/browser/harbor-buttons.html)、[WebGPU 同场景回归](./tests/browser/unified-scene.html)、[极区接缝回归](./tests/browser/unified-poles.html) 和[深度回读回归](./tests/browser/unified-frame.html)。浏览器访问对应的 `/tests/browser/` 路径，页面显示 PASS 表示当前环境通过。

[2026-12-15 修复与验收记录](./doc/2026-12-15-gis-forge-repairs.md)列出了本次提交、已接通的能力、验证结果和仍待解决的问题。

### 经典版 Cesium ion 航空影像

在项目根目录的 `.env.local` 设置 `CESIUM_ION_TOKEN`，使用有权读取资产 2 的 [Cesium ion 访问令牌](https://cesium.com/learn/ion/cesium-ion-access-tokens/)。启动 `npm run dev` 或运行 `npm run build` 后用 `npm run preview` 查看。2D、2.5D 和 3D 主页都会优先加载 [Bing Maps Aerial](https://cesium.com/platform/cesium-ion/content/bing-maps-imagery/)，右下角显示影像来源和[署名](https://cesium.com/learn/ion/content-usage-and-attribution-guide/)。瓦片由浏览器直接读取，继续使用 GIS-Forge 的 WebGPU 管线。

- 令牌仅保存在服务端，勿使用 `VITE_` 前缀。可选的 `CESIUM_HTTPS_PROXY` 供服务端通过本机代理读取元数据，已在 Node 22.23.2 验证。浏览器的瓦片连接使用浏览器自身网络配置。
- 部署到生产环境时，除 `dist` 外还需在同源服务挂载 [createCesiumImagery](./server/cesium-imagery.ts)。传入服务端的 `token` 和与 Vite 一致的 `base`，在单页应用回退路由之前处理 `GET <base>api/cesium/imagery`。接口只返回版本、子域、层级和署名。单独复制静态资源无法完成服务端鉴权。
- 未配置令牌时沿用 OpenStreetMap。服务异常或连续 30 秒没有可用影像时，三维切回本地 Natural Earth II，平面视图切回 OpenStreetMap，后者需要联网。用户可重试。显式配置 `VITE_GLOBE_IMAGERY_URL` 仍可覆盖三维图源，设为 `off` 或空串可让地球只用本地底图。
- 高层缺图时按四叉树寻找有图的父层。[平面图层](./doc/bug-fixes/2026-12-15-planar-ion-imagery.md)、[地球图层](./doc/bug-fixes/2026-12-15-globe-ion-imagery.md)和[当前视口覆盖](./doc/bug-fixes/2026-12-15-visible-imagery.md)的回归记录说明了测试条件及限制。

### 经典版地名搜索与定位

运行 `npm run dev` 后，主页搜索框可查找离线城镇，也可直接输入 `116.3974,39.9093` 或 `39°54′N 116°23′E`。选择结果会定位当前地图，标记五秒后自动消失。离线城镇数据来自 [Natural Earth](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/)。只有配置 `VITE_GEOCODER_URL` 才会将地名查询发给自托管服务。[服务接口与数据来源](./doc/bug-fixes/2026-12-15-place-search.md)说明了查询参数和响应格式。

```typescript
import { Map2D } from '@gis-forge/preset-2d';

const map = new Map2D({
  container: 'map',
  center: [116.39, 39.91],
  zoom: 10,
});
```

3D 地球：

```typescript
import { Globe3D } from '@gis-forge/preset-3d';

const globe = new Globe3D({
  container: 'globe',
  atmosphere: true,
  skybox: true,
});

await globe.ready();
globe.addEntity({
  position: [116.39, 39.91, 0],
  point: { pixelSize: 16, color: '#1479ff', outlineColor: '#fff', outlineWidth: 2 },
});
globe.flyTo({
  center: [116.39, 39.91],
  altitude: 50000,
  pitch: -90,
  duration: 3000,
});
```

### 同一个 MapFull 实例连续切换投影

容器需有非零宽高，以下示例使用仓库内影像。图层只注册一次。`setMode` 接受目标中心、缩放、以度为单位的俯仰和方位以及毫秒时长。

```typescript
import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: document.getElementById('map')!,
  mode: '2d',
  center: [121.495, 31.24],
  zoom: 5,
});
map.addSource('earth', {
  type: 'raster',
  tiles: ['/NaturalEarthII/{z}/{x}/{y}.jpg'],
  scheme: 'geographic',
  tmsFlipY: true,
  maxzoom: 2,
});
map.addLayer({ id: 'earth', type: 'raster', source: 'earth' });
await map.ready();
map.setMode('3d', { duration: 1000 });
```

[MapFull](./src/packages/preset-full/src/map-full.ts) 的统一路径支持栅格、GeoJSON 点线面、拉伸建筑、三角网格、MVT 和显式层级 3D Tiles 的 GLB 或 b3dm 三角面。三维瓦片当前使用基础色，未覆盖纹理、Draco、隐式层级及全部内容类型。独立 Globe3D 与经典工作台保留各自原入口。详见[场景生命周期记录](./doc/bug-fixes/2026-12-16-mapfull-projection-lifetime.md)。

## 架构

```
L6 预设层    Map2D / Map25D / Globe3D / MapFull + Controls
L5 扩展层    ExtensionRegistry + Lifecycle + EP1~EP6
L4 场景层    SceneGraph / LayerManager / SourceManager / StyleEngine / LabelManager / ...
L3 调度层    FrameScheduler / TileScheduler / WorkerPool / CameraController / ...
L2 渲染层    ShaderAssembler / PipelineCache / RenderGraph / Compositor / PickingEngine / ...
L1 GPU层     DeviceManager / BufferPool / TextureManager / GPUUploader / ...
L0 基础层    math/ geo/ algorithm/ index/ precision/ types/ infra/
```

依赖方向：L1～L5 仅允许同层、向下一层或直接引用 L0，禁止反向与跨层；L6 是组合根，可通过各包公开入口组装 L0～L5 能力。

## 包清单

| 包 | 层 | 说明 |
|---|---|------|
| `@gis-forge/core` | L0 | 数学、地理、算法、空间索引、精度、类型、基础设施 |
| `@gis-forge/gpu` | L1+L2 | GPU 资源管理 + 渲染管线 |
| `@gis-forge/runtime` | L3 | 帧调度、瓦片调度、Worker 池、相机控制、内存预算 |
| `@gis-forge/scene` | L4 | 场景图、图层、数据源、样式引擎、标注、空间查询 |
| `@gis-forge/extensions` | L5 | 扩展注册中心 + 6 个扩展点接口 |
| `@gis-forge/preset-2d` | L6 | 2D 地图（MapLibre GL 兼容 API） |
| `@gis-forge/preset-25d` | L6 | 2.5D 倾斜地图 |
| `@gis-forge/preset-3d` | L6 | 3D 数字地球（CesiumJS 兼容 API） |
| `@gis-forge/preset-full` | L6 | 全功能 + 运行时模式切换 |

## 模块统计

| 层 | 模块数 | 公共方法数 |
|---|--------|----------|
| L0 基础层 | 29 | ~200 |
| L1 GPU层 | 8 | 58 |
| L2 渲染层 | 15 | ~96 |
| L3 调度层 | 11 | ~91 |
| L4 场景层 | 13 | ~90 |
| L5 扩展层 | 9 | ~32 |
| L6 预设层 | 6 | ~108 |
| NF 补充 | 6 | ~30 |
| **合计** | **97** | **~705** |

## 核心设计决策

| 决策 | 方案 |
|------|------|
| 深度缓冲 | 强制有限 Reversed-Z，生产者与消费者遵守 [统一深度契约](doc/3d-effects/01-reversed-z.md) |
| 矩阵存储 | 列主序（Column-Major），对齐 WGSL `mat4x4<f32>` |
| 旋转角 | 统一 `bearing`（弧度），非 heading |
| 精度 | Split-Double + RTC（Float64 → Float32×2） |
| Shader | 模块化组合（投影/几何/样式）+ 9 个 Hook 点 |
| 瓦片调度 | SSE（Screen Space Error）驱动 LOD |
| 内存管理 | 引用计数 + LRU + 双轨预算（GPU+CPU） |
| 文字渲染 | MSDF（Multi-channel Signed Distance Field） |
| 半透明 | Weighted Blended OIT |
| 拾取 | Color-ID 异步 GPU readback |

## 开发

```bash
# 安装依赖
npm install

# 启动开发服务器（含 MVP 演示）
npm run dev

# TypeScript 类型检查
npx tsc --noEmit

# 构建
npm run build
```

## 6 个扩展点

| EP | 接口 | 用途 |
|----|------|------|
| EP1 | `CustomLayer` | 自定义图层（完全控制 WebGPU 渲染） |
| EP2 | `ProjectionModule` | 自定义投影（CPU project/unproject + GPU WGSL） |
| EP3 | `DataSource` | 自定义数据源（瓦片/要素/实时流） |
| EP4 | `ShaderHookDefinition` | Shader 钩子（9 个注入点） |
| EP5 | `PostProcessPass` | 自定义后处理（Bloom/SSAO/...） |
| EP6 | `InteractionTool` | 自定义交互工具（绘制/测量/选择） |

```typescript
// 示例：注册夜间模式 Shader Hook
registry.registerShaderHook('night-mode', {
  hookPoint: 'fragment_color_after_style',
  wgslCode: `color = vec4<f32>(color.rgb * 0.3, color.a);`,
  priority: -10,
});
```

## 逃生舱口

从预设 API 可随时访问底层模块：

```typescript
const map = new Map2D({ container: 'map' });

// 访问 GPU 层
const { deviceManager, shaderAssembler } = map.renderer;

// 访问场景层
const { sceneGraph, layerManager } = map.scene;

// 访问调度层
const { frameScheduler, tileScheduler } = map.scheduler;

// 访问扩展注册中心
const { registry } = map.extensions;

// 访问相机控制器
const camera = map.camera;
```

## 硬约束

1. 先查架构再写代码——确认模块在七层中的位置
2. 类型从 L0 import——Feature/CameraState/PickResult/Viewport 禁止重定义
3. 零依赖——禁止任何 npm 包
4. out 参数——数学函数 `fn(out, a, b)`
5. GPU 走 L1——L2~L6 禁止 `device.createBuffer/createTexture`
6. Shader 走 Assembler——禁止单体 WGSL
7. Worker 走 Pool——CPU 密集计算走 `WorkerPool.submit()`
8. 扩展走 Context——EP1~EP6 禁止 import 内部模块
9. 错误隔离——扩展 `safeExecute` 包裹
10. Reversed-Z——`depthCompare:'greater'`，clear `0.0`
11. 列主序——矩阵 Column-Major
12. bearing 非 heading——旋转角统一 `bearing`（弧度）
13. 异步 Picking——`queryRenderedFeatures` 返回 `Promise<Feature[]>`
14. Tree-Shaking——命名 export，无 default

## 许可证

MIT
