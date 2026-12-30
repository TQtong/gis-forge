// ============================================================
// scene/reservoir/shaders/rain-particle-shaders.ts
// GPU Compute 3D 真实降雨仿真与速度拉伸雨丝渲染、
// GPU Compute 泄洪水花/消力池飘散水雾仿真与软粒子渲染（含晴天微彩虹光泽）、
// 以及峡谷上空动态 FBM 乌云层着色器。
// 全部经由 L2 ShaderAssembler（Compute + Render）组装。
// ============================================================

import { DAM_ARCH_RADIUS_M } from '../canyon-terrain.ts';
import { DAM_FLIP_BUCKET_LOCAL_Z, SPILLWAY_BAY_PITCH_M } from '../dam-geometry.ts';
import { FLIP_BUCKET_ANGLE_RAD, GRAVITY_MS2 } from '../hydrology-engine.ts';
import {
  HYDRO_ENV_STRUCT_WGSL,
  MODULE_COMPUTE_COMMON_FEATURE,
  MODULE_SITE_COMMON_FEATURE,
  MODULE_SITE_PROJECTION,
  registerReservoirSiteModules,
  SITE_FRAME_STRUCT_WGSL,
  type ReservoirShaderAssembler,
} from './site-projection.ts';

// ======================== 粒子缓冲结构与模板常量 ========================

/** 单颗 GPU 粒子字节大小：`32 bytes`（2 × `vec4f`，严格 16 字节对齐）。 */
export const PARTICLE_STRIDE_BYTES = 32;

/** 单颗 GPU 粒子浮点数量（8 floats）。 */
export const PARTICLE_STRIDE_FLOATS = 8;

/** Compute 工作组线程数（64 线程，契合全平台 GPU Wavefront/Warp）。 */
export const PARTICLE_WORKGROUP_SIZE = 64;

/** Compute 模板标识。 */
export const TEMPLATE_RAIN_COMPUTE = 'dam-rain-compute-v1';
export const TEMPLATE_DISCHARGE_COMPUTE = 'dam-discharge-compute-v1';

/** Render 模板与模块标识。 */
export const TEMPLATE_RAIN_STREAKS = 'dam-rain-streaks-v1';
export const MODULE_RAIN_STREAKS_GEOM = 'dam-rain-streaks-geom-v1';
export const MODULE_RAIN_STREAKS_STYLE = 'dam-rain-streaks-style-v1';

export const TEMPLATE_DISCHARGE_PARTICLES = 'dam-discharge-particles-v1';
export const MODULE_DISCHARGE_PARTICLES_GEOM = 'dam-discharge-particles-geom-v1';
export const MODULE_DISCHARGE_PARTICLES_STYLE = 'dam-discharge-particles-style-v1';

export const TEMPLATE_STORM_CLOUDS = 'dam-storm-clouds-v1';
export const MODULE_STORM_CLOUDS_GEOM = 'dam-storm-clouds-geom-v1';
export const MODULE_STORM_CLOUDS_STYLE = 'dam-storm-clouds-style-v1';

const PARTICLE_STRUCT_WGSL = `
struct SimParticle {
  posData: vec4f,
  velData: vec4f,
}
`;

// ======================== 1. GPU Compute：3D 真实降雨仿真 ========================

