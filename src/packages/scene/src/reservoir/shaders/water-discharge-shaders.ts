// ============================================================
// scene/reservoir/shaders/water-discharge-shaders.ts
// 水库与下游尾水动态水面着色器（4 向 Gerstner 波 + Beer-Lambert 水深吸收 +
// Schlick Fresnel + 3 层错相扩散雨滴涟漪 + 消力池水跃白沫）
// 以及 5 孔泄槽急流 + 抛物线挑流水舌着色器。
// 全部经由 L2 ShaderAssembler 组装。
// ============================================================

import { DAM_PICK_RESERVOIR_WATER, DAM_PICK_TAILWATER } from '../dam-geometry.ts';
import { GRAVITY_MS2 } from '../hydrology-engine.ts';
import {
  HYDRO_ENV_STRUCT_WGSL,
  MODULE_SITE_COMMON_FEATURE,
  MODULE_SITE_PROJECTION,
  registerReservoirSiteModules,
  SITE_FRAME_STRUCT_WGSL,
  type ReservoirShaderAssembler,
} from './site-projection.ts';

/** 水库与尾水水面模板/模块 ID。 */
export const TEMPLATE_WATER_SURFACE = 'dam-water-surface-v1';
export const MODULE_WATER_GEOMETRY = 'dam-water-geom-v1';
export const MODULE_WATER_STYLE = 'dam-water-style-v1';

/** 泄槽高速急流与抛物线挑流水舌模板/模块 ID。 */
export const TEMPLATE_SPILLWAY_JET = 'dam-spillway-jet-v1';
export const MODULE_SPILLWAY_JET_GEOMETRY = 'dam-spillway-jet-geom-v1';
export const MODULE_SPILLWAY_JET_STYLE = 'dam-spillway-jet-style-v1';

// ======================== 1. 水库 & 尾水动态水面着色器 ========================

const WATER_VERTEX_TEMPLATE = `
struct VertexInput {
  @location(0) xy: vec2f,
}

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) sitePos: vec3f,
  @location(1) waveNormal: vec3f,
  @location(2) meta: vec4f,
}

{{PROJECTION_MODULE}}
{{FEATURE_MODULES}}
{{GEOMETRY_MODULE}}

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  return processVertex(input);
}
`;

const WATER_GEOMETRY_WGSL = `
fn processVertex(input: VertexInput) -> VertexOutput {
  let xy = input.xy;
  let hf = sampleHeightfield(xy);
  let terrainZ = hf.x;
  let basinMask = hf.w;
  let t = hydro.waterLevels.w;

  let isUpstream = basinMask > 0.05;
  let isDownstream = basinMask < -0.05;
  let targetZ = select(hydro.waterLevels.y, hydro.waterLevels.x, isUpstream);
  let depth = targetZ - terrainZ;

  // 若既不在上游也不在下游，或明显高于水面 6 m 以上则保持贴近目标水位（片元阶段精确裁剪岸线）
  let shallowDamp = smoothstep(0.0, 5.0, depth);
  let windSpd = hydro.wind.z;
  let windLen = max(length(hydro.wind.xy), 0.001);
  let wDir = select(vec2f(0.35, -0.93), hydro.wind.xy / windLen, windSpd > 0.2);
  let wPerp = vec2f(-wDir.y, wDir.x);

  // 4 方向叠加 Gerstner/余弦波浪，随风速与降雨湍动平滑放大
  let ampScale = (0.06 + 0.028 * windSpd + 0.14 * hydro.weather.y) * shallowDamp;
  let p1 = dot(xy, wDir) * 0.085 - t * (1.8 + windSpd * 0.15);
  let p2 = dot(xy, normalize(wDir * 0.75 + wPerp * 0.66)) * 0.145 - t * 2.35;
  let p3 = dot(xy, normalize(wDir * 0.65 - wPerp * 0.76)) * 0.23 - t * 3.1;
  let p4 = dot(xy, wPerp) * 0.31 + t * 2.6;

  var dz = (sin(p1) * 0.45 + sin(p2) * 0.28 + sin(p3) * 0.17 + sin(p4) * 0.10) * ampScale;

  // 下游消力池挑流水舌落水区：随泄流量激起剧烈翻滚水跃波峰
  let discharge = hydro.gateOpenings1.z;
  let inPool = select(0.0, 1.0, isDownstream) *
    (1.0 - smoothstep(28.0, 68.0, abs(xy.x))) *
    (1.0 - smoothstep(45.0, 145.0, abs(xy.y + 135.0)));
  let boilWave = sin(xy.x * 0.28 + t * 7.2) * cos(xy.y * 0.24 - t * 8.4) * 1.45 * discharge * inPool * shallowDamp;
  dz = dz + boilWave;

  // 数值近似解析法线，供片元高频涟漪进一步微扰
  let d1 = cos(p1) * 0.45 * 0.085 * ampScale;
  let d2 = cos(p2) * 0.28 * 0.145 * ampScale;
  let grad = wDir * (d1 + d2 * 0.75) + wPerp * (d2 * 0.66);
  let waveN = normalize(vec3f(-grad.x, -grad.y, 1.0));

  let sitePos = vec3f(xy.x, xy.y, targetZ + dz);
  var out: VertexOutput;
  out.clipPosition = projectPosition(sitePos);
  out.sitePos = sitePos;
  out.waveNormal = waveN;
  out.meta = vec4f(targetZ, basinMask, inPool, select(0.0, 1.0, isUpstream || isDownstream));
  return out;
}
`;

