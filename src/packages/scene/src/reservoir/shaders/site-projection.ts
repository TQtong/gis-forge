// ============================================================
// scene/reservoir/shaders/site-projection.ts
// 站点公共 Uniform 布局定义（严格 16 字节对齐）与 ShaderAssembler 投影/地形采样基础模块
// 兼容 MapFull 2D / 2.5D / 3D / Morphing 及有限远平面 Reversed-Z。
// ============================================================

import type { RenderResourceServices } from '../../../../runtime/src/index.ts';

/** L3 运行时暴露的 ShaderAssembler 类型别名（严格遵守 L4 → L3 依赖方向）。 */
export type ReservoirShaderAssembler = RenderResourceServices['shaderAssembler'];

// ======================== Uniform 字节尺寸与浮点布局常量 ========================

/**
 * `SiteFrameUniforms` 总字节数：`256 bytes`（16 个 `vec4f` 槽位，严格 16 字节对齐）。
 * 对应 `group(0) binding(0)`：
 * - `0..63`   `vp: mat4x4f`（UnifiedView 有限 Reversed-Z 视投矩阵）
 * - `64..79`  `flatX: vec4f`（`flatBasisX.xyz`, `curvature`）
 * - `80..95`  `flatY: vec4f`（`flatBasisY.xyz`, `perspective`）
 * - `96..111` `flatZ: vec4f`（`flatBasisZ.xyz`, `targetElevationScaled`）
 * - `112..127` `flatOrigin: vec4f`（`flatOriginRelCam.xyz`, `viewportWidthPx`）
 * - `128..143` `globeX: vec4f`（`globeBasisX.xyz`, `viewportHeightPx`）
 * - `144..159` `globeY: vec4f`（`globeBasisY.xyz`, `pixelRatio`）
 * - `160..175` `globeZ: vec4f`（`globeBasisZ.xyz`, `invViewportWidth`）
 * - `176..191` `globeOrigin: vec4f`（`globeOriginRelCam.xyz`, `invViewportHeight`）
 * - `192..207` `camRight: vec4f`（`camRightSite.xyz`, `earthCurvatureFactor`）
 * - `208..223` `camUp: vec4f`（`camUpSite.xyz`, `reserved0`）
 * - `224..239` `camForward: vec4f`（`camForwardSite.xyz`, `reserved1`）
 * - `240..255` `extra: vec4f`（`camDistanceM`, `modeFlag`, `reserved2`, `reserved3`）
 */
export const SITE_FRAME_UNIFORM_BYTES = 256;

/** `SiteFrameUniforms` Float32 元素数量（64 floats）。 */
export const SITE_FRAME_UNIFORM_FLOATS = SITE_FRAME_UNIFORM_BYTES / 4;

/**
 * `HydroEnvUniforms` 总字节数：`144 bytes`（9 个 `vec4f` 槽位，严格 16 字节对齐）。
 * 对应 `group(0) binding(1)`：
 * - `0..15`   `waterLevels: vec4f`  `(reservoirZLocalM, tailwaterZLocalM, highWaterMarkZLocalM, elapsedTimeSec)`
 * - `16..31`  `weather: vec4f`      `(rainIntensityMmH, rainNorm01, terrainWetness01, cloudCover01)`
 * - `32..47`  `wind: vec4f`         `(windVelX, windVelY, windSpeedMS, lightningFlash01)`
 * - `48..63`  `sunAndSky: vec4f`    `(sunDirSiteX, sunDirSiteY, sunDirSiteZ, ambientDimFactor)`
 * - `64..79`  `gateOpenings0: vec4f` `(gate0, gate1, gate2, gate3)`
 * - `80..95`  `gateOpenings1: vec4f` `(gate4, turbineFlowNorm, totalDischargeNorm, exitSpeedMS)`
 * - `96..111` `cameraLocal: vec4f`  `(camSiteX, camSiteY, camSiteZ, gullyRunoffNorm01)`
 * - `112..127` `basinParams: vec4f` `(gridHalfSizeM, gridRes, spillwayCrestZLocalM, flipBucketZLocalM)`
 * - `128..143` `fogAndPick: vec4f`  `(rainHazeDensity, drawdownWetness01, pickTokenBase, dtVisualSec)`
 */
export const HYDRO_ENV_UNIFORM_BYTES = 144;

/** `HydroEnvUniforms` Float32 元素数量（36 floats）。 */
export const HYDRO_ENV_UNIFORM_FLOATS = HYDRO_ENV_UNIFORM_BYTES / 4;

/** `DamObjectUniforms` 总字节数：`80 bytes`（`mat4x4f` + `vec4f`，严格 16 字节对齐）。 */
export const DAM_OBJECT_UNIFORM_BYTES = 80;

/** `DamObjectUniforms` Float32 元素数量（20 floats）。 */
export const DAM_OBJECT_UNIFORM_FLOATS = DAM_OBJECT_UNIFORM_BYTES / 4;