const RAIN_COMPUTE_TEMPLATE = `
{{FEATURE_MODULES}}
${PARTICLE_STRUCT_WGSL}
@group(0) @binding(2) var<storage, read_write> rainDrops: array<SimParticle>;

@compute @workgroup_size(${PARTICLE_WORKGROUP_SIZE})
fn cs_main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  let total = arrayLength(&rainDrops);
  if (idx >= total) {
    return;
  }

  let dt = clamp(hydro.fogAndPick.w, 0.0, 0.05);
  let rainNorm = hydro.weather.y;
  var p = rainDrops[idx];

  // 无雨时休眠粒子于地面以下，免去无谓碰撞计算
  if (rainNorm <= 0.005) {
    p.posData.z = -999.0;
    rainDrops[idx] = p;
    return;
  }

  let seed = p.posData.w;
  let t = hydro.waterLevels.w;

  // 75% 雨滴以相机局部坐标为中心做环形空间跟随（任意拉近/贴近坝面均雨密有层次），
  // 25% 锁定于大坝与核心库盆区（远眺全景依然呈现浑厚连贯的峡谷雨幕）。
  let isCoreLock = (idx & 3u) == 0u;
  let camAnchor = clamp(hydro.cameraLocal.xy, vec2f(-1250.0), vec2f(1250.0));
  let centerXY = select(camAnchor, vec2f(0.0, 140.0), isCoreLock);
  let halfBox = select(480.0, 580.0, isCoreLock);
  let span = halfBox * 2.0;

  // 真实下落末速度 (-26 ~ -44 m/s) + 水平风速吹偏（形成清晰倾斜雨丝）
  let fallSpeed = -(26.0 + 18.0 * fract(seed * 7.13) + rainNorm * 8.0);
  let windDrift = hydro.wind.xy * (1.35 + 0.55 * fract(seed * 13.7));
  p.velData = vec4f(windDrift.x, windDrift.y, fallSpeed, 0.72 + 0.65 * fract(seed * 19.3));

  // 推进 3D 空间位置并在水平方向做无缝模环绕
  var pos = p.posData.xyz + p.velData.xyz * dt;
  let rel = pos.xy - centerXY;
  if (abs(rel.x) > halfBox) {
    pos.x = centerXY.x + (fract((rel.x + halfBox) / span) * span - halfBox);
  }
  if (abs(rel.y) > halfBox) {
    pos.y = centerXY.y + (fract((rel.y + halfBox) / span) * span - halfBox);
  }

  // 与真实 256×256 峡谷地形和水面高度场执行精确碰撞判定，雨滴触水/触地即重生
  let hf = sampleHeightfield(pos.xy);
  let waterZ = select(select(-999.0, hydro.waterLevels.y, hf.w < -0.05), hydro.waterLevels.x, hf.w > 0.05);
  let floorZ = max(hf.x, waterZ);
  let roofZ = clamp(max(hydro.cameraLocal.z + 240.0, floorZ + 220.0), 320.0, 660.0);

  if (pos.z <= floorZ || pos.z > roofZ + 120.0 || p.posData.z < -500.0) {
    let h1 = hash11(seed * 123.4 + t * 0.73 + f32(idx) * 0.0017);
    let h2 = hash11(seed * 317.9 + t * 1.19 + f32(idx) * 0.0031);
    let h3 = hash11(seed * 541.3 + t * 0.41);
    pos.x = centerXY.x + (h1 - 0.5) * span;
    pos.y = centerXY.y + (h2 - 0.5) * span;
    pos.z = mix(floorZ + 45.0, roofZ, h3);
  }

  p.posData = vec4f(pos, seed);
  rainDrops[idx] = p;
}
`;

// ======================== 2. Render：3D 速度拉伸真实雨丝 ========================

const RAIN_STREAKS_VERTEX_TEMPLATE = `
struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) uv: vec2f,
  @location(1) alphaFactor: f32,
  @location(2) sitePos: vec3f,
}

{{PROJECTION_MODULE}}
${PARTICLE_STRUCT_WGSL}
@group(1) @binding(0) var<storage, read> rainDrops: array<SimParticle>;
{{FEATURE_MODULES}}
{{GEOMETRY_MODULE}}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VertexOutput {
  return processVertex(vid, iid);
}
`;