const WATER_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) sitePos: vec3f,
  @location(1) waveNormal: vec3f,
  @location(2) meta: vec4f,
}

struct Pixel {
  @location(0) color: vec4f,
  @location(1) identity: vec4f,
}

${SITE_FRAME_STRUCT_WGSL}
${HYDRO_ENV_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> siteFrame: SiteFrameUniforms;
@group(0) @binding(1) var<uniform> hydro: HydroEnvUniforms;
@group(0) @binding(2) var<storage, read> heightfield: array<vec4f>;

{{FEATURE_MODULES}}
{{STYLE_MODULE}}

@fragment
fn fs_main(input: FragmentInput) -> Pixel {
  let color = computeColor(input);
  if (color.a <= 0.01) {
    discard;
  }
  let tok = select(${DAM_PICK_TAILWATER}u, ${DAM_PICK_RESERVOIR_WATER}u, input.meta.y > 0.0);
  return Pixel(vec4f(color.rgb * color.a, color.a), encodePickId(tok));
}
`;

const WATER_STYLE_WGSL = `
// 单层 Voronoi 网格雨滴扩散圆环波纹：返回 vec3f(dNx, dNy, ringFoamHighlight)
fn rainRippleLayer(uv: vec2f, timeSec: f32, seedOffset: f32) -> vec3f {
  let cell = floor(uv);
  let local = fract(uv);
  var grad = vec2f(0.0);
  var ringGlow = 0.0;

  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let nCell = cell + vec2f(f32(dx), f32(dy));
      let h1 = hash21(nCell + vec2f(seedOffset, seedOffset * 1.37));
      let h2 = hash21(nCell * 1.73 + vec2f(17.1 + seedOffset, 31.4));
      let phase = fract(timeSec * (1.25 + h1 * 0.65) + h2);
      let center = vec2f(f32(dx), f32(dy)) + vec2f(0.18 + h1 * 0.64, 0.18 + h2 * 0.64);
      let diff = local - center;
      let dist = length(diff);
      let radius = phase * 0.78;
      let delta = dist - radius;
      let env = exp(-delta * delta * 260.0) * (1.0 - phase) * smoothstep(0.0, 0.08, phase);
      let wave = sin(delta * 42.0);
      let dir = diff / max(dist, 0.001);
      grad = grad + dir * (wave * env);
      ringGlow = ringGlow + env * max(0.0, wave);
    }
  }
  return vec3f(grad, ringGlow);
}

