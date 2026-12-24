<div align="center">

# GIS-Forge

**统一 2D / 2.5D / 3D 原生 WebGPU GIS 引擎 — 引擎核心零外部依赖，全链路算法自研。**

[English](./README.md) | **简体中文**

[![CI](https://github.com/TQtong/gis-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/TQtong/gis-forge/actions/workflows/ci.yml)
[![Pages](https://github.com/TQtong/gis-forge/actions/workflows/pages.yml/badge.svg)](https://tqtong.github.io/gis-forge/)
[![Release](https://img.shields.io/github/v/release/TQtong/gis-forge?display_name=tag)](https://github.com/TQtong/gis-forge/releases)
[![WebGPU](https://img.shields.io/badge/WebGPU-Native-005A9C.svg)](https://www.w3.org/TR/webgpu/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](#许可证)

**[在线预览](https://tqtong.github.io/gis-forge/)** · **[江湾港演示](https://tqtong.github.io/gis-forge/?harbor=1)**

</div>

---

## 核心特性（v1.0.0）

- **纯原生 WebGPU 渲染** — 全面采用 WGSL、`GPUBuffer`、`GPUTexture` 与显式 `GPUPipelineLayout`，无 WebGL 或 Canvas 2D 地图回退。
- **2D / 2.5D / 3D 一体化场景** — 单个 `MapFull` 实例、一套图层缓存与一条 WebGPU `RenderGraph` 同时支撑正交 2D、透视倾斜 2.5D 与真实 WGS84 椭球体 3D，运行时 **零黑屏无缝切换**（`2D ↔ 2.5D ↔ 3D`）。
- **GPU 顶点位移地形管线** — Quantized-Mesh DEM 二进制解码与扁平 `CSR 32×32` 空间索引在多核 Web Worker 中并行完成；每块地形瓦片仅上传 `4.9 KiB` 原始高程存储缓冲，复用全图共享的 `23.6 KiB` 静态索引网格与 50:1 水密裙边，在 WGSL 顶点着色器内实时完成 Split-Double + RTC 坐标位移、山体阴影与垂直夸张倍率计算。
- **地形感知相机防穿地** — 2.5D 与 3D 模式均结合已渲染地表与实时 DEM 高程约束相机视点与近裁剪面净空，陡峭山区俯仰与缩放不穿入地下。
- **引擎核心零外部依赖** — 数学库（`Float32Array` / `Float64Array` 零分配 `out` 参数风格）、WGS84 椭球与投影变换、带洞三角剖分、空间索引（R-Tree / Quadtree / KD-Tree）与 Quantized-Mesh 解析全部自研。
- **严格七层架构** — `L0 基础 → L1 GPU → L2 渲染 → L3 调度 → L4 场景 → L5 扩展 → L6 预设`，由 `npm run check:deps` 自动守门校验依赖方向。
- **6 个标准扩展点（EP1–EP6）** — 支持自定义图层、投影、数据源、WGSL Shader Hook、后处理通道与交互工具，并提供错误隔离与自动恢复。

---

## 快速开始

> **运行环境：** Node.js `22+` 以及启用 WebGPU 的现代浏览器（Chrome 113+、Edge 113+ 等）。

```bash
# 安装依赖
npm install

# 启动本地开发服务器
npm run dev
```

使用支持 WebGPU 的浏览器访问终端输出的本机地址：

- **默认首页（`/`）— 统一 2D / 2.5D / 3D 工作台**（[UnifiedWorkbench.tsx](./src/UnifiedWorkbench.tsx)）：
  - 基于单个 `MapFull` 实例驱动，内置 Quantized-Mesh 实时三维地形、Bing Maps Aerial 航空影像（自动回退本地 Natural Earth II）、离线地名/经纬度搜索，以及底部实时状态栏（经纬度、缩放/俯仰/方位角、可见瓦片数、FPS 与缓存内存）。
  - 点击顶部 **2D / 2.5D / 3D** 按钮即可原地平滑切换维度，保持中心位置与已加载底图不断裂。
  - 左键拖动平移、滚轮缩放，2.5D / 3D 中按住右键或中键拖动旋转与俯仰。
- **江湾港场景（`/?harbor=1`）**（[HarborScene.tsx](./src/native-scene/HarborScene.tsx)）：
  - 无需令牌的离线交互式 WebGPU 场景，包含建筑拉伸体、与场景共享深度的立体桥梁、水系、道路、地标、GPU 异步拾取与 `1` / `2` / `3` 快捷键维度切换。
- **经典工作台（`/?classic=1`）**（[App.tsx](./src/App.tsx)）：
  - 保留原有经典工作台入口。

### 浏览器 WebGPU 回归验证页

在 `npm run dev` 运行期间，可直接访问 `/tests/browser/` 下的验证页面（输出 `PASS` 或 `"ok": true` 表示当前 GPU 驱动通过）：

- [`/tests/browser/unified-terrain.html`](./tests/browser/unified-terrain.html) — GPU 顶点位移地形、Reversed-Z 球面深度与 DEM 流式加载验收
- [`/tests/browser/unified-scene.html`](./tests/browser/unified-scene.html) — 2D / 2.5D / 3D 同场景渲染回归
- [`/tests/browser/workbench-imagery.html`](./tests/browser/workbench-imagery.html) — 工作台影像加载、署名与地表就绪验收
- [`/tests/browser/harbor-buttons.html`](./tests/browser/harbor-buttons.html) — 江湾港维度按钮与拾取回归
- [`/tests/browser/unified-poles.html`](./tests/browser/unified-poles.html) — 极区盖帽接缝回归
- [`/tests/browser/unified-frame.html`](./tests/browser/unified-frame.html) — 深度回读回归

---

## 可选影像与地名搜索配置

### Cesium ion 航空影像

在项目根目录创建 `.env.local` 并配置 `CESIUM_ION_TOKEN`（需具备资产 `2` 权限的 [Cesium ion 访问令牌](https://cesium.com/learn/ion/cesium-ion-access-tokens/)，用于加载 [Bing Maps Aerial](https://cesium.com/platform/cesium-ion/content/bing-maps-imagery/)）：

- 令牌仅在服务端使用，**切勿**添加 `VITE_` 前缀；如需通过本机代理读取元数据，可额外配置 `CESIUM_HTTPS_PROXY`。
- 生产环境部署时，需在同源服务中于 SPA 回退路由之前挂载 [createCesiumImagery](./server/cesium-imagery.ts) 处理 `GET <base>api/cesium/imagery`。
- 未配置令牌或网络异常时，3D 与统一场景会自动回退至仓库内置的 Natural Earth II 底图，平面视图回退至 OpenStreetMap；也可通过 `VITE_GLOBE_IMAGERY_URL` 覆盖或设为 `off` 保持纯离线底图。

### 离线地名与坐标搜索

顶部搜索框支持离线全球城镇检索（数据来自 [Natural Earth](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/)），也支持直接输入坐标如 `110.08, 34.485` 或 `39°54′N 116°23′E` 定位。仅在配置 `VITE_GEOCODER_URL` 时才会将查询转发至自托管地理编码服务。

---

## 编程接口示例

### `MapFull` 统一 2D / 2.5D / 3D 与 GPU 地形

```typescript
import { MapFull } from '@gis-forge/preset-full';

const map = new MapFull({
  container: document.getElementById('map')!,
  mode: '3d',
  center: [110.08, 34.485],
  zoom: 14,
  pitch: 45,
});

map.addSource('earth', {
  type: 'raster',
  tiles: ['/NaturalEarthII/{z}/{x}/{y}.jpg'],
  scheme: 'geographic',
  tmsFlipY: true,
  maxzoom: 2,
});
map.addLayer({ id: 'earth', type: 'raster', source: 'earth' });

map.addSource('dem', {
  type: 'cesium-terrain',
  url: 'https://your-terrain-server/terrain/',
});
map.addLayer({
  id: 'terrain',
  type: 'cesium-terrain',
  source: 'dem',
  paint: {
    'terrain-exaggeration': 1.8,
    'terrain-ambient': 0.3,
    'terrain-light-direction': [-0.5, -0.7, 1],
  },
});

await map.ready();

// 运行时零黑屏平滑切换 2D / 2.5D / 3D
map.setMode('2d', { duration: 700 });
map.setMode('25d', { duration: 700, pitch: 45 });

// GPU 实时调整夸张倍率（0 ms，无需重建地形网格）
map.setTerrainExaggeration(2.2);
```

### 独立 2D 地图与 3D 地球预设

```typescript
import { Map2D } from '@gis-forge/preset-2d';
import { Globe3D } from '@gis-forge/preset-3d';

const map2d = new Map2D({
  container: 'map',
  center: [116.39, 39.91],
  zoom: 10,
});

const globe = new Globe3D({
  container: 'globe',
  atmosphere: true,
  skybox: true,
});
await globe.ready();
globe.flyTo({ center: [116.39, 39.91], altitude: 50000, pitch: -90, duration: 3000 });
```

### 底层能力逃生舱口

从任意预设实例都可直接访问底层引擎服务：

```typescript
const { deviceManager, shaderAssembler } = map.renderer;
const { sceneGraph, layerManager } = map.scene;
const { frameScheduler, tileScheduler } = map.scheduler;
const { registry } = map.extensions;
const camera = map.camera;
```

---

## 七层架构

```text
L6 预设层    Map2D / Map25D / Globe3D / MapFull + Controls
L5 扩展层    ExtensionRegistry + ExtensionLifecycle + EP1–EP6
L4 场景层    SceneGraph / LayerManager / UnifiedRaster / UnifiedTerrain / StyleEngine / LabelManager
L3 调度层    FrameScheduler / TileScheduler / WorkerPool / ResourceManager / MemoryBudget / CameraController
L2 渲染层    ShaderAssembler / PipelineCache / DepthManager / RenderGraph / Compositor / PickingEngine
L1 GPU 层    DeviceManager / SurfaceManager / BufferPool / TextureManager / GPUUploader / GPUMemoryTracker
L0 基础层    math/ geo/ algorithm/ index/ precision/ types/ infra/
```

**依赖规则：** `L1–L5` 仅允许同层、向下一层或直接引用 `L0 基础层`，严禁向上依赖与循环依赖；`L6 预设层` 作为组合根通过各包公开入口组装 `L0–L5`。

### 包清单

| 包 | 层 | 职责说明 |
| --- | --- | --- |
| `@gis-forge/core` | L0 | 数学库、WGS84 大地测量、三角剖分、Quantized-Mesh CSR 解码、空间索引、Split-Double 精度、共享类型与错误体系 |
| `@gis-forge/gpu` | L1 + L2 | 受管 WebGPU 缓冲/纹理池、三重暂存上传器、`ShaderAssembler`、`PipelineCache`、Reversed-Z 深度、`RenderGraph` 与 GPU 拾取 |
| `@gis-forge/runtime` | L3 | 帧调度、瓦片调度、多核 `WorkerPool`、CPU/GPU 双轨内存预算、请求队列与错误恢复 |
| `@gis-forge/scene` | L4 | 场景图、统一栅格与 GPU 顶点位移地形渲染、样式引擎、MSDF 标注与空间查询 |
| `@gis-forge/extensions` | L5 | 扩展注册中心、错误隔离生命周期（`safeExecute`）及 `EP1–EP6` 扩展契约 |
| `@gis-forge/preset-2d` | L6 | 2D 正交 WebGPU 地图（MapLibre 兼容风格 API） |
| `@gis-forge/preset-25d` | L6 | 2.5D 倾斜透视地图 |
| `@gis-forge/preset-3d` | L6 | 3D WGS84 数字地球（Cesium 兼容风格 API） |
| `@gis-forge/preset-full` | L6 | 全功能一体化 `2D / 2.5D / 3D` 引擎与无缝维度切换 |

### 核心设计决策

| 维度 | 方案 |
| --- | --- |
| 深度缓冲 | 强制有限远平面 **Reversed-Z**（`depth32float`、`greater-equal`、清屏 `0.0`），见 [01-reversed-z.md](./doc/3d-effects/01-reversed-z.md) |
| 数值精度 | CPU 侧 Float64 大地计算 + GPU 侧 Split-Double（`hi + lo`）与 RTC 相对中心坐标 |
| 地形管线 | 模块化 WGSL 顶点位移（每块仅 `4.9 KiB` 原始高程 + 全图共享 `23.6 KiB` 网格与 50:1 水密裙边） |
| 矩阵存储 | 列主序（Column-Major），与 WGSL `mat4x4<f32>` 内存对齐 |
| 旋转角命名 | 统一使用 `bearing`（弧度，`0` 指向正北），不对外暴露 `heading` |
| 着色器系统 | `ShaderAssembler` 按投影/几何/样式/特性模块组装并开放 9 个 Hook 点，禁止单体 WGSL |
| 内存管理 | 引用计数 + LRU + CPU/GPU 双轨预算淘汰 |
| 文字与线型 | MSDF 文字渲染、SDF 抗锯齿线与 Worker 宽线条带 |
| 要素拾取 | 异步 GPU Color-ID 读回（`queryRenderedFeatures(): Promise<Feature[]>`） |

### 6 个扩展点

| EP | 接口 | 用途 |
| --- | --- | --- |
| EP1 | `CustomLayer` | 自定义 WebGPU 渲染图层 |
| EP2 | `ProjectionModule` | 自定义 CPU 与 WGSL 投影（如 UTM、Lambert、GCJ-02） |
| EP3 | `DataSource` | 自定义瓦片、矢量或实时流数据源 |
| EP4 | `ShaderHookDefinition` | 9 个 WGSL 着色器注入钩子 |
| EP5 | `PostProcessPass` | 自定义后处理通道（Bloom、SSAO、色调映射等） |
| EP6 | `InteractionTool` | 自定义绘制、测量与选择交互工具 |

```typescript
// 示例：通过 EP4 注册夜间模式片元着色器 Hook
registry.registerShaderHook('night-mode', {
  hookPoint: 'fragment_color_after_style',
  wgslCode: `color = vec4<f32>(color.rgb * 0.3, color.a);`,
  priority: -10,
});
```

---

## 开发与验证命令

```bash
# TypeScript 类型检查
npx tsc --noEmit

# 七层架构依赖边界校验
npm run check:deps

# 运行全量单元测试与集成测试（131 个测试文件，1370+ 项用例）
npm test -- --maxWorkers=2

# 生产环境构建
npm run build

# 输出产物体积报告（原始体积与 gzip 体积）
npm run check:bundle
```

---

## 工程硬约束

1. 严格遵守七层依赖方向（通过 `npm run check:deps` 校验）。
2. 共享类型（`Feature`、`CameraState`、`PickResult`、`Viewport`、`TileCoord` 等）仅从 `L0 Core` 导入，禁止上层重复定义。
3. 引擎核心包保持零外部运行时 npm 依赖，所有 GIS 算法自研。
4. 热路径数学函数统一采用 `fn(out, a, b)` 避免每帧内存分配。
5. 所有 GPU 缓冲与纹理均通过 `L1`（`BufferPool` / `TextureManager` / `GPUUploader`）管理。
6. 所有 Shader 通过 `ShaderAssembler` 模块化组装并经 `PipelineCache` 异步编译。
7. CPU 密集计算（三角剖分、Quantized-Mesh 解码、空间索引构建等）统一走 `WorkerPool`。
8. 扩展通过 `Context` 访问引擎服务，回调由 `ExtensionLifecycle.safeExecute()` 隔离错误。
9. 强制有限 Reversed-Z 深度、列主序矩阵、弧度制 `bearing`、异步 GPU 拾取以及命名 export 以支持 Tree-Shaking。

---

## 更新日志与架构文档

- [CHANGELOG.md](./CHANGELOG.md) — 自 `v1.0.0` 起的版本发布记录
- [doc/architecture/GeoForge_Directory_Structure.md](./doc/architecture/GeoForge_Directory_Structure.md) — 架构目录总览
- [doc/3d-effects/01-reversed-z.md](./doc/3d-effects/01-reversed-z.md) — 统一 Reversed-Z 深度契约
- [doc/bug-fixes/README.md](./doc/bug-fixes/README.md) — 问题修复与验收文档索引

## 许可证

MIT
