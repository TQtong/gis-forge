/**
 * @file 首页原生 WebGPU + WGSL 交互式视觉画布（WebGPUHeroFX）。
 * 与第二屏 GIS 业务引擎解耦，基于原生 WebGPU（GPUBuffer、ShaderModule、4 条 RenderPipeline）
 * 驱动 4,096 颗主体形态粒子 + 1,024 颗全宽深空视差微光星尘 + 28 条全球流光飞弧：
 * - 内置 10 种程序化三维形态与 10 套精选光子光谱，按洗牌袋随机定时平滑变形；
 * - 粒子切换采用错峰螺旋弧线轨迹与平滑 RGB 色谱插值，杜绝生硬跳变；
 * - 全宽星尘与左右双极光背景自然铺满超宽屏左侧与右侧，消除大屏边缘留空；
 * - 支持自由拖拽旋转、鼠标磁力光斑、点击释放全屏能量冲击波与双击立即随机变形。
 */

import { useEffect, useRef, useState, type PointerEvent, type ReactElement } from 'react';
import {
  AMBIENT_STAR_COUNT,
  HERO_PALETTES,
  HERO_SHAPES,
  SCULPTURE_PARTICLE_COUNT,
  TOTAL_HERO_PARTICLES,
  buildAmbientStarBuffer,
  buildHeroShapeBuffer,
  buildParticleSeedBuffer,
  createShuffleBag,
  type HeroPaletteId,
  type HeroShapeId,
} from './hero-shapes.ts';

/** 首屏 WebGPU 画布实时状态遥测快照。 */
export interface HeroFxTelemetry {
  /** 实测帧率。 */
  readonly fps: number;
  /** 当前渲染总粒子数（主体形态 + 全宽星尘）。 */
  readonly particles: number;
  /** 是否运行于原生 WebGPU 管线。 */
  readonly webgpu: boolean;
  /** 当前形态标识。 */
  readonly shapeId: HeroShapeId;
  /** 当前形态中文名。 */
  readonly shapeZh: string;
  /** 当前形态英文名。 */
  readonly shapeEn: string;
  /** 当前光谱标识。 */
  readonly paletteId: HeroPaletteId;
  /** 当前光谱中文名。 */
  readonly paletteZh: string;
  /** 当前光谱英文名。 */
  readonly paletteEn: string;
  /** 当前光谱十六进制主色（用于页面徽标同步发光）。 */
  readonly accentHex: string;
}

/** 首页 WebGPU 视觉画布属性。 */
export interface WebGPUHeroFXProps {
  /** 随机自动变形切换周期（毫秒），默认 4800 ms。 */
  readonly cycleIntervalMs?: number;
  /** 实时回调给首页轻量徽标的形态、色系与帧率遥测。 */
  readonly onTelemetry?: (snapshot: HeroFxTelemetry) => void;
}

/** 球面城市发光飞弧参数。 */
const ARC_COUNT = 28;
const ARC_SEGMENTS = 36;
const ARC_VERTEX_COUNT = ARC_COUNT * ARC_SEGMENTS * 2;

/** 经纬全息网格线参数。 */
const RING_SEGMENTS = 96;
const RING_COUNT = 10;
const RING_VERTEX_COUNT = RING_COUNT * RING_SEGMENTS * 2;

/** 帧级 Uniform 缓冲大小（128 字节 = 8 个 vec4<f32>，严格满足 16 字节对齐）。 */
const UNIFORM_BYTE_SIZE = 128;

/** 默认形态/光谱随机自动轮播周期（毫秒）。 */
const DEFAULT_CYCLE_INTERVAL_MS = 4800;

/** 形态变形过渡时长（秒）。 */
const MORPH_DURATION_SEC = 1.45;

/**
 * 首屏全量 WGSL 着色器模块（背景双极光 + 全宽深空视差星尘 + 球面经纬飞弧 + 10 态变形粒子）。
 * 严格规避 WGSL 保留字、禁用 pow() 避免负底数 NaN、确保全部 smoothstep 满足 low < high。
 */