fn computeColor(input: FragmentInput) -> vec4f {
  let pos = input.sitePos;
  let hf = sampleHeightfield(pos.xy);
  let terrainZ = hf.x;
  let basinMask = hf.w;
  if (abs(basinMask) < 0.06) {
    return vec4f(0.0);
  }

  let isUpstream = basinMask > 0.0;
  let targetZ = select(hydro.waterLevels.y, hydro.waterLevels.x, isUpstream);
  let depth = targetZ - terrainZ;
  if (depth <= 0.02) {
    return vec4f(0.0);
  }

  let t = hydro.waterLevels.w;
  let rainNorm = hydro.weather.y;
  let cloud = hydro.weather.w;
  let discharge = hydro.gateOpenings1.z;
  let turbineNorm = hydro.gateOpenings1.y;

  // 1. 高频风生毛细波法线微扰
  let flowDrift = select(vec2f(0.0, -3.5 - discharge * 8.0), hydro.wind.xy * 0.35, isUpstream);
  let pA = pos.xy * 0.24 + flowDrift * t * 0.18;
  let pB = pos.xy * 0.48 - flowDrift.yx * t * 0.14;
  let hA = fbm3(pA);
  let hB = fbm3(pB);
  var n = normalize(input.waveNormal + vec3f((hA - 0.5) * 0.34, (hB - 0.5) * 0.34, 0.0));

  // 2. 真实降雨 3 层错相扩散雨滴涟漪（无雨时零扰动，特大暴雨呈现密集千层涟漪）
  var rippleFoam = 0.0;
  if (rainNorm > 0.01) {
    let distFade = 1.0 - smoothstep(140.0, 950.0, length(pos - hydro.cameraLocal.xyz));
    let r1 = rainRippleLayer(pos.xy * 0.26, t, 1.3);
    let r2 = rainRippleLayer(pos.xy * 0.47 + vec2f(13.7, 5.2), t * 1.18, 7.9);
    let r3 = rainRippleLayer(pos.xy * 0.82 + vec2f(-4.1, 19.6), t * 1.42, 15.4);
    let rGrad = (r1.xy + r2.xy * 0.72 + r3.xy * 0.45) * rainNorm * (0.38 + 0.62 * distFade);
    n = normalize(n + vec3f(rGrad.x * 0.58, rGrad.y * 0.58, 0.0));
    rippleFoam = clamp((r1.z + r2.z * 0.7 + r3.z * 0.5) * rainNorm * (0.35 + 0.65 * distFade), 0.0, 1.0);
  }

  // 3. Beer-Lambert 水深光学吸收：浅水清透碧绿，深库呈现高山深青蓝
  let shallowColor = mix(vec3f(0.14, 0.44, 0.46), vec3f(0.16, 0.30, 0.34), cloud);
  let deepColor = mix(vec3f(0.03, 0.14, 0.22), vec3f(0.04, 0.09, 0.13), cloud);
  let absorb = 1.0 - exp(-depth * 0.14);
  var waterColor = mix(shallowColor, deepColor, absorb);

  // 4. Schlick Fresnel 天空与山影倒影 + 太阳碎光（暴雨云下自动转为铅灰漫射光泽）
  let viewDir = normalize(hydro.cameraLocal.xyz - pos);
  let ndotv = clamp(dot(n, viewDir), 0.0, 1.0);
  let fresnel = 0.03 + 0.97 * pow(1.0 - ndotv, 5.0);

  let skySunny = vec3f(0.42, 0.64, 0.84);
  let skyStorm = vec3f(0.26, 0.32, 0.39);
  let flash = hydro.wind.w;
  let skyReflect = mix(skySunny, skyStorm, cloud) + vec3f(0.48, 0.54, 0.66) * flash;
  waterColor = mix(waterColor, skyReflect, fresnel * 0.78);

  let sunDir = normalize(hydro.sunAndSky.xyz);
  let halfVec = normalize(sunDir + viewDir);
  let sunSpec = pow(max(dot(n, halfVec), 0.0), mix(180.0, 48.0, rainNorm)) * mix(1.25, 0.18, cloud);
  waterColor = waterColor + mix(vec3f(1.0, 0.96, 0.86), vec3f(0.76, 0.82, 0.90), cloud) * sunSpec;

  // 5. 岸线细浪白沫 + 雨滴溅起微亮环 + 消力池水跃沸腾白沫 + 水电站尾水涌沫
  let shoreFoam = (1.0 - smoothstep(0.05, 1.35, depth)) * (0.45 + 0.55 * hB);

  // 消力池内按泄洪流量生成强烈翻滚白色水跃与向下游漂散的掺气白沫尾迹
  var plungeFoam = 0.0;
  if (!isUpstream && discharge > 0.01) {
    let poolCore = (1.0 - smoothstep(18.0, 56.0, abs(pos.x))) *
      (1.0 - smoothstep(25.0, 105.0, abs(pos.y + 135.0)));
    let downstreamTail = (1.0 - smoothstep(20.0, 62.0, abs(pos.x))) *
      smoothstep(-60.0, -140.0, pos.y) * (1.0 - smoothstep(-170.0, -560.0, pos.y));
    let churn = fbm3(vec2f(pos.x * 0.09, pos.y * 0.07 + t * 4.2));
    let ring = 0.5 + 0.5 * sin(length(vec2f(pos.x * 0.7, pos.y + 138.0)) * 0.24 - t * 6.5);
    plungeFoam = clamp((poolCore * (0.65 + 0.35 * ring) + downstreamTail * 0.42 * churn) * smoothstep(0.02, 0.45, discharge), 0.0, 1.0);
  }

  // 右岸水电站尾水渠发电排水白沫
  var turbineFoam = 0.0;
  if (!isUpstream && turbineNorm > 0.05) {
    let dTurb = length(pos.xy - vec2f(42.0, -82.0));
    let tNoise = fbm3(pos.xy * 0.16 + vec2f(t * 2.2, t * 1.4));
    turbineFoam = (1.0 - smoothstep(8.0, 44.0, dTurb)) * turbineNorm * (0.45 + 0.55 * tNoise);
  }

  let totalFoam = clamp(
    shoreFoam * 0.52 + rippleFoam * 0.32 + plungeFoam * 0.94 + turbineFoam * 0.78,
    0.0,
    0.96,
  );
  let foamColor = mix(vec3f(0.88, 0.94, 0.98), vec3f(0.72, 0.78, 0.84), cloud * 0.65) + vec3f(0.18, 0.22, 0.28) * flash;
  waterColor = mix(waterColor, foamColor, totalFoam);

  // 透明度：浅水区清透渐变入岸，深水与白沫区趋近不透明
  let alpha = clamp(smoothstep(0.02, 1.1, depth) * (0.74 + 0.24 * absorb) + totalFoam * 0.45, 0.0, 0.98);
  let finalRgb = applyValleyHaze(waterColor, pos);
  return vec4f(finalRgb, alpha);
}
`;

// ======================== 2. 泄槽高速急流 & 抛物线挑流水舌着色器 ========================

const SPILLWAY_JET_VERTEX_TEMPLATE = `
struct VertexInput {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) meta: vec2f,
}

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) sitePos: vec3f,
  @location(1) uv: vec2f,
  @location(2) flowData: vec4f,
}