const RAIN_STREAKS_GEOM_WGSL = `
fn processVertex(vid: u32, iid: u32) -> VertexOutput {
  var out: VertexOutput;
  let p = rainDrops[iid];
  let rainNorm = hydro.weather.y;
  if (p.posData.z < -100.0 || rainNorm <= 0.005) {
    out.clipPosition = vec4f(0.0, 0.0, -1.0, 1.0);
    out.uv = vec2f(0.0);
    out.alphaFactor = 0.0;
    out.sitePos = vec3f(0.0);
    return out;
  }

  // 6 顶点展开一个面向相机的速度拉伸四边形（0..5 两三角形）
  var cornerTable = array<vec2f, 6>(
    vec2f(-1.0, 0.0),
    vec2f( 1.0, 0.0),
    vec2f( 1.0, 1.0),
    vec2f(-1.0, 0.0),
    vec2f( 1.0, 1.0),
    vec2f(-1.0, 1.0)
  );
  let corner = cornerTable[vid];

  let headPos = p.posData.xyz;
  let vel = p.velData.xyz;
  let speed = max(length(vel), 1.0);
  let velDir = vel / speed;

  let toCam = hydro.cameraLocal.xyz - headPos;
  let camDist = length(toCam);
  let viewDir = toCam / max(camDist, 0.001);

  // 侧向基向量垂直于速度方向与视线方向，保证无论仰视/俯视雨丝始终有清晰受光宽度
  var side = cross(velDir, viewDir);
  let sideLen = length(side);
  side = select(siteFrame.camRight.xyz, side / sideLen, sideLen > 0.01);

  // 随视距自适应钳制雨丝宽长，近处锐利纤细、远景自然汇成柔和银白雨幕
  let streakLen = clamp(speed * 0.145 * p.velData.w, 3.2, 10.5);
  let streakHalfW = clamp(0.095 + camDist * 0.00058, 0.11, 0.55);

  let worldPos = headPos - velDir * (corner.y * streakLen) + side * (corner.x * streakHalfW);
  let distFade = (1.0 - smoothstep(420.0, 960.0, camDist)) * smoothstep(1.5, 14.0, camDist);

  out.clipPosition = projectPosition(worldPos);
  out.uv = vec2f(corner.x * 0.5 + 0.5, corner.y);
  out.alphaFactor = distFade * (0.28 + 0.58 * rainNorm);
  out.sitePos = worldPos;
  return out;
}
`;

const RAIN_STREAKS_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) uv: vec2f,
  @location(1) alphaFactor: f32,
  @location(2) sitePos: vec3f,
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
  if (color.a <= 0.008) {
    discard;
  }
  return Pixel(vec4f(color.rgb * color.a, color.a), vec4f(0.0));
}
`;

const RAIN_STREAKS_STYLE_WGSL = `
fn computeColor(input: FragmentInput) -> vec4f {
  let u = input.uv.x;
  let v = input.uv.y;
  // 横向中心亮边缘柔化，纵向雨滴前锋略亮、拖尾自然渐隐
  let across = 1.0 - abs(u * 2.0 - 1.0);
  let acrossSoft = across * across;
  let alongSoft = smoothstep(0.0, 0.14, v) * (1.0 - smoothstep(0.32, 1.0, v));
  let alpha = clamp(acrossSoft * alongSoft * input.alphaFactor, 0.0, 0.72);
  let flash = hydro.wind.w;
  let baseCol = vec3f(0.76, 0.84, 0.92) + vec3f(0.24, 0.28, 0.36) * flash;
  return vec4f(baseCol, alpha);
}
`;

// ======================== 3. GPU Compute：泄洪水花与风吹消力池水雾 ========================

const DISCHARGE_COMPUTE_TEMPLATE = `
{{FEATURE_MODULES}}
${PARTICLE_STRUCT_WGSL}
@group(0) @binding(2) var<storage, read_write> sprayParticles: array<SimParticle>;

