/**
 * @file 首页原生 WebGPU + WGSL 交互式视觉画布（WebGPUHeroFX）。
 * 完全基于浏览器原生 WebGPU API（GPUBuffer、ShaderModule、RenderPipeline、Instanced Billboard Quads 与 LineList），
 * 与第二屏 GIS 业务引擎完全解耦，毫秒级首帧启动并实现三种实时变形切换的交互视觉背景：
 * - `globe`：全息经纬星云粒子球 + 程序化大陆光带 + 大气菲涅尔光晕 + 28 条动态城市飞弧；
 * - `terrain`：64×64 GPU 顶点位移地形能量波场 + 实时等高线发光纹路；
 * - `matrix`：空间计算光柱矩阵 + 轨道扫描雷达波。
 * 支持鼠标实时引力/视差交互、自由拖拽旋转、点击释放全屏 WGSL 能量冲击波与实时色系切换。
 */

import { useEffect, useRef, useState, type PointerEvent, type ReactElement } from 'react';

/** 首页 WebGPU 特效模式标识。 */
export type HeroFxMode = 'globe' | 'terrain' | 'matrix';

/** 首页 WebGPU 特效光谱色系标识。 */
export type HeroFxPalette = 'cyan' | 'violet' | 'solar';

/** WebGPU 特效组件属性。 */
export interface WebGPUHeroFXProps {
  /** 当前展示的 GPU 着色器视觉模式。 */
  readonly mode: HeroFxMode;
  /** 当前光谱色系。 */
  readonly palette: HeroFxPalette;
  /** 是否暂停自动旋转/流动动画。 */
  readonly paused: boolean;
  /** 实时回调给 HUD 的帧率与顶点数遥测。 */
  readonly onStats?: (stats: { readonly fps: number; readonly particles: number; readonly webgpu: boolean }) => void;
}

/** 实例化粒子总数（覆盖星云球/地形网格/矩阵三态变形）。 */
const PARTICLE_GRID_N = 64;
const PARTICLE_COUNT = PARTICLE_GRID_N * PARTICLE_GRID_N; // 4,096 发光粒子，兼顾极高密度与 60+ FPS

/** 球面城市发光飞弧条数与每条弧分段数。 */
const ARC_COUNT = 28;
const ARC_SEGMENTS = 36;
const ARC_VERTEX_COUNT = ARC_COUNT * ARC_SEGMENTS * 2;

/** 经纬全息网格线顶点数。 */
const RING_SEGMENTS = 96;
const RING_COUNT = 10; // 5 纬圈 + 5 经圈
const RING_VERTEX_COUNT = RING_COUNT * RING_SEGMENTS * 2;

/** 帧级 Uniform 缓冲大小（128 字节 = 8 个 vec4<f32>，严格满足 WGSL 16 字节对齐）。 */
const UNIFORM_BYTE_SIZE = 128;

/** 三套光谱主色/辅色/高光 RGB 定义（归一化 [0, 1]）。 */
const PALETTE_RGB: Record<
  HeroFxPalette,
  {
    readonly primary: readonly [number, number, number];
    readonly secondary: readonly [number, number, number];
    readonly highlight: readonly [number, number, number];
  }
> = {
  cyan: {
    primary: [0.0, 0.9, 1.0],
    secondary: [0.39, 0.4, 0.95],
    highlight: [0.96, 0.65, 0.12],
  },
  violet: {
    primary: [0.68, 0.42, 1.0],
    secondary: [0.05, 0.84, 0.96],
    highlight: [0.98, 0.45, 0.72],
  },
  solar: {
    primary: [1.0, 0.68, 0.15],
    secondary: [0.96, 0.28, 0.42],
    highlight: [0.22, 0.92, 0.98],
  },
};