{{PROJECTION_MODULE}}
{{FEATURE_MODULES}}
{{GEOMETRY_MODULE}}

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  return processVertex(input);
}
`;

const SPILLWAY_JET_GEOMETRY_WGSL = `
fn processVertex(input: VertexInput) -> VertexOutput {
  let bayIdx = i32(round(input.meta.x));
  let isJet = input.meta.y > 0.5;
  let opening = getGateOpening(bayIdx);
  let vExit = hydro.gateOpenings1.w;
  let resZ = hydro.waterLevels.x;
  let crestZ = hydro.basinParams.z;
  let headM = max(0.0, resZ - crestZ);

  var out: VertexOutput;
  // 闸门关闭或库水位低于 518 m 溢流堰顶时，自动将水舌折叠至远平面后零像素渲染
  if (opening <= 0.008 || vExit <= 0.6 || headM <= 0.08) {
    out.clipPosition = vec4f(0.0, 0.0, -1.0, 1.0);
    out.sitePos = input.position;
    out.uv = input.uv;
    out.flowData = vec4f(0.0);
    return out;
  }

  let t = hydro.waterLevels.w;
  let u = input.uv.x;
  let v = input.uv.y;
  var sitePos = input.position;

  if (!isJet) {
    // 贴壁高速泄槽段：随开度增厚水层并叠加高速驻波颤动
    let wave = sin(v * 28.0 - t * 18.0 + f32(bayIdx) * 1.7) * 0.28 * opening;
    sitePos = sitePos + input.normal * (0.25 + opening * 1.45 + wave);
  } else {
    // 自由挑流抛物线水舌段：按牛顿抛体运动学实时求解飞行时间与空间轨迹
    let lipPos = input.position;
    let exitDir = normalize(input.normal);
    let tailZ = hydro.waterLevels.y;
    let baySpeed = vExit * (0.62 + 0.38 * sqrt(opening));
    let v0 = exitDir * baySpeed;
    let g = ${GRAVITY_MS2};
    let dropH = max(1.0, lipPos.z - tailZ);
    let disc = max(0.0, v0.z * v0.z + 2.0 * g * dropH);
    let tFlight = (v0.z + sqrt(disc)) / g;
    let flightT = v * tFlight;

    // 侧向风飘与空心掺气扩散：水舌在空中受空气阻力与侧风自然展宽成扇形白练
    let windDrift = vec3f(hydro.wind.x, hydro.wind.y, 0.0) * (0.14 * flightT * flightT);
    let spreadDir = normalize(vec3f(-exitDir.y, exitDir.x, 0.0));
    let lateralSpread = spreadDir * ((u - 0.5) * (v * v * 14.5 * (0.55 + 0.45 * opening)));
    let turbulence = sin(v * 22.0 - t * 20.0 + u * 9.0 + f32(bayIdx) * 2.1) * (0.35 + 1.8 * v);

    sitePos =
      lipPos +
      v0 * flightT +
      vec3f(0.0, 0.0, -0.5 * g * flightT * flightT) +
      windDrift +
      lateralSpread +
      vec3f(0.0, 0.0, turbulence * 0.55);
  }

  out.clipPosition = projectPosition(sitePos);
  out.sitePos = sitePos;
  out.uv = vec2f(u, v);
  out.flowData = vec4f(opening, select(0.0, 1.0, isJet), vExit, f32(bayIdx));
  return out;
}
`;

const SPILLWAY_JET_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) sitePos: vec3f,
  @location(1) uv: vec2f,
  @location(2) flowData: vec4f,
}

struct Pixel {
  @location(0) color: vec4f,
  @location(1) identity: vec4f,
}

${SITE_FRAME_STRUCT_WGSL}
${HYDRO_ENV_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> siteFrame: SiteFrameUniforms;
@group(0) @binding(1) var<uniform> hydro: HydroEnvUniforms;
@group(0) @binding(2) var<storage, read> heightfield: array<vec4f>;

{{FEATURE_MODULES}}
{{STYLE_MODULE}}

@fragment
fn fs_main(input: FragmentInput) -> Pixel {
  let color = computeColor(input);
  if (color.a <= 0.015) {
    discard;
  }
  return Pixel(vec4f(color.rgb * color.a, color.a), vec4f(0.0));
}
`;

