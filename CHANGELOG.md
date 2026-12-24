# Changelog

All notable changes to **GIS-Forge** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-24

First stable release of **GIS-Forge** — a unified 2D / 2.5D / 3D native WebGPU GIS engine with zero external engine runtime dependencies and a strictly enforced 7-layer architecture.

**GIS-Forge 1.0.0 正式定版** — 统一 2D / 2.5D / 3D 原生 WebGPU GIS 引擎，引擎核心零外部依赖、算法全链路自研并由七层架构守门。

### Highlights / 核心发布内容

- **Unified 2D / 2.5D / 3D Native WebGPU Engine / 2D·2.5D·3D 一体化原生 WebGPU 引擎**
  - Single `MapFull` instance, unified layer & tile cache, and WebGPU `RenderGraph` powering orthographic 2D, tilted perspective 2.5D, and WGS84 ellipsoid 3D.
  - Mandatory finite **Reversed-Z** (`depth32float`, `greater-equal`, clear `0.0`), Split-Double (`hi + lo`) + Relative-To-Center (RTC) coordinate precision, modular WGSL `ShaderAssembler`, and asynchronous `PipelineCache`.
  - 单个 `MapFull` 实例与同一条 WebGPU `RenderGraph` 支撑正交 2D、倾斜透视 2.5D 与真实 WGS84 椭球体 3D，全链路强制有限远平面 Reversed-Z 深度、Split-Double + RTC 精度与模块化 WGSL 组装。

- **Seamless Zero-Black-Screen Mode Transitions / 零黑屏无缝维度切换**
  - In-place `2D ↔ 2.5D ↔ 3D` runtime projection transitions preserving the active target, loaded imagery textures, and frame continuity with zero black frames.
  - 支持 `2D ↔ 2.5D ↔ 3D` 运行时原地平滑过渡，复用已加载影像与场景资源，切换过程零黑屏。

- **GPU Vertex-Displacement Terrain Pipeline / GPU 顶点位移地形加速管线**
  - Multi-core Web Worker Quantized-Mesh binary decoding and flat `CSR 32×32` spatial indexing (`WorkerPool` offloading).
  - Shared `23.6 KiB` static indexed grid with watertight 50:1 outward-flared perimeter skirts eliminating 1-px tile boundary pinholes, paired with compact `4.9 KiB` raw height storage uploads per tile.
  - Live WGSL vertex displacement, finite-difference hillshade, and real-time `0 ms` vertical exaggeration updates without rebuilding CPU meshes.
  - 多核 Worker 并行完成 Quantized-Mesh 解码与扁平 `CSR 32×32` 空间索引；单瓦片仅上传 `4.9 KiB` 原始高程缓冲并复用全图共享的 `23.6 KiB` 水密裙边网格，在 WGSL 顶点着色器内实时完成地形位移、山体阴影与 `0 ms` 夸张倍率调节。

- **Terrain-Aware Camera Safety (2.5D & 3D) / 2.5D 与 3D 地形防穿地相机约束**
  - Continuous terrain clearance checks in both 2.5D and 3D modes keep the camera eye and near clipping plane safely above steep mountain relief during orbiting, pitching, and zooming.
  - 2.5D 与 3D 模式均结合已渲染地表与实时 DEM 高程约束视点与近平面净空，陡峭山区交互不再穿入地下。

- **Strict 7-Layer Architecture & 6 Extension Points (`EP1–EP6`) / 七层架构与六大扩展点**
  - Enforced dependency rules (`L0 Core → L1 GPU → L2 Render → L3 Runtime → L4 Scene → L5 Extensions → L6 Presets`) via `npm run check:deps`.
  - Built-in presets (`Map2D`, `Map25D`, `Globe3D`, `MapFull`), Unified Workbench (`/`), Jiangwan Harbor demo (`/?harbor=1`), offline global place & coordinate search, Cesium ion Bing Maps Aerial proxy with Natural Earth II fallback, and browser WebGPU regression suite (`/tests/browser/`).

- **Engineering, CI & Release Automation / 工程化与自动化发布**
  - GitHub Actions CI (`ci.yml`) covering TypeScript checks, 7-layer dependency enforcement, full unit/integration tests, production build, and bundle-size reporting.
  - Automated tag-driven GitHub Release pipeline (`release.yml`) packaging `dist` archives and bundle reports.
  - Bilingual English ([README.md](./README.md)) and Simplified Chinese ([README.zh-CN.md](./README.zh-CN.md)) documentation.