const HERO_FX_WGSL = /* wgsl */ `
struct FrameUniforms {
  // x: time(s), y: aspect(w/h), z: rotY(rad), w: rotX(rad)
  timeAspectRot : vec4<f32>,
  // x: mouseNdcX, y: mouseNdcY, z: pulseAge(s), w: pulseStrength
  mousePulse    : vec4<f32>,
  // x: pulseOriginX, y: pulseOriginY, z: shiftX, w: zoomScale
  pulseShift    : vec4<f32>,
  // x: morphT [0,1], y: globeArcVis [0,1], z: dpr, w: hoverEnergy
  morphState    : vec4<f32>,
  // rgb + alpha
  colorPrimary  : vec4<f32>,
  colorSecond   : vec4<f32>,
  colorHigh     : vec4<f32>,
  // x: swirlAmp, y: starBrightness, z: reserved, w: reserved
  extraParams   : vec4<f32>,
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
  let fovScale = 1.66;
  let ndcX = (pos.x * fovScale) / (max(0.25, relZ) * aspect) + u.pulseShift.z;
  let ndcY = (pos.y * fovScale) / max(0.25, relZ);
  let depth = clamp((relZ - 0.3) / 10.0, 0.0, 1.0);
  return vec4<f32>(ndcX, ndcY, depth, relZ);
}

// ── 1. 全宽动态双极光星云背景（同时照顾右侧粒子主体与超宽屏左侧深空氛围） ──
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
fn fs_bg(bgIn : BgOut) -> @location(0) vec4<f32> {
  let aspect = max(0.4, u.timeAspectRot.y);
  let t = u.timeAspectRot.x;

  // 右侧三维形态中心极光与菲涅尔环晕
  let scCenter = vec2<f32>(u.pulseShift.z, 0.0);
  let dVec = vec2<f32>((bgIn.uv.x - scCenter.x) * aspect, bgIn.uv.y - scCenter.y);
  let r = length(dVec);

  var col = vec3<f32>(0.013, 0.020, 0.044);
  let mainAura = exp(-r * 1.32) * 0.30;
  let haloDiff = (r - 0.52) * 7.6;
  let haloRing = exp(-(haloDiff * haloDiff)) * (0.28 + 0.06 * sin(t * 1.6)) * u.morphState.y;
  let mistDiff = (r - 0.60) * 2.9;
  let outerMist = exp(-(mistDiff * mistDiff)) * 0.18;

  // 左侧流动极光波带：让宽屏/超宽屏左侧同样呈现流动深空层次，杜绝死黑空洞
  let leftCenter = vec2<f32>(-0.62 + 0.08 * sin(t * 0.35), 0.12 + 0.16 * cos(t * 0.28));
  let leftVec = vec2<f32>((bgIn.uv.x - leftCenter.x) * aspect * 0.72, bgIn.uv.y - leftCenter.y);
  let leftAura = exp(-length(leftVec) * 1.45) * 0.22;

  // 横贯全宽的柔和流动极光丝带
  let ribbonY = 0.24 * sin(bgIn.uv.x * 2.4 + t * 0.42) + 0.10 * cos(bgIn.uv.x * 4.1 - t * 0.31);
  let ribbonDiff = (bgIn.uv.y - ribbonY) * 2.6;
  let ribbonGlow = exp(-(ribbonDiff * ribbonDiff)) * 0.14;

  col += u.colorSecond.rgb * (mainAura + outerMist + leftAura);
  col += u.colorPrimary.rgb * (haloRing + ribbonGlow + leftAura * 0.45);
  col += u.colorHigh.rgb * (ribbonGlow * 0.22 * (0.5 + 0.5 * sin(bgIn.uv.x * 3.0 - t * 0.6)));

  // 鼠标追踪光子光斑
  let mVec = vec2<f32>((bgIn.uv.x - u.mousePulse.x) * aspect, bgIn.uv.y - u.mousePulse.y);
  let mDist = length(mVec);
  col += u.colorPrimary.rgb * exp(-mDist * 3.1) * 0.20 * u.morphState.w;

  // 点击扩散的能量冲击波光环
  let pAge = u.mousePulse.z;
  let pStrength = u.mousePulse.w;
  if (pStrength > 0.001 && pAge < 2.2) {
    let pVec = vec2<f32>((bgIn.uv.x - u.pulseShift.x) * aspect, bgIn.uv.y - u.pulseShift.y);
    let pRadius = pAge * 1.38;
    let ringDiff = (length(pVec) - pRadius) * 23.0;
    let ring = exp(-(ringDiff * ringDiff)) * (1.0 - pAge / 2.2) * pStrength;
    col += mix(u.colorPrimary.rgb, u.colorHigh.rgb, 0.48) * ring * 0.85;
  }

  return vec4<f32>(col, 1.0);
}

// ── 2. 1,024 颗全宽深空视差背景微光星尘管线 ──
struct StarOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) quadUv : vec2<f32>,
  @location(1) color : vec3<f32>,
  @location(2) alpha : f32,
};

@vertex
fn vs_star(
  @builtin(vertex_index) vid : u32,
  @location(0) starSpec : vec4<f32>, // x: baseNdcX, y: baseNdcY, z: depth [0.2,1.0], w: phase
) -> StarOut {
  let t = u.timeAspectRot.x;
  let aspect = max(0.4, u.timeAspectRot.y);
  let depth = starSpec.z;
  let phase = starSpec.w;

  // 缓慢全宽漂流 + 鼠标轻柔视差位移
  let driftX = fract((starSpec.x + 1.15 + t * 0.012 * depth) / 2.30) * 2.30 - 1.15;
  let driftY = starSpec.y + sin(t * 0.35 + phase) * 0.025 * depth;
  let parallax = vec2<f32>(-u.mousePulse.x * 0.035 * depth, -u.mousePulse.y * 0.025 * depth) * u.morphState.w;
  let center = vec2<f32>(driftX, driftY) + parallax;

  // 冲击波扫过星尘时短暂提亮
  var shock = 0.0;
  let pAge = u.mousePulse.z;
  let pStrength = u.mousePulse.w;
  if (pStrength > 0.001 && pAge < 2.2) {
    let pVec = vec2<f32>((center.x - u.pulseShift.x) * aspect, center.y - u.pulseShift.y);
    let rDiff = (length(pVec) - pAge * 1.38) * 14.0;
    shock = exp(-(rDiff * rDiff)) * (1.0 - pAge / 2.2) * pStrength;
  }

  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0,  1.0), vec2<f32>(-1.0,  1.0),
  );
  let corner = quad[vid];

  let twinkle = 0.55 + 0.45 * sin(t * (1.2 + depth * 1.4) + phase);
  let radius = (0.0032 + 0.0046 * depth + 0.0045 * shock) * (0.85 + 0.25 * twinkle);
  let offset = vec2<f32>(corner.x * radius / aspect, corner.y * radius);

  var col = mix(u.colorSecond.rgb, u.colorPrimary.rgb, depth);
  col = mix(col, u.colorHigh.rgb, clamp(step(0.84, fract(phase * 1.7)) * 0.65 + shock * 0.8, 0.0, 1.0));

  var out : StarOut;
  out.clipPos = vec4<f32>(center + offset, 0.92, 1.0);
  out.quadUv = corner;
  out.color = col;
  out.alpha = (0.16 + 0.46 * depth * twinkle + shock * 0.55) * u.extraParams.y;
  return out;
}

@fragment
fn fs_star(stIn : StarOut) -> @location(0) vec4<f32> {
  let d = length(stIn.quadUv);
  if (d > 1.0) { discard; }
  let core = exp(-d * d * 9.0);
  let invD = max(0.0, 1.0 - d);
  let halo = invD * invD * 0.36;
  return vec4<f32>(stIn.color * (0.9 + core * 0.7), (core + halo) * stIn.alpha);
}

// ── 3. 4,096 实例化主体形态粒子管线（支持 10 种形态任意双向螺旋弧变形 + 实时光谱过渡） ──
struct ParticleOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) quadUv : vec2<f32>,
  @location(1) color : vec3<f32>,
  @location(2) alpha : f32,
};

@vertex
fn vs_particle(
  @builtin(vertex_index) vid : u32,
  @location(0) posFrom : vec4<f32>,  // xyz = 起始形态位置, w = 特征权重
  @location(1) posTo   : vec4<f32>,  // xyz = 目标形态位置, w = 特征权重
  @location(2) seed    : vec4<f32>,  // x = phase, y = morphDelay, z = sizeJitter, w = swirlSign
) -> ParticleOut {
  let t = u.timeAspectRot.x;
  let aspect = max(0.4, u.timeAspectRot.y);

  // 每颗粒子带独立错峰延迟与五次缓动曲线，呈现流光飞散重构感
  let localT = clamp(u.morphState.x * 1.38 - seed.y * 0.38, 0.0, 1.0);
  let easeT = localT * localT * localT * (localT * (localT * 6.0 - 15.0) + 10.0);
  let arcSin = sin(easeT * 3.14159265);

  var world = mix(posFrom.xyz, posTo.xyz, easeT);
  let featureW = mix(posFrom.w, posTo.w, easeT);

  // 变形中段叠加入轨螺旋散射弧度，避免枯燥直线插值
  if (arcSin > 0.001) {
    let swirlAngle = arcSin * 0.58 * seed.w * u.extraParams.x;
    world = rotYMat(swirlAngle) * world;
    world *= (1.0 + arcSin * 0.16);
    world.y += arcSin * 0.14 * sin(seed.x * 2.0);
  }

  // 持续呼吸微动与轻微波浪生命感
  let breathe = 1.0 + 0.016 * sin(t * 1.85 + seed.x);
  world *= breathe;
  world.y += 0.022 * sin(t * 1.45 + world.x * 2.1 + seed.x * 0.5);

  // 旋转与视角姿态
  let rotM = rotXMat(u.timeAspectRot.w) * rotYMat(u.timeAspectRot.z);
  world = rotM * world;

  let projected = project3D(world);

  // 鼠标接近粒子时的实时径向引力抬升与高光激励
  let toMouse = vec2<f32>((projected.x - u.mousePulse.x) * aspect, projected.y - u.mousePulse.y);
  let mouseDist = length(toMouse);
  let mouseGlow = exp(-mouseDist * 4.5) * u.morphState.w;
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
    let ringDist = abs(length(pVec) - pAge * 1.38);
    shockBoost = exp(-ringDist * ringDist * 175.0) * (1.0 - pAge / 2.2) * pStrength;
  }

  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0,  1.0), vec2<f32>(-1.0,  1.0),
  );
  let corner = quad[vid];

  let frontMask = smoothstep(-1.15, 0.90, world.z);
  let baseRadius = (0.0080 + 0.0072 * featureW + 0.0045 * arcSin + 0.011 * mouseGlow + 0.015 * shockBoost) * seed.z / max(1.06, projected.w * 0.42);
  let offset = vec2<f32>(corner.x * baseRadius / aspect, corner.y * baseRadius);

  // 三色光子光谱混合（变形峰值时轻微注入高光脉冲）
  var col = mix(u.colorSecond.rgb, u.colorPrimary.rgb, clamp(0.28 + featureW * 0.72, 0.0, 1.0));
  let beacon = step(0.90, featureW);
  col = mix(col, u.colorHigh.rgb, clamp(beacon * 0.90 + arcSin * 0.32 + shockBoost * 0.92 + mouseGlow * 0.55, 0.0, 1.0));

  let alpha = clamp((0.18 + 0.64 * frontMask) * (0.44 + 0.48 * featureW) + arcSin * 0.16 + mouseGlow * 0.42 + shockBoost * 0.72, 0.08, 0.94);

  var out : ParticleOut;
  out.clipPos = vec4<f32>(screenCenter + offset, projected.z, 1.0);
  out.quadUv = corner;
  out.color = col;
  out.alpha = alpha;
  return out;
}

@fragment
fn fs_particle(ptIn : ParticleOut) -> @location(0) vec4<f32> {
  let d = length(ptIn.quadUv);
  if (d > 1.0) { discard; }
  let core = exp(-d * d * 8.2);
  let invD = max(0.0, 1.0 - d);
  let halo = invD * invD * 0.42;
  let intensity = core + halo;
  return vec4<f32>(ptIn.color * (0.84 + core * 0.72), intensity * ptIn.alpha);
}

// ── 4. 全息经纬骨架与动态城市飞弧流光管线（星云球形态激活时平滑淡入） ──
struct LineOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) color : vec3<f32>,
  @location(1) alpha : f32,
};

@vertex
fn vs_line(
  @location(0) linePos : vec3<f32>,
  @location(1) arcInfo : vec4<f32>, // x = arcT [0,1], y = speed, z = kind (0=ring, 1=arc), w = seed
) -> LineOut {
  let t = u.timeAspectRot.x;
  let rotM = rotXMat(u.timeAspectRot.w) * rotYMat(u.timeAspectRot.z);
  let world = rotM * linePos;
  let projected = project3D(world);

  let front = smoothstep(-0.85, 0.75, world.z);
  let globeVis = u.morphState.y;

  var col = u.colorPrimary.rgb;
  var alpha = 0.0;

  if (arcInfo.z < 0.5) {
    col = mix(u.colorSecond.rgb, u.colorPrimary.rgb, 0.52);
    alpha = (0.05 + 0.20 * front) * globeVis;
  } else {
    let head = fract(t * arcInfo.y + arcInfo.w);
    let distBehind = fract(head - arcInfo.x);
    let endFade = smoothstep(0.0, 0.06, arcInfo.x) * (1.0 - smoothstep(0.94, 1.0, arcInfo.x));
    let tailGlow = exp(-distBehind * 5.8) * endFade;
    let baseArc = 0.13 + 0.90 * tailGlow;
    col = mix(u.colorPrimary.rgb, u.colorHigh.rgb, tailGlow * 0.85);
    alpha = baseArc * (0.40 + 0.60 * front) * globeVis;
  }

  var out : LineOut;
  out.clipPos = vec4<f32>(projected.xy, projected.z, 1.0);
  out.color = col;
  out.alpha = alpha;
  return out;
}

@fragment
fn fs_line(lnIn : LineOut) -> @location(0) vec4<f32> {
  if (lnIn.alpha < 0.01) { discard; }
  return vec4<f32>(lnIn.color, lnIn.alpha);
}
`;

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
 * 构建星云球模式叠加的 10 条经纬环与 28 条全球枢纽大圆飞弧顶点缓冲。
 *
 * @returns 每顶点 7 个 float（pos3 + arcInfo4）的 Float32Array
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

  const rLine = 1.074;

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
 * 渲染全幅原生 WebGPU + WGSL 10 态随机定时变形视觉画布。
 *
 * @param props - 自动轮播周期与实时状态遥测回调
 * @returns WebGPU Canvas 与指针交互宿主
 * @example <WebGPUHeroFX cycleIntervalMs={4800} onTelemetry={setTelemetry} />
 * @stability internal
 */