const SPILLWAY_JET_STYLE_WGSL = `
fn computeColor(input: FragmentInput) -> vec4f {
  let opening = input.flowData.x;
  if (opening <= 0.008) {
    return vec4f(0.0);
  }
  let isJet = input.flowData.y;
  let vExit = input.flowData.z;
  let baySeed = input.flowData.w * 3.71;
  let t = hydro.waterLevels.w;
  let u = input.uv.x;
  let v = input.uv.y;

  // 高速沿程掺气丝缕滚动纹理：泄槽核心为淡青绿高速水柱，空中水舌剧烈雾化掺气变雪白
  let scrollSpeed = 2.6 + vExit * 0.14;
  let streak1 = fbm3(vec2f(u * 7.5 + baySeed, v * 10.0 - t * scrollSpeed));
  let streak2 = fbm3(vec2f(u * 16.0 - baySeed, v * 22.0 - t * scrollSpeed * 1.45));
  let aeration = clamp(0.28 + isJet * (0.28 + v * 0.44) + streak1 * 0.45 + streak2 * 0.25, 0.0, 1.0);

  let coreWater = vec3f(0.32, 0.64, 0.72);
  let whiteFoam = vec3f(0.95, 0.98, 1.00);
  let cloud = hydro.weather.w;
  let flash = hydro.wind.w;

  var rgb = mix(coreWater, whiteFoam, aeration);
  let skyTint = mix(vec3f(1.0, 0.99, 0.96), vec3f(0.76, 0.82, 0.89), cloud);
  rgb = rgb * skyTint + vec3f(0.22, 0.26, 0.34) * flash;

  // 边缘柔化与落水雾化融合，消除硬几何边界感
  let edgeSoft = smoothstep(0.0, 0.14, u) * (1.0 - smoothstep(0.86, 1.0, u));
  let tailSoft = select(1.0, 1.0 - smoothstep(0.84, 1.0, v), isJet > 0.5);
  let alpha = clamp((0.68 + 0.28 * aeration) * edgeSoft * tailSoft * smoothstep(0.008, 0.18, opening), 0.0, 0.94);

  return vec4f(applyValleyHaze(rgb, input.sitePos), alpha);
}
`;