@compute @workgroup_size(${PARTICLE_WORKGROUP_SIZE})
fn cs_main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  let total = arrayLength(&sprayParticles);
  if (idx >= total) {
    return;
  }

  let dt = clamp(hydro.fogAndPick.w, 0.0, 0.05);
  let t = hydro.waterLevels.w;
  let bayIdx = i32(idx % 5u);
  let opening = getGateOpening(bayIdx);
  let vExit = hydro.gateOpenings1.w;
  let tailZ = hydro.waterLevels.y;
  let headM = max(0.0, hydro.waterLevels.x - hydro.basinParams.z);

  var p = sprayParticles[idx];
  // velData.w 正值表示高速飞溅水滴 (maxLife = velData.w)，负值表示飘散水雾团 (maxLife = -velData.w)
  let isMist = (idx % 3u) != 0u;
  var age = p.posData.w;
  let maxLife = max(abs(p.velData.w), 0.5);

  if (age >= 0.0) {
    age = age + dt;
  }

  let shouldRespawn = age < 0.0 || age >= maxLife;
  if (shouldRespawn) {
    if (opening <= 0.015 || vExit <= 0.8 || headM <= 0.1) {
      // 对应闸孔关闭或断流：休眠至不可见状态
      p.posData = vec4f(0.0, 0.0, -999.0, -1.0);
      p.velData = vec4f(0.0, 0.0, 0.0, 1.0);
      sprayParticles[idx] = p;
      return;
    }

    // 按当前水位与鼻坎流速精确计算该孔挑流水舌在消力池的实时落水冲击中心
    let arcS = f32(bayIdx - 2) * ${SPILLWAY_BAY_PITCH_M};
    let theta = arcS / ${DAM_ARCH_RADIUS_M};
    let sTh = sin(theta);
    let cTh = cos(theta);
    let lipR = ${DAM_ARCH_RADIUS_M} - 55.5;
    let lipPos = vec3f(lipR * sTh, lipR * cTh - ${DAM_ARCH_RADIUS_M}, ${DAM_FLIP_BUCKET_LOCAL_Z} + 1.25);
    let cosAng = ${Math.cos(FLIP_BUCKET_ANGLE_RAD)};
    let sinAng = ${Math.sin(FLIP_BUCKET_ANGLE_RAD)};
    let exitDir = vec3f(-sTh * cosAng, -cTh * cosAng, sinAng);

    let baySpeed = vExit * (0.62 + 0.38 * sqrt(opening));
    let v0 = exitDir * baySpeed;
    let g = ${GRAVITY_MS2};
    let dropH = max(1.0, lipPos.z - tailZ);
    let tFlight = (v0.z + sqrt(max(0.0, v0.z * v0.z + 2.0 * g * dropH))) / g;
    let impactXY = lipPos.xy + v0.xy * tFlight + hydro.wind.xy * (0.14 * tFlight * tFlight);

    let h1 = hash11(f32(idx) * 1.13 + t * 3.17);
    let h2 = hash11(f32(idx) * 2.71 + t * 4.53);
    let h3 = hash11(f32(idx) * 4.37 + t * 2.11);
    let angle = h1 * 6.2831853;
    let rad = sqrt(h2) * (10.0 + 14.0 * opening);

    let spawnPos = vec3f(
      impactXY.x + cos(angle) * rad,
      impactXY.y + sin(angle) * rad * 1.35,
      tailZ + 0.6 + h3 * 3.5
    );

    if (isMist) {
      // 翻腾升起并随风向峡谷下游飘散的细腻白雾团
      let life = 2.6 + h3 * 3.4;
      let vel = vec3f(
        cos(angle) * (2.5 + h1 * 5.0) + hydro.wind.x * 0.85,
        sin(angle) * (3.0 + h2 * 5.5) - 4.5 + hydro.wind.y * 0.85,
        8.5 + h3 * 13.5 * (0.5 + 0.5 * opening)
      );
      p.posData = vec4f(spawnPos, h2 * 0.35);
      p.velData = vec4f(vel, -life);
    } else {
      // 高动能飞溅水花液滴（四散喷射后受重力落回消力池）
      let life = 1.0 + h3 * 1.5;
      let vel = vec3f(
        cos(angle) * (6.0 + h1 * 14.0) + hydro.wind.x * 0.35,
        sin(angle) * (6.0 + h2 * 14.0) - 7.0 + hydro.wind.y * 0.35,
        14.0 + h3 * 20.0 * (0.45 + 0.55 * opening)
      );
      p.posData = vec4f(spawnPos, 0.0);
      p.velData = vec4f(vel, life);
    }
    sprayParticles[idx] = p;
    return;
  }

  // 推进已存活粒子动力学
  var pos = p.posData.xyz;
  var vel = p.velData.xyz;
  if (p.velData.w < 0.0) {
    // 水雾团：受空气阻尼与风场裹挟，缓慢向上蒸腾扩散
    let targetWind = vec3f(hydro.wind.x * 1.15, hydro.wind.y * 1.15 - 3.2, 4.2);
    vel = mix(vel, targetWind, clamp(dt * 1.35, 0.0, 1.0));
    pos = pos + vel * dt;
  } else {
    // 飞溅水花：受重力下落并带空气阻力，与下游河谷地形及尾水面执行真实碰撞
    vel.z = vel.z - ${GRAVITY_MS2} * dt;
    vel.x = vel.x * (1.0 - dt * 0.35);
    vel.y = vel.y * (1.0 - dt * 0.35);
    pos = pos + vel * dt;
    let floorZ = max(tailZ, sampleHeightfield(pos.xy).x);
    if (pos.z < floorZ - 1.0) {
      age = maxLife + 0.1;
    }
  }

  p.posData = vec4f(pos, age);
  p.velData = vec4f(vel, p.velData.w);
  sprayParticles[idx] = p;
}
`;

// ======================== 4. Render：泄洪水花与消力池水雾软粒子 ========================

const DISCHARGE_PARTICLES_VERTEX_TEMPLATE = `
struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) uv: vec2f,
  @location(1) particleMeta: vec4f,
  @location(2) sitePos: vec3f,
}