/** 粒子、飞弧与背景菲涅尔光晕共用 WGSL 着色器模块。 */
const HERO_FX_WGSL = /* wgsl */ `
struct FrameUniforms {
  // x: time(s), y: aspect(w/h), z: rotY(rad), w: rotX(rad)
  timeAspectRot : vec4<f32>,
  // x: mouseNdcX, y: mouseNdcY, z: pulseAge(s), w: pulseStrength
  mousePulse    : vec4<f32>,
  // x: pulseOriginX, y: pulseOriginY, z: shiftX(中心水平偏移), w: zoomScale
  pulseShift    : vec4<f32>,
  // x: weightGlobe, y: weightTerrain, z: weightMatrix, w: dpr
  modeWeights   : vec4<f32>,
  // rgb + alpha
  colorPrimary  : vec4<f32>,
  colorSecond   : vec4<f32>,
  colorHigh     : vec4<f32>,
  // x: hoverEnergy, y: reserved, z: reserved, w: reserved
  extra         : vec4<f32>,
};

@group(0) @binding(0) var<uniform> u : FrameUniforms;

fn rotYMat(a : f32) -> mat3x3<f32> {
  let c = cos(a);
  let s = sin(a);
  return mat3x3<f32>(
    vec3<f32>( c, 0.0, -s),
    vec3<f32>(0.0, 1.0, 0.0),
    vec3<f32>( s, 0.0,  c),
  );
}

fn rotXMat(a : f32) -> mat3x3<f32> {
  let c = cos(a);
  let s = sin(a);
  return mat3x3<f32>(
    vec3<f32>(1.0, 0.0, 0.0),
    vec3<f32>(0.0,  c,  s),
    vec3<f32>(0.0, -s,  c),
  );
}

fn project3D(pos : vec3<f32>) -> vec4<f32> {
  let aspect = max(0.4, u.timeAspectRot.y);
  let camZ = 3.55 / max(0.55, u.pulseShift.w);
  let relZ = camZ - pos.z;
  let fovScale = 1.65;
  let ndcX = (pos.x * fovScale) / (max(0.25, relZ) * aspect) + u.pulseShift.z;
  let ndcY = (pos.y * fovScale) / max(0.25, relZ);
  let depth = clamp((relZ - 0.3) / 10.0, 0.0, 1.0);
  return vec4<f32>(ndcX, ndcY, depth, relZ);
}

// ── 1. 全屏深空极光与菲涅尔大气晕背景管线 ──
struct BgOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};

@vertex
fn vs_bg(@builtin(vertex_index) vid : u32) -> BgOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  var out : BgOut;
  let p = corners[vid];
  out.pos = vec4<f32>(p, 0.999, 1.0);
  out.uv = p;
  return out;
}

@fragment
fn fs_bg(in : BgOut) -> @location(0) vec4<f32> {
  let aspect = max(0.4, u.timeAspectRot.y);
  let t = u.timeAspectRot.x;
  let center = vec2<f32>(u.pulseShift.z, 0.0);
  let dVec = vec2<f32>((in.uv.x - center.x) * aspect, in.uv.y - center.y);
  let r = length(dVec);

  // 深空星云底色与柔和极光光晕（禁止对有符号差值调用 pow，避免 HLSL/D3D12 产生 NaN）
  var col = vec3<f32>(0.012, 0.020, 0.044);
  let aurora1 = exp(-r * 1.42) * 0.28;
  let haloDiff = (r - 0.52) * 7.8;
  let haloRing = exp(-(haloDiff * haloDiff)) * (0.30 + 0.06 * sin(t * 1.7)) * u.modeWeights.x;
  let mistDiff = (r - 0.59) * 3.1;
  let outerMist = exp(-(mistDiff * mistDiff)) * 0.20 * u.modeWeights.x;
  let horizonDiff = (in.uv.y + 0.14) * 2.1;
  let terrainGlow = exp(-(horizonDiff * horizonDiff)) * 0.25 * (u.modeWeights.y + u.modeWeights.z);

  col += u.colorSecond.rgb * (aurora1 + outerMist);
  col += u.colorPrimary.rgb * (haloRing + terrainGlow);

  // 鼠标追踪微弱光子光斑
  let mVec = vec2<f32>((in.uv.x - u.mousePulse.x) * aspect, in.uv.y - u.mousePulse.y);
  let mDist = length(mVec);
  col += u.colorPrimary.rgb * exp(-mDist * 3.2) * 0.20 * u.extra.x;

  // 点击扩散的能量冲击波光环
  let pAge = u.mousePulse.z;
  let pStrength = u.mousePulse.w;
  if (pStrength > 0.001 && pAge < 2.2) {
    let pVec = vec2<f32>((in.uv.x - u.pulseShift.x) * aspect, in.uv.y - u.pulseShift.y);
    let pRadius = pAge * 1.35;
    let ringDiff = (length(pVec) - pRadius) * 24.0;
    let ring = exp(-(ringDiff * ringDiff)) * (1.0 - pAge / 2.2) * pStrength;
    col += mix(u.colorPrimary.rgb, u.colorHigh.rgb, 0.45) * ring * 0.85;
  }

  return vec4<f32>(col, 1.0);
}

// ── 2. 4,096 实例化发光粒子管线（支持三态平滑变形 + 鼠标磁力扰动 + 冲击波） ──
struct ParticleOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) quadUv : vec2<f32>,
  @location(1) color : vec3<f32>,
  @location(2) alpha : f32,
};

@vertex
fn vs_particle(
  @builtin(vertex_index) vid : u32,
  @location(0) globePos : vec4<f32>,   // xyz = 球面坐标, w = 大陆高度权重
  @location(1) terrainPos : vec4<f32>, // xyz = 地形网格基准, w = 山脊特征种子
  @location(2) matrixPos : vec4<f32>,  // xyz = 矩阵列位置, w = 随机相位
) -> ParticleOut {
  let t = u.timeAspectRot.x;
  let aspect = max(0.4, u.timeAspectRot.y);

  // 模式 1：全息星云球（带微呼吸脉动与大陆浮雕微抬升）
  let landBoost = 1.0 + globePos.w * 0.045 + 0.012 * sin(t * 2.1 + matrixPos.w * 6.2831);
  let pGlobe = globePos.xyz * landBoost;

  // 模式 2：GPU 实时多频地形波场（带行进波峰与等高线闪烁）
  let tx = terrainPos.x;
  let tz = terrainPos.z;
  let wave1 = sin(tx * 2.4 + t * 0.85) * cos(tz * 2.2 - t * 0.65) * 0.34;
  let wave2 = sin((tx + tz) * 4.2 - t * 1.3) * 0.12;
  let ridge = (1.0 - abs(sin(tx * 1.7 - tz * 1.5 + t * 0.35))) * 0.36;
  let elev = (wave1 + wave2 + ridge) * (0.45 + 0.55 * terrainPos.w) - 0.16;
  let pTerrain = vec3<f32>(tx, elev, tz);

  // 模式 3：空间计算 3D 光柱矩阵与脉冲扫描波
  let radial = length(matrixPos.xz);
  let scanDiff = fract(radial * 0.45 - t * 0.32) - 0.5;
  let scanWave = exp(-(scanDiff * scanDiff) * 32.0);
  let colHeight = matrixPos.y + scanWave * 0.46 + 0.08 * sin(t * 2.5 + matrixPos.w * 9.0);
  let pMatrix = vec3<f32>(matrixPos.x, colHeight, matrixPos.z);

  // 三态权重平滑混合
  var world = pGlobe * u.modeWeights.x + pTerrain * u.modeWeights.y + pMatrix * u.modeWeights.z;

  // 旋转与视角姿态
  let rotM = rotXMat(u.timeAspectRot.w) * rotYMat(u.timeAspectRot.z);
  world = rotM * world;

  let projected = project3D(world);

  // 鼠标接近粒子时的实时径向引力抬升与高光激励
  let toMouse = vec2<f32>((projected.x - u.mousePulse.x) * aspect, projected.y - u.mousePulse.y);
  let mouseDist = length(toMouse);
  let mouseGlow = exp(-mouseDist * 4.6) * u.extra.x;
  var screenCenter = projected.xy;
  if (mouseDist > 0.001 && mouseGlow > 0.01) {
    screenCenter += normalize(toMouse) * mouseGlow * 0.032 / vec2<f32>(aspect, 1.0);
  }

  // 点击能量冲击波激励
  let pAge = u.mousePulse.z;
  let pStrength = u.mousePulse.w;
  var shockBoost = 0.0;
  if (pStrength > 0.001 && pAge < 2.2) {
    let pVec = vec2<f32>((screenCenter.x - u.pulseShift.x) * aspect, screenCenter.y - u.pulseShift.y);
    let ringDist = abs(length(pVec) - pAge * 1.35);
    shockBoost = exp(-ringDist * ringDist * 180.0) * (1.0 - pAge / 2.2) * pStrength;
  }

  // 展开屏幕对齐 Billboard 四边形（2 三角形 = 6 顶点）
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0,  1.0), vec2<f32>(-1.0,  1.0),
  );
  let corner = quad[vid];

  // 深度透视缩放 + 大陆/波峰亮度加权
  let frontMask = smoothstep(-1.15, 0.85, world.z);
  let featureWeight = mix(
    mix(0.45, 1.25, globePos.w),
    clamp((elev + 0.35) * 1.45, 0.3, 1.4),
    u.modeWeights.y + u.modeWeights.z,
  );
  let baseRadius = (0.0086 + 0.0074 * featureWeight + 0.011 * mouseGlow + 0.015 * shockBoost) / max(1.08, projected.w * 0.42);
  let offset = vec2<f32>(corner.x * baseRadius / aspect, corner.y * baseRadius);

  // 按大陆/等高线/扫描波混合三色光谱
  let contourBand = smoothstep(0.82, 0.98, abs(sin((elev + 0.5) * 18.0)));
  let mixRatio = clamp(
    globePos.w * u.modeWeights.x + contourBand * u.modeWeights.y + scanWave * u.modeWeights.z,
    0.0,
    1.0,
  );
  var col = mix(u.colorSecond.rgb, u.colorPrimary.rgb, clamp(0.32 + mixRatio * 0.68, 0.0, 1.0));
  let cityBeacon = step(0.92, globePos.w) * u.modeWeights.x;
  col = mix(col, u.colorHigh.rgb, clamp(cityBeacon * 0.92 + shockBoost * 0.92 + mouseGlow * 0.55, 0.0, 1.0));

  // 控制侧面重叠叠加亮度，保留颗粒锐度与飞弧层次
  let alpha = clamp((0.18 + 0.62 * frontMask) * (0.42 + 0.48 * featureWeight) + mouseGlow * 0.42 + shockBoost * 0.72, 0.08, 0.92);

  var out : ParticleOut;
  out.clipPos = vec4<f32>(screenCenter + offset, projected.z, 1.0);
  out.quadUv = corner;
  out.color = col;
  out.alpha = alpha;
  return out;
}

@fragment
fn fs_particle(in : ParticleOut) -> @location(0) vec4<f32> {
  let d = length(in.quadUv);
  if (d > 1.0) { discard; }
  // 炽热内核 + 柔和光学羽化光晕（纯乘法替代 pow，避免零底数或负底数未定义行为）
  let core = exp(-d * d * 8.2);
  let invD = max(0.0, 1.0 - d);
  let halo = invD * invD * 0.44;
  let intensity = core + halo;
  return vec4<f32>(in.color * (0.82 + core * 0.72), intensity * in.alpha);
}

// ── 3. 全息经纬骨架与动态城市飞弧流光管线 ──
struct LineOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) color : vec3<f32>,
  @location(1) alpha : f32,
};

@vertex
fn vs_line(
  @location(0) position : vec3<f32>,
  @location(1) arcMeta : vec4<f32>, // x = arcT [0,1], y = speed/phase, z = kind (0=ring, 1=arc), w = seed
) -> LineOut {
  let t = u.timeAspectRot.x;
  let rotM = rotXMat(u.timeAspectRot.w) * rotYMat(u.timeAspectRot.z);
  let world = rotM * position;
  let projected = project3D(world);

  let front = smoothstep(-0.85, 0.75, world.z);
  let globeVis = u.modeWeights.x;

  var col = u.colorPrimary.rgb;
  var alpha = 0.0;

  if (arcMeta.z < 0.5) {
    // 细腻经纬线网
    col = mix(u.colorSecond.rgb, u.colorPrimary.rgb, 0.52);
    alpha = (0.06 + 0.22 * front) * globeVis;
  } else {
    // 动态流光飞弧（WGSL 要求 smoothstep 的 low < high，右端淡出使用 1.0 - smoothstep）
    let head = fract(t * arcMeta.y + arcMeta.w);
    let distBehind = fract(head - arcMeta.x);
    let endFade = smoothstep(0.0, 0.06, arcMeta.x) * (1.0 - smoothstep(0.94, 1.0, arcMeta.x));
    let tailGlow = exp(-distBehind * 5.8) * endFade;
    let baseArc = 0.14 + 0.92 * tailGlow;
    col = mix(u.colorPrimary.rgb, u.colorHigh.rgb, tailGlow * 0.85);
    alpha = baseArc * (0.42 + 0.58 * front) * globeVis;
  }

  var out : LineOut;
  out.clipPos = vec4<f32>(projected.xy, projected.z, 1.0);
  out.color = col;
  out.alpha = alpha;
  return out;
}

@fragment
fn fs_line(in : LineOut) -> @location(0) vec4<f32> {
  if (in.alpha < 0.01) { discard; }
  return vec4<f32>(in.color, in.alpha);
}
`;