export function WebGPUHeroFX({
  cycleIntervalMs = DEFAULT_CYCLE_INTERVAL_MS,
  onTelemetry,
}: WebGPUHeroFXProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fallbackCss, setFallbackCss] = useState(false);

  const onTelemetryRef = useRef(onTelemetry);
  onTelemetryRef.current = onTelemetry;

  // 零分配实时渲染状态
  const liveRef = useRef({
    fromShapeIdx: 0,
    toShapeIdx: 0,
    morphElapsed: MORPH_DURATION_SEC,
    paletteIdx: 0,
    curPrimary: [...HERO_PALETTES[0]!.primary] as [number, number, number],
    curSecond: [...HERO_PALETTES[0]!.secondary] as [number, number, number],
    curHigh: [...HERO_PALETTES[0]!.highlight] as [number, number, number],
    globeArcVis: 1.0,
    rotY: 0.42,
    rotX: HERO_SHAPES[0]!.idealPitch,
    velY: 0,
    velX: 0,
    dragging: false,
    dragStartX: 0,
    dragStartY: 0,
    lastPointerX: 0,
    lastPointerY: 0,
    mouseNdcX: 0.2,
    mouseNdcY: 0.0,
    hoverEnergy: 0,
    targetHover: 0,
    pulseOriginX: 0.2,
    pulseOriginY: 0.0,
    pulseAge: 9.0,
    pulseStrength: 0.0,
    cycleTimerSec: 0,
    nextShape: createShuffleBag(HERO_SHAPES.length, 0),
    nextPalette: createShuffleBag(HERO_PALETTES.length, 0),
  });

  const triggerNextRandomMorph = (fpsHint = 60, webgpuActive = true): void => {
    const st = liveRef.current;
    st.fromShapeIdx = st.toShapeIdx;
    st.toShapeIdx = st.nextShape();
    st.paletteIdx = st.nextPalette();
    st.morphElapsed = 0;
    st.cycleTimerSec = 0;

    const shape = HERO_SHAPES[st.toShapeIdx]!;
    const pal = HERO_PALETTES[st.paletteIdx]!;
    onTelemetryRef.current?.({
      fps: fpsHint,
      particles: TOTAL_HERO_PARTICLES,
      webgpu: webgpuActive,
      shapeId: shape.id,
      shapeZh: shape.labelZh,
      shapeEn: shape.labelEn,
      paletteId: pal.id,
      paletteZh: pal.labelZh,
      paletteEn: pal.labelEn,
      accentHex: pal.accentHex,
    });
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const emitFallback = (): void => {
      setFallbackCss(true);
      const shape = HERO_SHAPES[0]!;
      const pal = HERO_PALETTES[0]!;
      onTelemetryRef.current?.({
        fps: 0,
        particles: 0,
        webgpu: false,
        shapeId: shape.id,
        shapeZh: shape.labelZh,
        shapeEn: shape.labelEn,
        paletteId: pal.id,
        paletteZh: pal.labelZh,
        paletteEn: pal.labelEn,
        accentHex: pal.accentHex,
      });
    };

    if (typeof navigator === 'undefined' || !navigator.gpu) {
      emitFallback();
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let idleWarmupId = 0;
    let idleWarmupUsesRic = false;
    let device: GPUDevice | null = null;
    let gpuContext: GPUCanvasContext | null = null;
    let uniformBuffer: GPUBuffer | null = null;
    let seedBuffer: GPUBuffer | null = null;
    let starBuffer: GPUBuffer | null = null;
    let lineBuffer: GPUBuffer | null = null;
    // 10 种三维粒子形态按需懒构建：首帧仅生成初始形态，剩余 9 种在空闲帧逐个预热
    const shapeBuffers: Array<GPUBuffer | null> = Array.from({ length: HERO_SHAPES.length }, () => null);
    let resizeObs: ResizeObserver | null = null;

    /**
     * 按需构建并上传指定索引的三维形态顶点缓冲（幂等缓存）。
     * 既用于首帧仅构建当前形态以缩短启动耗时，也兜底用户双击立即随机切换时的同步获取。
     *
     * @param gpu - 已初始化的 WebGPU 设备实例
     * @param idx - HERO_SHAPES 中的形态下标
     * @returns 已上传至显存的实例顶点缓冲
     */
    const ensureShapeBuffer = (gpu: GPUDevice, idx: number): GPUBuffer => {
      const existing = shapeBuffers[idx];
      if (existing) return existing;
      const shape = HERO_SHAPES[idx]!;
      const verts = buildHeroShapeBuffer(shape.id);
      const buf = gpu.createBuffer({
        size: verts.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      gpu.queue.writeBuffer(buf, 0, verts.buffer, verts.byteOffset, verts.byteLength);
      shapeBuffers[idx] = buf;
      return buf;
    };

    /**
     * 兼容异步管线编译与同步回退的创建辅助函数。
     * 并行触发全部 4 条 RenderPipeline 的编译，避免首帧被驱动串行编译阻塞。
     *
     * @param gpu - WebGPU 设备
     * @param desc - 渲染管线描述符
     * @returns 已编译完成的 GPURenderPipeline
     */
    const createPipelineParallel = (
      gpu: GPUDevice,
      desc: GPURenderPipelineDescriptor,
    ): Promise<GPURenderPipeline> => {
      if (typeof gpu.createRenderPipelineAsync === 'function') {
        return gpu.createRenderPipelineAsync(desc);
      }
      return Promise.resolve(gpu.createRenderPipeline(desc));
    };

    /**
     * 在浏览器空闲切片中逐个预热尚未构建的形态缓冲（每次仅构建 1 个，避免主线程长任务掉帧）。
     *
     * @param gpu - WebGPU 设备
     */
    const scheduleIdleShapeWarmup = (gpu: GPUDevice): void => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      const warmupOne = (): void => {
        idleWarmupId = 0;
        if (cancelled || !device) return;
        const nextIdx = shapeBuffers.findIndex((buf) => buf === null);
        if (nextIdx === -1) return;
        ensureShapeBuffer(gpu, nextIdx);
        // 还有剩余形态未预热时继续排入下一空闲切片
        if (!cancelled && shapeBuffers.some((buf) => buf === null)) {
          scheduleIdleShapeWarmup(gpu);
        }
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleWarmupUsesRic = true;
        idleWarmupId = win.requestIdleCallback(warmupOne, { timeout: 600 });
      } else {
        idleWarmupUsesRic = false;
        idleWarmupId = window.setTimeout(warmupOne, 64);
      }
    };

    const uniformData = new Float32Array(UNIFORM_BYTE_SIZE / 4);
    const cycleSec = Math.max(2.0, cycleIntervalMs / 1000);

    const boot = async (): Promise<void> => {
      try {
        // 按高性能 → 低功耗 → 默认选项依次请求适配器与设备，兼容双显卡及并发资源紧张场景。
        const optionSets: readonly GPURequestAdapterOptions[] = [
          { powerPreference: 'high-performance' },
          { powerPreference: 'low-power' },
          {},
        ];
        for (const opts of optionSets) {
          if (cancelled) return;
          let adapter: GPUAdapter | null = null;
          try {
            adapter = await navigator.gpu.requestAdapter(opts);
          } catch {
            continue;
          }
          if (cancelled) return;
          if (!adapter) continue;
          try {
            const candidate = await adapter.requestDevice();
            if (cancelled) {
              candidate.destroy();
              return;
            }
            device = candidate;
            break;
          } catch {
            // 当前档位设备申请失败时降级尝试下一档。
          }
        }
        if (!device || cancelled) {
          if (!cancelled) emitFallback();
          return;
        }

        device.addEventListener('uncapturederror', (event) => {
          if (import.meta.env.DEV) {
            console.error('[WebGPUHeroFX] Uncaptured WebGPU error:', event.error.message);
          }
        });

        void device.lost.then((info) => {
          if (!cancelled && info.reason !== 'destroyed') {
            emitFallback();
          }
        });

        const context = canvas.getContext('webgpu');
        if (!context) {
          emitFallback();
          return;
        }
        gpuContext = context;

        const format = navigator.gpu.getPreferredCanvasFormat();
        const configureSize = (): void => {
          if (cancelled || !device || !gpuContext) return;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
          const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          gpuContext.configure({
            device,
            format,
            alphaMode: 'opaque',
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
        };
        configureSize();
        resizeObs = new ResizeObserver(configureSize);
        resizeObs.observe(canvas);

        // 创建 Uniform 缓冲、着色器模块与管线布局，随后立即并行启动 4 条管线的异步编译，
        // 使 GPU 着色器编译与 CPU 首帧几何缓冲构建完全重叠。
        uniformBuffer = device.createBuffer({
          size: UNIFORM_BYTE_SIZE,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });

        const shaderModule = device.createShaderModule({
          label: 'gis-forge-home-hero-fx-wgsl',
          code: HERO_FX_WGSL,
        });
        // 开发模式异步上报着色器诊断信息，不在首帧关键路径上同步阻塞等待
        if (import.meta.env.DEV && typeof shaderModule.getCompilationInfo === 'function') {
          void shaderModule.getCompilationInfo().then((info) => {
            if (cancelled) return;
            const errs = info.messages.filter((m) => m.type === 'error');
            if (errs.length > 0) {
              console.error(
                '[WebGPUHeroFX] WGSL compilation failed:',
                errs.map((m) => `L${m.lineNum}:${m.linePos} ${m.message}`).join('\n'),
              );
            }
          });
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

        const pipelinesPromise = Promise.all([
          createPipelineParallel(device, {
            layout: pipelineLayout,
            vertex: { module: shaderModule, entryPoint: 'vs_bg' },
            fragment: { module: shaderModule, entryPoint: 'fs_bg', targets: [{ format }] },
            primitive: { topology: 'triangle-list' },
          }),
          createPipelineParallel(device, {
            layout: pipelineLayout,
            vertex: {
              module: shaderModule,
              entryPoint: 'vs_star',
              buffers: [
                {
                  arrayStride: 4 * 4,
                  stepMode: 'instance',
                  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
                },
              ],
            },
            fragment: {
              module: shaderModule,
              entryPoint: 'fs_star',
              targets: [{ format, blend: additiveBlend }],
            },
            primitive: { topology: 'triangle-list' },
          }),
          createPipelineParallel(device, {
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
          }),
          createPipelineParallel(device, {
            layout: pipelineLayout,
            vertex: {
              module: shaderModule,
              entryPoint: 'vs_particle',
              buffers: [
                {
                  arrayStride: 4 * 4,
                  stepMode: 'instance',
                  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
                },
                {
                  arrayStride: 4 * 4,
                  stepMode: 'instance',
                  attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x4' }],
                },
                {
                  arrayStride: 4 * 4,
                  stepMode: 'instance',
                  attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x4' }],
                },
              ],
            },
            fragment: {
              module: shaderModule,
              entryPoint: 'fs_particle',
              targets: [{ format, blend: additiveBlend }],
            },
            primitive: { topology: 'triangle-list' },
          }),
        ]);

        // 与管线并行编译同步构建首帧所需几何缓冲：仅构建初始形态，其余 9 种延后空闲构建
        ensureShapeBuffer(device, liveRef.current.fromShapeIdx);
        ensureShapeBuffer(device, liveRef.current.toShapeIdx);

        const seedData = buildParticleSeedBuffer();
        seedBuffer = device.createBuffer({
          size: seedData.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(seedBuffer, 0, seedData.buffer, seedData.byteOffset, seedData.byteLength);

        const starData = buildAmbientStarBuffer();
        starBuffer = device.createBuffer({
          size: starData.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(starBuffer, 0, starData.buffer, starData.byteOffset, starData.byteLength);

        const lineData = buildLinesGeometryBuffer();
        lineBuffer = device.createBuffer({
          size: lineData.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(lineBuffer, 0, lineData.buffer, lineData.byteOffset, lineData.byteLength);

        const [bgPipeline, starPipeline, linePipeline, particlePipeline] = await pipelinesPromise;
        if (cancelled) return;

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
        let lastFrameMs = performance.now();
        let simTime = 0;
        let fpsFrames = 0;
        let fpsEpoch = lastFrameMs;
        let lastFps = 60;
        const totalLineVerts = RING_VERTEX_COUNT + ARC_VERTEX_COUNT;

        // 首次上报初始形态与色系遥测
        const initShape = HERO_SHAPES[liveRef.current.toShapeIdx]!;
        const initPal = HERO_PALETTES[liveRef.current.paletteIdx]!;
        onTelemetryRef.current?.({
          fps: 60,
          particles: TOTAL_HERO_PARTICLES,
          webgpu: true,
          shapeId: initShape.id,
          shapeZh: initShape.labelZh,
          shapeEn: initShape.labelEn,
          paletteId: initPal.id,
          paletteZh: initPal.labelZh,
          paletteEn: initPal.labelEn,
          accentHex: initPal.accentHex,
        });

        const renderFrame = (nowMs: number): void => {
          if (cancelled || !device || !uniformBuffer || !seedBuffer || !starBuffer || !lineBuffer) return;

          const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
          lastFrameMs = nowMs;

          const st = liveRef.current;
          const activeShape = HERO_SHAPES[st.toShapeIdx]!;
          const targetPal = HERO_PALETTES[st.paletteIdx]!;

          if (!reducedMotion) {
            simTime += dt;
            st.cycleTimerSec += dt;

            // 定时自动随机切换下一三维形态与光谱色系（拖拽期间延后切换避免打断手感）
            if (!st.dragging && st.cycleTimerSec >= cycleSec) {
              triggerNextRandomMorph(lastFps, true);
            }

            if (!st.dragging) {
              st.rotY += dt * activeShape.spinSpeed;
            }
          }

          // 变形进度推进 [0, 1]
          if (st.morphElapsed < MORPH_DURATION_SEC) {
            st.morphElapsed = Math.min(MORPH_DURATION_SEC, st.morphElapsed + dt);
          }
          const morphT = st.morphElapsed / MORPH_DURATION_SEC;

          // 拖拽惯性阻尼与当前形态推荐俯仰角收敛
          if (!st.dragging) {
            st.rotY += st.velY;
            st.rotX = Math.max(-1.05, Math.min(1.15, st.rotX + st.velX));
            st.velY *= 0.92;
            st.velX *= 0.92;
            st.rotX += (activeShape.idealPitch - st.rotX) * Math.min(1, dt * 1.45);
          }

          // 三通道光子光谱平滑过渡
          const colorLerp = Math.min(1, dt * 2.2);
          for (let c = 0; c < 3; c++) {
            st.curPrimary[c] = st.curPrimary[c]! + (targetPal.primary[c]! - st.curPrimary[c]!) * colorLerp;
            st.curSecond[c] = st.curSecond[c]! + (targetPal.secondary[c]! - st.curSecond[c]!) * colorLerp;
            st.curHigh[c] = st.curHigh[c]! + (targetPal.highlight[c]! - st.curHigh[c]!) * colorLerp;
          }

          // 星云球经纬线与飞弧平滑淡入淡出
          const targetArcVis = activeShape.showOrbitalArcs ? 1.0 : 0.0;
          st.globeArcVis += (targetArcVis - st.globeArcVis) * Math.min(1, dt * 3.4);

          // 悬停能量与点击冲击波推进
          st.hoverEnergy += (st.targetHover - st.hoverEnergy) * Math.min(1, dt * 5.8);
          if (st.pulseAge < 3.0) {
            st.pulseAge += dt;
          }

          const width = Math.max(1, canvas.width);
          const height = Math.max(1, canvas.height);
          const aspect = width / height;
          // 响应式水平居中偏右构图：在超宽屏（>1.9:1）防止主体过度右偏导致视觉割裂
          const shiftX = aspect > 1.95 ? 0.25 : aspect > 1.25 ? 0.32 : 0.0;
          const zoomScale = aspect > 1.95 ? 1.06 : aspect > 1.25 ? 1.0 : 0.82;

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

          uniformData[12] = morphT;
          uniformData[13] = st.globeArcVis;
          uniformData[14] = Math.min(window.devicePixelRatio || 1, 2);
          uniformData[15] = st.hoverEnergy;

          uniformData[16] = st.curPrimary[0];
          uniformData[17] = st.curPrimary[1];
          uniformData[18] = st.curPrimary[2];
          uniformData[19] = 1.0;

          uniformData[20] = st.curSecond[0];
          uniformData[21] = st.curSecond[1];
          uniformData[22] = st.curSecond[2];
          uniformData[23] = 1.0;

          uniformData[24] = st.curHigh[0];
          uniformData[25] = st.curHigh[1];
          uniformData[26] = st.curHigh[2];
          uniformData[27] = 1.0;

          uniformData[28] = 1.0;
          uniformData[29] = 1.0;
          uniformData[30] = 0;
          uniformData[31] = 0;

          device.queue.writeBuffer(uniformBuffer, 0, uniformData.buffer, 0, UNIFORM_BYTE_SIZE);

          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view: context.getCurrentTexture().createView(),
                clearValue: { r: 0.013, g: 0.020, b: 0.044, a: 1.0 },
                loadOp: 'clear',
                storeOp: 'store',
              },
            ],
          });

          pass.setBindGroup(0, bindGroup);

          // Pass 1：全宽动态双极光背景
          pass.setPipeline(bgPipeline);
          pass.draw(3);

          // Pass 2：1,024 颗全宽视差深空星尘
          pass.setPipeline(starPipeline);
          pass.setVertexBuffer(0, starBuffer);
          pass.draw(6, AMBIENT_STAR_COUNT);

          // Pass 3：星云球模式叠加经纬线与全球飞弧
          if (st.globeArcVis > 0.02) {
            pass.setPipeline(linePipeline);
            pass.setVertexBuffer(0, lineBuffer);
            pass.draw(totalLineVerts);
          }

          // Pass 4：4,096 颗主体 10 态变形粒子（绑定 from/to 双形态缓冲 + 种子缓冲，按需兜底构建）
          const fromBuf = ensureShapeBuffer(device, st.fromShapeIdx);
          const toBuf = ensureShapeBuffer(device, st.toShapeIdx);
          pass.setPipeline(particlePipeline);
          pass.setVertexBuffer(0, fromBuf);
          pass.setVertexBuffer(1, toBuf);
          pass.setVertexBuffer(2, seedBuffer);
          pass.draw(6, SCULPTURE_PARTICLE_COUNT);
          pass.end();

          device.queue.submit([encoder.finish()]);

          fpsFrames++;
          if (nowMs - fpsEpoch >= 750) {
            lastFps = Math.round((fpsFrames * 1000) / (nowMs - fpsEpoch));
            fpsFrames = 0;
            fpsEpoch = nowMs;
            const curShape = HERO_SHAPES[st.toShapeIdx]!;
            const curPal = HERO_PALETTES[st.paletteIdx]!;
            onTelemetryRef.current?.({
              fps: lastFps,
              particles: TOTAL_HERO_PARTICLES,
              webgpu: true,
              shapeId: curShape.id,
              shapeZh: curShape.labelZh,
              shapeEn: curShape.labelEn,
              paletteId: curPal.id,
              paletteZh: curPal.labelZh,
              paletteEn: curPal.labelEn,
              accentHex: curPal.accentHex,
            });
          }

          rafId = requestAnimationFrame(renderFrame);
        };

        rafId = requestAnimationFrame(renderFrame);
        // 首帧排入后启动空闲切片逐个预热其余 9 种形态缓冲
        scheduleIdleShapeWarmup(device);
      } catch {
        if (!cancelled) {
          emitFallback();
        }
      }
    };

    void boot();

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (idleWarmupId) {
        const win = window as Window & { cancelIdleCallback?: (id: number) => void };
        if (idleWarmupUsesRic && typeof win.cancelIdleCallback === 'function') {
          win.cancelIdleCallback(idleWarmupId);
        } else {
          window.clearTimeout(idleWarmupId);
        }
      }
      resizeObs?.disconnect();
      uniformBuffer?.destroy();
      seedBuffer?.destroy();
      starBuffer?.destroy();
      lineBuffer?.destroy();
      for (const buf of shapeBuffers) {
        buf?.destroy();
      }
      // 先解绑 WebGPU 画布上下文再销毁设备，避免从 #home 切换至 #workbench 时残留旧 swapchain 句柄。
      try {
        gpuContext?.unconfigure();
      } catch {
        // 忽略已失效画布上下文的解绑异常
      }
      gpuContext = null;
      device?.destroy();
      device = null;
    };
  }, [cycleIntervalMs]);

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

  const handleDoubleClick = (): void => {
    triggerNextRandomMorph();
  };

  const handlePointerLeave = (): void => {
    liveRef.current.targetHover = 0;
    liveRef.current.dragging = false;
  };

  if (fallbackCss) {
    return (
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(circle_at_24%_38%,rgba(99,102,241,0.22),transparent_48%),radial-gradient(circle_at_72%_48%,rgba(0,229,255,0.24),rgba(99,102,241,0.12)_38%,#03050a_76%)]"
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      aria-label="Interactive Native WebGPU WGSL Auto-Morphing 3D Particle Canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onDoubleClick={handleDoubleClick}
      className="absolute inset-0 h-full w-full touch-pan-y cursor-grab active:cursor-grabbing"
    />
  );
}
