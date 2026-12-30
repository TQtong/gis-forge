// ============================================================
// scene/reservoir/shaders/canyon-dam-shaders.ts
// 峡谷水文地形（湿润岩壁 + D8 沟谷径流 + 退水消落带湿痕）与
// 参数化 3D 拱坝/可动弧形闸门/水位标尺/水电站厂房模块化 WGSL 着色器。
// 全部经由 L2 ShaderAssembler 组装，输出预乘 Alpha 与 Color-ID。
// ============================================================

import {
  HYDRO_ENV_STRUCT_WGSL,
  MODULE_SITE_COMMON_FEATURE,
  MODULE_SITE_PROJECTION,
  registerReservoirSiteModules,
  SITE_FRAME_STRUCT_WGSL,
  type ReservoirShaderAssembler,
} from './site-projection.ts';

/** 峡谷地形渲染模板与模块 ID。 */
export const TEMPLATE_CANYON_TERRAIN = 'dam-canyon-terrain-v1';
export const MODULE_TERRAIN_GEOMETRY = 'dam-canyon-terrain-geom-v1';
export const MODULE_TERRAIN_STYLE = 'dam-canyon-terrain-style-v1';

/** 3D 大坝与动态闸门渲染模板与模块 ID。 */
export const TEMPLATE_DAM_STRUCTURE = 'dam-structure-v1';
export const MODULE_DAM_GEOMETRY = 'dam-structure-geom-v1';
export const MODULE_DAM_STYLE = 'dam-structure-style-v1';

// ======================== 1. 高精峡谷水文地形着色器 ========================

const TERRAIN_VERTEX_TEMPLATE = `
struct VertexInput {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) hydroMeta: vec2f,
}

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) sitePos: vec3f,
  @location(1) normal: vec3f,
  @location(2) hydroMeta: vec2f,
}

{{PROJECTION_MODULE}}
{{FEATURE_MODULES}}
{{GEOMETRY_MODULE}}

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  return processVertex(input);
}
`;

const TERRAIN_GEOMETRY_WGSL = `
fn processVertex(input: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  out.clipPosition = projectPosition(input.position);
  out.sitePos = input.position;
  out.normal = normalize(input.normal);
  out.hydroMeta = input.hydroMeta;
  return out;
}
`;

const TERRAIN_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) sitePos: vec3f,
  @location(1) normal: vec3f,
  @location(2) hydroMeta: vec2f,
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