/**
 * 在三维单位球面上计算程序化大陆与热点权重（无需外部位图，毫秒级构建清晰星云大陆质感）。
 *
 * @param x - 球面 X
 * @param y - 球面 Y
 * @param z - 球面 Z
 * @returns 归一化权重 [0, 1]（高于 0.92 视为城市信标高光）
 */
function sampleProceduralLandWeight(x: number, y: number, z: number): number {
  const n1 = Math.sin(x * 3.1 + z * 2.2) * Math.cos(y * 2.8 - x * 1.7);
  const n2 = Math.sin(z * 5.7 - y * 4.1) * Math.cos(x * 4.9 + y * 2.3) * 0.55;
  const n3 = Math.cos((x - z) * 9.3 + y * 7.1) * 0.25;
  const raw = (n1 + n2 + n3) * 0.5 + 0.5;
  // 强调陆地边缘轮廓与稀疏城市信标
  const shaped = Math.max(0, Math.min(1, (raw - 0.34) * 1.7));
  return shaped > 0.86 ? 0.95 : shaped;
}

/**
 * 构建 4,096 粒子的三态目标几何缓冲（球面星云 / 地形网格 / 光柱矩阵）。
 *
 * @returns 每粒子 12 个 float（3×vec4）的紧凑 Float32Array
 */