{{PROJECTION_MODULE}}
${PARTICLE_STRUCT_WGSL}
@group(1) @binding(0) var<storage, read> sprayParticles: array<SimParticle>;
{{FEATURE_MODULES}}
{{GEOMETRY_MODULE}}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VertexOutput {
  return processVertex(vid, iid);
}
`;

const DISCHARGE_PARTICLES_GEOM_WGSL = `
fn processVertex(vid: u32, iid: u32) -> VertexOutput {
  var out: VertexOutput;
  let p = sprayParticles[iid];
  let age = p.posData.w;
  if (age < 0.0 || p.posData.z < -100.0) {
    out.clipPosition = vec4f(0.0, 0.0, -1.0, 1.0);
    out.uv = vec2f(0.0);
    out.particleMeta = vec4f(0.0);
    out.sitePos = vec3f(0.0);
    return out;
  }

  let isMist = p.velData.w < 0.0;
  let maxLife = max(abs(p.velData.w), 0.5);
  let lifeNorm = clamp(age / maxLife, 0.0, 1.0);

  var cornerTable = array<vec2f, 6>(
    vec2f(-1.0, -1.0),
    vec2f( 1.0, -1.0),
    vec2f( 1.0,  1.0),
    vec2f(-1.0, -1.0),
    vec2f( 1.0,  1.0),
    vec2f(-1.0,  1.0)
  );
  let c = cornerTable[vid];

  // 水雾随生命周期自然膨胀成庞大翻涌白雾，飞溅水花保持紧致轻盈
  let radius = select(1.4 + lifeNorm * 1.9, 10.0 + lifeNorm * 26.0, isMist);
  let worldPos =
    p.posData.xyz +
    siteFrame.camRight.xyz * (c.x * radius) +
    siteFrame.camUp.xyz * (c.y * radius);

  out.clipPosition = projectPosition(worldPos);
  out.uv = c * 0.5 + vec2f(0.5);
  out.particleMeta = vec4f(lifeNorm, select(0.0, 1.0, isMist), hash11(f32(iid) * 0.37), 0.0);
  out.sitePos = worldPos;
  return out;
}
`;

const DISCHARGE_PARTICLES_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) uv: vec2f,
  @location(1) particleMeta: vec4f,
  @location(2) sitePos: vec3f,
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
  if (color.a <= 0.008) {
    discard;
  }
  return Pixel(vec4f(color.rgb * color.a, color.a), vec4f(0.0));
}
`;