/** 共享 WGSL 模块标识常量。 */
export const MODULE_SITE_PROJECTION = 'dam-site-projection-v1';
export const MODULE_SITE_COMMON_FEATURE = 'dam-site-common-v1';
export const MODULE_COMPUTE_COMMON_FEATURE = 'dam-compute-common-v1';

// ======================== 共享 WGSL 结构体定义 ========================

/** `SiteFrameUniforms` WGSL 声明（256 B，全 16 字节对齐）。 */
export const SITE_FRAME_STRUCT_WGSL = `
struct SiteFrameUniforms {
  vp: mat4x4f,
  flatX: vec4f,
  flatY: vec4f,
  flatZ: vec4f,
  flatOrigin: vec4f,
  globeX: vec4f,
  globeY: vec4f,
  globeZ: vec4f,
  globeOrigin: vec4f,
  camRight: vec4f,
  camUp: vec4f,
  camForward: vec4f,
  extra: vec4f,
}
`;

/** `HydroEnvUniforms` WGSL 声明（144 B，全 16 字节对齐）。 */
export const HYDRO_ENV_STRUCT_WGSL = `
struct HydroEnvUniforms {
  waterLevels: vec4f,
  weather: vec4f,
  wind: vec4f,
  sunAndSky: vec4f,
  gateOpenings0: vec4f,
  gateOpenings1: vec4f,
  cameraLocal: vec4f,
  basinParams: vec4f,
  fogAndPick: vec4f,
}
`;

/**
 * 公共地形/水文工具函数 WGSL（供 Render 与 Compute 阶段共同复用）。
 * 包含：手动 4-tap 双线性采样 `heightfield`、各孔闸门开度查询、确定性哈希与谷地雨雾大气散射。
 */
const SHARED_UTILITIES_WGSL = `
fn getGateOpening(bayIndex: i32) -> f32 {
  if (bayIndex == 0) { return hydro.gateOpenings0.x; }
  if (bayIndex == 1) { return hydro.gateOpenings0.y; }
  if (bayIndex == 2) { return hydro.gateOpenings0.z; }
  if (bayIndex == 3) { return hydro.gateOpenings0.w; }
  if (bayIndex == 4) { return hydro.gateOpenings1.x; }
  return 0.0;
}

// 在 256×256 vec4f 存储缓冲上执行精确双线性采样，零依赖 float32-filterable 可选硬件特性。
// 返回 vec4f(zLocalM, d8FlowNorm, slopeSin, basinMask)
fn sampleHeightfield(xy: vec2f) -> vec4f {
  let halfSize = hydro.basinParams.x;
  let resF = hydro.basinParams.y;
  let res = i32(resF);
  let maxIdx = res - 1;
  let uv = clamp((xy + vec2f(halfSize)) / (halfSize * 2.0), vec2f(0.0), vec2f(1.0));
  let grid = uv * (resF - 1.0);
  let g0 = vec2i(clamp(vec2i(floor(grid)), vec2i(0), vec2i(maxIdx - 1)));
  let f = fract(grid);
  let idx00 = g0.y * res + g0.x;
  let idx10 = idx00 + 1;
  let idx01 = idx00 + res;
  let idx11 = idx01 + 1;
  let c0 = mix(heightfield[idx00], heightfield[idx10], f.x);
  let c1 = mix(heightfield[idx01], heightfield[idx11], f.x);
  return mix(c0, c1, f.y);
}

fn hash21(p: vec2f) -> f32 {
  let h = dot(p, vec2f(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

fn hash11(n: f32) -> f32 {
  return fract(sin(n * 91.3458) * 47453.5453);
}

fn noise2D(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn fbm3(pIn: vec2f) -> f32 {
  var p = pIn;
  var sum = 0.0;
  var amp = 0.5;
  for (var i = 0; i < 3; i = i + 1) {
    sum = sum + amp * noise2D(p);
    p = vec2f(p.x * 0.8 - p.y * 0.6, p.x * 0.6 + p.y * 0.8) * 2.07;
    amp = amp * 0.5;
  }
  return sum / 0.875;
}

// 将 24-bit 非零拾取 token 编码为小端 RGBA8UNORM，与 UnifiedFrame.pick() 字节解码严格对齐。
fn encodePickId(localToken: u32) -> vec4f {
  if (localToken == 0u) {
    return vec4f(0.0);
  }
  let globalId = localToken + u32(hydro.fogAndPick.z);
  return vec4f(
    f32(globalId & 255u),
    f32((globalId >> 8u) & 255u),
    f32((globalId >> 16u) & 255u),
    255.0
  ) / 255.0;
}

// 根据天气阴沉度、雨雾浓度与闪电脉冲计算峡谷天光雾色并应用指数高度雾。
fn computeSkyMistColor() -> vec3f {
  let cloud = hydro.weather.w;
  let flash = hydro.wind.w;
  let sunnyMist = vec3f(0.68, 0.80, 0.92);
  let stormMist = vec3f(0.32, 0.38, 0.45);
  let baseMist = mix(sunnyMist, stormMist, cloud);
  return baseMist + vec3f(0.32, 0.36, 0.46) * flash;
}

fn applyValleyHaze(rgb: vec3f, sitePos: vec3f) -> vec3f {
  let dist = length(sitePos - hydro.cameraLocal.xyz);
  let hazeDensity = hydro.fogAndPick.x;
  let heightFactor = exp(-max(0.0, sitePos.z - 40.0) * 0.0022);
  let fogAmt = 1.0 - exp(-dist * hazeDensity * (0.45 + 0.55 * heightFactor));
  let mistColor = computeSkyMistColor();
  return mix(rgb, mistColor, clamp(fogAmt, 0.0, 0.82));
}
`;