function buildParticleGeometryBuffer(): Float32Array {
  const data = new Float32Array(PARTICLE_COUNT * 12);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const offset = i * 12;

    // 1. Fibonacci 球面均匀分布
    const ySphere = 1 - (i / (PARTICLE_COUNT - 1)) * 2;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - ySphere * ySphere));
    const theta = goldenAngle * i;
    const gx = Math.cos(theta) * radiusAtY;
    const gz = Math.sin(theta) * radiusAtY;
    const landW = sampleProceduralLandWeight(gx, ySphere, gz);
    const globeR = 1.06;

    data[offset + 0] = gx * globeR;
    data[offset + 1] = ySphere * globeR;
    data[offset + 2] = gz * globeR;
    data[offset + 3] = landW;

    // 2. 64×64 规则地形网格
    const row = Math.floor(i / PARTICLE_GRID_N);
    const col = i % PARTICLE_GRID_N;
    const uNorm = col / (PARTICLE_GRID_N - 1) - 0.5;
    const vNorm = row / (PARTICLE_GRID_N - 1) - 0.5;
    const ridgeSeed = 0.4 + 0.6 * Math.abs(Math.sin(uNorm * 7.5) * Math.cos(vNorm * 6.5));

    data[offset + 4] = uNorm * 3.1;
    data[offset + 5] = 0;
    data[offset + 6] = vNorm * 3.1;
    data[offset + 7] = ridgeSeed;

    // 3. 3D 空间计算光柱矩阵（按区块生成高低错落的发光城市体块）
    const mx = uNorm * 3.0;
    const mz = vNorm * 3.0;
    const blockX = Math.floor((uNorm + 0.5) * 10);
    const blockZ = Math.floor((vNorm + 0.5) * 10);
    const blockHash = Math.abs(Math.sin(blockX * 12.9898 + blockZ * 78.233) * 43758.5453) % 1;
    const radialFade = Math.max(0.15, 1.0 - Math.hypot(uNorm, vNorm) * 1.45);
    const towerY = -0.52 + blockHash * 0.95 * radialFade;
    const randPhase = ((i * 2654435761) >>> 0) / 4294967295;

    data[offset + 8] = mx;
    data[offset + 9] = towerY;
    data[offset + 10] = mz;
    data[offset + 11] = randPhase;
  }

  return data;
}