const DISCHARGE_PARTICLES_STYLE_WGSL = `
fn computeColor(input: FragmentInput) -> vec4f {
  let lifeNorm = input.particleMeta.x;
  let isMist = input.particleMeta.y > 0.5;
  let seed = input.particleMeta.z;
  let centered = input.uv * 2.0 - vec2f(1.0);
  let r2 = dot(centered, centered);
  if (r2 >= 1.0) {
    return vec4f(0.0);
  }

  let cloud = hydro.weather.w;
  let flash = hydro.wind.w;
  let puffNoise = fbm3(input.uv * 3.4 + vec2f(seed * 9.0, hydro.waterLevels.w * 0.25));
  let radial = pow(1.0 - r2, select(1.8, 2.2, isMist));
  let lifeFade = smoothstep(0.0, 0.14, lifeNorm) * (1.0 - smoothstep(0.42, 1.0, lifeNorm));

  var alpha = select(radial * lifeFade * 0.72, radial * (0.55 + 0.45 * puffNoise) * lifeFade * 0.34, isMist);
  var rgb = mix(vec3f(0.95, 0.98, 1.0), vec3f(0.72, 0.79, 0.86), cloud * 0.72) + vec3f(0.22, 0.25, 0.32) * flash;

  // 晴朗或少云时，日光穿过水雾产生克制的自然微彩虹光学散射（真实大坝泄洪奇观）
  if (isMist && cloud < 0.52) {
    let viewDir = normalize(input.sitePos - hydro.cameraLocal.xyz);
    let sunDir = normalize(hydro.sunAndSky.xyz);
    // 虹角约 42° (cos(138°) ≈ -0.743)
    let antiSolarCos = dot(viewDir, -sunDir);
    let bowBand = exp(-pow((antiSolarCos - 0.743) * 18.0, 2.0)) * (1.0 - cloud * 1.9);
    let spectrumT = clamp((antiSolarCos - 0.68) * 8.0, 0.0, 1.0);
    let rainbowCol = vec3f(
      0.5 + 0.5 * cos(6.283 * (spectrumT + 0.00)),
      0.5 + 0.5 * cos(6.283 * (spectrumT + 0.33)),
      0.5 + 0.5 * cos(6.283 * (spectrumT + 0.67))
    );
    rgb = mix(rgb, rainbowCol, clamp(bowBand * 0.32, 0.0, 0.32));
  }

  return vec4f(applyValleyHaze(rgb, input.sitePos), clamp(alpha, 0.0, 0.85));
}
`;

// ======================== 5. Render：峡谷上空动态 FBM 乌云天幕 ========================

const STORM_CLOUDS_VERTEX_TEMPLATE = `
struct VertexInput {
  @location(0) xy: vec2f,
}

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) sitePos: vec3f,
  @location(1) edgeFactor: f32,
}

{{PROJECTION_MODULE}}
{{FEATURE_MODULES}}
{{GEOMETRY_MODULE}}

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  return processVertex(input);
}
`;