const TERRAIN_STYLE_WGSL = `
fn computeColor(input: FragmentInput) -> vec4f {
  let pos = input.sitePos;
  let n = normalize(input.normal);
  let d8Flow = input.hydroMeta.x;
  let basinMask = input.hydroMeta.y;
  let t = hydro.waterLevels.w;

  // 外缘平滑淡出，与 MapFull 全球卫星影像无台阶融合
  let halfSize = hydro.basinParams.x;
  let edgeMetric = max(max(abs(pos.x), abs(pos.y)), length(pos.xy) * 0.96);
  let edgeAlpha = 1.0 - smoothstep(halfSize * 0.86, halfSize * 0.985, edgeMetric);
  if (edgeAlpha <= 0.015) {
    return vec4f(0.0);
  }

  // 世界空间多频地质微纹理：岩层水平纹理 + 花岗岩颗粒感
  let rockNoise = fbm3(pos.xy * 0.022 + vec2f(pos.z * 0.035, -pos.z * 0.028));
  let microNoise = noise2D(pos.xy * 0.11);
  let strata = 0.5 + 0.5 * sin(pos.z * 0.24 + rockNoise * 4.5);

  // 基础地貌分层：河床卵石泥沙 -> 险峻花岗岩峡壁 -> 高山翠绿针叶林坡 -> 高海拔裸岩脊
  let slope = clamp(1.0 - n.z, 0.0, 1.0);
  let gravelColor = mix(vec3f(0.28, 0.26, 0.23), vec3f(0.36, 0.33, 0.28), microNoise);
  let cliffRock = mix(vec3f(0.34, 0.32, 0.30), vec3f(0.49, 0.45, 0.40), strata * 0.6 + rockNoise * 0.4);
  let darkSlate = vec3f(0.25, 0.26, 0.27);
  let rockAlbedo = mix(cliffRock, darkSlate, smoothstep(0.45, 0.85, rockNoise) * 0.45);

  let pineForest = mix(vec3f(0.11, 0.24, 0.13), vec3f(0.19, 0.33, 0.16), rockNoise);
  let alpineMeadow = mix(vec3f(0.22, 0.34, 0.17), vec3f(0.32, 0.38, 0.21), microNoise);
  let vegBase = mix(pineForest, alpineMeadow, smoothstep(230.0, 390.0, pos.z));

  // 陡坡 (> 32°) 裸露岩石，缓坡覆盖西南高山针叶林，高岭 (> 420 m) 渐变为苍凉岩脊
  let rockFactor = smoothstep(0.18, 0.42, slope) + smoothstep(370.0, 490.0, pos.z) * 0.72;
  var albedo = mix(vegBase, rockAlbedo, clamp(rockFactor, 0.0, 1.0));
  albedo = mix(gravelColor, albedo, smoothstep(32.0, 56.0, pos.z));

  // 判断水下淹没、消落带退水湿岩与降雨全局湿润
  let resZ = hydro.waterLevels.x;
  let tailZ = hydro.waterLevels.y;
  let highWaterZ = hydro.waterLevels.z;
  let activeWaterZ = select(select(-999.0, tailZ, basinMask < -0.2), resZ, basinMask > 0.2);

  let submerged = smoothstep(activeWaterZ + 0.5, activeWaterZ - 2.0, pos.z);
  let drawdownBand =
    select(0.0, 1.0, basinMask > 0.2) *
    smoothstep(resZ - 0.5, resZ + 0.8, pos.z) *
    (1.0 - smoothstep(highWaterZ - 0.8, highWaterZ + 1.2, pos.z)) *
    hydro.fogAndPick.y;
  let rainWet = hydro.weather.z;
  let wetness = clamp(max(max(rainWet, drawdownBand * 0.95), submerged), 0.0, 1.0);

  // 湿润岩石与泥土反照率真实变暗且高光增强（物理水膜内全反射效应）
  albedo = mix(albedo, albedo * vec3f(0.50, 0.53, 0.56), wetness * 0.76);

  // 降雨期间沿真实 D8 汇流沟谷渲染奔涌入库的银白色坡面汇流溪流
  let runoffPower = max(hydro.weather.y * 0.85, hydro.cameraLocal.w);
  let aboveWater = 1.0 - submerged;
  let gullyChannel = smoothstep(0.30, 0.62, d8Flow) * smoothstep(0.04, 0.25, runoffPower) * aboveWater;
  let flowAnim = fbm3(vec2f(pos.x * 0.14, pos.y * 0.14 + t * 2.4 + pos.z * 0.08));
  let streamMask = gullyChannel * (0.45 + 0.55 * smoothstep(0.32, 0.75, flowAnim));
  let streamColor = mix(vec3f(0.45, 0.58, 0.66), vec3f(0.84, 0.91, 0.96), flowAnim);
  albedo = mix(albedo, streamColor, clamp(streamMask * 0.78, 0.0, 0.85));

  // 光照：太阳直射（乌云遮挡衰减）+ 半球冷暖天光 + 湿岩镜面反射 + 暴雨闪电补光
  let sunDir = normalize(hydro.sunAndSky.xyz);
  let cloud = hydro.weather.w;
  let sunStrength = mix(1.05, 0.24, cloud);
  let ndotl = max(dot(n, sunDir), 0.0);

  let skyAmbient = mix(vec3f(0.30, 0.42, 0.56), vec3f(0.22, 0.27, 0.33), cloud);
  let groundBounce = mix(vec3f(0.16, 0.14, 0.12), vec3f(0.10, 0.11, 0.13), cloud);
  let hemi = mix(groundBounce, skyAmbient, n.z * 0.5 + 0.5);
  let sunColor = mix(vec3f(1.0, 0.95, 0.86), vec3f(0.68, 0.74, 0.82), cloud);

  let viewDir = normalize(hydro.cameraLocal.xyz - pos);
  let halfVec = normalize(sunDir + viewDir);
  let specPow = mix(12.0, 56.0, wetness);
  let wetSpec = pow(max(dot(n, halfVec), 0.0), specPow) * (0.04 + 0.42 * wetness + streamMask * 0.35);
  let lightning = hydro.wind.w * vec3f(0.22, 0.26, 0.35) * (0.4 + 0.6 * n.z);

  var lit = albedo * (hemi * hydro.sunAndSky.w + sunColor * ndotl * sunStrength) + sunColor * wetSpec + lightning;
  lit = applyValleyHaze(lit, pos);
  return vec4f(lit, edgeAlpha);
}
`;