/**
 * 将经纬度转换为三维球面单位向量。
 *
 * @param lonDeg - 经度（度）
 * @param latDeg - 纬度（度）
 * @returns 单位向量 [x, y, z]
 */
function lonLatToUnit(lonDeg: number, latDeg: number): [number, number, number] {
  const lon = (lonDeg * Math.PI) / 180;
  const lat = (latDeg * Math.PI) / 180;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lon), Math.sin(lat), cosLat * Math.sin(lon)];
}

/**
 * 构建全息经纬线与 28 条全球枢纽大圆弧飞线顶点缓冲。
 *
 * @returns 每顶点 7 个 float（pos3 + meta4）的 Float32Array
 */
function buildLinesGeometryBuffer(): Float32Array {
  const totalVerts = RING_VERTEX_COUNT + ARC_VERTEX_COUNT;
  const data = new Float32Array(totalVerts * 7);
  let cursor = 0;

  const pushVertex = (
    x: number,
    y: number,
    z: number,
    arcT: number,
    speed: number,
    kind: number,
    seed: number,
  ): void => {
    data[cursor++] = x;
    data[cursor++] = y;
    data[cursor++] = z;
    data[cursor++] = arcT;
    data[cursor++] = speed;
    data[cursor++] = kind;
    data[cursor++] = seed;
  };

  const rLine = 1.072;

  // 5 条纬圈（-60°, -30°, 0°, 30°, 60°）
  for (const latDeg of [-60, -30, 0, 30, 60]) {
    const lat = (latDeg * Math.PI) / 180;
    const cy = Math.sin(lat) * rLine;
    const cr = Math.cos(lat) * rLine;
    for (let s = 0; s < RING_SEGMENTS; s++) {
      const a0 = (s / RING_SEGMENTS) * Math.PI * 2;
      const a1 = ((s + 1) / RING_SEGMENTS) * Math.PI * 2;
      pushVertex(Math.cos(a0) * cr, cy, Math.sin(a0) * cr, 0, 0, 0, 0);
      pushVertex(Math.cos(a1) * cr, cy, Math.sin(a1) * cr, 0, 0, 0, 0);
    }
  }

  // 5 条经圈（间隔 36°）
  for (let m = 0; m < 5; m++) {
    const lon = (m / 5) * Math.PI;
    const cosL = Math.cos(lon);
    const sinL = Math.sin(lon);
    for (let s = 0; s < RING_SEGMENTS; s++) {
      const a0 = (s / RING_SEGMENTS) * Math.PI * 2;
      const a1 = ((s + 1) / RING_SEGMENTS) * Math.PI * 2;
      pushVertex(Math.cos(a0) * cosL * rLine, Math.sin(a0) * rLine, Math.cos(a0) * sinL * rLine, 0, 0, 0, 0);
      pushVertex(Math.cos(a1) * cosL * rLine, Math.sin(a1) * rLine, Math.cos(a1) * sinL * rLine, 0, 0, 0, 0);
    }
  }

  // 全球核心地理节点间 28 条立体发光大圆飞弧
  const hubs: readonly (readonly [number, number])[] = [
    [116.4, 39.9], [121.5, 31.2], [114.1, 22.3], [139.7, 35.7], [103.8, 1.3],
    [151.2, -33.9], [77.2, 28.6], [55.3, 25.2], [2.35, 48.85], [-0.12, 51.5],
    [13.4, 52.5], [-74.0, 40.7], [-122.4, 37.8], [-46.6, -23.5], [18.4, -33.9],
  ];

  for (let a = 0; a < ARC_COUNT; a++) {
    const startHub = hubs[a % hubs.length]!;
    const endHub = hubs[(a * 5 + 3) % hubs.length]!;
    const v0 = lonLatToUnit(startHub[0], startHub[1]);
    const v1 = lonLatToUnit(endHub[0], endHub[1]);
    const speed = 0.24 + (a % 5) * 0.055;
    const seed = (a * 0.37) % 1;
    const archPeak = 0.24 + (a % 4) * 0.065;

    for (let s = 0; s < ARC_SEGMENTS; s++) {
      const t0 = s / ARC_SEGMENTS;
      const t1 = (s + 1) / ARC_SEGMENTS;

      const sampleArc = (t: number): [number, number, number] => {
        const lx = v0[0] + (v1[0] - v0[0]) * t;
        const ly = v0[1] + (v1[1] - v0[1]) * t;
        const lz = v0[2] + (v1[2] - v0[2]) * t;
        const len = Math.hypot(lx, ly, lz) || 1;
        const r = rLine + Math.sin(t * Math.PI) * archPeak;
        return [(lx / len) * r, (ly / len) * r, (lz / len) * r];
      };

      const p0 = sampleArc(t0);
      const p1 = sampleArc(t1);
      pushVertex(p0[0], p0[1], p0[2], t0, speed, 1, seed);
      pushVertex(p1[0], p1[1], p1[2], t1, speed, 1, seed);
    }
  }

  return data;
}

