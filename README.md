<div align="center">

# GIS-Forge

**Unified 2D / 2.5D / 3D Native WebGPU GIS Engine — Zero Engine Runtime Dependencies, All Core Algorithms Built In-House.**

**English** | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/TQtong/gis-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/TQtong/gis-forge/actions/workflows/ci.yml)
[![Pages](https://github.com/TQtong/gis-forge/actions/workflows/pages.yml/badge.svg)](https://tqtong.github.io/gis-forge/)
[![Release](https://img.shields.io/github/v/release/TQtong/gis-forge?display_name=tag)](https://github.com/TQtong/gis-forge/releases)
[![WebGPU](https://img.shields.io/badge/WebGPU-Native-005A9C.svg)](https://www.w3.org/TR/webgpu/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](#license)

**[Live Preview](https://tqtong.github.io/gis-forge/)** · **[Harbor Demo](https://tqtong.github.io/gis-forge/?harbor=1)**

</div>

---

## Highlights (v1.0.0)

- **Pure WebGPU Rendering** — Native WGSL, `GPUBuffer`, `GPUTexture`, and explicit `GPUPipelineLayout` pipelines with no WebGL or Canvas 2D map fallback.
- **Unified 2D / 2.5D / 3D Scene** — One `MapFull` instance, one layer cache, and one WebGPU `RenderGraph` powering orthographic 2D, perspective tilted 2.5D, and full WGS84 ellipsoid 3D with seamless **zero-black-screen** runtime projection transitions (`2D ↔ 2.5D ↔ 3D`).
- **GPU Vertex-Displacement Terrain** — Quantized-Mesh DEM tiles are decoded and indexed (`CSR 32×32`) across multi-core Web Workers; tiles upload only compact `4.9 KiB` raw height grids onto a shared `23.6 KiB` static indexed grid with watertight perimeter skirts, performing Split-Double + RTC ECEF/Mercator displacement, hillshade, and vertical exaggeration live in WGSL.
- **Terrain-Aware Camera Safety** — Continuous surface clearance constraints in both 2.5D and 3D keep camera eye and near plane safely above steep mountain relief.
- **Zero External Engine Dependencies** — Math (`Float32Array` / `Float64Array` out-param APIs), geodetic ellipsoid & projection math, triangulation, spatial indices (R-Tree / Quadtree / KD-Tree), and Quantized-Mesh decoding are all self-implemented.
- **Strict Seven-Layer Architecture** — `L0 Core → L1 GPU → L2 Render → L3 Runtime → L4 Scene → L5 Extensions → L6 Presets`, enforced automatically via `npm run check:deps`.
- **6 Extension Points (`EP1–EP6`)** — Custom layers, projections, data sources, WGSL shader hooks, post-processing passes, and interactive tools with isolated error recovery.

---

## Quick Start

> **Requirements:** Node.js `22+` and a WebGPU-enabled browser (Chrome 113+, Edge 113+, or equivalent).

```bash
# Install dependencies
npm install

# Start the development server
npm run dev
```

Open the local URL printed in the terminal:

- **Default route (`/`) — Unified 2D / 2.5D / 3D Workbench** ([UnifiedWorkbench.tsx](./src/UnifiedWorkbench.tsx)):
  - Powered by a single `MapFull` instance with live Quantized-Mesh terrain relief, Bing Maps Aerial imagery (with automatic local Natural Earth II fallback), offline place/coordinate search, and real-time HUD (`coordinates · zoom/pitch/bearing · visible tiles · fps · cache MB`).
  - Click **2D**, **2.5D**, or **3D** in the top toolbar to morph smoothly in place while keeping your view target and loaded imagery.
  - Drag with the left mouse button to pan, scroll to zoom, and drag with the right/middle button in 2.5D/3D to orbit and tilt.
- **Harbor Demo (`/?harbor=1`) — Jiangwan Harbor** ([HarborScene.tsx](./src/native-scene/HarborScene.tsx)):
  - Offline interactive WebGPU scene with procedural buildings, 3D mesh bridges sharing scene depth, water, roads, landmarks, picking, and `1` / `2` / `3` mode switching — no API token required.
- **Classic Workbench (`/?classic=1`)** ([App.tsx](./src/App.tsx)):
  - Preserves the original workbench entry point.

### Live Browser WebGPU Verification Pages

While `npm run dev` is running, visit any path under `/tests/browser/` in a WebGPU browser (a `PASS` / `"ok": true` output confirms the current GPU driver passes):

- [`/tests/browser/unified-terrain.html`](./tests/browser/unified-terrain.html) — GPU vertex-displacement terrain, Reversed-Z globe depth, and DEM streaming
- [`/tests/browser/unified-scene.html`](./tests/browser/unified-scene.html) — Unified 2D / 2.5D / 3D rendering regression
- [`/tests/browser/workbench-imagery.html`](./tests/browser/workbench-imagery.html) — Workbench imagery loading, attribution, and surface readiness
- [`/tests/browser/harbor-buttons.html`](./tests/browser/harbor-buttons.html) — Harbor scene mode buttons and picking regression
- [`/tests/browser/unified-poles.html`](./tests/browser/unified-poles.html) — Polar cap continuity regression
- [`/tests/browser/unified-frame.html`](./tests/browser/unified-frame.html) — Depth readback regression

---

## Optional Imagery & Geocoding Configuration

### Cesium ion Aerial Imagery

Add `CESIUM_ION_TOKEN` to `.env.local` in the repository root using a [Cesium ion access token](https://cesium.com/learn/ion/cesium-ion-access-tokens/) authorized for Asset `2` ([Bing Maps Aerial](https://cesium.com/platform/cesium-ion/content/bing-maps-imagery/)):

- Keep the token server-side only (never prefix with `VITE_`). Optional `CESIUM_HTTPS_PROXY` routes server-side metadata requests through a local HTTPS proxy.
- For production deployments, mount [createCesiumImagery](./server/cesium-imagery.ts) on the same origin before your SPA fallback route to serve `GET <base>api/cesium/imagery`.
- Without a token (or on network failure), 3D/unified views automatically fall back to bundled Natural Earth II imagery, and planar views fall back to OpenStreetMap. Set `VITE_GLOBE_IMAGERY_URL` to override or `off` to stay offline.

### Offline Place & Coordinate Search

The toolbar search box supports offline global populated places (from [Natural Earth](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/)) as well as direct coordinate input such as `110.08, 34.485` or `39°54′N 116°23′E`. Configure `VITE_GEOCODER_URL` only if you want to forward queries to a self-hosted geocoder.

---

## Programmatic Usage

### Unified 2D / 2.5D / 3D with GPU Terrain (`MapFull`)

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

// Seamless runtime transitions across 2D, 2.5D, and 3D
map.setMode('2d', { duration: 700 });
map.setMode('25d', { duration: 700, pitch: 45 });

// Live 0 ms GPU exaggeration update (no mesh rebuild)
map.setTerrainExaggeration(2.2);
```

### Standalone 2D Map & 3D Globe Presets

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

### Low-Level Escape Hatches

Every preset exposes direct handles to the underlying engine layers:

```typescript
const { deviceManager, shaderAssembler } = map.renderer;
const { sceneGraph, layerManager } = map.scene;
const { frameScheduler, tileScheduler } = map.scheduler;
const { registry } = map.extensions;
const camera = map.camera;
```

---

## Architecture

```text
L6 Presets     Map2D / Map25D / Globe3D / MapFull + Controls
L5 Extensions  ExtensionRegistry + ExtensionLifecycle + EP1–EP6
L4 Scene       SceneGraph / LayerManager / UnifiedRaster / UnifiedTerrain / StyleEngine / LabelManager
L3 Runtime     FrameScheduler / TileScheduler / WorkerPool / ResourceManager / MemoryBudget / CameraController
L2 Render      ShaderAssembler / PipelineCache / DepthManager / RenderGraph / Compositor / PickingEngine
L1 GPU         DeviceManager / SurfaceManager / BufferPool / TextureManager / GPUUploader / GPUMemoryTracker
L0 Core        math/ geo/ algorithm/ index/ precision/ types/ infra/
```

**Dependency Rule:** `L1–L5` may depend only on the same layer, the immediately lower layer, or `L0 Core` directly. Upward and circular dependencies are forbidden. `L6 Presets` act as the composition root assembling `L0–L5` through public entry points.

### Package Inventory

| Package | Layer | Responsibility |
| --- | --- | --- |
| `@gis-forge/core` | L0 | Math, WGS84 geodesy, triangulation, Quantized-Mesh CSR decoder, spatial indices, Split-Double precision, shared types, errors |
| `@gis-forge/gpu` | L1 + L2 | Managed WebGPU buffer/texture pools, staging ring uploader, `ShaderAssembler`, `PipelineCache`, Reversed-Z depth, `RenderGraph`, GPU picking |
| `@gis-forge/runtime` | L3 | Frame & tile scheduling, multi-core `WorkerPool`, dual CPU/GPU memory budgets, request scheduling & error recovery |
| `@gis-forge/scene` | L4 | Scene graph, unified raster & GPU vertex-displacement terrain renderer, style engine, MSDF labels, spatial queries |
| `@gis-forge/extensions` | L5 | Extension registry, sandboxed lifecycle (`safeExecute`), and `EP1–EP6` contracts |
| `@gis-forge/preset-2d` | L6 | 2D orthographic WebGPU map (MapLibre-style API) |
| `@gis-forge/preset-25d` | L6 | 2.5D tilted perspective map |
| `@gis-forge/preset-3d` | L6 | 3D WGS84 digital globe (Cesium-style API) |
| `@gis-forge/preset-full` | L6 | Full unified `2D / 2.5D / 3D` engine with seamless mode morphing and terrain integration |

### Core Design Decisions

| Area | Design |
| --- | --- |
| Depth Buffer | Mandatory finite **Reversed-Z** (`depth32float`, `greater-equal`, clear `0.0`); see [01-reversed-z.md](./doc/3d-effects/01-reversed-z.md) |
| Precision | Float64 CPU geodesy + Split-Double (`hi + lo`) & Relative-To-Center (RTC) in WGSL |
| Terrain Pipeline | Modular WGSL vertex displacement (`4.9 KiB` raw height storage/tile + shared `23.6 KiB` grid with 50:1 watertight perimeter skirts) |
| Matrix Layout | Column-Major aligned directly with WGSL `mat4x4<f32>` |
| Rotation Naming | Unified `bearing` in radians (`0` = north) across public APIs |
| Shader System | Modular `ShaderAssembler` (projection / geometry / style / feature modules + 9 hook points), zero monolithic WGSL |
| Memory Management | Reference counting + LRU + dual GPU/CPU budget eviction |
| Text & Lines | MSDF text rendering, SDF anti-aliased lines, worker wide-line ribbons |
| Picking | Asynchronous GPU Color-ID readback (`queryRenderedFeatures(): Promise<Feature[]>`) |

### 6 Extension Points

| EP | Interface | Purpose |
| --- | --- | --- |
| EP1 | `CustomLayer` | Custom WebGPU rendering layers |
| EP2 | `ProjectionModule` | Custom CPU & WGSL projections (e.g. UTM, Lambert, GCJ-02) |
| EP3 | `DataSource` | Custom tile, vector, or streaming data sources |
| EP4 | `ShaderHookDefinition` | 9 WGSL shader injection hooks |
| EP5 | `PostProcessPass` | Custom post-processing passes (Bloom, SSAO, tone mapping) |
| EP6 | `InteractionTool` | Custom draw, measure, and selection tools |

```typescript
// Example: register a night-mode fragment shader hook (EP4)
registry.registerShaderHook('night-mode', {
  hookPoint: 'fragment_color_after_style',
  wgslCode: `color = vec4<f32>(color.rgb * 0.3, color.a);`,
  priority: -10,
});
```

---

## Development & Verification

```bash
# TypeScript type check
npx tsc --noEmit

# Enforce 7-layer architecture dependency boundaries
npm run check:deps

# Run full unit & integration test suite (131 test files, 1370+ tests)
npm test -- --maxWorkers=2

# Production build
npm run build

# Generate raw & gzip bundle size report
npm run check:bundle
```

---

## Engineering Hard Constraints

1. Respect strict 7-layer dependency direction (`npm run check:deps`).
2. Import all shared types (`Feature`, `CameraState`, `PickResult`, `Viewport`, `TileCoord`, etc.) exclusively from `L0 Core`.
3. Zero external runtime npm dependencies in engine packages — all GIS algorithms built in-house.
4. Hot-path math functions use `fn(out, a, b)` to guarantee zero per-frame allocations.
5. All GPU buffers and textures are acquired and released through `L1` (`BufferPool` / `TextureManager` / `GPUUploader`).
6. All shaders assemble through `ShaderAssembler` and compile asynchronously via `PipelineCache`.
7. CPU-heavy tasks (triangulation, Quantized-Mesh decoding, spatial indexing) run in `WorkerPool`.
8. Extensions access services exclusively through `Context` and run under `ExtensionLifecycle.safeExecute()`.
9. Enforce finite Reversed-Z depth, Column-Major matrices, `bearing` in radians, async GPU picking, and named exports for Tree-Shaking.

---

## Changelog & Documentation

- [CHANGELOG.md](./CHANGELOG.md) — Release history starting from `v1.0.0`
- [doc/architecture/GeoForge_Directory_Structure.md](./doc/architecture/GeoForge_Directory_Structure.md) — Architecture directory guide
- [doc/3d-effects/01-reversed-z.md](./doc/3d-effects/01-reversed-z.md) — Reversed-Z depth contract
- [doc/bug-fixes/README.md](./doc/bug-fixes/README.md) — Engineering repair & verification records

## License

MIT