// ======================== 2. 3D 拱形重力坝与动态闸门着色器 ========================

const DAM_OBJECT_STRUCT_WGSL = `
struct DamObjectUniforms {
  modelMatrix: mat4x4f,
  objectMeta: vec4f,
}
@group(1) @binding(0) var<uniform> damObject: DamObjectUniforms;
`;

const DAM_VERTEX_TEMPLATE = `
struct VertexInput {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) meta: vec2f,
}

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) sitePos: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) materialId: u32,
  @location(4) @interpolate(flat) pickToken: u32,
}

{{PROJECTION_MODULE}}
${DAM_OBJECT_STRUCT_WGSL}
{{FEATURE_MODULES}}
{{GEOMETRY_MODULE}}

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  return processVertex(input);
}
`;

const DAM_GEOMETRY_WGSL = `
fn processVertex(input: VertexInput) -> VertexOutput {
  let sitePos4 = damObject.modelMatrix * vec4f(input.position, 1.0);
  let sitePos = sitePos4.xyz;
  // 闸门与门机矩阵均为刚体正交旋转矩阵，直接用左上 3x3 旋转法线即可保持严格单位长度
  let worldNormal = normalize((damObject.modelMatrix * vec4f(input.normal, 0.0)).xyz);

  var out: VertexOutput;
  out.clipPosition = projectPosition(sitePos);
  out.sitePos = sitePos;
  out.normal = worldNormal;
  out.uv = input.uv;
  out.materialId = u32(round(input.meta.x));
  let overrideTok = u32(round(damObject.objectMeta.x));
  let vertTok = u32(round(input.meta.y));
  out.pickToken = select(vertTok, overrideTok, overrideTok > 0u);
  return out;
}
`;

const DAM_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) sitePos: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) materialId: u32,
  @location(4) @interpolate(flat) pickToken: u32,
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
${DAM_OBJECT_STRUCT_WGSL}

{{FEATURE_MODULES}}
{{STYLE_MODULE}}