/**
 * 渲染全幅原生 WebGPU + WGSL 实时视觉特效舞台。
 *
 * @param props - 特效模式、色系、暂停开关与遥测回调
 * @returns WebGPU Canvas 与交互事件宿主
 * @example <WebGPUHeroFX mode="globe" palette="cyan" paused={false} />
 * @stability internal
 */
export function WebGPUHeroFX({
  mode,
  palette,
  paused,
  onStats,
}: WebGPUHeroFXProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fallbackCss, setFallbackCss] = useState(false);

  // 可变实时交互状态（通过 Ref 零分配喂入 60 FPS GPU 渲染循环）
  const liveRef = useRef({
    targetMode: mode,
    palette,
    paused,
    weights: [1, 0, 0] as [number, number, number],
    rotY: 0.45,
    rotX: 0.24,
    velY: 0,
    velX: 0,
    dragging: false,
    dragStartX: 0,
    dragStartY: 0,
    lastPointerX: 0,
    lastPointerY: 0,
    mouseNdcX: 0.25,
    mouseNdcY: 0.0,
    hoverEnergy: 0,
    targetHover: 0,
    pulseOriginX: 0.25,
    pulseOriginY: 0.0,
    pulseAge: 9.0,
    pulseStrength: 0.0,
  });

  liveRef.current.targetMode = mode;
  liveRef.current.palette = palette;
  liveRef.current.paused = paused;

  const onStatsRef = useRef(onStats);
  onStatsRef.current = onStats;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (typeof navigator === 'undefined' || !navigator.gpu) {
      setFallbackCss(true);
      onStatsRef.current?.({ fps: 0, particles: 0, webgpu: false });
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let device: GPUDevice | null = null;
    let uniformBuffer: GPUBuffer | null = null;
    let particleBuffer: GPUBuffer | null = null;
    let lineBuffer: GPUBuffer | null = null;
    let resizeObs: ResizeObserver | null = null;

    const uniformData = new Float32Array(UNIFORM_BYTE_SIZE / 4);

    const boot = async (): Promise<void> => {
      try {
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter || cancelled) {
          if (!cancelled) setFallbackCss(true);
          return;
        }
        device = await adapter.requestDevice();
        if (cancelled) {
          device.destroy();
          return;
        }

        // 捕获未处理的 WebGPU 校验错误，避免着色器或管线静默黑屏
        device.addEventListener('uncapturederror', (event) => {
          if (import.meta.env.DEV) {
            console.error('[WebGPUHeroFX] Uncaptured WebGPU error:', event.error.message);
          }
        });

        void device.lost.then((info) => {
          if (!cancelled && info.reason !== 'destroyed') {
            setFallbackCss(true);
            onStatsRef.current?.({ fps: 0, particles: 0, webgpu: false });
          }
        });

        const context = canvas.getContext('webgpu');
        if (!context) {
          setFallbackCss(true);
          return;
        }

        const format = navigator.gpu.getPreferredCanvasFormat();
        const configureSize = (): void => {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
          const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          context.configure({
            device: device!,
            format,
            alphaMode: 'opaque',
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
        };
        configureSize();
        resizeObs = new ResizeObserver(configureSize);
        resizeObs.observe(canvas);

        // 上传静态三态粒子与飞弧几何到 GPU 显存
        const particleData = buildParticleGeometryBuffer();
        const lineData = buildLinesGeometryBuffer();

        uniformBuffer = device.createBuffer({
          size: UNIFORM_BYTE_SIZE,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });

        particleBuffer = device.createBuffer({
          size: particleData.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(particleBuffer, 0, particleData.buffer, particleData.byteOffset, particleData.byteLength);

        lineBuffer = device.createBuffer({
          size: lineData.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(lineBuffer, 0, lineData.buffer, lineData.byteOffset, lineData.byteLength);

        const shaderModule = device.createShaderModule({
          label: 'gis-forge-home-hero-fx-wgsl',
          code: HERO_FX_WGSL,
        });
        // 显式检查 WGSL 编译诊断，杜绝无效着色器静默继续提交空指令
        if (typeof shaderModule.getCompilationInfo === 'function') {
          const compilationInfo = await shaderModule.getCompilationInfo();
          if (cancelled) return;
          const compileErrors = compilationInfo.messages.filter((msg) => msg.type === 'error');
          if (compileErrors.length > 0) {
            if (import.meta.env.DEV) {
              console.error(
                '[WebGPUHeroFX] WGSL compilation failed:',
                compileErrors.map((m) => `L${m.lineNum}:${m.linePos} ${m.message}`).join('\n'),
              );
            }
            setFallbackCss(true);
            onStatsRef.current?.({ fps: 0, particles: 0, webgpu: false });
            return;
          }
        }
        const bindGroupLayout = device.createBindGroupLayout({
          entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
        });
        const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
        const bindGroup = device.createBindGroup({
          layout: bindGroupLayout,
          entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
        });

        const additiveBlend: GPUBlendState = {
          color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        };

        const bgPipeline = device.createRenderPipeline({
          layout: pipelineLayout,
          vertex: { module: shaderModule, entryPoint: 'vs_bg' },
          fragment: { module: shaderModule, entryPoint: 'fs_bg', targets: [{ format }] },
          primitive: { topology: 'triangle-list' },
        });

        const linePipeline = device.createRenderPipeline({
          layout: pipelineLayout,
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_line',
            buffers: [
              {
                arrayStride: 7 * 4,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x4' },
                ],
              },
            ],
          },
          fragment: {
            module: shaderModule,
            entryPoint: 'fs_line',
            targets: [{ format, blend: additiveBlend }],
          },
          primitive: { topology: 'line-list' },
        });

        const particlePipeline = device.createRenderPipeline({
          layout: pipelineLayout,
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_particle',
            buffers: [
              {
                arrayStride: 12 * 4,
                stepMode: 'instance',
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x4' },
                  { shaderLocation: 1, offset: 16, format: 'float32x4' },
                  { shaderLocation: 2, offset: 32, format: 'float32x4' },
                ],
              },
            ],
          },
          fragment: {
            module: shaderModule,
            entryPoint: 'fs_particle',
            targets: [{ format, blend: additiveBlend }],
          },
          primitive: { topology: 'triangle-list' },
        });

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
        let lastFrameMs = performance.now();
        let simTime = 0;
        let fpsFrames = 0;
        let fpsEpoch = lastFrameMs;
        const totalLineVerts = RING_VERTEX_COUNT + ARC_VERTEX_COUNT;

        const renderFrame = (nowMs: number): void => {
          if (cancelled || !device || !uniformBuffer || !particleBuffer || !lineBuffer) return;

          const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
          lastFrameMs = nowMs;

          const st = liveRef.current;
          if (!st.paused && !reducedMotion) {
            simTime += dt;
            if (!st.dragging) {
              st.rotY += dt * (st.targetMode === 'globe' ? 0.24 : 0.14);
            }
          }

          // 拖拽惯性阻尼与姿态收敛
          if (!st.dragging) {
            st.rotY += st.velY;
            st.rotX = Math.max(-1.05, Math.min(1.15, st.rotX + st.velX));
            st.velY *= 0.92;
            st.velX *= 0.92;
            // 非球体模式自动缓动至最佳倾斜俯视角度
            const idealX = st.targetMode === 'globe' ? 0.22 : 0.56;
            st.rotX += (idealX - st.rotX) * Math.min(1, dt * 1.4);
          }

          // 三态模式权重阻尼平滑过渡
          const tW: [number, number, number] =
            st.targetMode === 'globe' ? [1, 0, 0] : st.targetMode === 'terrain' ? [0, 1, 0] : [0, 0, 1];
          const lerpK = Math.min(1, dt * 7.5);
          st.weights[0] += (tW[0] - st.weights[0]) * lerpK;
          st.weights[1] += (tW[1] - st.weights[1]) * lerpK;
          st.weights[2] += (tW[2] - st.weights[2]) * lerpK;

          // 悬停能量与点击冲击波计时推进
          st.hoverEnergy += (st.targetHover - st.hoverEnergy) * Math.min(1, dt * 6.0);
          if (st.pulseAge < 3.0) {
            st.pulseAge += dt;
          }

          const width = Math.max(1, canvas.width);
          const height = Math.max(1, canvas.height);
          const aspect = width / height;
          // 宽屏时将视觉主体偏右布置，与左侧大标题留出呼吸空间
          const shiftX = aspect > 1.25 ? 0.36 : 0.0;
          const zoomScale = aspect > 1.25 ? 0.98 : 0.82;
          const pal = PALETTE_RGB[st.palette];

          // 写入对齐的 128 字节 FrameUniforms
          uniformData[0] = simTime;
          uniformData[1] = aspect;
          uniformData[2] = st.rotY;
          uniformData[3] = st.rotX;

          uniformData[4] = st.mouseNdcX;
          uniformData[5] = st.mouseNdcY;
          uniformData[6] = st.pulseAge;
          uniformData[7] = st.pulseStrength;

          uniformData[8] = st.pulseOriginX;
          uniformData[9] = st.pulseOriginY;
          uniformData[10] = shiftX;
          uniformData[11] = zoomScale;

          uniformData[12] = st.weights[0];
          uniformData[13] = st.weights[1];
          uniformData[14] = st.weights[2];
          uniformData[15] = Math.min(window.devicePixelRatio || 1, 2);

          uniformData[16] = pal.primary[0];
          uniformData[17] = pal.primary[1];
          uniformData[18] = pal.primary[2];
          uniformData[19] = 1.0;

          uniformData[20] = pal.secondary[0];
          uniformData[21] = pal.secondary[1];
          uniformData[22] = pal.secondary[2];
          uniformData[23] = 1.0;

          uniformData[24] = pal.highlight[0];
          uniformData[25] = pal.highlight[1];
          uniformData[26] = pal.highlight[2];
          uniformData[27] = 1.0;

          uniformData[28] = st.hoverEnergy;
          uniformData[29] = 0;
          uniformData[30] = 0;
          uniformData[31] = 0;

          device.queue.writeBuffer(uniformBuffer, 0, uniformData.buffer, 0, UNIFORM_BYTE_SIZE);

          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view: context.getCurrentTexture().createView(),
                clearValue: { r: 0.012, g: 0.018, b: 0.036, a: 1.0 },
                loadOp: 'clear',
                storeOp: 'store',
              },
            ],
          });

          pass.setBindGroup(0, bindGroup);
          pass.setPipeline(bgPipeline);
          pass.draw(3);

          if (st.weights[0] > 0.02) {
            pass.setPipeline(linePipeline);
            pass.setVertexBuffer(0, lineBuffer);
            pass.draw(totalLineVerts);
          }

          pass.setPipeline(particlePipeline);
          pass.setVertexBuffer(0, particleBuffer);
          pass.draw(6, PARTICLE_COUNT);
          pass.end();

          device.queue.submit([encoder.finish()]);

          fpsFrames++;
          if (nowMs - fpsEpoch >= 750) {
            const fps = Math.round((fpsFrames * 1000) / (nowMs - fpsEpoch));
            fpsFrames = 0;
            fpsEpoch = nowMs;
            onStatsRef.current?.({ fps, particles: PARTICLE_COUNT, webgpu: true });
          }

          rafId = requestAnimationFrame(renderFrame);
        };

        rafId = requestAnimationFrame(renderFrame);
      } catch {
        if (!cancelled) {
          setFallbackCss(true);
          onStatsRef.current?.({ fps: 0, particles: 0, webgpu: false });
        }
      }
    };

    void boot();

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      resizeObs?.disconnect();
      uniformBuffer?.destroy();
      particleBuffer?.destroy();
      lineBuffer?.destroy();
      device?.destroy();
    };
  }, []);

  const updateMouseNdc = (ev: PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const y = -(((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    liveRef.current.mouseNdcX = x;
    liveRef.current.mouseNdcY = y;
    liveRef.current.targetHover = 1;
    return { x, y };
  };

  const handlePointerDown = (ev: PointerEvent<HTMLCanvasElement>): void => {
    const pos = updateMouseNdc(ev);
    liveRef.current.dragging = true;
    liveRef.current.dragStartX = ev.clientX;
    liveRef.current.dragStartY = ev.clientY;
    liveRef.current.lastPointerX = ev.clientX;
    liveRef.current.lastPointerY = ev.clientY;
    liveRef.current.velY = 0;
    liveRef.current.velX = 0;
    // 立即发射微弱落点冲击波，释放鼠标若为点击则强化冲击波
    liveRef.current.pulseOriginX = pos.x;
    liveRef.current.pulseOriginY = pos.y;
    liveRef.current.pulseAge = 0;
    liveRef.current.pulseStrength = 0.85;
    ev.currentTarget.setPointerCapture(ev.pointerId);
  };

  const handlePointerMove = (ev: PointerEvent<HTMLCanvasElement>): void => {
    updateMouseNdc(ev);
    if (!liveRef.current.dragging) return;
    const dx = ev.clientX - liveRef.current.lastPointerX;
    const dy = ev.clientY - liveRef.current.lastPointerY;
    liveRef.current.lastPointerX = ev.clientX;
    liveRef.current.lastPointerY = ev.clientY;
    liveRef.current.rotY += dx * 0.0065;
    liveRef.current.rotX = Math.max(-1.05, Math.min(1.15, liveRef.current.rotX + dy * 0.005));
    liveRef.current.velY = dx * 0.003;
    liveRef.current.velX = dy * 0.002;
  };

  const handlePointerUp = (ev: PointerEvent<HTMLCanvasElement>): void => {
    if (!liveRef.current.dragging) return;
    const moved = Math.hypot(
      ev.clientX - liveRef.current.dragStartX,
      ev.clientY - liveRef.current.dragStartY,
    );
    liveRef.current.dragging = false;
    if (moved < 6) {
      const pos = updateMouseNdc(ev);
      liveRef.current.pulseOriginX = pos.x;
      liveRef.current.pulseOriginY = pos.y;
      liveRef.current.pulseAge = 0;
      liveRef.current.pulseStrength = 1.25;
    }
  };

  const handlePointerLeave = (): void => {
    liveRef.current.targetHover = 0;
    liveRef.current.dragging = false;
  };

  if (fallbackCss) {
    return (
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(circle_at_70%_48%,rgba(0,229,255,0.22),rgba(99,102,241,0.14)_38%,#03050a_74%)]"
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      aria-label="Interactive Native WebGPU WGSL Geospatial Particle & Terrain Effect Canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      className="absolute inset-0 h-full w-full touch-pan-y cursor-grab active:cursor-grabbing"
    />
  );
}