/**
 * 向 `ShaderAssembler` 注册动态水面与 5 孔泄槽/挑流水舌着色器（幂等）。
 *
 * @param assembler - L2 ShaderAssembler 实例
 * @example
 * registerWaterAndDischargeShaders(services.shaderAssembler);
 * @stability experimental
 */
export function registerWaterAndDischargeShaders(assembler: ReservoirShaderAssembler): void {
  registerReservoirSiteModules(assembler);

  if (!assembler.getModule('geometry', MODULE_WATER_GEOMETRY)) {
    assembler.registerRenderTemplate({
      id: TEMPLATE_WATER_SURFACE,
      vertexCode: WATER_VERTEX_TEMPLATE,
      fragmentCode: WATER_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: MODULE_WATER_GEOMETRY,
      wgslCode: WATER_GEOMETRY_WGSL,
    });
    assembler.registerModule({
      type: 'style',
      id: MODULE_WATER_STYLE,
      wgslCode: WATER_STYLE_WGSL,
    });
  }

  if (!assembler.getModule('geometry', MODULE_SPILLWAY_JET_GEOMETRY)) {
    assembler.registerRenderTemplate({
      id: TEMPLATE_SPILLWAY_JET,
      vertexCode: SPILLWAY_JET_VERTEX_TEMPLATE,
      fragmentCode: SPILLWAY_JET_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: MODULE_SPILLWAY_JET_GEOMETRY,
      wgslCode: SPILLWAY_JET_GEOMETRY_WGSL,
    });
    assembler.registerModule({
      type: 'style',
      id: MODULE_SPILLWAY_JET_STYLE,
      wgslCode: SPILLWAY_JET_STYLE_WGSL,
    });
  }
}

/** 动态水面 ShaderAssembler 变体键。 */
export const VARIANT_WATER_SURFACE = {
  template: TEMPLATE_WATER_SURFACE,
  projection: MODULE_SITE_PROJECTION,
  geometry: MODULE_WATER_GEOMETRY,
  style: MODULE_WATER_STYLE,
  features: [MODULE_SITE_COMMON_FEATURE],
} as const;

/** 泄槽与挑流水舌 ShaderAssembler 变体键。 */
export const VARIANT_SPILLWAY_JET = {
  template: TEMPLATE_SPILLWAY_JET,
  projection: MODULE_SITE_PROJECTION,
  geometry: MODULE_SPILLWAY_JET_GEOMETRY,
  style: MODULE_SPILLWAY_JET_STYLE,
  features: [MODULE_SITE_COMMON_FEATURE],
} as const;