@fragment
fn fs_main(input: FragmentInput) -> Pixel {
  let color = computeColor(input);
  return Pixel(vec4f(color.rgb * color.a, color.a), encodePickId(input.pickToken));
}
`;

const DAM_STYLE_WGSL = `
fn computeColor(input: FragmentInput) -> vec4f {
  let pos = input.sitePos;
  let n = normalize(input.normal);
  let mat = input.materialId;

  let resZ = hydro.waterLevels.x;
  let tailZ = hydro.waterLevels.y;
  let rainWet = hydro.weather.z;
  let dischargeNorm = hydro.gateOpenings1.z;

  // 程序化混凝土施工横缝与水平升层质感
  let concreteNoise = fbm3(pos.xy * 0.08 + vec2f(pos.z * 0.12, 0.0));
  let vertJoint = smoothstep(0.035, 0.0, abs(fract(input.uv.x * 1.15) - 0.5));
  let liftLine = smoothstep(0.04, 0.0, abs(fract(pos.z * 0.14) - 0.5));

  var baseColor = vec3f(0.68, 0.67, 0.64);
  var roughness = 0.78;
  var metallic = 0.0;
  var emissive = vec3f(0.0);

  if (mat == 0u) {
    // 主坝体大体积混凝土（暖灰浇筑质感 + 横缝阴影）
    baseColor = mix(vec3f(0.62, 0.61, 0.58), vec3f(0.75, 0.73, 0.69), concreteNoise);
    baseColor = baseColor * (1.0 - vertJoint * 0.14 - liftLine * 0.07);
    roughness = 0.76;
  } else if (mat == 1u) {
    // 溢流堰与消力池抗冲磨高标号混凝土（略偏深冷灰，泄洪时表面浸湿强反光）
    baseColor = mix(vec3f(0.46, 0.48, 0.50), vec3f(0.58, 0.59, 0.60), concreteNoise);
    baseColor = baseColor * (1.0 - liftLine * 0.08);
    roughness = mix(0.68, 0.24, dischargeNorm);
  } else if (mat == 2u) {
    // 弧形钢闸门与支臂防锈涂装钢材（工业海蓝灰 + 水平肋板线）
    let rib = smoothstep(0.05, 0.0, abs(fract(input.uv.y * 6.0) - 0.5));
    baseColor = mix(vec3f(0.16, 0.28, 0.37), vec3f(0.24, 0.37, 0.47), concreteNoise) * (1.0 - rib * 0.22);
    roughness = 0.36;
    metallic = 0.58;
  } else if (mat == 3u) {
    // 坝顶黄色门式启闭机（醒目工程安全黄）
    baseColor = mix(vec3f(0.86, 0.64, 0.08), vec3f(0.95, 0.74, 0.14), concreteNoise * 0.4);
    roughness = 0.38;
    metallic = 0.35;
  } else if (mat == 4u) {
    // 坝顶交通桥沥青路面 + 白色边线与中虚线
    let edgeLine = step(0.88, abs(input.uv.y * 2.0 - 1.0));
    let centerDash = step(abs(input.uv.y - 0.5), 0.04) * step(0.45, fract(input.uv.x * 1.4));
    baseColor = mix(vec3f(0.16, 0.17, 0.19), vec3f(0.86, 0.87, 0.88), max(edgeLine * 0.85, centerDash * 0.75));
    roughness = mix(0.82, 0.25, rainWet);
  } else if (mat == 5u) {
    // 坝后水电站厂房外墙与蓝灰透视窗带
    let winRow = step(0.35, fract(pos.z * 0.11)) * step(fract(pos.z * 0.11), 0.72);
    let winCol = step(0.12, fract((pos.x + pos.y) * 0.14)) * step(fract((pos.x + pos.y) * 0.14), 0.86);
    let isGlass = winRow * winCol * step(abs(n.z), 0.5);
    baseColor = mix(vec3f(0.76, 0.78, 0.80), vec3f(0.14, 0.24, 0.34), isGlass);
    roughness = mix(0.66, 0.16, isGlass);
    metallic = isGlass * 0.45;
  } else if (mat == 6u) {
    // 压力引水钢管（深色防腐金属漆 + 法兰环）
    let flange = smoothstep(0.06, 0.0, abs(fract(input.uv.y * 1.5) - 0.5));
    baseColor = mix(vec3f(0.20, 0.23, 0.26), vec3f(0.32, 0.36, 0.40), flange);
    roughness = 0.34;
    metallic = 0.65;
  } else if (mat == 7u) {
    // 上游水位标尺塔：uv.y 直接为局部高程 zLocal（对应海拔 400 + zLocal）
    let zM = input.uv.y;
    var bandColor = vec3f(0.18, 0.34, 0.56); // < 475 m 死水位
    if (zM >= 167.0) {
      bandColor = vec3f(0.88, 0.16, 0.16); // >= 567 m 校核洪水位（红色警戒）
    } else if (zM >= 155.0) {
      bandColor = vec3f(0.92, 0.46, 0.10); // 555–567 m 超正常蓄水位
    } else if (zM >= 135.0) {
      bandColor = vec3f(0.90, 0.74, 0.12); // 535–555 m 汛限～正常蓄水位（琥珀）
    } else if (zM >= 118.0) {
      bandColor = vec3f(0.12, 0.66, 0.52); // 518–535 m 堰顶～汛限安全区（青绿）
    }
    let tick2m = step(0.5, fract(zM * 0.25));
    let major10m = step(0.88, fract(zM * 0.1));
    let tickMask = step(0.15, input.uv.x) * step(input.uv.x, 0.85);
    baseColor = mix(bandColor, vec3f(0.96, 0.97, 0.98), max(tick2m * 0.45, major10m * 0.9) * tickMask);
    roughness = 0.42;
  } else {
    // 护栏、灯柱与警示设施
    baseColor = vec3f(0.84, 0.86, 0.89);
    roughness = 0.35;
    metallic = 0.4;
    // 阴雨天坝顶路灯微微亮起暖光，增强暴雨氛围辨识度
    emissive = vec3f(0.95, 0.76, 0.42) * smoothstep(0.45, 0.90, hydro.weather.w) * 0.28;
  }

  // 上游水位浸润痕、下游尾水飞沫浸湿与降雨全局湿润变暗
  let upstreamWaterWet = smoothstep(resZ + 3.0, resZ - 1.5, pos.z) * smoothstep(-5.0, 8.0, pos.y);
  let tailWet = smoothstep(tailZ + 12.0, tailZ - 1.0, pos.z) * smoothstep(-10.0, -45.0, pos.y);
  let spillSprayWet = select(0.0, dischargeNorm * 0.85, mat == 1u || mat == 2u);
  let totalWet = clamp(max(max(rainWet, damObject.objectMeta.y), max(upstreamWaterWet, max(tailWet, spillSprayWet))), 0.0, 1.0);

  baseColor = mix(baseColor, baseColor * vec3f(0.58, 0.61, 0.64), totalWet * (1.0 - metallic * 0.5) * 0.68);
  roughness = mix(roughness, 0.18, totalWet * 0.75);

  // 简化物理高光光照（GGX 近似高光 + 半球天光 + 暴雨闪电）
  let sunDir = normalize(hydro.sunAndSky.xyz);
  let viewDir = normalize(hydro.cameraLocal.xyz - pos);
  let halfVec = normalize(sunDir + viewDir);
  let cloud = hydro.weather.w;

  let ndotl = max(dot(n, sunDir), 0.0);
  let ndoth = max(dot(n, halfVec), 0.0);
  let sunStrength = mix(1.12, 0.26, cloud);
  let sunColor = mix(vec3f(1.0, 0.96, 0.88), vec3f(0.70, 0.76, 0.84), cloud);
  let skyAmbient = mix(vec3f(0.32, 0.44, 0.58), vec3f(0.24, 0.29, 0.36), cloud);
  let groundAmbient = mix(vec3f(0.20, 0.19, 0.18), vec3f(0.12, 0.13, 0.15), cloud);
  let hemi = mix(groundAmbient, skyAmbient, n.z * 0.5 + 0.5);

  let specExp = mix(96.0, 10.0, roughness);
  let fresnel = pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), 4.0);
  let specColor = mix(vec3f(0.06 + 0.22 * totalWet), baseColor, metallic);
  let spec = pow(ndoth, specExp) * (0.25 + 0.85 * (1.0 - roughness)) * (specColor + vec3f(fresnel * 0.35));

  let lightning = hydro.wind.w * vec3f(0.26, 0.30, 0.40) * (0.45 + 0.55 * n.z);
  var lit = baseColor * (hemi * hydro.sunAndSky.w + sunColor * ndotl * sunStrength) + sunColor * spec + lightning + emissive;
  lit = applyValleyHaze(lit, pos);
  return vec4f(lit, 1.0);
}
`;

/**
 * 向 `ShaderAssembler` 注册峡谷地形与 3D 大坝/闸门全部渲染模板与模块（幂等）。
 *
 * @param assembler - L2 ShaderAssembler 实例
 * @example
 * registerCanyonAndDamShaders(services.shaderAssembler);
 * @stability experimental
 */
export function registerCanyonAndDamShaders(assembler: ReservoirShaderAssembler): void {
  registerReservoirSiteModules(assembler);

  if (!assembler.getModule('geometry', MODULE_TERRAIN_GEOMETRY)) {
    assembler.registerRenderTemplate({
      id: TEMPLATE_CANYON_TERRAIN,
      vertexCode: TERRAIN_VERTEX_TEMPLATE,
      fragmentCode: TERRAIN_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: MODULE_TERRAIN_GEOMETRY,
      wgslCode: TERRAIN_GEOMETRY_WGSL,
    });
    assembler.registerModule({
      type: 'style',
      id: MODULE_TERRAIN_STYLE,
      wgslCode: TERRAIN_STYLE_WGSL,
    });
  }

  if (!assembler.getModule('geometry', MODULE_DAM_GEOMETRY)) {
    assembler.registerRenderTemplate({
      id: TEMPLATE_DAM_STRUCTURE,
      vertexCode: DAM_VERTEX_TEMPLATE,
      fragmentCode: DAM_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: MODULE_DAM_GEOMETRY,
      wgslCode: DAM_GEOMETRY_WGSL,
    });
    assembler.registerModule({
      type: 'style',
      id: MODULE_DAM_STYLE,
      wgslCode: DAM_STYLE_WGSL,
    });
  }
}

/** 峡谷地形 ShaderAssembler 变体键（供 PipelineCache 复用）。 */
export const VARIANT_CANYON_TERRAIN = {
  template: TEMPLATE_CANYON_TERRAIN,
  projection: MODULE_SITE_PROJECTION,
  geometry: MODULE_TERRAIN_GEOMETRY,
  style: MODULE_TERRAIN_STYLE,
  features: [MODULE_SITE_COMMON_FEATURE],
} as const;

/** 3D 大坝与可动闸门 ShaderAssembler 变体键。 */
export const VARIANT_DAM_STRUCTURE = {
  template: TEMPLATE_DAM_STRUCTURE,
  projection: MODULE_SITE_PROJECTION,
  geometry: MODULE_DAM_GEOMETRY,
  style: MODULE_DAM_STYLE,
  features: [MODULE_SITE_COMMON_FEATURE],
} as const;