/**
 * 渲染阶段公共投影模块 WGSL（绑定 Group 0：`siteFrame` / `hydro` / `heightfield`）。
 * 提供标准 `projectPosition(sitePos: vec3f) -> vec4f` 签名，完整支持 2D / 2.5D / 3D / Morph。
 */
const SITE_PROJECTION_WGSL = `
${SITE_FRAME_STRUCT_WGSL}
${HYDRO_ENV_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> siteFrame: SiteFrameUniforms;
@group(0) @binding(1) var<uniform> hydro: HydroEnvUniforms;
@group(0) @binding(2) var<storage, read> heightfield: array<vec4f>;

// 将站点局部 ENU 米制坐标投影至 UnifiedView 有限远平面 Reversed-Z 裁剪空间。
fn siteToCameraEnu(sitePos: vec3f) -> vec3f {
  let curvature = siteFrame.flatX.w;
  let flatLocal =
    siteFrame.flatOrigin.xyz +
    siteFrame.flatX.xyz * sitePos.x +
    siteFrame.flatY.xyz * sitePos.y +
    siteFrame.flatZ.xyz * sitePos.z;
  // 在 3D 球面模式下施加 WGS84 椭球曲率下垂修正 (-r^2 / 2R)，令 4 km 外缘与地球严格贴合。
  let radialSq = dot(sitePos.xy, sitePos.xy);
  let earthDrop = -0.5 * radialSq * siteFrame.camRight.w;
  let globeLocal =
    siteFrame.globeOrigin.xyz +
    siteFrame.globeX.xyz * sitePos.x +
    siteFrame.globeY.xyz * sitePos.y +
    siteFrame.globeZ.xyz * (sitePos.z + earthDrop);
  var camEnu = mix(flatLocal, globeLocal, curvature);
  camEnu.z = camEnu.z - siteFrame.flatZ.w;
  return camEnu;
}

fn projectPosition(sitePos: vec3f) -> vec4f {
  return siteFrame.vp * vec4f(siteToCameraEnu(sitePos), 1.0);
}
`;

/**
 * 渲染片元阶段共享绑定与工具模块（供片元模板引用 `hydro` 与 `heightfield`）。
 */
const SITE_COMMON_FEATURE_WGSL = `
${SHARED_UTILITIES_WGSL}
`;

/**
 * Compute 阶段公共模块（Group 0：`hydro` + `heightfield` + 共享水文/采样函数）。
 */
const COMPUTE_COMMON_FEATURE_WGSL = `
${HYDRO_ENV_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> hydro: HydroEnvUniforms;
@group(0) @binding(1) var<storage, read> heightfield: array<vec4f>;
${SHARED_UTILITIES_WGSL}
`;

/**
 * 向 `ShaderAssembler` 注册站点投影与公共 WGSL 工具模块（幂等，重复调用安全）。
 *
 * @param assembler - L2 ShaderAssembler 实例
 * @example
 * registerReservoirSiteModules(services.shaderAssembler);
 * @stability experimental
 */
export function registerReservoirSiteModules(assembler: ReservoirShaderAssembler): void {
  if (!assembler.getModule('projection', MODULE_SITE_PROJECTION)) {
    assembler.registerModule({
      type: 'projection',
      id: MODULE_SITE_PROJECTION,
      wgslCode: SITE_PROJECTION_WGSL,
    });
  }
  if (!assembler.getModule('feature', MODULE_SITE_COMMON_FEATURE)) {
    assembler.registerModule({
      type: 'feature',
      id: MODULE_SITE_COMMON_FEATURE,
      wgslCode: SITE_COMMON_FEATURE_WGSL,
    });
  }
  if (!assembler.getModule('feature', MODULE_COMPUTE_COMMON_FEATURE)) {
    assembler.registerModule({
      type: 'feature',
      id: MODULE_COMPUTE_COMMON_FEATURE,
      wgslCode: COMPUTE_COMMON_FEATURE_WGSL,
    });
  }
}