const STORM_CLOUDS_GEOM_WGSL = `
fn processVertex(input: VertexInput) -> VertexOutput {
  let xy = input.xy;
  let rNorm = length(xy) / hydro.basinParams.x;
  // 穹顶云底高度随降雨加重略微压低（zLocal = 560..660 m，位于群峰上方）
  let baseAlt = mix(650.0, 560.0, hydro.weather.w);
  let domeZ = baseAlt - rNorm * rNorm * 95.0;
  let sitePos = vec3f(xy.x, xy.y, domeZ);

  var out: VertexOutput;
  out.clipPosition = projectPosition(sitePos);
  out.sitePos = sitePos;
  out.edgeFactor = 1.0 - smoothstep(0.58, 0.98, rNorm);
  return out;
}
`;

const STORM_CLOUDS_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) sitePos: vec3f,
  @location(1) edgeFactor: f32,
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
  return Pixel(vec4f(color.rgb * color.a, color.a), vec4f(0.0));
}
`;

const STORM_CLOUDS_STYLE_WGSL = `
fn computeColor(input: FragmentInput) -> vec4f {
  let cloudCover = hydro.weather.w;
  if (cloudCover <= 0.08 || input.edgeFactor <= 0.01) {
    return vec4f(0.0);
  }

  let t = hydro.waterLevels.w;
  let drift = hydro.wind.xy * t * 0.0018 + vec2f(t * 0.012, -t * 0.008);
  let uv = input.sitePos.xy * 0.0014 + drift;
  let n1 = fbm3(uv);
  let n2 = fbm3(uv * 2.35 - drift * 1.4);
  let densityRaw = n1 * 0.65 + n2 * 0.35;

  // 云量阈值随 cloudCover 平滑扩张：晴天仅偶见零星高空浮云，暴雨则形成厚重翻滚积雨云层
  let threshold = mix(0.72, 0.20, cloudCover);
  let cloudMask = smoothstep(threshold, threshold + 0.38, densityRaw) * input.edgeFactor;
  if (cloudMask <= 0.01) {
    return vec4f(0.0);
  }

  let rainNorm = hydro.weather.y;
  let flash = hydro.wind.w;
  let sunnyCloud = mix(vec3f(0.92, 0.95, 0.99), vec3f(0.76, 0.82, 0.90), densityRaw);
  let stormBase = mix(vec3f(0.30, 0.35, 0.42), vec3f(0.14, 0.17, 0.22), densityRaw);
  var rgb = mix(sunnyCloud, stormBase, clamp(cloudCover * 0.75 + rainNorm * 0.45, 0.0, 1.0));

  // 云内闪电照亮云层薄缝，产生极具戏剧张力的雷暴天穹
  let boltGlow = smoothstep(0.35, 0.75, n2) * flash;
  rgb = rgb + vec3f(0.72, 0.80, 0.98) * boltGlow;

  // 透视俯瞰角度高过云层时降低云层遮挡不透明度，防止高空俯瞰彻底挡住大坝与水库
  let camAboveFade = 1.0 - smoothstep(460.0, 920.0, hydro.cameraLocal.z);
  let alpha = clamp(cloudMask * mix(0.28, 0.78, cloudCover) * (0.28 + 0.72 * camAboveFade), 0.0, 0.78);
  return vec4f(rgb, alpha);
}
`;

/**
 * 向 `ShaderAssembler` 注册降雨 Compute/Render、泄洪水花水雾 Compute/Render 及动态乌云着色器（幂等）。
 *
 * @param assembler - L2 ShaderAssembler 实例
 * @example
 * registerRainAndParticleShaders(services.shaderAssembler);
 * @stability experimental
 */
export function registerRainAndParticleShaders(assembler: ReservoirShaderAssembler): void {
  registerReservoirSiteModules(assembler);

  if (!assembler.getModule('geometry', MODULE_RAIN_STREAKS_GEOM)) {
    assembler.registerComputeTemplate({
      id: TEMPLATE_RAIN_COMPUTE,
      code: RAIN_COMPUTE_TEMPLATE,
    });
    assembler.registerComputeTemplate({
      id: TEMPLATE_DISCHARGE_COMPUTE,
      code: DISCHARGE_COMPUTE_TEMPLATE,
    });

    assembler.registerRenderTemplate({
      id: TEMPLATE_RAIN_STREAKS,
      vertexCode: RAIN_STREAKS_VERTEX_TEMPLATE,
      fragmentCode: RAIN_STREAKS_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: MODULE_RAIN_STREAKS_GEOM,
      wgslCode: RAIN_STREAKS_GEOM_WGSL,
    });
    assembler.registerModule({
      type: 'style',
      id: MODULE_RAIN_STREAKS_STYLE,
      wgslCode: RAIN_STREAKS_STYLE_WGSL,
    });
  }

  if (!assembler.getModule('geometry', MODULE_DISCHARGE_PARTICLES_GEOM)) {
    assembler.registerRenderTemplate({
      id: TEMPLATE_DISCHARGE_PARTICLES,
      vertexCode: DISCHARGE_PARTICLES_VERTEX_TEMPLATE,
      fragmentCode: DISCHARGE_PARTICLES_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: MODULE_DISCHARGE_PARTICLES_GEOM,
      wgslCode: DISCHARGE_PARTICLES_GEOM_WGSL,
    });
    assembler.registerModule({
      type: 'style',
      id: MODULE_DISCHARGE_PARTICLES_STYLE,
      wgslCode: DISCHARGE_PARTICLES_STYLE_WGSL,
    });
  }

  if (!assembler.getModule('geometry', MODULE_STORM_CLOUDS_GEOM)) {
    assembler.registerRenderTemplate({
      id: TEMPLATE_STORM_CLOUDS,
      vertexCode: STORM_CLOUDS_VERTEX_TEMPLATE,
      fragmentCode: STORM_CLOUDS_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: MODULE_STORM_CLOUDS_GEOM,
      wgslCode: STORM_CLOUDS_GEOM_WGSL,
    });
    assembler.registerModule({
      type: 'style',
      id: MODULE_STORM_CLOUDS_STYLE,
      wgslCode: STORM_CLOUDS_STYLE_WGSL,
    });
  }
}

/** 降雨 GPU Compute 变体键。 */
export const VARIANT_RAIN_COMPUTE = {
  template: TEMPLATE_RAIN_COMPUTE,
  features: [MODULE_COMPUTE_COMMON_FEATURE],
} as const;

/** 泄洪水花/水雾 GPU Compute 变体键。 */
export const VARIANT_DISCHARGE_COMPUTE = {
  template: TEMPLATE_DISCHARGE_COMPUTE,
  features: [MODULE_COMPUTE_COMMON_FEATURE],
} as const;

/** 3D 速度拉伸雨丝 Render 变体键。 */
export const VARIANT_RAIN_STREAKS = {
  template: TEMPLATE_RAIN_STREAKS,
  projection: MODULE_SITE_PROJECTION,
  geometry: MODULE_RAIN_STREAKS_GEOM,
  style: MODULE_RAIN_STREAKS_STYLE,
  features: [MODULE_SITE_COMMON_FEATURE],
} as const;

/** 泄洪水花与水雾 Render 变体键。 */
export const VARIANT_DISCHARGE_PARTICLES = {
  template: TEMPLATE_DISCHARGE_PARTICLES,
  projection: MODULE_SITE_PROJECTION,
  geometry: MODULE_DISCHARGE_PARTICLES_GEOM,
  style: MODULE_DISCHARGE_PARTICLES_STYLE,
  features: [MODULE_SITE_COMMON_FEATURE],
} as const;

/** 峡谷乌云天幕 Render 变体键。 */
export const VARIANT_STORM_CLOUDS = {
  template: TEMPLATE_STORM_CLOUDS,
  projection: MODULE_SITE_PROJECTION,
  geometry: MODULE_STORM_CLOUDS_GEOM,
  style: MODULE_STORM_CLOUDS_STYLE,
  features: [MODULE_SITE_COMMON_FEATURE],
} as const;
